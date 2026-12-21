import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

test("Library paginates metadata, searches locally, reuses cuts, and keeps edits after failed export", async t => {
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
    player.onerror = null;
    player.onloadedmetadata();
  });
  await page.click("#videoModeCut");
  await page.click("#videoApplyButton");
  await page.click("#videoUndoButton");
  await page.click("#videoRedoButton");
  await page.click("#effects summary");
  await page.fill("#effects [name=left]", "3");
  await page.click("#exportVideo");
  assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "export_video")), false);
  await page.fill("#effects [name=left]", "20");
  await page.selectOption("#effects [name=speed]", "1.5");
  await page.fill("#effects [name=volume]", "80");
  await page.check("#effects [name=highpass]");
  assert.equal(await page.evaluate(() => document.getElementById("player").playbackRate), 1.5);
  await page.click("#exportVideo");
  await page.waitForFunction(() =>
    document.querySelector("#fileMessage").textContent.includes("unavailable"),
  );
  const data = await page.evaluate(() => window.calls.find(c => c.cmd === "export_video").data);
  assert.equal(data.name, "Demo 34.mp4");
  assert.equal(data.webm, false);
  await page.selectOption("#exportFormat", "webm");
  await page.click("#exportVideo");
  await page.waitForFunction(() =>
    window.calls.some(c => c.cmd === "export_video" && c.data.webm === true),
  );
  assert.deepEqual(data.effects, {
    speed: 1.5,
    volume: 0.8,
    fade: 0,
    normalize: false,
    highpass: true,
    left: 20,
    top: 0,
    right: 0,
    bottom: 0,
  });
  assert.ok(data.parts.reduce((sum, p) => sum + p.end - p.start, 0) < 20);
  assert.equal(await page.isDisabled("#exportVideo"), false);
  await page.click("#back");
  assert.equal(await page.locator("#timeline *").count(), 0);
  assert.equal(await page.locator("#player").getAttribute("src"), null);
});

test("Library filters media, groups selections, searches tags and requires confirmation to trash and restore", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 590 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.moves = [];
    const files = ["Demo.mp4", "Test.png"],
      bin = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "recordings" || cmd === "trash_items")
            return (cmd === "recordings" ? files : bin).map(name => ({
              name,
              modified: 1234,
              size: 1048576,
            }));
          if (cmd === "media_action") {
            window.moves.push(data.action);
            const [from, to] = data.action === "trash" ? [files, bin] : [bin, files];
            to.push(...from.splice(from.indexOf(data.name), 1));
            return data.name;
          }
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.click("#browse");
  await page.waitForSelector("#results button");
  assert.match(await page.textContent("#fileUsage"), /2.0 MB/);
  await page.click("#gridView");
  await page.check("#results.grid input:first-of-type >> nth=0");
  await page.locator("#results input").nth(1).check();
  await page.click("#groupFiles");
  await page.fill("#fileValue", "Team");
  await page.click("#applyFiles");
  await page.selectOption("#fileCollection", "Team");
  await page.selectOption("#fileKind", "image");
  assert.equal(await page.locator("#results button").count(), 1);
  await page.check("#results input");
  await page.click("#tagFiles");
  await page.fill("#fileValue", "urgent");
  await page.click("#applyFiles");
  await page.fill("#find", "urgent");
  await page.check("#results input");
  await page.click("#removeFiles");
  assert.deepEqual(await page.evaluate(() => window.moves), []);
  await page.click("#applyFiles");
  await page.click("#showTrash");
  await page.check("#results input");
  await page.click("#removeFiles");
  await page.click("#applyFiles");
  await page.click("#showTrash");
  await page.fill("#find", "urgent");
  assert.match(await page.textContent("#results"), /Test.png/);
  assert.deepEqual(await page.evaluate(() => window.moves), ["trash", "restore"]);
});

test("Music selection is local, cancellable, validated and reset when leaving the editor", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 580 } });
  page.setDefaultTimeout(5000);
  await page.route("https://studio.test/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (path === "fixture") return route.fulfill({ status: 204 });
    return route.fulfill({
      path: fileURLToPath(new URL("../../standalone/native/ui/" + path, import.meta.url)),
    });
  });
  await page.addInitScript(() => {
    window.exports = [];
    window.__TAURI__ = {
      core: {
        convertFileSrc: p => p,
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "recordings") return [{ name: "Sample.mp4", size: 10, modified: 1 }];
          if (cmd === "choose_music")
            return window.cancelMusic ? null : [42, "/fixture", "Music <test>.wav"];
          if (cmd === "playback") return "/fixture";
          if (cmd === "export_video") {
            window.exports.push(data);
            throw Error("Failed");
          }
          return false;
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.click("#browse");
  const open = async () => {
    await page.click("#results button");
    await page.waitForFunction(() => document.querySelector("#player").onloadedmetadata);
    await page.evaluate(() => {
      const video = document.querySelector("#player");
      Object.defineProperty(video, "duration", { value: 10, configurable: true });
      video.onerror = null;
      video.onloadedmetadata();
    });
    await page.click("#effects summary");
  };
  await open();
  await page.click("#pickMusic");
  assert.equal(await page.textContent("#musicName"), "Music <test>.wav");
  await page.fill("#musicVolume", "34");
  await page.check("#musicDuck");
  assert.equal(await page.evaluate(() => document.querySelector("#musicSample").volume), 0.34);
  await page.evaluate(() => (window.cancelMusic = true));
  await page.click("#pickMusic");
  assert.equal(await page.isVisible("#musicOptions"), true);
  await page.fill("#musicVolume", "101");
  await page.click("#exportVideo");
  assert.equal(await page.evaluate(() => window.exports.length), 0);
  await page.fill("#musicVolume", "34");
  await page.click("#exportVideo");
  assert.deepEqual(await page.evaluate(() => window.exports[0].effects.music), {
    id: 42,
    level: 34,
    duck: true,
  });
  await page.click("#removeMusic");
  assert.equal(await page.getAttribute("#musicSample", "src"), null);
  await page.click("#exportVideo");
  assert.equal(await page.evaluate(() => window.exports[1].effects.music), undefined);
  await page.evaluate(() => (window.cancelMusic = false));
  await page.click("#pickMusic");
  await page.click("#resetEffects");
  assert.equal(await page.isVisible("#musicOptions"), false);
  await page.click("#pickMusic");
  await page.click("#back");
  await open();
  assert.equal(await page.isVisible("#musicOptions"), false);
});
