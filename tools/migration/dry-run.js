#!/usr/bin/env node
/* Dry run: node tools/migration/dry-run.js <backup.json> <report.html>
   Reads a Buku Rekod backup, converts it in memory, checks nothing was lost
   and writes a before/after report. Never touches Firebase or the backup. */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");
const { convertGarage, itemReminders, itemKey, splitItemText, readVehicles } = require("../../public/js/garage.convert.js");

const STORE_KEY = "vehicle-service-log:v1";

const LAST_OLD_RELEASE = "8de8663"; // v2.3.0

// "Today" comes from the last release before the change, so the
// comparison is with what the app really showed rather than a copy of its rules.
function loadApp(data) {
  const read = (name) => execFileSync("git", ["show", `${LAST_OLD_RELEASE}:public/js/${name}`], { cwd: __dirname, encoding: "utf8" });
  const daysUntil = read("core.js").match(/function daysUntil[\s\S]*?\n}/)[0];
  const context = { defineStore() {}, makeId: () => "generated", console, Intl };
  vm.createContext(context);
  vm.runInContext(`${daysUntil}\n${read("garage.store.js")}
    this.app = { ingestGarage, state, vehicleReminders, recordNextStatus, latestOdometer, categoryLabel, getCategories };`, context);
  context.app.ingestGarage(structuredClone(data));
  return context.app;
}

const cents = (records) => records.reduce((sum, r) => sum + Math.round(Number(r.cost || 0) * 100), 0);

// Rebuild the old shape from the new one; it must match the original exactly.
function lostFields(vehicles, result) {
  const problems = [];
  let r = 0;
  vehicles.forEach((vehicle, v) => {
    const converted = result.vehicles[v];
    for (const [key, value] of Object.entries(vehicle)) {
      if (key === "records" || key === "id") continue;
      if (JSON.stringify(converted[key]) !== JSON.stringify(value)) problems.push(`Vehicle ${v + 1}: ${key}`);
    }
    for (const record of vehicle.records || []) {
      const next = result.records[r];
      r += 1;
      const rebuilt = {
        ...next,
        items: next.original.items,
        category: next.original.category,
        nextDate: next.items[0].nextDate,
        nextOdometer: next.items[0].nextOdometer,
        nextDone: next.items[0].done
      };
      if (next.vehicleId !== converted.id) problems.push(`Record ${r}: wrong vehicle`);
      for (const [key, value] of Object.entries(record)) {
        if (key === "id") continue;
        if (JSON.stringify(rebuilt[key] || "") !== JSON.stringify(value || "")) problems.push(`Record ${r}: ${key}`);
      }
    }
  });
  return problems;
}

function analyse(data) {
  const app = loadApp(data);
  const vehicles = readVehicles(data);
  const before = vehicles.flatMap((v) => v.records || []);
  const result = convertGarage(data);
  const lost = lostFields(vehicles, result);
  const same = JSON.stringify(result) === JSON.stringify(convertGarage(data));
  const keptIds = before.filter((r, i) => r.id === result.records[i].id).length;
  const checks = [
    ["Vehicles", vehicles.length, result.vehicles.length],
    ["Service records", before.length, result.records.length],
    ["Total cost (RM)", (cents(before) / 100).toFixed(2), (cents(result.records) / 100).toFixed(2)],
    ["Fields lost or changed", 0, lost.length],
    ["Second run gives the same result", "yes", same ? "yes" : "no"]
  ].map(([label, a, b]) => ({ label, before: a, after: b, ok: a === b }));

  const preset = new Set(app.getCategories().flatMap((c) => c.items).map(itemKey));
  const perVehicle = result.vehicles.map((vehicle, v) => {
    const old = app.state.vehicles[v];
    const odometer = app.latestOdometer(old);
    const records = result.records.filter((r) => r.vehicleId === vehicle.id);
    const today = app.vehicleReminders(old);
    const shownToday = new Set(today.flatMap((r) => (r.items.length ? convertGarage({
      categories: data.categories,
      vehicles: [{ records: [{ items: r.items.join(", ") }] }]
    }).records[0].items.map((i) => i.name) : [r.label]).map(itemKey)));
    const after = itemReminders(records, vehicle.id).map((item) => {
      const next = app.recordNextStatus(item, odometer) || { status: "unreadable date" };
      return { ...item, status: next.status, isNew: !shownToday.has(itemKey(item.name)) };
    });
    const rank = { overdue: 0, "due-soon": 1 };
    after.sort((a, b) => (rank[a.status] ?? 2) - (rank[b.status] ?? 2) || (a.nextDate || "9").localeCompare(b.nextDate || "9"));
    const afterKeys = new Set(after.map((i) => itemKey(i.name)));

    const review = [];
    for (const record of records) {
      if (!record.itemsNamed) review.push([record.date, "No items written, so the category name is used", record.items[0].name]);
      if (record.details) review.push([record.date, "Kept as a detail, with no reminder of its own", record.details]);
      const written = splitItemText(record.original.items).map(itemKey);
      const renamed = record.items.filter((i) => record.itemsNamed && !written.includes(itemKey(i.name)));
      if (renamed.length) review.push([record.date, "Renamed to match your current item list", renamed.map((i) => i.name).join(", ")]);
      for (const { name } of record.items) {
        if (preset.has(itemKey(name)) || !record.itemsNamed) continue;
        if (name.length > 40 || /[;+&\/\n]|\b(and|dan|with)\b|^\W|^\d|\brm\s*\d/i.test(name)) {
          review.push([record.date, "May be more than one item, or not an item", name]);
        }
      }
    }
    const names = [...new Map(records.flatMap((r) => r.items).map((i) => [itemKey(i.name), i.name])).values()];
    const similar = [];
    const squash = (name) => itemKey(name).replace(/[^\p{L}\p{N}]+/gu, " ").replace(/s\b/g, "").trim();
    names.forEach((a, i) => names.slice(i + 1).forEach((b) => {
      const [x, y] = [` ${squash(a)} `, ` ${squash(b)} `];
      if (x.trim() && y.trim() && (x.includes(y) || y.includes(x))) similar.push([a, b]);
    }));
    return {
      vehicle, odometer, records, today, after, review, similar,
      gone: [...shownToday].filter((key) => !afterKeys.has(key))
    };
  });
  return { result, checks, lost, keptIds, total: before.length, perVehicle, app };
}

const esc = (value) => String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const km = (value) => (value ? `${Number(value).toLocaleString("en-MY")} km` : "");
const due = (x) => [x.nextDate, km(x.nextOdometer)].filter(Boolean).join(" or ") || "None";
const table = (heads, rows) => (rows.length
  ? `<div class="scroll"><table><tr>${heads.map((h) => `<th>${h}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div>`
  : "<p>None.</p>");
const status = (s) => `<span class="${esc(s)}">${esc({ ok: "Later", upcoming: "Later", "due-soon": "Due soon", overdue: "Overdue" }[s] || s)}</span>`;

function report({ checks, lost, keptIds, total, perVehicle, app }) {
  const ok = checks.every((c) => c.ok);
  return `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Buku Rekod dry run</title>
<style>body{font:16px/1.5 system-ui;max-width:900px;margin:32px auto;padding:0 16px;color:#1d2430;background:#fff}h2{margin-top:48px;border-top:2px solid #1d2430;padding-top:16px}h3{margin-top:28px}table{border-collapse:collapse;width:100%;font-size:15px}td,th{text-align:left;padding:7px 12px 7px 0;border-bottom:1px solid #dde1e7;vertical-align:top}.scroll{overflow-x:auto}.overdue{color:#b42318;font-weight:600}.due-soon{color:#8a5300;font-weight:600}.new{font-weight:600}</style>
<h1>Dry run: ${ok ? "nothing lost" : "problems found"}</h1>
<p>No app data was changed. ${keptIds} of ${total} records keep their existing ID.</p>
${table(["Check", "Before", "After", "Result"], checks.map((c) => [esc(c.label), esc(c.before), esc(c.after), c.ok ? "Match" : "<b class=overdue>Different</b>"]))}
${lost.length ? `<p class="overdue">${lost.map(esc).join("<br>")}</p>` : ""}
${perVehicle.map((v) => `<h2>${esc(v.vehicle.name || "Unnamed vehicle")} ${esc(v.vehicle.plate)}</h2>
<p>${v.records.length} records, ${km(v.odometer) || "no odometer reading"}</p>
<h3>Reminders today (${v.today.length})</h3>
${table(["Items", "Category", "Due", "Status"], v.today.map((r) => [esc(r.items.join(", ") || r.label), esc(r.label), esc(due(r)), status(r.status)]))}
<h3>Reminders after (${v.after.length})</h3>
${table(["Item", "Last done", "Due", "Status", "Shown today?"], v.after.map((r) => [esc(r.name), esc(r.date), esc(due(r)), status(r.status), r.isNew ? '<span class="new">No, reappears</span>' : "Yes"]))}
<h3>Reminders that go away (${v.gone.length})</h3>
<p>The item was logged again later, with no next date or marked done.</p>
${table(["Item"], v.gone.map((g) => [esc(g)]))}
<h3>Item names to check (${v.review.length})</h3>
${table(["Record", "Why", "Item"], v.review.map((r) => r.map(esc)))}
<h3>Similar names that count as different items (${v.similar.length})</h3>
${table(["Name", "Other name"], v.similar.map((r) => r.map(esc)))}
<h3>Every record</h3>
${table(["Date", "Original text", "Becomes", "Next due for each"], v.records.map((r) => [esc(r.date), esc(r.original.items) || "(empty)", r.items.map((i) => esc(i.name)).join("<br>") + (r.details ? `<br><small>Detail: ${esc(r.details)}</small>` : ""), `${esc(due(r.items[0]))}${r.items[0].done ? " (done)" : ""}<br>${esc(app.categoryLabel(r.items[0].category))}`]))}`).join("")}</html>`;
}

if (require.main === module) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error("Usage: node tools/migration/dry-run.js <backup.json> <report.html>");
    process.exit(2);
  }
  const repo = path.resolve(__dirname, "../..") + path.sep;
  if (path.resolve(output).startsWith(repo) || path.resolve(output) === path.resolve(input)) {
    console.error("The report holds private data: write it outside the project, and not over the backup.");
    process.exit(2);
  }
  const backup = JSON.parse(fs.readFileSync(input, "utf8"));
  const data = backup.stores && backup.stores[STORE_KEY];
  if (!["buku-rekod", "logbook"].includes(backup.app) || !data) {
    console.error("That isn't a Buku Rekod backup with vehicle data.");
    process.exit(2);
  }
  const analysis = analyse(data);
  fs.writeFileSync(output, report(analysis));
  for (const c of analysis.checks) console.log(c.ok ? "OK  " : "FAIL", c.label, c.before, "->", c.after);
  for (const v of analysis.perVehicle) {
    console.log(`Reminders ${v.today.length} -> ${v.after.length} (${v.after.filter((r) => r.isNew).length} reappear, ${v.gone.length} go away), ${v.review.length} names to check, ${v.similar.length} similar pairs`);
  }
  process.exit(analysis.checks.every((c) => c.ok) ? 0 : 1);
}

module.exports = { analyse };
