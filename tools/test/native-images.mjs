import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
async function openScreenshot(t) {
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
  return page;
}
test("Desktop screenshots redact actual pixels, undo, rotate, clear stale OCR and save PNG/JPEG only on request", async t => {
  const page = await openScreenshot(t);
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

test("Text size and colour render on the screenshot and survive undo and redo", async t => {
  const page = await openScreenshot(t);
  const size = page.getByLabel("Text size", { exact: true });
  assert.equal(await size.isVisible(), false);
  await page.selectOption("#tool", "text");
  assert.equal(await size.inputValue(), "");
  await page.fill("#caption", "Hi");
  await page.locator("#ink").evaluate(input => (input.value = "#0000ff"));
  const draw = () => page.locator("#draft").click({ position: { x: 24, y: 24 } });
  const bluePixels = () =>
    page.locator("#drawing").evaluate(canvas => {
      const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      let blue = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 128 && data[i + 1] < 128 && data[i + 2] === 255) blue++;
      }
      return blue;
    });
  await draw();
  const automatic = await bluePixels();
  assert.ok(automatic > 0);
  await page.click("#undoPhoto");
  assert.equal(await bluePixels(), 0);
  await size.selectOption("64");
  await draw();
  const large = await bluePixels();
  assert.ok(large > automatic * 8);
  await size.selectOption("12");
  await page.selectOption("#tool", "step");
  assert.equal(await size.isVisible(), false);
  await page.click("#undoPhoto");
  await page.click("#redoPhoto");
  assert.equal(await bluePixels(), large);
});
