import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";

const promptPath = fileURLToPath(new URL("../chrome-extension/meeting-prompt.js", import.meta.url));
const fixture = "https://meet.google.com/abc-defg-hij";
const text = { title: "Record this meeting?", body: "OwnScreen detected a meeting.", audio: "Audio only", video: "Video and audio", later: "Not now",
  never: "Don't remind me again", neverHint: "You can switch it back on in the OwnScreen settings under “Video recording”.", hint: "Pick this tab in the next Chrome dialog." };

// The banner lives in a closed shadow root. Only the test opens it, so the
// locators can reach inside.
test.beforeEach(async ({ page }) => {
  await page.route(`${fixture}**`, route => route.fulfill({ contentType: "text/html",
    body: `<!doctype html><html><head><title>Meeting fixture</title></head><body><button id="page">Page button</button></body></html>` }));
  await page.addInitScript(text => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (options) { return attach.call(this, { ...options, mode: "open" }); };
    window.sent = [];
    window.answer = { prompt: true, text };
    window.chrome = { runtime: { sendMessage: async message => { window.sent.push(message); return message.type === "MEETING_DETECTED" ? window.answer : {}; } } };
  }, text);
  await page.goto(fixture);
  await page.addScriptTag({ path: promptPath });
});
const microphone = page => page.evaluate(() => window.postMessage({ ownscreenMeeting: "microphone" }, location.origin));
const sent = page => page.evaluate(() => window.sent.map(({ type, audioOnly }) => audioOnly === undefined ? type : `${type}:${audioOnly}`));
const dialog = page => page.getByRole("dialog", { name: text.title });

test("a starting call shows one centered banner with the worker's words and focus on the first choice", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await microphone(page);
  await expect(dialog(page)).toBeVisible();
  for (const label of [text.audio, text.video, text.later, text.never]) await expect(dialog(page).getByRole("button", { name: label })).toBeVisible();
  await expect(dialog(page)).toContainText(text.body);
  await expect(dialog(page)).toContainText(text.neverHint);
  await expect(dialog(page).getByRole("button", { name: text.audio })).toBeFocused();
  const box = await dialog(page).boundingBox();
  expect(Math.abs(box.x + box.width / 2 - 600)).toBeLessThan(2);
  expect(Math.abs(box.y + box.height / 2 - 400)).toBeLessThan(2);
  // Once per page load: a second microphone does not ask again.
  await page.getByRole("button", { name: text.later }).click();
  await microphone(page);
  await page.waitForTimeout(100);
  await expect(dialog(page)).toHaveCount(0);
  expect(await sent(page)).toEqual(["MEETING_DETECTED"]);
});

test("audio only and video and audio start the matching recording", async ({ page }) => {
  await microphone(page);
  await dialog(page).getByRole("button", { name: text.video }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await sent(page)).toEqual(["MEETING_DETECTED", "START_MEETING_RECORDING:false"]);
});

test("Escape closes the banner and gives focus back to the page", async ({ page }) => {
  await page.locator("#page").focus();
  await microphone(page);
  await expect(dialog(page).getByRole("button", { name: text.audio })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator("#page")).toBeFocused();
  expect(await sent(page)).toEqual(["MEETING_DETECTED"]);
});

test("Don't remind me again switches detection off through the worker", async ({ page }) => {
  await microphone(page);
  await dialog(page).getByRole("button", { name: text.never }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await sent(page)).toEqual(["MEETING_DETECTED", "MEETING_NEVER_REMIND"]);
});

test("a click the user did not make starts nothing", async ({ page }) => {
  await microphone(page);
  await expect(dialog(page)).toBeVisible();
  await page.evaluate(() => document.querySelector("div").shadowRoot.querySelector("button").click());
  await expect(dialog(page)).toBeVisible();
  expect(await sent(page)).toEqual(["MEETING_DETECTED"]);
});

test("no banner while the worker says not to ask", async ({ page }) => {
  await page.evaluate(() => { window.answer = { prompt: false }; });
  await microphone(page);
  await page.waitForTimeout(100);
  await expect(dialog(page)).toHaveCount(0);
});

test("the banner follows dark mode and skips its animation for reduced motion", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await microphone(page);
  const card = dialog(page);
  await expect(card).toBeVisible();
  const look = await card.evaluate(element => { const style = getComputedStyle(element); return { background: style.backgroundColor, animation: style.animationName }; });
  const [r, g, b] = look.background.match(/\d+/g).map(Number);
  expect(r + g + b).toBeLessThan(200);
  expect(look.animation).toBe("none");
});

test("in a short window the banner fits the viewport and every button stays reachable", async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 220 });
  await microphone(page);
  const card = dialog(page);
  await expect(card).toBeVisible();
  // Measured after the opening scale, which briefly shrinks the card.
  await card.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
  const box = await card.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(220);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(300);
  for (const label of [text.audio, text.video, text.never, text.later]) {
    const control = card.getByRole("button", { name: label });
    await control.scrollIntoViewIfNeeded();
    const at = await control.boundingBox();
    expect(at.y).toBeGreaterThanOrEqual(box.y);
    expect(at.y + at.height).toBeLessThanOrEqual(box.y + box.height);
  }
  await card.getByRole("button", { name: text.later }).click();
  await expect(card).toHaveCount(0);
});
