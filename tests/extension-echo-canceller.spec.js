import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

// The echo canceller cannot be judged by ear in CI. A synthetic meeting is
// rendered through the real worklet in Chromium instead: far-end speech, its
// echo through a room with a slightly overdriven speaker, and the user talking
// over it. Echo reduction (ERLE) and the user's own level are then measured.
const extension = new URL("../chrome-extension/", import.meta.url);

test.beforeEach(async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The extension runs in Chrome only.");
  await page.route("**/extension-ui/**", async route => {
    const name = new URL(route.request().url()).pathname.replace("/extension-ui/", "");
    if (!/^[a-z0-9/._-]+$/i.test(name) || name.includes("..")) return route.abort();
    const contentType = name.endsWith(".wasm") ? "application/wasm" : name.endsWith(".html") ? "text/html" : "application/javascript";
    const body = name === "blank.html" ? "<!doctype html><title>AEC</title>" : await readFile(new URL(name, extension));
    await route.fulfill({ contentType, body });
  });
  await page.goto("/extension-ui/blank.html");
});

async function render(page, { echoDelayMs, microphoneDelayMs = 0, cancel = true }) {
  return page.evaluate(async ({ echoDelayMs, microphoneDelayMs, cancel }) => {
    const rate = 48000, seconds = 12, length = rate * seconds;
    let seed = 7; const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff * 2 - 1; };
    const far = new Float32Array(length), near = new Float32Array(length), mic = new Float32Array(length);
    // Far end: bursts of band-limited noise, like syllables with pauses.
    let low = 0;
    for (let i = 0; i < length; i++) {
      low = 0.7 * low + 0.3 * noise();
      far[i] = (Math.floor(i / (rate * 0.7)) % 3 !== 2 ? 0.3 : 0) * low * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * i / rate));
    }
    // Near end: the user talks over the far end from 8 to 10 seconds.
    for (let i = 8 * rate; i < 10 * rate; i++) near[i] = 0.2 * Math.sin(2 * Math.PI * 220 * i / rate) * Math.sin(2 * Math.PI * 3 * i / rate);
    const room = [0.5, 0, 0, 0.2, 0, 0.1, -0.05], delay = Math.round(echoDelayMs * rate / 1000);
    for (let i = 0; i < length; i++) {
      let echo = 0;
      for (let k = 0; k < room.length; k++) { const j = i - delay - k * 48; if (j >= 0 && j < length) echo += room[k] * far[j]; }
      mic[i] = Math.tanh(1.5 * echo) / 1.5 + near[i] + 0.001 * noise();
    }
    // A negative delay means the captured reference arrives after its echo.
    const reference = new Float32Array(length);
    const lag = Math.max(0, -delay);
    reference.set(far.subarray(0, length - lag), lag);
    if (delay < 0) for (let i = 0; i < length; i++) {
      let echo = 0;
      for (let k = 0; k < room.length; k++) { const j = i - k * 48; if (j >= 0) echo += room[k] * far[j]; }
      mic[i] = Math.tanh(1.5 * echo) / 1.5 + near[i] + 0.001 * noise();
    }
    const context = new OfflineAudioContext(1, length, rate);
    const buffer = data => { const value = context.createBuffer(1, length, rate); value.copyToChannel(data, 0); const node = context.createBufferSource(); node.buffer = value; return node; };
    const referenceNode = buffer(reference), micNode = buffer(mic);
    if (cancel) {
      // Playwright cannot route worklet requests, so the two modules are
      // loaded as blobs; inside the extension they load from its own URLs.
      const blob = text => URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
      const vendor = blob(await (await fetch("/extension-ui/vendor/aec3/webrtcaec3.mjs")).text());
      const worklet = (await (await fetch("/extension-ui/echo-canceller-worklet.js")).text()).replace("./vendor/aec3/webrtcaec3.mjs", vendor);
      await context.audioWorklet.addModule(blob(worklet));
      const wasm = await (await fetch("/extension-ui/vendor/aec3/webrtcaec3.wasm")).arrayBuffer();
      const node = new AudioWorkletNode(context, "ownscreen-echo-canceller", { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1],
        processorOptions: { wasm, microphoneDelayMs } });
      await new Promise((resolve, reject) => { node.port.onmessage = ({ data }) => data.type === "ready" ? resolve() : reject(new Error(data.message)); });
      referenceNode.connect(node, 0, 0); micNode.connect(node, 0, 1); node.connect(context.destination);
    } else micNode.connect(context.destination);
    referenceNode.start(); micNode.start();
    const out = (await context.startRendering()).getChannelData(0);
    // Compare like with like: the output is late by the worklet's latency.
    const shift = cancel ? Math.round(microphoneDelayMs * rate / 1000) + 480 : 0;
    const energy = (data, from, to, offset = 0) => { let sum = 0; for (let i = from * rate; i < to * rate; i++) sum += (data[i + offset] || 0) ** 2; return sum; };
    return {
      erle: 10 * Math.log10(energy(mic, 4, 8) / energy(out, 4, 8, shift)),
      nearLevel: 10 * Math.log10(energy(out, 8.5, 9.5, shift) / energy(near, 8.5, 9.5)),
    };
  }, { echoDelayMs, microphoneDelayMs, cancel });
}

for (const echoDelayMs of [20, 150, 350]) {
  test(`removes speaker echo arriving ${echoDelayMs} ms after the source and keeps the user's voice`, async ({ page }) => {
    const result = await render(page, { echoDelayMs });
    expect(result.erle).toBeGreaterThan(25);
    expect(Math.abs(result.nearLevel)).toBeLessThan(3);
  });
}

test("waits for a system-audio reference that arrives after its echo", async ({ page }) => {
  const late = await render(page, { echoDelayMs: -40 });
  const delayed = await render(page, { echoDelayMs: -40, microphoneDelayMs: 60 });
  expect(late.erle).toBeLessThan(15);
  expect(delayed.erle).toBeGreaterThan(25);
  expect(Math.abs(delayed.nearLevel)).toBeLessThan(3);
});

test("without cancellation the echo stays (control for the measurement)", async ({ page }) => {
  const result = await render(page, { echoDelayMs: 150, cancel: false });
  expect(Math.abs(result.erle)).toBeLessThan(1);
});

test("a reset or flush never lets earlier microphone sound into the recording", async ({ page }) => {
  for (const type of ["reset", "flush"]) {
    const after = await page.evaluate(async ({ type }) => {
      const rate = 48000, length = rate * 3;
      const blob = text => URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
      const vendor = blob(await (await fetch("/extension-ui/vendor/aec3/webrtcaec3.mjs")).text());
      const worklet = (await (await fetch("/extension-ui/echo-canceller-worklet.js")).text()).replace("./vendor/aec3/webrtcaec3.mjs", vendor);
      const context = new OfflineAudioContext(1, length, rate);
      await context.audioWorklet.addModule(blob(worklet));
      const wasm = await (await fetch("/extension-ui/vendor/aec3/webrtcaec3.wasm")).arrayBuffer();
      const node = new AudioWorkletNode(context, "ownscreen-echo-canceller", { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1],
        processorOptions: { wasm, microphoneDelayMs: 60 } });
      await new Promise(resolve => { node.port.onmessage = ({ data }) => data.type === "ready" && resolve(); });
      // The microphone talks for two seconds, then the old device is gone.
      const data = new Float32Array(length);
      for (let i = 0; i < 2 * rate; i++) data[i] = 0.3 * Math.sin(2 * Math.PI * 300 * i / rate);
      const buffer = context.createBuffer(1, length, rate); buffer.copyToChannel(data, 0);
      const source = context.createBufferSource(); source.buffer = buffer; source.connect(node, 0, 1); source.start();
      node.connect(context.destination);
      context.suspend(2).then(async () => {
        node.port.postMessage({ type });
        await new Promise(resolve => setTimeout(resolve, 100));
        await context.resume();
      });
      const out = (await context.startRendering()).getChannelData(0);
      let energy = 0; for (let i = 2 * rate + 128; i < 2.2 * rate; i++) energy += out[i] ** 2;
      return energy;
    }, { type });
    expect(after, type).toBeLessThan(1e-4);
  }
});

test("without a microphone the canceller adds no noise of its own", async ({ page }) => {
  const energy = await page.evaluate(async () => {
    const rate = 48000, length = rate * 3;
    const blob = text => URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
    const vendor = blob(await (await fetch("/extension-ui/vendor/aec3/webrtcaec3.mjs")).text());
    const worklet = (await (await fetch("/extension-ui/echo-canceller-worklet.js")).text()).replace("./vendor/aec3/webrtcaec3.mjs", vendor);
    const context = new OfflineAudioContext(1, length, rate);
    await context.audioWorklet.addModule(blob(worklet));
    const wasm = await (await fetch("/extension-ui/vendor/aec3/webrtcaec3.wasm")).arrayBuffer();
    const node = new AudioWorkletNode(context, "ownscreen-echo-canceller", { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: { wasm, microphoneDelayMs: 60 } });
    await new Promise(resolve => { node.port.onmessage = ({ data }) => data.type === "ready" && resolve(); });
    // Only the meeting plays; no microphone is connected.
    const oscillator = context.createOscillator(); oscillator.connect(node, 0, 0); oscillator.start();
    node.connect(context.destination);
    const out = (await context.startRendering()).getChannelData(0);
    let sum = 0; for (const sample of out) sum += sample * sample;
    return sum;
  });
  expect(energy).toBe(0);
});
