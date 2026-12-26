import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

async function setup(t, platform = "Win32") {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(platform => {
    Object.defineProperty(navigator, "platform", { value: platform });
    window.actions = [];
    window.__TAURI__ = {
      core: {
        Channel: class {
          constructor() {
            window.ended = this;
          }
        },
        invoke: async (cmd, data) => {
          if (cmd === "sources")
            return [
              { id: "display-1", name: "Display" },
              { id: "window-2", name: "Meeting" },
              { id: "portal", name: "Portal" },
            ];
          if (cmd === "compact_controls") {
            window.actions.push(data.action);
            if (window.delay && data.action === "collapse")
              return new Promise(resolve => (window.release = () => resolve(true)));
            if (window.fail === data.action) throw Error("Unavailable");
            return platform !== "Wayland";
          }
          if (["start", "pause", "resume", "stop"].includes(cmd)) window.actions.push(cmd);
          if (cmd === "pause") return 2300;
          if (cmd === "stop") return "meeting.mp4";
          return false;
        },
      },
    };
  }, platform);
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.selectOption("#source", "display-1");
  return page;
}
test("Compact controls preserve the recording, timer and pause on display changes", async t => {
  const page = await setup(t);
  assert.ok(await page.isVisible("#captureNotice"));
  await page.locator("#dock").getByText("Window", { exact: true }).click();
  await page.selectOption("#source", "window-2");
  assert.ok(await page.isHidden("#captureNotice"));
  await page.click("#record");
  await page.fill("#liveName", "Test");
  await page.press("#liveName", "Enter");
  await page.click("#compact");
  await page.setViewportSize({ width: 420, height: 116 });
  await page.click("#moveControls");
  await page.click("#pause");
  assert.equal(await page.textContent("#compactTimer"), "00:02");
  assert.ok(await page.isVisible("#record"));
  assert.ok(await page.isHidden("#discard"));
  await page.evaluate(() => {
    document.getElementById("muteDevice").hidden = false;
  });
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollHeight <= innerHeight &&
        document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  if (process.env.OWNSCREEN_TEST_PREVIEW)
    await page.screenshot({ path: process.env.OWNSCREEN_TEST_PREVIEW });
  await page.keyboard.press("Escape");
  await page.waitForSelector("#liveName");
  assert.equal(await page.inputValue("#liveName"), "Test");
  await page.setViewportSize({ width: 520, height: 550 });
  await page.click("#pause");
  await page.click("#compact");
  await page.click("#record");
  await page.waitForSelector("body:not(.compact)");
  assert.deepEqual(await page.evaluate(() => window.actions), [
    "start",
    "collapse",
    "move",
    "pause",
    "restore",
    "resume",
    "collapse",
    "restore",
    "stop",
  ]);
});
test("Source loss during a delayed collapse restores Studio without restarting", async t => {
  const page = await setup(t, "MacIntel");
  assert.ok(await page.isHidden("#captureNotice"));
  await page.click("#record");
  await page.evaluate(() => (window.delay = true));
  await page.click("#compact");
  await page.evaluate(() => window.ended.onmessage("closed"));
  await page.waitForFunction(() => window.actions.includes("stop"));
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => window.actions.includes("restore"));
  assert.deepEqual(await page.evaluate(() => window.actions), [
    "start",
    "collapse",
    "stop",
    "restore",
  ]);
  assert.ok(await page.isVisible("#browse"));
});
test("Unsupported positioning and failed collapse leave stop and restore available", async t => {
  const page = await setup(t, "Wayland");
  await page.selectOption("#source", "portal");
  assert.ok(await page.isVisible("#captureNotice"));
  await page.click("#record");
  await page.evaluate(() => (window.fail = "collapse"));
  await page.click("#compact");
  assert.match(await page.textContent("#status"), /Unavailable/);
  assert.ok(await page.isVisible("#liveName"));
  await page.evaluate(() => (window.fail = null));
  await page.click("#compact");
  assert.ok(await page.isHidden("#moveControls"));
  await page.click("#compact");
  await page.click("#record");
  assert.deepEqual(await page.evaluate(() => window.actions), [
    "start",
    "collapse",
    "collapse",
    "restore",
    "stop",
  ]);
});

test("Automatic compact mode is opt-in, persists and respects manual restore on resume", async t => {
  const page = await setup(t);
  await page.click("#settingsButton");
  assert.equal(await page.isChecked("#autoCompact"), false);
  await page.check("#autoCompact");
  await page.reload();
  await page.locator("#dock").getByText("Window", { exact: true }).click();
  await page.selectOption("#source", "window-2");
  assert.deepEqual(await page.evaluate(() => window.actions), []);
  await page.click("#record");
  await page.waitForSelector("body.compact");
  await page.click("#compact");
  await page.click("#pause");
  await page.click("#pause");
  await page.click("#record");
  assert.deepEqual(await page.evaluate(() => window.actions), [
    "start",
    "collapse",
    "restore",
    "pause",
    "resume",
    "stop",
  ]);
});
test("A restore error can be retried after the capture closes", async t => {
  const page = await setup(t);
  await page.click("#record");
  await page.click("#compact");
  await page.evaluate(() => (window.fail = "restore"));
  await page.click("#record");
  await page.waitForSelector("#compact");
  await page.evaluate(() => (window.fail = null));
  await page.click("#compact");
  await page.waitForSelector("body:not(.compact)");
  assert.deepEqual(await page.evaluate(() => window.actions), [
    "start",
    "collapse",
    "restore",
    "stop",
    "restore",
  ]);
});
