import assert from "node:assert/strict";
import test from "node:test";
import * as captureCore from "../chrome-extension/capture-core.js";
const { ECHO_CANCELLATION_KEY, echoCancellationEnabled, normalizeOptions, safeFilename, safeFolderName } = captureCore;

const recorderSupporting = predicate => ({ isTypeSupported: predicate });

test("new recordings enable voice and source audio by default", () => {
  const options = normalizeOptions({ source: "screen" });
  assert.equal(options.microphone, true);
  assert.equal(options.systemAudio, true);
  assert.equal(options.controlBar, true);
});

test("source sound is always requested where Chrome's share dialog asks for it", () => {
  // Chrome's own "Also share system audio" box is the only choice there.
  for (const source of ["tab", "window", "screen"]) {
    const options = normalizeOptions({ source, microphone: false, systemAudio: false });
    assert.equal(options.microphone, false);
    assert.equal(options.systemAudio, true, source);
  }
});

test("a tab region recording, which has no Chrome dialog, keeps its own source-sound choice", () => {
  assert.equal(normalizeOptions({ source: "tab", regionCapture: true }).systemAudio, true);
  assert.equal(normalizeOptions({ source: "tab", regionCapture: true, tabRegionAudio: false }).systemAudio, false);
});

test("the tab-region sound choice survives recordings of other sources", () => {
  // Saving a screen recording's settings must not switch it back on.
  const options = normalizeOptions({ source: "screen", tabRegionAudio: false });
  assert.equal(options.systemAudio, true);
  assert.equal(options.tabRegionAudio, false);
  assert.equal(normalizeOptions({}).tabRegionAudio, true);
});

test("a tab-region sound switched off before the separate setting existed stays off", () => {
  assert.equal(captureCore.tabRegionAudioOf({ source: "tab", regionCapture: true, systemAudio: false }), false);
  assert.equal(captureCore.tabRegionAudioOf({ systemAudio: false, tabRegionAudio: true }), true);
  assert.equal(captureCore.tabRegionAudioOf({}), true);
  assert.equal(normalizeOptions({ source: "tab", regionCapture: true, systemAudio: false }).systemAudio, false);
});

test("the missing-source-sound message is shown by default and can be switched off", () => {
  assert.equal(normalizeOptions({}).sourceAudioWarning, true);
  assert.equal(normalizeOptions({ sourceAudioWarning: false }).sourceAudioWarning, false);
});

test("the floating control bar can be explicitly disabled", () => {
  assert.equal(normalizeOptions({ controlBar: false }).controlBar, false);
});

test("new recordings default to automatic format, private online storage and default camera", () => {
  const options = normalizeOptions({});
  assert.equal(options.format, "auto");
  assert.equal(options.saveDestination, "cloud");
  assert.equal(options.cameraDeviceId, "");
  assert.equal(options.camera, false);
});

test("folder videos preserve the separate screenshot destination and migrate legacy choices", () => {
  assert.equal(normalizeOptions({ saveDestination: "folder" }).saveDestination, "folder");
  assert.equal(normalizeOptions({ saveDestination: "folder" }).screenshotDestination, "local");
  assert.equal(normalizeOptions({ saveDestination: "folder", screenshotDestination: "cloud" }).screenshotDestination, "cloud");
  assert.equal(normalizeOptions({ saveDestination: "local" }).screenshotDestination, "local");
  for (const provider of ["onedrive", "gdrive"]) {
    assert.equal(normalizeOptions({ saveDestination: provider }).saveDestination, provider);
    assert.equal(normalizeOptions({ saveDestination: provider }).screenshotDestination, "local");
  }
  assert.equal(normalizeOptions({ saveDestination: "dropbox-unknown" }).saveDestination, "cloud");
  assert.equal(normalizeOptions({ saveDestination: "cloud" }).screenshotDestination, "cloud");
});

test("explicit recording format, local storage and camera device survive normalization", () => {
  for (const format of ["auto", "mp4", "webm"]) {
    const options = normalizeOptions({ format, saveDestination: "local", camera: true, cameraDeviceId: "usb-camera" });
    assert.equal(options.format, format);
    assert.equal(options.saveDestination, "local");
    assert.equal(options.cameraDeviceId, "usb-camera");
    assert.equal(options.camera, true);
  }
});

test("unsupported setting values fall back safely and camera device IDs remain bounded", () => {
  const options = normalizeOptions({ format: "mov", saveDestination: "external-drive", cameraDeviceId: 42 });
  assert.equal(options.format, "auto");
  assert.equal(options.saveDestination, "cloud");
  assert.equal(options.cameraDeviceId, "");
  assert.equal(normalizeOptions({ cameraDeviceId: "c".repeat(300) }).cameraDeviceId, "c".repeat(256));
});

test("supported format choices reflect actual MediaRecorder support", () => {
  assert.equal(typeof captureCore.supportedRecordingFormats, "function");
  assert.deepEqual(captureCore.supportedRecordingFormats(recorderSupporting(() => true)), ["mp4", "webm"]);
  assert.deepEqual(captureCore.supportedRecordingFormats(recorderSupporting(mime => mime.startsWith("video/webm"))), ["webm"]);
  assert.deepEqual(captureCore.supportedRecordingFormats(recorderSupporting(mime => mime.startsWith("video/mp4"))), ["mp4"]);
  assert.deepEqual(captureCore.supportedRecordingFormats(recorderSupporting(() => false)), []);
});

test("automatic format prefers playable MP4 with AVC and AAC when available", () => {
  const Recorder = recorderSupporting(mime => (mime.includes("avc1") && mime.includes("mp4a")) || mime.startsWith("video/webm"));
  const mime = captureCore.recordingMimeType("auto", Recorder);
  assert.match(mime, /^video\/mp4;/);
  assert.match(mime, /avc1/);
  assert.match(mime, /mp4a/);
});

test("automatic format falls back to WebM when MP4 encoding is unavailable", () => {
  const Recorder = recorderSupporting(mime => mime.includes("vp9") && mime.includes("opus"));
  assert.match(captureCore.recordingMimeType("auto", Recorder), /^video\/webm;.*vp9.*opus/);
});

test("MIME selection falls through supported codec candidates and generic containers", () => {
  assert.match(captureCore.recordingMimeType("webm", recorderSupporting(mime => mime.includes("vp8"))), /vp8/);
  assert.equal(captureCore.recordingMimeType("webm", recorderSupporting(mime => mime === "video/webm")), "video/webm");
  assert.equal(captureCore.recordingMimeType("mp4", recorderSupporting(mime => mime === "video/mp4")), "video/mp4");
});

test("MP4 frames stay within the H.264 limit of 4096 × 2304; WebM keeps the source size", () => {
  const mp4 = "video/mp4;codecs=avc1.42E01E,mp4a.40.2";
  assert.deepEqual(captureCore.recordingFrameLimit(mp4), { width: 4096, height: 2304 });
  assert.deepEqual(captureCore.recordingFrameLimit("video/mp4"), { width: 4096, height: 2304 });
  assert.equal(captureCore.recordingFrameLimit("video/webm;codecs=vp9,opus"), null);
  // A Chrome window on a 5K display: scaled down, aspect kept, even sides.
  assert.deepEqual(captureCore.fitRecordingFrame(5128, 3036, mp4), { width: 3890, height: 2304 });
  assert.deepEqual(captureCore.fitRecordingFrame(7680, 2160, mp4), { width: 4096, height: 1152 });
  assert.deepEqual(captureCore.fitRecordingFrame(1920, 1080, mp4), { width: 1920, height: 1080 });
  assert.deepEqual(captureCore.fitRecordingFrame(5128, 3036, "video/webm"), { width: 5128, height: 3036 });
});

test("the capture track is asked for no more than MP4 encodes, except a region that is cropped later", () => {
  const mp4 = "video/mp4;codecs=avc1.42E01E,mp4a.40.2", base = { resolution: "source", frameRate: 30, source: "tab" };
  const whole = captureCore.captureTrackConstraints(base, { mimeType: mp4 });
  assert.deepEqual([whole.width.max, whole.height.max], [4096, 2304]);
  const webm = captureCore.captureTrackConstraints(base, { mimeType: "video/webm;codecs=vp9,opus" });
  assert.deepEqual([webm.width.max, webm.height.max], [7680, 4320]);
  // A 480 × 320 selection on a 5120 × 900 tab keeps the whole tab at full size.
  const region = { x: 100, y: 100, width: 480, height: 320, viewportWidth: 5120, viewportHeight: 900 };
  const cropped = captureCore.captureTrackConstraints({ ...base, region }, { tabStream: true, mimeType: mp4 });
  assert.deepEqual([cropped.width.max, cropped.height.max], [5120, 900]);
  assert.deepEqual(captureCore.captureTrackConstraints({ ...base, audioOnly: true }, { mimeType: mp4 }).width, { max: 320 });
});

test("explicit unsupported formats fail clearly instead of silently changing containers", () => {
  assert.throws(() => captureCore.recordingMimeType("mp4", recorderSupporting(mime => mime.startsWith("video/webm"))), /MP4/);
  assert.throws(() => captureCore.recordingMimeType("webm", recorderSupporting(mime => mime.startsWith("video/mp4"))), /WebM/);
});

test("a browser with no supported recording container returns no choices and fails clearly", () => {
  const Recorder = recorderSupporting(() => false);
  assert.deepEqual(captureCore.supportedRecordingFormats(Recorder), []);
  assert.throws(() => captureCore.recordingMimeType("auto", Recorder), /MP4|WebM|Format|Video|supported|unterstützt/i);
});

test("download filename extension follows the recorded MIME rather than the requested format", () => {
  assert.equal(safeFilename({ name: "Review", format: "mp4", mimeType: "video/webm;codecs=vp9,opus" }), "Review.webm");
  assert.equal(safeFilename({ name: "Review", format: "webm", mimeType: "video/mp4;codecs=avc1.42E01E,mp4a.40.2" }), "Review.mp4");
  assert.equal(safeFilename({ name: "Screen", mimeType: "image/png" }), "Screen.png");
  assert.equal(safeFilename({ name: "Screen", mimeType: "image/jpeg" }), "Screen.jpg");
});

test("a collection's download folder is named after it, without characters or dots a folder cannot have", () => {
  assert.equal(safeFolderName("Kunden: A/B"), "Kunden- A-B");
  assert.equal(safeFolderName("  ..Projekt..  "), "Projekt");
  assert.equal(safeFolderName("Ordner\\Unter"), "Ordner-Unter");
  assert.equal(safeFolderName(".."), "collection");
  assert.equal(safeFolderName(""), "collection");
  assert.equal(safeFolderName(undefined), "collection");
  // Windows device names cannot be folders; Chrome refuses them.
  assert.equal(safeFolderName("CON"), "_CON");
  assert.equal(safeFolderName("lpt1.alt"), "_lpt1.alt");
  assert.equal(safeFolderName("Console"), "Console");
});

test("camera-only capture enables camera and never requests desktop source audio", () => {
  const options = normalizeOptions({ source: "camera", camera: false, systemAudio: true, cameraDeviceId: "usb", microphone: false });
  assert.equal(options.source, "camera");
  assert.equal(options.camera, true);
  assert.equal(options.systemAudio, false);
  assert.equal(options.microphone, false);
  assert.equal(options.cameraDeviceId, "usb");
});

test("microphone reminders can be disabled explicitly and otherwise remain on", () => {
  assert.equal(normalizeOptions({}).microphoneReminder, true);
  assert.equal(normalizeOptions({ microphoneReminder: false }).microphoneReminder, false);
});

test("echo removal is on unless it was switched off in the options", () => {
  assert.equal(echoCancellationEnabled({}), true);
  assert.equal(echoCancellationEnabled(undefined), true);
  assert.equal(echoCancellationEnabled({ [ECHO_CANCELLATION_KEY]: true }), true);
  assert.equal(echoCancellationEnabled({ [ECHO_CANCELLATION_KEY]: false }), false);
});

test("engine options only carry echo removal when it is enabled exactly", () => {
  assert.equal(normalizeOptions({}).echoCancellation, false);
  assert.equal(normalizeOptions({ echoCancellation: "true" }).echoCancellation, false);
  assert.equal(normalizeOptions({ echoCancellation: true }).echoCancellation, true);
});

test("countdown defaults to four seconds and rejects unsupported durations", () => {
  for (const countdown of [0, 3, 4, 5, 10]) assert.equal(normalizeOptions({ countdown }).countdown, countdown);
  assert.equal(normalizeOptions({ countdown: 17 }).countdown, 4);
  assert.equal(normalizeOptions({}).countdown, 4);
});

test("auto-stop accepts active recording seconds and bounds invalid values to six hours", () => {
  assert.equal(normalizeOptions({}).autoStopSeconds, 0);
  assert.equal(normalizeOptions({ autoStopSeconds: -1 }).autoStopSeconds, 0);
  assert.equal(normalizeOptions({ autoStopSeconds: "150" }).autoStopSeconds, 150);
  assert.equal(normalizeOptions({ autoStopSeconds: NaN }).autoStopSeconds, 0);
  assert.equal(normalizeOptions({ autoStopSeconds: Infinity }).autoStopSeconds, 0);
  assert.equal(normalizeOptions({ autoStopSeconds: 1e9 }).autoStopSeconds, 21600);
});

test("custom recording regions apply to opted-in tabs, windows, or displays and clamp to the source bounds", () => {
  const region = { x: 30, y: 40, width: 900, height: 800, viewportWidth: 640, viewportHeight: 480 };
  const options = normalizeOptions({ source: "tab", regionCapture: true, region });
  assert.equal(options.regionCapture, true);
  assert.deepEqual(options.region, { ...region, width: 610, height: 440 });
  assert.equal(normalizeOptions({ source: "tab", region }).region, null);
  assert.equal(normalizeOptions({ source: "camera", regionCapture: true, region }).region, null);
  for (const source of ["window", "screen"]) {
    const normalized = normalizeOptions({ source, regionCapture: true, region });
    assert.equal(normalized.regionCapture, true);
    assert.deepEqual(normalized.region, options.region);
  }
});

test("invalid region coordinates cannot reach crop division or reveal an unselected area", () => {
  const valid = { x: 0, y: 0, width: 100, height: 80, viewportWidth: 640, viewportHeight: 480 };
  for (const bad of [{ x: -1 }, { y: -1 }, { width: 2 }, { height: 3 }, { viewportWidth: 0 }, { viewportHeight: -4 }, { x: Infinity }, { width: NaN }, { x: 639 }, { viewportWidth: 40000 }])
    assert.equal(normalizeOptions({ source: "tab", regionCapture: true, region: { ...valid, ...bad } }).region, null, JSON.stringify(bad));
});

test("audio-only recordings always keep the source sound and drop picture options", () => {
  const options = normalizeOptions({ source: "screen", audioOnly: true, systemAudio: false, camera: true, regionCapture: true });
  assert.equal(options.audioOnly, true);
  assert.equal(options.systemAudio, true);
  assert.equal(options.camera, false);
  assert.equal(options.regionCapture, false);
  assert.equal(normalizeOptions({ source: "camera", audioOnly: true }).audioOnly, false);
  assert.equal(normalizeOptions({ source: "screen" }).audioOnly, false);
});

test("missing sound is reported for every requested channel Chrome did not deliver", () => {
  const { missingAudio } = captureCore;
  const wanted = { source: "window", systemAudio: true, microphone: true };
  assert.deepEqual(missingAudio(wanted, { sourceAudioAvailable: false, microphoneAvailable: true }), ["source"]);
  assert.deepEqual(missingAudio(wanted, { sourceAudioAvailable: true, microphoneAvailable: false }), ["microphone"]);
  assert.deepEqual(missingAudio(wanted, {}), ["source", "microphone"]);
  assert.deepEqual(missingAudio({ ...wanted, systemAudio: false, microphone: false }, {}), []);
  assert.deepEqual(missingAudio({ source: "camera", systemAudio: true }, {}), []);
});

test("meeting pages are recognised by host only", () => {
  const { isMeetingUrl } = captureCore;
  for (const url of ["https://meet.google.com/abc-defg-hij", "https://teams.microsoft.com/v2/", "https://teams.live.com/meet/1", "https://us02web.zoom.us/wc/1/join", "https://zoom.us/j/1"])
    assert.equal(isMeetingUrl(url), true, url);
  for (const url of ["http://meet.google.com/abc", "https://meet.google.com.evil.example/", "https://notzoom.us/", "https://example.com/?u=https://meet.google.com/", "nonsense"])
    assert.equal(isMeetingUrl(url), false, url);
});

test("audio-only recordings use an audio container and a matching file name", () => {
  const { audioRecordingMimeType } = captureCore;
  const all = { isTypeSupported: () => true }, webmOnly = { isTypeSupported: type => type.includes("webm") };
  assert.equal(audioRecordingMimeType("auto", all), "audio/webm;codecs=opus");
  assert.equal(audioRecordingMimeType("mp4", all), "audio/mp4;codecs=mp4a.40.2");
  assert.equal(audioRecordingMimeType("mp4", webmOnly), "audio/webm;codecs=opus");
  assert.throws(() => audioRecordingMimeType("auto", { isTypeSupported: () => false }));
  assert.equal(safeFilename({ name: "Besprechung", mimeType: "audio/mp4;codecs=mp4a.40.2" }), "Besprechung.m4a");
  assert.equal(safeFilename({ name: "Besprechung", mimeType: "audio/webm;codecs=opus" }), "Besprechung.webm");
});

test("the toolbar badge shows minutes and seconds, and hours and minutes from one hour on", async () => {
  const { badgeTime } = await import("../chrome-extension/capture-core.js");
  assert.equal(badgeTime(0), "0:00");
  assert.equal(badgeTime(70_000), "1:10");
  assert.equal(badgeTime(59 * 60_000 + 59_000), "59:59");
  assert.equal(badgeTime(60 * 60_000), "1:00");
  assert.equal(badgeTime(125 * 60_000 + 30_000), "2:05");
});

test("auto-delete needs a confirmed folder copy and keeps the video when the check fails or errors", async () => {
  const { externalCopyConfirmed } = captureCore;
  const record = { id: "v", folderSavedAt: 1, folderFile: "v.webm", cloud: { onedrive: { itemId: "od", revision: "c1" } } };
  const checked = [];
  const checks = folder => ({ folderCopyExists: async item => { checked.push(item.id); return folder(); },
    cloudCopyUnchanged: async provider => { checked.push("cloud:" + provider); return true; } });
  const no = async () => false, yes = async () => true, fails = async () => { throw new Error("Gone"); };
  assert.equal(await externalCopyConfirmed(record, checks(yes)), true);
  assert.equal(await externalCopyConfirmed(record, checks(no)), false);
  assert.ok(!checked.some(item => item.startsWith("cloud:")), "a cloud copy never confirms a deletion");
  assert.equal(await externalCopyConfirmed(record, checks(fails)), false);
  assert.equal(await externalCopyConfirmed(record, checks(async () => "yes")), false, "only a literal true confirms");
  checked.length = 0;
  assert.equal(await externalCopyConfirmed({ id: "local" }, checks(yes)), false);
  assert.equal(await externalCopyConfirmed({ id: "old-folder", folderSavedAt: 1 }, checks(yes)), false);
  assert.equal(await externalCopyConfirmed({ id: "cloud-only", cloud: { gdrive: { itemId: "gd", revision: "r1" } } }, checks(yes)), false);
  assert.deepEqual(checked, [], "without a folder file name nothing is checked or deleted");
});

test("messages count as the background's from Chrome's worker and Firefox's background page only", () => {
  const { sentByBackground } = captureCore;
  const runtime = { id: "ext", getURL: path => "moz-extension://uuid/" + path };
  assert.equal(sentByBackground({ id: "ext" }, runtime), true);
  assert.equal(sentByBackground({ id: "ext", url: "moz-extension://uuid/background.js" }, runtime), true);
  assert.equal(sentByBackground({ id: "ext", url: "moz-extension://uuid/_generated_background_page.html" }, runtime), true);
  assert.equal(sentByBackground({ id: "ext", url: "moz-extension://uuid/popup.html" }, runtime), false);
  assert.equal(sentByBackground({ id: "other", url: "moz-extension://uuid/background.js" }, runtime), false);
});

test("choices that need Chrome-only APIs are hidden where the browser lacks them", () => {
  const { missingFeatures } = captureCore;
  assert.deepEqual(missingFeatures({ chrome: { tabCapture: {}, desktopCapture: {} }, showDirectoryPicker() {} }), []);
  assert.deepEqual(missingFeatures({ chrome: {} }).sort(), ["desktopCapture", "folder", "tabCapture"]);
});
