// Checks the Firefox package in a real, separate Firefox with a temporary
// profile and a local test page: screenshots, a recording started from the
// real toolbar popup, the clipboard notice and the editor's playback.
// Firefox's share dialog cannot be answered by a script, so the recorder tab
// gets a drawn test picture as the "shared screen". Everything after that is
// the extension's own code path.
// Run: npm run package:extension:firefox && node tools/test/test-extension-firefox.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { FIREFOX_ID } from "../build/firefox-manifest.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const firefoxBinary = process.env.FIREFOX_BIN || "/Applications/Firefox.app/Contents/MacOS/firefox";
const UUID = "0f5c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
const extensionUrl = path => `moz-extension://${UUID}/${path}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const unpacked = await mkdtemp(join(tmpdir(), "ownscreen-firefox-"));
const downloads = await mkdtemp(join(tmpdir(), "ownscreen-firefox-downloads-"));
execFileSync("unzip", ["-q", join(project, "artifacts", "OwnScreen-Firefox.zip"), "-d", unpacked]);
const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(`<!doctype html><title>Firefox fixture</title><body style="margin:0;height:2400px;background:linear-gradient(#0a8,#25b)"><h1 style="color:#fff;padding:40px">OwnScreen Firefox fixture</h1></body>`);
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const fixtureUrl = `http://127.0.0.1:${server.address().port}/`;

const browser = await puppeteer.launch({ browser: "firefox", executablePath: firefoxBinary, headless: !process.env.HEADFUL,
  // A separate instance, so an open Firefox of the user is never touched.
  args: ["--no-remote", "--new-instance"], dumpio: Boolean(process.env.DUMPIO), env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
  extraPrefsFirefox: { "extensions.webextensions.uuids": JSON.stringify({ [FIREFOX_ID]: UUID }),
    "media.navigator.streams.fake": true, "media.navigator.permission.disabled": true,
    "devtools.console.stdout.chrome": Boolean(process.env.DUMPIO), "devtools.console.stdout.content": Boolean(process.env.DUMPIO),
    "browser.download.folderList": 2, "browser.download.dir": downloads, "browser.download.useDownloadDir": true, "browser.download.always_ask_before_handling_new_types": false } });
const bidi = (method, params) => browser.connection.send(method, params).then(({ result }) => result);
async function context(suffix) {
  return (await bidi("browsingContext.getTree", {})).contexts.find(entry => entry.url.includes(suffix))?.context;
}
async function evaluateIn(suffix, expression) {
  const result = await bidi("script.evaluate", { expression, target: { context: await context(suffix) }, awaitPromise: true, resultOwnership: "none" });
  if (result.type === "exception") throw new Error(result.exceptionDetails.text);
  return result.result?.value;
}
// A trusted click, as Firefox requires one before it opens its share dialog.
async function click(suffix, selector) {
  const rect = JSON.parse(await evaluateIn(suffix, `JSON.stringify(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`));
  await bidi("input.performActions", { context: await context(suffix), actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [
    { type: "pointerMove", x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] }] });
}
// The toolbar button, triggered in Firefox's own window as a click would.
async function openPopup() {
  await extension.evaluate(() => chrome.extension.getViews({ type: "popup" })[0]?.close());
  await sleep(300);
  const chromeWindow = (await bidi("browsingContext.getTree", { "moz:scope": "chrome" })).contexts[0].context;
  const triggered = await bidi("script.evaluate", { target: { context: chromeWindow }, awaitPromise: true, resultOwnership: "none", expression: `(async () => {
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const extension = ExtensionParent.GlobalManager.getExtension(${JSON.stringify(FIREFOX_ID)});
    await extension.apiManager.global.browserActionFor(extension).triggerAction(window);
  })()` });
  if (triggered.type === "exception") throw new Error("Toolbar action failed: " + triggered.exceptionDetails.text);
  for (let attempt = 0; attempt < 40; attempt++) {
    await sleep(150);
    if (await extension.evaluate(() => { const view = chrome.extension.getViews({ type: "popup" })[0]; return Boolean(view) && view.document.body.style.visibility !== "hidden"; })) return;
  }
  throw new Error("The toolbar popup did not open: " + await extension.evaluate(() => { const views = chrome.extension.getViews({ type: "popup" }); return views.length + " " + (views[0]?.document.body.style.visibility ?? "") + " " + (views[0]?.document.body.innerText.slice(0, 80) ?? ""); }));
}
// The popup is an extension page; another extension page reaches it like the extension does.
const inPopup = (fn, ...args) => extension.evaluate((source, args) =>
  chrome.extension.getViews({ type: "popup" })[0].eval(`(${source})(...${JSON.stringify(args)})`), fn.toString(), args);
const state = async () => (await extension.evaluate(() => chrome.runtime.sendMessage({ target: "background", type: "GET_STATE" }))).state;
const records = () => extension.evaluate(async () => (await (await import("./capture-core.js")).ExtensionStore.list()).map(({ kind, status, mimeType, width, height, durationMs }) => ({ kind, status, mimeType, width, height, durationMs })));
async function until(check, label, timeout = 15000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(250)) if (await check()) return;
  throw new Error(`Timed out: ${label}`);
}
const showFixture = () => extension.evaluate(async url => {
  const tab = (await chrome.tabs.query({})).find(entry => entry.url?.startsWith(url));
  await chrome.tabs.update(tab.id, { active: true });
}, fixtureUrl);

// Stands in for the screen the user picks in Firefox's share dialog.
const fakeShare = `(${() => {
  navigator.mediaDevices.getDisplayMedia = async () => {
    // Like Firefox: sharing needs the click of the user.
    if (!navigator.userActivation.isActive) throw new DOMException("getDisplayMedia requires transient activation", "InvalidStateError");
    const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 720 }), draw = canvas.getContext("2d");
    let frame = 0;
    setInterval(() => { draw.fillStyle = `hsl(${frame++ * 9 % 360} 70% 50%)`; draw.fillRect(0, 0, 1280, 720); }, 40);
    const stream = canvas.captureStream(25), track = stream.getVideoTracks()[0], settings = track.getSettings.bind(track);
    track.getSettings = () => ({ ...settings(), displaySurface: "monitor" });
    return stream;
  };
}})()`;

let extension;
try {
  await browser.installExtension(unpacked);
  extension = await browser.newPage();
  await extension.goto(extensionUrl("options.html"), { waitUntil: "domcontentloaded" }).catch(() => {});
  await until(() => extension.evaluate(() => document.readyState === "complete"), "settings page");
  const settingsHidden = await extension.evaluate(() => document.getElementById("recordingFolder").hidden);
  assert.equal(settingsHidden, true, "Firefox has no folder access, so its settings are hidden");
  const fixture = await browser.newPage();
  await fixture.goto(fixtureUrl);
  await fixture.evaluate(() => { window.notices = []; new MutationObserver(records => { for (const record of records) for (const node of record.addedNodes)
    if (node.shadowRoot) setTimeout(() => window.notices.push(node.shadowRoot.textContent), 50); }).observe(document.body, { childList: true }); });
  await extension.evaluate(async () => { const { recorderPreferences = {} } = await chrome.storage.local.get("recorderPreferences");
    await chrome.storage.local.set({ recorderPreferences: { ...recorderPreferences, copyScreenshotToClipboard: true, skipAnnotation: "always", autoDownload: false, askWhereToSave: false } }); });

  // Screenshots of the visible part and of the whole page.
  for (const capture of ["visible", "fullpage"]) {
    await showFixture(); await openPopup();
    await inPopup(capture => { document.getElementById("screenshotTab").click(); document.querySelector(`[data-capture="${capture}"]`).click(); }, capture);
    await until(async () => (await records()).filter(record => record.kind === "image").length === (capture === "visible" ? 1 : 2), `${capture} screenshot`);
    // Afterwards OwnScreen brings its menu back; only then is the step done.
    await until(() => extension.evaluate(() => chrome.extension.getViews({ type: "popup" }).length > 0), `${capture}: menu back`).catch(() => {});
    await sleep(1000);
  }
  const images = (await records()).filter(record => record.kind === "image");
  await until(async () => (await readdir(downloads)).filter(name => name.endsWith(".png")).length === 2, "both screenshots downloaded");
  assert.ok(images.some(image => image.height > 2000), "The full-page screenshot covers the whole page");
  assert.ok((await fixture.evaluate(() => window.notices)).some(text => /clipboard|Zwischenablage/i.test(text)), "The screenshot was copied to the clipboard");

  // The popup offers only what Firefox can do.
  await showFixture(); await openPopup();
  const offered = await inPopup(() => ({ tab: !document.querySelector("[name=source][value=tab]").closest("label").hidden,
    folder: !document.getElementById("folderDestination").hidden, displayScreenshot: !document.getElementById("displayScreenshotButton").hidden }));
  assert.deepEqual(offered, { tab: false, folder: false, displayScreenshot: false });

  // A recording: the popup starts it, the recorder tab asks for the share click.
  await inPopup(() => { document.getElementById("recordTab").click(); document.querySelector("[name=source][value=screen]").click();
    if (document.getElementById("microphone").checked) document.getElementById("microphone").click(); document.getElementById("startButton").click(); });
  // The popup first asks about the switched-off microphone.
  await until(() => inPopup(() => !document.getElementById("continueMicrophoneButton").closest("[hidden]")), "microphone question in the menu");
  await inPopup(() => document.getElementById("continueMicrophoneButton").click());
  await until(async () => (await state()).captureSetup === true && await context("/controls.html"), "recorder tab with the share button");
  assert.match(await evaluateIn("/controls.html", `document.getElementById("startButton").innerText`), /Firefox/);
  await evaluateIn("/controls.html", fakeShare);
  // One click opens the share dialog; the menu already asked about the microphone.
  await click("/controls.html", "#startButton");
  // The drawn picture has no sound, so OwnScreen asks before it records.
  await until(() => context("audio-warning.html"), "question about the missing sound");
  await click("audio-warning.html", "#continueButton");
  await until(async () => (await state()).status === "recording", "recording");
  await sleep(4000);
  await extension.evaluate(() => chrome.runtime.sendMessage({ target: "background", type: "STOP_RECORDING" }));
  await until(async () => (await records()).some(record => record.kind === "video" && record.status === "finished"), "finished video", 20000);
  const video = (await records()).find(record => record.kind === "video");
  assert.match(video.mimeType, /^video\/webm/);
  assert.ok(video.durationMs > 3000, `The video lasts ${video.durationMs} ms`);

  // The editor opens the video and Firefox can play it.
  await until(() => context("editor.html"), "editor tab");
  await until(async () => Number(await evaluateIn("editor.html", `document.querySelector("video")?.readyState ?? 0`)) >= 2, "playable video in the editor");
  // A crop recording: after the share click the crop selector opens, nothing records yet.
  await showFixture(); await openPopup();
  await inPopup(() => { document.getElementById("recordTab").click(); document.querySelector("[name=source][value=window]").click(); document.getElementById("startButton").click(); });
  await sleep(500);
  await inPopup(() => { const confirm = document.getElementById("continueMicrophoneButton"); if (!confirm.closest("[hidden]")) confirm.click(); }).catch(() => {});
  await until(async () => (await state()).captureSetup === true, "recorder tab for the crop recording");
  await evaluateIn("/controls.html", `(() => { const crop = document.getElementById("regionCapture"); if (!crop.checked) crop.click(); return crop.checked; })()`);
  await evaluateIn("/controls.html", fakeShare);
  await click("/controls.html", "#startButton");
  await until(() => context("audio-warning.html"), "question about the missing sound before cropping");
  await click("audio-warning.html", "#continueButton");
  await until(async () => (await state()).choosingRegion === true, "crop selector");
  assert.notEqual((await state()).status, "recording");
  console.log(JSON.stringify({ ok: true, images: images.map(image => `${image.width}x${image.height}`), video }, null, 2));
} finally {
  await browser.close();
  server.close();
  await rm(unpacked, { recursive: true, force: true });
  await rm(downloads, { recursive: true, force: true });
}
