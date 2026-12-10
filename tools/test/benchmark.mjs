import { chromium } from "@playwright/test";
import {
  mkdtemp,
  writeFile,
  mkdir,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, execFileSync } from "node:child_process";
const temporary = await mkdtemp(join(tmpdir(), "screenrec-bench-"));
const git = "/Library/Developer/CommandLineTools/usr/bin/git";
// Compare against BENCHMARK_BASELINE (a commit or tag), by default the v0.1.0 release.
const baselineRef = process.env.BENCHMARK_BASELINE || "v0.1.0";
const baseline = join(temporary, "baseline");
await mkdir(baseline);
for (const f of [
  "companion/server.mjs",
  "companion/web/app.js",
  "companion/web/index.html",
  "styles.css",
  "package.json",
])
  await writeFile(
    join(baseline, f),
    execFileSync(git, ["show", `${baselineRef}:${f}`]),
  );
await symlink(resolve("node_modules"), join(baseline, "node_modules"));
const start = async (cwd, port) => {
  const child = spawn(
    process.execPath,
    ["companion/server.mjs", "--port", String(port)],
    {
      cwd,
      env: {
        ...process.env,
        LOCAL_MODE: "1",
        PUBLIC_APP_URL: `http://127.0.0.1:${port}`,
        RECORDINGS_DIR: join(temporary, "media" + port),
        DISK_RESERVE_GB: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  await new Promise((ok, no) => {
    child.stdout.on("data", (x) => {
      if (x.toString().includes("Screen Recorder running")) ok();
    });
    child.on("exit", () => no(new Error("Benchmark server failed")));
  });
  return child;
};
const a = await start(baseline, 5878),
  b = await start(resolve("."), 5879);
const browser = await chromium.launch();
const cdp = await browser.newBrowserCDPSession();
const results = [];
const cpu = async () => {
  const data = await cdp.send("SystemInfo.getProcessInfo");
  return data.processInfo.reduce((n, p) => n + p.cpuTime, 0);
};
try {
  for (const [version, path, format, mode] of [
    ["baseline", 5878, "mp4", "full"],
    ["baseline", 5878, "webm", "full"],
    ["updated", 5879, "mp4", "full"],
    ["updated", 5879, "webm", "full"],
    ["updated", 5879, "webm", "crop-worker"],
    ["updated", 5879, "webm", "crop-fallback"],
  ]) {
    const context = await browser.newContext({
      viewport: { width: 1400, height: 950 },
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 720;
      window.__benchmarkCanvas = canvas;
      const ctx = canvas.getContext("2d");
      let f = 0;
      const draw = () => {
        ctx.fillStyle = "#17202a";
        ctx.fillRect(0, 0, 1280, 720);
        ctx.fillStyle = "white";
        ctx.font = "28px sans-serif";
        ctx.fillText(
          "Readable document text: Invoice 0123456789 / €1,234.56",
          30,
          70,
        );
        ctx.fillStyle = "#fa8131";
        ctx.fillRect((f++ * 9) % 1100, 230, 130, 180);
      };
      draw();
      setInterval(draw, 1000 / 30);
      navigator.mediaDevices.getDisplayMedia = async () =>
        canvas.captureStream(30);
    });
    await page.goto(`http://127.0.0.1:${path}/`);
    page.on("dialog", (d) => d.accept());
    await page.locator("#micToggle").uncheck();
    await page.locator("#systemAudioToggle").uncheck();
    await page.locator("#countdownSelect").selectOption("0");
    await page.locator("#autoStartToggle").uncheck();
    await page.locator("#frameRateSelect").selectOption("24");
    await page
      .locator("#bitrateSelect")
      .selectOption(version === "baseline" ? "3500000" : "2500000");
    await page.locator("#formatSelect").selectOption(format);
    await page.locator("#sourceButton").click();
    await page.waitForFunction(() => state.sourceReady);
    await page.evaluate(() => {
      window.__draws = 0;
      const old = drawCurrentFrame;
      drawCurrentFrame = (...args) => {
        window.__draws++;
        return old(...args);
      };
    });
    if (mode.startsWith("crop"))
      await page.evaluate((fallback) => {
        setAreaMode("crop");
        state.cropRect = { x: 0, y: 0, w: 1, h: 0.75 };
        if (fallback) window.MediaStreamTrackGenerator = undefined;
      }, mode === "crop-fallback");
    const reference = await page.evaluate(() =>
      window.__benchmarkCanvas.toDataURL("image/png"),
    );
    await writeFile(
      join(temporary, "reference.png"),
      Buffer.from(reference.split(",")[1], "base64"),
    );
    const initialCPU = await cpu(),
      wall = Date.now();
    await page.locator("#recordButton").click();
    await page.waitForFunction(() => state.recorder?.state === "recording");
    await page.waitForTimeout(4000);
    await page.locator("#stopButton").click();
    await page.waitForFunction(() => state.lastBlob?.size > 0);
    const elapsed = (Date.now() - wall) / 1000,
      cpuSeconds = (await cpu()) - initialCPU;
    const details = await page.evaluate(async () => ({
      bytes: state.lastBlob.size,
      mimeType: state.lastBlob.type,
      draws: window.__draws,
      capturePath: state.capturePath || "canvas",
      workerFrames: state.workerFrames || 0,
      data: Array.from(new Uint8Array(await state.lastBlob.arrayBuffer())),
    }));
    const output = join(temporary, version + "-" + mode + "." + format);
    await writeFile(output, Buffer.from(details.data));
    let ssim = null;
    // FFmpeg writes SSIM to stderr, so capture it through a child result.
    const ss = await new Promise((ok) => {
      const p = spawn("ffmpeg", [
        "-hide_banner",
        "-i",
        output,
        "-i",
        join(temporary, "reference.png"),
        "-filter_complex",
        "[0:v]crop=1200:120:0:0[a];[1:v]crop=1200:120:0:0[b];[a][b]ssim",
        "-frames:v",
        "1",
        "-f",
        "null",
        "-",
      ]);
      let stderr = "";
      p.stderr.on("data", (x) => (stderr += x));
      p.on("close", () => ok(stderr));
    });
    ssim = Number(/All:([\d.]+)/.exec(ss)?.[1]) || null;
    results.push({
      version,
      format,
      mode,
      mimeType: details.mimeType,
      capturePath: details.capturePath,
      durationSeconds: elapsed,
      cpuSeconds,
      cpuPercentOneCore: Math.round((cpuSeconds / elapsed) * 100),
      bytes: details.bytes,
      renderedFrames: details.draws + details.workerFrames,
      renderFrequency: (details.draws + details.workerFrames) / elapsed,
      textSSIM: ssim,
    });
    await context.close();
  }
  await mkdir("verification", { recursive: true });
  await writeFile(
    "verification/benchmark.json",
    JSON.stringify(
      {
        date: new Date().toISOString(),
        browser: browser.version(),
        platform: process.platform,
        source:
          "Synthetic 1280x720 document text and moving rectangle at 30 fps. Four-second captures; browser-process CPU via CDP. Baseline 3.5 Mbps, updated 2.5 Mbps, both selected 24 fps. SSIM of static text region.",
        results,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  a.kill();
  b.kill();
  await rm(temporary, { recursive: true, force: true });
}
