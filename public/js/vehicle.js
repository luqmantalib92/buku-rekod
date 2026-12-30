/* Vehicle page: one vehicle's service logbook — a summary card (photo,
   odometer, road tax / insurance), a rail of reminders, and the
   service records as a timeline, newest first. Adding/editing a record
   happens on record-form.html; editing the vehicle itself happens on
   vehicle-form.html. */

const vehicleEls = {
  emptyAddRecord: document.querySelector("#emptyAddRecord"),
  fabAddRecord: document.querySelector("#fabAddRecord"),
  recordList: document.querySelector("#recordList"),
  emptyState: document.querySelector("#emptyState"),
  recordTemplate: document.querySelector("#recordTemplate"),
  historySub: document.querySelector("#historySub"),
  remindersSection: document.querySelector("#remindersSection"),
  reminderRail: document.querySelector("#reminderRail"),
  reminderCount: document.querySelector("#reminderCount"),
  reminderCardTemplate: document.querySelector("#reminderCardTemplate"),
  editVehicle: document.querySelector("#editVehicle"),
  summaryImage: document.querySelector("#summaryImage"),
  summaryVehicle: document.querySelector("#summaryVehicle"),
  summaryPlate: document.querySelector("#summaryPlate"),
  summaryModel: document.querySelector("#summaryModel"),
  summaryOdometer: document.querySelector("#summaryOdometer"),
  summaryOdometerMeta: document.querySelector("#summaryOdometerMeta"),
  updateOdometer: document.querySelector("#updateOdometer"),
  summaryLastServiceMeta: document.querySelector("#summaryLastServiceMeta"),
  roadTaxRow: document.querySelector("#roadTaxRow"),
  summaryRoadTax: document.querySelector("#summaryRoadTax"),
  summaryRoadTaxMeta: document.querySelector("#summaryRoadTaxMeta"),
  insuranceRow: document.querySelector("#insuranceRow"),
  summaryInsurance: document.querySelector("#summaryInsurance"),
  summaryInsuranceMeta: document.querySelector("#summaryInsuranceMeta"),
  expiryHint: document.querySelector("#expiryHint")
};

function currentVehicleId() {
  return new URLSearchParams(window.location.search).get("id");
}

function goHome() {
  window.location.href = "./index.html";
}

function openRecordForm(recordId) {
  const id = encodeURIComponent(currentVehicleId());
  const suffix = recordId ? `&record=${encodeURIComponent(recordId)}` : "";
  window.location.href = `./record-form.html?vehicle=${id}${suffix}`;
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
  const count = Math.abs(status.days);
  const days = `${count} ${count === 1 ? "day" : "days"}`;
  if (status.days < 0) return `${days} overdue`;
  if (status.days === 0) return "due today";
  return `in ${days}`;
}

// Pill text for a road tax / insurance expiry entry.
function expiryText(entry) {
  if (entry.days < 0) return `Expired ${Math.abs(entry.days)}d ago`;
  if (entry.days === 0) return "Expires today";
  if (entry.status === "ok" && entry.days > 60) return `${Math.round(entry.days / 30)} months left`;
  return `${entry.days} day(s) left`;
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

  setShellTitle(vehicle.name || "Vehicle");
  vehicleEls.editVehicle.href = `./vehicle-form.html?id=${encodeURIComponent(vehicle.id)}`;

  if (vehicle.image) {
    vehicleEls.summaryImage.src = vehicle.image;
    vehicleEls.summaryImage.hidden = false;
  } else {
    vehicleEls.summaryImage.hidden = true;
  }

  vehicleEls.summaryVehicle.textContent = vehicle.name || "Unnamed vehicle";
  vehicleEls.summaryPlate.textContent = vehicle.plate || "No plate";
  vehicleEls.summaryModel.textContent = vehicle.model || "";
  vehicleEls.summaryModel.hidden = !vehicle.model;

  renderKmMetric(vehicleEls.summaryOdometer, odometer);
  vehicleEls.summaryOdometerMeta.textContent = vehicle.odometerDate
    ? `Updated ${relativeDay(vehicle.odometerDate)}`
    : "Latest saved reading";
  vehicleEls.summaryLastServiceMeta.textContent = latestRecord
    ? `Last service ${formatDate(latestRecord.date)} · ${latestRecord.workshop || "unspecified workshop"}`
    : "No service records yet";

  const expiries = new Map(vehicleExpiries(vehicle).map((entry) => [entry.field, entry]));
  let anySet = false;
  for (const [field, rowEl, valueEl, pillEl] of [
    ["roadTaxExpiry", vehicleEls.roadTaxRow, vehicleEls.summaryRoadTax, vehicleEls.summaryRoadTaxMeta],
    ["insuranceExpiry", vehicleEls.insuranceRow, vehicleEls.summaryInsurance, vehicleEls.summaryInsuranceMeta]
  ]) {
    const entry = expiries.get(field);
    anySet = anySet || Boolean(entry);
    valueEl.textContent = entry ? formatDate(entry.date) : "Not set";
    rowEl.className = entry ? `expiry-row is-${entry.status}` : "expiry-row";
    pillEl.hidden = !entry;
    if (entry) {
      pillEl.className = `pill pill-${entry.status}`;
      pillEl.textContent = expiryText(entry);
    }
  }
  vehicleEls.expiryHint.textContent = anySet
    ? "Badges turn amber 30 days before expiry and red once expired."
    : "Add road tax and insurance dates in Edit details to get expiry warnings.";
}

/* ---- Reminder rail ---- */

const REMINDER_STATUS = {
  overdue: { label: "Overdue", icon: "alert" },
  "due-soon": { label: "Due soon", icon: "clock" },
  ok: { label: "On track", icon: "check-circle" }
};

function buildReminderCard(reminder, currentOdometer) {
  const card = vehicleEls.reminderCardTemplate.content.firstElementChild.cloneNode(true);
  card.classList.add(`is-${reminder.status}`);

  const iconEl = card.querySelector(".reminder-card-icon");
  iconEl.classList.add(`is-${reminder.status}`);
  iconEl.append(iconNode(reminder.category));

  const info = REMINDER_STATUS[reminder.status] || REMINDER_STATUS.ok;
  const pill = card.querySelector(".reminder-card-status");
  pill.classList.add(`pill-${reminder.status}`);
  pill.textContent = info.label;

  card.querySelector(".reminder-card-label").textContent = reminder.items.join(", ");

  // Headline target: the km reading when tracked by odometer, else the date.
  const hasKm = reminder.kmLeft !== null && reminder.kmLeft !== undefined;
  const target = card.querySelector(".reminder-card-target");
  const sub = card.querySelector(".reminder-card-sub");
  if (hasKm) {
    renderKmMetric(target, currentOdometer + reminder.kmLeft);
    sub.textContent = reminder.nextDate ? `or ${formatDate(reminder.nextDate)}` : "Odometer reminder";
  } else {
    target.textContent = formatDate(reminder.nextDate);
    sub.textContent = "Date reminder";
  }

  const footLabel = card.querySelector(".reminder-card-foot-label");
  const footValue = card.querySelector(".reminder-card-foot-value");
  const overdue = reminder.status === "overdue";
  footLabel.textContent = overdue ? "Over by" : "Remaining";
  const parts = [];
  // "Over by" lists only what is over: a service can be past its km but not
  // yet its date.
  if (hasKm && (!overdue || reminder.kmLeft < 0)) parts.push(`${Math.abs(reminder.kmLeft).toLocaleString("en-MY")} km`);
  if (reminder.days !== null && (!overdue || reminder.days < 0)) parts.push(`${Math.abs(reminder.days)} d`);
  footValue.textContent = parts.join(" · ") || "-";
  return card;
}

function renderReminders(vehicle) {
  const reminders = vehicleReminders(vehicle);
  vehicleEls.remindersSection.hidden = !reminders.length;
  vehicleEls.reminderRail.replaceChildren();
  if (!reminders.length) return;
  const currentOdometer = latestOdometer(vehicle);
  const urgent = reminders.filter((reminder) => reminder.status !== "ok").length;
  vehicleEls.reminderCount.textContent = urgent ? `${urgent} need attention` : `${reminders.length} tracked`;
  for (const reminder of reminders) {
    vehicleEls.reminderRail.append(buildReminderCard(reminder, currentOdometer));
  }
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

  // Timeline dot colour + the mark-serviced menu item.
  const doneBtn = item.querySelector(".record-done");
  const hadTarget = record.items.some((entry) => entry.nextDate || entry.nextOdometer);
  if (blocks[0]?.status) {
    item.classList.add(`is-${blocks[0].status.status}`);
  } else if (hadTarget && !blocks.length) {
    item.querySelector(".record-serviced").hidden = false;
    item.classList.add("is-done");
  } else {
    item.classList.add("is-history");
  }
  doneBtn.hidden = !current.length;
  item.querySelector(".record-done-label").textContent = pending.length ? "Mark serviced" : "Undo serviced";
  doneBtn.addEventListener("click", () => setServiced(record.id, pending.length > 0));

  // Kebab menu (Mark serviced / Edit / Delete).
  const menuBtn = item.querySelector(".record-menu-btn");
  const menu = item.querySelector(".record-menu");
  menuBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const willOpen = menu.hidden;
    closeAllRecordMenus();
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

  for (const record of records) {
    vehicleEls.recordList.append(buildRecordCard(vehicle, record, currentOdometer));
  }
}

// Settle (or bring back) every reminder this record still decides.
async function setServiced(recordId, done) {
  const vehicle = getVehicle(currentVehicleId());
  const record = vehicle && vehicle.records.find((entry) => entry.id === recordId);
  if (!record) return;
  const names = new Set(currentItems(vehicle, record).map((entry) => entry.name));
  await saveRecord({
    ...record,
    items: record.items.map((entry) => (names.has(entry.name) ? { ...entry, done } : entry))
  });
  renderVehicle();
}

function renderVehicle() {
  const vehicle = getVehicle(currentVehicleId());
  if (!vehicle) {
    // Not in the offline copy — it may still be in the fresh data.
    if (appState.useFirestore && !appState.synced) return;
    // Unknown / deleted vehicle — send the user back Home.
    goHome();
    return;
  }

  // Opening a vehicle makes it the one Home shows.
  selectVehicle(vehicle.id);

  document.title = `${vehicle.name || "Vehicle"} | Buku Rekod`;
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
  renderVehicle();
}

vehicleEls.updateOdometer.addEventListener("click", async () => {
  const saved = await promptOdometerUpdate(currentVehicleId());
  if (saved) renderVehicle();
});

vehicleEls.emptyAddRecord.addEventListener("click", () => openRecordForm(null));
vehicleEls.fabAddRecord.addEventListener("click", () => openRecordForm(null));

setupBackButton("./index.html");

window.onPullRefresh = async () => {
  await refreshData();
  renderVehicle();
};

renderSkeletonCards(vehicleEls.recordList, 3);
bootWithFallback(renderVehicle, { cached: true });
