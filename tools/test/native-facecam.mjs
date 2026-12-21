import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

async function studio(t) {
  const browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 620 } });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    window.calls = [];
    window.frames = [];
    window.media = [];
    const native = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async settings => {
      if (settings.audio) throw Error("Unexpected camera audio");
      if (window.deny) throw Error("Camera unavailable");
      const stream = await native(settings);
      window.media.push(stream);
      if (window.hold)
        await new Promise(resolve => {
          window.approve = resolve;
        });
      return stream;
    };
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [{ id: "display-1", name: "Synthetic" }];
          if (cmd === "face_append") {
            if (window.full) throw Error("Disk full");
            window.frames.push(data.byteLength);
            window.calls.push({ cmd });
            return;
          }
          window.calls.push({ cmd, data });
          if (cmd === "stop") return "/local/movie.mp4";
          if (cmd === "pause") return 1500;
          if (cmd === "active") return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.selectOption("#source", "display-1");
  await page.click("#facePanel summary");
  return page;
}
test("Desktop face camera records video only, remembers layout and releases on pause and stop", async t => {
  const page = await studio(t);
  await page.click("#facePreview");
  await page.waitForSelector("#faceView");
  assert.equal(await page.evaluate(() => window.media[0].getAudioTracks().length), 0);
  await page.check("#faceEnabled");
  await page.check("#faceMirror");
  await page.locator("#faceSize").press("ArrowRight");
  await page.locator("#faceRadius").press("ArrowLeft");
  await page.locator("#faceStage").click({ position: { x: 5, y: 5 } });
  await page.click("#record");
  await page.waitForSelector("body.live");
  await page.waitForFunction(() => window.frames.length > 0);
  assert.deepEqual(
    await page.evaluate(() => window.calls.find(x => x.cmd === "face_begin").data.placement),
    { x: 0, y: 0, mirror: true, radius: 49, size: 27 },
  );
  await page.click("#pause");
  await page.waitForFunction(() => document.querySelector("#pause").textContent === "Resume");
  assert.equal(await page.evaluate(() => window.media[0].getVideoTracks()[0].readyState), "ended");
  await page.click("#pause");
  await page.waitForFunction(
    () =>
      window.media.length === 2 &&
      window.frames.length > 1 &&
      document.body.classList.contains("live"),
  );
  await page.click("#record");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("movie.mp4"),
  );
  const calls = await page.evaluate(() =>
    window.calls
      .map(c => c.cmd)
      .filter(cmd => ["start", "resume", "pause", "face_begin", "face_end", "stop"].includes(cmd)),
  );
  assert.deepEqual(calls, [
    "start",
    "face_begin",
    "face_end",
    "pause",
    "resume",
    "face_begin",
    "face_end",
    "stop",
  ]);
  assert.equal(
    await page.evaluate(() =>
      window.media.every(s => s.getTracks().every(t => t.readyState === "ended")),
    ),
    true,
  );
  assert.equal(await page.isChecked("#faceEnabled"), false);
  await page.reload();
  assert.equal(await page.inputValue("#faceX"), "0");
  assert.equal(await page.inputValue("#faceSize"), "27");
  assert.equal(await page.isChecked("#faceMirror"), true);
  assert.equal(await page.isChecked("#faceEnabled"), false);
  assert.equal(await page.evaluate(() => window.media.length), 0);
});
test("Camera toggles and movement use separate clips without restarting screen capture", async t => {
  const page = await studio(t);
  await page.click("#record");
  await page.waitForSelector("body.live");
  await page.check("#faceEnabled");
  await page.waitForFunction(() => window.frames.length);
  await page.locator("#faceX").press("ArrowLeft");
  await page.waitForFunction(() => window.calls.filter(c => c.cmd === "face_begin").length === 2);
  await page.uncheck("#faceEnabled");
  await page.waitForFunction(() => window.calls.filter(c => c.cmd === "face_end").length === 2);
  await page.check("#faceEnabled");
  await page.waitForFunction(() => window.calls.filter(c => c.cmd === "face_begin").length === 3);
  await page.click("#discard");
  await page.click("#discard");
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "stop"));
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.cmd === "start").length), 1);
  assert.equal(
    await page.evaluate(() => window.calls.filter(c => c.cmd === "face_end").at(-1).data.discard),
    true,
  );
});
test("A pending camera request cannot block Stop or leak a stream after late approval", async t => {
  const page = await studio(t);
  await page.click("#record");
  await page.waitForSelector("body.live");
  await page.evaluate(() => (window.hold = true));
  await page.check("#faceEnabled");
  await page.waitForFunction(() => window.approve !== undefined);
  await page.click("#record");
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "stop"));
  await page.evaluate(() => window.approve());
  await page.waitForFunction(() => window.media[0].getTracks()[0].readyState === "ended");
  assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "face_begin")), false);
});
test("Permission refusal and failed camera writes do not lose the screen recording", async t => {
  const page = await studio(t);
  await page.evaluate(() => (window.deny = true));
  await page.check("#faceEnabled");
  await page.click("#record");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("Camera unavailable"),
  );
  assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "start")), false);
  await page.evaluate(() => {
    window.deny = false;
    window.full = true;
  });
  await page.click("#record");
  await page.waitForSelector("body.live");
  await page.waitForSelector("#faceNotice");
  assert.match(await page.textContent("#faceNotice"), /Disk full/);
  await page.click("#record");
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "stop"));
  assert.equal(
    await page.evaluate(() => window.calls.find(c => c.cmd === "face_end").data.discard),
    true,
  );
});

test("Switch cameras while live, then disconnect without losing the screen", async t => {
  const page = await studio(t);
  await page.evaluate(() => {
    const devices = navigator.mediaDevices;
    const request = devices.getUserMedia.bind(devices);
    devices.enumerateDevices = async () => [
      { kind: "videoinput", deviceId: "second", label: "Camera B" },
    ];
    devices.getUserMedia = settings => {
      window.selected = settings.video.deviceId?.exact;
      delete settings.video.deviceId;
      return request(settings);
    };
  });
  await page.check("#faceEnabled");
  await page.click("#record");
  await page.waitForFunction(() => window.frames.length > 0);
  await page.selectOption("#faceDevice", "second");
  await page.waitForFunction(() => window.calls.filter(c => c.cmd === "face_begin").length === 2);
  assert.equal(await page.evaluate(() => window.selected), "second");
  assert.equal(await page.evaluate(() => window.media[0].active), false);
  await page.evaluate(() => window.media[1].getVideoTracks()[0].dispatchEvent(new Event("ended")));
  await page.waitForFunction(() => window.calls.filter(c => c.cmd === "face_end").length === 2);
  assert.match(await page.textContent("#faceNotice"), /disconnected/);
  assert.equal(await page.isChecked("#faceEnabled"), false);
  await page.click("#record");
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "stop"));
});
