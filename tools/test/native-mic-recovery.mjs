import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

test("Mic loss keeps the same file, reconnects only on request and preserves mute", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 580 } });
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    window.calls = [];
    window.inputs = [];
    window.chunks = [];
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: "audioinput", label: "Test device", deviceId: "test" },
    ];
    navigator.mediaDevices.getUserMedia = async opts => {
      window.inputs.push(opts);
      if (window.deny) throw Error("denied");
      const context = new AudioContext();
      const node = context.createOscillator(),
        dest = context.createMediaStreamDestination();
      node.frequency.value = window.frequency || 440;
      node.connect(dest);
      node.start();
      window.currentMic = dest.stream.getAudioTracks()[0];
      if (window.late)
        await new Promise(resolve => {
          window.grant = resolve;
        });
      return dest.stream;
    };
    window.lose = () => {
      const track = window.currentMic;
      track.stop();
      track.dispatchEvent(new Event("ended"));
    };
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "device_append") {
            window.chunks.push(data);
            return;
          }
          window.calls.push(cmd);
          if (cmd === "sources") return [];
          if (cmd === "device_finish") return "demo";
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.selectOption("#captureMode", "audio");
  await page.click("#testDevices");
  await page.waitForSelector("#micLevel");
  await page.evaluate(() => window.lose());
  assert.ok(await page.isHidden("#micLevel"));
  await page.click("#record");
  await page.waitForSelector("body.live");
  await page.waitForFunction(() => window.chunks.length > 0);
  await page.click("#muteDevice");
  await page.evaluate(() => window.lose());
  await page.waitForSelector("#recoverMic");
  assert.equal(await page.evaluate(() => window.inputs.length), 2);
  await page.click("#pause");
  await page.click("#recoverMic");
  assert.ok(await page.isDisabled("#connectMic"));
  await page.selectOption("#replacementMic", "test");
  await page.evaluate(() => {
    window.deny = true;
  });
  await page.click("#connectMic");
  await page.waitForFunction(() =>
    document.querySelector("#replaceStatus").textContent.includes("Could not"),
  );
  await page.evaluate(() => {
    window.deny = false;
    window.frequency = 880;
  });
  await page.click("#connectMic");
  await page.waitForSelector("#muteDevice");
  assert.equal(await page.evaluate(() => window.currentMic.enabled), false);
  assert.equal(await page.innerText("#muteDevice"), "Unmute");
  assert.deepEqual(await page.evaluate(() => window.inputs.at(-1)), {
    video: false,
    audio: { deviceId: { exact: "test" }, echoCancellation: await page.isChecked("#cancelEcho") },
  });
  await page.click("#pause");
  await delay(650);
  await page.click("#muteDevice");
  await delay(1100);
  await page.evaluate(() => {
    window.lose();
    window.late = true;
  });
  await page.click("#recoverMic");
  await page.selectOption("#replacementMic", "default");
  await page.click("#connectMic");
  await page.waitForFunction(() => !!window.grant);
  await page.click("#cancelMic");
  await page.click("#record");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("Saved to demo"),
  );
  await page.evaluate(() => window.grant());
  await page.waitForFunction(() => window.currentMic.readyState === "ended");
  assert.ok(await page.isHidden("#recoverMic"));
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => /^device_/.test(c))), [
    "device_begin",
    "device_finish",
  ]);
  const data = await page.evaluate(async () =>
    Array.from(new Uint8Array(await new Blob(window.chunks).arrayBuffer())),
  );
  const pcm = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", "pipe:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"],
    { input: Buffer.from(data) },
  );
  const frequencies = [];
  for (let pos = 0; pos + 3200 <= pcm.length; pos += 3200) {
    let crossings = 0,
      peak = 0;
    for (let i = pos + 2; i < pos + 3200; i += 2) {
      const value = pcm.readInt16LE(i);
      peak = Math.max(peak, Math.abs(value));
      if (pcm.readInt16LE(i - 2) < 0 && value >= 0) crossings++;
    }
    frequencies.push(peak < 100 ? 0 : crossings * 5);
  }
  const first = frequencies.findIndex(n => Math.abs(n - 440) < 25),
    silent = frequencies.indexOf(0, first + 1),
    last = frequencies.findIndex(n => Math.abs(n - 880) < 25);
  assert.ok(first >= 0 && silent > first && last > silent, JSON.stringify(frequencies));
});
