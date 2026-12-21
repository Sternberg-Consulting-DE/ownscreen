import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

test("Audio consent, track review, partial failure, stop and explicit resume", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 580 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.sent = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, args) => {
          if (cmd === "sources") return [];
          if (cmd === "api_key") return true;
          if (cmd === "speech_clip") {
            const { request: r } = args;
            window.sent.push(r);
            if (!r.offset)
              await new Promise(resolve => {
                window.releaseSpeech = resolve;
              });
            if (window.sent.length === 2) throw Error("Usage limit");
            return {
              revision: "abc",
              segments: [
                { text: r.offset ? "Second" : "First", start: r.offset + 0.5, end: r.offset + 3 },
              ],
              next: r.offset ? null : 120,
            };
          }
          if (cmd === "local_only") return !!args?.enabled;
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.evaluate(() => window.openNotes("fixture.mp4"));
  assert.ok(await page.isHidden("#onlineSpeech"));
  await page.selectOption("#provider", "anthropic");
  assert.ok(await page.isHidden("#onlineSpeech"));
  await page.selectOption("#provider", "gemini");
  await page.click("#onlineSpeech summary");
  assert.equal(await page.innerText("#speechFile"), "fixture.mp4");
  await page.check("#speechConsent");
  await page.selectOption("#remoteTrack", "system");
  assert.ok(await page.isDisabled("#sendSpeech"));
  await page.check("#speechTimes");
  await page.selectOption("#speechLanguage", "de");
  assert.equal(await page.evaluate(() => window.sent.length), 0);
  await page.check("#speechConsent");
  await page.click("#sendSpeech");
  await page.waitForFunction(() => !!window.releaseSpeech);
  await page.click("#stopSpeech");
  await page.evaluate(() => window.releaseSpeech());
  await page.waitForSelector("#speechConsent:enabled");
  assert.equal(await page.inputValue("#transcript"), "[00:00:00.500] First");
  assert.deepEqual(await page.evaluate(() => window.sent), [
    {
      provider: "gemini",
      track: "system",
      model: "gemini-2.5-flash",
      name: "fixture.mp4",
      language: "de",
      consent: true,
      offset: 0,
      revision: null,
    },
  ]);
  assert.ok(await page.isDisabled("#sendSpeech"));
  await page.selectOption("#remoteTrack", "microphone");
  assert.ok(await page.isDisabled("#speechConsent"));
  await page.selectOption("#remoteTrack", "system");
  await page.check("#speechConsent");
  await page.click("#sendSpeech");
  assert.match(await page.innerText("#remoteProgress"), /Usage limit/);
  assert.equal(await page.inputValue("#transcript"), "[00:00:00.500] First");
  assert.ok(await page.isDisabled("#sendSpeech"));
  await page.check("#speechConsent");
  await page.click("#sendSpeech");
  assert.equal(await page.inputValue("#transcript"), "[00:00:00.500] First\n[00:02:00.500] Second");
  assert.deepEqual(await page.evaluate(() => window.sent.map(r => [r.offset, r.revision])), [
    [0, null],
    [120, "abc"],
    [120, "abc"],
  ]);
  assert.ok(await page.isDisabled("#speechConsent"));
  await page.check("#localOnly");
  assert.ok(await page.isHidden("#onlineSpeech"));
});
