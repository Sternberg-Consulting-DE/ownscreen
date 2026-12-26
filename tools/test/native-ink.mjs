import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

async function open(t, path) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 520, height: 620 },
    deviceScaleFactor: 2,
  });
  page.setDefaultTimeout(5000);
  await page.route("https://ink.test/**", route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    const relative =
      file === "shared/image-drawing.js"
        ? "chrome-extension/image-drawing.js"
        : "standalone/native/ui/" + file;
    return route.fulfill({ path: fileURLToPath(new URL("../../" + relative, import.meta.url)) });
  });
  await page.addInitScript(() => {
    let draw = false,
      halo = false;
    window.actions = [];
    window.samples = 0;
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          if (cmd === "sources")
            return ["display-1", "portal", "window-1"].map(id => ({ name: id, id }));
          if (cmd === "ink_cursor") {
            window.samples++;
            return [100, 125];
          }
          if (cmd === "ink_control") {
            const { action } = data;
            window.actions.push(action);
            if (window.fail) throw Error("Display unavailable");
            if (action === "draw" || action === "ready") draw = true;
            if (action === "halo") halo = !halo;
            if (action === "pass" || action === "close") draw = false;
            if (action === "close") halo = false;
            window.applyInk?.(draw, halo, action);
            return { draw, halo };
          }
          if (cmd === "compact_controls") return true;
          if (cmd === "pause") return 1234;
          if (cmd === "stop") return "test.mp4";
          return false;
        },
      },
    };
  });
  await page.goto("https://ink.test/" + path);
  return page;
}

test("Draw with a high DPI canvas, undo one stroke and clear after resizing", async t => {
  const p = await open(t, "ink.html");
  await p.waitForSelector("body.drawing");
  const sample = y =>
    p.evaluate(
      y =>
        Array.from(
          document
            .querySelector("canvas")
            .getContext("2d")
            .getImageData(300, 2 * y, 1, 1).data,
        ),
      y,
    );
  for (const y of [60, 140]) {
    await p.mouse.move(50, y);
    await p.mouse.down();
    await p.mouse.move(300, y, { steps: 4 });
    await p.mouse.up();
    assert.deepEqual(await sample(y), [236, 52, 89, 255]);
  }
  await p.keyboard.press("Control+z");
  assert.equal((await sample(60))[3], 255);
  assert.equal((await sample(140))[3], 0);
  await p.setViewportSize({ width: 620, height: 600 });
  await p.waitForFunction(() => document.querySelector("canvas").width === 1240);
  assert.equal((await sample(60))[3], 255);
  await p.keyboard.press("Delete");
  assert.equal((await sample(60))[3], 0);
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => window.actions.includes("pass"));
  await p.mouse.click(150, 60);
  assert.equal((await sample(60))[3], 0);
});

test("Cursor highlight follows pointer events and samples the desktop only in pass-through mode", async t => {
  const p = await open(t, "ink.html");
  await p.waitForSelector("body.drawing");
  await p.evaluate(() => window.__TAURI__.core.invoke("ink_control", { action: "halo" }));
  await p.mouse.move(60, 80);
  await p.waitForSelector("#ring");
  assert.equal(await p.evaluate(() => window.samples), 0);
  await p.mouse.click(120, 80, { button: "right" });
  await p.waitForFunction(() => window.samples > 1);
  assert.deepEqual(await p.locator("#ring").boundingBox(), {
    x: 81,
    y: 106,
    width: 38,
    height: 38,
  });
  await p.evaluate(() => window.applyInk(false, false, "close"));
  const samples = await p.evaluate(() => window.samples);
  await p.waitForTimeout(140);
  assert.equal(await p.evaluate(() => window.samples), samples);
  assert.ok(await p.isHidden("#ring"));
});

test("Studio draws only during live display capture, resets on pause and preserves compact controls", async t => {
  const p = await open(t, "index.html");
  for (const [id, item] of [
    ["window-1", "Window"],
    ["portal", "Window"],
    ["display-1", "Screen"],
  ]) {
    await p.locator("#dock").getByText(item, { exact: true }).click();
    await p.selectOption("#source", id);
    await p.click("#record");
    await p.waitForSelector("body.live");
    if (id !== "display-1") {
      assert.ok(await p.isHidden("#inkTools"));
      await p.click("#record");
      await p.waitForSelector("body.live", { state: "detached" });
    }
  }
  await p.click("#compact");
  await p.setViewportSize({ width: 420, height: 116 });
  assert.ok(await p.isHidden("#inkTools"));
  assert.ok(await p.isVisible("#showInk"));
  assert.ok((await p.locator("#record").boundingBox()).y < 84);
  await p.click("#showInk");
  await p.setViewportSize({ width: 520, height: 620 });
  for (const id of ["pen", "undoInk", "clearInk", "halo", "closeInk"]) await p.click("#" + id);
  assert.deepEqual(await p.evaluate(() => window.actions), [
    "draw",
    "undo",
    "clear",
    "halo",
    "close",
  ]);
  await p.evaluate(() => (window.fail = true));
  await p.click("#pen");
  assert.match(await p.textContent("#status"), /Display unavailable/);
  await p.evaluate(() => (window.fail = false));
  await p.click("#pen");
  await p.click("#pause");
  assert.ok(await p.isHidden("#inkTools"));
  await p.click("#pause");
  await p.waitForSelector("#inkTools");
  assert.equal(await p.getAttribute("#pen", "aria-pressed"), "false");
  assert.ok(await p.isDisabled("#undoInk"));
  await p.click("#record");
  await p.waitForSelector("#inkTools", { state: "hidden" });
});

test("Long drawing sessions retain flattened strokes, undo the newest stroke and clear everything", async t => {
  const p = await open(t, "ink.html");
  await p.waitForSelector("body.drawing");
  const result = await p.evaluate(() => {
    const canvas = document.querySelector("canvas"),
      ctx = canvas.getContext("2d");
    const alpha = (x, y) => ctx.getImageData(2 * x, 2 * y, 1, 1).data[3];
    const click = (clientX, clientY) => {
      const event = { clientX, clientY, button: 0, isPrimary: true, pointerId: 1 };
      canvas.onpointerdown(event);
      canvas.onpointerup(event);
    };
    canvas.setPointerCapture = () => {};
    click(50, 50);
    for (let i = 0; i < 520; i++) click(90, 90);
    click(150, 150);
    const before = [alpha(50, 50), alpha(150, 150)];
    window.applyInk(true, false, "undo");
    const after = [alpha(50, 50), alpha(150, 150)];
    window.applyInk(true, false, "clear");
    return [before, after, [alpha(50, 50), alpha(90, 90)]];
  });
  assert.deepEqual(result, [
    [255, 255],
    [255, 0],
    [0, 0],
  ]);
});
