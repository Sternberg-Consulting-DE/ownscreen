import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

test("Preview scales reverse drag to source pixels and rejects invalid or stale areas", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 710, height: 610 },
    deviceScaleFactor: 2,
  });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "sources")
            return [
              { id: "display-1", name: "Screen" },
              { id: "window-1", name: "Window" },
              { id: "portal", name: "Portal" },
            ];
          if (cmd === "screenshot") {
            const canvas = document.createElement("canvas");
            canvas.width = 1600;
            canvas.height = 900;
            return (await new Promise(resolve => canvas.toBlob(resolve))).arrayBuffer();
          }
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.selectOption("#source", "display-1");
  assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "screenshot")), false);
  await page.click("#previewSource");
  await page.waitForSelector("#previewCanvas");
  const box = await page.locator("#previewCanvas").boundingBox();
  const move = p => page.mouse.move(box.x + p * box.width, box.y + p * box.height);
  await move(0.75);
  await page.mouse.down();
  await move(0.25);
  await page.mouse.up();
  assert.ok(Math.abs(Number(await page.inputValue("#regionWidth")) - 800) < 5);
  await page.fill("#regionX", "1550");
  assert.equal(await page.isDisabled("#applyRegion"), true);
  await page.fill("#regionX", "100");
  await page.fill("#regionY", "150");
  await page.fill("#regionWidth", "600");
  await page.fill("#regionHeight", "500");
  await page.click("#applyRegion");
  await page.click("#previewSource");
  await page.waitForSelector("#previewCanvas");
  await page.click("#cancelPreview");
  await page.click("#photo");
  await page.check("#snapDirect");
  await page.selectOption("#snapDelay", "3");
  await page.click("#snap");
  await page.click("#cancelSnap");
  await page.waitForFunction(() =>
    document.getElementById("photoStatus").textContent.includes("cancelled"),
  );
  assert.equal(
    await page.evaluate(() => window.calls.filter(c => c.cmd === "screenshot").length),
    2,
  );
  await page.click("#snap");
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "save_image"));
  assert.equal(await page.isHidden("#paper"), true);
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter(c => c.cmd === "screenshot").at(-1).data.region),
    { x: 100, y: 150, width: 600, height: 500, sourceWidth: 1600, sourceHeight: 900 },
  );
  assert.equal(
    await page.evaluate(
      () => window.calls.filter(c => c.cmd === "screenshot").at(-1).data.nativePixels,
    ),
    true,
  );
  await page.click("#closePhoto");
  await page.click("#record");
  assert.deepEqual(
    await page.evaluate(() => window.calls.find(c => c.cmd === "start").data.options.region),
    { x: 100, y: 150, width: 600, height: 500, sourceWidth: 1600, sourceHeight: 900 },
  );
  await page.click("#record");
  await page.locator("#dock").getByText("Window", { exact: true }).click();
  await page.selectOption("#source", "window-1");
  await page.click("#previewSource");
  await page.waitForSelector("#previewCanvas");
  assert.equal(await page.isHidden("#regionFields"), true);
  await page.click("#cancelPreview");
  assert.deepEqual(await page.evaluate(() => window.captureRegion()), {});
  await page.selectOption("#source", "portal");
  assert.equal(await page.isDisabled("#previewSource"), true);
});
