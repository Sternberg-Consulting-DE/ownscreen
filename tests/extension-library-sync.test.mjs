import assert from "node:assert/strict";
import { test } from "node:test";
import { createBackgroundRetention } from "../chrome-extension/background-retention.js";
import { canExpireVideo, externalCopyConfirmed, normalizeRecordingRetention } from "../chrome-extension/capture-core.js";
import { translateText } from "../chrome-extension/i18n.js";
import { syncText } from "../chrome-extension/library-sync-ui.js";
import { sameContents } from "../chrome-extension/recording-folder.js";
import { entriesFor, fileStem, fileTitle, formatSync, mergeFile, parseSync } from "../chrome-extension/library-sync.js";

const empty = { tags: [], group: "", favorite: false, title: "Demo" };
// Two apps that share one file, each with its own details and its own written entry.
function pair() {
  let now = 1000;
  const app = (local = {}) => ({ local: { ...empty, ...local }, own: undefined });
  const sync = (me, ...others) => {
    now += 10;
    const { entry, changes } = mergeFile({ own: me.own, others: others.map(other => other.own).filter(Boolean), local: me.local, now });
    me.own = entry;
    Object.assign(me.local, changes);
    return changes;
  };
  return { app, sync };
}

test("a change in one app reaches the other and comes to rest", () => {
  const { app, sync } = pair();
  const chrome = app(), desktop = app();
  assert.deepEqual([sync(chrome, desktop), sync(desktop, chrome)], [{}, {}]);
  chrome.local.tags = ["Kunde"];
  chrome.local.group = "Projekt";
  sync(chrome, desktop);
  assert.deepEqual(sync(desktop, chrome), { tags: ["Kunde"], group: "Projekt" });
  assert.deepEqual([sync(chrome, desktop), sync(desktop, chrome)], [{}, {}]);
  // Taking a tag off counts as a change like any other.
  desktop.local.tags = [];
  sync(desktop, chrome);
  assert.deepEqual(sync(chrome, desktop), { tags: [] });
  assert.equal(chrome.local.group, "Projekt");
});

test("different details changed in both apps are both kept, and the later change of the same detail wins", () => {
  const { app, sync } = pair();
  const chrome = app(), desktop = app();
  sync(chrome, desktop);
  sync(desktop, chrome);
  chrome.local.tags = ["Chrome"];
  desktop.local.group = "Desktop";
  sync(chrome, desktop);
  assert.deepEqual(sync(desktop, chrome), { tags: ["Chrome"] });
  assert.deepEqual(sync(chrome, desktop), { group: "Desktop" });
  chrome.local.group = "Erst";
  sync(chrome, desktop);
  desktop.local.group = "Dann";
  sync(desktop, chrome);
  sync(chrome, desktop);
  assert.deepEqual([chrome.local.group, desktop.local.group], ["Dann", "Dann"]);
});

test("tags a file had in both apps before they were connected are put together", () => {
  const { app, sync } = pair();
  const chrome = app({ tags: ["a", "b"] }), desktop = app({ tags: ["b", "c"] });
  sync(chrome, desktop);
  sync(desktop, chrome);
  sync(chrome, desktop);
  assert.deepEqual([...chrome.local.tags].sort(), ["a", "b", "c"]);
  assert.deepEqual(chrome.local.tags, desktop.local.tags);
});

test("the title that came with a file is no change; a new one is", () => {
  const { app, sync } = pair();
  const chrome = app({ title: "Demo" }), desktop = app({ title: "Demo 02-01-2027" });
  sync(chrome, desktop);
  assert.deepEqual([sync(desktop, chrome), sync(chrome, desktop)], [{}, {}]);
  chrome.local.title = "Kundendemo";
  sync(chrome, desktop);
  assert.deepEqual(sync(desktop, chrome), { title: "Kundendemo" });
});

test("a value an app can only show shortened is not a change and stays complete for the others", () => {
  const long = "Ein sehr langes Schlagwort für das Archiv";
  const show = (field, value) => field === "tags" ? value.map(tag => tag.slice(0, 10)) : value;
  const first = mergeFile({ others: [{ tags: [[long], 5] }], local: empty, now: 10, show });
  assert.deepEqual(first.changes, { tags: [long] });
  const later = mergeFile({ own: first.entry, others: [], local: { ...empty, tags: [long.slice(0, 10)] }, now: 20, show });
  assert.deepEqual([later.entry.tags, later.changes], [[[long], 5], {}]);
});

test("two changes at the same time end the same way in both apps", () => {
  const a = { group: ["A", 50] }, b = { group: ["B", 50] };
  const one = mergeFile({ own: a, others: [b], local: { ...empty, group: "A" }, now: 60 });
  const two = mergeFile({ own: b, others: [a], local: { ...empty, group: "B" }, now: 60 });
  assert.deepEqual([one.entry.group, two.entry.group], [["B", 50], ["B", 50]]);
});

test("a change here beats a clock that runs ahead in another app", () => {
  const { entry } = mergeFile({ own: { group: ["Alt", 9000] }, others: [{ group: ["Alt", 9000] }], local: { ...empty, group: "Neu" }, now: 100 });
  assert.deepEqual(entry.group, ["Neu", 9001]);
});

test("sync files are written in a fixed order and read back; damaged parts are left out", () => {
  const files = new Map([["b.mp4", { size: 2, tags: [["x"], 3] }], ["a.mp4", { size: 1, created: 7, group: ["G", 2] }]]);
  const content = formatSync("desktop", files);
  assert.equal(content, formatSync("desktop", new Map([...files].reverse())));
  const read = parseSync(content);
  assert.equal(read.app, "desktop");
  assert.deepEqual([...read.files], [["a.mp4", { size: 1, created: 7, group: ["G", 2] }], ["b.mp4", { size: 2, tags: [["x"], 3] }]]);
  for (const broken of ["", "{", "[]", "null", '{"version":2,"files":{}}', '{"version":1}']) assert.equal(parseSync(broken), null, broken);
  const odd = parseSync(JSON.stringify({ version: 1, app: "?", files: {
    "no-size.mp4": { tags: [["x"], 1] },
    "odd.mp4": { size: 5, tags: ["x", 1], group: [7, 1], favorite: ["yes", 1], title: ["Gut", "now"], created: -1 },
    "long.mp4": { size: 5, group: ["x".repeat(301), 1] },
  } }));
  assert.deepEqual([...odd.files], [["odd.mp4", { size: 5 }], ["long.mp4", { size: 5 }]]);
});

test("details of files in the trash travel too and are found for a restored file", () => {
  const entry = { size: 10, tags: [["alt"], 1] };
  const read = parseSync(formatSync("chrome", new Map(), new Map([["a.mp4", entry]])));
  assert.deepEqual([...read.trash], [["a.mp4", entry]]);
  assert.deepEqual(entriesFor([read], { name: "a.mp4", size: 10 }), [entry]);
  assert.equal(parseSync(formatSync("chrome", new Map())).trash.size, 0);
});

test("another file that once had the same name does not count", () => {
  const others = [parseSync(formatSync("chrome", new Map([["a.mp4", { size: 10, tags: [["alt"], 1] }]])))];
  assert.equal(entriesFor(others, { name: "a.mp4", size: 11 }).length, 0);
  assert.equal(entriesFor(others, { name: "a.mp4", size: 10 }).length, 1);
});

test("titles become file names every system accepts", () => {
  assert.equal(fileTitle(' .Kunde: "A/B"?. '), "Kunde- -A-B--");
  assert.equal(fileStem("Demo 1.0.mp4"), "Demo 1.0");
});

test("automatic cleanup frees the browser copy of a shared recording and keeps it listed", async () => {
  const video = (id, more) => ({ id, createdAt: 1, status: "finished", kind: "video", mimeType: "video/mp4", bytes: 5, ...more });
  const records = [
    video("shared", { syncFile: { name: "a.mp4" } }),
    video("open", { syncFile: { name: "b.mp4" } }),
    video("missing", { syncFile: { name: "c.mp4", missing: true } }),
    video("freed", { syncFile: { name: "d.mp4" }, external: true }),
    video("browser-only"),
  ];
  const freed = [], sent = [], unlinked = [];
  const { cleanExpiredRecordings } = createBackgroundRetention({
    chrome: {
      storage: { local: { get: async () => ({ days: 30 }) } },
      runtime: { getURL: path => "https://extension.test/" + path, sendMessage: async message => sent.push(message.type),
        getContexts: async () => [{ documentUrl: "https://extension.test/editor.html?id=open" }] },
    },
    ExtensionStore: { list: async () => records, removeExpiredVideos: async () => assert.fail("nothing may leave the list") },
    RECORDING_RETENTION_KEY: "days", normalizeRecordingRetention, canExpireVideo, externalCopyConfirmed,
    folderCopyExists: async () => true, exportBlob: async () => null, terminalStates: ["idle"], folderWrites: new Map(), cloudUploads: new Map(),
    getState: () => ({ status: "idle" }), isBusy: () => false, publish: async () => {}, forgetRecordingLinks: async ids => unlinked.push(...ids),
    freeSharedCopy: async (record, isCurrent) => isCurrent(record) && Boolean(freed.push(record.id)),
  });
  await cleanExpiredRecordings();
  assert.deepEqual([freed, unlinked, sent], [["shared"], ["shared"], ["RECORDINGS_CHANGED"]]);
});

test("files count as the same only when every byte is", async () => {
  const size = 8 * 1024 * 1024 + 7, bytes = new Uint8Array(size).fill(3);
  const other = (at, length = size) => { const copy = bytes.slice(0, length); if (at >= 0) copy[at] ^= 1; return new Blob([copy]); };
  const file = new Blob([bytes]);
  assert.equal(await sameContents(file, other(-1)), true);
  for (const at of [0, size - 8, size - 7, size - 1]) assert.equal(await sameContents(file, other(at)), false, String(at));
  assert.equal(await sameContents(file, other(-1, size - 1)), false);
});

test("the sync bar speaks every language", () => {
  const texts = [{ paused: true }, { busy: true }, { remaining: 1 }, { remaining: 4 }, { desktop: true, count: 1 }, { desktop: true, count: 7 }, { count: 1 }, { count: 7 }]
    .map(syncText).concat("Zugriff erlauben", "Einstellungen öffnen");
  for (const language of ["en", "fr", "es"]) for (const text of texts) assert.notEqual(translateText(text, language), text, `${language}: ${text}`);
});
