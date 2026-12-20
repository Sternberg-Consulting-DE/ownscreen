import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
test("Desktop screenshots redact actual pixels, undo, rotate, clear stale OCR and save PNG/JPEG only on request", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 960, height: 800 } });
  page.setDefaultTimeout(5000);
  await page.route("https://studio.test/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({
      path: fileURLToPath(new URL("../../standalone/native/ui/" + path, import.meta.url)),
    });
  });
  await page.addInitScript(() => {
    window.files = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [{ name: "Test", id: "demo" }];
          if (cmd === "screenshot") {
            const c = document.createElement("canvas");
            c.width = 400;
            c.height = 300;
            const ctx = c.getContext("2d");
            ctx.fillStyle = "#fff";
            ctx.fillRect(0, 0, 400, 300);
            return (await new Promise(resolve => c.toBlob(resolve))).arrayBuffer();
          }
          if (cmd === "save_image") {
            window.files.push([...new Uint8Array(data).slice(0, 3)]);
            return "image";
          }
          if (cmd === "ocr") return "private";
          return false;
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.selectOption("#source", "demo");
  await page.click("#photo");
  await page.click("#snap");
  await page.waitForSelector("#draft");
  await page.click("#readText");
  await page.waitForSelector("#imageText");
  await page.selectOption("#tool", "redact");
  const box = await page.locator("#draft").boundingBox();
  await page.mouse.move(box.x + 25, box.y + 25);
  await page.mouse.down();
  await page.mouse.move(box.x + 150, box.y + 150);
  await page.mouse.up();
  const pixel = () =>
    page.evaluate(
      () => document.querySelector("#drawing").getContext("2d").getImageData(50, 50, 1, 1).data[0],
    );
  assert.equal(await pixel(), 0);
  assert.equal(await page.inputValue("#imageText"), "");
  await page.click("#undoPhoto");
  assert.equal(await pixel(), 255);
  await page.click("#redoPhoto");
  assert.equal(await pixel(), 0);
  await page.click("#rotate");
  assert.equal(await page.locator("#drawing").evaluate(c => c.width), 300);
  assert.equal(await page.evaluate(() => window.files.length), 0);
  await page.click("#savePhoto");
  await page.selectOption("#imageFormat", "JPEG");
  await page.click("#savePhoto");
  await page.waitForFunction(() => window.files.length === 2);
  assert.deepEqual(await page.evaluate(() => window.files), [
    [137, 80, 78],
    [255, 216, 255],
  ]);
});
