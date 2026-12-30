/* Home's sections for the chosen vehicle: a summary card (photo, odometer,
   road tax / insurance), one line per upcoming or due item, and the service
   records as a timeline, newest first. agenda.js picks the vehicle and has
   renderVehicle draw it. Adding/editing a record happens on record-form.html;
   editing the vehicle itself happens on vehicle-form.html. */

const vehicleEls = {
  emptyAddRecord: document.querySelector("#emptyAddRecord"),
  recordList: document.querySelector("#recordList"),
  emptyState: document.querySelector("#emptyState"),
  showAllRecords: document.querySelector("#showAllRecords"),
  recordTemplate: document.querySelector("#recordTemplate"),
  historySub: document.querySelector("#historySub"),
  remindersSection: document.querySelector("#remindersSection"),
  reminderList: document.querySelector("#reminderList"),
  editVehicle: document.querySelector("#editVehicle"),
  summaryImage: document.querySelector("#summaryImage"),
  summaryVehicle: document.querySelector("#summaryVehicle"),
  summaryMeta: document.querySelector("#summaryMeta"),
  summaryOdometer: document.querySelector("#summaryOdometer"),
  summaryOdometerMeta: document.querySelector("#summaryOdometerMeta"),
  updateOdometer: document.querySelector("#updateOdometer"),
  roadTaxLink: document.querySelector("#roadTaxLink"),
  insuranceLink: document.querySelector("#insuranceLink")
};

// Records listed before "Show all"; older ones with a reminder still on
// always show.
const RECENT_RECORDS = 5;

let showingAllRecords = false;

function currentVehicleId() {
  return selectedVehicle()?.id;
}

function recordFormHref(recordId) {
  const id = encodeURIComponent(currentVehicleId());
  const suffix = recordId ? `&record=${encodeURIComponent(recordId)}` : "";
  return `./record-form.html?vehicle=${id}${suffix}`;
}

// A new record filled in from an existing one's due items.
function logAgainHref(recordId) {
  return `${recordFormHref()}&from=${encodeURIComponent(recordId)}`;
}

function openRecordForm(recordId) {
  window.location.href = recordFormHref(recordId);
}

function dayCount(days) {
  const count = Math.abs(days);
  return `${count} ${count === 1 ? "day" : "days"}`;
}

// Human text for a next-service status. Distance wins once the km target has
// passed, or when it is the more urgent signal; otherwise days.
function dueText(status) {
  if (status.by === "km" || (status.kmLeft !== null && status.kmLeft < 0)) {
    const km = Math.abs(status.kmLeft).toLocaleString("en-MY");
    if (status.kmLeft < 0) return `${km} km overdue`;
    if (status.kmLeft === 0) return "due now";
    return `in ${km} km`;
  }
  const days = dayCount(status.days);
  if (status.days < 0) return `${days} overdue`;
  if (status.days === 0) return "due today";
  return `in ${days}`;
}

// "13 days left", or "5 months left" when it's far enough not to matter.
function daysLeftText(days) {
  return days > 60 ? `${Math.round(days / 30)} months left` : `${dayCount(days)} left`;
}

// Text for a road tax / insurance expiry entry.
function expiryText({ days }) {
  if (days < 0) return `Expired ${dayCount(days)} ago`;
  if (days === 0) return "Expires today";
  return daysLeftText(days);
}

// "today" / "yesterday" / "3 days ago" / a date, for the odometer stamp.
function relativeDay(dateStr) {
  const days = daysUntil(dateStr);
  if (days === null) return "";
  if (days === 0) return "today";
  if (days === -1) return "yesterday";
  if (days < 0 && days > -30) return `${Math.abs(days)} days ago`;
  return formatDate(dateStr);
}

function updateSummary(vehicle) {
  const latestRecord = [...vehicle.records].sort((a, b) => b.date.localeCompare(a.date))[0];
  const odometer = latestOdometer(vehicle);

  const editHref = `./vehicle-form.html?id=${encodeURIComponent(vehicle.id)}`;
  vehicleEls.editVehicle.href = editHref;

  if (vehicle.image) {
    vehicleEls.summaryImage.src = vehicle.image;
    vehicleEls.summaryImage.hidden = false;
  } else {
    vehicleEls.summaryImage.hidden = true;
  }

  vehicleEls.summaryVehicle.textContent = vehicle.name || "Unnamed vehicle";
  // Two lines: which vehicle, then its last service.
  vehicleEls.summaryMeta.textContent = [
    [vehicle.plate, vehicle.model],
    [latestRecord ? `Last service ${formatDate(latestRecord.date)}` : "No service records yet", latestRecord?.workshop]
  ].map((line) => line.filter(Boolean).join(" · ")).filter(Boolean).join("\n");

  renderKmMetric(vehicleEls.summaryOdometer, odometer);
  vehicleEls.summaryOdometerMeta.textContent = vehicle.odometerDate
    ? `Updated ${relativeDay(vehicle.odometerDate)}`
    : "Current odometer";

  const expiries = new Map(vehicleExpiries(vehicle).map((entry) => [entry.field, entry]));
  for (const [field, link] of [["roadTaxExpiry", vehicleEls.roadTaxLink], ["insuranceExpiry", vehicleEls.insuranceLink]]) {
    const entry = expiries.get(field);
    link.href = editHref;
    link.className = `expiry is-${entry ? entry.status : "unset"}`;
    link.querySelector(".expiry-date").textContent = entry ? formatDate(entry.date) : "Add date";
    link.querySelector(".expiry-left").textContent = entry ? expiryText(entry) : "";
  }
}

/* ---- Reminders ---- */

// The one number that matters: distance once the km target has passed,
// otherwise whichever of km or days is more urgent.
function reminderText({ days, kmLeft, by }) {
  const km = kmLeft === null ? "" : `${Math.abs(kmLeft).toLocaleString("en-MY")} km`;
  if (kmLeft !== null && kmLeft < 0) return `${km} over`;
  if (by === "km") return kmLeft === 0 ? "Due now" : `${km} left`;
  if (days < 0) return `${dayCount(days)} over`;
  if (days === 0) return "Due today";
  return daysLeftText(days);
}

// Service reminders, plus road tax and insurance once they need attention
// (their dates are always on the card above). Most urgent first.
function collectDue(vehicle) {
  return [
    ...vehicleReminders(vehicle).map((reminder) => ({
      name: reminder.items.join(", "),
      href: recordFormHref(reminder.recordId),
      text: reminderText(reminder),
      status: reminder.status,
      days: reminder.days
    })),
    ...vehicleExpiries(vehicle).filter((entry) => entry.status !== "ok").map((entry) => ({
      name: entry.label,
      href: `./vehicle-form.html?id=${encodeURIComponent(vehicle.id)}`,
      text: expiryText(entry),
      status: entry.status,
      days: entry.days
    }))
  ].sort((a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status] || (a.days ?? 9999) - (b.days ?? 9999));
}

function buildDueRow({ name, href, text, status }) {
  const row = document.createElement("a");
  row.className = `reminder-row is-${status}`;
  row.href = href;
  const nameEl = document.createElement("span");
  nameEl.textContent = name;
  const left = document.createElement("span");
  left.className = "reminder-left";
  left.textContent = text;
  row.append(nameEl, left);
  return row;
}

function renderReminders(vehicle) {
  const due = collectDue(vehicle);
  vehicleEls.remindersSection.hidden = !due.length;
  vehicleEls.reminderList.replaceChildren(...due.map(buildDueRow));
}

/* ---- Records timeline ---- */

function closeAllRecordMenus() {
  for (const menu of vehicleEls.recordList.querySelectorAll(".record-menu")) {
    menu.hidden = true;
  }
  for (const btn of vehicleEls.recordList.querySelectorAll(".record-menu-btn")) {
    btn.setAttribute("aria-expanded", "false");
  }
}

// Close any open card menu on an outside click or Escape (registered once).
document.addEventListener("click", closeAllRecordMenus);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeAllRecordMenus();
});

// What's next for a record: one block per target. Items are named only when
// the block doesn't cover everything in the record.
function buildNextBlock(items, status, named) {
  const block = document.createElement("div");
  block.className = "record-next-item";

  const head = document.createElement("div");
  head.className = "record-next-head";
  const label = document.createElement("span");
  label.textContent = named ? `Next ${items.map((entry) => entry.name).join(", ")}` : "Next service";
  head.append(label);
  if (status) {
    const pill = document.createElement("span");
    pill.className = `pill pill-${status.status === "upcoming" ? "primary" : status.status}`;
    pill.textContent = dueText(status);
    head.append(pill);
  }

  const [{ nextDate, nextOdometer }] = items;
  const target = document.createElement("strong");
  target.className = "record-next-target";
  target.textContent = nextOdometer ? formatKm(nextOdometer) : formatDate(nextDate);
  block.append(head, target);
  if (nextOdometer && nextDate) {
    const date = document.createElement("span");
    date.className = "record-next-date";
    date.textContent = `or ${formatDate(nextDate)}`;
    block.append(date);
  }
  return block;
}

// Reads in the order it's looked up: what was done, at what reading, what's
// next. Workshop and price sit at the bottom.
function buildRecordCard(vehicle, record, currentOdometer) {
  const item = vehicleEls.recordTemplate.content.firstElementChild.cloneNode(true);
  item.querySelector(".record-title").textContent = record.items.map((entry) => entry.name).join(", ") || "Service";
  const odo = item.querySelector(".record-odo");
  odo.textContent = record.odometer ? formatKm(record.odometer) : "";
  odo.hidden = !record.odometer;
  item.querySelector(".record-date").textContent = formatDate(record.date);

  const cost = Number(record.cost) ? formatMoney(record.cost) : "";
  item.querySelector(".record-workshop").textContent = record.workshop || "No workshop saved";
  item.querySelector(".record-cost").textContent = cost;
  item.querySelector(".record-foot").hidden = !record.workshop && !cost;

  const notesEl = item.querySelector(".record-notes");
  notesEl.textContent = [record.details, record.notes].filter(Boolean).join("\n");
  notesEl.hidden = !notesEl.textContent;

  // Items logged again since are settled by the newer record, so only the
  // ones this record still decides count here.
  const current = currentItems(vehicle, record);
  const pending = current.filter((entry) => !entry.done);
  const groups = new Map();
  for (const entry of pending) {
    const key = dueTargets(entry);
    groups.set(key, [...(groups.get(key) || []), entry]);
  }
  const mostUrgent = (a, b) =>
    (STATUS_RANK[b?.status] ?? -1) - (STATUS_RANK[a?.status] ?? -1) || (a?.days ?? 9999) - (b?.days ?? 9999);
  const blocks = [...groups.values()]
    .map((items) => ({ items, status: items.map((entry) => itemNextStatus(entry, currentOdometer)).sort(mostUrgent)[0] }))
    .sort((a, b) => mostUrgent(a.status, b.status));
  const nextEl = item.querySelector(".record-next");
  nextEl.hidden = !blocks.length;
  nextEl.append(...blocks.map(({ items, status }) => buildNextBlock(items, status, items.length < record.items.length)));

  // Timeline dot colour + what became of a record with nothing pending: its
  // work was logged again, or its reminder was turned off.
  const settledEl = item.querySelector(".record-settled");
  const hadTarget = record.items.some((entry) => entry.nextDate || entry.nextOdometer);
  if (blocks[0]?.status) {
    item.classList.add(`is-${blocks[0].status.status}`);
  } else if (hadTarget && !blocks.length) {
    const stopped = current.length > 0;
    settledEl.hidden = false;
    settledEl.textContent = stopped ? "Reminder off" : "Serviced";
    settledEl.classList.toggle("pill-ok", !stopped);
    item.classList.add(stopped ? "is-history" : "is-done");
  } else {
    item.classList.add("is-history");
  }

  // Logging the work again is what settles a reminder, so Mark serviced only
  // opens the form: cancelling it leaves the reminder on.
  const doneBtn = item.querySelector(".record-done");
  doneBtn.hidden = !pending.length;
  doneBtn.addEventListener("click", () => { window.location.href = logAgainHref(record.id); });
  const reminderBtn = item.querySelector(".record-reminder");
  reminderBtn.hidden = !current.length;
  item.querySelector(".record-reminder-label").textContent = pending.length ? "Stop reminder" : "Turn reminder on";
  reminderBtn.addEventListener("click", () => setReminderStopped(record.id, pending.length > 0));

  // Kebab menu (Mark serviced / Edit / Stop reminder / Delete).
  const menuBtn = item.querySelector(".record-menu-btn");
  const menu = item.querySelector(".record-menu");
  menuBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const willOpen = menu.hidden;
    closeAllRecordMenus();
    closePicker();
    if (willOpen) {
      menu.hidden = false;
      menuBtn.setAttribute("aria-expanded", "true");
    }
  });
  item.querySelector(".record-edit").addEventListener("click", () => openRecordForm(record.id));
  item.querySelector(".record-delete").addEventListener("click", () => confirmDeleteRecord(record.id));
  return item;
}

function renderRecords(vehicle) {
  vehicleEls.recordList.replaceChildren();
  const currentOdometer = latestOdometer(vehicle);
  const records = [...vehicle.records].sort((a, b) =>
    (b.date || "").localeCompare(a.date || "") || Number(b.odometer || 0) - Number(a.odometer || 0));

  vehicleEls.emptyState.hidden = records.length > 0;
  vehicleEls.recordList.hidden = !records.length;

  const total = records.reduce((sum, record) => sum + Number(record.cost || 0), 0);
  vehicleEls.historySub.textContent = records.length
    ? `${records.length} ${records.length === 1 ? "record" : "records"} · ${formatMoney(total)} spent in total`
    : "Everything you've logged, newest first.";

  const stillDue = (record) => currentItems(vehicle, record).some((item) => !item.done);
  const visible = showingAllRecords ? records
    : records.filter((record, index) => index < RECENT_RECORDS || stillDue(record));
  for (const record of visible) {
    vehicleEls.recordList.append(buildRecordCard(vehicle, record, currentOdometer));
  }
  vehicleEls.showAllRecords.hidden = visible.length === records.length;
  vehicleEls.showAllRecords.textContent = `Show all ${records.length} records`;
}

vehicleEls.showAllRecords.addEventListener("click", () => {
  showingAllRecords = true;
  renderVehicle(selectedVehicle());
  // The button just hid itself; keep keyboard focus in the list.
  vehicleEls.recordList.querySelectorAll(".record-menu-btn")[RECENT_RECORDS]?.focus({ preventScroll: true });
});

// Turns a record's reminders off (or back on) without logging new work.
async function setReminderStopped(recordId, done) {
  const vehicle = getVehicle(currentVehicleId());
  const record = vehicle && vehicle.records.find((entry) => entry.id === recordId);
  if (!record) return;
  const names = new Set(currentItems(vehicle, record).map((entry) => entry.name));
  await saveRecord({
    ...record,
    items: record.items.map((entry) => (names.has(entry.name) ? { ...entry, done } : entry))
  });
  renderVehicle(selectedVehicle());
}

function renderVehicle(vehicle) {
  updateSummary(vehicle);
  renderReminders(vehicle);
  renderRecords(vehicle);
}

async function confirmDeleteRecord(recordId) {
  const vehicle = getVehicle(currentVehicleId());
  if (!vehicle) return;
  const ok = await confirmDialog({
    title: "Delete this record?",
    message: "This service record will be removed.",
    confirmLabel: "Delete",
    danger: true
  });
  if (!ok) return;
  await deleteRecord(vehicle.id, recordId);
  renderVehicle(selectedVehicle());
}

vehicleEls.updateOdometer.addEventListener("click", async () => {
  const saved = await promptOdometerUpdate(currentVehicleId());
  if (saved) renderVehicle(selectedVehicle());
});

vehicleEls.emptyAddRecord.addEventListener("click", () => openRecordForm(null));
