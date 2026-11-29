import { test, expect } from "@playwright/test";
import { fakeMediaScript } from "./media-fixture.js";
import { openRecordingSettings, closeRecordingSettings, waitForRecordedMedia } from "./ui-helpers.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(fakeMediaScript);
  await page.goto("/");
  await expect(page.locator("#statusText")).toHaveText("Ready");
});

test("basic setup stays focused and an available backup sits above the preview without covering it", async ({ page }) => {
  await expect(page.locator("#formatSelect")).toBeHidden();
  await expect(page.locator("#sourceButton")).toBeVisible();
  await expect(page.locator("#micToggle")).toBeVisible();
  await page.evaluate(async () => {
    const session = await RecordingStore.begin({
      owner: "local@localhost",
      name: "Earlier recording",
      mimeType: "video/webm",
    });
    await RecordingStore.append(session.id, new Blob(["unsaved backup"]));
  });
  await page.reload();
  await expect(page.locator("#recoveryNotice")).toBeVisible();
  await expect(page.locator("#recoverButton")).toBeVisible();
  for (const [width, height] of [[1366, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    const backup = await page.locator("#recoveryNotice").boundingBox();
    const preview = await page.locator("#previewFrame").boundingBox();
    expect(backup.y + backup.height).toBeLessThanOrEqual(preview.y + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `test-results/clean-ready-${width}.png`, fullPage: true });
  }
});

test("saved recording keeps Share in view beside the video on desktop and above it on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openRecordingSettings(page);
  await page.locator("#countdownSelect").selectOption("0");
  await closeRecordingSettings(page);
  await page.locator("#saveDestination").selectOption("local");
  await page.locator("#recordingNameInput").fill("Website walkthrough");
  await page.locator("#sourceButton").click();
  await expect(page.locator("#statusText")).toHaveText("Recording");
  await waitForRecordedMedia(page);
  await page.locator("#stopButton").click();
  await expect(page.locator("#statusText")).toHaveText("Export ready");
  await expect(page.locator("body")).toHaveClass(/has-result/);
  await expect(page.locator(".settings-panel")).toBeHidden();
  await expect(page.locator(".preview-shell")).toBeHidden();
  await expect(page.locator("#resultTitle")).toHaveText("Website walkthrough");
  await expect(page.locator("#resultShareButton")).toBeVisible();
  await expect(page.locator("#resultShareButton")).toBeDisabled();
  await page.locator("#uploadButton").click();
  await expect(page.locator("#uploadStatus")).toContainText("Saved privately");
  await expect(page.locator("#uploadButton")).toHaveText("Saved online");
  await expect(page.locator("#uploadButton")).toBeDisabled();
  await expect(page.locator("#resultShareButton")).toBeEnabled();
  await expect.poll(() => page.locator("#recordedVideo").evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  await page.locator("#recordedVideo").evaluate(video => { video.currentTime = 0.5; });
  for (const [width, height] of [[1366, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    const share = await page.locator("#resultShareButton").boundingBox();
    const video = await page.locator("#recordedVideo").boundingBox();
    // Desktop: the result panel sits beside the player; mobile: above it.
    if (width > 900) expect(share.x).toBeGreaterThanOrEqual(video.x + video.width);
    else expect(share.y + share.height).toBeLessThanOrEqual(video.y);
    expect(share.y + share.height).toBeLessThan(height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `test-results/clean-saved-${width}.png`, fullPage: true });
  }
});
