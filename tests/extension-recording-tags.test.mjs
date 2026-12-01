import assert from "node:assert/strict";
import test from "node:test";
import { applyTags, normalizeTags, tagRequest, tagColor, tagsFit } from "../chrome-extension/recording-tags.js";
import { createCollectionStore } from "../chrome-extension/recording-collections.js";

test("tags are tidied, cut at whole characters, kept once regardless of case and limited to 20", () => {
  assert.deepEqual(normalizeTags(["  Kunde  A ", "kunde a", "", "  ", 5, null, "Intern"]), ["Kunde A", "Intern"]);
  const long = normalizeTags([`${"a".repeat(29)}😀😀`])[0];
  assert.equal(long, `${"a".repeat(29)}😀`);
  assert.equal(normalizeTags(Array.from({ length: 30 }, (_, i) => `t${i}`)).length, 20);
  assert.deepEqual(normalizeTags("kaputt"), []);
});

test("adding keeps the spelling a recording already has; removing ignores case", () => {
  assert.deepEqual(applyTags(["Kunde"], { add: ["kunde", "Demo"] }), ["Kunde", "Demo"]);
  assert.deepEqual(applyTags(["Kunde", "Demo"], { remove: ["KUNDE"] }), ["Demo"]);
  assert.deepEqual(applyTags(undefined, { add: ["Neu"] }), ["Neu"]);
  // At the limit, a tag taken off makes room for the one added in the same change.
  const full = Array.from({ length: 20 }, (_, i) => `Tag ${i}`);
  const replaced = applyTags(full, { add: ["Ersatz"], remove: ["Tag 0"] });
  assert.equal(replaced.length, 20);
  assert.equal(replaced.at(-1), "Ersatz");
  assert.equal(replaced.includes("Tag 0"), false);
});

test("each tag always gets the same colour from its name, whatever its case", () => {
  assert.equal(tagColor("Kunde"), tagColor("kunde"));
  assert.match(String(tagColor("Kunde")), /^[0-7]$/);
});

test("a tag request names recordings like a move and at least one tag to add or remove", () => {
  assert.deepEqual(tagRequest({ ids: ["a", "a"], add: [" Demo "] }), { ids: ["a"], add: ["Demo"], remove: [] });
  assert.deepEqual(tagRequest({ ids: ["a"], remove: ["Demo"] }), { ids: ["a"], add: [], remove: ["Demo"] });
  // eslint-disable-next-line no-sparse-arrays
  for (const bad of [{ add: ["x"] }, { ids: ["a"] }, { ids: ["a"], add: ["  "] }, { ids: ["a"], add: "x" }, { ids: ["a", , "b"], add: ["x"] }, { ids: ["a"], add: [5] }])
    assert.throws(() => tagRequest(bad), /Invalid tag request/, JSON.stringify(bad));
});

test("the service worker tags many recordings in one write, each keeping its own other tags", async () => {
  const stored = { r1: { id: "r1", tags: ["Alt"] }, r2: { id: "r2" } };
  const writes = [];
  const records = { updateMany: async (ids, change) => {
    writes.push(ids);
    for (const id of ids) if (stored[id]) stored[id] = { ...stored[id], ...change(stored[id]) };
    return ids.filter(id => stored[id]).length;
  } };
  const store = createCollectionStore({ storage: { get: async () => ({}), set: async () => {} }, records });
  assert.deepEqual(await store.tags({ ids: ["r1", "r2"], add: ["Neu"] }), { changed: 2 });
  assert.deepEqual([stored.r1.tags, stored.r2.tags], [["Alt", "Neu"], ["Neu"]]);
  await store.tags({ ids: ["r1", "r2"], remove: ["alt"] });
  assert.deepEqual([stored.r1.tags, stored.r2.tags], [["Neu"], ["Neu"]]);
  assert.equal(writes.length, 2);
  await assert.rejects(store.tags({ ids: ["r1"] }), /Invalid tag request/);
});

test("a tag fits only on recordings with room for it, or that have it already", () => {
  const full = Array.from({ length: 20 }, (_, i) => `Tag ${i}`);
  assert.equal(tagsFit([{ tags: full }, { tags: [] }], "Neu"), false);
  assert.equal(tagsFit([{ tags: full }], "tag 3"), true);
  assert.equal(tagsFit([{ tags: full.slice(1) }, {}], "Neu"), true);
});
