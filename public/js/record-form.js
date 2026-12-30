/* Service record create / edit page.
   - record-form.html?vehicle=<id>              → add a record to that vehicle
   - record-form.html?vehicle=<id>&record=<rid> → edit that record
   - record-form.html?vehicle=<id>&from=<rid>   → add, filled in from that
     record's due items (Mark serviced). Saving is what settles them.
   Always returns to that vehicle on Home.

   `chosen` is the list of items done on this visit, each with its own next
   date / odometer. The category chips only filter which presets are on show. */

const recordEls = {
  formHeading: document.querySelector("#formHeading"),
  formSubtitle: document.querySelector("#formSubtitle"),
  serviceForm: document.querySelector("#serviceForm"),
  serviceDate: document.querySelector("#serviceDate"),
  odometerHint: document.querySelector("#odometerHint"),
  categoryChips: document.querySelector("#categoryChips"),
  itemChips: document.querySelector("#serviceItemChips"),
  chipsHint: document.querySelector("#chipsHint"),
  itemCount: document.querySelector("#itemCount"),
  customItem: document.querySelector("#customItem"),
  addCustomItem: document.querySelector("#addCustomItem"),
  itemSuggestions: document.querySelector("#itemSuggestions"),
  itemsError: document.querySelector("#itemsError"),
  nextSection: document.querySelector("#nextSection"),
  dueItems: document.querySelector("#dueItems"),
  dueItemTemplate: document.querySelector("#dueItemTemplate"),
  formVehicleName: document.querySelector("#formVehicleName"),
  formVehiclePlate: document.querySelector("#formVehiclePlate"),
  recentWorkshops: document.querySelector("#recentWorkshops"),
  recentWorkshopChips: document.querySelector("#recentWorkshopChips"),
  workshopSuggestions: document.querySelector("#workshopSuggestions"),
  submit: document.querySelector("#serviceSubmit"),
  cancel: document.querySelector("#cancelForm")
};

const params = new URLSearchParams(window.location.search);
const vehicleId = params.get("vehicle");
const recordId = params.get("record");
const fromId = params.get("from");
const returnHref = `./index.html?vehicle=${encodeURIComponent(vehicleId || "")}`;

const { itemKey } = GarageConvert;

// { name, category, nextDate, nextOdometer, done, auto, source }. `auto` items
// follow the date and odometer above until their own fields are touched.
let chosen = [];
let shownCategory = null;
let dirty = false;

// After a successful save: go to the vehicle on Home and replace the form in
// history so pressing back doesn't return into the form we just submitted.
function leave() {
  dirty = false;
  window.location.replace(vehicleId ? returnHref : "./index.html");
}

// Cancel / discard: return to wherever we came from.
async function tryLeave() {
  if (dirty) {
    const ok = await confirmDialog({
      title: "Discard changes?",
      message: "You have unsaved changes. Leaving now won't save them.",
      confirmLabel: "Discard",
      danger: true
    });
    if (!ok) return;
  }
  dirty = false;
  goBack(vehicleId ? returnHref : "./index.html");
}

/* ---- Choosing items ---- */

function isChosen(name) {
  return chosen.some((item) => itemKey(item.name) === itemKey(name));
}

function categoryOf(name) {
  const key = itemKey(name);
  const preset = getCategories().find((category) => category.items.some((item) => itemKey(item) === key));
  if (preset) return preset.key;
  const used = state.vehicles.flatMap((vehicle) => vehicle.records).flatMap((record) => record.items)
    .find((item) => itemKey(item.name) === key);
  return used ? used.category : shownCategory || "other";
}

function addItem(name) {
  if (isChosen(name)) return;
  const item = { name, category: categoryOf(name), nextDate: "", nextOdometer: "", done: false, auto: true, source: "" };
  chosen.push(item);
  suggestFor(item);
  itemsChanged();
}

function removeItem(name) {
  chosen = chosen.filter((item) => itemKey(item.name) !== itemKey(name));
  itemsChanged();
}

function itemsChanged() {
  dirty = true;
  if (chosen.length) recordEls.itemsError.hidden = true;
  renderItemChips();
  renderDueItems();
}

function renderCategoryChips() {
  recordEls.categoryChips.replaceChildren(...getCategories().map((category) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.setAttribute("role", "radio");
    chip.setAttribute("aria-checked", String(category.key === shownCategory));
    chip.append(iconNode(category.key), category.label);
    chip.addEventListener("click", () => {
      shownCategory = category.key;
      for (const other of recordEls.categoryChips.children) other.setAttribute("aria-checked", String(other === chip));
      renderItemChips();
    });
    return chip;
  }));
}

function renderItemChips() {
  const category = getCategories().find((entry) => entry.key === shownCategory);
  const items = category ? category.items : [];
  recordEls.itemChips.hidden = !items.length;
  recordEls.chipsHint.hidden = items.length > 0;
  recordEls.itemChips.replaceChildren(...items.map((name) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip chip-soft chip-sm";
    chip.textContent = name;
    chip.setAttribute("aria-pressed", String(isChosen(name)));
    chip.addEventListener("click", () => {
      const at = [...recordEls.itemChips.children].indexOf(chip);
      if (isChosen(name)) removeItem(name);
      else addItem(name);
      // The chips were rebuilt; keep keyboard focus on the same one.
      recordEls.itemChips.children[at].focus({ preventScroll: true });
    });
    return chip;
  }));
  recordEls.itemCount.hidden = !chosen.length;
  recordEls.itemCount.textContent = `${chosen.length} selected`;
}

// Use the name as it's already written elsewhere, so "gear OIL" joins "Gear oil".
function addTypedItem() {
  const typed = recordEls.customItem.value.trim().replace(/\s+/g, " ");
  if (!typed) return;
  addItem(getItemNames().find((name) => itemKey(name) === itemKey(typed)) || typed);
  recordEls.customItem.value = "";
}

recordEls.addCustomItem.addEventListener("click", () => {
  addTypedItem();
  recordEls.customItem.focus();
});
recordEls.customItem.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault(); // Enter adds the item instead of saving the form
  addTypedItem();
});

/* ---- When each item is next due ---- */

const SOURCE_HINTS = {
  history: "Same gap as last time on this vehicle.",
  typical: "Typical gap for this item. Adjust it if your vehicle differs."
};

function suggestFor(item) {
  if (!item.auto) return;
  const form = recordEls.serviceForm;
  Object.assign(item, suggestItemNext(getVehicle(vehicleId), {
    name: item.name,
    date: form.date.value,
    odometer: form.odometer.value,
    exceptRecord: recordId
  }));
}

function dueLabel(item) {
  if (item.done) return "Reminder off";
  return dueTargets(item) || "No reminder";
}

function renderDueItems() {
  const openKeys = new Set([...recordEls.dueItems.children].filter((row) => row.open).map((row) => row.dataset.key));
  recordEls.nextSection.hidden = !chosen.length;
  recordEls.dueItems.replaceChildren(...chosen.map((item) => {
    const row = recordEls.dueItemTemplate.content.firstElementChild.cloneNode(true);
    row.dataset.key = itemKey(item.name);
    row.open = openKeys.has(row.dataset.key);
    row.querySelector(".due-item-name").textContent = item.name;
    const when = row.querySelector(".due-item-when");
    const source = row.querySelector(".due-item-source");
    const dateInput = row.querySelector(".due-item-date");
    const odometerInput = row.querySelector(".due-item-odometer");
    const sync = () => {
      when.textContent = dueLabel(item);
      source.textContent = SOURCE_HINTS[item.source] || "";
      source.hidden = !source.textContent;
    };
    dateInput.value = item.nextDate || "";
    odometerInput.value = item.nextOdometer || "";
    sync();

    const edited = () => {
      Object.assign(item, {
        nextDate: dateInput.value,
        nextOdometer: odometerInput.value ? Number(odometerInput.value) : "",
        done: false, // a new target is a new reminder
        auto: false,
        source: ""
      });
      sync();
    };
    dateInput.addEventListener("input", edited);
    odometerInput.addEventListener("input", edited);

    const all = row.querySelector(".due-item-all");
    all.hidden = chosen.length < 2;
    all.addEventListener("click", () => {
      const { nextDate, nextOdometer } = item;
      for (const other of chosen) Object.assign(other, { nextDate, nextOdometer, done: false, auto: false, source: "" });
      itemsChanged();
    });
    row.querySelector(".due-item-clear").addEventListener("click", () => {
      Object.assign(item, { nextDate: "", nextOdometer: "", done: false, auto: false, source: "" });
      itemsChanged();
    });
    row.querySelector(".due-item-remove").addEventListener("click", () => removeItem(item.name));
    return row;
  }));
}

// The suggestions are measured from this visit's date and odometer.
for (const input of [recordEls.serviceForm.date, recordEls.serviceForm.odometer]) {
  input.addEventListener("input", () => {
    chosen.forEach(suggestFor);
    renderDueItems();
  });
}

/* ---- The rest of the form ---- */

function populateWorkshopSuggestions() {
  recordEls.workshopSuggestions.replaceChildren();
  for (const name of getWorkshopNames()) {
    const option = document.createElement("option");
    option.value = name;
    recordEls.workshopSuggestions.append(option);
  }
}

// One-tap chips for the workshops used most recently, across all vehicles.
function renderRecentWorkshops() {
  const latest = new Map();
  for (const vehicle of state.vehicles) {
    for (const record of vehicle.records) {
      const name = (record.workshop || "").trim();
      if (name && (record.date || "") > (latest.get(name) || "")) latest.set(name, record.date || "");
    }
  }
  const recent = [...latest.entries()].sort((a, b) => b[1].localeCompare(a[1])).slice(0, 4).map(([name]) => name);
  recordEls.recentWorkshops.hidden = !recent.length;
  recordEls.recentWorkshopChips.replaceChildren();
  for (const name of recent) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip chip-sm";
    chip.textContent = name;
    chip.addEventListener("click", () => {
      recordEls.serviceForm.workshop.value = name;
      dirty = true;
    });
    recordEls.recentWorkshopChips.append(chip);
  }
}

// Mark serviced: the items still due on that record, at the latest reading.
// The price is left out so an old one can't be saved by mistake.
function fillFrom(vehicle, source) {
  const pending = currentItems(vehicle, source).filter((item) => !item.done);
  if (!pending.length) return;
  const form = recordEls.serviceForm;
  const odometer = latestOdometer(vehicle);
  form.odometer.value = odometer || "";
  if (odometer) recordEls.odometerHint.textContent = `Last recorded: ${formatKm(odometer)}. Change it if it's different now.`;
  form.workshop.value = source.workshop || "";
  chosen = pending.map(({ name, category }) => ({
    name, category, nextDate: "", nextOdometer: "", done: false, auto: true, source: ""
  }));
  chosen.forEach(suggestFor);
  recordEls.formSubtitle.textContent = `${pending.map((item) => item.name).join(", ")}: filled in from last time. Check it, then save.`;
}

function initForm() {
  const vehicle = getVehicle(vehicleId);
  if (!vehicle) {
    // Unknown / missing vehicle — nothing to log against.
    window.location.href = "./index.html";
    return;
  }

  recordEls.formVehicleName.textContent = vehicle.name || "Unnamed vehicle";
  recordEls.formVehiclePlate.textContent = vehicle.plate || "";
  recordEls.formVehiclePlate.hidden = !vehicle.plate;
  populateWorkshopSuggestions();
  renderRecentWorkshops();

  const record = recordId ? vehicle.records.find((entry) => entry.id === recordId) : null;
  if (recordId && !record) {
    // Record was deleted elsewhere — fall back to adding a new one.
    window.location.href = returnHref;
    return;
  }

  for (const name of getItemNames()) {
    const option = document.createElement("option");
    option.value = name;
    recordEls.itemSuggestions.append(option);
  }

  revealForm(recordEls.serviceForm);
  if (record) {
    recordEls.serviceForm.date.value = record.date || "";
    recordEls.serviceForm.odometer.value = record.odometer || "";
    recordEls.serviceForm.workshop.value = record.workshop || "";
    recordEls.serviceForm.cost.value = record.cost || "";
    recordEls.serviceForm.details.value = record.details || "";
    chosen = record.items.map((item) => ({ ...item, auto: false, source: "" }));
  } else {
    recordEls.serviceDate.value = todayISO();
    // Show the last known reading as a starting point for the odometer.
    const lastOdo = latestOdometer(vehicle);
    if (lastOdo > 0) {
      recordEls.serviceForm.odometer.placeholder = String(lastOdo);
      recordEls.odometerHint.textContent = `Last recorded: ${formatKm(lastOdo)}`;
      recordEls.odometerHint.hidden = false;
    }
    const source = fromId && vehicle.records.find((entry) => entry.id === fromId);
    if (source) fillFrom(vehicle, source);
    // Date is prefilled to today, so start the cursor on the odometer.
    // Pointer devices only, to avoid popping the mobile keyboard on open.
    if (window.matchMedia("(pointer: fine)").matches) {
      recordEls.serviceForm.odometer.focus();
      recordEls.serviceForm.odometer.select();
    }
  }

  shownCategory = chosen.length ? chosen[0].category : getCategories()[0].key;
  renderCategoryChips();
  renderItemChips();
  renderDueItems();
}

recordEls.serviceForm.addEventListener("input", () => { dirty = true; });

recordEls.serviceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const vehicle = getVehicle(vehicleId);
  if (!vehicle) {
    window.location.href = "./index.html";
    return;
  }

  addTypedItem(); // typed but not added yet: it was meant to count
  if (!chosen.length) {
    recordEls.itemsError.hidden = false;
    recordEls.categoryChips.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }

  const form = new FormData(recordEls.serviceForm);
  const existing = recordId ? vehicle.records.find((entry) => entry.id === recordId) : null;
  const record = {
    ...(existing || { id: makeId(), vehicleId, createdAt: new Date().toISOString() }),
    date: form.get("date"),
    odometer: Number(form.get("odometer")),
    workshop: form.get("workshop").trim(),
    cost: Number(form.get("cost") || 0),
    details: form.get("details").trim(),
    items: chosen.map(({ name, category, nextDate, nextOdometer, done }) => ({
      name, category, nextDate, nextOdometer, done: Boolean(done)
    }))
  };

  await withButtonBusy(recordEls.submit, "Saving…", () => saveRecord(record));
  leave();
});

recordEls.cancel.addEventListener("click", tryLeave);
setupBackButton(() => (vehicleId ? returnHref : "./index.html"), () => dirty);

window.addEventListener("beforeunload", (event) => {
  if (dirty) {
    event.preventDefault();
    event.returnValue = "";
  }
});

// Known from the address, so the heading is right while the data loads.
if (recordId) {
  document.title = "Edit service record | Buku Rekod";
  recordEls.formHeading.textContent = "Edit service record";
  recordEls.formSubtitle.textContent = "Update what was done, where and for how much.";
  recordEls.submit.textContent = "Save changes";
} else {
  recordEls.formSubtitle.textContent = "Log what was done, where and for how much.";
}

renderSkeletonForm();
bootWithFallback(initForm);
