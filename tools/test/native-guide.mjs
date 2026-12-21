import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

for (const platform of ["MacIntel", "Win32", "Linux arm64"])
  test("Optional setup is resumable and never grants access on " + platform, async t => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
    page.setDefaultTimeout(5000);
    await page.addInitScript(platform => {
      Object.defineProperty(navigator, "platform", { value: platform });
      window.calls = JSON.parse(sessionStorage.getItem("calls") || "[]");
      window.__TAURI__ = {
        core: {
          Channel: class {},
          invoke: async (cmd, data) => {
            window.calls.push({ cmd, data });
            sessionStorage.setItem("calls", JSON.stringify(window.calls));
            if (cmd === "sources") return [{ name: "Fixture", id: "one" }];
            if (cmd === "desktop_info") return [true, false];
            if (cmd === "storage_folder") return ["Test", 1024 ** 4, false];
            return false;
          },
        },
      };
    }, platform);
    await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
    await page.waitForSelector("#source:enabled");
    assert.equal(await page.isVisible("#guide"), false);
    await page.click("#openGuide");
    assert.equal(await page.isDisabled("#guideBack"), true);
    assert.equal(
      (await page.textContent("#guideHint")).includes("System Settings"),
      platform === "MacIntel",
    );
    await page.click("#guideAction");
    assert.equal(await page.evaluate(() => document.activeElement.id), "source");
    await page.click("#openGuide");
    await page.click("#guideNext");
    await page.click("#guideAction");
    await page.waitForSelector("#storageSettings[open]");
    await page.click("#closeSettings");
    await page.click("#openGuide");
    await page.click("#guideNext");
    await page.click("#guideLater");
    await page.reload();
    await page.click("#openGuide");
    assert.match(await page.textContent("#guideStep"), /3 of 4/);
    await page.click("#guideAction");
    await page.waitForSelector("#calendars[open]");
    await page.keyboard.press("Escape");
    await page.click("#openGuide");
    await page.click("#guideNext");
    await page.click("#guideAction");
    await page.waitForSelector("#speechModels[open]");
    await page.click("#closeSettings");
    await page.click("#openGuide");
    await page.click("#guideBack");
    await page.click("#guideNext");
    await page.click("#guideNext");
    await page.reload();
    assert.equal(await page.isVisible("#guideIntro"), false);
    await page.click("#settingsButton");
    await page.click("#replayGuide");
    assert.match(await page.textContent("#guideStep"), /1 of 4/);
    await page.keyboard.press("Escape");
    await page.click("#skipGuide");
    assert.equal(await page.isVisible("#guideIntro"), false);
    assert.deepEqual(
      await page.evaluate(() =>
        window.calls.filter(c =>
          [
            "start",
            "agenda_set",
            "meeting_detection",
            "calendar_connect",
            "desktop_setting",
            "model_download",
          ].includes(c.cmd),
        ),
      ),
      [],
    );
  });
