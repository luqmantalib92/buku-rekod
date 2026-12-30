/* Vehicle create / edit page.
   - vehicle-form.html            → create a new vehicle (returns Home, showing it)
   - vehicle-form.html?id=<id>    → edit that vehicle (returns to its logbook) */

const formEls = {
  formEyebrow: document.querySelector("#formEyebrow"),
  formHeading: document.querySelector("#formHeading"),
  formSubtitle: document.querySelector("#formSubtitle"),
  vehicleForm: document.querySelector("#vehicleForm"),
  name: document.querySelector("#vehicleName"),
  plate: document.querySelector("#vehiclePlate"),
  odometer: document.querySelector("#vehicleOdometer"),
  model: document.querySelector("#vehicleModel"),
  roadTax: document.querySelector("#vehicleRoadTax"),
  insurance: document.querySelector("#vehicleInsurance"),
  image: document.querySelector("#vehicleImage"),
  imageHint: document.querySelector("#vehicleImageHint"),
  imagePreview: document.querySelector("#vehicleImagePreview"),
  removeImage: document.querySelector("#removeImage"),
  submit: document.querySelector("#vehicleSubmit"),
  cancel: document.querySelector("#cancelForm"),
  deleteVehicle: document.querySelector("#deleteVehicle")
};

const IMAGE_HINT_DEFAULT = "JPG or PNG, up to 15 MB. It's auto-compressed before saving.";

const editId = new URLSearchParams(window.location.search).get("id");
const returnHref = editId ? `./index.html?vehicle=${encodeURIComponent(editId)}` : "./index.html";

let imageData = "";   // data URL of the chosen/existing photo ("" = none)
let dirty = false;    // unsaved changes present?

function setImageHint(message, isError) {
  formEls.imageHint.textContent = message;
  formEls.imageHint.classList.toggle("image-hint-error", Boolean(isError));
}

// With a photo the preview replaces the drop zone's big icon; the zone stays
// tappable to swap the photo.
function showImage() {
  const title = document.querySelector(".photo-drop-title");
  if (imageData) {
    formEls.imagePreview.src = imageData;
    formEls.imagePreview.hidden = false;
    formEls.removeImage.hidden = false;
    if (title) title.textContent = "Change photo";
  } else {
    formEls.imagePreview.hidden = true;
    formEls.removeImage.hidden = true;
    if (title) title.textContent = "Vehicle photo";
  }
}

// After a successful save: go to the vehicle / Home and replace the form in
// history so pressing back doesn't return into the form we just submitted.
function leave() {
  dirty = false;
  window.location.replace(returnHref);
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
  goBack(returnHref);
}

function initForm() {
  if (editId) {
    const vehicle = getVehicle(editId);
    if (!vehicle) {
      // Unknown / deleted vehicle — bounce back Home.
      window.location.href = "./index.html";
      return;
    }
    document.title = `Edit ${vehicle.name || "vehicle"} | Buku Rekod`;
    formEls.name.value = vehicle.name || "";
    formEls.plate.value = vehicle.plate || "";
    formEls.odometer.value = vehicle.odometer || "";
    formEls.model.value = vehicle.model || "";
    formEls.roadTax.value = vehicle.roadTaxExpiry || "";
    formEls.insurance.value = vehicle.insuranceExpiry || "";
    imageData = vehicle.image || "";
    showImage();
    formEls.deleteVehicle.hidden = false;
  }
  setImageHint(IMAGE_HINT_DEFAULT, false);
  revealForm(formEls.vehicleForm);

  // Autofocus the first field on pointer devices only, so phones don't pop
  // the keyboard the moment the page opens.
  if (window.matchMedia("(pointer: fine)").matches) {
    formEls.name.focus();
  }
}

formEls.vehicleForm.addEventListener("input", () => { dirty = true; });

formEls.image.addEventListener("change", async () => {
  const file = formEls.image.files[0];
  if (!file) return;
  dirty = true;
  setImageHint("Compressing photo…", false);
  try {
    const { dataUrl, bytes } = await fileToResizedDataUrl(file);
    imageData = dataUrl;
    showImage();
    setImageHint(`Photo ready — ${Math.round(bytes / 1024)} KB after compression.`, false);
  } catch (error) {
    formEls.image.value = "";
    setImageHint(error.message || "Could not use that image.", true);
  }
});

formEls.removeImage.addEventListener("click", () => {
  imageData = "";
  formEls.image.value = "";
  dirty = true;
  showImage();
  setImageHint(IMAGE_HINT_DEFAULT, false);
});

formEls.vehicleForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(formEls.vehicleForm);
  const name = form.get("name").trim();
  const plate = form.get("plate").trim().toUpperCase();
  const odometer = Number(form.get("odometer"));
  const model = form.get("model").trim();
  const roadTaxExpiry = form.get("roadTaxExpiry") || "";
  const insuranceExpiry = form.get("insuranceExpiry") || "";

  let save;
  if (editId) {
    const vehicle = getVehicle(editId);
    if (!vehicle) {
      window.location.href = "./index.html";
      return;
    }
    const fields = { name, plate, model, roadTaxExpiry, insuranceExpiry, image: imageData };
    if (Number.isFinite(odometer) && odometer !== Number(vehicle.odometer)) {
      Object.assign(fields, { odometer, odometerDate: todayISO() });
    }
    save = () => updateVehicle(editId, fields);
  } else {
    const id = makeId();
    selectVehicle(id);
    save = () => saveVehicle(normalizeVehicle({
      id,
      name,
      plate,
      odometer,
      odometerDate: odometer ? todayISO() : "",
      model,
      roadTaxExpiry,
      insuranceExpiry,
      image: imageData,
      createdAt: new Date().toISOString(),
      records: []
    }));
  }

  await withButtonBusy(formEls.submit, "Saving…", save);
  leave();
});

formEls.deleteVehicle.addEventListener("click", async () => {
  const vehicle = getVehicle(editId);
  if (!vehicle) return;
  const ok = await confirmDialog({
    title: `Delete "${vehicle.name || "this vehicle"}"?`,
    message: "The vehicle and all its service logs will be deleted. This can't be undone.",
    confirmLabel: "Delete",
    danger: true
  });
  if (!ok) return;
  await withButtonBusy(formEls.deleteVehicle, "Deleting…", () => deleteVehicle(editId));
  dirty = false;
  window.location.replace("./index.html");
});

formEls.cancel.addEventListener("click", tryLeave);
setupBackButton(returnHref, () => dirty);

window.addEventListener("beforeunload", (event) => {
  if (dirty) {
    event.preventDefault();
    event.returnValue = "";
  }
});

// Known from the address, so the heading is right while the data loads.
if (editId) {
  formEls.formEyebrow.textContent = "Edit";
  formEls.formHeading.textContent = "Edit vehicle";
  formEls.formSubtitle.textContent = "Update this vehicle's details. Changes save to its logbook.";
  formEls.submit.textContent = "Save changes";
}

renderSkeletonForm();
bootWithFallback(initForm);
