import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

test("Global recording shortcuts migrate, restore, reject conflicts and pause only live takes", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  await page.addInitScript(() => {
    if (!localStorage.getItem("migrated")) {
      localStorage.setItem("desktop.shortcut", "true");
      localStorage.setItem("migrated", "true");
    }
    window.keys = {};
    window.commands = [];
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          window.commands.push(cmd);
          if (cmd === "desktop_info") return [true, false];
          if (cmd === "sources") return [{ id: "screen", name: "Demo" }];
          if (cmd === "pause") return 2000;
          if (cmd === "stop") return "Saved.mp4";
          if (cmd === "desktop_setting") {
            if (!data.enabled) delete window.keys[data.setting];
            else if (Object.values(window.keys).includes(data.binding)) throw Error("Already used");
            else window.keys[data.setting] = data.binding;
          }
          return false;
        },
      },
    };
  });
  const keys = () => page.evaluate(() => window.keys);
  const pause = () => page.evaluate(() => window.dispatchEvent(new Event("ownscreen-pause")));
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.click("#settingsButton");
  assert.deepEqual(await keys(), { shortcut: "Alt+Shift+R" });
  await page.selectOption("#pauseShortcutKey", "Control+Alt+M");
  assert.deepEqual(await keys(), { shortcut: "Alt+Shift+R" });
  await page.check("#pauseShortcut");
  await page.selectOption("#shortcutKey", "Control+Alt+M");
  await page.waitForSelector("#shortcutStatus:not([hidden])");
  assert.equal(await page.innerText("#shortcutStatus"), "Already used");
  assert.equal(await page.inputValue("#shortcutKey"), "Alt+Shift+R");
  assert.ok(await page.isChecked("#shortcut"));
  await page.selectOption("#shortcutKey", "Alt+Shift+T");
  assert.ok(await page.isHidden("#shortcutStatus"));
  assert.equal(
    await page.evaluate(
      () =>
        document.querySelector("#desktop").scrollWidth <=
        document.querySelector("#desktop").clientWidth,
    ),
    true,
  );
  await page.reload();
  await page.click("#settingsButton");
  assert.deepEqual(await keys(), { shortcut: "Alt+Shift+T", pauseShortcut: "Control+Alt+M" });
  await page.uncheck("#shortcut");
  assert.deepEqual(await keys(), { pauseShortcut: "Control+Alt+M" });
  await page.click("#closeSettings");
  await pause();
  assert.equal(await page.evaluate(() => window.commands.includes("start")), false);
  await page.selectOption("#source", "screen");
  await page.click("#record");
  await page.waitForSelector("body.live");
  await pause();
  await page.waitForFunction(() => document.getElementById("pause").textContent === "Resume");
  await pause();
  await page.waitForFunction(
    () =>
      document.body.classList.contains("live") &&
      document.getElementById("pause").textContent === "Pause",
  );
  await page.click("#record");
  assert.equal(await page.evaluate(() => window.commands.filter(cmd => cmd === "pause").length), 1);
  assert.equal(await page.evaluate(() => window.commands.filter(cmd => cmd === "stop").length), 1);
});
