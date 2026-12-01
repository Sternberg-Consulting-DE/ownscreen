import assert from "node:assert/strict";
import test from "node:test";
import { applyQuery, loadQuery, matchesQuery, normalizeQuery, saveQuery, sortRecordings } from "../chrome-extension/library-query.js";

// Noon on 1 December 2026, local time.
const now = new Date(2026, 11, 1, 12).getTime();
const day = 86400000;
const collections = [{ id: "kunden", name: "Kunden" }];
const recordings = [
  { id: "v1", name: "Besprechung Müller", kind: "video", mimeType: "video/webm", durationMs: 90_000, bytes: 40e6, createdAt: now - 3600_000, collectionId: "kunden", cloud: { onedrive: { itemId: "od1" } }, tags: ["Kunde", "Demo"] },
  { id: "v2", name: "kurzer Test", kind: "video", mimeType: "video/webm", durationMs: 20_000, bytes: 2e6, createdAt: now - 10 * day, folderSavedAt: now, favorite: true },
  { id: "i1", name: "Rechnung", kind: "image", mimeType: "image/png", bytes: 300_000, createdAt: now - 40 * day, collectionId: "deleted" },
  { id: "v3", displayName: "Älteres Video", kind: "video", mimeType: "video/webm", createdAt: now - 2 * day },
];
const ids = (query, list = recordings) => applyQuery(list, normalizeQuery(query), { collections, now }).map(item => item.id).sort();
const rule = (field, op, value) => ({ rules: [{ field, op, value }] });

test("search finds names regardless of case and accents", () => {
  assert.deepEqual(ids({ search: "bespr" }), ["v1"]);
  assert.deepEqual(ids({ search: "MULLER" }), ["v1"]);
  assert.deepEqual(ids({ search: "alteres" }), ["v3"]);
  assert.deepEqual(ids({ search: "  " }), ["i1", "v1", "v2", "v3"]);
});

test("a length rule keeps longer or shorter videos; screenshots and videos without a length never match", () => {
  assert.deepEqual(ids(rule("duration", "gt", 60)), ["v1"]);
  assert.deepEqual(ids(rule("duration", "lt", 60)), ["v2"]);
});

test("a date rule keeps recordings from today, the last 7 or 30 days, or before or after a day", () => {
  assert.deepEqual(ids(rule("date", "today")), ["v1"]);
  assert.deepEqual(ids(rule("date", "last7")), ["v1", "v3"]);
  assert.deepEqual(ids(rule("date", "last30")), ["v1", "v2", "v3"]);
  // 21 November 2026: v2 was made then; "before" and "after" leave that day out.
  assert.deepEqual(ids(rule("date", "before", "2026-11-21")), ["i1"]);
  assert.deepEqual(ids(rule("date", "after", "2026-11-21")), ["v1", "v3"]);
});

test("a size rule compares megabytes", () => {
  assert.deepEqual(ids(rule("size", "gt", 10)), ["v1"]);
  assert.deepEqual(ids(rule("size", "lt", 1)), ["i1"]);
});

test("a collection rule matches a collection, or no collection, including deleted ones", () => {
  assert.deepEqual(ids(rule("collection", "is", "kunden")), ["v1"]);
  assert.deepEqual(ids(rule("collection", "isNot", "kunden")), ["i1", "v2", "v3"]);
  assert.deepEqual(ids(rule("collection", "is", "")), ["i1", "v2", "v3"]);
});

test("location rules match saved online and saved to the folder", () => {
  assert.deepEqual(ids(rule("online", "is", true)), ["v1"]);
  assert.deepEqual(ids(rule("online", "is", false)), ["i1", "v2", "v3"]);
  assert.deepEqual(ids(rule("folder", "is", true)), ["v2"]);
  assert.deepEqual(ids(rule("folder", "is", false)), ["i1", "v1", "v3"]);
});

test("a favorite rule matches starred recordings; recordings without a star count as no", () => {
  assert.deepEqual(ids(rule("favorite", "is", true)), ["v2"]);
  assert.deepEqual(ids(rule("favorite", "is", false)), ["i1", "v1", "v3"]);
});

test("a tag rule matches recordings with or without a tag, in any case; the search finds tags too", () => {
  assert.deepEqual(ids(rule("tag", "has", "kunde")), ["v1"]);
  assert.deepEqual(ids(rule("tag", "hasNot", "Kunde")), ["i1", "v2", "v3"]);
  assert.deepEqual(ids({ search: "demo" }), ["v1"]);
});

test("rules combine with all (and) or any (or); search always narrows", () => {
  const rules = [{ field: "duration", op: "gt", value: 60 }, { field: "folder", op: "is", value: true }];
  assert.deepEqual(ids({ match: "all", rules }), []);
  assert.deepEqual(ids({ match: "any", rules }), ["v1", "v2"]);
  assert.deepEqual(ids({ match: "any", rules, search: "kurz" }), ["v2"]);
  assert.equal(matchesQuery(recordings[0], normalizeQuery({ match: "any", rules: [] }), { collections, now }), true);
});

test("sorting by date, name, length or size goes both ways and puts missing values last", () => {
  const order = sort => sortRecordings(recordings, normalizeQuery({ sort }).sort).map(item => item.id);
  assert.deepEqual(order({ by: "date", dir: "desc" }), ["v1", "v3", "v2", "i1"]);
  assert.deepEqual(order({ by: "date", dir: "asc" }), ["i1", "v2", "v3", "v1"]);
  assert.deepEqual(order({ by: "name", dir: "asc" }), ["v3", "v1", "v2", "i1"]);
  assert.deepEqual(order({ by: "duration", dir: "desc" }), ["v1", "v2", "i1", "v3"]);
  assert.deepEqual(order({ by: "duration", dir: "asc" }), ["v2", "v1", "i1", "v3"]);
  assert.deepEqual(order({ by: "size", dir: "desc" }), ["v1", "v2", "i1", "v3"]);
  assert.deepEqual(order({ by: "size", dir: "asc" }), ["i1", "v2", "v1", "v3"]);
  assert.notEqual(sortRecordings(recordings, { by: "size", dir: "asc" }), recordings, "a new list; the original stays");
});

test("broken saved rules are dropped instead of breaking the page", () => {
  const query = normalizeQuery({ match: "maybe", sort: { by: "colour", dir: "up" }, rules: [
    null, "x", { field: "colour", op: "is", value: "red" }, { field: "duration", op: "gt", value: "lots" },
    { field: "date", op: "before", value: "kein Datum" }, { field: "size", op: "eq", value: 3 }, { field: "online", op: "is", value: "ja" }, { field: "tag", op: "has", value: "  " },
    { field: "duration", op: "lt", value: 30 },
  ] });
  assert.deepEqual(query, { search: "", match: "all", sort: { by: "date", dir: "desc" }, layout: "grid", rules: [{ field: "duration", op: "lt", value: 30 }] });
  assert.deepEqual(normalizeQuery("kaputt"), normalizeQuery({}));
});

test("the filter and sort are kept across reloads in extension storage, without the search", async () => {
  const data = {};
  const storage = { get: async key => ({ [key]: data[key] }), set: async values => Object.assign(data, structuredClone(values)) };
  assert.deepEqual(await loadQuery(storage), normalizeQuery({}));
  const query = normalizeQuery({ search: "demo", match: "any", layout: "list", sort: { by: "size", dir: "asc" }, rules: [{ field: "folder", op: "is", value: true }] });
  await saveQuery(query, storage);
  assert.deepEqual(await loadQuery(storage), { ...query, search: "" });
});

test("the layout is a grid of cards or a list, like a Notion view; anything else is a grid", () => {
  assert.equal(normalizeQuery({}).layout, "grid");
  assert.equal(normalizeQuery({ layout: "list" }).layout, "list");
  assert.equal(normalizeQuery({ layout: "table" }).layout, "grid");
});
