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
async function prepare(t) {
  const page = await setup(t);
  await page.click("#settingsButton");
  assert.equal(await page.isChecked("#warnAudio"), false);
  await page.check("#warnAudio");
  await page.click("#closeSettings");
  await page.reload();
  await page.selectOption("#source", "display-1");
  return page;
}
test("Audio reminder supports Escape, shortcuts and countdown with both sources enabled", async t => {
  const p = await prepare(t);
  await p.click("#timing summary");
  await p.selectOption("#countdown", "3");
  await p.click("#record");
  assert.match(await p.innerText("#soundTitle"), /silent/);
  await p.keyboard.press("Escape");
  assert.ok(await p.isHidden("#soundCheck"));
  await p.evaluate(() => window.dispatchEvent(new Event("ownscreen-toggle")));
  await p.click("#soundCancel");
  assert.deepEqual(await p.evaluate(() => window.actions), []);
  await p.click("#record");
  await p.click("#soundEnable");
  assert.ok(await p.isChecked("#mic"));
  assert.ok(await p.isChecked("#audio"));
  assert.equal(await p.innerText("#record"), "Cancel countdown");
  await p.click("#record");
  assert.deepEqual(await p.evaluate(() => window.actions), []);
});
test("System audio reminder can be bypassed once and microphone warning can enable voice", async t => {
  const p = await prepare(t);
  await p.check("#mic");
  await p.click("#record");
  assert.match(await p.innerText("#soundTitle"), /system audio/);
  await p.click("#soundContinue");
  await p.waitForSelector("body.live");
  assert.equal(await p.isChecked("#audio"), false);
  await p.click("#record");
  await p.uncheck("#mic");
  await p.check("#audio");
  await p.click("#record");
  assert.match(await p.innerText("#soundTitle"), /microphone/);
  await p.click("#soundEnable");
  await p.waitForSelector("body.live");
  await p.click("#record");
  await p.click("#record");
  await p.waitForSelector("body.live");
  assert.deepEqual(await p.evaluate(() => window.actions), [
    "start",
    "stop",
    "start",
    "stop",
    "start",
  ]);
});
test("Camera checks only voice and cannot silently open the device", async t => {
  const p = await prepare(t);
  await p.selectOption("#captureMode", "camera");
  await p.uncheck("#cameraMic");
  await p.click("#record");
  assert.equal(await p.innerText("#soundEnable"), "Enable microphone");
  await p.click("#soundCancel");
  assert.equal(await p.isChecked("#cameraMic"), false);
  assert.deepEqual(await p.evaluate(() => window.actions), []);
});
