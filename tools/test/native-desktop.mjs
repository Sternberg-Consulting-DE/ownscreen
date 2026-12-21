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

test("Folder preferences warn about low storage and canceled prompts stop the shortcut before capture", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "sources") return [{ id: "display-1", name: "Screen" }];
          if (cmd === "desktop_info") return [true, false];
          if (cmd === "storage_folder") {
            if (data.action === "choose") return null;
            if (data.action === "default") return ["Videos/OwnScreen", 5 * 1024 ** 3, false];
            return ["USB/OwnScreen", 1024 ** 3, true];
          }
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.waitForSelector("#spaceWarning");
  await page.click("#settingsButton");
  await page.click("#storageSettings summary");
  await page.check("#askStorage");
  await page.click("#defaultStorage");
  await page.waitForSelector("#spaceWarning", { state: "hidden" });
  await page.click("#closeSettings");
  await page.selectOption("#source", "display-1");
  await page.evaluate(() => window.dispatchEvent(new Event("ownscreen-toggle")));
  await page.waitForFunction(() => window.calls.some(c => c.data?.action === "choose"));
  assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "start")), false);
  assert.equal(await page.isDisabled("#record"), false);
});

test("restore defaults requires confirmation while idle and preserves library and integration data", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 500 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "sources") return [{ name: "Fixture", id: "one" }];
          if (cmd === "desktop_info") return [true, true];
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.evaluate(() =>
    Object.assign(localStorage, {
      "record.bitrate": "High",
      "record.height": "720",
      "record.cursor": "false",
      "record.faceX": "13",
      "ownscreen.autoSpeech": "all",
      "desktop.appearance": "dark",
      "desktop.ask": "true",
      "ownscreen.model.ollama": "demo",
      "review.days.": "90",
      "metadata.test": "notes",
    }),
  );
  await page.reload();
  await page.waitForSelector("#source:enabled");
  await page.click("#settingsButton");
  await page.click("#restoreDefaults");
  await page.keyboard.press("Escape");
  assert.equal(await page.inputValue("#bitrate"), "High");
  await page.click("#restoreDefaults");
  await page.click("#cancelReset");
  assert.equal(await page.isChecked("#cursor"), false);
  await page.click("#restoreDefaults");
  await page.click("#applyReset");
  assert.equal(await page.inputValue("#appearance"), "system");
  assert.equal(await page.inputValue("#autoSpeech"), "off");
  assert.equal(await page.isChecked("#login"), true);
  assert.equal(await page.isChecked("#askStorage"), false);
  assert.equal(
    await page.evaluate(() =>
      window.calls.some(c => c.cmd === "desktop_setting" || c.cmd === "start"),
    ),
    false,
  );
  await page.reload();
  assert.equal(await page.inputValue("#bitrate"), "Auto");
  assert.equal(await page.inputValue("#height"), "1080");
  assert.equal(await page.isChecked("#cursor"), true);
  assert.equal(await page.inputValue("#faceX"), "96");
  assert.deepEqual(
    await page.evaluate(() =>
      ["ownscreen.model.ollama", "review.days.", "metadata.test"].map(k => localStorage.getItem(k)),
    ),
    ["demo", "90", "notes"],
  );
  await page.selectOption("#source", "one");
  await page.click("#record");
  await page.waitForSelector("body.live");
  await page.click("#settingsButton");
  await page.click("#restoreDefaults");
  assert.equal(await page.isVisible("#resetDialog"), false);
  assert.match(await page.textContent("#settingsStatus"), /Finish recording/);
});
