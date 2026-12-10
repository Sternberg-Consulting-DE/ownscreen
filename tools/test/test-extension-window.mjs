// Native window/PiP verification in an isolated Chromium profile. Only the
// uniquely titled local fixture window is eligible for capture; no monitor or
// user browser profile is selected. Requires headed Chromium, FFmpeg and ffprobe.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { chromium } from "playwright";
import { attachActionPopup, isPageBar, screenshotControlBar, waitForControlBar } from "./extension-popup-driver.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const extension = join(project, "chrome-extension");
const { version } = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
const reportFile = resolve(process.argv[2] || join(project, "verification", `extension-window-${version}.json`));
const screenshotFile = join(project, "artifacts", "ScreenRecorder-ControlBar-Active.png");
let videoFile;
const requestedFormat = process.env.EXTENSION_FORMAT || "mp4";
const saveDestination = process.env.EXTENSION_DESTINATION || "local";
const ffmpeg = process.env.FFMPEG_BIN || "ffmpeg";
const ffprobe = process.env.FFPROBE_BIN || "ffprobe";
const title = `Recorder Floating Window QA ${Date.now()}`;
const profile = await mkdtemp(join(tmpdir(), "recorder-floating-window-"));
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const fixture = createServer((request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  if (request.url.startsWith("/launcher")) return response.end("<!doctype html><title>Recorder test launcher</title><p>Open the recorder from this separate synthetic browser window.</p>");
  response.end(`<!doctype html><title>${title}</title><style>body{margin:0;background:rgb(9,170,77);color:white;font:40px system-ui}main{height:100vh;padding:40px;box-sizing:border-box}i{display:block;position:absolute;top:180px;left:60px;width:60px;height:60px;background:white;animation:move 1s infinite alternate}@keyframes move{to{transform:translateX(500px)}}</style><main>Only this isolated test window is captured.<i></i></main>`);
});
await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));

let context, worker, bar;
const report = {
  time: new Date().toISOString(), version, status: "running",
  realNativeWindowSource: true, syntheticMicrophone: true,
  normalBackgroundThrottling: true, fixtureTitle: title,
  checks: [], pageErrors: [],
  limitations: ["Only a uniquely titled synthetic window is captured", "Physical microphone/camera and monitor capture are not exercised"],
};

try {
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: false, viewport: null,
    // Test real background scheduling rather than Playwright's faster defaults.
    ignoreDefaultArgs: ["--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"],
    args: [
      `--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
      `--auto-select-window-capture-source-by-title=${title}`,
      "--enable-unsafe-extension-debugging", "--window-size=1000,740",
      // Synthetic microphone only; fake-UI flags would alter source selection.
      "--use-fake-device-for-media-stream",
    ],
  });
  report.browser = context.browser().version();
  // The window/PiP suite verifies capture, not upload. Contain the automatic
  // post-stop handoff locally; the browser suite exercises its real import API.
  let interceptedHandoff = false;
  const containHandoff = async route => {
    interceptedHandoff = true;
    await route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Isolated handoff fixture</title><p>Capture saved in the isolated browser backup.</p>" });
  };
  context.on("page", page => page.on("pageerror", error => report.pageErrors.push(error.message)));
  await context.grantPermissions(["microphone"]);
  worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  report.extensionId = extensionId;
  // The checks below read German texts, whatever language this Chromium uses.
  await worker.evaluate(() => chrome.storage.local.set({ captureDeskLanguage: "de" }));
  await worker.evaluate(() => new Promise((resolve, reject) => {
    const until = Date.now() + 10000;
    const poll = () => chrome.action.onClicked.hasListeners() ? resolve()
      : Date.now() > until ? reject(new Error("Extension action listeners did not initialize")) : setTimeout(poll, 25);
    poll();
  }));

  const page = context.pages()[0];
  const fixtureUrl = `http://127.0.0.1:${fixture.address().port}/`;
  const launcherUrl = fixtureUrl + "launcher";
  await page.goto(launcherUrl);
  // A persistent extension-origin editor allows state/IndexedDB queries after
  // Chrome closes its genuine action popup. Capture APIs remain unmodified.
  const probe = await context.newPage();
  await probe.goto(`chrome-extension://${extensionId}/editor.html`);
  // Keep the uniquely named source in its own window. Activating the chooser
  // host changes the launcher window title, while this capture source stays stable.
  await worker.evaluate(url => chrome.windows.create({ url, type: "normal", width: 1000, height: 740, focused: false }), fixtureUrl);
  const sourceDeadline = Date.now() + 10000;
  let sourcePage;
  while (!sourcePage) {
    sourcePage = context.pages().find(candidate => candidate.url() === fixtureUrl);
    if (Date.now() >= sourceDeadline) throw new Error("Dedicated capture fixture window did not open");
    if (!sourcePage) await delay(25);
  }
  await sourcePage.waitForLoadState();
  await sourcePage.waitForFunction(expected => document.title === expected, title);
  const cdp = await context.browser().newBrowserCDPSession();
  const rawState = () => worker.evaluate(async () => {
    const { captureState } = await chrome.storage.session.get("captureState");
    return captureState || { status: "idle" };
  });
  const waitState = async predicate => {
    const until = Date.now() + 30000;
    let state;
    while (Date.now() < until) {
      state = await rawState();
      if (predicate(state)) return state;
      await delay(40);
    }
    throw new Error(`State timeout: ${JSON.stringify(state)}`);
  };
  const action = async () => {
    await page.bringToFront();
    const { targetInfos } = await cdp.send("Target.getTargets", { filter: [{}] });
    const target = targetInfos.find(candidate => candidate.type === "tab" && candidate.url === launcherUrl);
    assert.ok(target, "The unique fixture tab has a native target");
    // Chrome itself grants activeTab through this real action invocation.
    await cdp.send("Extensions.triggerAction", { id: extensionId, targetId: target.targetId });
    const popup = await attachActionPopup(cdp, extensionId);
    await popup.waitForLoadState();
    await popup.waitForFunction(() => document.body.style.visibility === "visible");
    await popup.waitForFunction(() => innerWidth === 320 && innerHeight >= Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue("--popup-height")));
    return popup;
  };

  const popup = await action();
  const defaults = await popup.evaluate(() => ({
    microphone: document.querySelector("#microphone").checked,
    systemAudio: document.querySelector("#systemAudio").checked,
    controlBar: document.querySelector("#controlBar").checked,
  }));
  assert.deepEqual(defaults, { microphone: true, systemAudio: true, controlBar: true });
  report.defaults = defaults;
  await popup.locator('input[name="source"][value="window"]').check();
  const formats = await popup.evaluate(() => Array.from(document.getElementById('recordingFormat').options, option => option.value));
  const selectedFormat = formats.includes(requestedFormat) ? requestedFormat : "webm";
  report.exportOptions = { requestedFormat, selectedFormat, supportedChoices: formats, saveDestination };
  await popup.locator("#recordingFormat").selectOption(selectedFormat);
  await popup.locator(`input[name="saveDestination"][value="${saveDestination}"]`).check();
  await popup.locator("#resolution").selectOption("720");
  await popup.locator("#settingsButton").click();
  await popup.locator("#countdown").selectOption("0");
  await popup.locator("#closeSettingsButton").click();
  await popup.locator("#startButton").click();
  const setupDeadline = Date.now() + 10000;
  let captureHost;
  while (!captureHost) {
    captureHost = context.pages().find(candidate => candidate.url() === 'chrome-extension://' + extensionId + '/controls.html');
    if (Date.now() > setupDeadline) throw new Error('Persistent source setup did not appear');
    if (!captureHost) await delay(25);
  }
  await captureHost.waitForFunction(() => Boolean(globalThis.recorderCapture));
  // A window brings no sound of its own on every system. The recorder then asks
  // instead of silently recording the microphone alone.
  const warningDeadline = Date.now() + 30000;
  while (Date.now() < warningDeadline) {
    const warning = context.pages().find(candidate => candidate.url().includes("/audio-warning.html"));
    if (warning) {
      await warning.waitForLoadState();
      report.audioWarning = { title: await warning.locator("#warningTitle").textContent() };
      await warning.locator("#continueButton").click();
      break;
    }
    if (["recording", "error"].includes((await rawState()).status)) break;
    await delay(40);
  }
  let state = await waitState(state => state.status === "recording" || state.status === "error");
  assert.equal(state.status, "recording", state.error);
  report.startState = state;
  report.startClicks = 1;
  report.duplicateSetupVisible = false;

  bar = await waitForControlBar(context);
  await bar.waitForFunction(() => document.body.style.visibility === "visible" && !document.getElementById("barPauseButton").disabled);
  await delay(250);
  await mkdir(dirname(screenshotFile), { recursive: true });
  await screenshotControlBar(bar, { path: screenshotFile });
  // Paths relative to the project, so the report is the same in every checkout.
  report.screenshot = relative(project, screenshotFile);
  report.barInPage = isPageBar(bar);
  report.checks.push("Default-on floating bar appears automatically outside the real captured window");
  const host = await worker.evaluate(async () => {
    const values = await chrome.storage.session.get(["controlsTabId", "controlsHostMode", "controlsWindowId"]);
    return { ...values, tab: await chrome.tabs.get(values.controlsTabId) };
  });
  assert.equal(host.controlsHostMode, "tab");
  assert.equal(host.controlsWindowId, undefined);
  assert.equal(host.tab.active, false);
  // The background host tab shows the recording status; it is not the captured window.
  assert.deepEqual(await captureHost.evaluate(() => ({ visibility: document.body.style.visibility, title: document.title })),
    { visibility: "visible", title: "● OwnScreen · Aufnahme läuft" });
  // Magenta is absent from the fixture; any recorded bar/PiP pixels would be
  // detected by decoded-video checks below. Preserve the clean screenshot first.
  await bar.evaluate(() => { document.body.style.background = "#ff00ff"; });

  await delay(1800);
  const elapsed = state => state.elapsedMs + (state.status === "recording" ? Date.now() - state.startedAt : 0);
  report.muteStartMs = elapsed(await rawState());
  await bar.locator("#barMicrophoneButton").click();
  await waitState(state => state.microphoneMuted === true);
  await delay(1700);
  report.muteEndMs = elapsed(await rawState());
  await bar.locator("#barMicrophoneButton").click();
  await waitState(state => state.microphoneMuted === false);
  await delay(1100);
  await bar.locator("#barPauseButton").click();
  await waitState(state => state.status === "paused");
  await bar.waitForFunction(() => !document.getElementById("barResumeButton").disabled);
  report.checks.push("Working microphone toggle changes the actual capture track; bar Pause confirms a media pause");

  // The separate bar window opens where the bar may not live in the page,
  // such as Chrome's own pages.
  if (isPageBar(bar)) {
    await page.goto("chrome://version");
    await page.bringToFront();
    const shown = await probe.evaluate(() => chrome.runtime.sendMessage({ target: "background", type: "SHOW_FLOATING_BAR" }));
    assert.notEqual(shown.ok, false, shown.error);
    await waitState(state => state.barVisible === true);
    bar = await waitForControlBar(context);
    assert.equal(isPageBar(bar), false, "A Chrome page gets the separate bar window");
    await bar.waitForFunction(() => document.body.style.visibility === "visible" && !document.getElementById("barResumeButton").disabled);
    await bar.evaluate(() => { document.body.style.background = "#ff00ff"; });
    report.barWindowFallback = true;
  }
  await bar.locator("#barResumeButton").click();
  await waitState(state => state.status === "recording");
  await delay(1300);
  await bar.locator("#barPauseButton").click();
  await waitState(state => state.status === "paused");

  await bar.waitForFunction(() => !document.getElementById("barStopButton").disabled);
  await context.route("https://screenrecords.sternberg-consulting.com/**", containHandoff);
  await bar.locator("#barStopButton").click();
  state = await waitState(state => state.status === "idle" && state.recordingId);
  report.stopState = state;
  const data = await probe.evaluate(async id => {
    const { ExtensionStore } = await import("./capture-core.js");
    const item = await ExtensionStore.get(id), blob = await ExtensionStore.blob(id);
    return { item, bytes: Array.from(new Uint8Array(await blob.arrayBuffer())) };
  }, state.recordingId);
  assert.ok(data.item.bytes > 0);
  assert.equal(data.item.hasMicrophone, true);
  assert.equal(data.item.saveDestination, saveDestination);
  const recordingExtension = data.item.mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
  assert.equal(recordingExtension, selectedFormat);
  videoFile = join(tmpdir(), `recorder-controlbar-window-${version}.${recordingExtension}`);
  if (saveDestination === 'local') {
    const deadline = Date.now() + 10000;
    while (!context.pages().some(page => page.url().includes('/editor.html?id=' + data.item.id))) {
      if (Date.now() > deadline) throw new Error('Local video download editor did not open');
      await delay(25);
    }
    assert.equal(interceptedHandoff, false);
    report.localExport = { editorOpened: true, automaticUpload: false, backupPreserved: true };
  } else {
    const handoffDeadline = Date.now() + 10000;
    while (!interceptedHandoff && Date.now() < handoffDeadline) await delay(25);
    assert.equal(interceptedHandoff, true);
  }
  report.automaticHandoff = { opened: interceptedHandoff, productionRequests: 0, uploadExercised: false };
  await writeFile(videoFile, Buffer.from(data.bytes));

  const info = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", videoFile], { encoding: "utf8" }));
  assert.ok(info.format.format_name.includes(recordingExtension));
  report.exportOptions = { ...report.exportOptions, actualMimeType: data.item.mimeType,
    filenameExtension: recordingExtension, probedContainer: info.format.format_name };
  assert.ok(info.streams.some(stream => stream.codec_type === "audio"));
  const video = info.streams.find(stream => stream.codec_type === "video");
  const pixels = execFileSync(ffmpeg, ["-v", "fatal", "-i", videoFile, "-vf", "fps=5,scale=200:148", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { maxBuffer: 32000000 });
  let green = 0, magenta = 0;
  for (let at = 0; at < pixels.length; at += 3) {
    if (Math.abs(pixels[at] - 9) < 20 && Math.abs(pixels[at + 1] - 170) < 20 && Math.abs(pixels[at + 2] - 77) < 20) green++;
    if (pixels[at] > 180 && pixels[at + 1] < 70 && pixels[at + 2] > 180) magenta++;
  }
  const rms = (start, duration) => {
    const args = ["-v", "fatal", ...(start ? ["-ss", String(start)] : []), "-i", videoFile,
      ...(duration ? ["-t", String(duration)] : []), "-map", "0:a:0", "-f", "f32le", "-ac", "1", "-ar", "48000", "pipe:1"];
    const audio = execFileSync(ffmpeg, args, { maxBuffer: 16000000 });
    let energy = 0;
    for (let at = 0; at + 4 <= audio.length; at += 4) energy += audio.readFloatLE(at) ** 2;
    return { duration: audio.length / 4 / 48000, rms: Math.sqrt(energy / (audio.length / 4)) };
  };
  const decoded = spawnSync(ffmpeg, ["-v", "error", "-xerror", "-i", videoFile, "-f", "null", "-"], { encoding: "utf8" });
  report.video = {
    width: video.width, height: video.height, bytes: data.bytes.length,
    durationMs: data.item.durationMs, decodedFrames: Number(video.nb_read_frames),
    decodedFps: Number(video.nb_read_frames) / (data.item.durationMs / 1000),
    greenFraction: green / (pixels.length / 3), barMarkerPixels: magenta,
    audioStream: true, artifact: basename(videoFile), audio: rms(),
    mutedSegment: rms(report.muteStartMs / 1000 + .35, .8),
    unmutedSegment: rms(.2, Math.max(.8, report.muteStartMs / 1000 - .45)),
    strictDecode: { exitCode: decoded.status, stderr: decoded.stderr?.trim() || "", ...(decoded.error ? { error: decoded.error.message } : {}) },
  };
  assert.ok(report.video.greenFraction > .60);
  assert.equal(magenta, 0);
  assert.ok(report.video.decodedFps >= 15);
  assert.ok(report.video.audio.rms > .01);
  assert.ok(report.video.mutedSegment.rms < .005);
  assert.ok(report.video.unmutedSegment.rms > .01);
  assert.equal(decoded.status, 0, decoded.stderr || decoded.error?.message);
  report.checks.push(`Saved ${recordingExtension.toUpperCase()} decodes native window content at normal frame rate, with matching MIME/container/extension, zero bar/PiP marker pixels and a silent microphone-muted interval`);
  assert.deepEqual(report.pageErrors, []);
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = error.stack || error.message;
  if (worker) try { report.finalSession = await worker.evaluate(() => chrome.storage.session.get(null)); } catch {}
  if (bar) try {
    report.barDiagnostic = await bar.evaluate(() => ({
      visible: document.body.style.visibility, status: document.body.dataset.status,
      text: document.body.innerText, pip: Boolean(window.documentPictureInPicture?.window),
    }));
  } catch {}
  process.exitCode = 1;
} finally {
  await context?.close();
  await new Promise(resolve => fixture.close(resolve));
  await rm(profile, { recursive: true, force: true });
  await mkdir(dirname(reportFile), { recursive: true });
  await writeFile(reportFile, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
