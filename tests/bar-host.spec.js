import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";

const script = name => fileURLToPath(new URL(`../chrome-extension/${name}`, import.meta.url));
const fixture = "http://bar-host.test/";
// A page that restyles every div with !important must not move, hide or bury the bar.
const hostile = "div{z-index:1!important;position:static!important;transform:none!important;width:1px!important;display:none!important;pointer-events:none!important}";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.route(`${fixture}**`, route => route.fulfill({ contentType: "text/html", body: route.request().url().endsWith("/bar")
    ? `<!doctype html><body style="margin:0"><button style="width:100vw;height:100vh" onclick="window.clicks=(window.clicks||0)+1">Bar</button></body>`
    : `<!doctype html><html><head><style>body{margin:0;height:1200px}${hostile}</style></head><body><div>Page</div></body></html>` }));
  await page.addInitScript(() => {
    window.saved = [];
    globalThis.chrome = { runtime: { getURL: path => `http://bar-host.test/${path}` },
      storage: { local: { get: async () => window.store || {}, set: async value => { window.saved.push(value); } } } };
  });
  await page.goto(fixture);
  // As in a recording: the bar is shown first, the drawing canvas mounts later,
  // so only the stacking order can keep the bar on top.
  await page.addScriptTag({ path: script("bar-host.js") });
  await page.evaluate(url => globalThis.__ownscreenBarHost.show(url), `${fixture}bar`);
  await page.addScriptTag({ path: script("recording-overlay.js") });
  await page.evaluate(() => globalThis.__sternbergRecordingOverlay.configure({ mode: "pen" }));
});

test("page styles cannot push the bar below an active drawing canvas", async ({ page }) => {
  await expect.poll(() => page.frame({ url: `${fixture}bar` })?.evaluate(() => document.readyState)).toBe("complete");
  const bar = page.frame({ url: `${fixture}bar` });
  // Default place: centred, 72px above the bottom edge, clear of Chrome's
  // "is sharing your screen" notice: y 460–528.
  await page.mouse.click(400, 500);
  expect(await bar.evaluate(() => window.clicks)).toBe(1);
  expect((await page.evaluate(() => globalThis.__sternbergRecordingOverlay.configure())).annotations).toBe(0);
});

test("page styles cannot stop the bar from being dragged", async ({ page }) => {
  await page.mouse.move(250, 477); await page.mouse.down();
  await page.mouse.move(300, 300, { steps: 6 });
  // While dragging, the shield must cover the page, drawing canvas included.
  expect(await page.evaluate(() => {
    const top = document.elementFromPoint(100, 100);
    return { overlay: top.hasAttribute("data-sternberg-recording-overlay"), cursor: getComputedStyle(top).cursor };
  })).toEqual({ overlay: false, cursor: "grabbing" });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.saved.at(-1)?.controlBarPosition)).toEqual({ x: 285, y: 283 });
});

test("page styles cannot stop the bar from growing when its frame reports a new size", async ({ page }) => {
  await expect.poll(() => page.frame({ url: `${fixture}bar` })?.evaluate(() => document.readyState)).toBe("complete");
  const bar = page.frame({ url: `${fixture}bar` });
  await bar.evaluate(() => parent.postMessage({ type: "size", width: 500, height: 120, barLeft: 0, barTop: 0 }, "*"));
  // 500 px wide, centred and 72px above the bottom edge: x 150–650, y 408–528.
  // The old 330 px frame started at x 235, so x 180 is only inside the grown frame.
  await expect.poll(async () => { await page.mouse.click(180, 500); return bar.evaluate(() => window.clicks); }).toBeGreaterThan(0);
  expect((await page.evaluate(() => globalThis.__sternbergRecordingOverlay.configure())).annotations).toBe(0);
});

test("a position the user dragged the bar to wins over the default place", async ({ page }) => {
  await page.evaluate(url => { globalThis.__ownscreenBarHost.destroy(); window.store = { controlBarPosition: { x: 40, y: 100 } }; globalThis.__ownscreenBarHost.show(url); }, `${fixture}bar`);
  await expect.poll(() => page.frame({ url: `${fixture}bar` })?.evaluate(() => document.readyState)).toBe("complete");
  const bar = page.frame({ url: `${fixture}bar` });
  await expect.poll(async () => { await page.mouse.click(300, 150); return bar.evaluate(() => window.clicks); }).toBeGreaterThan(0);
});
