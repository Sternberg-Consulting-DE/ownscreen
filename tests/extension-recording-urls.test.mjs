import assert from "node:assert/strict";
import test from "node:test";
import { recordingUrlCache } from "../chrome-extension/capture-core.js";

function deferred() {
  let resolve;
  return { promise: new Promise(done => { resolve = done; }), resolve };
}

test("editors opening one recording at the same time share a single link", async () => {
  const created = [], revoked = [], gate = deferred();
  const cache = recordingUrlCache({ create: blob => { created.push(blob); return `blob:${created.length}`; }, revoke: url => revoked.push(url) });
  let loads = 0;
  const load = async () => { loads++; await gate.promise; return "video"; };
  const opening = [cache.get("a", load), cache.get("a", load), cache.get("a", load)];
  gate.resolve();
  assert.deepEqual(await Promise.all(opening), ["blob:1", "blob:1", "blob:1"]);
  assert.equal(loads, 1);
  await cache.revoke(["a"]);
  assert.deepEqual(revoked, ["blob:1"]);
});

test("a recording deleted while it is still loading leaves no link behind", async () => {
  const revoked = [], gate = deferred();
  const cache = recordingUrlCache({ create: () => "blob:late", revoke: url => revoked.push(url) });
  const opening = cache.get("a", () => gate.promise);
  const removing = cache.revoke(["a"]);
  gate.resolve("video");
  await removing;
  assert.equal(await opening, "blob:late");
  assert.deepEqual(revoked, ["blob:late"]);
});

test("a failed load is not cached, so the next open tries again", async () => {
  const cache = recordingUrlCache({ create: () => "blob:ok", revoke() {} });
  await assert.rejects(cache.get("a", async () => { throw new Error("read failed"); }), /read failed/);
  assert.equal(await cache.get("a", async () => "video"), "blob:ok");
});
