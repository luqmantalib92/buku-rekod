/* One-time move from the old single document to per-record storage
   (upgrade.html). Every garage page sends you here when the move hasn't been
   done, or when it can't tell because the data can't be reached. The move
   itself is moveGarage() in garage.sync.js. */

const upgradeEls = {
  sub: document.querySelector("#upgradeSub"),
  steps: document.querySelector("#upgradeSteps"),
  backup: document.querySelector("#upgradeBackup"),
  backupStatus: document.querySelector("#upgradeBackupStatus"),
  review: document.querySelector("#upgradeReview"),
  reviewList: document.querySelector("#upgradeReviewList"),
  run: document.querySelector("#upgradeRun"),
  status: document.querySelector("#upgradeStatus"),
  retry: document.querySelector("#upgradeRetry"),
  done: document.querySelector("#upgradeDone"),
  doneText: document.querySelector("#upgradeDoneText")
};

let legacy = null;           // { data, savedAt, garage }
let backedUp = false;
const dismissed = new Set(); // items the user chose not to bring back

function setUpgradeStatus(message, isError) {
  upgradeEls.status.hidden = !message;
  upgradeEls.status.textContent = message || "";
  upgradeEls.status.classList.toggle("is-error", Boolean(isError));
}

function goHome() {
  window.location.replace("./index.html");
}

function countText({ vehicles, records }) {
  return `${vehicles} vehicle${vehicles === 1 ? "" : "s"} and ${records} service record${records === 1 ? "" : "s"}`;
}

// Until now only the newest record in each category could show a reminder, so
// items on any other record have been hidden.
function hiddenReminders() {
  const found = [];
  for (const vehicle of state.vehicles) {
    const shown = new Map();
    for (const record of vehicle.records) {
      const [item] = record.items;
      if (item.done || (!item.nextDate && !item.nextOdometer)) continue;
      const current = shown.get(item.category);
      if (!current || (record.date || "") > (current.date || "")) shown.set(item.category, record);
    }
    const shownIds = new Set([...shown.values()].map((record) => record.id));
    const odometer = latestOdometer(vehicle);
    for (const item of GarageConvert.itemReminders(vehicle.records, vehicle.id)) {
      const status = itemNextStatus(item, odometer);
      if (!shownIds.has(item.recordId) && status) found.push({ vehicle, item, status: status.status });
    }
  }
  return found.sort((a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status]);
}

function renderReview() {
  const hidden = hiddenReminders();
  upgradeEls.review.hidden = !hidden.length;
  upgradeEls.reviewList.replaceChildren(...hidden.map(({ vehicle, item, status }) => {
    const row = document.createElement("label");
    row.className = "review-row";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = true;
    const text = document.createElement("span");
    text.className = "list-row-text";
    const title = document.createElement("strong");
    title.textContent = item.name;
    const sub = document.createElement("span");
    sub.className = "list-row-sub";
    sub.textContent = `${vehicle.plate || vehicle.name} · ${dueTargets(item)}`;
    text.append(title, sub);
    row.append(box, text);
    if (status !== "upcoming") {
      const pill = document.createElement("span");
      pill.className = `pill pill-${status}`;
      pill.textContent = status === "overdue" ? "Overdue" : "Due soon";
      row.append(pill);
    }
    const key = `${item.recordId}|${GarageConvert.itemKey(item.name)}`;
    box.addEventListener("change", () => (box.checked ? dismissed.delete(key) : dismissed.add(key)));
    return row;
  }));
}

async function prepare() {
  setUpgradeStatus("Checking your data…");
  upgradeEls.retry.hidden = true;
  upgradeEls.steps.hidden = true;
  try {
    legacy = await readLegacyGarage();
  } catch (error) {
    console.error(error);
    setUpgradeStatus("Can't reach your data right now. Connect to the internet, then try again. Nothing has been changed.", true);
    upgradeEls.retry.hidden = false;
    return;
  }
  if (!legacy) {
    goHome();
    return;
  }
  dismissed.clear();
  backedUp = false;
  upgradeEls.run.disabled = true;
  upgradeEls.backupStatus.hidden = true;
  ingestGarage(legacy.garage);
  upgradeEls.sub.textContent = `Each item will get its own reminder, and saving will work offline. This moves your ${countText(garageTotals(legacy.garage))} to a new format. Your old data is kept.`;
  renderReview();
  setUpgradeStatus("");
  upgradeEls.steps.hidden = false;
}

upgradeEls.backup.addEventListener("click", async () => {
  try {
    const filename = downloadBackup(await buildBackup());
    backedUp = true;
    upgradeEls.run.disabled = false;
    upgradeEls.backupStatus.textContent = `Saved as ${filename}`;
  } catch (error) {
    console.error(error);
    upgradeEls.backupStatus.textContent = "The backup couldn't be saved. Check your connection and try again.";
  }
  upgradeEls.backupStatus.hidden = false;
});

async function runUpgrade() {
  setUpgradeStatus("");
  const garage = {
    ...legacy.garage,
    records: legacy.garage.records.map((record) => ({
      ...record,
      items: record.items.map((item) => (
        dismissed.has(`${record.id}|${GarageConvert.itemKey(item.name)}`) ? { ...item, done: true } : item))
    }))
  };
  try {
    const totals = await moveGarage({ ...legacy, garage });
    upgradeEls.steps.hidden = true;
    upgradeEls.sub.hidden = true;
    upgradeEls.doneText.textContent = `${countText(totals)} moved. The counts and the total cost of ${formatMoney(totals.cents / 100)} match.`;
    upgradeEls.done.hidden = false;
  } catch (error) {
    console.error(error);
    if (error.code === "already-upgraded") {
      goHome();
    } else if (error.code === "legacy-changed") {
      await prepare();
      setUpgradeStatus("Your data changed on another device, so it was loaded again. Save a new backup, then update.", true);
    } else {
      setUpgradeStatus(error.code === "mismatch" || error.code === "verify"
        ? error.message
        : "The update didn't finish, and your data is as it was. Check your connection and try again.", true);
    }
  }
}

upgradeEls.run.addEventListener("click", async () => {
  await withButtonBusy(upgradeEls.run, "Updating…", runUpgrade);
  upgradeEls.run.disabled = !backedUp; // reloaded data needs its own backup
});

upgradeEls.retry.addEventListener("click", prepare);
setupBackButton("./settings.html");

(async () => {
  if (!hasFirebaseConfig()) {
    goHome();
    return;
  }
  startFirebase();
  await enableOfflineSaves();
  appState.auth.onAuthStateChanged((user) => {
    appState.user = user;
    if (!user) {
      window.location.replace("./login.html");
      return;
    }
    revealShell(true, user.email || "Signed in");
    prepare();
  });
})();
