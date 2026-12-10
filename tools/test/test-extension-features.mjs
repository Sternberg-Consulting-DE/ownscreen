// Real MV3 APIs in a disposable profile. Only synthetic local content and
// Chromium's fake camera/microphone devices are captured.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { attachActionPopup } from "./extension-popup-driver.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const extension = join(project, "chrome-extension");
const { version } = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
const reportPath = resolve(process.argv[2] || join(project, "verification", `extension-features-${version}.json`));
const profile = await mkdtemp(join(tmpdir(), "recorder-features-"));
const title = `Recorder Feature Fixture ${Date.now()}`;
const fixtureServer = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(`<!doctype html><title>${title}</title><style>html,body{margin:0;background:rgb(12,160,80);font:24px system-ui;color:white}main{height:1500px;padding:30px;box-sizing:border-box}i{position:fixed;top:60px;left:600px;width:16px;height:16px;background:white;animation:move 1s alternate infinite}@keyframes move{to{transform:translateX(80px)}}</style><main>RECORDER SYNTHETIC FEATURE CHECK<i></i></main>`);
});
await new Promise(resolve => fixtureServer.listen(0, "127.0.0.1", resolve));
const fixtureUrl = `http://127.0.0.1:${fixtureServer.address().port}/`;
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const report = { time: new Date().toISOString(), version, status: "running", checks: [], pageErrors: [], limitations: ["Disposable Chrome profile only", "Fake camera/microphone devices and uniquely titled local fixture only", "Physical devices and monitor capture are not exercised"] };
let context, worker, probe, fixture, cdp, extensionId;
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, viewport: null,
    args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`, "--enable-unsafe-extension-debugging", "--use-fake-device-for-media-stream", "--force-device-scale-factor=1", "--window-size=1280,900", `--auto-select-tab-capture-source-by-title=${title}`],
  });
  report.browser = context.browser().version();
  context.on("page", page => page.on("pageerror", error => report.pageErrors.push(error.message)));
  await context.grantPermissions(["microphone", "camera"]);
  worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  extensionId = new URL(worker.url()).hostname;
  await worker.evaluate(() => new Promise((resolve, reject) => {
    const until = Date.now() + 10000;
    const poll = () => chrome.action.onClicked.hasListeners() ? resolve() : Date.now() > until ? reject(new Error("Recorder worker did not initialize")) : setTimeout(poll, 25);
    poll();
  }));
  fixture = context.pages()[0]; await fixture.goto(fixtureUrl);
  probe = await context.newPage(); await probe.goto(`chrome-extension://${extensionId}/editor.html?mode=import`);
  cdp = await context.browser().newBrowserCDPSession();
  const call = async (type, extra = {}) => {
    const result = await probe.evaluate(({ type, extra }) => chrome.runtime.sendMessage({ target: "background", type, ...extra }), { type, extra });
    assert.equal(result?.ok, true, result?.error || `${type} did not respond`);
    return result;
  };
  const rawState = () => worker.evaluate(async () => (await chrome.storage.session.get("captureState")).captureState || { status: "idle" });
  const waitState = async (predicate, timeout = 20000) => {
    const until = Date.now() + timeout; let state;
    while (Date.now() < until) {
      state = await rawState();
      if (predicate(state)) return state;
      if (state.status === "error" && state.error) throw new Error(state.error);
      await delay(40);
    }
    throw new Error("Recorder state timeout: " + JSON.stringify(state));
  };
  const action = async () => {
    const popups = await worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ["POPUP"] }));
    for (const popup of popups) {
      const targets = (await cdp.send("Target.getTargets")).targetInfos;
      const target = targets.find(item => item.url === popup.documentUrl);
      if (target) await cdp.send("Target.closeTarget", { targetId: target.targetId });
    }
    await fixture.bringToFront();
    const targets = (await cdp.send("Target.getTargets", { filter: [{}] })).targetInfos;
    const target = targets.find(item => item.type === "tab" && item.url === fixtureUrl);
    assert.ok(target);
    await cdp.send("Extensions.triggerAction", { id: extensionId, targetId: target.targetId });
    const popup = await attachActionPopup(cdp, extensionId);
    await popup.waitForLoadState();
    await popup.waitForFunction(() => document.body.style.visibility === "visible");
    await popup.waitForFunction(() => innerWidth === 320 && innerHeight >= Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue("--popup-height")));
    return popup;
  };
  const activateFixture = async () => { const popup = await action(); await popup.close(); await fixture.bringToFront(); };
  const imageDetails = recording => probe.evaluate(async id => {
    const { ExtensionStore } = await import(chrome.runtime.getURL("capture-core.js"));
    const blob = await ExtensionStore.blob(id), bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), ctx = canvas.getContext("2d"); ctx.drawImage(bitmap, 0, 0);
    const result = { width: bitmap.width, height: bitmap.height, type: blob.type, pixel: [...ctx.getImageData(10, 10, 1, 1).data], belowHeader: [...ctx.getImageData(10, 60, 1, 1).data] };
    bitmap.close(); return result;
  }, recording.id);
  const preferences = { defaultTab: "record", theme: "light", skipAnnotation: "never", screenshotFormat: "png", autoDownload: false, addDateUrl: false, retinaScale: false, showContextMenu: true };
  await worker.evaluate(({ preferences }) => chrome.storage.local.set({ soundDefaultsVersion: 1, recorderPreferences: preferences, captureSettings: { source: "camera", microphone: false, systemAudio: false, camera: true, controlBar: false, countdown: 0, saveDestination: "local", format: "webm", resolution: 720, autoStopSeconds: 0, microphoneReminder: true } }), { preferences });

  // Camera-only start exercises the real reminder before any media is acquired.
  let popup = await action();
  const popupSize = await popup.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.equal(popupSize.width, 320); assert.ok(popupSize.height <= 440); report.popupSize = popupSize;
  await popup.locator('input[name="source"][value="camera"]').check();
  await popup.locator("#startButton").click();
  await popup.waitForFunction(() => !document.getElementById("microphoneReminderPanel").hidden);
  assert.equal((await rawState()).status, "idle");
  await popup.locator("#continueMicrophoneButton").click();
  let state = await waitState(state => state.status === "recording");
  assert.equal(state.sourceMode, "camera");
  const cameraId = state.recordingId;
  await delay(550);
  await call("PAUSE_RECORDING");
  const paused = await waitState(state => state.status === "paused");
  await call("SET_AUTO_STOP", { seconds: 2 });
  await delay(2300);
  assert.equal((await rawState()).status, "paused", "Pause time must not consume auto-stop duration");
  await call("RESUME_RECORDING");
  await waitState(state => state.status === "idle" && state.recordingId === cameraId);
  const camera = (await call("GET_RECORDINGS")).recordings.find(recording => recording.id === cameraId);
  assert.ok(camera?.bytes > 0); assert.equal(camera.sourceMode, "camera");
  assert.ok(Math.abs(camera.width / camera.height - 16 / 9) < .05, `Camera aspect ratio ${camera.width}x${camera.height}`);
  assert.ok(camera.durationMs >= 1800 && camera.durationMs <= 3600, `Camera duration ${camera.durationMs} excludes pause ${paused.elapsedMs}`);
  const cameraMedia = await call("GET_RECORDING", { id: cameraId });
  const decodedCamera = await probe.evaluate(url => new Promise((resolve, reject) => {
    const video = document.createElement("video"); video.preload = "metadata";
    const timeout = setTimeout(() => reject(new Error("Saved camera video did not decode")), 8000);
    video.onloadedmetadata = () => { clearTimeout(timeout); resolve({ width: video.videoWidth, height: video.videoHeight, duration: video.duration }); video.remove(); };
    video.onerror = () => { clearTimeout(timeout); reject(new Error("Saved camera video is not playable")); };
    video.src = url;
  }), cameraMedia.objectUrl);
  assert.ok(Number.isFinite(decodedCamera.duration) && decodedCamera.duration > 1.5);
  report.cameraAutoStop = { decodedCamera, bytes: camera.bytes, width: camera.width, height: camera.height, durationMs: camera.durationMs, pausedWallMs: 2300, reminderConfirmed: true };
  report.checks.push("Real fake-camera capture starts after microphone-off reminder; auto-stop saves playable data and excludes paused wall time");

  // Region screenshot uses real pointer events on the actual on-page selector.
  await activateFixture();
  const regionRequest = call("CAPTURE_SCREENSHOT", { options: { mode: "region", saveDestination: "local" } });
  await fixture.locator('html > div[style*="crosshair"]').waitFor({ state: "visible" });
  await fixture.mouse.move(100, 100); await fixture.mouse.down(); await fixture.mouse.move(300, 220, { steps: 8 }); await fixture.mouse.up();
  const regionShot = (await regionRequest).recording;
  const regionImage = await imageDetails(regionShot);
  const dpr = await fixture.evaluate(() => devicePixelRatio);
  assert.equal(regionImage.width, Math.round(200 * dpr)); assert.equal(regionImage.height, Math.round(120 * dpr));
  assert.deepEqual(regionImage.pixel, [12, 160, 80, 255]);
  assert.equal(await fixture.locator('html > div[style*="crosshair"]').count(), 0);
  report.regionScreenshot = regionImage;
  report.checks.push("Real page drag selector creates exactly the selected screenshot pixels and removes its overlay before capture");

  await activateFixture();
  await fixture.evaluate(() => { document.body.style.background = "rgb(180,20,30)"; document.documentElement.style.background = "rgb(180,20,30)"; setTimeout(() => { document.body.style.background = "rgb(12,160,80)"; document.documentElement.style.background = "rgb(12,160,80)"; }, 250); });
  const delayedAt = Date.now();
  const delayed = (await call("CAPTURE_SCREENSHOT", { options: { mode: "visible", delaySeconds: 1, saveDestination: "local" } })).recording;
  assert.ok(Date.now() - delayedAt >= 900);
  const delayedImage = await imageDetails(delayed);
  assert.deepEqual(delayedImage.pixel, [12, 160, 80, 255]);
  report.checks.push("Delayed capture waits and captures the later page state rather than an immediate stale screenshot");

  const fixtureMetrics = await fixture.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const fixtureSession = await context.newCDPSession(fixture);
  await fixtureSession.send("Emulation.setDeviceMetricsOverride", { ...fixtureMetrics, deviceScaleFactor: 2, mobile: false });
  await activateFixture();
  assert.equal(await fixture.evaluate(() => devicePixelRatio), 2);
  const retinaOriginal = (await call("CAPTURE_SCREENSHOT", { options: { mode: "visible", saveDestination: "local" } })).recording;
  await worker.evaluate(preferences => chrome.storage.local.set({ recorderPreferences: { ...preferences, screenshotFormat: "jpeg", addDateUrl: true, retinaScale: true } }), preferences);
  await activateFixture();
  const jpeg = (await call("CAPTURE_SCREENSHOT", { options: { mode: "visible", saveDestination: "local" } })).recording;
  const jpegImage = await imageDetails(jpeg), viewport = await fixture.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.equal(jpegImage.type, "image/jpeg"); assert.equal(jpegImage.width, Math.round(retinaOriginal.width / 2)); assert.equal(jpegImage.height, Math.round(retinaOriginal.height / 2) + 48);
  assert.ok(jpegImage.pixel.slice(0, 3).every(channel => channel >= 245));
  assert.ok(Math.abs(jpegImage.belowHeader[1] - 160) <= 5);
  report.jpegRetina = { original: { width: retinaOriginal.width, height: retinaOriginal.height }, ...jpegImage };
  await fixtureSession.send("Emulation.clearDeviceMetricsOverride");
  report.checks.push("JPEG export, Retina 50% scaling and rendered date/URL header honor stored preferences");

  await worker.evaluate(preferences => chrome.storage.local.set({ recorderPreferences: preferences }), preferences);
  await activateFixture();
  const desktop = (await call("CAPTURE_SCREENSHOT", { options: { mode: "window", saveDestination: "local" } })).recording;
  const desktopImage = await imageDetails(desktop);
  assert.ok(desktopImage.width >= 400 && desktopImage.height >= 200);
  assert.equal(desktop.captureMode, "window");
  assert.ok(desktopImage.pixel.slice(0, 3).every((channel, index) => Math.abs(channel - [12, 160, 80][index]) <= 2));
  report.desktopScreenshot = desktopImage;
  report.checks.push("Desktop screenshot API acquires the named synthetic tab via Chrome's native chooser and saves its selected source");

  // Custom tab recording consumes a real targetTab/consumerTab-bound tab token.
  await worker.evaluate(() => chrome.storage.local.set({ captureSettings: { source: "tab", regionCapture: true, microphone: false, systemAudio: false, camera: false, controlBar: false, countdown: 0, autoStopSeconds: 0, microphoneReminder: false, saveDestination: "local", format: "webm", resolution: 720 } }));
  popup = await action();
  await popup.locator('input[name="source"][value="tab"]').check();
  await popup.locator("#startButton").click();
  await fixture.locator('html > div[style*="crosshair"]').waitFor({ state: "visible" });
  await fixture.bringToFront();
  await fixture.mouse.move(100, 100); await fixture.mouse.down(); await fixture.mouse.move(300, 220, { steps: 8 }); await fixture.mouse.up();
  state = await waitState(state => state.status === "recording");
  assert.equal(state.sourceMode, "tab"); assert.equal(state.settings.regionCapture, true);
  assert.equal(state.settings.region.width, 200); assert.equal(state.settings.region.height, 120);
  const regionId = state.recordingId;
  await call("SET_RECORDING_ANNOTATION", { mode: "pen", color: "#ff435b", cursorHighlight: true });
  await fixture.locator("[data-sternberg-recording-overlay]").waitFor({ state: "attached" });
  await fixture.mouse.move(120, 140); await fixture.mouse.down(); await fixture.mouse.move(250, 140, { steps: 10 }); await fixture.mouse.up();
  const drawn = await call("SET_RECORDING_ANNOTATION", { mode: "none", color: "#ff435b", cursorHighlight: true });
  assert.equal(drawn.annotation.annotations, 1);
  assert.equal(drawn.annotation.cursorHighlight, true);
  const undone = await call("SET_RECORDING_ANNOTATION", { action: "undo" });
  assert.equal(undone.annotation.annotations, 0);
  await call("SET_RECORDING_ANNOTATION", { mode: "rectangle", color: "#ff435b", cursorHighlight: true });
  await fixture.mouse.move(120, 120); await fixture.mouse.down(); await fixture.mouse.move(250, 180, { steps: 10 }); await fixture.mouse.up();
  const finalAnnotation = await call("SET_RECORDING_ANNOTATION", { mode: "none", color: "#ff435b", cursorHighlight: true });
  assert.equal(finalAnnotation.annotation.annotations, 1);
  await delay(1400); await call("STOP_RECORDING");
  await fixture.locator("[data-sternberg-recording-overlay]").waitFor({ state: "detached" });
  report.checks.push("Live page pen/rectangle and cursor highlight work with real pointer events; undo removes a stroke and stopping destroys the overlay");
  const regionVideo = (await call("GET_RECORDINGS")).recordings.find(recording => recording.id === regionId);
  assert.ok(regionVideo?.bytes > 0);
  assert.ok(Math.abs(regionVideo.width / regionVideo.height - 200 / 120) < .04, `Cropped video ${regionVideo.width}x${regionVideo.height}`);
  report.regionVideo = { width: regionVideo.width, height: regionVideo.height, bytes: regionVideo.bytes, durationMs: regionVideo.durationMs };
  report.checks.push("Custom Chrome-tab recording uses real region coordinates and a consumer-bound tab token, saving the selected aspect ratio");
  assert.deepEqual(report.pageErrors, []);
  report.status = "passed";
} catch (error) {
  report.status = "failed"; report.error = error.stack;
  try { report.state = await worker?.evaluate(() => chrome.storage.session.get(null)); } catch {}
  process.exitCode = 1;
} finally {
  await context?.close(); await new Promise(resolve => fixtureServer.close(resolve)); await rm(profile, { recursive: true, force: true });
  await mkdir(dirname(reportPath), { recursive: true }); await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
