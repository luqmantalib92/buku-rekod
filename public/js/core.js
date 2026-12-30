/* App-agnostic core shared by every mini app in the super app.

   Owns: Firebase init + auth, the boot sequence, load/save plumbing, the
   shared dialogs, and the topbar/shell helpers. It knows nothing about
   vehicles or movies — each mini app supplies its own data module via
   defineStore() and this file drives it.

   Load order on every page:
     version.js → shell.js → firebase-config.js → core.js → <app>.store.js → <page>.js */

const appState = {
  user: null,
  auth: null,
  db: null,
  dataRef: null,
  useFirestore: false,
  localEdits: false,  // saved since boot — see persist()
  synced: false,      // fresh data has landed (false while showing the offline copy)
  offlineReady: false // Firestore keeps its own copy + unsent saves on this device
};

function hasFirebaseConfig() {
  return Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && window.firebase?.auth && window.firebase?.firestore);
}

/* ---- Generic formatting ---- */

function formatDate(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("en-MY", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  }).format(new Date(`${value}T00:00:00`));
}

function makeId() {
  return crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
}

// Today as YYYY-MM-DD in the phone's own timezone. toISOString() is UTC, which
// is still yesterday in Malaysia until 8am.
function todayISO() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")
  ].join("-");
}

// Whole days from today to a YYYY-MM-DD date (negative = past).
function daysUntil(dateStr) {
  if (!dateStr) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(`${dateStr}T00:00:00`);
  return Math.round((target - today) / 86400000);
}

/* ---- Mini-app data modules ----

   A mini app describes its own storage by calling defineStore() at parse
   time. The page's own mini app is the *active* store — the one the page
   reads and writes through persist()/refreshData().

     label     string                  human name, shown in backup summaries
     localKey  string                  localStorage key for offline/local mode
     docPath   (uid) => string[]       Firestore path segments for the doc
     ingest    (data) => void          hydrate in-memory state from a snapshot
     serialize () => object            the object to write back
     reset     () => void              clear in-memory state (signed out / no data)

   A store kept as one document needs nothing else. One that spreads over
   several documents (the garage) also supplies:

     remote    { load, save(ops), readRaw, replace(data) }   Firestore access;
               its saves queue on the device while offline
     isCurrent (data) => boolean       is a cached copy in today's format?
     beforeLocalSave () => void        local mode only, just before a save

   Every registered store is also kept in STORES. Backup & restore includes
   *all* of them, so a page that pulls in several store modules (backup.html)
   can walk every mini app's data without knowing which apps exist. Adding a
   third mini app makes it part of the backup automatically. */

const STORES = [];

let activeStore = null;

function defineStore(config) {
  if (!STORES.some((entry) => entry.localKey === config.localKey)) STORES.push(config);
  activeStore = config;
  return config;
}

function requireStore() {
  if (!activeStore) throw new Error("No store defined — include an <app>.store.js before the page script.");
  return activeStore;
}

/* ---- Whole-store access (used by backup & restore) ----
   These bypass the active store and the in-memory state on purpose: backup
   moves raw documents, so it must not depend on which mini app's page it
   happens to be running on. */

function storeDocRef(store) {
  if (!appState.db || !appState.user) return null;
  return store.docPath(appState.user.uid).reduce(
    (ref, segment, i) => (i % 2 === 0 ? ref.collection(segment) : ref.doc(segment)),
    appState.db
  );
}

// Raw stored data for one mini app, or null when it has never been saved.
async function readStoreData(store) {
  if (appState.useFirestore && appState.user) {
    if (store.remote) return store.remote.readRaw();
    const ref = storeDocRef(store);
    if (!ref) return null;
    const snapshot = await ref.get();
    if (!snapshot.exists) return null;
    // updatedAt is a Firestore Timestamp — server bookkeeping, not user data,
    // and it doesn't survive a JSON round trip meaningfully.
    const { updatedAt, ...data } = snapshot.data();
    return data;
  }
  const raw = localStorage.getItem(store.localKey);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Overwrite one mini app's stored data. Writes wherever the app is currently
// running — signed into Firestore, or localStorage in local mode — which is
// what makes restoring into a different Firebase project (and so a different
// uid) work without any re-keying.
async function writeStoreData(store, data) {
  if (appState.useFirestore && appState.user) {
    if (store.remote) {
      writeCache(store, await store.remote.replace(data));
      return;
    }
    const ref = storeDocRef(store);
    if (!ref) throw new Error("Not signed in.");
    await ref.set({ ...data, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
    writeCache(store, data);
    return;
  }
  localStorage.setItem(store.localKey, JSON.stringify(data));
}

function loadLocal() {
  const store = requireStore();
  const raw = localStorage.getItem(store.localKey);
  if (!raw) {
    store.reset();
    return;
  }
  try {
    store.ingest(JSON.parse(raw));
  } catch {
    store.reset();
  }
}

function saveLocal() {
  const store = requireStore();
  if (store.beforeLocalSave) store.beforeLocalSave();
  localStorage.setItem(store.localKey, JSON.stringify(store.serialize()));
}

/* ---- Offline copy of synced data ----

   When signed in, the last data this device saw for each store is kept in
   localStorage under "<localKey>:cache", tagged with the uid it belongs to.
   Pages render from it straight away instead of waiting for auth + Firestore,
   then re-render once the fresh copy lands. It's also the fallback when the
   Firestore fetch fails (offline). Cleared on sign out. */

const CACHE_SUFFIX = ":cache";

function cacheKey(store) {
  return `${store.localKey}${CACHE_SUFFIX}`;
}

function writeCache(store, data) {
  if (!appState.user) return;
  try {
    localStorage.setItem(cacheKey(store), JSON.stringify({
      uid: appState.user.uid,
      email: appState.user.email || "",
      data
    }));
  } catch { /* storage full or blocked — the cache is only a speed-up */ }
}

// { uid, email, data } or null.
function readCache(store) {
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey(store)) || "null");
    if (!cached || !cached.uid || !cached.data) return null;
    return !store.isCurrent || store.isCurrent(cached.data) ? cached : null;
  } catch {
    return null;
  }
}

function clearCaches() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.endsWith(CACHE_SUFFIX)) localStorage.removeItem(key);
    }
  } catch { /* nothing to clear */ }
}

// Resolves once the signed-in user's data has been fetched (or the fetch has
// failed), so a save made while cached data is on screen waits for auth.
let resolveSynced;
const synced = new Promise((resolve) => {
  resolveSynced = () => {
    appState.synced = true;
    resolve();
  };
});

async function fetchStore(store) {
  if (store.remote) return store.remote.load();
  const snapshot = await appState.dataRef.get();
  return snapshot.exists ? snapshot.data() : {};
}

async function loadRemoteData() {
  if (!appState.dataRef) return;
  const store = requireStore();
  store.ingest(await fetchStore(store));
  writeCache(store, store.serialize());
}

/* ---- Offline reads and saves (stores with `remote`) ---- */

const READ_TIMEOUT_MS = 4000;

// Run read(options) against the server, falling back to this device's copy
// when offline or when the server is slow to answer.
async function readThrough(read) {
  if (!navigator.onLine) return read({ source: "cache" });
  const server = read({});
  server.catch(() => {});
  const slow = new Promise((resolve) => setTimeout(resolve, READ_TIMEOUT_MS, null));
  return (await Promise.race([server, slow]))
    || read({ source: "cache" }).catch(() => server);
}

// Resolve once a write is safely stored on this device, without waiting for
// the server. Firestore runs its work in order, so a cache read issued after
// the write only returns when the write is on disk; it is then sent in the
// background, on this page or the next. Without on-device storage, wait for
// the server as before.
async function settleWrite(sent, anyRef) {
  if (!appState.offlineReady) {
    await sent;
    return;
  }
  sent.catch((error) => {
    console.error(error);
    showSyncBanner("Your last change couldn't be saved. Reload the page and try again.", true);
  });
  await Promise.race([sent.catch(() => {}), anyRef.get({ source: "cache" }).catch(() => {})]);
  watchUnsent();
}

let syncBanner = null;

function showSyncBanner(message, isError) {
  if (!syncBanner) {
    syncBanner = document.createElement("p");
    syncBanner.className = "sync-banner";
    syncBanner.setAttribute("role", "status");
    const topbar = document.querySelector(".topbar");
    if (!topbar) return;
    topbar.after(syncBanner);
  }
  syncBanner.textContent = message;
  syncBanner.classList.toggle("is-error", Boolean(isError));
  syncBanner.hidden = false;
}

// Say so while saves are waiting to be sent.
function watchUnsent() {
  if (!appState.offlineReady) return;
  let sent = false;
  setTimeout(() => {
    if (!sent) showSyncBanner("Saved on this device. It will sync when you're back online.");
  }, 1500);
  appState.db.waitForPendingWrites().then(() => {
    sent = true;
    if (syncBanner && !syncBanner.classList.contains("is-error")) syncBanner.hidden = true;
  }).catch(() => {});
}

// True when everything on this device has reached the server.
function allSent(waitMs) {
  if (!appState.offlineReady) return Promise.resolve(true);
  return Promise.race([
    appState.db.waitForPendingWrites().then(() => true, () => false),
    new Promise((resolve) => setTimeout(resolve, waitMs, false))
  ]);
}

// Re-pull the latest data (used by pull-to-refresh). The caller re-renders.
async function refreshData() {
  if (appState.useFirestore && appState.dataRef) {
    await loadRemoteData();
  } else {
    loadLocal();
  }
}

// `ops` lists the documents that changed, for stores with `remote`; the
// others ignore it and save their one document whole.
async function persist(ops) {
  // A change made on top of cached data wins over the fetch still in flight
  // (initStore won't ingest over it) — same last-write-wins as any save.
  appState.localEdits = true;
  const store = requireStore();
  if (appState.useFirestore && (!appState.dataRef || (store.remote && !appState.synced))) await synced;
  if (appState.useFirestore && store.remote) {
    await store.remote.save(ops);
    writeCache(store, store.serialize());
  } else if (appState.useFirestore && appState.dataRef) {
    const data = store.serialize();
    await appState.dataRef.set({
      ...data,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    writeCache(store, data);
  } else {
    saveLocal();
  }
}

/* ---- Shared shell (topbar) ---- */

const shellEls = {
  appContent: document.querySelector("#appContent"),
  appLoading: document.querySelector("#appLoading"),
  signOutButton: document.querySelector("#signOutButton"),
  accountButton: document.querySelector("#accountButton"),
  accountMenu: document.querySelector("#accountMenu"),
  accountAvatar: document.querySelector("#accountAvatar"),
  accountMenuAvatar: document.querySelector("#accountMenuAvatar"),
  accountEmail: document.querySelector("#accountEmail"),
  accountStatus: document.querySelector("#accountStatus")
};

/* ---- Custom confirmation dialog (replaces window.confirm) ---- */

let confirmEls = null;

function ensureConfirmModal() {
  if (confirmEls) return confirmEls;

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.hidden = true;

  const modal = document.createElement("div");
  modal.className = "modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");

  const title = document.createElement("h2");
  title.className = "modal-title";
  const message = document.createElement("p");
  message.className = "modal-message";
  const actions = document.createElement("div");
  actions.className = "modal-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ghost-action";
  const ok = document.createElement("button");
  ok.type = "button";
  ok.className = "primary-action";

  actions.append(cancel, ok);
  modal.append(title, message, actions);
  backdrop.append(modal);
  document.body.append(backdrop);

  confirmEls = { backdrop, title, message, cancel, ok };
  return confirmEls;
}

// Promise<boolean> — resolves true on confirm, false on cancel/dismiss.
function confirmDialog(options) {
  const opts = options || {};
  const els = ensureConfirmModal();

  els.title.textContent = opts.title || "Are you sure?";
  els.message.textContent = opts.message || "";
  els.message.hidden = !opts.message;
  els.ok.textContent = opts.confirmLabel || "Confirm";
  els.cancel.textContent = opts.cancelLabel || "Cancel";
  els.ok.classList.toggle("danger-action", Boolean(opts.danger));

  els.backdrop.hidden = false;
  document.body.style.overflow = "hidden";
  // Focus Cancel for destructive prompts so an accidental Enter won't confirm.
  (opts.danger ? els.cancel : els.ok).focus();

  return new Promise((resolve) => {
    function cleanup(result) {
      els.backdrop.hidden = true;
      document.body.style.overflow = "";
      els.ok.removeEventListener("click", onOk);
      els.cancel.removeEventListener("click", onCancel);
      els.backdrop.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey);
      resolve(result);
    }
    function onOk() { cleanup(true); }
    function onCancel() { cleanup(false); }
    function onBackdrop(event) { if (event.target === els.backdrop) cleanup(false); }
    function onKey(event) { if (event.key === "Escape") cleanup(false); }

    els.ok.addEventListener("click", onOk);
    els.cancel.addEventListener("click", onCancel);
    els.backdrop.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey);
  });
}

/* ---- Input dialog (a confirm dialog with one field) ---- */

// iPhones draw the keyboard over the page without resizing it, which would
// hide a dialog sitting at the bottom. While one is open, tell the CSS how
// much of the screen the keyboard covers. Returns a function that stops it.
function keepAboveKeyboard(backdrop) {
  const view = window.visualViewport;
  if (!view) return () => {};
  const update = () => {
    const covered = backdrop.clientHeight - view.height - view.offsetTop;
    backdrop.style.setProperty("--keyboard", `${Math.max(0, Math.round(covered))}px`);
  };
  view.addEventListener("resize", update);
  view.addEventListener("scroll", update);
  update();
  return () => {
    view.removeEventListener("resize", update);
    view.removeEventListener("scroll", update);
    backdrop.style.removeProperty("--keyboard");
  };
}

let promptEls = null;

function ensurePromptModal() {
  if (promptEls) return promptEls;

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.hidden = true;

  const modal = document.createElement("form");
  modal.className = "modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");

  const title = document.createElement("h2");
  title.className = "modal-title";
  const message = document.createElement("p");
  message.className = "modal-message";
  const field = document.createElement("label");
  field.className = "modal-field";
  const fieldLabel = document.createElement("span");
  const input = document.createElement("input");
  field.append(fieldLabel, input);
  const actions = document.createElement("div");
  actions.className = "modal-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ghost-action";
  const ok = document.createElement("button");
  ok.type = "submit";
  ok.className = "primary-action";

  actions.append(cancel, ok);
  modal.append(title, message, field, actions);
  backdrop.append(modal);
  document.body.append(backdrop);

  promptEls = { backdrop, modal, title, message, fieldLabel, input, cancel, ok };
  return promptEls;
}

// Promise<string|null> — resolves with the input value on confirm, or null on
// cancel/dismiss. `inputAttrs` are set directly on the input element.
function promptDialog(options) {
  const opts = options || {};
  const els = ensurePromptModal();

  els.title.textContent = opts.title || "";
  els.message.textContent = opts.message || "";
  els.message.hidden = !opts.message;
  els.fieldLabel.textContent = opts.label || "";
  els.ok.textContent = opts.confirmLabel || "Save";
  els.cancel.textContent = opts.cancelLabel || "Cancel";

  for (const [name, value] of Object.entries(opts.inputAttrs || {})) {
    els.input.setAttribute(name, value);
  }
  els.input.value = opts.value || "";

  els.backdrop.hidden = false;
  document.body.style.overflow = "hidden";
  const stopFollowing = keepAboveKeyboard(els.backdrop);
  els.input.focus();
  els.input.select();

  return new Promise((resolve) => {
    function cleanup(result) {
      stopFollowing();
      els.backdrop.hidden = true;
      document.body.style.overflow = "";
      els.modal.removeEventListener("submit", onSubmit);
      els.cancel.removeEventListener("click", onCancel);
      els.backdrop.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey);
      resolve(result);
    }
    function onSubmit(event) {
      event.preventDefault();
      cleanup(els.input.value);
    }
    function onCancel() { cleanup(null); }
    function onBackdrop(event) { if (event.target === els.backdrop) cleanup(null); }
    function onKey(event) { if (event.key === "Escape") cleanup(null); }

    els.modal.addEventListener("submit", onSubmit);
    els.cancel.addEventListener("click", onCancel);
    els.backdrop.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey);
  });
}

/* ---- Account ---- */

async function signOut() {
  const safe = await allSent(2000);
  const ok = await confirmDialog({
    title: "Sign out?",
    message: safe
      ? "You'll need to sign in again to view your logs."
      : "Some changes haven't synced yet. Signing out now will lose them. Connect to the internet first to keep them.",
    confirmLabel: "Sign out",
    danger: true
  });
  if (!ok) return;
  if (appState.auth) await appState.auth.signOut();
  clearCaches();
  if (appState.offlineReady) {
    // Remove Firestore's copy too. Fails if another tab has it open.
    await appState.db.terminate().then(() => appState.db.clearPersistence()).catch(console.error);
  }
  window.location.replace("./login.html");
}

if (shellEls.signOutButton) {
  shellEls.signOutButton.addEventListener("click", signOut);
}

// Top-right avatar popover: shows email, a Settings link, Sign out and the
// version. Toggles on click; closes on outside click or Escape.
function setupAccountMenu() {
  const { accountButton: button, accountMenu: menu } = shellEls;
  if (!button || !menu) return;

  const close = () => { menu.hidden = true; button.setAttribute("aria-expanded", "false"); };

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (menu.hidden) {
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
    } else {
      close();
    }
  });
  document.addEventListener("click", (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden) close();
  });
}

setupAccountMenu();

/* ---- Navigation ---- */

// Navigate "up". Prefer the real previous page when we arrived from another
// page in this app — so a vehicle opened from Home returns to Home, and one
// opened from the garage returns to the garage. Fall back to an explicit
// parent href for direct loads, deep links and PWA shortcuts (no in-app
// referrer). `fallback` may be a string or a getter.
function goBack(fallback) {
  const href = typeof fallback === "function" ? fallback() : fallback;
  const ref = document.referrer;
  if (ref && window.history.length > 1) {
    try {
      if (new URL(ref).origin === window.location.origin) {
        window.history.back();
        return;
      }
    } catch { /* malformed referrer — use the fallback below */ }
  }
  window.location.href = href;
}

// Wire the circular back button (#backButton) to navigate up a level. If
// `isDirty` is supplied and returns true, confirm before leaving. `href` may
// be a string or a getter and is used as the fallback when there's no in-app
// history to step back to.
function setupBackButton(href, isDirty) {
  const btn = document.querySelector("#backButton");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    if (isDirty && isDirty()) {
      const ok = await confirmDialog({
        title: "Discard changes?",
        message: "You have unsaved changes. Leaving now won't save them.",
        confirmLabel: "Discard",
        danger: true
      });
      if (!ok) return;
    }
    goBack(href);
  });
}

/* ---- Shell reveal + async UI helpers ---- */

function revealShell(signedIn, label) {
  if (shellEls.appLoading) shellEls.appLoading.hidden = true;
  if (shellEls.appContent) shellEls.appContent.hidden = false;
  if (shellEls.signOutButton) shellEls.signOutButton.hidden = !signedIn;

  const initial = signedIn && label ? label.trim().charAt(0).toUpperCase() : "·";
  if (shellEls.accountAvatar) shellEls.accountAvatar.textContent = initial;
  if (shellEls.accountMenuAvatar) shellEls.accountMenuAvatar.textContent = initial;
  if (shellEls.accountEmail) {
    shellEls.accountEmail.textContent = signedIn && label ? label : "Local mode";
  }
  if (shellEls.accountStatus) {
    shellEls.accountStatus.textContent = signedIn ? "Synced to your account" : "Saved on this device";
  }
}

// Disable a button and show a busy label while an async action runs, then
// restore it — gives submit feedback and prevents double-submits.
async function withButtonBusy(button, busyLabel, action) {
  if (!button) return action();
  // Keep the original nodes, not just the text, so buttons with icons or
  // sub-labels come back intact.
  const original = [...button.childNodes];
  button.disabled = true;
  if (busyLabel) button.textContent = busyLabel;
  try {
    return await action();
  } finally {
    button.disabled = false;
    if (busyLabel) button.replaceChildren(...original);
  }
}

// Fill a list container with placeholder skeleton cards while data loads.
// The real render later calls replaceChildren(), which clears these.
function renderSkeletonCards(container, count = 3) {
  if (!container) return;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i += 1) {
    const card = document.createElement("div");
    card.className = "skeleton-card";
    card.setAttribute("aria-hidden", "true");
    for (const cls of ["skeleton-line skeleton-line-lg", "skeleton-line skeleton-line-sm", "skeleton-line"]) {
      const line = document.createElement("div");
      line.className = cls;
      card.append(line);
    }
    frag.append(card);
  }
  container.replaceChildren(frag);
}

// Stand-in for a form while its data loads: the form starts out `hidden` in
// the page, and revealForm() swaps it in once it has been filled.
function renderSkeletonForm(cards = 3) {
  const container = document.querySelector("#formLoading");
  container.replaceChildren(...Array.from({ length: cards }, () => {
    const card = document.createElement("div");
    card.className = "skeleton-card";
    card.setAttribute("aria-hidden", "true");
    for (const cls of ["skeleton-line-lg", "skeleton-line-sm", "skeleton-field", "skeleton-line-sm", "skeleton-field"]) {
      const line = document.createElement("div");
      line.className = `skeleton-line ${cls}`;
      card.append(line);
    }
    return card;
  }));
}

function revealForm(form) {
  document.querySelector("#formLoading").hidden = true;
  form.hidden = false;
}

/* ---- Boot ---- */

// Pages are separate documents but the SDK is shared — initialize once.
function startFirebase() {
  if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
  appState.auth = firebase.auth();
  appState.db = firebase.firestore();
  appState.useFirestore = true;
}

// Must finish before anything else touches Firestore. Private browsing and
// blocked storage refuse it; saves then wait for the server instead.
async function enableOfflineSaves() {
  try {
    await appState.db.enablePersistence({ synchronizeTabs: true });
    appState.offlineReady = true;
  } catch (error) {
    console.warn("Offline saving is off:", error.code);
  }
}

/**
 * Boot the active store, then call onReady() once its data is available.
 * Redirects to the login page when Firebase is configured but no user is
 * signed in. Falls back to local storage if Firebase is unavailable.
 *
 * With { cached: true } a page that's signed in on this device renders from
 * the offline copy immediately, and onReady() runs a second time when the
 * fresh data arrives — so only pass it when onReady() is a pure re-render
 * (not a form that would be refilled under the user's typing).
 */
async function initStore(onReady, options = {}) {
  const store = requireStore();

  if (!hasFirebaseConfig()) {
    loadLocal();
    revealShell(false, null);
    onReady();
    return;
  }

  startFirebase();

  const cached = readCache(store);
  let shownCached = false;
  if (options.cached && cached) {
    store.ingest(cached.data);
    revealShell(true, cached.email || "Signed in");
    shownCached = true;
    onReady();
  }

  if (STORES.some((entry) => entry.remote)) await enableOfflineSaves();

  appState.auth.onAuthStateChanged(async (user) => {
    appState.user = user;

    if (!user) {
      appState.dataRef = null;
      clearCaches();
      window.location.replace("./login.html");
      return;
    }

    // The offline copy belongs to someone else — never show or save over it.
    const cacheIsMine = cached && cached.uid === user.uid;
    if (!shownCached || !cacheIsMine) {
      store.reset();
      appState.localEdits = false;
    }

    appState.dataRef = store.docPath(user.uid).reduce(
      (ref, segment, i) => (i % 2 === 0 ? ref.collection(segment) : ref.doc(segment)),
      appState.db
    );
    // Reveal as soon as auth resolves so a slow or blocked Firestore fetch
    // can never leave the loading spinner stuck. Data renders when it lands.
    revealShell(true, user.email || "Signed in");
    try {
      const data = await fetchStore(store);
      if (!appState.localEdits) {
        store.ingest(data);
        writeCache(store, store.serialize());
      }
      watchUnsent();
    } catch (error) {
      // Without data we can trust, showing an empty app would look like loss.
      if (store.remote && (error.code === "needs-upgrade" || !cacheIsMine)) {
        window.location.replace("./upgrade.html");
        return;
      }
      console.error(error);
      // Offline: carry on with the last copy this device saw.
      if (cacheIsMine && !shownCached && !appState.localEdits) store.ingest(cached.data);
    }
    resolveSynced();
    onReady();
  });
}

// Local fallback shared by every page when initStore rejects.
function bootWithFallback(onReady, options) {
  initStore(onReady, options).catch((error) => {
    console.error(error);
    appState.useFirestore = false;
    resolveSynced();
    loadLocal();
    revealShell(false, null);
    onReady();
  });
}
