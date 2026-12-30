/* Where the garage lives in Firestore, and how it gets there.

     users/{uid}/vehicles/{id}   one document per vehicle (details + photo)
     users/{uid}/records/{id}    one document per service record
     users/{uid}/garage/v2       settings, categories, and proof the move is done
     users/{uid}/garage/main     the old all-in-one document, never written here

   Each save touches only the documents that changed, so two devices can't
   overwrite each other's records. garage/v2 is written in the same transaction
   as everything else, so the move from garage/main either finished or never
   happened. Requires core.js and garage.convert.js. */

const GARAGE_SCHEMA = 2;

// No garage/v2 yet and nothing to move: the first save creates it.
let garageIsNew = false;

function garageRefs() {
  const user = appState.db.collection("users").doc(appState.user.uid);
  return {
    legacy: user.collection("garage").doc("main"),
    main: user.collection("garage").doc("v2"),
    vehicles: user.collection("vehicles"),
    records: user.collection("records")
  };
}

function garageError(code, message) {
  return Object.assign(new Error(message), { code });
}

// Any saved garage (old or new shape) as the new shape.
function toCurrentGarage(data) {
  return data && data.schema === GARAGE_SCHEMA ? data : GarageConvert.convertGarage(data);
}

function docsOf(snapshot) {
  return snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
}

/* ---- Load ---- */

// Throws "needs-upgrade" when only the old document exists, and "unavailable"
// when neither the server nor this device's copy can say. Never guesses that a
// garage is empty: that would look like lost data.
async function loadGarage() {
  const refs = garageRefs();
  const [main, vehicles, records] = await readThrough((options) =>
    Promise.all([refs.main, refs.vehicles, refs.records].map((ref) => ref.get(options))));

  if (main.exists) {
    if (main.metadata.fromCache && vehicles.empty) throw garageError("unavailable", "Offline with no saved copy.");
    garageIsNew = false;
    const { settings, categories } = main.data();
    return {
      schema: GARAGE_SCHEMA,
      main: { settings: settings || {}, categories: categories || [] },
      vehicles: docsOf(vehicles),
      records: docsOf(records)
    };
  }

  const legacy = main.metadata.fromCache ? null : await refs.legacy.get({ source: "server" });
  if (!legacy) throw garageError("unavailable", "Couldn't reach your data.");
  if (legacy.exists) throw garageError("needs-upgrade", "This garage still uses the old storage.");
  garageIsNew = true;
  return { schema: GARAGE_SCHEMA, main: { settings: {}, categories: [] }, vehicles: [], records: [] };
}

/* ---- Save ----
   ops: { set: [collection, id], data }     create or replace a document
        { update: [collection, id], data }  change some fields; fails if the
                                            document was deleted elsewhere
        { delete: [collection, id] }
        { main: { settings | categories } } */

async function saveGarage(ops) {
  const refs = garageRefs();
  const batch = appState.db.batch();
  const refOf = ([collection, id]) => refs[collection].doc(id);
  for (const op of ops) {
    if (op.set) batch.set(refOf(op.set), op.data);
    else if (op.update) batch.update(refOf(op.update), op.data);
    else if (op.delete) batch.delete(refOf(op.delete));
    else if (op.main) batch.set(refs.main, op.main, { mergeFields: Object.keys(op.main) });
  }
  if (garageIsNew) batch.set(refs.main, { schema: GARAGE_SCHEMA }, { merge: true });
  await settleWrite(batch.commit(), refs.main);
}

/* ---- What the old document looked like ----
   Kept in garage/v2 so a save from a device still running the old version can
   be spotted later. */

function shortHash(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

function legacySavedAt(snapshot) {
  const stamp = snapshot.exists && snapshot.data().updatedAt;
  return stamp && stamp.toMillis ? stamp.toMillis() : 0;
}

function legacyData(snapshot) {
  if (!snapshot.exists) return null;
  const { updatedAt, ...data } = snapshot.data();
  return data;
}

// Hashes of the raw entries, so a change to the converter or to the category
// list never looks like an edited record. Blank fields are left out: the old
// version fills them in whenever it saves.
function hashById(converted, raw) {
  const text = (entry) => JSON.stringify(Object.entries(entry).filter(([, value]) => value).sort());
  return Object.fromEntries(converted.map((entry, i) => [entry.id, shortHash(text(raw[i]))]));
}

function legacyFingerprint(snapshot) {
  if (!snapshot.exists) return null;
  const data = legacyData(snapshot);
  const converted = GarageConvert.convertGarage(data);
  const raw = GarageConvert.readVehicles(data);
  return {
    savedAt: legacySavedAt(snapshot),
    vehicles: hashById(converted.vehicles, raw.map(({ records, odometer, odometerDate, ...details }) => details)),
    records: hashById(converted.records, raw.flatMap((v) => (Array.isArray(v.records) ? v.records : [])))
  };
}

/* ---- Replace everything (the move, and restoring a backup) ----
   One transaction: all of it lands or none of it does, and it needs a
   connection, so it can't be left half-queued on a phone. */

async function replaceGarage(garage, { moving = null } = {}) {
  const refs = garageRefs();
  const [oldVehicles, oldRecords] = await Promise.all(
    [refs.vehicles, refs.records].map((ref) => ref.get({ source: "server" })));

  await appState.db.runTransaction(async (tx) => {
    const [main, legacy] = [await tx.get(refs.main), await tx.get(refs.legacy)];
    if (moving) {
      if (main.exists) throw garageError("already-upgraded", "Another device already finished this.");
      if (legacySavedAt(legacy) !== moving.savedAt) {
        throw garageError("legacy-changed", "Your data changed on another device.");
      }
    }
    for (const [ref, old, list] of [
      [refs.vehicles, oldVehicles, garage.vehicles],
      [refs.records, oldRecords, garage.records]
    ]) {
      const keep = new Set(list.map((entry) => entry.id));
      for (const doc of old.docs) if (!keep.has(doc.id)) tx.delete(doc.ref);
      for (const entry of list) tx.set(ref.doc(entry.id), entry);
    }
    tx.set(refs.main, {
      schema: GARAGE_SCHEMA,
      settings: garage.main.settings || {},
      categories: garage.main.categories || [],
      legacy: legacyFingerprint(legacy)
    });
  });
  garageIsNew = false;
}

/* ---- The move ---- */

function garageTotals(garage) {
  return {
    vehicles: garage.vehicles.length,
    records: garage.records.length,
    cents: garage.records.reduce((sum, record) => sum + Math.round(Number(record.cost || 0) * 100), 0)
  };
}

function legacyTotals(data) {
  const vehicles = GarageConvert.readVehicles(data);
  return garageTotals({ vehicles, records: vehicles.flatMap((v) => (Array.isArray(v.records) ? v.records : [])) });
}

const sameTotals = (a, b) => ["vehicles", "records", "cents"].every((key) => a[key] === b[key]);

// What the upgrade page works from. null when there's nothing to move.
async function readLegacyGarage() {
  const refs = garageRefs();
  const [main, legacy] = await Promise.all([refs.main, refs.legacy].map((ref) => ref.get({ source: "server" })));
  if (main.exists || !legacy.exists) return null;
  const data = legacyData(legacy);
  return { data, savedAt: legacySavedAt(legacy), garage: GarageConvert.convertGarage(data) };
}

async function moveGarage(legacy) {
  const before = legacyTotals(legacy.data);
  if (!sameTotals(before, garageTotals(legacy.garage))) {
    throw garageError("mismatch", "The converted records don't add up, so nothing was changed.");
  }
  await replaceGarage(legacy.garage, { moving: legacy });
  const after = garageTotals(await loadGarage());
  if (!sameTotals(before, after)) {
    throw garageError("verify", "The update finished but the counts don't match. Keep your backup and don't add records yet.");
  }
  return after;
}

/* ---- Saves made by a device still on the old version ---- */

// What the old document gained since the move, or null. `edited` holds entries
// changed there and untouched here; ones changed in both places are only
// counted (`conflicts`), never overwritten. `readings` are higher odometers.
async function findOldVersionSaves() {
  const refs = garageRefs();
  const [main, legacy] = await Promise.all([refs.main, refs.legacy].map((ref) => ref.get({ source: "server" })));
  const known = (main.exists && main.data().legacy) || { savedAt: 0, vehicles: {}, records: {} };
  if (!main.exists || !legacy.exists || legacySavedAt(legacy) === known.savedAt) return null;

  const converted = GarageConvert.convertGarage(legacyData(legacy));
  const now = legacyFingerprint(legacy);
  const found = { added: { vehicles: [], records: [] }, edited: { vehicles: [], records: [] }, conflicts: 0, readings: [], fingerprint: now };
  for (const kind of ["vehicles", "records"]) {
    const current = new Map(docsOf(await refs[kind].get({ source: "server" })).map((entry) => [entry.id, entry]));
    for (const entry of converted[kind]) {
      const { id } = entry;
      if (kind === "vehicles" && current.has(id) && Number(entry.odometer) > Number(current.get(id).odometer || 0)) {
        found.readings.push({ id, odometer: Number(entry.odometer), odometerDate: entry.odometerDate || "" });
      }
      if (!(id in known[kind])) {
        // Already here means it was brought in or restored before.
        if (!current.has(id)) found.added[kind].push(entry);
      } else if (known[kind][id] !== now[kind][id] && current.has(id)) {
        if (current.get(id).editedAt) found.conflicts += 1;
        else found.edited[kind].push(entry);
      }
    }
  }
  return found;
}

// Bring them in (or not), and remember this version of the old document so
// the question isn't asked again.
async function settleOldVersionSaves(found, bringIn) {
  const refs = garageRefs();
  const batch = appState.db.batch();
  if (bringIn) {
    for (const kind of ["vehicles", "records"]) {
      for (const entry of [...found.added[kind], ...found.edited[kind]]) {
        batch.set(refs[kind].doc(entry.id), entry);
      }
    }
    for (const { id, ...reading } of found.readings) batch.update(refs.vehicles.doc(id), reading);
  }
  batch.update(refs.main, { legacy: found.fingerprint });
  await batch.commit();
}

/* ---- Raw access for backup & restore ---- */

async function readGarageRaw() {
  try {
    const garage = await loadGarage();
    return garageIsNew ? null : garage;
  } catch (error) {
    if (error.code !== "needs-upgrade") throw error;
    return legacyData(await garageRefs().legacy.get({ source: "server" }));
  }
}
