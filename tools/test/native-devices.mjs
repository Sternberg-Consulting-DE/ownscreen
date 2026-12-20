import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

for (const mode of ["audio", "camera"]) {
  test(mode + " captures only requested fake devices, mutes, pauses and closes tracks", async t => {
    const browser = await chromium.launch({
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 640, height: 720 } });
    page.setDefaultTimeout(10000);
    await page.addInitScript(() => {
      window.calls = [];
      window.sizes = [];
      const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => {
        window.media = await getMedia(constraints);
        return window.media;
      };
      window.__TAURI__ = {
        core: {
          invoke: async (cmd, data) => {
            if (cmd === "device_append") {
              window.sizes.push(data.byteLength);
              return;
            }
            window.calls.push({ cmd, data });
            if (cmd === "sources") return [];
            if (cmd === "device_finish") return "fixture";
          },
        },
      };
    });
    await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
    await page.selectOption("#captureMode", mode);
    await page.click("#testDevices");
    await page.waitForSelector("#micLevel");
    assert.equal(await page.isVisible("#cameraView"), mode === "camera");
    assert.equal(
      await page.evaluate(() => window.media.getVideoTracks().length),
      mode === "camera" ? 1 : 0,
    );
    assert.equal(
      await page.evaluate(() => window.calls.some(c => c.cmd === "device_begin")),
      false,
    );
    await page.click("#record");
    await page.waitForSelector("body.live");
    await page.click("#muteDevice");
    assert.equal(await page.evaluate(() => window.media.getAudioTracks()[0].enabled), false);
    await page.click("#muteDevice");
    assert.equal(await page.evaluate(() => window.media.getAudioTracks()[0].enabled), true);
    await page.click("#pause");
    await page.click("#pause");
    await page.waitForFunction(() => window.sizes.some(n => n > 0));
    await page.click("#record");
    await page.waitForFunction(() =>
      document.getElementById("status").textContent.includes("Saved to fixture"),
    );
    assert.equal(
      await page.evaluate(() =>
        window.media.getTracks().every(track => track.readyState === "ended"),
      ),
      true,
    );
    const calls = await page.evaluate(() => window.calls);
    assert.equal(calls.find(c => c.cmd === "device_begin").data.audio, mode === "audio");
    assert.equal(calls.find(c => c.cmd === "device_finish").data.discard, false);
    assert.equal(
      calls.some(c => c.cmd === "start"),
      false,
    );
  });
}
