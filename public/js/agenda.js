/* Home page (index.html): what does this vehicle need next? The picker in the
   topbar chooses the vehicle (remembered per device). Under it sit a small
   vehicle card — name, odometer, quick odometer update; tapping it opens the
   logbook — and the "Upcoming & due" list. Statuses come from
   vehicleReminders / vehicleExpiries in garage.store.js so they match the
   logbook. Adding a vehicle lives in Settings; deleting one lives on its
   edit page. */

const homeEls = {
  homeEmpty: document.querySelector("#homeEmpty"),
  homeEmptyAction: document.querySelector("#homeEmptyAction"),
  vehiclePicker: document.querySelector("#vehiclePicker"),
  vehiclePickerButton: document.querySelector("#vehiclePickerButton"),
  vehiclePickerPlate: document.querySelector("#vehiclePickerPlate"),
  vehiclePickerMenu: document.querySelector("#vehiclePickerMenu"),
  vehicleSlot: document.querySelector("#vehicleSlot"),
  vehicleCardTemplate: document.querySelector("#vehicleCardTemplate"),
  scheduleSection: document.querySelector("#scheduleSection"),
  scheduleList: document.querySelector("#scheduleList"),
  scheduleSub: document.querySelector("#scheduleSub"),
  scheduleEmpty: document.querySelector("#scheduleEmpty"),
  scheduleMore: document.querySelector("#scheduleMore"),
  fabAddRecord: document.querySelector("#fabAddRecord")
};

const STATUS_WEIGHT = { ok: 0, "due-soon": 1, overdue: 2 };

// On-track items listed before "Show all"; overdue / due soon always show.
const UPCOMING_LIMIT = 3;

let showAllUpcoming = false;

// shell.js has already built the topbar, so the picker can move into it.
document.querySelector("#shellActions").append(homeEls.vehiclePicker);

function vehicleHref(id) {
  return `./vehicle.html?id=${encodeURIComponent(id)}`;
}

function recordHref(vehicleId, recordId) {
  return `./record-form.html?vehicle=${encodeURIComponent(vehicleId)}&record=${encodeURIComponent(recordId)}`;
}

function openRecordForm(id) {
  window.location.href = `./record-form.html?vehicle=${encodeURIComponent(id)}`;
}

function openVehicleForm() {
  window.location.href = "./vehicle-form.html";
}

homeEls.homeEmptyAction.addEventListener("click", openVehicleForm);

homeEls.fabAddRecord.addEventListener("click", () => {
  const vehicle = selectedVehicle();
  if (vehicle) openRecordForm(vehicle.id);
});

/* ---- Upcoming & due ---- */

function dayCount(days) {
  const n = Math.abs(days);
  return `${n} day${n === 1 ? "" : "s"}`;
}

// "in 12 days" / "due today" / "3 days overdue".
function daysPhrase(days) {
  if (days < 0) return `${dayCount(days)} overdue`;
  if (days === 0) return "due today";
  return `in ${dayCount(days)}`;
}

// "820 km left" / "due now" / "150 km overdue".
function kmPhrase(kmLeft) {
  if (kmLeft < 0) return `${formatKm(Math.abs(kmLeft))} overdue`;
  if (kmLeft === 0) return "due now";
  return `${formatKm(kmLeft)} left`;
}

// The date and/or odometer a service is due at, and how far off each is.
function serviceMeta(reminder) {
  const parts = [];
  if (reminder.days !== null) parts.push(formatDate(reminder.nextDate), daysPhrase(reminder.days));
  if (reminder.kmLeft !== null) {
    if (reminder.days === null) parts.push(`At ${formatKm(reminder.nextOdometer)}`);
    parts.push(kmPhrase(reminder.kmLeft));
  }
  return parts.join(" · ");
}

function expiryMeta(entry) {
  let when = `in ${dayCount(entry.days)}`;
  if (entry.days < 0) when = `expired ${dayCount(entry.days)} ago`;
  else if (entry.days === 0) when = "expires today";
  return `${formatDate(entry.date)} · ${when}`;
}

// Name the work, not the category: "Engine oil, Oil filter +2".
function reminderTitle(reminder) {
  const more = reminder.items.length > 2 ? ` +${reminder.items.length - 2}` : "";
  return reminder.items.slice(0, 2).join(", ") + more;
}

// Lower = more urgent. Prefer the date signal; fall back to odometer.
function urgency(item) {
  if (item.days !== null) return item.days;
  return item.kmLeft <= 0 ? -1 : 9000;
}

// Every service reminder + expiry: overdue first, then due soon, then on
// track — soonest first within each.
function collectDue(vehicle) {
  return [
    ...vehicleReminders(vehicle).map((reminder) => ({
      title: reminderTitle(reminder),
      href: recordHref(vehicle.id, reminder.recordId),
      category: reminder.label,
      status: reminder.status,
      meta: serviceMeta(reminder),
      days: reminder.days,
      kmLeft: reminder.kmLeft
    })),
    ...vehicleExpiries(vehicle).map((entry) => ({
      title: entry.label,
      href: `./vehicle-form.html?id=${encodeURIComponent(vehicle.id)}`,
      category: "",
      status: entry.status,
      meta: expiryMeta(entry),
      days: entry.days,
      kmLeft: null
    }))
  ].sort((a, b) => STATUS_WEIGHT[b.status] - STATUS_WEIGHT[a.status] || urgency(a) - urgency(b));
}

const STATUS_PILLS = {
  overdue: { label: "Overdue", icon: "alert" },
  "due-soon": { label: "Due soon", icon: "clock" },
  ok: { label: "On track", icon: "check-circle" }
};

// One card: what's due, its category, status pill, and when. Opens the record
// that set the reminder, or the vehicle's details for road tax / insurance.
function buildDueCard({ title, href, category, meta, status }) {
  const link = document.createElement("a");
  link.className = `due-card is-${status}`;
  link.href = href;

  const top = document.createElement("div");
  top.className = "due-card-top";
  const heading = document.createElement("h3");
  heading.className = "due-card-title";
  heading.textContent = title;
  const pill = document.createElement("span");
  pill.className = `pill pill-${status}`;
  pill.append(iconNode(STATUS_PILLS[status].icon), STATUS_PILLS[status].label);
  top.append(heading, pill);
  link.append(top);

  if (category) {
    const categoryEl = document.createElement("p");
    categoryEl.className = "due-card-category";
    categoryEl.textContent = category;
    link.append(categoryEl);
  }

  const metaEl = document.createElement("p");
  metaEl.className = "due-card-meta";
  metaEl.textContent = meta;
  link.append(metaEl);
  return link;
}

function renderSchedule(vehicle) {
  const items = collectDue(vehicle);
  const urgent = items.filter((item) => item.status !== "ok").length;
  const visible = showAllUpcoming ? items : items.slice(0, urgent + UPCOMING_LIMIT);

  homeEls.scheduleSub.hidden = !items.length;
  homeEls.scheduleSub.textContent = urgent
    ? `${urgent} item${urgent === 1 ? " needs" : "s need"} attention`
    : "All on track";

  homeEls.scheduleList.replaceChildren(...visible.map((item) => buildDueCard(item)));
  homeEls.scheduleEmpty.hidden = items.length > 0;
  homeEls.scheduleMore.hidden = visible.length === items.length;
  homeEls.scheduleMore.textContent = `Show all (${items.length})`;
}

homeEls.scheduleMore.addEventListener("click", () => {
  const firstNew = homeEls.scheduleList.children.length;
  showAllUpcoming = true;
  renderSchedule(selectedVehicle());
  // The button just hid itself; keep keyboard focus where the list grew.
  homeEls.scheduleList.children[firstNew].focus();
});

/* ---- Vehicle picker (topbar) ---- */

function closePicker() {
  homeEls.vehiclePickerMenu.hidden = true;
  homeEls.vehiclePickerButton.setAttribute("aria-expanded", "false");
}

homeEls.vehiclePickerButton.addEventListener("click", (event) => {
  event.stopPropagation();
  if (!homeEls.vehiclePickerMenu.hidden) {
    closePicker();
    return;
  }
  homeEls.vehiclePickerMenu.hidden = false;
  homeEls.vehiclePickerButton.setAttribute("aria-expanded", "true");
  const current = homeEls.vehiclePickerMenu.querySelector('[aria-checked="true"]');
  if (current) current.focus();
});

// Close on an outside click or Escape (registered once).
document.addEventListener("click", closePicker);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closePicker();
});

function renderPicker(selected) {
  const name = selected.name || "Unnamed vehicle";
  // Plates are short enough for the topbar; names often aren't.
  homeEls.vehiclePickerPlate.textContent = selected.plate || name;
  homeEls.vehiclePickerButton.setAttribute("aria-label", `Choose vehicle, showing ${name} ${selected.plate}`.trim());

  homeEls.vehiclePickerMenu.replaceChildren();
  for (const vehicle of sortedVehicles()) {
    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute("role", "menuitemradio");
    const on = vehicle.id === selected.id;
    item.setAttribute("aria-checked", String(on));
    const label = document.createElement("span");
    label.className = "vehicle-picker-item-name";
    label.textContent = vehicle.name || "Unnamed vehicle";
    item.append(iconNode(on ? "check" : "car"), label);
    if (vehicle.plate) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = vehicle.plate;
      item.append(tag);
    }
    item.addEventListener("click", () => {
      selectVehicle(vehicle.id);
      showAllUpcoming = false;
      closePicker();
      renderHome();
      homeEls.vehiclePickerButton.focus();
    });
    homeEls.vehiclePickerMenu.append(item);
  }
}

/* ---- Vehicle card ---- */

function buildVehicleCard(vehicle) {
  const card = homeEls.vehicleCardTemplate.content.firstElementChild.cloneNode(true);
  const name = vehicle.name || "Unnamed vehicle";

  if (vehicle.image) {
    const thumb = card.querySelector(".vehicle-thumb");
    thumb.src = vehicle.image;
    thumb.hidden = false;
  }

  const open = card.querySelector(".vehicle-open");
  open.textContent = name;
  open.href = vehicleHref(vehicle.id);
  open.setAttribute("aria-label", `${name}, open logbook`);
  renderKmMetric(card.querySelector(".vehicle-odometer"), latestOdometer(vehicle));

  card.querySelector(".vehicle-odometer-update").addEventListener("click", async () => {
    const saved = await promptOdometerUpdate(vehicle.id);
    if (saved) renderHome();
  });
  return card;
}

/* ---- Records saved by a device still on the old version ----
   Asked once per visit to the app, after Home is on screen. */

const OLD_SAVES_CHECKED = "buku-rekod:old-saves-checked";

async function offerOldVersionSaves() {
  if (!appState.useFirestore || !appState.synced || !navigator.onLine) return;
  try {
    if (sessionStorage.getItem(OLD_SAVES_CHECKED)) return;
    sessionStorage.setItem(OLD_SAVES_CHECKED, "1");
  } catch { return; }

  const found = await findOldVersionSaves();
  if (!found) return;
  const count = (group) => group.vehicles.length + group.records.length;
  const added = count(found.added);
  const edited = count(found.edited);
  if (!added && !edited && !found.conflicts) {
    // At most a newer odometer reading, which needs no question.
    await settleOldVersionSaves(found, true);
    if (found.readings.length) {
      await refreshData();
      renderHome();
    }
    return;
  }
  const lines = [
    added ? `${added} new` : "",
    edited ? `${edited} changed` : "",
    found.conflicts ? `${found.conflicts} changed on both devices (this version is kept)` : ""
  ].filter(Boolean).join(", ");
  const bringIn = await confirmDialog({
    title: "Saved on an older version",
    message: `Another device hasn't updated yet and saved entries there: ${lines}. Update that device by closing and reopening the app.`,
    confirmLabel: added || edited ? "Bring them in" : "OK",
    cancelLabel: added || edited ? "Leave them out" : "Close"
  });
  await settleOldVersionSaves(found, bringIn);
  if (bringIn) {
    await refreshData();
    renderHome();
  }
}

function renderHome() {
  const vehicle = selectedVehicle();
  homeEls.homeEmpty.hidden = Boolean(vehicle);
  homeEls.vehiclePicker.hidden = !vehicle;
  homeEls.scheduleSection.hidden = !vehicle;
  homeEls.fabAddRecord.hidden = !vehicle;
  homeEls.vehicleSlot.replaceChildren();
  if (!vehicle) return;

  renderPicker(vehicle);
  homeEls.vehicleSlot.append(buildVehicleCard(vehicle));
  renderSchedule(vehicle);
}

window.onPullRefresh = async () => {
  await refreshData();
  renderHome();
};

// App-shortcut deep links (manifest shortcuts land on index.html?action=…).
// The action runs on the selected vehicle. The param is stripped so a reload
// (or the second render once fresh data lands) doesn't repeat it.
async function handleShortcutAction() {
  const action = new URLSearchParams(window.location.search).get("action");
  if (!action) return;
  window.history.replaceState(null, "", window.location.pathname);
  const vehicle = selectedVehicle();
  if (!vehicle) {
    if (action === "add-record") openVehicleForm();
    return;
  }
  if (action === "add-record") {
    openRecordForm(vehicle.id);
  } else if (action === "update-odometer") {
    const saved = await promptOdometerUpdate(vehicle.id);
    if (saved) renderHome();
  }
}

renderSkeletonCards(homeEls.vehicleSlot, 1);
bootWithFallback(() => {
  renderHome();
  handleShortcutAction();
  offerOldVersionSaves().catch(console.error);
}, { cached: true });
