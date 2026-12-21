import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, utimes, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler } from "../helper/host.mjs";
test("Browser capture requests expire, contain no URLs and can only be claimed once", async t => {
  const folder = await mkdtemp(join(tmpdir(), "ownscreen-mode-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const handler = createHandler({ folder });
  const claim = () => handler({ type: "capture.claim" });
  await writeFile(join(folder, "capture-notallowed-ABC123"), "");
  await writeFile(join(folder, "capture-visible-ABC124"), "not empty");
  const old = join(folder, "capture-tab-ABC123");
  await writeFile(old, "");
  await utimes(old, new Date(0), new Date(0));
  assert.deepEqual(await claim(), { ok: true, mode: null });
  for (const mode of ["tab", "visible", "fullpage"]) {
    await writeFile(join(folder, "capture-" + mode + "-test01"), "");
    const results = await Promise.all([claim(), claim()]);
    assert.equal(results.filter(r => r.mode === mode).length, 1);
    assert.equal(results.filter(r => r.mode === null).length, 1);
  }
});
