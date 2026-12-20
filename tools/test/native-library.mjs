import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

test("Library paginates metadata, searches locally, reuses cuts, and keeps edits after failed export", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 580 } });
  page.setDefaultTimeout(4000);
  await page.route("https://studio.test/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (path === "fixture") return route.fulfill({ status: 204 });
    return route.fulfill({
      path: fileURLToPath(new URL("../../standalone/native/ui/" + path, import.meta.url)),
    });
  });
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        convertFileSrc: () => "/fixture",
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "recordings")
            return Array.from({ length: 35 }, (_, i) => ({
              name: "Demo " + i + ".mp4",
              size: 12345,
              modified: 1000,
            }));
          if (cmd === "sources") return [];
          if (cmd === "export_video") throw Error("Export unavailable");
          return false;
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.click("#browse");
  assert.equal(await page.locator("#results button").count(), 30);
  await page.click("#more");
  assert.equal(await page.locator("#results button").count(), 35);
  await page.fill("#find", "demo 34");
  assert.equal(await page.locator("#results button").count(), 1);
  await page.click("#results button");
  await page.waitForFunction(() => document.querySelector("#player").onloadedmetadata);
  await page.evaluate(() => {
    const player = document.querySelector("#player");
    Object.defineProperty(player, "duration", { value: 20 });
    player.onerror = null;
    player.onloadedmetadata();
  });
  await page.click("#videoModeCut");
  await page.click("#videoApplyButton");
  await page.click("#videoUndoButton");
  await page.click("#videoRedoButton");
  await page.click("#exportVideo");
  await page.waitForFunction(() =>
    document.querySelector("#fileMessage").textContent.includes("unavailable"),
  );
  const data = await page.evaluate(() => window.calls.find(c => c.cmd === "export_video").data);
  assert.equal(data.name, "Demo 34.mp4");
  assert.ok(data.parts.reduce((sum, p) => sum + p.end - p.start, 0) < 20);
  assert.equal(await page.isDisabled("#exportVideo"), false);
  await page.click("#back");
  assert.equal(await page.locator("#timeline *").count(), 0);
  assert.equal(await page.locator("#player").getAttribute("src"), null);
});
