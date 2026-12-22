import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";

const promptPath = fileURLToPath(new URL("../chrome-extension/meeting-prompt.js", import.meta.url));
// Teams has no meeting address, so only the microphone tells a call started.
const teams = "https://teams.microsoft.com/v2/";
const text = { title: "Record this meeting?", body: "OwnScreen detected a meeting.", audio: "Audio only", video: "Screen and audio", later: "Not now",
  more: "More options", never: "Don't remind me again", neverHint: "You can switch it back on in the OwnScreen settings under “Meetings”.",
  hint: "Pick this tab in the next Chrome dialog." };

// The notice lives in a closed shadow root. Only the test opens it, so the
// locators can reach inside.
async function open(page, url = teams, { clock = false } = {}) {
  await page.route(/^https:\/\/(teams\.microsoft\.com|meet\.google\.com|app\.zoom\.us)\//, route => route.fulfill({ contentType: "text/html",
    body: `<!doctype html><html><head><title>Meeting fixture</title></head><body><input id="page" aria-label="Your name"></body></html>` }));
  if (clock) await page.clock.install();
  await page.addInitScript(text => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (options) { return attach.call(this, { ...options, mode: "open" }); };
    window.sent = [];
    window.answer = { prompt: true, text };
    window.chrome = { runtime: { sendMessage: async message => { window.sent.push(message); return message.type === "MEETING_DETECTED" ? window.answer : {}; } } };
  }, text);
  await page.goto(url);
  await page.addScriptTag({ path: promptPath });
}
const microphone = page => page.evaluate(() => window.postMessage({ ownscreenMeeting: "microphone" }, location.origin));
const sent = page => page.evaluate(() => window.sent.map(({ type, audioOnly }) => audioOnly === undefined ? type : `${type}:${audioOnly}`));
const notice = page => page.getByRole("dialog", { name: text.title });

test("a starting call shows one small notice at the top centre without taking the focus", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await open(page);
  await page.locator("#page").focus();
  await microphone(page);
  await expect(notice(page)).toBeVisible();
  await expect(notice(page)).toContainText(text.body);
  // The OwnScreen icon, not a plain dot, tells whose question this is.
  await expect(notice(page).locator(".logo svg circle")).toHaveCount(2);
  for (const label of [text.audio, text.video, text.later, text.more]) await expect(notice(page).getByRole("button", { name: label })).toBeVisible();
  await notice(page).evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
  const box = await notice(page).boundingBox();
  expect(Math.abs(box.x + box.width / 2 - 600)).toBeLessThan(2);
  expect(box.y).toBeLessThan(40);
  // As small as Notion's notice: one slim row, icons instead of words.
  expect(box.height).toBeLessThan(60);
  expect(box.width).toBeLessThan(480);
  for (const label of [text.audio, text.video]) await expect(notice(page).getByRole("button", { name: label })).toHaveText("");
  // Someone typing their name for the call keeps typing.
  await expect(page.locator("#page")).toBeFocused();
  // Once per page load: a second microphone does not ask again.
  await notice(page).getByRole("button", { name: text.later }).click();
  await microphone(page);
  await page.waitForTimeout(100);
  await expect(notice(page)).toHaveCount(0);
  expect(await sent(page)).toEqual(["MEETING_DETECTED"]);
});

test("audio only and screen and audio start the matching recording", async ({ page }) => {
  await open(page);
  await microphone(page);
  await notice(page).getByRole("button", { name: text.video }).click();
  await expect(notice(page)).toHaveCount(0);
  expect(await sent(page)).toEqual(["MEETING_DETECTED", "START_MEETING_RECORDING:false"]);
});

test("a Google Meet room is recognised by its address, also after moving there inside the page", async ({ page }) => {
  await open(page, "https://meet.google.com/abc-defg-hij");
  await expect(notice(page)).toBeVisible();
  await notice(page).getByRole("button", { name: text.audio }).click();
  expect(await sent(page)).toEqual(["MEETING_DETECTED", "START_MEETING_RECORDING:true"]);

  const landing = await page.context().newPage();
  await open(landing, "https://meet.google.com/landing");
  await landing.waitForTimeout(1500);
  await expect(notice(landing)).toHaveCount(0);
  await landing.evaluate(() => history.pushState({}, "", "/xyz-abcd-efg"));
  await expect(notice(landing)).toBeVisible({ timeout: 3000 });
});

test("a Zoom meeting in the browser is recognised by its address", async ({ page }) => {
  await open(page, "https://app.zoom.us/wc/123456789/join");
  await expect(notice(page)).toBeVisible();
});

test("Escape closes the notice", async ({ page }) => {
  await open(page);
  await microphone(page);
  await notice(page).getByRole("button", { name: text.audio }).focus();
  await page.keyboard.press("Escape");
  await expect(notice(page)).toHaveCount(0);
  expect(await sent(page)).toEqual(["MEETING_DETECTED"]);
});

test("more options hold the hint and switch detection off through the worker", async ({ page }) => {
  await open(page);
  await microphone(page);
  const more = notice(page).getByRole("button", { name: text.more });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(notice(page).getByRole("button", { name: text.never })).toBeHidden();
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(notice(page)).toContainText(text.hint);
  await expect(notice(page)).toContainText(text.neverHint);
  // Escape first closes the open menu, then the notice.
  await page.keyboard.press("Escape");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(notice(page)).toBeVisible();
  await more.click();
  await notice(page).getByRole("button", { name: text.never }).click();
  await expect(notice(page)).toHaveCount(0);
  expect(await sent(page)).toEqual(["MEETING_DETECTED", "MEETING_NEVER_REMIND"]);
});

test("the notice closes by itself after 30 seconds, but not while the pointer rests on it", async ({ page }) => {
  await open(page, teams, { clock: true });
  await microphone(page);
  await expect(notice(page)).toBeVisible();
  await notice(page).hover();
  await page.clock.runFor(60_000);
  await expect(notice(page)).toBeVisible();
  await page.mouse.move(5, 700);
  await page.clock.runFor(29_000);
  await expect(notice(page)).toBeVisible();
  await page.clock.runFor(2_000);
  await expect(notice(page)).toHaveCount(0);
  expect(await sent(page)).toEqual(["MEETING_DETECTED"]);
});

test("a click the user did not make starts nothing", async ({ page }) => {
  await open(page);
  await microphone(page);
  await expect(notice(page)).toBeVisible();
  await page.evaluate(() => document.querySelector("body ~ div, html > div").shadowRoot.querySelector("button").click());
  await expect(notice(page)).toBeVisible();
  expect(await sent(page)).toEqual(["MEETING_DETECTED"]);
});

test("no notice while the worker says not to ask", async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.answer = { prompt: false }; });
  await microphone(page);
  await page.waitForTimeout(100);
  await expect(notice(page)).toHaveCount(0);
});

test("the notice follows dark mode and skips its animation for reduced motion", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await open(page);
  await microphone(page);
  const card = notice(page);
  await expect(card).toBeVisible();
  const look = await card.evaluate(element => { const style = getComputedStyle(element); return { background: style.backgroundColor, animation: style.animationName }; });
  const [r, g, b] = look.background.match(/\d+/g).map(Number);
  expect(r + g + b).toBeLessThan(200);
  expect(look.animation).toBe("none");
});

test("in a narrow window the notice fits and every button stays reachable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await open(page);
  await microphone(page);
  const card = notice(page);
  await expect(card).toBeVisible();
  await card.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
  const box = await card.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  for (const label of [text.audio, text.video, text.later, text.more]) {
    const at = await card.getByRole("button", { name: label }).boundingBox();
    // The close button sits on the corner, like on the control bar.
    expect(at.x).toBeGreaterThanOrEqual(0);
    expect(at.x + at.width).toBeLessThanOrEqual(320);
  }
  await card.getByRole("button", { name: text.later }).click();
  await expect(card).toHaveCount(0);
});

test("Desktop automatic start waits for visible in-call controls in the same room", async ({page})=>{
  await open(page,"https://meet.google.com/abc-defg-hij",{clock:true});
  await page.evaluate(()=>{
    window.ownscreenReplies=[];
    window.chrome.runtime.sendMessage=async message=>{
      window.ownscreenReplies.push(message.type);
      return {watch:true,confirmed:true};
    };
    history.pushState({}, "", "/xyz-abcd-efg");
    document.body.insertAdjacentHTML("beforeend",'<button aria-label="Leave call" hidden>Leave</button><button aria-label="Show everyone">People</button>');
  });
  await page.evaluate(()=>window.__ownscreenMeetingPrompt.close());
  await page.addScriptTag({content:"delete window.__ownscreenMeetingPrompt"});
  await page.addScriptTag({path:promptPath});
  await page.clock.runFor(4000);
  expect(await page.evaluate(()=>window.ownscreenReplies)).toEqual(["MEETING_DETECTED"]);
  await page.evaluate(()=>document.querySelector("button[hidden]").hidden=false);
  await page.clock.runFor(1000);
  expect(await page.evaluate(()=>window.ownscreenReplies)).toEqual(["MEETING_DETECTED"]);
  await page.clock.runFor(5000);
  expect(await page.evaluate(()=>window.ownscreenReplies)).toEqual(["MEETING_DETECTED","MEETING_CONFIRMED"]);
});
