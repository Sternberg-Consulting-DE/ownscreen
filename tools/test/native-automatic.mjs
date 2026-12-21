import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

async function studio(t) {
  const browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.jobs = [];
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          if (cmd === "active") return false;
          if (cmd === "sources") return [{ id: "display-1", name: "Test" }];
          if (cmd === "stop" || cmd === "device_finish") {
            if (window.failSave) throw Error("Recording failed");
            return "/local/original.mp4";
          }
          if (cmd === "name_saved_take") {
            if (window.collision) throw Error("File exists");
            return "/local/renamed.mp4";
          }
          if (cmd === "automatic_transcript") {
            window.jobs.push(data.path);
            data.progress.onmessage(600);
            return new Promise((resolve, reject) => {
              window.complete = resolve;
              window.abort = reject;
            });
          }
          if (cmd === "cancel_automatic") window.abort("Cancelled");
          if (cmd === "read_automatic") return "Fixture transcript";
          if (["summarize", "assistant_status", "upload"].includes(cmd)) window.outbound = true;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.selectOption("#source", "display-1");
  return page;
}

async function choose(page, value) {
  await page.click("#settingsButton");
  if (!(await page.isVisible("#autoSpeech"))) await page.click("#automaticSettings summary");
  await page.selectOption("#autoSpeech", value);
  await page.click("#closeSettings");
}
async function take(page, { discard = false, rename = false } = {}) {
  await page.click("#record");
  await page.waitForSelector("body.live");
  if (rename) await page.fill("#liveName", "Renamed");
  if (discard) {
    await page.click("#discard");
    await page.click("#discard");
  } else await page.click("#record");
  await page.waitForSelector("body.live", { state: "detached" });
  await page.waitForFunction(() => !document.querySelector("#refresh").matches(":disabled"));
}
test("Automatic speech respects meeting scope, save errors, final filenames and cancellation", async t => {
  const page = await studio(t);
  assert.equal(await page.inputValue("#autoSpeech"), "off");
  await page.check("#mic");
  await page.check("#audio");
  await take(page);
  await choose(page, "meetings");
  await page.reload();
  await page.selectOption("#source", "display-1");
  assert.equal(await page.inputValue("#autoSpeech"), "meetings");
  await page.check("#audio");
  await take(page);
  await page.check("#mic");
  await take(page, { discard: true });
  await page.evaluate(() => (window.failSave = true));
  await take(page);
  assert.deepEqual(await page.evaluate(() => window.jobs), []);
  await page.evaluate(() => (window.failSave = false));
  await take(page, { rename: true });
  assert.deepEqual(await page.evaluate(() => window.jobs), ["/local/renamed.mp4"]);
  assert.match(await page.textContent("#autoSpeechStatus"), /minute 10/);
  await page.click("#cancelSpeech");
  assert.match(await page.textContent("#autoSpeechStatus"), /Cancelled/);
  assert.match(await page.textContent("#status"), /renamed.mp4/);
  await page.evaluate(() => (window.collision = true));
  await take(page, { rename: true });
  assert.match(await page.textContent("#status"), /Could not rename/);
  assert.deepEqual(await page.evaluate(() => window.jobs), [
    "/local/renamed.mp4",
    "/local/original.mp4",
  ]);
  await page.evaluate(() => window.complete("/local/original.mp4.transcript.txt"));
  assert.match(await page.textContent("#autoSpeechStatus"), /saved to/);
  await page.evaluate(() => window.openNotes("original.mp4"));
  await page.click("#readSpeech");
  assert.equal(await page.inputValue("#transcript"), "Fixture transcript");
  assert.equal(await page.isDisabled("#readSpeech"), true);
  assert.equal(await page.evaluate(() => !!window.outbound), false);
});
test("All audio includes voice, camera with microphone and single-source screens, excluding silent video", async t => {
  const page = await studio(t);
  await choose(page, "all");
  await take(page);
  await page.check("#mic");
  await take(page);
  await page.selectOption("#captureMode", "camera");
  await page.uncheck("#cameraMic");
  await take(page);
  await page.check("#cameraMic");
  await take(page);
  await page.selectOption("#captureMode", "audio");
  await take(page);
  assert.equal(await page.evaluate(() => window.jobs.length), 3);
  assert.match(await page.textContent("#autoSpeechStatus"), /3 pending/);
});
