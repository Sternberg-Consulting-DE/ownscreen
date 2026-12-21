import { test } from "node:test";
import assert from "node:assert/strict";
import { captions } from "../../standalone/native/ui/captions.js";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
const sample = "[00:00:00.000] Start\n[00:00:03.000 - 00:00:05.000] Hello world";
test("Subtitles use source timestamps or selected intervals and speed", () => {
  assert.match(captions(sample, "srt"), /00:00:00,000 --> 00:00:03,000/);
  const result = captions(sample, "vtt", [{ start: 3, end: 5, rate: 2 }]);
  assert.match(result, /WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello world/);
  assert.doesNotMatch(result, /Start/);
  for (const input of ["", "Bad", "[00:00:04 - 00:00:01] Hi", sample + "\n[00:00:04] Overlap"])
    assert.throws(() => captions(input, "srt"));
  assert.throws(() => captions(sample, "vtt", [{ start: 9, end: 10 }]));
});
test("Subtitle edits are exported locally and do not send the transcript", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route("https://studio.test/**", route =>
    route.fulfill({
      path: fileURLToPath(
        new URL(
          "../../standalone/native/ui/" + new URL(route.request().url()).pathname.slice(1),
          import.meta.url,
        ),
      ),
    }),
  );
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "sources") return [];
          if (cmd === "save_captions") return "Test." + data.format;
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.evaluate(() => window.openNotes("test.mp4", [{ start: 3, end: 5, rate: 2 }]));
  await page.fill("#transcript", sample);
  await page.click("#captions summary");
  await page.check("#editedCaptions");
  await page.click("#saveVtt");
  await page.waitForFunction(() =>
    document.querySelector("#notesState").textContent.includes("Test.vtt"),
  );
  const calls = await page.evaluate(() => window.calls);
  assert.equal(
    calls.some(c => c.cmd === "summarize"),
    false,
  );
  assert.match(calls.find(c => c.cmd === "save_captions").data.data, /Hello world/);
});
