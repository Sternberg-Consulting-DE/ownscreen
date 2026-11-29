import { openRecordingSettings, closeRecordingSettings, openRecordingBackup, openResultActions, waitForRecordedMedia } from "./ui-helpers.js";
import { test, expect } from "@playwright/test";
import { fakeMediaScript } from "./media-fixture.js";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
test.beforeEach(async ({ page }) => {
  const list = await page.request.get("/api/recordings").then((r) => r.json());
  for (const r of list.recordings || [])
    await page.request.delete(`/api/recordings/${r.filename}`);
  await page.addInitScript(fakeMediaScript);
  await page.goto("/");
  await page.locator("#saveDestination").selectOption("local");
  await expect(page.locator("#resultShareButton")).toBeAttached();
  await page.locator("#autoStartToggle").uncheck();
  await openRecordingSettings(page);
  await page.locator("#countdownSelect").selectOption("0");
  await closeRecordingSettings(page);
});
async function chooseFormat(page, format) {
  await openRecordingSettings(page);
  await page.locator("#formatSelect").selectOption(format);
  await closeRecordingSettings(page);
}
async function source(page) {
  await page.locator("#sourceButton").click();
  // Firefox's stand-in screen is a decoded video; its first frame can take a few seconds.
  await expect(page.locator("#recordButton")).toBeEnabled({ timeout: 20000 });
}
async function record(page) {
  await page.locator("#recordButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await page.waitForTimeout(1400);
}
async function sampleRenderedFrames(page) {
  return page.evaluate(async () => {
    const started = performance.now();
    const initialFrames = state.renderedFrames;
    const fps = Number(document.getElementById("frameRateSelect").value);
    await new Promise(resolve => setTimeout(resolve, 1500));
    return {
      frames: state.renderedFrames - initialFrames,
      limit: Math.ceil((performance.now() - started) * fps / 1000) + 2,
    };
  });
}
async function finish(page) {
  await page.locator("#stopButton").click();
  await expect(page.locator("#statusText")).toHaveText("Export ready");
  await page.waitForFunction(() =>
    Number.isFinite(document.getElementById("recordedVideo").duration),
  );
  expect(
    await page.locator("#recordedVideo").evaluate((v) => v.duration),
  ).toBeGreaterThan(1);
  await page.locator("#recordedVideo").evaluate((v) => {
    v.currentTime = 0.7;
  });
  await expect
    .poll(() => page.locator("#recordedVideo").evaluate((v) => v.currentTime))
    .toBeGreaterThanOrEqual(0.69);
}
test("direct capture, Stop sharing, ordered chunk recovery after reload, resumable retry and private cloud save", async ({
  page,
  browserName,
}) => {
  await chooseFormat(page, "webm");
  if (browserName === "firefox") {
    // Firefox canvas tracks ignore dispatched events. A captured finite video
    // produces a trusted ended event and verifies the registered handler.
    const video = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=1280x720:r=24",
      // Long enough not to end on its own before Record when the machine is busy.
      "-t",
      "30",
      "-c:v",
      "libvpx",
      "-threads",
      "2",
      "-deadline",
      "realtime",
      "-f",
      "webm",
      "pipe:1",
    ], { maxBuffer: 64 * 1024 * 1024 });
    await page.route("**/native-source.webm", (route) =>
      route.fulfill({ body: video, contentType: "video/webm" }),
    );
    await page.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const video = document.createElement("video");
        video.src = "/native-source.webm";
        video.muted = true;
        window.__nativeSourceVideo = video;
        await video.play();
        return (video.captureStream || video.mozCaptureStream).call(video);
      };
    });
  }
  await source(page);
  await record(page);
  expect(await page.evaluate(() => state.capturePath)).toBe("direct");
  const savedBefore = await waitForRecordedMedia(page);
  expect(savedBefore).toBeGreaterThan(1000);
  if (browserName === "firefox") {
    await page.evaluate(() => {
      window.__nativeSourceVideo.currentTime =
        window.__nativeSourceVideo.duration - 0.05;
    });
  } else {
    await page.evaluate(() => {
      const sourceTrack = state.displayStream.getVideoTracks()[0];
      sourceTrack.stop();
      sourceTrack.dispatchEvent(new Event("ended"));
    });
  }
  await expect(page.locator("#statusText")).toHaveText("Export ready");
  expect(await page.evaluate(() => state.lastBlob.size)).toBeGreaterThanOrEqual(
    savedBefore,
  );
  await page.reload();
  await expect(page.locator("#recoveryNotice")).toBeVisible();
  await openRecordingBackup(page);
  await page.locator("#recoverButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording recovered");
  let first = true;
  await page.route(/\/api\/uploads\/[^/]+\/parts\/0$/, async (route) => {
    if (first) {
      first = false;
      await route.abort("failed");
    } else await route.continue();
  });
  await page.locator("#uploadButton").click();
  await expect(page.locator("#uploadStatus")).toContainText("Saved privately", {
    timeout: 20000,
  });
  await expect(page.locator("#shareBox")).toBeHidden();
  const f = await page.evaluate(() => state.lastRecording.filename);
  expect((await page.request.get("/" + f)).status()).toBe(404);
  expect(
    (
      await page.request.get(`/api/recordings/${f}/media`, {
        headers: { Range: "bytes=0-63" },
      })
    ).status(),
  ).toBe(206);
});
test("camera-only records correct aspect ratio without screen picker and obeys resolution and control-bar choices", async ({
  page,
}) => {
  await page.locator("#captureMode").selectOption("camera");
  await openRecordingSettings(page);
  await page.locator("#resolutionSelect").selectOption("720");
  await page.locator("#controlBarToggle").uncheck();
  await closeRecordingSettings(page);
  await source(page);
  await record(page);
  expect(
    await page.evaluate(() => window.__screenRecorderTestState.displayCalls),
  ).toBe(0);
  await expect(page.locator("#floatingRecorder")).toBeHidden();
  await waitForRecordedMedia(page);
  await finish(page);
  await expect(page.locator("#resultMeta")).toContainText("640 x 400");
});
test("three-second recording test returns a playable local result with working audio meters", async ({
  page,
}) => {
  await source(page);
  await openRecordingSettings(page);
  await page.locator("#testRecordingButton").click();
  await closeRecordingSettings(page);
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await expect
    .poll(() => page.locator("#micMeter").evaluate((meter) => meter.value))
    .toBeGreaterThan(0);
  await expect
    .poll(() => page.locator("#systemMeter").evaluate((meter) => meter.value))
    .toBeGreaterThan(0);
  await expect(page.locator("#statusText")).toHaveText("Export ready", {
    timeout: 10000,
  });
  await page.waitForFunction(() =>
    Number.isFinite(document.getElementById("recordedVideo").duration),
  );
  const duration = await page
    .locator("#recordedVideo")
    .evaluate((video) => video.duration);
  expect(duration).toBeGreaterThan(2.5);
  expect(duration).toBeLessThan(5);
  await expect(page.locator("#downloadLink")).toHaveAttribute("href", /^blob:/);
  expect(
    (
      await page.request
        .get("/api/recordings")
        .then((response) => response.json())
    ).recordings,
  ).toHaveLength(0);
});
test("worker crop compositor and capability fallback both respect selected frame rate", async ({
  page,
}) => {
  await source(page);
  await page.evaluate(() => {
    setAreaMode("crop");
    state.cropRect = { x: 0.1, y: 0.1, w: 0.7, h: 0.7 };
  });
  await record(page);
  expect(["worker", "canvas"]).toContain(
    await page.evaluate(() => state.capturePath),
  );
  await finish(page);
  await expect(page.locator("#resultMeta")).toContainText("896 x 504");
  await page.locator("#resetButton").click();
  await source(page);
  await page.evaluate(() => {
    window.MediaStreamTrackGenerator = undefined;
    state.renderedFrames = 0;
    setAreaMode("crop");
    state.cropRect = { x: 0.1, y: 0.1, w: 0.7, h: 0.7 };
  });
  await record(page);
  expect(await page.evaluate(() => state.capturePath)).toBe("canvas");
  const sample = await sampleRenderedFrames(page);
  expect(sample.frames).toBeGreaterThan(0);
  expect(sample.frames).toBeLessThanOrEqual(sample.limit);
  await finish(page);
});
test("fallback compositing continues when the live preview is not rendered", async ({
  page,
}) => {
  await source(page);
  await page.evaluate(() => {
    window.MediaStreamTrackGenerator = undefined;
    setAreaMode("crop");
    state.cropRect = { x: 0.1, y: 0.1, w: 0.7, h: 0.7 };
  });
  await record(page);
  expect(await page.evaluate(() => state.capturePath)).toBe("canvas");
  await page.evaluate(
    () => (document.getElementById("previewVideo").style.display = "none"),
  );
  const sample = await sampleRenderedFrames(page);
  expect(sample.frames).toBeGreaterThan(10);
  expect(sample.frames).toBeLessThanOrEqual(sample.limit);
  await finish(page);
});
test("flattened screenshot exports include opaque redaction and annotations; crop and cloud image work", async ({
  page,
}) => {
  await page.locator("#captureMode").selectOption("screenshot");
  await page.locator("#sourceButton").click();
  await page.locator("#screenshotButton").click();
  await page.locator("#shotTool").selectOption("redact");
  const box = await page.locator("#shotCanvas").boundingBox();
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.1);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.up();
  await page.locator("#shotTool").selectOption("text");
  await page.locator("#shotText").fill("Private demo");
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);
  for (const tool of ["rectangle", "arrow"]) {
    await page.locator("#shotTool").selectOption(tool);
    const y = tool === "rectangle" ? 0.6 : 0.8;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * y);
    await page.mouse.down();
    await page.mouse.move(
      box.x + box.width * 0.7,
      box.y + box.height * (y + 0.05),
    );
    await page.mouse.up();
  }
  const promise = page.waitForEvent("download");
  await page.locator("#exportShot").click();
  const download = await promise;
  const path = await download.path();
  const pixels = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    path,
    "-vf",
    "crop=20:20:150:100",
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  expect(pixels.reduce((n, x) => n + x, 0)).toBe(0);
  const textPixels = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    path,
    "-vf",
    "crop=300:60:640:288",
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  let red = 0;
  for (let i = 0; i < textPixels.length; i += 3)
    if (
      textPixels[i] > 180 &&
      textPixels[i + 1] < 90 &&
      textPixels[i + 2] < 120
    )
      red++;
  expect(red).toBeGreaterThan(100);
  for (const region of ["crop=300:70:620:415", "crop=300:70:620:560"]) {
    const pixels = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-i",
      path,
      "-vf",
      region,
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-",
    ]);
    let red = 0;
    for (let i = 0; i < pixels.length; i += 3)
      if (pixels[i] > 180 && pixels[i + 1] < 90 && pixels[i + 2] < 120) red++;
    expect(red).toBeGreaterThan(100);
  }
  expect(
    await page.evaluate(() => shotShapes.some((s) => s.tool === "text")),
  ).toBe(true);
  await page.locator("#shotTool").selectOption("crop");
  await page.mouse.move(box.x + box.width * 0.05, box.y + box.height * 0.05);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.95, box.y + box.height * 0.95);
  await page.mouse.up();
  expect(
    await page.locator("#shotCanvas").evaluate((c) => c.width),
  ).toBeLessThan(1280);
  await page.locator("#shotFormat").selectOption("jpeg");
  await page.locator("#saveShot").click();
  await expect(page.locator("#screenshotDialog .feature-status")).toContainText(
    "saved privately",
  );
});
test("permission failures stay usable and desktop/mobile layouts do not overflow", async ({
  page,
}) => {
  await page.evaluate(
    () =>
      (navigator.mediaDevices.getDisplayMedia = async () => {
        throw new DOMException("Permission denied", "NotAllowedError");
      }),
  );
  await page.locator("#sourceButton").click();
  await expect(page.locator("#recordButton")).toBeDisabled();
  await expect(page.locator("#sourceButton")).toBeEnabled();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `test-results/layout-${width}.png`,
      fullPage: true,
    });
  }
});

test("edit dialog submits cuts and a timed opaque region, keeps original, and creates playable separate version", async ({
  page,
}) => {
  await chooseFormat(page, "webm");
  await source(page);
  await record(page);
  await finish(page);
  await page.locator("#uploadButton").click();
  await expect(page.locator("#uploadStatus")).toContainText("Saved privately");
  const original = await page.evaluate(() => state.lastRecording.filename);
  await openResultActions(page);
  await page.locator("#resultEditButton").click();
  await expect(page.locator("#trimEnd")).not.toHaveValue("");
  await page.locator("#trimStart").fill("0.2");
  await page.locator("#trimEnd").fill("1.2");
  await page.locator("#addCut").click();
  const cut = page.locator("#editSections .time-row").first();
  await cut.locator("input").nth(0).fill("0.5");
  await cut.locator("input").nth(1).fill("0.7");
  await page.locator("#drawMaskToggle").check();
  await page.locator("#editMask").scrollIntoViewIfNeeded();
  const box = await page.locator("#editMask").boundingBox();
  await page.mouse.move(box.x + box.width * 0.05, box.y + box.height * 0.05);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.95, box.y + box.height * 0.95);
  await page.mouse.up();
  const redaction = page.locator("#editSections .time-row").nth(1);
  await redaction.locator("input").nth(0).fill("0");
  await redaction.locator("input").nth(1).fill("1.2");
  await page.locator("#submitEdit").click();
  await expect(page.locator("#editDialog .feature-status")).toContainText(
    "Edited version saved",
    { timeout: 30000 },
  );
  const list = await page.request.get("/api/recordings").then((r) => r.json());
  const edited = list.recordings.find((r) => r.originalFilename === original);
  expect(edited).toBeTruthy();
  expect(edited.duration).toBeGreaterThan(0.6);
  expect(edited.duration).toBeLessThan(1.1);
  expect(
    (await page.request.get(`/api/recordings/${original}/media`)).status(),
  ).toBe(200);
});
test("interrupted recording reload restores committed chunks and microphone/system gains are independent", async ({
  page,
}) => {
  await chooseFormat(page, "webm");
  await source(page);
  await record(page);
  expect(
    await page.locator("#micMeter").evaluate((m) => m.value),
  ).toBeGreaterThan(0);
  await openRecordingSettings(page);
  await page.locator("#micVolume").fill("0");
  await closeRecordingSettings(page);
  expect(
    await page.evaluate(
      () => state.audioNodes.find((n) => n.kind === "mic").gain.gain.value,
    ),
  ).toBe(0);
  expect(
    await page.evaluate(
      () => state.audioNodes.find((n) => n.kind === "system").gain.gain.value,
    ),
  ).toBe(1);
  const bytes = await page.evaluate(async () => {
    await state.chunkWrites;
    return (await RecordingStore.get(state.recoveryId)).bytes;
  });
  expect(bytes).toBeGreaterThan(0);
  page.once("dialog", (d) => d.accept());
  await page.reload();
  await expect(page.locator("#recoveryNotice")).toBeVisible();
  await openRecordingBackup(page);
  await page.locator("#recoverButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording recovered");
  expect(await page.evaluate(() => state.lastBlob.size)).toBeGreaterThanOrEqual(
    bytes,
  );
  await expect(page.locator("#downloadLink")).toHaveAttribute("href", /^blob:/);
});
test("transcript search, timestamp seeking and Word/subtitle links use existing completed text", async ({
  page,
}) => {
  await chooseFormat(page, "webm");
  await source(page);
  await record(page);
  await finish(page);
  await page.locator("#uploadButton").click();
  await expect(page.locator("#uploadStatus")).toContainText("Saved privately");
  const filename = await page.evaluate(() => state.lastRecording.filename);
  await page.route(/\/api\/recordings\/[^/]+\/transcript.json$/, (route) =>
    route.fulfill({
      json: {
        text: "First second",
        segments: [
          { start: 0, end: 0.4, text: "First" },
          { start: 0.8, end: 1.2, text: "Second" },
        ],
      },
    }),
  );
  await page.evaluate((filename) => showTranscript(filename), filename);
  await expect(page.locator("#transcriptSegments button")).toHaveCount(2);
  await page.waitForFunction(
    () => document.getElementById("transcriptVideo").readyState >= 1,
  );
  await page.locator("#transcriptSearch").fill("second");
  await expect(page.locator("#transcriptSegments button")).toHaveCount(1);
  await page.locator("#transcriptSegments button").click();
  await expect
    .poll(() => page.locator("#transcriptVideo").evaluate((v) => v.currentTime))
    .toBeGreaterThanOrEqual(0.79);
  await expect(page.locator("#transcriptFormats a")).toHaveCount(4);
});

// Newer Firefox fires loadedmetadata on a shared screen before it knows the size;
// the size follows with a resize event. hidePreviewSize keeps the size at 0×0 until
// window.__sizeKnown is set.
async function hidePreviewSize(page, id = "previewVideo") {
  await page.evaluate((id) => {
    const video = document.getElementById(id);
    for (const key of ["videoWidth", "videoHeight"]) {
      const real = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, key).get;
      Object.defineProperty(video, key, { configurable: true, get() { return window.__sizeKnown ? real.call(this) : 0; } });
    }
  }, id);
}

test("a screen whose size arrives after its metadata becomes ready once the size is known", async ({ page }) => {
  await hidePreviewSize(page);
  await page.locator("#sourceButton").click();
  await expect(page.locator("#previewVideo")).toHaveJSProperty("readyState", 4);
  await page.waitForTimeout(300);
  await expect(page.locator("#recordButton")).toBeDisabled();
  await page.evaluate(() => { window.__sizeKnown = true; document.getElementById("previewVideo").dispatchEvent(new Event("resize")); });
  // Well within the five-second limit, so only the resize event can enable Record.
  await expect(page.locator("#recordButton")).toBeEnabled({ timeout: 2000 });
});

test("a screen that never reports a size asks to choose it again and stops sharing", async ({ page }) => {
  await hidePreviewSize(page);
  await page.locator("#sourceButton").click();
  await expect(page.locator("#statusText")).toHaveText("The source could not be previewed. Choose it again.", { timeout: 8000 });
  await expect(page.locator("#recordButton")).toBeDisabled();
  expect(await page.evaluate(() => state.displayStream)).toBeNull();
  // Choosing again works once the size is known.
  await page.evaluate(() => { window.__sizeKnown = true; });
  await page.locator("#sourceButton").click();
  await expect(page.locator("#recordButton")).toBeEnabled();
});

test("a screen that ends while its size is unknown is not offered for recording", async ({ page, browserName }) => {
  // Firefox canvas tracks ignore dispatched events (see the direct capture test above).
  test.skip(browserName === "firefox", "Firefox canvas tracks ignore a dispatched ended event.");
  await hidePreviewSize(page);
  await page.locator("#sourceButton").click();
  await expect(page.locator("#previewVideo")).toHaveJSProperty("readyState", 4);
  await page.evaluate(() => { const [track] = state.displayStream.getVideoTracks(); track.stop(); track.dispatchEvent(new Event("ended")); });
  await expect(page.locator("#statusText")).toHaveText("Source ended. Choose a new source.");
  await page.waitForTimeout(5500);
  await expect(page.locator("#statusText")).toHaveText("Source ended. Choose a new source.");
  await expect(page.locator("#recordButton")).toBeDisabled();
});

test("a screen that never delivers a frame asks to choose it again instead of hanging", async ({ page }) => {
  await hidePreviewSize(page);
  // play() of a source without any frame never settles.
  await page.evaluate(() => { document.getElementById("previewVideo").play = () => new Promise(() => {}); });
  await page.locator("#sourceButton").click();
  await expect(page.locator("#statusText")).toHaveText("The source could not be previewed. Choose it again.", { timeout: 8000 });
  await expect(page.locator("#sourceButton")).toBeEnabled();
  expect(await page.evaluate(() => state.displayStream)).toBeNull();
});

test("a camera that never reports a size is switched off completely", async ({ page }) => {
  await page.locator("#sourceButton").click();
  await expect(page.locator("#recordButton")).toBeEnabled();
  await hidePreviewSize(page, "cameraPreview");
  await page.locator("#cameraToggle").check({ force: true });
  await expect(page.locator("#cameraToggle")).not.toBeChecked({ timeout: 8000 });
  await expect(page.locator("#statusText")).toHaveText("The source could not be previewed. Choose it again.");
  expect(await page.evaluate(() => state.cameraStream)).toBeNull();
  await expect(page.locator("#cameraPreview")).toBeHidden();
  await expect(page.locator("#cameraDragHandle")).toBeHidden();
});

test("switching cameras while the first shows no picture keeps the new camera on", async ({ page }) => {
  await page.locator("#sourceButton").click();
  await expect(page.locator("#recordButton")).toBeEnabled();
  await hidePreviewSize(page, "cameraPreview");
  // t=0: the first camera starts and never shows a size; its limit ends at about t=5 s.
  await page.locator("#cameraToggle").check({ force: true });
  const firstCamera = await page.evaluate(() => state.cameraStream?.id);
  // t≈2 s: switch cameras. The new one is still starting when the first one's limit ends.
  await page.waitForTimeout(2000);
  await openRecordingSettings(page);
  await page.locator("#cameraDeviceSelect").selectOption("camera-brio");
  await closeRecordingSettings(page);
  // t≈6 s: past the first camera's limit, the new camera reports its size.
  await page.waitForTimeout(4000);
  await page.evaluate(() => { window.__sizeKnown = true; document.getElementById("cameraPreview").dispatchEvent(new Event("resize")); });
  await expect(page.locator("#cameraToggle")).toBeChecked();
  expect(await page.evaluate((first) => Boolean(state.cameraStream?.active && state.cameraStream.id !== first), firstCamera)).toBe(true);
  await expect(page.locator("#cameraPreview")).toBeVisible();
});
