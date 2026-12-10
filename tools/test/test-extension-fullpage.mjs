import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { attachActionPopup } from "./extension-popup-driver.mjs";

const extension = resolve(process.argv[2] || "chrome-extension");
const profile = await mkdtemp(join(tmpdir(), "ownscreen-fullpage-"));
const server = createServer((request, response) => {
  const panel = request.url === "/panel";
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(`<!doctype html><title>OwnScreen full-page QA</title>
    <style>
      html, body { margin: 0; }
      section { height: 720px; }
      section:nth-child(1) { background: #0ca050; }
      section:nth-child(2) { background: #195abe; }
      section:nth-child(3) { background: #dc6e14; }
      ${panel ? "html, body { overflow: hidden; } main { position: fixed; inset: 50px 25px 30px 80px; overflow: auto; }" : ""}
    </style>
    <main><section>First</section><section>Middle</section><section>Last</section></main>`);
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
let context;
const report = { cases: [] };
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, viewport: null,
    args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
      "--enable-unsafe-extension-debugging", "--window-size=1280,900", "--force-device-scale-factor=1"],
  });
  report.browser = context.browser().version();
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  report.version = await worker.evaluate(async () => {
    await chrome.storage.local.set({ recorderPreferences: { uiLanguage: "de", skipAnnotation: "never" } });
    return chrome.runtime.getManifest().version;
  });
  const id = new URL(worker.url()).hostname;
  const cdp = await context.browser().newBrowserCDPSession();
  const fixture = context.pages()[0];
  for (const [path, capture] of [["/document", "visible"], ["/document", "fullpage"], ["/panel", "fullpage"]]) {
    const url = origin + path;
    await fixture.goto(url);
    await fixture.bringToFront();
    const dimensions = await fixture.evaluate(({ panel, capture }) => {
      const scroller = panel ? document.querySelector("main") : document.scrollingElement;
      scroller.scrollTop = capture === "visible" ? 0 : 100;
      return { viewportHeight: innerHeight, width: panel ? scroller.clientWidth : innerWidth, height: scroller.scrollHeight };
    }, { panel: path === "/panel", capture });
    const target = (await cdp.send("Target.getTargets", { filter: [{}] })).targetInfos.find(info => info.type === "tab" && info.url === url);
    assert.ok(target);
    await cdp.send("Extensions.triggerAction", { id, targetId: target.targetId });
    const popup = await attachActionPopup(cdp, id);
    await popup.waitForLoadState();
    await popup.waitForFunction(() => document.body.style.visibility === "visible");
    await popup.locator("#screenshotTab").click();
    const resultPage = context.waitForEvent("page", { timeout: 20000 });
    await popup.locator(`[data-capture="${capture}"]`).click();
    const editor = await resultPage;
    await editor.waitForURL(`chrome-extension://${id}/editor.html?**`);
    await editor.locator("#imageEditor").waitFor({ state: "visible" });
    const result = await editor.locator("#editorCanvas").evaluate(canvas => {
      const ctx = canvas.getContext("2d");
      const pixel = y => [...ctx.getImageData(150, y, 1, 1).data];
      return { width: canvas.width, height: canvas.height, start: pixel(200), middle: pixel(1000), end: pixel(1800) };
    });
    const entry = { path, capture, ...dimensions, result };
    report.cases.push(entry);
    assert.equal(result.height, capture === "fullpage" ? dimensions.height : dimensions.viewportHeight);
    assert.equal(result.width, dimensions.width);
    assert.deepEqual(result.start, [12, 160, 80, 255]);
    if (capture === "fullpage") {
      assert.deepEqual(result.middle, [25, 90, 190, 255]);
      assert.deepEqual(result.end, [220, 110, 20, 255]);
      await fixture.waitForFunction(panel => (panel ? document.querySelector("main") : document.scrollingElement).scrollTop === 100, path === "/panel");
    }
    if (process.env.OWNSCREEN_QA_IMAGE && path === "/panel") {
      const image = await editor.locator("#editorCanvas").evaluate(canvas => canvas.toDataURL().split(",")[1]);
      await writeFile(process.env.OWNSCREEN_QA_IMAGE, Buffer.from(image, "base64"));
    }
    await editor.close();
  }
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  await context?.close();
  await new Promise(done => server.close(done));
  await rm(profile, { recursive: true, force: true });
  console.log(JSON.stringify(report, null, 2));
}
