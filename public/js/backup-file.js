/* Builds and downloads the backup file. Used by backup.html and by the
   one-time upgrade.html. Requires core.js and every <app>.store.js. */

// 1: the garage as one document. 2: vehicles and records apart, reminders per
// item. Files from before 3.0.0 restore through the converter; a version-2
// file is refused by older versions of the app rather than misread.
const BACKUP_FORMAT = 2;
const BACKUP_APP = "buku-rekod";
// Files exported before the rename to Buku Rekod carry the old app tag.
// Same format, so they still restore.
const LEGACY_BACKUP_APPS = ["logbook"];

function backupFilename() {
  return `buku-rekod-backup-${todayISO()}.json`;
}

async function buildBackup() {
  const stores = {};
  for (const store of STORES) {
    const data = await readStoreData(store);
    if (data) stores[store.localKey] = data;
  }
  return {
    app: BACKUP_APP,
    // Before the upgrade this is still an old-format file, and says so: the
    // older app can restore it.
    formatVersion: Object.values(stores).some((data) => data.schema === GARAGE_SCHEMA) ? BACKUP_FORMAT : 1,
    appVersion: typeof APP_VERSION === "undefined" ? null : APP_VERSION,
    exportedAt: new Date().toISOString(),
    stores
  };
}

// Returns the file name.
function downloadBackup(payload) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = backupFilename();
  document.body.append(link);
  link.click();
  link.remove();
  // Revoke on the next tick so the download has taken the blob.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return link.download;
}
