import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { chromeSiteSettingsUrl, isVirtualDevice, mediaPermissionView, requestedKinds } from "../chrome-extension/media-permission-state.js";
import { registerMediaPermissionOpener } from "../chrome-extension/media-permission-opener.js";
import capture from "../chrome-extension/i18n-capture.js";
import editing from "../chrome-extension/i18n-editing.js";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const EXT = `chrome-extension://${ID}/`;

test("the permission page explains Chrome's question before asking, and shows live devices once allowed", () => {
  assert.equal(mediaPermissionView({ microphone: "prompt" }), "ask");
  assert.equal(mediaPermissionView({ microphone: "granted", camera: "prompt" }), "ask");
  assert.equal(mediaPermissionView({ microphone: "granted" }), "live");
  assert.equal(mediaPermissionView({ microphone: "granted", camera: "granted" }), "live");
});

test("a refusal in Chrome shows the Chrome steps, a refusal by the operating system its own steps", () => {
  assert.equal(mediaPermissionView({ microphone: "denied" }), "denied");
  assert.equal(mediaPermissionView({ microphone: "granted", camera: "denied" }), "denied");
  // Chrome allows the site, but macOS or Windows blocks Chrome itself.
  assert.equal(mediaPermissionView({ microphone: "granted" }, { name: "NotAllowedError" }), "system");
  assert.equal(mediaPermissionView({ microphone: "granted" }, { name: "NotReadableError" }), "system");
  assert.equal(mediaPermissionView({ microphone: "granted" }, { name: "NotFoundError" }), "missing");
  // A refusal in Chrome's own prompt turns the state to denied.
  assert.equal(mediaPermissionView({ microphone: "denied" }, { name: "NotAllowedError" }), "denied");
});

test("only microphone and camera can be requested on the permission page", () => {
  assert.deepEqual(requestedKinds("microphone"), ["microphone"]);
  assert.deepEqual(requestedKinds("camera,microphone"), ["microphone", "camera"]);
  assert.deepEqual(requestedKinds("screen,<script>"), ["microphone"]);
  assert.deepEqual(requestedKinds(""), ["microphone"]);
});

test("microphones with Virtual in their name are flagged", () => {
  for (const label of ["BlackHole Virtual Audio", "VB-Audio VIRTUAL Cable", "Microsoft Teams virtual microphone"])
    assert.equal(isVirtualDevice(label), true, label);
  for (const label of ["MacBook Pro Microphone", "USB Audio Device", ""])
    assert.equal(isVirtualDevice(label), false, label);
});

test("the Chrome settings link names this extension as the site", () => {
  assert.equal(chromeSiteSettingsUrl(`chrome-extension://${ID}`),
    `chrome://settings/content/siteDetails?site=chrome-extension%3A%2F%2F${ID}`);
});

function opener() {
  const created = [], updated = [], focused = [];
  let listener, removed, contexts = [];
  const chrome = {
    runtime: { id: ID, getURL: path => EXT + path, getContexts: async () => contexts,
      onMessage: { addListener(value) { listener = value; } } },
    tabs: { create: async value => { created.push(value); contexts = [{ contextType: "TAB", tabId: 9, windowId: 4, documentUrl: value.url }]; return { id: 9, windowId: 4 }; },
      update: async (id, value) => { updated.push([id, value]); if (value.url) contexts = [{ ...contexts[0], documentUrl: value.url }]; },
      onRemoved: { addListener(value) { removed = value; } } },
    windows: { update: async (id, value) => { focused.push([id, value]); } },
  };
  registerMediaPermissionOpener(chrome);
  // Returns the answer as a promise plus whether it already arrived.
  const send = (message, sender) => {
    const reply = { settled: false };
    reply.answer = new Promise(resolve => {
      const handled = listener(message, sender, value => { reply.settled = true; resolve(value); });
      if (handled !== true) { reply.settled = true; resolve(undefined); }
    });
    return reply;
  };
  const tick = () => new Promise(resolve => setTimeout(resolve, 10));
  const pageSender = { id: ID, url: EXT + "media-permission.html?kinds=microphone", tab: { id: 9 } };
  const granted = kinds => send({ target: "media-permission", type: "MEDIA_PERMISSION_GRANTED", kinds }, pageSender);
  return { created, updated, focused, send, tick, granted, close: () => removed(9) };
}
const ask = kinds => ({ target: "media-permission", type: "OPEN_MEDIA_PERMISSION", kinds });
const offscreenSender = { id: ID, url: EXT + "offscreen.html" };

test("a refused microphone opens one permission tab and reports success only once it is allowed", async () => {
  const run = opener();
  const reply = run.send(ask(["microphone"]), offscreenSender);
  await run.tick();
  assert.equal(run.created.length, 1);
  assert.equal(run.created[0].url, EXT + "media-permission.html?kinds=microphone");
  assert.equal(run.created[0].active, true);
  assert.equal(reply.settled, false, "no success while the page still waits for the user");
  run.granted(["microphone"]);
  assert.deepEqual(await reply.answer, { ok: true });
});

test("a camera request reuses an open microphone tab, adds the camera and waits for both", async () => {
  const run = opener();
  const microphone = run.send(ask(["microphone"]), offscreenSender);
  await run.tick();
  const camera = run.send(ask(["camera"]), { id: ID, url: EXT + "controls.html" });
  await run.tick();
  assert.equal(run.created.length, 1, "an open permission tab is reused");
  assert.deepEqual(run.updated, [[9, { url: EXT + "media-permission.html?kinds=microphone,camera", active: true }]]);
  assert.deepEqual(run.focused, [[4, { focused: true }]]);
  run.granted(["microphone"]);
  assert.deepEqual(await microphone.answer, { ok: true });
  await run.tick();
  assert.equal(camera.settled, false, "the microphone alone does not answer the camera request");
  run.granted(["microphone", "camera"]);
  assert.deepEqual(await camera.answer, { ok: true });
});

test("asking again for kinds the open tab already covers only focuses it", async () => {
  const run = opener();
  run.send(ask(["microphone", "camera"]), offscreenSender);
  await run.tick();
  run.send(ask(["camera"]), offscreenSender);
  await run.tick();
  assert.deepEqual(run.updated, [[9, { active: true }]]);
});

test("closing the permission tab without allowing reports the refusal", async () => {
  const run = opener();
  const reply = run.send(ask(["microphone"]), offscreenSender);
  await run.tick();
  run.close();
  const answer = await reply.answer;
  assert.equal(answer.ok, false);
  assert.ok(answer.error);
});

test("only the recorder's own pages can open the permission tab or report a grant", async () => {
  const run = opener();
  run.send(ask(["microphone"]), { id: "other-extension", url: "chrome-extension://other/offscreen.html" });
  run.send(ask(["microphone"]), { id: ID, url: "https://example.test/", tab: { id: 1 } });
  run.send({ ...ask(["microphone"]), target: "background" }, offscreenSender);
  await run.tick();
  assert.equal(run.created.length, 0);
  const reply = run.send(ask(["microphone"]), offscreenSender);
  await run.tick();
  run.send({ target: "media-permission", type: "MEDIA_PERMISSION_GRANTED", kinds: ["microphone"] }, { id: ID, url: "https://example.test/" });
  await run.tick();
  assert.equal(reply.settled, false);
});

async function acquire(error, kind) {
  const messages = [];
  const source = await readFile(new URL("../chrome-extension/offscreen.js", import.meta.url), "utf8");
  const functions = source.slice(source.indexOf("async function acquireMedia("), source.indexOf("// Chrome's own voice processing"));
  const context = vm.createContext({ setTimeout, clearTimeout, Error,
    navigator: { mediaDevices: { getUserMedia: () => Promise.reject(Object.assign(new Error("denied"), { name: error })) } },
    chrome: { runtime: { sendMessage: async message => { messages.push(JSON.parse(JSON.stringify(message))); } } } });
  vm.runInContext(functions + "\nglobalThis.acquire=acquireMedia;", context);
  const failure = await context.acquire({ audio: true }, kind).then(() => null, value => value);
  return { failure, messages };
}

test("a refused microphone or camera opens the permission page, a refused screen does not", async () => {
  for (const kind of ["microphone", "camera"]) {
    const { failure, messages } = await acquire("NotAllowedError", kind);
    assert.ok(failure, kind);
    assert.deepEqual(messages, [{ target: "media-permission", type: "OPEN_MEDIA_PERMISSION", kinds: [kind] }]);
  }
  assert.deepEqual((await acquire("NotAllowedError", "source")).messages, []);
  assert.deepEqual((await acquire("NotFoundError", "microphone")).messages, []);
});

test("default shortcuts: screenshots and start on Alt+Shift, the global stop stays Ctrl+Shift+8", async () => {
  const manifest = JSON.parse(await readFile(new URL("../chrome-extension/manifest.json", import.meta.url), "utf8"));
  const keys = Object.fromEntries(Object.entries(manifest.commands)
    .filter(([, command]) => command.suggested_key).map(([name, command]) => [name, command.suggested_key.default]));
  assert.deepEqual(keys, { "capture-visible": "Alt+Shift+V", "capture-region": "Alt+Shift+S",
    "start-recording": "Alt+Shift+R", "stop-recording": "Ctrl+Shift+8" });
  // Chrome accepts at most four suggested keys; global ones must be Ctrl+Shift+digit.
  for (const [name, command] of Object.entries(manifest.commands))
    if (command.global && command.suggested_key) assert.match(command.suggested_key.default, /^Ctrl\+Shift\+[0-9]$/, name);
});

test("the new permission and clipboard texts exist in all four languages", async () => {
  const rows = new Map([...capture, ...editing].map(row => [row[0], row]));
  const page = await readFile(new URL("../chrome-extension/media-permission.html", import.meta.url), "utf8");
  for (const text of ["Beim Besuch der Website zulassen", "In die Zwischenablage kopiert",
    "Mikrofone mit „Virtual“ im Namen", "Zugriff erlauben", "Flatpak"]) {
    const row = [...rows.values()].find(entry => entry[0].includes(text));
    assert.ok(row, text);
    assert.equal(row.length, 4, text);
    assert.ok(row.every(value => typeof value === "string" && value.trim()), text);
  }
  assert.match(page, /Beim Besuch der Website zulassen/);
  for (const system of ["macOS", "Windows", "Linux"]) assert.match(page, new RegExp(`<h3>${system}</h3>`));
  assert.doesNotMatch(page, /Mitarbeitende|:innen|\*innen/);
});
