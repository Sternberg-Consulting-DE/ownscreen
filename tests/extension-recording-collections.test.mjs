import assert from "node:assert/strict";
import test from "node:test";
import { applyCollectionEdit, collectionOf, createCollectionStore, favoriteRequest, moveRequest, createCollection, deleteCollection, loadCollections, moveCollection, normalizeCollections, renameCollection, saveCollections } from "../chrome-extension/recording-collections.js";

const ids = list => list.map(item => item.id);

test("collections are created with a trimmed, bounded name and keep their order", () => {
  let list = createCollection([], "  Kunden  ");
  list = createCollection(list, "Intern");
  assert.deepEqual(list.map(item => item.name), ["Kunden", "Intern"]);
  assert.equal(new Set(ids(list)).size, 2);
  assert.equal(createCollection([], "x".repeat(200))[0].name.length, 60);
  assert.throws(() => createCollection(list, "   "), /Namen/);
});

test("renaming changes only the named collection and refuses an empty name", () => {
  const list = createCollection(createCollection([], "A"), "B");
  const renamed = renameCollection(list, list[1].id, " Projekte ");
  assert.deepEqual(renamed.map(item => item.name), ["A", "Projekte"]);
  assert.equal(list[1].name, "B");
  assert.throws(() => renameCollection(list, list[0].id, ""), /Namen/);
});

test("deleting a collection removes it; its recordings count as unsorted afterwards", () => {
  const list = createCollection(createCollection([], "A"), "B");
  const left = deleteCollection(list, list[0].id);
  assert.deepEqual(ids(left), [list[1].id]);
  assert.equal(collectionOf({ collectionId: list[0].id }, left), "");
  assert.equal(collectionOf({ collectionId: list[1].id }, left), list[1].id);
  assert.equal(collectionOf({}, left), "");
});

test("a collection moves to a new position by drag and drop", () => {
  let list = [];
  for (const name of ["A", "B", "C"]) list = createCollection(list, name);
  assert.deepEqual(moveCollection(list, list[2].id, 0).map(item => item.name), ["C", "A", "B"]);
  assert.deepEqual(moveCollection(list, list[0].id, 2).map(item => item.name), ["B", "C", "A"]);
  assert.deepEqual(moveCollection(list, "missing", 0), list);
});

test("stored collections are cleaned: wrong entries, duplicate IDs and overlong names are dropped or cut", () => {
  const clean = normalizeCollections([{ id: "a", name: "Eins" }, { id: "a", name: "Doppelt" }, { id: "", name: "Ohne ID" }, { id: "b", name: "  " }, null, "x", { id: "c", name: "y".repeat(90) }]);
  assert.deepEqual(ids(clean), ["a", "c"]);
  assert.equal(clean[1].name.length, 60);
  assert.deepEqual(normalizeCollections("kaputt"), []);
});

test("collections survive a reload of the page through extension storage", async () => {
  const data = {};
  const storage = { get: async key => ({ [key]: data[key] }), set: async values => Object.assign(data, structuredClone(values)) };
  const list = createCollection(createCollection([], "Kunden"), "Intern");
  await saveCollections(list, storage);
  assert.deepEqual(await loadCollections(storage), list);
  assert.deepEqual(await loadCollections({ get: async () => ({}) }), []);
});

test("a move request from the page names existing recordings by ID and one collection, or none to unsort", () => {
  assert.deepEqual(moveRequest({ ids: ["a", "b", "a"], collectionId: "c1" }), { ids: ["a", "b"], collectionId: "c1" });
  assert.deepEqual(moveRequest({ ids: ["a"], collectionId: null }), { ids: ["a"], collectionId: "" });
  assert.deepEqual(moveRequest({ ids: ["a"] }), { ids: ["a"], collectionId: "" });
  // eslint-disable-next-line no-sparse-arrays
  for (const bad of [{}, { ids: [] }, { ids: "a" }, { ids: [1] }, { ids: ["a", , "b"] }, { ids: ["a"], collectionId: 5 }, { ids: Array.from({ length: 10001 }, (_, i) => `x${i}`) }])
    assert.throws(() => moveRequest(bad), /Invalid move/, JSON.stringify(bad).slice(0, 60));
});

test("names are cut at whole characters, never inside an emoji", () => {
  const name = createCollection([], `${"a".repeat(59)}😀😀`)[0].name;
  assert.equal(name, `${"a".repeat(59)}😀`);
  assert.equal(name.isWellFormed(), true);
});

test("collection edits apply create, rename, move and delete to a list", () => {
  let list = applyCollectionEdit([], { op: "create", name: "A" });
  list = applyCollectionEdit(list, { op: "create", name: "B" });
  list = applyCollectionEdit(list, { op: "rename", id: list[0].id, name: "Kunden" });
  list = applyCollectionEdit(list, { op: "move", id: list[1].id, index: 0 });
  assert.deepEqual(list.map(item => item.name), ["B", "Kunden"]);
  assert.deepEqual(applyCollectionEdit(list, { op: "delete", id: list[0].id }).map(item => item.name), ["Kunden"]);
  assert.throws(() => applyCollectionEdit(list, { op: "drop" }), /Invalid collection edit/);
  assert.throws(() => applyCollectionEdit(list, { op: "move", id: list[0].id, index: "x" }), /Invalid collection edit/);
});

// A slow fake storage, so that edits from two tabs overlap.
function fakeWorker(initial = []) {
  const data = { recordingCollections: structuredClone(initial) };
  const storage = {
    get: async key => { await new Promise(resolve => setTimeout(resolve, 5)); return { [key]: structuredClone(data[key]) }; },
    set: async values => { await new Promise(resolve => setTimeout(resolve, 5)); Object.assign(data, structuredClone(values)); },
  };
  const writes = [];
  const records = { updateMany: async (ids, changes) => { writes.push({ ids, changes }); return ids.length; } };
  return { data, writes, store: createCollectionStore({ storage, records }) };
}

test("edits from two tabs at the same time all persist, each on the latest stored list", async () => {
  const { data, store } = fakeWorker();
  await Promise.all([store.edit({ op: "create", name: "Alpha" }), store.edit({ op: "create", name: "Beta" })]);
  assert.deepEqual(data.recordingCollections.map(item => item.name), ["Alpha", "Beta"]);
  // Deleted in another tab meanwhile: an edit from a stale tab does not bring it back.
  data.recordingCollections = data.recordingCollections.slice(1);
  const { collections } = await store.edit({ op: "create", name: "Gamma" });
  assert.deepEqual(collections.map(item => item.name), ["Beta", "Gamma"]);
  assert.deepEqual(data.recordingCollections.map(item => item.name), ["Beta", "Gamma"]);
});

test("deleting a collection never rewrites recordings; a newer move to another collection stays", async () => {
  const { store, writes } = fakeWorker([{ id: "alpha", name: "Alpha" }, { id: "beta", name: "Beta" }]);
  await store.move({ ids: ["r1"], collectionId: "beta" });
  await store.edit({ op: "delete", id: "alpha" });
  assert.deepEqual(writes, [{ ids: ["r1"], changes: { collectionId: "beta" } }]);
});

test("moves are checked against the stored collections before any recording changes", async () => {
  const { store, writes } = fakeWorker([{ id: "alpha", name: "Alpha" }]);
  await assert.rejects(store.move({ ids: ["r1"], collectionId: "deleted" }), /Sammlung gibt es nicht mehr/);
  // eslint-disable-next-line no-sparse-arrays
  await assert.rejects(store.move({ ids: ["r1", , "r2"], collectionId: "alpha" }), /Invalid move/);
  assert.deepEqual(writes, []);
  const many = Array.from({ length: 501 }, (_, i) => `r${i}`);
  assert.deepEqual(await store.move({ ids: many, collectionId: "alpha" }), { moved: 501 });
  assert.equal(writes.length, 1, "one write for the whole selection");
  assert.deepEqual(await store.move({ ids: ["r1"], collectionId: "" }), { moved: 1 });
});

test("a favorite request names recordings like a move and says yes or no; all are starred in one write", async () => {
  assert.deepEqual(favoriteRequest({ ids: ["a", "b", "a"], favorite: true }), { ids: ["a", "b"], favorite: true });
  assert.deepEqual(favoriteRequest({ ids: ["a"], favorite: false }), { ids: ["a"], favorite: false });
  // eslint-disable-next-line no-sparse-arrays
  for (const bad of [{ favorite: true }, { ids: [], favorite: true }, { ids: ["a", , "b"], favorite: true }, { ids: ["a"] }, { ids: ["a"], favorite: "ja" }, { ids: Array.from({ length: 10001 }, (_, i) => `x${i}`), favorite: true }])
    assert.throws(() => favoriteRequest(bad), /Invalid favorite request/, JSON.stringify(bad).slice(0, 60));
  const { store, writes } = fakeWorker();
  assert.deepEqual(await store.favorite({ ids: ["r1", "r2"], favorite: true }), { changed: 2 });
  await assert.rejects(store.favorite({ ids: ["r1"], favorite: 1 }), /Invalid favorite/);
  assert.deepEqual(writes, [{ ids: ["r1", "r2"], changes: { favorite: true } }]);
});
