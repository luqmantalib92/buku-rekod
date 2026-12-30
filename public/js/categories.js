/* Categories management page: add / rename / remove categories and edit the
   items inside each. Works on a local copy; Save persists to the store. */

const editorEls = {
  form: document.querySelector("#categoryForm"),
  list: document.querySelector("#categoryEditor"),
  addCategory: document.querySelector("#addCategory"),
  reset: document.querySelector("#resetCategories"),
  saved: document.querySelector("#categoriesSaved"),
  cardTemplate: document.querySelector("#categoryEditorTemplate"),
  itemTemplate: document.querySelector("#categoryItemTemplate")
};

// Working copy so edits aren't committed until Save.
let working = [];
let dirty = false;

function cloneCategories(list) {
  return list.map((category) => ({
    key: category.key || makeId(),
    label: category.label || "",
    lead: Number.isFinite(Number(category.lead)) ? Number(category.lead) : 30,
    // `was` remembers the saved name, so a rename can be carried to records.
    items: (Array.isArray(category.items) ? category.items : []).map((name) => ({ name, was: name }))
  }));
}

function renderEditor() {
  editorEls.list.replaceChildren();

  working.forEach((category, categoryIndex) => {
    const card = editorEls.cardTemplate.content.firstElementChild.cloneNode(true);

    const nameInput = card.querySelector(".category-name");
    nameInput.value = category.label;
    nameInput.addEventListener("input", () => { working[categoryIndex].label = nameInput.value; dirty = true; });

    card.querySelector(".category-remove").addEventListener("click", () => {
      working.splice(categoryIndex, 1);
      dirty = true;
      renderEditor();
    });

    const itemsWrap = card.querySelector(".category-items");
    category.items.forEach((item, itemIndex) => {
      const row = editorEls.itemTemplate.content.firstElementChild.cloneNode(true);
      const input = row.querySelector(".category-item-input");
      input.value = item.name;
      input.addEventListener("input", () => { working[categoryIndex].items[itemIndex].name = input.value; dirty = true; });
      row.querySelector(".category-item-remove").addEventListener("click", () => {
        working[categoryIndex].items.splice(itemIndex, 1);
        dirty = true;
        renderEditor();
      });
      itemsWrap.append(row);
    });

    card.querySelector(".category-add-item").addEventListener("click", () => {
      working[categoryIndex].items.push({ name: "", was: "" });
      dirty = true;
      renderEditor();
    });

    editorEls.list.append(card);
  });
}

editorEls.addCategory.addEventListener("click", () => {
  working.push({ key: makeId(), label: "", lead: 30, items: [{ name: "", was: "" }] });
  dirty = true;
  renderEditor();
  const inputs = editorEls.list.querySelectorAll(".category-name");
  const last = inputs[inputs.length - 1];
  if (last) last.focus();
});

editorEls.reset.addEventListener("click", async () => {
  const ok = await confirmDialog({
    title: "Reset to defaults?",
    message: "Your custom categories will be replaced with the defaults. Nothing is saved until you tap Save.",
    confirmLabel: "Reset"
  });
  if (!ok) return;
  working = cloneCategories(DEFAULT_CATEGORIES);
  dirty = true;
  renderEditor();
});

// Items renamed here that records still use under the old name. Asks first:
// typing over a name can also mean "replace it with something else".
async function confirmRenames() {
  const { itemKey } = GarageConvert;
  const inUse = new Set(working.flatMap((category) => category.items).map((item) => itemKey(item.name)));
  const renames = new Map();
  for (const { name, was } of working.flatMap((category) => category.items)) {
    if (was && name.trim() && itemKey(was) !== itemKey(name) && !inUse.has(itemKey(was))) renames.set(itemKey(was), name.trim());
  }
  for (const key of [...renames.keys()]) {
    if (!recordsWithItems(new Map([[key, ""]])).length) renames.delete(key);
  }
  if (!renames.size) return renames;
  const count = recordsWithItems(renames).length;
  const ok = await confirmDialog({
    title: "Rename in your records too?",
    message: `${[...renames].map(([was, name]) => `"${was}" is now "${name}"`).join(", ")}. `
      + `${count} record${count === 1 ? " uses" : "s use"} the old name. Renaming keeps the reminders connected.`,
    confirmLabel: "Rename them",
    cancelLabel: "Leave as is"
  });
  return ok ? renames : new Map();
}

editorEls.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const cleaned = working
    .map((category) => ({
      key: category.key,
      label: category.label.trim(),
      lead: Number.isFinite(Number(category.lead)) ? Number(category.lead) : 30,
      items: [...new Set(category.items.map((item) => item.name.trim()).filter(Boolean))]
    }))
    .filter((category) => category.label);

  const renames = await confirmRenames();
  const submitButton = editorEls.form.querySelector('button[type="submit"]');
  await withButtonBusy(submitButton, "Saving…", () => saveCategories(cleaned, renames));

  working = cloneCategories(getCategories());
  dirty = false;
  renderEditor();
  editorEls.saved.hidden = false;
  setTimeout(() => { editorEls.saved.hidden = true; }, 2000);
});

setupBackButton("./settings.html", () => dirty);

// Guard the browser back button / reload / tab close with unsaved changes.
window.addEventListener("beforeunload", (event) => {
  if (dirty) {
    event.preventDefault();
    event.returnValue = "";
  }
});

function initCategoriesPage() {
  working = cloneCategories(getCategories());
  dirty = false;
  renderEditor();
}

renderSkeletonCards(editorEls.list, 3);
bootWithFallback(initCategoriesPage);
