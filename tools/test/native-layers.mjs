import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

test("Timed overlays preview, validate, export, and reset between recordings", async t => {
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
    Object.defineProperties(player, {
      videoWidth: { value: 640 },
      videoHeight: { value: 360 },
      currentTime: { value: 0, writable: true },
    });
    player.onerror = null;
    player.onloadedmetadata();
  });
  page.on("pageerror", error => console.error(error));
  const field = name => page.locator("#layerFields [name=" + name + "]");
  const seek = time =>
    page.evaluate(time => {
      const player = document.getElementById("player");
      player.currentTime = time;
      player.dispatchEvent(new Event("seeked"));
      const overlay = document.getElementById("videoOverlay");
      return (
        !overlay.hidden &&
        overlay
          .getContext("2d")
          .getImageData(0, 0, 640, 360)
          .data.some(v => v !== 0)
      );
    }, time);
  await page.click("#layers summary");
  await page.waitForFunction(() => document.getElementById("layerApply").onclick);
  await field("text").fill("<b>Demo</b>");
  await field("start").fill("2");
  await field("end").fill("1");
  await page.click("#layerApply");
  assert.match(await page.innerText("#layerMessage"), /time range/);
  await field("end").fill("5");
  await page.click("#layerApply");
  assert.equal(await page.locator("#layerList b").count(), 0);
  assert.equal(await seek(1.99), false);
  assert.equal(await seek(2), true);
  assert.equal(await seek(5), false);
  await page.click("#layerNow");
  for (const type of ["arrow", "rectangle", "ellipse", "highlight"]) {
    await field("type").selectOption(type);
    await field("x").fill("35");
    await page.click("#layerApply");
    assert.match(await page.innerText("#layerMessage"), /picture/);
    await field("width").fill("30");
    await page.click("#layerApply");
    assert.equal(await seek(6), true);
    if (type !== "highlight") await page.getByText("Remove", { exact: true }).last().click();
    await seek(5);
  }
  await page.locator("#layerList button").first().click();
  await field("end").fill("7");
  await page.click("#layerApply");
  await page.click("#exportVideo");
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "export_video"));
  const layers = await page.evaluate(
    () => window.calls.find(c => c.cmd === "export_video").data.effects.layers,
  );
  assert.deepEqual(
    layers.map(l => [l.start, l.end]),
    [
      [2, 7],
      [5, 8],
    ],
  );
  for (const item of layers) assert.match(item.png, /^iVBORw0KGgo/);
  await page.click("#back");
  assert.equal(await page.locator("#layerList button").count(), 0);
  assert.equal(await page.locator("#videoOverlay").evaluate(c => c.width), 0);
});
