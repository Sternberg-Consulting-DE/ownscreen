import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

test("Model downloads require a click, show size and progress, respect custom settings and confirm deletion", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.actions = [];
    const state = {
      items: [
        { id: "tiny", bytes: 77691713, installed: false },
        { id: "base", bytes: 147951465, installed: true },
      ],
      selected: "base",
      whisper: false,
      ffmpeg: true,
    };
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "speech_models") return { ...state, external: window.custom };
          if (cmd !== "manage_speech_model") return;
          const { action, id, progress } = data;
          window.actions.push([action, id]);
          if (action === "download") {
            progress.onmessage(47);
            await new Promise((resolve, reject) => {
              window.finish = resolve;
              window.cancelDownload = reject;
            });
            state.items.find(m => m.id === id).installed = true;
          }
          if (action === "cancel") return window.cancelDownload("Cancelled");
          if (action === "remove") state.items.find(m => m.id === id).installed = false;
          state.selected = action === "remove" ? null : id;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.click("#settingsButton");
  await page.click("#speechModels summary");
  await page.waitForFunction(() => document.querySelector("#speechModel").value === "base");
  assert.match(await page.textContent("#modelTools"), /whisper-cli/);
  assert.equal(await page.isDisabled("#useModel"), true);
  await page.selectOption("#speechModel", "tiny");
  assert.match(await page.textContent("#speechModel"), /77.7 MB/);
  assert.deepEqual(await page.evaluate(() => window.actions), []);
  await page.click("#useModel");
  assert.match(await page.textContent("#modelStatus"), /47%/);
  await page.click("#cancelModel");
  assert.match(await page.textContent("#modelStatus"), /Cancelled/);
  await page.click("#useModel");
  await page.evaluate(() => window.finish());
  await page.click("#removeModel");
  assert.equal(await page.textContent("#removeModel"), "Confirm removal");
  assert.equal(await page.evaluate(() => window.actions.length), 3);
  await page.click("#removeModel");
  await page.selectOption("#speechModel", "base");
  await page.click("#useModel");
  assert.deepEqual(await page.evaluate(() => window.actions), [
    ["download", "tiny"],
    ["cancel", "tiny"],
    ["download", "tiny"],
    ["remove", "tiny"],
    ["activate", "base"],
  ]);
  await page.click("#speechModels summary");
  await page.evaluate(() => (window.custom = true));
  await page.click("#speechModels summary");
  await page.waitForFunction(() =>
    document.querySelector("#modelTools").textContent.includes("OWNSCREEN_WHISPER_MODEL"),
  );
  await page.selectOption("#speechModel", "tiny");
  assert.equal(await page.isDisabled("#useModel"), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 520);
});
