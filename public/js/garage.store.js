/* Vehicle Log data module — the garage domain: vehicles, service records,
   categories, service intervals and reminders.

   Auth, boot, persistence plumbing and the shared dialogs live in core.js;
   this file only describes the garage's own data and rules, then registers
   itself with defineStore() at the bottom. Where it is stored is garage.sync.js.
   Requires core.js, garage.convert.js and garage.sync.js first.

   In memory each vehicle carries its own records[]. A record is one visit:
     { id, vehicleId, date, odometer, workshop, cost, details, notes, createdAt,
       items: [{ name, category, nextDate, nextOdometer, done }] }
   Each item has its own reminder; logging the same item again replaces it. */

const GARAGE_LOCAL_KEY = "vehicle-service-log:v1";

const state = {
  vehicles: [],
  settings: { leadDays: {} },
  categories: []
};

/* ---- Formatting ---- */

function formatKm(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "-";
  return `${number.toLocaleString("en-MY")} km`;
}

// Fill an element with a big odometer readout: the number, then a small
// "km" unit. "-" when there's no reading.
function renderKmMetric(el, value) {
  const number = Number(value);
  el.replaceChildren();
  if (!Number.isFinite(number) || number <= 0) {
    el.textContent = "-";
    return;
  }
  const unit = document.createElement("small");
  unit.textContent = "km";
  el.append(number.toLocaleString("en-MY"), unit);
}

// "31 Jan 2027 or 40,000 km", or "" when nothing is set.
function dueTargets(item) {
  return [
    item.nextDate ? formatDate(item.nextDate) : "",
    item.nextOdometer ? formatKm(item.nextOdometer) : ""
  ].filter(Boolean).join(" or ");
}

function formatMoney(value) {
  const number = Number(value || 0);
  return new Intl.NumberFormat("en-MY", {
    style: "currency",
    currency: "MYR"
  }).format(number);
}

/* ---- Data model ---- */

function normalizeVehicle(vehicle) {
  const source = vehicle || {};
  return {
    ...source,
    id: source.id || makeId(),
    name: source.name || "",
    plate: source.plate || "",
    odometer: Number(source.odometer || 0),
    odometerDate: source.odometerDate || "",
    model: source.model || "",
    image: source.image || "",
    roadTaxExpiry: source.roadTaxExpiry || "",
    insuranceExpiry: source.insuranceExpiry || "",
    createdAt: source.createdAt || new Date().toISOString(),
    records: Array.isArray(source.records) ? source.records : []
  };
}

// Approx decoded byte size of a data URL (base64 payload is ~4/3 of bytes).
function dataUrlBytes(dataUrl) {
  const comma = dataUrl.indexOf(",");
  return Math.ceil((dataUrl.length - comma - 1) * 3 / 4);
}

const IMAGE_MAX_INPUT_BYTES = 15 * 1024 * 1024; // reject huge originals (15 MB)
const IMAGE_TARGET_BYTES = 80 * 1024;           // compress down to ~80 KB
const IMAGE_START_SIZE = 640;                   // starting max dimension (px)
const IMAGE_MIN_SIZE = 240;                     // don't degrade below this

// Gatekeeper: validate an uploaded image, then resize + JPEG-compress it,
// stepping quality/dimensions down until it fits IMAGE_TARGET_BYTES, so photos
// live inline in Firestore/localStorage (no paid Storage) without blowing the
// 1 MB doc budget. Resolves { dataUrl, bytes }; rejects with a user message.
function fileToResizedDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type || !file.type.startsWith("image/")) {
      reject(new Error("That's not an image. Please choose a photo (JPG, PNG, HEIC…)."));
      return;
    }
    if (file.size > IMAGE_MAX_INPUT_BYTES) {
      reject(new Error(`That image is ${Math.round(file.size / (1024 * 1024))} MB — please choose one under 15 MB.`));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("That image looks corrupted or unsupported."));
      img.onload = () => {
        if (!img.width || !img.height) {
          reject(new Error("That image has no dimensions."));
          return;
        }

        const encode = (maxSize, quality) => {
          const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          canvas.getContext("2d").drawImage(img, 0, 0, w, h);
          return canvas.toDataURL("image/jpeg", quality);
        };

        let maxSize = IMAGE_START_SIZE;
        let quality = 0.8;
        let dataUrl = encode(maxSize, quality);

        // Step down quality first, then dimensions, until under target.
        for (let guard = 0; guard < 16 && dataUrlBytes(dataUrl) > IMAGE_TARGET_BYTES; guard += 1) {
          if (quality > 0.45) {
            quality -= 0.1;
          } else if (maxSize > IMAGE_MIN_SIZE) {
            maxSize = Math.max(IMAGE_MIN_SIZE, Math.round(maxSize * 0.8));
            quality = 0.7;
          } else {
            break; // as small as we'll go
          }
          dataUrl = encode(maxSize, quality);
        }

        resolve({ dataUrl, bytes: dataUrlBytes(dataUrl) });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// Accepts the current format and, through the converter, both older ones.
function ingestGarage(data) {
  const garage = toCurrentGarage(data || {});
  state.vehicles = garage.vehicles.map((vehicle) => normalizeVehicle({
    ...vehicle,
    records: garage.records.filter((record) => record.vehicleId === vehicle.id)
  }));
  state.settings = normalizeSettings(garage.main.settings);
  state.categories = normalizeCategories(garage.main.categories);
}

// A vehicle's own document: everything but its records.
function vehicleDoc(vehicle) {
  const { records, ...details } = vehicle;
  return details;
}

function serializeGarage() {
  return {
    schema: GARAGE_SCHEMA,
    main: { settings: state.settings, categories: state.categories },
    vehicles: state.vehicles.map(vehicleDoc),
    records: state.vehicles.flatMap((vehicle) => vehicle.records)
  };
}

/* ---- Saves: change the state, then send only what changed ---- */

// `editedAt` tells an entry the user has touched since the move from one that
// is still as migrated (see findOldVersionSaves).
function stamp() {
  return new Date().toISOString();
}

// Replace a vehicle's details, or add the vehicle.
async function saveVehicle(vehicle) {
  vehicle.editedAt = stamp();
  if (!getVehicle(vehicle.id)) state.vehicles.push(vehicle);
  await persist([{ set: ["vehicles", vehicle.id], data: vehicleDoc(vehicle) }]);
}

async function updateVehicle(id, fields) {
  const change = { ...fields, editedAt: stamp() };
  Object.assign(getVehicle(id), change);
  await persist([{ update: ["vehicles", id], data: change }]);
}

async function deleteVehicle(id) {
  const vehicle = getVehicle(id);
  state.vehicles = state.vehicles.filter((entry) => entry.id !== id);
  await persist([
    { delete: ["vehicles", id] },
    ...vehicle.records.map((record) => ({ delete: ["records", record.id] }))
  ]);
}

// Add or replace a record. A reading above the vehicle's last one moves its
// odometer along too.
async function saveRecord(record) {
  const vehicle = getVehicle(record.vehicleId);
  const saved = { ...record, editedAt: stamp() };
  const ops = [{ set: ["records", record.id], data: saved }];
  if (Number(saved.odometer) > latestOdometer(vehicle)) {
    const reading = { odometer: Number(saved.odometer), odometerDate: saved.date, editedAt: saved.editedAt };
    Object.assign(vehicle, reading);
    ops.push({ update: ["vehicles", vehicle.id], data: reading });
  }
  vehicle.records = [saved, ...vehicle.records.filter((entry) => entry.id !== saved.id)];
  await persist(ops);
}

async function deleteRecord(vehicleId, recordId) {
  const vehicle = getVehicle(vehicleId);
  vehicle.records = vehicle.records.filter((record) => record.id !== recordId);
  await persist([{ delete: ["records", recordId] }]);
}

async function saveGarageSettings(settings) {
  state.settings = settings;
  await persist([{ main: { settings } }]);
}

// `renames` maps an old item's key to its new name; records follow, so a
// renamed item keeps clearing its own reminder.
async function saveCategories(categories, renames = new Map()) {
  state.categories = categories;
  const ops = [{ main: { categories } }];
  for (const record of recordsWithItems(renames)) {
    record.items = record.items.map((item) => ({ ...item, name: renames.get(GarageConvert.itemKey(item.name)) || item.name }));
    record.editedAt = stamp();
    ops.push({ set: ["records", record.id], data: record });
  }
  await persist(ops);
}

function recordsWithItems(keys) {
  return state.vehicles.flatMap((vehicle) => vehicle.records)
    .filter((record) => record.items.some((item) => keys.has(GarageConvert.itemKey(item.name))));
}

function getVehicle(id) {
  return state.vehicles.find((vehicle) => vehicle.id === id) || null;
}

// Vehicles in display order (by name).
function sortedVehicles() {
  return [...state.vehicles].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
}

/* The vehicle Home is showing. Remembered per device (it's a view choice,
   not data), falling back to the first vehicle when unset or deleted. */

const SELECTED_VEHICLE_KEY = "buku-rekod:selected-vehicle";

function selectedVehicle() {
  let id = null;
  try { id = localStorage.getItem(SELECTED_VEHICLE_KEY); } catch { /* not critical */ }
  return (id && getVehicle(id)) || sortedVehicles()[0] || null;
}

function selectVehicle(id) {
  try { localStorage.setItem(SELECTED_VEHICLE_KEY, id); } catch { /* not critical */ }
}

function latestOdometer(vehicle) {
  return Math.max(
    Number(vehicle.odometer || 0),
    ...vehicle.records.map((record) => Number(record.odometer || 0)),
    0
  );
}

/* ---- Service categories (groups) ---- */

// Built-in seed. Used until the user customizes categories (then their saved
// list in state.categories takes over). getCategories() is the source of truth.
const DEFAULT_CATEGORIES = [
  { key: "engine-oil", label: "Engine & oil", lead: 30, items: ["Engine oil", "Oil filter", "Air filter", "Cabin/aircond filter"] },
  { key: "brakes-fluids", label: "Brakes & fluids", lead: 30, items: ["Brake pads", "Brake fluid", "Coolant", "ATF/gearbox oil"] },
  { key: "electrical-wear", label: "Electrical & wear", lead: 30, items: ["Battery", "Spark plugs", "Wipers", "Bulbs"] },
  { key: "tyres-alignment", label: "Tyres & alignment", lead: 30, items: ["Tyre rotation", "Alignment & balancing", "New front tyre", "New back tyre", "New tyres"] },
  { key: "other", label: "Other", lead: 30, items: [] }
];

function getCategories() {
  return state.categories.length ? state.categories : DEFAULT_CATEGORIES;
}

function normalizeCategories(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) => ({
      key: entry.key || makeId(),
      label: String(entry.label || "").trim(),
      lead: Number.isFinite(Number(entry.lead)) ? Number(entry.lead) : 30,
      items: Array.isArray(entry.items) ? entry.items.map(String) : []
    }))
    .filter((entry) => entry.label);
}

function categoryLabel(key) {
  const category = getCategories().find((entry) => entry.key === key);
  return category ? category.label : "Other";
}

// Days before a due date to start warning, per category: user override wins,
// then the category default, then the global fallback.
function leadDaysFor(key) {
  const override = Number(state.settings?.leadDays?.[key]);
  if (Number.isFinite(override) && override >= 0) return override;
  const category = getCategories().find((entry) => entry.key === key);
  return category && Number.isFinite(category.lead) ? category.lead : DUE_SOON_DAYS;
}

function normalizeSettings(settings) {
  const leadDays = {};
  const source = (settings && settings.leadDays) || {};
  for (const key of Object.keys(source)) {
    const value = Number(source[key]);
    if (Number.isFinite(value) && value >= 0) leadDays[key] = value;
  }
  return { leadDays };
}

/* ---- Next-service suggestions ----
   Approximate maintenance intervals for common items: `months` = calendar
   time, `km` = distance. These are sensible generic defaults, not specific to
   any make/model — the user can always edit the suggested values. */
const SERVICE_INTERVALS = {
  "engine oil": { months: 6, km: 10000 },
  "oil filter": { months: 6, km: 10000 },
  "air filter": { months: 12, km: 20000 },
  "cabin/aircond filter": { months: 12, km: 15000 },
  "brake pads": { months: 24, km: 40000 },
  "brake fluid": { months: 24, km: 40000 },
  "coolant": { months: 24, km: 40000 },
  "atf/gearbox oil": { months: 48, km: 40000 },
  "battery": { months: 36, km: 60000 },
  "spark plugs": { months: 36, km: 40000 },
  "wipers": { months: 12, km: 0 },
  "tyre rotation": { months: 6, km: 10000 },
  "alignment & balancing": { months: 12, km: 20000 },
  "new front tyre": { months: 36, km: 40000 },
  "new back tyre": { months: 36, km: 40000 },
  "new tyres": { months: 36, km: 40000 }
};

// The same work under the names used in customised lists.
Object.assign(SERVICE_INTERVALS, {
  "cabin filter": SERVICE_INTERVALS["cabin/aircond filter"],
  "atf oil": SERVICE_INTERVALS["atf/gearbox oil"],
  "spark plug": SERVICE_INTERVALS["spark plugs"],
  "wiper": SERVICE_INTERVALS["wipers"],
  "rotation": SERVICE_INTERVALS["tyre rotation"],
  "alignment": SERVICE_INTERVALS["alignment & balancing"],
  "balancing": SERVICE_INTERVALS["alignment & balancing"],
  "front tyre": SERVICE_INTERVALS["new front tyre"],
  "back tyre": SERVICE_INTERVALS["new back tyre"],
  "tyres": SERVICE_INTERVALS["new tyres"]
});

// Add whole months to a YYYY-MM-DD string, clamping day overflow (e.g. Jan 31
// + 1 month → Feb 28/29). Returns "" if the input is empty/invalid.
function addMonthsToDate(dateStr, months) {
  if (!dateStr) return "";
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  const day = d.getDate();
  d.setMonth(d.getMonth() + months);
  if (d.getDate() < day) d.setDate(0);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function daysBetween(from, to) {
  return Math.round((new Date(`${to}T00:00:00`) - new Date(`${from}T00:00:00`)) / 86400000);
}

function addDaysToDate(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

// `to` as "n whole months after `from`", or null when it isn't.
function wholeMonths(from, to) {
  const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
  return months > 0 && addMonthsToDate(from, months) === to ? months : null;
}

// When is this item next due? The gap used last time on this vehicle wins (a
// scooter's oil isn't a car's), then the general interval for the item.
// Returns { nextDate, nextOdometer, source } with "" for anything unknown;
// source is "history" | "typical" | "".
function suggestItemNext(vehicle, { name, date, odometer, exceptRecord }) {
  const key = GarageConvert.itemKey(name);
  const odo = Number(odometer) || 0;
  const previous = [...vehicle.records].sort(GarageConvert.newestFirst)
    .filter((record) => record.id !== exceptRecord)
    .map((record) => ({ record, item: record.items.find((item) => GarageConvert.itemKey(item.name) === key) }))
    .find(({ item }) => item && (item.nextDate || item.nextOdometer));

  if (previous) {
    const { record, item } = previous;
    let nextDate = "";
    if (date && record.date && item.nextDate > record.date) {
      const months = wholeMonths(record.date, item.nextDate);
      nextDate = months ? addMonthsToDate(date, months) : addDaysToDate(date, daysBetween(record.date, item.nextDate));
    }
    const km = Number(item.nextOdometer) - Number(record.odometer);
    const nextOdometer = odo && Number(record.odometer) && km > 0 ? odo + km : "";
    if (nextDate || nextOdometer) return { nextDate, nextOdometer, source: "history" };
  }

  const typical = SERVICE_INTERVALS[key];
  if (!typical) return { nextDate: "", nextOdometer: "", source: "" };
  return {
    nextDate: typical.months ? addMonthsToDate(date, typical.months) : "",
    nextOdometer: typical.km && odo ? odo + typical.km : "",
    source: "typical"
  };
}

// Every item name in use, for suggesting while typing.
function getItemNames() {
  const names = new Map();
  for (const name of [
    ...getCategories().flatMap((category) => category.items),
    ...state.vehicles.flatMap((v) => v.records).flatMap((r) => r.items).map((item) => item.name)
  ]) {
    const key = GarageConvert.itemKey(name);
    if (!names.has(key)) names.set(key, name);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

/* ---- Reminders (in-app) ---- */

const DUE_SOON_DAYS = 30;

// Start warning when the next-service odometer is this close (km).
const KM_DUE_SOON = 1000;

const STATUS_RANK = { ok: 0, upcoming: 0, "due-soon": 1, overdue: 2 };

// Next-service status for one item, by date and/or odometer: null when
// there's nothing to track or it's been marked serviced. Otherwise
// { days, kmLeft, status, by } — status is "overdue" | "due-soon" | "upcoming"
// (the worse of the two signals) and `by` says which signal drove it.
function itemNextStatus(item, currentOdometer) {
  if (!item || item.done) return null;

  let days = null;
  let dateStatus = null;
  if (item.nextDate) {
    days = daysUntil(item.nextDate);
    if (days !== null) {
      if (days < 0) dateStatus = "overdue";
      else if (days <= leadDaysFor(item.category || "other")) dateStatus = "due-soon";
      else dateStatus = "upcoming";
    }
  }

  let kmLeft = null;
  let kmStatus = null;
  const nextOdo = Number(item.nextOdometer);
  const currentOdo = Number(currentOdometer);
  if (Number.isFinite(nextOdo) && nextOdo > 0 && Number.isFinite(currentOdo) && currentOdo > 0) {
    kmLeft = nextOdo - currentOdo;
    if (kmLeft < 0) kmStatus = "overdue";
    else if (kmLeft <= KM_DUE_SOON) kmStatus = "due-soon";
    else kmStatus = "upcoming";
  }

  if (dateStatus === null && kmStatus === null) return null;
  let by = "date";
  let status = dateStatus;
  if (kmStatus !== null && (dateStatus === null || STATUS_RANK[kmStatus] > STATUS_RANK[dateStatus])) {
    by = "km";
    status = kmStatus;
  }
  return { days, kmLeft, status, by };
}

// What a vehicle needs next, one entry per item, except that items from the
// same visit due at the same time share an entry. Overdue first, then soonest.
function vehicleReminders(vehicle) {
  const currentOdo = latestOdometer(vehicle);
  const groups = new Map();
  for (const item of GarageConvert.itemReminders(vehicle.records, vehicle.id)) {
    const next = itemNextStatus(item, currentOdo);
    if (!next) continue;
    const key = [item.recordId, item.nextDate, item.nextOdometer].join("|");
    const status = next.status === "upcoming" ? "ok" : next.status;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, {
        recordId: item.recordId,
        category: item.category,
        categories: [item.category],
        items: [item.name],
        nextDate: item.nextDate,
        nextOdometer: item.nextOdometer,
        days: next.days,
        kmLeft: next.kmLeft,
        by: next.by,
        status
      });
      continue;
    }
    group.items.push(item.name);
    if (!group.categories.includes(item.category)) group.categories.push(item.category);
    // Lead times differ per category: the most urgent one speaks for the row.
    if (STATUS_RANK[status] > STATUS_RANK[group.status]) {
      group.status = status;
      group.by = next.by;
    }
  }
  return [...groups.values()]
    .map((group) => ({ ...group, label: group.categories.map(categoryLabel).join(", ") }))
    .sort((a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status] || (a.days ?? 9999) - (b.days ?? 9999));
}

// The items on this record that still decide a reminder: not logged again
// since, and with something due.
function currentItems(vehicle, record) {
  return [...GarageConvert.latestItems(vehicle.records, vehicle.id).values()]
    .filter((item) => item.recordId === record.id && (item.nextDate || item.nextOdometer));
}

/* ---- Vehicle-level expiries (road tax & insurance) ---- */

const EXPIRY_LEAD_DAYS = 30;

// Road tax / insurance status entries for a vehicle. Dates the user hasn't
// set are skipped. status is "ok" | "due-soon" | "overdue".
function vehicleExpiries(vehicle) {
  const entries = [];
  for (const [field, label] of [["roadTaxExpiry", "Road tax"], ["insuranceExpiry", "Insurance"]]) {
    const date = vehicle[field];
    if (!date) continue;
    const days = daysUntil(date);
    if (days === null) continue;
    let status = "ok";
    if (days < 0) status = "overdue";
    else if (days <= EXPIRY_LEAD_DAYS) status = "due-soon";
    entries.push({ field, label, date, days, status });
  }
  return entries;
}

/* ---- Garage actions ---- */

// Quick odometer update (no service record needed) — keeps km-based
// reminders honest between services. Resolves true if a value was saved.
async function promptOdometerUpdate(vehicleId) {
  const vehicle = getVehicle(vehicleId);
  if (!vehicle) return false;
  const current = latestOdometer(vehicle);

  const value = await promptDialog({
    title: "Update odometer",
    message: current > 0
      ? `Last saved reading: ${formatKm(current)}.`
      : "Enter the current odometer reading.",
    label: "Current odometer (km)",
    value: current > 0 ? String(current) : "",
    confirmLabel: "Save",
    inputAttrs: { type: "number", min: "0", step: "1", inputmode: "numeric", required: "required" }
  });
  if (value === null) return false;

  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return false;
  // Fresh data may have replaced the list while the dialog was open.
  if (!getVehicle(vehicleId)) return false;
  await updateVehicle(vehicleId, { odometer: number, odometerDate: todayISO() });
  return true;
}

// Unique, sorted workshop names across all records — powers the workshop
// autocomplete suggestions.
function getWorkshopNames() {
  const names = new Set();
  for (const vehicle of state.vehicles) {
    for (const record of vehicle.records) {
      const workshop = (record.workshop || "").trim();
      if (workshop) names.add(workshop);
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/* ---- Registration ---- */

defineStore({
  label: "Vehicles",
  localKey: GARAGE_LOCAL_KEY,
  docPath: (uid) => ["users", uid, "garage", "main"],
  ingest: ingestGarage,
  serialize: serializeGarage,
  isCurrent: (data) => data.schema === GARAGE_SCHEMA,
  remote: {
    load: loadGarage,
    save: saveGarage,
    readRaw: readGarageRaw,
    replace: async (data) => {
      const garage = toCurrentGarage(data);
      await replaceGarage(garage);
      return garage;
    }
  },
  // Local mode upgrades in place on the first save, keeping the old copy.
  beforeLocalSave: () => {
    const old = localStorage.getItem(GARAGE_LOCAL_KEY);
    if (old && JSON.parse(old).schema !== GARAGE_SCHEMA) localStorage.setItem(`${GARAGE_LOCAL_KEY}:before-v3`, old);
  },
  reset: () => {
    state.vehicles = [];
    state.settings = { leadDays: {} };
    state.categories = [];
  }
});
