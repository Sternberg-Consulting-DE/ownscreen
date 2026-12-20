import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

test("Desktop studio passes explicit selections to native capture and recovers from denial", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        Channel: class {
          constructor() {
            window.channel = this;
          }
        },
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "active") return false;
          if (cmd === "sources") return [{ id: "window-1-42", name: "Meeting <window>" }];
          if (cmd === "start" && window.calls.filter(c => c.cmd === "start").length === 1)
            throw Error("Denied");
          if (cmd === "stop") return "Movies/OwnScreen/test.mp4";
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.waitForFunction(() => document.querySelector("#source").options.length === 2);
  assert.equal(await page.isDisabled("#record"), true);
  await page.selectOption("#source", "window-1-42");
  await page.selectOption("#fps", "60");
  await page.check("#audio");
  await page.click("#record");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("Denied"),
  );
  await page.click("#record");
  await page.waitForSelector("body.live");
  assert.equal(await page.isDisabled("#refresh"), true);
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1).data.options), {
    id: "window-1-42",
    fps: 60,
    height: 1080,
    mic: false,
    audio: true,
    cursor: true,
  });
  await page.click("#record");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("test.mp4"),
  );
  assert.equal(await page.isDisabled("#refresh"), false);
  await page.click("#record");
  await page.waitForSelector("body.live");
  await page.evaluate(() => window.channel.onmessage(""));
  await page.waitForFunction(() => window.calls.filter(c => c.cmd === "stop").length === 2);
  assert.equal(await page.isDisabled("#refresh"), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 520);
});
