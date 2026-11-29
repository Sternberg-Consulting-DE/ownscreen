import { chromium, firefox, webkit } from "@playwright/test";
import { writeFile, mkdir } from "node:fs/promises";
import { fakeMediaScript } from "../tests/media-fixture.js";
const results = [];
for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
  console.log("Probing", name);
  const browser = await engine.launch();
  try {
    const context = await browser.newContext();
    await context.addInitScript(fakeMediaScript);
    const page = await context.newPage();
    const sample = [];
    for (const mimeType of [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4",
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
    ]) {
      await page.goto("http://127.0.0.1:5839");
      const supported = await page.evaluate(
        (m) => MediaRecorder.isTypeSupported(m),
        mimeType,
      );
      if (!supported) {
        sample.push({ mimeType, supported });
        continue;
      }
      await page.locator("#countdownSelect").selectOption("0");
      await page.locator("#autoStartToggle").uncheck();
      await page.locator("#sourceButton").click();
      await page.evaluate((m) => {
        getSupportedMimeType = () => m;
      }, mimeType);
      await page.locator("#recordButton").click();
      await page.waitForFunction(() => state.recorder?.state === "recording");
      await page.waitForTimeout(2200);
      await page.evaluate(() => state.recorder.requestData());
      await page.waitForTimeout(200);
      const before = await page.evaluate(async () => {
        await state.chunkWrites;
        return RecordingStore.get(state.recoveryId);
      });
      await page.locator("#stopButton").click();
      await page.waitForFunction(() => state.lastBlob?.size > 0, {
        timeout: 10000,
      });
      sample.push({
        mimeType,
        supported,
        durableBytesBeforeStop: before.bytes,
        chunkCountBeforeStop: before.nextSeq,
        totalBytes: await page.evaluate(() => state.lastBlob.size),
      });
    }
    results.push({ browser: name, version: browser.version(), sample });
  } finally {
    await browser.close();
  }
}
await mkdir("verification", { recursive: true });
await writeFile(
  "verification/codecs.json",
  JSON.stringify(
    {
      date: new Date().toISOString(),
      source:
        "Application capture path with synthetic 1280x720 display, microphone/system audio, selected 24 fps and 2.5 Mbps. 2.4-second capture, requestData at 2.2 seconds. Chunk bytes committed to IndexedDB before Stop.",
      results,
    },
    null,
    2,
  ) + "\n",
);
console.log(JSON.stringify(results, null, 2));
