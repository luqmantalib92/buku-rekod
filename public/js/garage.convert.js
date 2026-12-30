/* Garage storage converter: v1 (one document) -> v2 (one document per vehicle
   and per service record, with a reminder on every item).

   Pure: no DOM, no Firebase, no clock, no randomness. The same input always
   gives the same output, so running a migration twice can't duplicate data. */

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.GarageConvert = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const itemKey = (name) => String(name || "").trim().replace(/\s+/g, " ").toLowerCase();

  // Split on commas, except inside brackets or a number such as "10,000".
  function splitItemText(text) {
    const source = String(text || "");
    const parts = [];
    let depth = 0;
    let current = "";
    for (let i = 0; i < source.length; i += 1) {
      const char = source[i];
      if (char === "(" || char === "[") depth += 1;
      if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
      const inNumber = /\d/.test(source[i - 1] || "") && /^\d{3}(?!\d)/.test(source.slice(i + 1));
      if (char === "," && !depth && !inNumber) {
        parts.push(current);
        current = "";
      } else {
        current += char;
      }
    }
    parts.push(current);
    // An unclosed bracket would swallow the rest of the list: split plainly.
    const result = depth ? source.split(",") : parts;
    return result.map((part) => part.trim()).filter(Boolean);
  }

  // The app's original preset items. Older records use these names.
  const DEFAULT_ITEMS = [
    "Engine oil", "Oil filter", "Air filter", "Cabin/aircond filter",
    "Brake pads", "Brake fluid", "Coolant", "ATF/gearbox oil",
    "Battery", "Spark plugs", "Wipers", "Bulbs",
    "Tyre rotation", "Alignment & balancing", "New front tyre", "New back tyre", "New tyres"
  ];

  // Original preset -> the names it goes by in a customised list. Applied only
  // when the user's own list has every new name and no longer has the old one.
  const RENAMED = {
    "cabin/aircond filter": ["Cabin filter"],
    "atf/gearbox oil": ["ATF oil"],
    "spark plugs": ["Spark plug"],
    "wipers": ["Wiper"],
    "tyre rotation": ["Rotation"],
    "alignment & balancing": ["Alignment", "Balancing"],
    "new front tyre": ["Front tyre"],
    "new back tyre": ["Back tyre"],
    "new tyres": ["Tyres"]
  };

  function itemNamer(categories) {
    const own = new Map(categories.flatMap((c) => c.items || []).map((name) => [itemKey(name), name]));
    const known = new Set([...own.keys(), ...DEFAULT_ITEMS.map(itemKey)]);
    return {
      isKnown: (name) => known.has(itemKey(name)),
      current(name) {
        const key = itemKey(name);
        const renamed = RENAMED[key];
        if (!renamed || own.has(key) || !renamed.every((n) => own.has(itemKey(n)))) return [name];
        return renamed.map((n) => own.get(itemKey(n)));
      }
    };
  }

  function readVehicles(data) {
    if (Array.isArray(data.vehicles)) return data.vehicles;
    // The original single-vehicle format.
    if (data.vehicle || Array.isArray(data.records)) {
      return [{ ...(data.vehicle || { name: "My vehicle" }), records: data.records || [] }];
    }
    return [];
  }

  // Keep the existing id. Missing, unusable or repeated ids get one derived
  // from their position, which stays the same on every run.
  function takeId(wanted, fallback, used) {
    const usable = typeof wanted === "string" && wanted && !wanted.includes("/")
      && wanted !== "." && wanted !== ".." && !/^__.*__$/.test(wanted);
    let id = usable && !used.has(wanted) ? wanted : fallback;
    for (let n = 2; used.has(id); n += 1) id = `${fallback}-${n}`;
    used.add(id);
    return id;
  }

  function convertRecord(record, vehicleId, id, position, labelFor, namer) {
    const { id: _id, items, nextDate, nextOdometer, nextDone, category, ...rest } = record;
    const target = {
      category: category || "other",
      nextDate: nextDate || "",
      nextOdometer: nextOdometer || "",
      done: Boolean(nextDone)
    };
    const seen = new Set();
    const written = splitItemText(items);
    // Next to a recognised item, unrecognised text describes it (a tyre size, a
    // battery model): keep it as a detail, not something to be reminded about.
    // On its own, it is the item.
    const known = written.filter(namer.isKnown);
    const details = known.length ? written.filter((name) => !namer.isKnown(name)) : [];
    let names = (known.length ? known : written).flatMap(namer.current).filter((name) => {
      const key = itemKey(name);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // Without any item text, the reminder needs something to hang on.
    const named = names.length > 0;
    if (!named) names = [labelFor(target.category)];
    return {
      id,
      vehicleId,
      ...rest,
      position,
      // Untouched originals, so nothing is lost if a split was wrong.
      original: { items: items ?? "", category: category ?? "" },
      itemsNamed: named,
      details: details.join(", "),
      items: names.map((name) => ({ name, ...target }))
    };
  }

  function convertGarage(data) {
    const source = data || {};
    const categories = Array.isArray(source.categories) ? source.categories : [];
    const labelFor = (key) => (categories.find((entry) => entry.key === key) || {}).label
      || DEFAULT_LABELS[key] || "Other";
    const namer = itemNamer(categories);
    const usedVehicles = new Set();
    const usedRecords = new Set();
    const vehicles = [];
    const records = [];
    readVehicles(source).forEach((vehicle, v) => {
      const { id, records: list, ...details } = vehicle;
      const vehicleId = takeId(id, `vehicle-${v + 1}`, usedVehicles);
      vehicles.push({ id: vehicleId, ...details });
      (Array.isArray(list) ? list : []).forEach((record, r) => {
        const recordId = takeId(record.id, `${vehicleId}-record-${r + 1}`, usedRecords);
        records.push(convertRecord(record, vehicleId, recordId, r, labelFor, namer));
      });
    });
    return {
      schema: 2,
      main: { settings: source.settings || {}, categories },
      vehicles,
      records
    };
  }

  const DEFAULT_LABELS = {
    "engine-oil": "Engine & oil",
    "brakes-fluids": "Brakes & fluids",
    "electrical-wear": "Electrical & wear",
    "tyres-alignment": "Tyres & alignment"
  };

  // Newest first: service date, then when it was logged, then saved order.
  function newestFirst(a, b) {
    return (b.date || "").localeCompare(a.date || "")
      || (b.createdAt || "").localeCompare(a.createdAt || "")
      || (a.position || 0) - (b.position || 0);
  }

  // The last time each item was done on a vehicle: Map of itemKey -> item.
  function latestItems(records, vehicleId) {
    const latest = new Map();
    for (const record of records.filter((r) => r.vehicleId === vehicleId).sort(newestFirst)) {
      for (const item of record.items) {
        const key = itemKey(item.name);
        if (!latest.has(key)) latest.set(key, { ...item, recordId: record.id, date: record.date });
      }
    }
    return latest;
  }

  // The newest record containing an item decides that item's reminder, even if
  // the answer is "none".
  function itemReminders(records, vehicleId) {
    return [...latestItems(records, vehicleId).values()]
      .filter((item) => !item.done && (item.nextDate || item.nextOdometer));
  }

  return { convertGarage, itemReminders, latestItems, newestFirst, splitItemText, itemKey, readVehicles };
});
