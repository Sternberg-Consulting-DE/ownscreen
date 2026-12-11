// Real-Chrome check of the meeting features in a temporary profile: the
// missing-sound question, the frameless draggable bar and audio-only recording.
// It records only a local synthetic page, never the user's desktop or profile.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { attachActionPopup } from "./extension-popup-driver.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const extension = join(project, "chrome-extension");
const shots = process.argv[2] || join(project, "test-results");
const profile = await mkdtemp(join(tmpdir(), "ownscreen-meeting-"));
const title = "Meeting fixture";
const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(`<!doctype html><title>${title}</title><body style="margin:0;height:1400px;background:linear-gradient(#1c6,#16b);font:28px system-ui;color:#fff"><p style="padding:40px">Local test page</p>`);
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const fixtureUrl = `http://127.0.0.1:${server.address().port}/`;
const report = { checks: [] };
let context;
try {
  context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: process.env.EXTENSION_HEADED !== "1", viewport: null,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--window-size=1280,900", "--force-device-scale-factor=1",
      "--enable-unsafe-extension-debugging", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--auto-select-tab-capture-source-by-title=${title}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 20000 });
  const id = new URL(worker.url()).hostname;
  await context.grantPermissions(["microphone"]);
  await worker.evaluate(() => chrome.storage.local.set({ captureDeskLanguage: "de" }));
  const fixture = context.pages()[0] || await context.newPage();
  await fixture.goto(fixtureUrl);
  const probe = await context.newPage();
  await probe.goto(`chrome-extension://${id}/editor.html`);
  const cdp = await context.browser().newBrowserCDPSession();
  const send = (type, extra = {}) => probe.evaluate(({ type, extra }) => chrome.runtime.sendMessage({ target: "background", type, ...extra }), { type, extra });
  const waitState = async (predicate, label) => {
    const until = Date.now() + 30000;
    let state;
    while (Date.now() < until) { state = (await send("GET_STATE")).state; if (predicate(state)) return state; await new Promise(done => setTimeout(done, 50)); }
    throw new Error(`State not reached: ${label} · ${JSON.stringify(state)}`);
  };
  const pageFor = async predicate => {
    const until = Date.now() + 10000;
    while (Date.now() < until) { const page = context.pages().find(predicate); if (page) return page; await new Promise(done => setTimeout(done, 25)); }
    return null;
  };
  const openMenu = async () => {
    // After saving, the recorder opens and closes its own menu for a moment.
    // Retry until one toolbar menu stays open and has rendered.
    let failure;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await fixture.bringToFront();
        if (!(await worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ["POPUP"] }))).length) {
          const tab = (await cdp.send("Target.getTargets", { filter: [{}] })).targetInfos.find(target => target.type === "tab" && target.url === fixtureUrl);
          await cdp.send("Extensions.triggerAction", { id, targetId: tab.targetId });
        }
        const menu = await attachActionPopup(cdp, id);
        await menu.waitForLoadState();
        await menu.waitForFunction(() => document.body.style.visibility === "visible");
        await menu.waitForFunction(() => !document.getElementById("setupView").hidden);
        return menu;
      } catch (error) {
        failure = error;
        (report.menuRetries ||= []).push({ error: error.message.split("\n")[0], popup: await worker.evaluate(() => chrome.action.getPopup({})),
          contexts: (await worker.evaluate(() => chrome.runtime.getContexts({}))).map(item => item.contextType + ":" + item.documentUrl?.split("/").pop()),
          pages: context.pages().map(page => page.url().split("/").pop()),
          state: await worker.evaluate(async () => { const { captureState: s } = await chrome.storage.session.get("captureState"); return { status: s.status, popupHidden: s.popupHidden, error: s.error, hostOnly: s.hostOnly }; }) });
        await new Promise(done => setTimeout(done, 700));
      }
    }
    throw failure;
  };
  const start = async source => {
    const menu = await openMenu();
    // The menu picture for "Nur Ton" is taken here, while the menu is open.
    await menu.locator('input[name="source"][value="audio"]').check();
    await new Promise(done => setTimeout(done, 250));
    await writeFile(join(shots, "meeting-menu-audio-only.png"), await menu.screenshot());
    assert.equal(await menu.evaluate(() => document.querySelector("#startButton .start-label").textContent), "Tonaufnahme starten");
    await menu.locator(`input[name="source"][value="${source}"]`).check();
    // The native popup driver has no getAttribute; read the state in the page.
    if (!(await menu.evaluate(() => document.getElementById("moreOptionsButton").getAttribute("aria-expanded") === "true"))) await menu.locator("#moreOptionsButton").click();
    await menu.locator("#countdown").selectOption("0");
    await menu.locator("#startButton").click();
    // Chrome's test chooser may return a tab without its sound. The recorder
    // must then ask instead of silently recording the microphone alone.
    const warning = await Promise.race([
      pageFor(page => page.url().includes("/audio-warning.html")),
      waitState(state => state.status === "recording" || state.status === "error", "recording or warning").then(() => null),
    ]);
    if (warning) {
      await warning.waitForLoadState();
      await warning.screenshot({ path: join(shots, "meeting-audio-warning.png") });
      report.audioWarning = { title: await warning.locator("#warningTitle").textContent(), text: await warning.locator("#warningText").textContent() };
      await warning.locator("#continueButton").click();
    }
    const state = await waitState(state => state.status === "recording" || state.status === "error", "recording");
    assert.equal(state.status, "recording", state.error);
    if ((await worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ["POPUP"] }))).length) await menu.close().catch(() => {});
    return state;
  };

  // 1. Video recording: the bar lives inside the page, without any window.
  let state = await start("tab");
  report.video = { sourceAudioAvailable: state.sourceAudioAvailable, warned: Boolean(report.audioWarning) };
  assert.ok(state.sourceAudioAvailable || report.audioWarning, "Missing source sound must have been questioned");
  // The recorded tab never gets the bar, otherwise it would be in the video.
  await new Promise(done => setTimeout(done, 800));
  report.recordedTab = (await send("GET_STATE")).state.recordedTabId;
  assert.equal(fixture.frames().some(frame => frame.url().includes("/floatingbar.html")), false, "No bar inside the recorded tab");
  report.checks.push("The recorded tab stays free of the bar");
  // Any other page the user switches to shows it.
  const page = await context.newPage();
  await page.goto(fixtureUrl + "other");
  await page.bringToFront();
  // When Chrome tells which tab is recorded, the bar follows by itself;
  // otherwise it waits until it is asked for.
  if (report.recordedTab === "unknown") await send("SHOW_FLOATING_BAR");
  await waitState(state => state.barVisible === true, "bar visible");
  assert.equal(context.pages().some(page => page.url().includes("/floatingbar.html")), false, "No bar window exists");
  const barFrame = () => page.frames().find(frame => frame.url().includes("/floatingbar.html"));
  const until = Date.now() + 10000;
  while (!barFrame() && Date.now() < until) await new Promise(done => setTimeout(done, 50));
  let bar = barFrame();
  assert.ok(bar, "The bar is a frame inside the recorded page");
  await bar.waitForFunction(() => document.body.style.visibility === "visible" && !document.getElementById("barPauseButton").disabled);
  const frameElement = await bar.frameElement();
  const before = await frameElement.boundingBox();
  const pageWidth = await page.evaluate(() => innerWidth);
  assert.ok(before.width <= pageWidth && before.height <= 130, `Bar is one row inside the page: ${JSON.stringify({ before, pageWidth })}`);
  const outside = await bar.evaluate(() => [...document.querySelectorAll(".cbar button, #hideBarButton")].filter(button => button.checkVisibility() && button.getBoundingClientRect().right > innerWidth).map(button => button.id || button.dataset.tool));
  assert.deepEqual(outside, [], "Every bar control lies inside the frame");
  // The pill sits inside the frame; the host lays its grip over the handle and timer.
  const pillOffset = await bar.evaluate(() => { const main = document.querySelector("main").getBoundingClientRect(), pill = document.querySelector(".cbar").getBoundingClientRect(); return { x: pill.left - main.left, y: pill.top - main.top, height: pill.height }; });
  await page.bringToFront();
  await page.screenshot({ path: join(shots, "meeting-bar-embedded.png") });
  await page.screenshot({ path: join(shots, "meeting-bar-closeup.png"), clip: { x: before.x - 20, y: before.y - 20, width: before.width + 40, height: before.height + 40 } });
  // Far more above the pill than the page is high: that part scrolls, and
  // Stop and the sound buttons stay inside the frame and on the page.
  await bar.evaluate(() => { const note = document.getElementById("barMessage"); note.textContent = "Hinweis ".repeat(400); note.hidden = false; });
  await new Promise(done => setTimeout(done, 300));
  const tall = await frameElement.boundingBox(), pageHeight = await page.evaluate(() => innerHeight);
  const reachable = await bar.evaluate(() => [document.querySelector("main").getBoundingClientRect().height <= innerHeight + 1,
    ...["barStopButton", "barMicrophoneButton", "barSourceAudioButton"].map(id => document.getElementById(id).getBoundingClientRect().bottom <= innerHeight)]);
  assert.ok(tall.y >= 0 && tall.y + tall.height <= pageHeight + 1 && reachable.every(Boolean), `Stop and sound buttons stay reachable: ${JSON.stringify({ tall, pageHeight, reachable })}`);
  await bar.evaluate(() => { document.getElementById("barMessage").hidden = true; });
  await page.screenshot({ path: join(shots, "meeting-bar-tall.png"), clip: { x: tall.x - 20, y: Math.max(0, tall.y - 20), width: tall.width + 40, height: Math.min(pageHeight, tall.height + 40) } });
  await new Promise(done => setTimeout(done, 300));
  report.badge = await worker.evaluate(() => chrome.action.getBadgeText({}));
  assert.match(report.badge, /^\d+:\d\d$/, "The toolbar symbol shows the running time");
  report.checks.push("Bar shown inside the page without a window");

  // 2. Dragging the frameless bar by its timer.
  const grab = { x: before.x + pillOffset.x + 40, y: before.y + pillOffset.y + pillOffset.height / 2 };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x - 150, grab.y - 200, { steps: 8 });
  await page.mouse.move(grab.x - 300, grab.y - 400, { steps: 8 });
  await page.mouse.up();
  const after = await frameElement.boundingBox();
  report.drag = { before, after };
  assert.ok(before.x - after.x > 200 && before.y - after.y > 300, `Bar follows the pointer: ${JSON.stringify(report.drag)}`);
  await new Promise(done => setTimeout(done, 200));
  const saved = await worker.evaluate(async () => (await chrome.storage.local.get("controlBarPosition")).controlBarPosition);
  assert.ok(Math.abs(saved.x - after.x - pillOffset.x) < 3 && Math.abs(saved.y - after.y - pillOffset.y) < 3, "The dragged position is remembered");
  await page.screenshot({ path: join(shots, "meeting-bar-dragged.png") });
  report.checks.push("Bar can be dragged and remembers its position");

  // Collapsing keeps only the time; the round X closes the bar.
  await bar.locator("#barCollapseButton").click();
  await new Promise(done => setTimeout(done, 300));
  const small = await frameElement.boundingBox();
  assert.ok(small.width < 200, `Collapsed bar is small: ${JSON.stringify(small)}`);
  await page.screenshot({ path: join(shots, "meeting-bar-collapsed.png"), clip: { x: small.x - 30, y: small.y - 20, width: small.width + 60, height: small.height + 40 } });
  await bar.locator("#barCollapseButton").click();
  await new Promise(done => setTimeout(done, 300));
  assert.ok((await frameElement.boundingBox()).width > 300, "The bar expands again");
  report.checks.push("Bar collapses to the time and expands again");

  // The round X closes only the bar; the menu brings it back.
  await bar.locator("#hideBarButton").click();
  const untilClosed = Date.now() + 5000;
  while (barFrame() && Date.now() < untilClosed) await new Promise(done => setTimeout(done, 50));
  assert.equal(Boolean(barFrame()), false, "The X removes the bar");
  assert.equal((await send("GET_STATE")).state.status, "recording", "Closing the bar keeps recording");
  await send("SHOW_FLOATING_BAR");
  const untilBack = Date.now() + 10000;
  while (!barFrame() && Date.now() < untilBack) await new Promise(done => setTimeout(done, 50));
  bar = barFrame();
  assert.ok(bar, "The bar can be shown again");
  await bar.waitForFunction(() => document.body.style.visibility === "visible" && !document.getElementById("barPauseButton").disabled);
  report.checks.push("The round X closes the bar without stopping; it can be shown again");

  // 3. The bar's own buttons still work after dragging.
  await bar.locator("#barPauseButton").click();
  await waitState(state => state.status === "paused", "paused from bar");
  await bar.locator("#barStopButton").click();
  state = await waitState(state => state.status === "idle" && state.recordingId, "stopped from bar");
  const untilGone = Date.now() + 5000;
  while (barFrame() && Date.now() < untilGone) await new Promise(done => setTimeout(done, 50));
  assert.equal(Boolean(barFrame()), false, "Bar is removed from the page after stopping");
  report.checks.push("Pause and stop work from the embedded bar; it disappears afterwards");

  // 4. Audio-only recording stores an audio file.
  for (const page of context.pages()) if (![fixture, probe].includes(page) && !page.url().endsWith("/controls.html")) await page.close().catch(() => {});
  // Headless Chrome closes a second toolbar menu at once, so this start uses
  // the same message the menu sends.
  const accepted = await send("START_RECORDING", { options: { source: "screen", audioOnly: true, countdown: 0, microphone: true, systemAudio: true, controlBar: false } });
  assert.equal(accepted.ok, true, accepted.error);
  state = await waitState(state => state.status === "recording" || state.status === "error", "audio-only recording");
  assert.equal(state.status, "recording", state.error);
  assert.equal(state.settings.audioOnly, true);
  await new Promise(done => setTimeout(done, 2500));
  const stopped = await send("STOP_RECORDING");
  assert.equal(stopped.ok, true, stopped.error);
  const recording = stopped.recording;
  report.audioOnly = { mimeType: recording.mimeType, bytes: recording.bytes, width: recording.width, durationMs: recording.durationMs, status: recording.status };
  assert.match(recording.mimeType, /^audio\//);
  assert.ok(recording.bytes > 1000 && recording.status === "finished");
  report.checks.push("Audio-only recording saved as an audio file");
  report.status = "passed";
} catch (error) {
  report.status = "failed"; report.error = error.stack || error.message;
  process.exitCode = 1;
} finally {
  await writeFile(join(shots, "meeting-report.json"), JSON.stringify(report, null, 2)).catch(() => {});
  console.log(JSON.stringify(report, null, 2));
  await context?.close().catch(() => {});
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
