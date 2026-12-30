/* Service worker: precaches the app shell so the app opens instantly from
   the home screen and works offline. Data still comes from Firestore /
   localStorage — only static files are cached here.

   Strategy:
   - page navigations  → network first, but the cached page if the network
                         takes longer than NAV_TIMEOUT_MS (or is offline)
   - same-origin files → stale-while-revalidate (serve cache, refresh behind)
   - Firebase SDK (gstatic, versioned URLs) → cache first
   - TMDb posters     → cache first, in a cache that survives version bumps
   - everything else (Firestore, auth, TMDb API) → untouched, network only */

importScripts("./js/version.js");

const CACHE_NAME = `buku-rekod-v${APP_VERSION}`;

/* Posters are immutable per URL and expensive to refetch, so they live in
   their own cache that release bumps don't clear (see `activate`). Bounded so
   a long watchlist can't grow storage without limit. */
// v2: v1 could store 404s as opaque responses and serve them forever, so the
// name is bumped to drop any poisoned entries (activate deletes unknown caches).
const POSTER_CACHE = "tmdb-posters-v2";
const POSTER_CACHE_MAX = 300;

/* ?v=4 on scripts and styles matches the tags in every page. Change it, here
   and there together, only when old and new scripts must never run side by
   side: the cached files are otherwise refreshed one by one. */
const SHELL = [
  "./",
  "./index.html",
  "./vehicle.html",
  "./vehicle-form.html",
  "./record-form.html",
  "./login.html",
  "./movies.html",
  "./movie-search.html",
  "./settings.html",
  "./backup.html",
  "./upgrade.html",
  "./reminders.html",
  "./categories.html",
  "./changelog.html",
  "./manifest.webmanifest",
  "./css/styles.css?v=4",
  "./js/version.js?v=4",
  "./js/theme.js?v=4",
  "./js/shell.js?v=4",
  "./js/firebase-config.js?v=4",
  "./js/core.js?v=4",
  "./js/garage.convert.js?v=4",
  "./js/garage.sync.js?v=4",
  "./js/garage.store.js?v=4",
  "./js/watchlist.store.js?v=4",
  "./js/tmdb.js?v=4",
  "./js/movies.js?v=4",
  "./js/movie-search.js?v=4",
  "./js/backup-file.js?v=4",
  "./js/backup.js?v=4",
  "./js/upgrade.js?v=4",
  "./js/auth.js?v=4",
  "./js/agenda.js?v=4",
  "./js/vehicle.js?v=4",
  "./js/vehicle-form.js?v=4",
  "./js/record-form.js?v=4",
  "./js/settings.js?v=4",
  "./js/reminders.js?v=4",
  "./js/categories.js?v=4",
  "./js/changelog.js?v=4",
  "./js/pull-refresh.js?v=4",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/apple-touch-icon.png",
  "https://www.gstatic.com/firebasejs/10.12.5/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth-compat.js",
  "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore-compat.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Cache each file individually so one miss doesn't fail the whole install.
    await Promise.allSettled(SHELL.map((url) => cache.add(url)));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      // Keep the poster cache across releases — its entries are still valid.
      if (key !== CACHE_NAME && key !== POSTER_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

// On a slow connection, waiting the full round trip for a page is what makes
// the app feel stuck — after this long the cached copy is served instead,
// and the network response still refreshes the cache for next time.
const NAV_TIMEOUT_MS = 2500;

async function networkFirst(event) {
  const { request } = event;
  const cache = await caches.open(CACHE_NAME);
  const network = fetch(request).then((response) => {
    // Pages don't vary by query string (vehicle.html?id=…), so store them
    // without it and one cached copy serves every id.
    if (response.ok) return cache.put(stripSearch(request.url), response.clone()).then(() => response);
    return response;
  });
  event.waitUntil(network.catch(() => {}));

  const cached = await cache.match(request, { ignoreSearch: true });
  if (!cached) {
    try {
      return await network;
    } catch {
      return (await cache.match("./index.html")) || Response.error();
    }
  }
  const timeout = new Promise((resolve) => setTimeout(() => resolve(cached), NAV_TIMEOUT_MS));
  return Promise.race([network.catch(() => cached), timeout]);
}

function stripSearch(url) {
  const clean = new URL(url);
  clean.search = "";
  return clean.href;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const refresh = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);
  return cached || (await refresh) || Response.error();
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

// Oldest-first eviction — Cache Storage returns keys in insertion order.
async function trimPosterCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= POSTER_CACHE_MAX) return;
  for (const key of keys.slice(0, keys.length - POSTER_CACHE_MAX)) {
    await cache.delete(key);
  }
}

async function posterCacheFirst(request) {
  const cache = await caches.open(POSTER_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;

  // An <img> request is no-cors, so its response is opaque: status 0 and
  // `ok` false whether TMDb served the poster or a 404 HTML page. Caching on
  // opaqueness alone therefore stores failures, and because this is
  // cache-first that poster stays broken forever.
  //
  // image.tmdb.org sends `access-control-allow-origin: *`, so refetch with
  // CORS to get a real status and store only genuine hits. A miss still
  // returns the error response, which fires the <img> error handler and
  // leaves the placeholder tile in place.
  //
  // `cache: "no-store"` is load-bearing, not tidiness: posters are served with
  // max-age ~1 year, so an earlier no-cors <img> load leaves an *opaque* entry
  // in the HTTP cache, and a CORS request that reuses it fails with a
  // TypeError. Bypassing the HTTP cache keeps this fetch honest — we store the
  // result in Cache Storage ourselves anyway.
  let response;
  try {
    response = await fetch(request.url, { mode: "cors", credentials: "omit", cache: "no-store" });
  } catch {
    return fetch(request); // CORS attempt failed — serve the plain request
  }

  if (response.ok) {
    await cache.put(request, response.clone());
    trimPosterCache(cache);
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Web fonts: the stylesheet and font files are versioned by URL, so cache
  // them once and serve offline from then on.
  if (url.origin === "https://www.gstatic.com" || url.origin === "https://fonts.googleapis.com" || url.origin === "https://fonts.gstatic.com") {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (url.origin === "https://image.tmdb.org") {
    event.respondWith(posterCacheFirst(request));
    return;
  }
  if (url.origin !== location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(event));
  } else {
    event.respondWith(staleWhileRevalidate(request));
  }
});
