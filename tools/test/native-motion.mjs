import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

test("Track a moving cover locally, cancel, retry, preview and encode its path", async t => {
  const video = execFileSync("ffmpeg", [
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=black:size=192x108:rate=24:duration=2",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=38x32:rate=24:duration=2",
    "-filter_complex",
    "[0:v][1:v]overlay=x='20+32*t':y=20",
    "-c:v",
    "libvpx",
    "-g",
    "6",
    "-f",
    "webm",
    "pipe:1",
  ]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.route("https://studio.test/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({
      path: fileURLToPath(new URL("../../standalone/native/ui/" + path, import.meta.url)),
    });
  });
  await page.addInitScript(() => {
    window.__TAURI__ = { core: { invoke: async cmd => (cmd === "sources" ? [] : false) } };
  });
  await page.goto("https://studio.test/index.html");
  await page.evaluate(async data => {
    const player = document.querySelector("#player");
    player.src = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: "video/webm" }),
    );
    await new Promise(resolve => (player.onloadeddata = resolve));
    Object.defineProperty(player, "duration", { value: 22 });
    window.layersTest = (await import("./layers.js")).createLayers(player);
    const fields = document.querySelector("#layerFields").elements;
    for (const [key, value] of Object.entries({
      type: "cover",
      x: 10,
      y: 18,
      width: 20,
      height: 30,
      start: 0,
      end: 21,
    }))
      fields[key].value = value;
    fields.type.dispatchEvent(new Event("change"));
    document.querySelector("#followMotion").checked = true;
    document.querySelector("#layerApply").click();
  }, video.toString("base64"));
  assert.match(await page.textContent("#layerMessage"), /20 seconds/);
  await page.evaluate(() => {
    const panel = document.querySelector("#layerFields");
    panel.elements.end.value = 1.75;
    document.querySelector("#layerApply").click();
    document.querySelector("#stopMotion").click();
  });
  await page.waitForFunction(() => !window.layersTest.tracking());
  assert.match(await page.textContent("#layerMessage"), /cancelled/);
  await page.evaluate(() => document.querySelector("#layerApply").click());
  await page.waitForFunction(() => !window.layersTest.tracking());
  assert.equal(
    await page.evaluate(() => window.layersTest.count()),
    1,
    await page.textContent("#layerMessage"),
  );
  const result = await page.evaluate(async () => {
    const player = document.querySelector("#player");
    player.currentTime = 1.5;
    await new Promise(resolve => player.addEventListener("seeked", resolve, { once: true }));
    const ctx = document.querySelector("#videoOverlay").getContext("2d");
    const alpha = x => ctx.getImageData(x, 32, 1, 1).data[3];
    return {
      before: alpha(25),
      after: alpha(77),
      motion: (await window.layersTest.encode())[0].motion,
    };
  });
  assert.equal(result.before, 0);
  assert.equal(result.after, 255);
  assert.equal(result.motion.length, 15);
  assert.equal(result.motion.at(-1).time, 1.75);
  assert.ok(result.motion.at(-1).x > 25);
  await page.evaluate(() => document.querySelector("#layerList button").click());
  assert.ok(await page.isChecked("#followMotion"));
  await page.evaluate(() => {
    document.querySelector("#layerFields").elements.x.value = 75;
    document.querySelector("#layerApply").click();
  });
  await page.waitForFunction(() => !window.layersTest.tracking());
  assert.match(await page.textContent("#layerMessage"), /Tracking failed/);
  assert.deepEqual(
    await page.evaluate(async () => (await window.layersTest.encode())[0].motion),
    result.motion,
  );
  await page.evaluate(() => {
    document.querySelector("#layerApply").click();
    window.layersTest.dispose();
  });
  assert.equal(await page.evaluate(() => window.layersTest.count()), 0);
  assert.ok(await page.isHidden("#stopMotion"));
});
