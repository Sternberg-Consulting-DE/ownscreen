import { openRecordingSettings, closeRecordingSettings, waitForRecordedMedia } from "./ui-helpers.js";
import { expect, test } from "@playwright/test";
import { fakeMediaScript } from "./media-fixture.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(fakeMediaScript);
  await page.goto("/");
  await openRecordingSettings(page);
  await expect(page.locator("#statusText")).toHaveText("Ready");
  await page.locator("#countdownSelect").selectOption("0");
  await closeRecordingSettings(page);
});

test("source selection starts recording automatically and produces a playable export", async ({ page }) => {
  await expect(page.locator("#autoStartToggle")).toBeChecked();
  await expect(page.locator("#captureWarnings")).toContainText("Screen sharing is not active");
  await page.locator("#sourceButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await expect(page.locator("#captureWarnings")).toBeHidden();
  await expect(page.locator("#sourceButton")).toBeDisabled();
  await expect(page.locator("#pauseButton")).toBeEnabled();
  await waitForRecordedMedia(page);
  await page.locator("#stopButton").click();
  await expect(page.locator("#statusText")).toHaveText("Export ready");
  await expect(page.locator("#downloadLink")).toHaveAttribute("href", /^blob:/);
  await page.waitForFunction(() => document.getElementById("recordedVideo").duration > 0);
});

test("website recordings save automatically to the private shared library by default", async ({ page, browserName }) => {
  await expect(page.locator("#saveDestination")).toHaveValue("cloud");
  await page.locator("#recordingNameInput").fill("Shared library recording");
  await page.locator("#sourceButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await page.waitForTimeout(1200);
  await page.locator("#stopButton").click();
  await expect(page.locator("#uploadStatus")).toContainText("Saved privately");
  const saved = await page.evaluate(async () => ({
    recording: state.lastRecording,
    backup: await RecordingStore.get(state.recoveryId),
    bytes: state.lastBlob.size,
  }));
  expect(saved.recording.visibility).toBe("private");
  expect(saved.recording.shareUrl).toBeFalsy();
  expect(saved.backup.status).toBe("uploaded");
  const library = await page.request.get("/api/recordings").then(response => response.json());
  expect(library.recordings.some(recording => recording.filename === saved.recording.filename && recording.displayName === "Shared library recording")).toBe(true);
  const media = await page.request.get(`/api/recordings/${saved.recording.filename}/media`);
  expect(media.status()).toBe(200);
  // The server adds the missing duration to Firefox recordings, so their bytes change.
  if (browserName !== "firefox") expect((await media.body()).length).toBe(saved.bytes);
  else expect((await media.body()).length).toBeGreaterThan(0);
  await page.goto("/?view=recordings");
  await expect(page.locator("#recordingsDialog")).toBeVisible();
  await expect(page.locator("#recordingsList")).toContainText("Shared library recording");
});

test("disabled microphone warns without requiring another click to start", async ({ page }) => {
  const dialogs = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await page.locator("#micToggle").uncheck();
  await page.locator("#sourceButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await expect(page.locator("#captureWarnings")).toHaveText("Microphone is off. Your voice will not be recorded.");
  expect(dialogs).toEqual([]);
  await page.waitForTimeout(1200);
  await page.locator("#stopButton").click();
  await expect(page.locator("#statusText")).toHaveText("Export ready");
});

test("cancelled picker warns and can be retried", async ({ page }) => {
  await page.evaluate(() => {
    const original = navigator.mediaDevices.getDisplayMedia;
    navigator.mediaDevices.getDisplayMedia = async (...args) => {
      navigator.mediaDevices.getDisplayMedia = original;
      throw new DOMException("Permission denied", "NotAllowedError");
    };
  });
  await page.locator("#sourceButton").click();
  await expect(page.locator("#sourceButton")).toBeEnabled();
  await expect(page.locator("#stopButton")).toBeDisabled();
  await expect(page.locator("#captureWarnings")).toContainText("Screen sharing is not active");
  await page.locator("#sourceButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
});

test("microphone loss and stopped screen sharing show warnings", async ({ page, browserName }) => {
  test.skip(browserName === "firefox", "Firefox does not pass simulated track events to listeners; real device events work.");
  await page.locator("#sourceButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await page.evaluate(() => {
    const mic = state.micStream.getAudioTracks()[0];
    mic.stop();
    mic.dispatchEvent(new Event("ended"));
  });
  await expect(page.locator("#captureWarnings")).toContainText("Microphone is not active");
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const screen = state.displayStream.getVideoTracks()[0];
    screen.stop();
    screen.dispatchEvent(new Event("ended"));
  });
  await expect(page.locator("#statusText")).toHaveText("Export ready");
  await expect(page.locator("#captureWarnings")).toContainText("Screen sharing is not active");
});

test("screenshot selection stays ready without starting a video", async ({ page }) => {
  await page.locator("#captureMode").selectOption("screenshot");
  await page.locator("#sourceButton").click();
  await expect(page.locator("#screenshotButton")).toBeEnabled();
  await expect(page.locator("#captureWarnings")).toBeHidden();
  expect(await page.evaluate(() => Boolean(state.recorder))).toBe(false);
});

test("ending screen sharing during countdown prevents recording", async ({ page }) => {
  await openRecordingSettings(page);
  await expect(page.locator("#countdownSelect option[selected]")).toHaveAttribute("value", "4");
  await page.locator("#countdownSelect").selectOption("4");
  await closeRecordingSettings(page);
  await page.locator("#sourceButton").click();
  await expect(page.locator("#countdownOverlay")).toBeVisible();
  await expect(page.locator("#countdownOverlay")).toContainText("Recording starting in …");
  await expect(page.locator("#countdownOverlay output")).toHaveText("4");
  await page.evaluate(() => {
    const screen = state.displayStream.getVideoTracks()[0];
    screen.stop();
    screen.dispatchEvent(new Event("ended"));
  });
  await expect(page.locator("#sourceButton")).toBeEnabled();
  await expect(page.locator("#stopButton")).toBeDisabled();
  await expect(page.locator("#captureWarnings")).toContainText("Screen sharing is not active");
});

test("denied microphone access warns and leaves recording stopped", async ({ page }) => {
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("Microphone permission denied", "NotAllowedError");
    };
  });
  await page.locator("#sourceButton").click();
  await expect(page.locator("#statusText")).toHaveText("Permission was cancelled");
  await expect(page.locator("#captureWarnings")).toContainText("Microphone is not active. Check your microphone and browser permissions.");
  await expect(page.locator("#stopButton")).toBeDisabled();
  await expect(page.locator("#recordButton")).toBeEnabled();
});
