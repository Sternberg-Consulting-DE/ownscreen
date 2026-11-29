import { expect } from "@playwright/test";

// Settings is its own page view: open it, change values, then return to the
// recorder with closeRecordingSettings before using the preview or Start.
export async function openRecordingSettings(page) {
  if (await page.locator("#settingsView").isVisible()) return;
  await page.locator("#settingsButton").click();
  await page.locator("#settingsView").waitFor();
}

export async function closeRecordingSettings(page) {
  if (await page.locator("#settingsView").isVisible()) await page.locator("#settingsBackButton").click();
  await page.locator("#homeView").waitFor();
}

export async function openRecordingBackup(page) {
  const notice = page.locator("#recoveryNotice");
  if (await notice.evaluate((node) => node.tagName === "DETAILS" && !node.open))
    await notice.locator(":scope > summary").click();
}

export async function waitForRecordedMedia(page) {
  let bytes;
  await expect.poll(async () => {
    const recording = await page.evaluate(() => RecordingStore.get(state.recoveryId));
    bytes = recording?.bytes ?? 0;
    return recording?.durationMs >= 1100 ? bytes : 0;
  }, { timeout: 15000 }).toBeGreaterThanOrEqual(1024);
  return bytes;
}

export async function openResultActions(page) {
  const tools = page.locator("#resultTools");
  if (await tools.count() && !(await tools.evaluate((node) => node.open)))
    await tools.locator(":scope > summary").click();
}

// Library cards keep everything but Share in a More menu.
export async function openRecordingMenu(page, filename) {
  const card = filename ? page.locator(`#recordingsList .recording-item[data-filename="${filename}"]`) : page.locator("#recordingsList .recording-item").first();
  const menu = card.locator(".recording-more");
  if (!(await menu.evaluate((node) => node.open))) await menu.locator(":scope > summary").click();
}
