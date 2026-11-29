import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";

const overlayPath = fileURLToPath(new URL("../chrome-extension/recording-overlay.js", import.meta.url));
const fixture = "http://recording-overlay.test/";
const status = page => page.evaluate(() => globalThis.__sternbergRecordingOverlay.configure());
const configure = (page, options) => page.evaluate(options => globalThis.__sternbergRecordingOverlay.configure(options), options);
const pixel = (page, x, y) => page.evaluate(({ x, y }) => {
  const canvas = document.querySelector("[data-sternberg-recording-overlay]").shadowRoot.querySelector("canvas");
  const scale = canvas.width / innerWidth;
  return [...canvas.getContext("2d").getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data];
}, { x, y });
async function stroke(page, from, to) {
  await page.mouse.move(...from); await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => (await status(page)).annotations).toBe(1);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.route(`${fixture}**`, route => route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><title>Recording annotation fixture</title><style>body{margin:0;background:white;height:1800px}button,input{position:absolute;left:20px;width:90px;height:28px}button{top:60px}input{top:20px}</style></head><body><input id="editor" aria-label="Page input"><button id="underlying" onclick="window.clickCount=(window.clickCount||0)+1">Page button</button></body></html>` }));
  await page.goto(fixture);
  await page.addScriptTag({ path: overlayPath });
});

test("inactive annotation canvas preserves page dimensions and lets the page remain usable", async ({ page }) => {
  await expect(page.locator("[data-sternberg-recording-overlay]")).toHaveCount(1);
  expect(await status(page)).toMatchObject({ mode: "none", annotations: 0, cursorHighlight: false, attached: true });
  await page.locator("#underlying").click();
  expect(await page.evaluate(() => window.clickCount)).toBe(1);
  expect(await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }))).toEqual({ width: 800, height: 1800 });
});

test("pen, arrows, rectangles and transparent highlighters draw real canvas pixels", async ({ page }) => {
  for (const mode of ["pen", "arrow", "rectangle", "highlight"]) {
    await page.evaluate(() => globalThis.__sternbergRecordingOverlay.clear());
    await configure(page, { mode, color: "#ff0000" });
    await stroke(page, [140, 160], [260, mode === "rectangle" ? 230 : 160]);
    const rgba = await pixel(page, mode === "rectangle" ? 140 : 190, mode === "rectangle" ? 190 : 160);
    expect(rgba[0]).toBeGreaterThan(200);
    expect(rgba[3]).toBeGreaterThan(0);
    if (mode === "highlight") expect(rgba[3]).toBeLessThan(140);
  }
});

test("annotations retain page coordinates through viewport changes and scrolling", async ({ page }) => {
  await configure(page, { mode: "rectangle", color: "#ff0000" });
  await stroke(page, [140, 160], [260, 230]);
  await page.setViewportSize({ width: 1000, height: 750 });
  await expect.poll(async () => (await pixel(page, 140, 190))[3]).toBeGreaterThan(0);
  await page.evaluate(() => scrollTo(0, 70));
  await expect.poll(async () => (await pixel(page, 140, 120))[3]).toBeGreaterThan(0);
  expect((await status(page)).annotations).toBe(1);
});

test("cursor halo works independently and is excluded from page hit testing", async ({ page }) => {
  await configure(page, { mode: "none", cursorHighlight: true });
  await page.mouse.move(300, 200);
  const halo = page.locator("[data-cursor-halo]");
  await expect(halo).toBeVisible();
  const box = await halo.boundingBox();
  expect(box.x + box.width / 2).toBeCloseTo(300, 0);
  expect(box.y + box.height / 2).toBeCloseTo(200, 0);
  await page.locator("#underlying").click();
  expect(await page.evaluate(() => window.clickCount)).toBe(1);
  await configure(page, { cursorHighlight: false });
  await expect(halo).toBeHidden();
});

test("Escape stops drawing and undo preserves input editing shortcuts", async ({ page }) => {
  await configure(page, { mode: "pen" });
  await stroke(page, [140, 160], [260, 160]);
  await page.locator("#editor").fill("Typed text");
  await page.locator("#editor").press("Control+z");
  expect((await status(page)).annotations).toBe(1);
  await page.locator("#editor").blur();
  await page.keyboard.press("Control+z");
  expect((await status(page)).annotations).toBe(0);
  await page.keyboard.press("Escape");
  expect((await status(page)).mode).toBe("none");
  await page.locator("#underlying").click();
  expect(await page.evaluate(() => window.clickCount)).toBe(1);
});

test("duplicate injection reuses the existing API and destroy permits a clean reinjection", async ({ page }) => {
  await page.evaluate(() => { globalThis.previousOverlay = globalThis.__sternbergRecordingOverlay; });
  await configure(page, { mode: "rectangle" });
  await stroke(page, [140, 160], [260, 230]);
  await page.addScriptTag({ path: overlayPath });
  expect(await page.evaluate(() => previousOverlay === globalThis.__sternbergRecordingOverlay)).toBe(true);
  await expect(page.locator("[data-sternberg-recording-overlay]")).toHaveCount(1);
  expect((await status(page)).annotations).toBe(1);
  expect(await page.evaluate(() => globalThis.__sternbergRecordingOverlay.destroy())).toMatchObject({ destroyed: true, attached: false, mode: "none", annotations: 0 });
  expect(await page.evaluate(() => typeof globalThis.__sternbergRecordingOverlay)).toBe("undefined");
  await expect(page.locator("[data-sternberg-recording-overlay]")).toHaveCount(0);
  await page.locator("#underlying").click();
  expect(await page.evaluate(() => window.clickCount)).toBe(1);
  await page.addScriptTag({ path: overlayPath });
  expect(await status(page)).toMatchObject({ annotations: 0, attached: true, mode: "none" });
});

test("the on-page control bar stays clickable above an active drawing canvas", async ({ page }) => {
  // Same stacking as bar-host.js, mounted before the canvas so the order cannot help it.
  await page.evaluate(() => {
    const bar = document.createElement("button");
    bar.id = "bar"; bar.onclick = () => { window.barClicks = (window.barClicks || 0) + 1; };
    bar.style.cssText = "all:initial;position:fixed;left:300px;top:20px;width:120px;height:40px;z-index:2147483647";
    document.documentElement.prepend(bar);
  });
  for (const mode of ["pen", "arrow", "rectangle", "highlight"]) {
    await configure(page, { mode, color: "#ff0000" });
    await page.mouse.click(360, 40);
  }
  expect(await page.evaluate(() => window.barClicks)).toBe(4);
  expect((await status(page)).annotations).toBe(0);
  await stroke(page, [140, 160], [260, 160]);
});
