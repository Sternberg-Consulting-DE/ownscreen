import assert from "node:assert/strict";
import test from "node:test";
import { collectionShareText, reusableLink, shareCollection } from "../chrome-extension/library-share-collection.js";

const now = Date.UTC(2026, 11, 1);

test("a link made before is used again when it has the same access and has not expired", () => {
  const recording = { cloud: { onedrive: { itemId: "a", shareUrl: "https://1drv.ms/a", scope: "anyone", expiresAt: null } } };
  assert.equal(reusableLink(recording, "onedrive", "anyone", now), "https://1drv.ms/a");
  assert.equal(reusableLink(recording, "onedrive", "organization", now), "");
  assert.equal(reusableLink(recording, "googledrive", "anyone", now), "");
  const expired = { cloud: { onedrive: { ...recording.cloud.onedrive, expiresAt: new Date(now - 1000).toISOString() } } };
  assert.equal(reusableLink(expired, "onedrive", "anyone", now), "");
  const later = { cloud: { onedrive: { ...recording.cloud.onedrive, expiresAt: new Date(now + 86400000).toISOString() } } };
  assert.equal(reusableLink(later, "onedrive", "anyone", now), "https://1drv.ms/a");
});

test("sharing a collection makes one link per recording, one after another, and goes on after a failure", async () => {
  const calls = [], progress = [];
  const api = async (type, values) => {
    calls.push([type, values.id, values.provider, values.scope]);
    if (values.id === "bad") throw new Error("Kein Speicherplatz.");
    return { url: `https://share.example/${values.id}` };
  };
  const recordings = [
    { id: "a", name: "Demo" },
    { id: "bad", name: "Kaputt" },
    { id: "c", displayName: "Rechnung", cloud: { onedrive: { shareUrl: "https://1drv.ms/c", scope: "anyone" } } },
  ];
  const result = await shareCollection({ api, recordings, provider: "onedrive", scope: "anyone", now, onProgress: (done, total) => progress.push(`${done}/${total}`) });
  assert.deepEqual(result.links, [{ id: "a", name: "Demo", url: "https://share.example/a" }, { id: "c", name: "Rechnung", url: "https://1drv.ms/c" }]);
  assert.deepEqual(result.failures, [{ id: "bad", name: "Kaputt", error: "Kein Speicherplatz." }]);
  assert.deepEqual(calls, [["CREATE_CLOUD_LINK", "a", "onedrive", "anyone"], ["CREATE_CLOUD_LINK", "bad", "onedrive", "anyone"]]);
  assert.deepEqual(progress, ["1/3", "2/3", "3/3"]);
  assert.deepEqual(result.skipped, []);
});

test("the text to send lists the collection and one line per recording", () => {
  assert.equal(collectionShareText("Kunden", [{ name: "Demo", url: "https://a" }, { name: "", url: "https://b" }]),
    "Kunden\n\nDemo: https://a\nAufnahme: https://b");
});

test("a recording moved out or deleted meanwhile is skipped, and a public link is never quietly narrowed", async () => {
  const calls = [];
  const api = async (type, values) => { calls.push(values.id); return { url: `https://share.example/${values.id}` }; };
  const recordings = [
    { id: "a", name: "Bleibt" },
    { id: "moved", name: "Verschoben" },
    { id: "public", name: "Öffentlich", cloud: { googledrive: { shareUrl: "https://drive/p", scope: "anyone" } } },
  ];
  const result = await shareCollection({ api, recordings, provider: "googledrive", scope: "organization", now,
    current: async recording => recording.id === "moved" ? null : recording });
  assert.deepEqual(result.links.map(link => link.id), ["a"]);
  assert.deepEqual(result.skipped, ["moved"]);
  assert.deepEqual(result.failures.map(failure => [failure.id, failure.error]), [["public", "Hat schon einen Link für jeden. Ändere ihn einzeln unter „Online teilen…“."]]);
  assert.deepEqual(calls, ["a"]);
});
