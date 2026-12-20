import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
test("Desktop preferences are opt-in, restore independently and never auto-record", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    window.commands = [];
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          window.commands.push({ cmd, data });
          if (cmd === "desktop_info") return [true, false];
          if (cmd === "desktop_setting" && data.setting === "shortcut") throw Error("Conflict");
          if (cmd === "sources") return [{ name: "Demo", id: "one" }];
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.waitForSelector("#calendarButton");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 520);
  await page.click("#settingsButton");
  assert.equal(await page.isChecked("#login"), false);
  assert.equal(await page.isChecked("#background"), false);
  await page.check("#background");
  await page.selectOption("#appearance", "dark");
  await page.click("#shortcut");
  await page.waitForFunction(
    () => document.querySelector("#settingsStatus").textContent === "Conflict",
  );
  assert.equal(await page.isChecked("#shortcut"), false);
  await page.click("#closeSettings");
  await page.reload();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  assert.deepEqual(
    await page.evaluate(() =>
      window.commands.filter(c => c.cmd === "desktop_setting").map(c => c.data),
    ),
    [{ setting: "background", enabled: true }],
  );
  await page.evaluate(() => window.dispatchEvent(new Event("ownscreen-toggle")));
  assert.equal(await page.evaluate(() => window.commands.some(c => c.cmd === "start")), false);
  await page.selectOption("#source", "one");
  await page.evaluate(() => window.dispatchEvent(new Event("ownscreen-toggle")));
  await page.waitForSelector("body.live");
  await page.evaluate(() => window.dispatchEvent(new Event("ownscreen-stop")));
  assert.deepEqual(await page.evaluate(() => window.commands.find(c => c.cmd === "stop").data), {
    discard: false,
  });
});
