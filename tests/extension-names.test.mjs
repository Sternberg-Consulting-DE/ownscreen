import assert from "node:assert/strict";
import test from "node:test";
import { cleanName, renameRecording } from "../chrome-extension/names.js";

test("a name is tidied and cut at whole characters, never inside an emoji", () => {
  assert.equal(cleanName("  Kunden \n  demo  ", 120), "Kunden demo");
  assert.equal(cleanName("x".repeat(200), 120).length, 120);
  const cut = cleanName(`${"a".repeat(119)}😀😀`, 120);
  assert.equal(cut, `${"a".repeat(119)}😀`);
  assert.equal(cut.isWellFormed(), true);
  for (const empty of ["", "   ", null, undefined]) assert.throws(() => cleanName(empty, 120), /Gib einen Namen ein/);
});

test("renaming a recording stores the tidied name and says when the recording is gone", async () => {
  const saved = [];
  const records = { update: async (id, changes) => { saved.push({ id, changes }); return id === "gone" ? null : { id, ...changes }; } };
  assert.deepEqual(await renameRecording(records, "r1", "  Neue   Demo "), { recording: { id: "r1", name: "Neue Demo" } });
  await assert.rejects(renameRecording(records, "gone", "Demo"), /nicht mehr verfügbar/);
  await assert.rejects(renameRecording(records, "r1", "  "), /Gib einen Namen ein/);
  assert.deepEqual(saved.map(entry => entry.id), ["r1", "gone"], "an empty name changes nothing");
});
