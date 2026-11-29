import { openRecordingSettings, closeRecordingSettings, openRecordingMenu, openResultActions } from "./ui-helpers.js";
import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, extname, resolve } from "node:path";

import { fakeMediaScript } from "./media-fixture.js";

test.beforeEach(async ({ page }) => {
  const list = await page.request.get("/api/recordings").then((r) => r.json());
  for (const r of list.recordings || [])
    await page.request.delete(`/api/recordings/${r.filename}`);

  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(
    /https:\/\/screenrecords\.example\.test\/.*\.(webm|mp4)$/,
    async (route) => {
      const filename = basename(new URL(route.request().url()).pathname);
      const filePath = resolve(".test-recordings", filename);
      if (!existsSync(filePath)) {
        await route.fulfill({ status: 404, body: "" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: extname(filePath) === ".mp4" ? "video/mp4" : "video/webm",
        body: readFileSync(filePath),
      });
    },
  );
  await page.addInitScript(fakeMediaScript);
  await page.goto("/");
  await page.locator("#saveDestination").selectOption("local");
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator("#statusText")).toHaveText("Ready");
  await page.locator("#autoStartToggle").uncheck();
  page.__recordedErrors = errors;
});

test.afterEach(async ({ page }) => {
  expect(page.__recordedErrors ?? []).toEqual([]);
});

test("records a cropped source with mic, camera overlay, pause, resume, and download", async ({
  page,
}) => {
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authEnabled: true,
        configured: true,
        authenticated: true,
        allowedDomain: "sternberg-consulting.com",
        user: {
          email: "tester@sternberg-consulting.com",
          name: "Test User",
        },
        transcriptionConfigured: true,
        canCreateTranscripts: true,
        canDownloadTranscripts: true,
      }),
    });
  });
  await page.reload();
  await page.locator("#saveDestination").selectOption("local");
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator("#statusText")).toHaveText("Ready");
  await page.locator("#autoStartToggle").uncheck();
  await expect(page.locator("#sourceButton")).toBeEnabled();
  await expect(page.locator("#recordButton")).toBeDisabled();
  await expect(page.locator("#micToggle")).toBeChecked();
  await page.locator("#recordingNameInput").fill("Client Demo 01");
  await openRecordingSettings(page);
  await expect(page.locator("#transcriptSettings")).toBeVisible();
  await page.locator("#transcriptAfterUploadToggle").setChecked(true);
  await expect(page.locator("#formatSelect")).toHaveValue(
    await expectedDefaultFormat(page),
  );
  await page.locator("#micDeviceSelect").selectOption("mic-studio");
  await page.locator("#cameraDeviceSelect").selectOption("camera-brio");
  await page.locator("#countdownSelect").selectOption("0");
  await page.locator("#frameRateSelect").selectOption("30");
  await page.locator("#bitrateSelect").selectOption("2500000");
  await page.locator("#cursorSelect").selectOption("always");
  await closeRecordingSettings(page);

  await page.locator("#sourceButton").click();
  await expect(page.locator("#recordButton")).toBeEnabled();
  await expect(page.locator("#cropAreaButton")).toBeEnabled();
  await expect(page.locator("#emptyState")).toBeHidden();
  const previewFrame = await page.locator("#previewFrame").boundingBox();
  expect(previewFrame).not.toBeNull();
  expect(previewFrame.width / previewFrame.height).toBeCloseTo(16 / 9, 1);

  await page.locator("#cropAreaButton").click();
  await expect(page.locator("#statusText")).toHaveText("Section selected");
  await expect(page.locator("#cropSelection")).toBeVisible();
  await expect(page.locator("#clearCropButton")).toBeEnabled();

  await page.locator("#micToggle").setChecked(false);
  await expect(page.locator("#statusText")).toHaveText("Microphone off");
  await page.locator("#micToggle").setChecked(true);
  await expect(page.locator("#statusText")).toHaveText("Microphone ready");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__screenRecorderTestState.userMediaCalls.filter(
            (constraints) => constraints.audio && !constraints.video,
          ).length,
      ),
    )
    .toBeGreaterThanOrEqual(1);
  await page.locator("#cameraToggle").setChecked(true);
  await expect(page.locator("#cameraPreview")).toBeVisible();
  await openRecordingSettings(page);
  await expect(page.locator("#cameraSettings")).toBeVisible();
  await page.locator("#cameraPositionSelect").selectOption("top-left");
  await page.locator("#cameraSizeRange").evaluate((input) => {
    input.value = "24";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("#cameraRoundnessRange").evaluate((input) => {
    input.value = "50";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("#cameraMirrorToggle").setChecked(true);
  await closeRecordingSettings(page);
  await expect(page.locator("#cameraBlurToggle")).toHaveCount(0);
  const cameraBeforeDrag = await page.locator("#cameraPreview").boundingBox();
  expect(cameraBeforeDrag).not.toBeNull();
  const cameraDragHandle = await page
    .locator("#cameraDragHandle")
    .boundingBox();
  expect(cameraDragHandle).not.toBeNull();
  const dragStart = {
    x: cameraDragHandle.x + cameraDragHandle.width / 2,
    y: cameraDragHandle.y + cameraDragHandle.height / 2,
  };
  await page.locator("#cameraDragHandle").dispatchEvent("mousedown", {
    button: 0,
    clientX: dragStart.x,
    clientY: dragStart.y,
  });
  await page.evaluate(
    ({ x, y }) => {
      window.dispatchEvent(
        new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y }),
      );
      window.dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true, clientX: x, clientY: y }),
      );
    },
    { x: dragStart.x + 180, y: dragStart.y + 120 },
  );
  const cameraAfterDrag = await page.locator("#cameraPreview").boundingBox();
  expect(cameraAfterDrag.x).not.toBeCloseTo(cameraBeforeDrag.x, 0);

  await page.locator("#recordButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await expect(page.locator("#pauseButton")).toBeEnabled();
  await expect(page.locator("#stopButton")).toBeEnabled();
  await expect(page.locator("#floatingRecorder")).toBeVisible();
  await expect(page.locator("#recordingFrame")).toBeVisible();
  await expect(page.locator("#sourceButton")).toBeDisabled();
  await page.waitForTimeout(1200);

  await page.locator("#floatingPauseButton").click();
  await expect(page.locator("#statusText")).toHaveText("Paused");
  await page.waitForTimeout(400);
  await page.locator("#floatingPauseButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await page.waitForTimeout(1200);

  await page.locator("#floatingStopButton").click();
  await expect(page.locator("#statusText")).toHaveText("Export ready", {
    timeout: 15000,
  });
  await expect(page.locator("#resultPanel")).toBeVisible();
  await expect(page.locator("#recordingFrame")).toBeHidden();
  await expect(page.locator("#recordedVideo")).toHaveAttribute("src", /^blob:/);
  await expect(page.locator("#downloadLink")).toHaveAttribute("href", /^blob:/);
  await expect(page.locator("#transcribeButton")).toBeEnabled();
  await expect(page.locator("#transcribeButton")).toContainText(
    "Save & Transcribe",
  );
  await expect(page.locator("#downloadLink")).toHaveAttribute(
    "download",
    /Client-Demo-01\.(webm|mp4)/,
  );
  await expect(page.locator("#resultMeta")).toContainText("896 x 504");

  const transcriptState = { ready: false, filename: "" };
  await page.route(/\/api\/recordings\/[^/]+\/transcript$/, async (route) => {
    const filename = getFilenameFromTranscriptPath(
      route.request().url(),
      "/transcript",
    );
    transcriptState.ready = true;
    transcriptState.filename = filename;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        filename,
        recording: addTranscriptMetadata({
          filename,
          displayName: "Client Demo 01",
          bytes: 1024,
          mediaUrl: `/api/recordings/${filename}/media`,
          shareUrl: null,
          createdAt: new Date().toISOString(),
          ownerName: "Local User",
        }),
      }),
    });
  });
  await page.route(
    /\/api\/recordings\/[^/]+\/transcript\.md$/,
    async (route) => {
      const filename = getFilenameFromTranscriptPath(
        route.request().url(),
        "/transcript.md",
      );
      await route.fulfill({
        status: 200,
        contentType: "text/markdown; charset=utf-8",
        headers: {
          "content-disposition": `attachment; filename="${filename}.transcript.md"`,
        },
        body: "# Client Demo 01\n\n## Transcript\n\nThis is a mocked transcript.",
      });
    },
  );
  await page.route(/\/api\/recordings(?:\?.*)?$/, async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }

    const response = await route.fetch();
    const result = await response.json();
    if (transcriptState.ready) {
      result.recordings = (result.recordings || []).map((recording) =>
        recording.filename === transcriptState.filename
          ? addTranscriptMetadata(recording)
          : recording,
      );
    }
    await route.fulfill({
      status: response.status(),
      contentType: "application/json",
      body: JSON.stringify(result),
    });
  });

  await expect(page.locator("#uploadButton")).toBeEnabled();
  await page.locator("#uploadButton").click();
  await expect(page.locator("#uploadStatus")).toContainText("Saved privately", {
    timeout: 15000,
  });
  await expect(page.locator("#transcriptStatus")).toContainText(
    "Transcript ready",
    {
      timeout: 15000,
    },
  );
  await openResultActions(page);
  await expect(page.locator("#transcriptDownloadLink")).toBeVisible();
  await expect(page.locator("#transcriptDownloadLink")).toHaveAttribute(
    "download",
    /recording-[a-zA-Z0-9_-]+\.(webm|mp4)\.transcript\.md/,
  );
  const transcriptDownloadPromise = page.waitForEvent("download");
  await page.locator("#transcriptDownloadLink").click();
  const transcriptDownload = await transcriptDownloadPromise;
  expect(transcriptDownload.suggestedFilename()).toMatch(
    /recording-[a-zA-Z0-9_-]+\.(webm|mp4)\.transcript\.md/,
  );
  await expect(page.locator("#shareBox")).toBeHidden();
  await page.locator("#resultShareButton").click();
  await page.locator("#createShareButton").click();
  await expect(page.locator("#createdShareLink")).toHaveValue(
    /\/s\/[a-zA-Z0-9_-]+/,
  );
  await page.locator('#shareDialog [aria-label="Close"]').click();
  await expect(page.locator("#shareBox")).toBeVisible();
  await expect(page.locator("#shareLinkInput")).toHaveValue(
    /http:\/\/127\.0\.0\.1:\d+\/s\/[a-zA-Z0-9_-]+/,
  );
  await expect(page.locator("#copyShareLinkButton")).toBeEnabled();
  await page.locator("#recordingsButton").click();
  await expect(page.locator("#recordingsDialog")).toBeVisible();
  await expect(page.locator("#recordingsStatus")).toContainText("1 saved");
  await expect(page.locator("#recordingsList")).toContainText("Client Demo 01");
  await expect(page.locator("#recordingsList")).toContainText(
    "Transcript ready",
  );
  await openRecordingMenu(page);
  await expect(
    page.locator('#recordingsList a[aria-label="Download transcript"]'),
  ).toBeVisible();
  await expect(page.locator(".recording-preview video")).toHaveAttribute(
    "src",
    /recording-[a-zA-Z0-9_-]+\.(webm|mp4)\/media#t=0\.1/,
  );
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toBe("Rename recording");
    expect(dialog.defaultValue()).toBe("Client Demo 01");
    await dialog.accept("Renamed Client Demo");
  });
  await openRecordingMenu(page);
  await page.locator('#recordingsList button[data-action="rename"]').click();
  await expect(page.locator("#recordingsStatus")).toContainText(
    'Renamed "Renamed Client Demo"',
  );
  await expect(page.locator("#recordingsList")).toContainText(
    "Renamed Client Demo",
  );
  await expect(page.locator("#recordingsList")).not.toContainText(
    "Client Demo 01",
  );
  await expect(page.locator(".recording-preview video")).toHaveAttribute(
    "src",
    /recording-[a-zA-Z0-9_-]+\.(webm|mp4)\/media#t=0\.1/,
  );
  await expect(
    page.locator('#recordingsList button[data-action="share"]'),
  ).toBeEnabled();
  await page.locator("#closeRecordingsButton").click();
  await expect(page.locator("#recordingsDialog")).toBeHidden();

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadLink").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/Client-Demo-01\.(webm|mp4)/);

  await page.locator("#recordingsButton").click();
  await expect(page.locator("#recordingsDialog")).toBeVisible();
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("Renamed Client Demo");
    await dialog.accept();
  });
  await openRecordingMenu(page);
  await page.locator('#recordingsList button[data-action="delete"]').click();
  await expect(page.locator("#recordingsStatus")).toContainText(
    "No saved recordings",
  );
  await expect(page.locator("#recordingsList")).not.toContainText(
    "Renamed Client Demo",
  );
  await page.locator("#closeRecordingsButton").click();
  await expect(page.locator("#recordingsDialog")).toBeHidden();

  await page.locator("#resetButton").click();
  await expect(page.locator("#statusText")).toHaveText("Ready");
  await expect(page.locator("#recordButton")).toBeDisabled();
  await expect(page.locator("#resultPanel")).toBeHidden();
});

test("supports full-source recording without mic or camera", async ({
  page,
}) => {
  await expect(page.locator("#transcriptSettings")).toBeHidden();
  await expect(page.locator("#transcribeButton")).toBeHidden();
  await openRecordingSettings(page);
  await page.locator("#countdownSelect").selectOption("0");
  await selectPreferredTestFormat(page, "webm");
  await closeRecordingSettings(page);
  await page.locator("#micToggle").setChecked(false);
  await expect(page.locator("#statusText")).toHaveText("Microphone off");
  await page.locator("#sourceButton").click();
  await expect(page.locator("#recordButton")).toBeEnabled();
  page.on("dialog", async dialog => { await dialog.dismiss(); throw new Error("Unexpected blocking microphone dialog"); });
  await page.locator("#recordButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await expect(page.locator("#recordingFrame")).toBeVisible();
  await page.waitForTimeout(1200);
  await page.locator("#stopButton").click();
  await expect(page.locator("#statusText")).toHaveText("Export ready", {
    timeout: 15000,
  });
  await expect(page.locator("#recordingFrame")).toBeHidden();
  await expect(page.locator("#resultMeta")).toContainText("1280 x 720");
  const selectedFormat = await page.locator("#formatSelect").inputValue();
  await expect(page.locator("#downloadLink")).toHaveAttribute(
    "download",
    new RegExp(`\\.${selectedFormat}$`),
  );
});

test("microphone-off warning stays visible while manual recording starts", async ({page}) => {
  await openRecordingSettings(page);
  await page.locator("#countdownSelect").selectOption("0");
  await closeRecordingSettings(page);
  await page.locator("#micToggle").uncheck();
  await page.locator("#sourceButton").click();
  await expect(page.locator("#recordButton")).toBeEnabled();
  await page.locator("#recordButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await expect(page.locator("#captureWarnings")).toContainText("Your voice will not be recorded");
  await page.waitForTimeout(1200);
  await page.locator("#stopButton").click();
  await expect(page.locator("#statusText")).toHaveText("Export ready");
});

async function expectedDefaultFormat(page) {
 return page.evaluate(()=>/Safari/.test(navigator.userAgent)&&!/Chrome|Chromium|Edg/.test(navigator.userAgent)&&MediaRecorder.isTypeSupported("video/mp4")?"mp4":"webm");
}

async function selectPreferredTestFormat(page, format) {
  const isSupported = await page.evaluate(
    (value) =>
      value === "webm"
        ? MediaRecorder.isTypeSupported("video/webm")
        : MediaRecorder.isTypeSupported("video/mp4"),
    format,
  );
  if (isSupported) {
    await page.locator("#formatSelect").selectOption(format);
  }
}

function getFilenameFromTranscriptPath(url, suffix) {
  const pathname = new URL(url).pathname;
  const encoded = pathname
    .replace(/^\/api\/recordings\//, "")
    .slice(0, -suffix.length);
  return decodeURIComponent(encoded);
}

function addTranscriptMetadata(recording) {
  return {
    ...recording,
    transcript: {
      status: "ready",
      provider: "deepgram",
      model: "nova-3",
      filename: `${recording.filename}.transcript.md`,
      bytes: 58,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      duration: 3,
      error: "",
      downloadUrl: `/api/recordings/${encodeURIComponent(recording.filename)}/transcript.md`,
    },
  };
}
