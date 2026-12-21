import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

test("Library renders visible image and video frames, drops stale requests and skips audio and trash", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 940, height: 770 } });
  page.setDefaultTimeout(5000);
  await page.route("https://studio.test/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({
      path: fileURLToPath(new URL("../../standalone/native/ui/" + path, import.meta.url)),
    });
  });
  await page.addInitScript(() => {
    const files = [
      "Picture.png",
      "Demo.webm",
      "Sound.m4a",
      "Broken.jpg",
      ...Array.from({ length: 10000 }, (_, i) => i + ".png"),
    ].map(name => ({ name, size: 90, modified: 1000 }));
    window.requests = [];
    window.__TAURI__ = {
      core: {
        convertFileSrc: path => path,
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "recordings" || cmd === "trash_items") return files;
          if (cmd === "playback" || cmd === "library_image") {
            window.requests.push(data.name);
            if (data.name === "Broken.jpg") throw Error("missing");
            await window.gate;
            return cmd === "playback" ? window.movie : window.picture;
          }
          return false;
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "red";
    ctx.fillRect(0, 0, 640, 360);
    window.picture = await (await new Promise(resolve => canvas.toBlob(resolve))).arrayBuffer();
    // captureStream may snapshot the canvas synchronously. Paint the video
    // before attaching the stream so its first frame is never the red still.
    ctx.fillStyle = "blue";
    ctx.fillRect(0, 0, 640, 360);
    const stream = canvas.captureStream(10);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
    const chunks = [];
    recorder.ondataavailable = e => chunks.push(e.data);
    const done = new Promise(resolve => (recorder.onstop = resolve));
    recorder.start();
    ctx.fillRect(0, 0, 640, 360);
    await new Promise(resolve => setTimeout(resolve, 250));
    recorder.stop();
    await done;
    stream.getTracks().forEach(track => track.stop());
    window.movie = URL.createObjectURL(new Blob(chunks, { type: "video/webm" }));
    window.gate = new Promise(resolve => (window.unlock = resolve));
  });
  await page.click("#browse");
  await page.waitForFunction(() => window.requests.length >= 2);
  assert.deepEqual(await page.evaluate(() => window.requests), ["Picture.png", "Demo.webm"]);
  await page.evaluate(() => window.unlock());
  const frame = name => page.locator('[data-name="' + name + '"] canvas');
  const pixel = name =>
    frame(name).evaluate(c => [
      c.width,
      c.height,
      ...c.getContext("2d").getImageData(10, 10, 1, 1).data,
    ]);
  assert.deepEqual(await pixel("Picture.png"), [320, 180, 255, 0, 0, 255]);
  assert.ok((await pixel("Demo.webm"))[4] > 230);
  assert.equal(await page.evaluate(() => window.requests.includes("25.png")), false);
  await page.locator('[data-name="25.png"]').scrollIntoViewIfNeeded();
  await frame("25.png").waitFor();
  await frame("Picture.png").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.requests.includes("Sound.m4a")), false);
  await page.click("#gridView");
  // The first viewport can already have requested the broken image. Start
  // this check with no observed rows so only the new filter can satisfy it.
  await page.fill("#find", "no matching file");
  assert.equal(await page.locator("#results button").count(), 0);
  await page.evaluate(() => {
    window.requests = [];
  });
  await page.fill("#find", "Broken");
  await page.waitForFunction(() => window.requests.includes("Broken.jpg"));
  assert.equal(await page.locator("#results button").count(), 1);
  await page.evaluate(() => {
    window.requests = [];
    window.gate = new Promise(resolve => (window.unlock = resolve));
  });
  await page.fill("#find", "Picture");
  await page.waitForFunction(() => window.requests.includes("Picture.png"));
  await page.fill("#find", "Demo");
  await page.waitForFunction(() => window.requests.includes("Demo.webm"));
  await page.fill("#find", "25.png");
  await page.locator('[data-name="25.png"]').waitFor();
  await page.evaluate(
    () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  assert.deepEqual(await page.evaluate(() => window.requests), ["Picture.png", "Demo.webm"]);
  await page.click("#showTrash");
  await page.waitForSelector("#results button");
  await page.evaluate(() => window.unlock());
  await page.waitForFunction(
    () => document.querySelector("#libraryTitle").textContent === "OwnScreen trash",
  );
  assert.equal(await page.locator(".filePreview").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.requests), ["Picture.png", "Demo.webm"]);
  await page.click("#closeLibrary");
  assert.equal(await page.locator("#results canvas").count(), 0);
});
