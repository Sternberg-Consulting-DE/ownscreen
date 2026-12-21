import { test, expect } from "@playwright/test";
import { popup } from "./extension-popup-fixture.js";
for (const mode of ["tab", "visible", "fullpage"]) {
  test("Desktop prepares " + mode + " in the selected tab without starting", async ({ page }) => {
    await popup(page, {
      status: "idle",
      recordingId: null,
      captureSettings: { source: "screen", microphone: true, systemAudio: true },
    });
    await page.evaluate(mode => {
      window.chrome.runtime.sendNativeMessage = async (_host, data) => {
        window.claim = data;
        return { ok: true, mode };
      };
    }, mode);
    await page.click("#settingsButton");
    await page.click("#desktopCapture");
    await expect(page.locator("#settingsPanel")).toBeHidden();
    expect(await page.evaluate(() => window.claim)).toEqual({ type: "capture.claim" });
    const action = mode === "tab" ? "START_RECORDING" : "CAPTURE_SCREENSHOT";
    const sent = () =>
      page.evaluate(type => window.__extensionMessages.find(m => m.type === type), action);
    expect(await sent()).toBeUndefined();
    const target = page.locator(mode === "tab" ? "#startButton" : '[data-capture="' + mode + '"]');
    if (mode === "tab")
      await expect(page.locator('input[name="source"][value="tab"]')).toBeChecked();
    else await expect(target).toBeFocused();
    await target.click();
    await expect.poll(sent).toBeTruthy();
    if (mode === "tab") expect((await sent()).options.source).toBe("tab");
    else expect((await sent()).options.mode).toBe(mode);
  });
}

test("Denied helper permission leaves browser capture untouched", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, permissionGranted: false });
  await page.click("#settingsButton");
  await page.click("#desktopCapture");
  await expect(page.locator("#settingsPanel [role=status]")).toContainText(/Helper|helper/);
  expect(
    await page.evaluate(() =>
      window.__extensionMessages.some(m =>
        ["START_RECORDING", "CAPTURE_SCREENSHOT"].includes(m.type),
      ),
    ),
  ).toBe(false);
});
