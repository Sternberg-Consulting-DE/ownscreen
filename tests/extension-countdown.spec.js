import { test, expect } from "@playwright/test";
import { removeRecordingCountdown, renderRecordingCountdown } from "../chrome-extension/recording-countdown.js";

const hostSelector = "[data-ownscreen-recording-countdown]";
const fixture = "http://recording-countdown.test";

test("recording countdown is visible and centered even with strict page styles", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await page.setViewportSize({ width: 800, height: 600 });
  await page.route(fixture + "/", route => route.fulfill({
    contentType: "text/html",
    headers: { "Content-Security-Policy": "style-src 'none'; script-src 'none'" },
    body: "<!doctype html><html lang='en'><body><button>Page button</button></body></html>",
  }));
  await page.goto(fixture + "/");
  await page.clock.install();
  await page.evaluate(renderRecordingCountdown, { token: "fixture", seconds: 3 });
  const count = page.locator(`${hostSelector} output`);
  await expect(count).toBeVisible();
  await expect(count).toHaveText("3");
  const caption = page.locator(`${hostSelector} p`);
  await expect(caption).toBeVisible();
  await expect(caption).toHaveText("Recording starting in …");
  const captionBounds = await caption.boundingBox();
  expect(captionBounds.y + captionBounds.height).toBeLessThanOrEqual((await count.boundingBox()).y + 1);
  const bounds = await count.boundingBox();
  expect(bounds.height).toBeGreaterThan(150);
  expect(bounds.x + bounds.width / 2).toBeCloseTo(400, 0);
  expect(Math.abs(bounds.y + bounds.height / 2 - 300)).toBeLessThan(60);
  await page.getByRole("button", { name: "Page button" }).click();
  await page.clock.fastForward(1040);
  await expect(count).toHaveText("2");
  await page.evaluate(removeRecordingCountdown, "fixture");
  await expect(page.locator(hostSelector)).toHaveCount(0);
});

test("the recording countdown accepts the four second default", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await page.goto("about:blank");
  expect(await page.evaluate(renderRecordingCountdown, { token: "four", seconds: 4 })).toBeGreaterThan(0);
  await expect(page.locator(`${hostSelector} output`)).toHaveText("4");
});
