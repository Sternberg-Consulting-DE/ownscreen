import assert from "node:assert/strict";
import test from "node:test";
import { cleanupGroups, deleteRecordings, deletionMessage, stillSuggested } from "../chrome-extension/library-cleanup.js";

const now = new Date(2026, 11, 1, 12).getTime();
const day = 86400000;
const recordings = [
  { id: "old", createdAt: now - 40 * day, bytes: 5e6, status: "finished" },
  { id: "big", createdAt: now - day, bytes: 300e6, status: "finished" },
  { id: "edge", createdAt: now - day, bytes: 100e6, status: "finished" },
  { id: "bigOld", createdAt: now - 60 * day, bytes: 150e6, status: "finished" },
  { id: "folder", createdAt: now - day, bytes: 2e6, folderSavedAt: now, status: "finished" },
  { id: "folderOnline", createdAt: now - day, bytes: 2e6, folderSavedAt: now, cloud: { onedrive: { itemId: "x" } }, status: "finished" },
  { id: "broken", createdAt: now - day, bytes: 1e6, status: "interrupted" },
  { id: "star", createdAt: now - 90 * day, bytes: 900e6, favorite: true, status: "finished" },
  { id: "live", createdAt: now - 90 * day, bytes: 900e6, status: "recording" },
  { id: "fresh", createdAt: now, bytes: 1e6, status: "finished" },
];
const byId = groups => Object.fromEntries(groups.map(group => [group.id, { ids: group.recordings.map(item => item.id), bytes: group.bytes }]));

test("cleanup suggests old, large, saved-to-folder and interrupted recordings, largest first", () => {
  assert.deepEqual(byId(cleanupGroups(recordings, { now })), {
    old: { ids: ["bigOld", "old"], bytes: 155e6 },
    large: { ids: ["big", "bigOld"], bytes: 450e6 },
    folder: { ids: ["folder"], bytes: 2e6 },
    interrupted: { ids: ["broken"], bytes: 1e6 },
  });
});

test("favorites, running recordings and folder copies that also live online are never suggested; empty groups are left out", () => {
  const ids = cleanupGroups(recordings, { now }).flatMap(group => group.recordings.map(item => item.id));
  for (const id of ["star", "live", "folderOnline", "fresh"]) assert.equal(ids.includes(id), false, id);
  assert.deepEqual(cleanupGroups([{ id: "fresh", createdAt: now, bytes: 1, status: "finished" }], { now }), []);
});

test("deleting several recordings goes on after a failure and reports what was deleted and the first error", async () => {
  const calls = [];
  const api = async (type, { id }) => { calls.push(id); if (id === "b") throw new Error("Beende zuerst die Aufnahme."); return {}; };
  assert.deepEqual(await deleteRecordings(api, ["a", "b", "c"]).then(({ deleted, failure }) => ({ deleted, failure: failure?.message })),
    { deleted: ["a", "c"], failure: "Beende zuerst die Aufnahme." });
  assert.deepEqual(calls, ["a", "b", "c"]);
});

test("large means 100 MB in the units the page shows (1024 × 1024 bytes)", () => {
  const groups = byId(cleanupGroups([{ id: "a", createdAt: now, bytes: 100 * 1024 * 1024, status: "finished" }, { id: "b", createdAt: now, bytes: 100e6, status: "finished" }], { now }));
  assert.deepEqual(groups.large.ids, ["a"]);
});

test("before deleting, only recordings the group still suggests on the latest list are kept", () => {
  const latest = [
    { id: "old", createdAt: now - 40 * day, bytes: 5e6, status: "finished" },
    { id: "starred", createdAt: now - 40 * day, bytes: 5e6, status: "finished", favorite: true },
    { id: "onlineNow", createdAt: now - day, bytes: 2e6, folderSavedAt: now, cloud: { onedrive: { itemId: "x" } }, status: "finished" },
  ];
  assert.deepEqual(stillSuggested(["old", "starred", "gone"], "old", latest, { now }), ["old"]);
  assert.deepEqual(stillSuggested(["onlineNow"], "folder", latest, { now }), []);
});

test("the result names what was deleted and freed, and translates the error it passes on", () => {
  const translate = text => ({ "Verbinde OneDrive.": "Connectez OneDrive." })[text] || text;
  assert.equal(deletionMessage({ deleted: 2, total: 2, freed: "4.0 MB" }, translate), "2 Aufnahmen gelöscht. 4.0 MB frei.");
  assert.equal(deletionMessage({ deleted: 1, total: 1, freed: "2.0 MB" }, translate), "1 Aufnahme gelöscht. 2.0 MB frei.");
  assert.equal(deletionMessage({ deleted: 0, total: 1, failure: new Error("Verbinde OneDrive.") }, translate), "0 von 1 Aufnahmen gelöscht. Connectez OneDrive.");
});
