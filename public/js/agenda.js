/* Home page (index.html): one vehicle's logbook. The picker in the topbar
   chooses the vehicle (remembered per device); vehicle.js draws its details,
   what's due and its records. Adding a vehicle lives in Settings; deleting
   one lives on its edit page. */

const homeEls = {
  homeEmpty: document.querySelector("#homeEmpty"),
  homeEmptyAction: document.querySelector("#homeEmptyAction"),
  vehiclePicker: document.querySelector("#vehiclePicker"),
  vehiclePickerButton: document.querySelector("#vehiclePickerButton"),
  vehiclePickerPlate: document.querySelector("#vehiclePickerPlate"),
  vehiclePickerMenu: document.querySelector("#vehiclePickerMenu"),
  homeLoading: document.querySelector("#homeLoading"),
  vehicleSections: document.querySelectorAll("[data-vehicle-section]"),
  fabAddRecord: document.querySelector("#fabAddRecord")
};

// shell.js has already built the topbar, so the picker can move into it.
document.querySelector("#shellActions").append(homeEls.vehiclePicker);

function openVehicleForm() {
  window.location.href = "./vehicle-form.html";
}

homeEls.homeEmptyAction.addEventListener("click", openVehicleForm);

homeEls.fabAddRecord.addEventListener("click", () => openRecordForm());

/* ---- Vehicle picker (topbar) ---- */

function closePicker() {
  homeEls.vehiclePickerMenu.hidden = true;
  homeEls.vehiclePickerButton.setAttribute("aria-expanded", "false");
}

homeEls.vehiclePickerButton.addEventListener("click", (event) => {
  event.stopPropagation();
  closeAllRecordMenus();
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
      showingAllRecords = false;
      closePicker();
      renderHome();
      homeEls.vehiclePickerButton.focus();
    });
    homeEls.vehiclePickerMenu.append(item);
  }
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
  homeEls.homeLoading.hidden = true;
  homeEls.homeEmpty.hidden = Boolean(vehicle);
  homeEls.vehiclePicker.hidden = !vehicle;
  homeEls.fabAddRecord.hidden = !vehicle;
  for (const section of homeEls.vehicleSections) section.hidden = !vehicle;
  if (!vehicle) {
    vehicleEls.remindersSection.hidden = true;
    return;
  }

  renderPicker(vehicle);
  renderVehicle(vehicle);
}

window.onPullRefresh = async () => {
  await refreshData();
  renderHome();
};

// index.html?vehicle=<id> opens Home on that vehicle. Stripped once used, so
// a reload doesn't undo a later choice in the picker.
function takeLinkedVehicle() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get("vehicle");
  if (!id) return;
  if (getVehicle(id)) selectVehicle(id);
  // Not in the offline copy: it may still be in the fresh data.
  else if (appState.useFirestore && !appState.synced) return;
  params.delete("vehicle");
  const rest = params.toString();
  window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
}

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
    openRecordForm();
  } else if (action === "update-odometer") {
    const saved = await promptOdometerUpdate(vehicle.id);
    if (saved) renderHome();
  }
}

renderSkeletonCards(homeEls.homeLoading, 3);
bootWithFallback(() => {
  takeLinkedVehicle();
  renderHome();
  handleShortcutAction();
  offerOldVersionSaves().catch(console.error);
}, { cached: true });
