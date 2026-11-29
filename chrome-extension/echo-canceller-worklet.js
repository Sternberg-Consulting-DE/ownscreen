// Removes the meeting sound that the microphone hears from the speakers.
// Input 0 is the captured source (the far end, digitally exact), input 1 the
// raw microphone. WebRTC AEC3 learns the room's echo path from both and the
// single output is the microphone without that echo.
import WebRtcAec3 from "./vendor/aec3/webrtcaec3.mjs";

const RATE = 48000, FIFO = 16384;
// AEC3 only takes whole 10 ms frames (shorter blocks are silently dropped).
// The output keeps one frame in reserve so a 128-sample render quantum never
// finds the queue empty.
const FRAME = 480;

class Fifo {
  constructor(size) { this.data = new Float32Array(size); this.read = 0; this.length = 0; }
  push(samples, count = samples.length) {
    for (let i = 0; i < count; i++) {
      if (this.length === this.data.length) { this.read = (this.read + 1) % this.data.length; this.length--; }
      this.data[(this.read + this.length) % this.data.length] = samples[i]; this.length++;
    }
  }
  shift(target) {
    for (let i = 0; i < target.length; i++) {
      if (this.length) { target[i] = this.data[this.read]; this.read = (this.read + 1) % this.data.length; this.length--; }
      else target[i] = 0;
    }
  }
  silence(count) { this.push(new Float32Array(count)); }
}

function mono(input, target) {
  target.fill(0);
  if (!input?.length) return target;
  for (const channel of input) for (let i = 0; i < target.length; i++) target[i] += channel[i] / input.length;
  return target;
}

class EchoCanceller extends AudioWorkletProcessor {
  constructor({ processorOptions = {} } = {}) {
    super();
    this.reference = new Float32Array(128); this.microphone = new Float32Array(128);
    this.referenceFrame = new Float32Array(FRAME); this.microphoneFrame = new Float32Array(FRAME);
    this.cleaned = new Float32Array(FRAME); this.filled = 0;
    // A system-audio capture can reach us after its echo already arrived at
    // the microphone. AEC3 only cancels echo that comes after its reference,
    // so the microphone waits this long (tabs need no wait).
    this.delaySamples = Math.round((processorOptions.microphoneDelayMs || 0) * RATE / 1000);
    this.flush();
    this.port.onmessage = ({ data }) => {
      if (data?.type === "reset") this.reset(); else if (data?.type === "flush") this.flush(); else if (data?.type === "stop") this.stopped = true;
    };
    WebRtcAec3({ wasmBinary: new Uint8Array(processorOptions.wasm), print() {}, printErr() {} }).then(module => {
      this.module = module; this.reset(); if (!this.failed) this.port.postMessage({ type: "ready" });
    }, error => this.port.postMessage({ type: "error", message: String(error?.message || error) }));
  }
  // Drop microphone sound still on its way, so nothing from before a mute or
  // from an old device reaches the recording.
  flush() {
    this.delay = new Fifo(FIFO); this.delay.silence(this.delaySamples);
    this.output = new Fifo(FIFO); this.output.silence(FRAME); this.filled = 0;
    // AEC3 itself holds back one frame of the microphone.
    this.discardFrames = 1;
  }
  // A new microphone is a new echo path: start learning again.
  reset() {
    this.flush();
    if (!this.module || this.failed) return;
    const old = this.aec; this.aec = null;
    try { old?.free(); this.aec = new this.module.AEC3(RATE, 1, 1); }
    catch (error) { this.fail(error); }
  }
  // Never lose the voice: from now on the microphone passes through.
  fail(error) {
    this.failed = true; this.aec = null;
    this.port.postMessage({ type: "error", message: String(error?.message || error) });
  }
  process(inputs, outputs) {
    if (this.stopped) { this.aec?.free(); this.aec = null; return false; }
    const out = outputs[0][0];
    this.delay.push(mono(inputs[1], this.microphone));
    this.delay.shift(this.microphone);
    if (!this.aec) { out.set(this.microphone); return true; }
    mono(inputs[0], this.reference);
    try { this.cancel(); } catch (error) { this.fail(error); out.set(this.microphone); return true; }
    this.output.shift(out);
    for (let channel = 1; channel < outputs[0].length; channel++) outputs[0][channel].set(out);
    return true;
  }
  cancel() {
    for (let offset = 0; offset < this.microphone.length;) {
      const count = Math.min(FRAME - this.filled, this.microphone.length - offset);
      this.referenceFrame.set(this.reference.subarray(offset, offset + count), this.filled);
      this.microphoneFrame.set(this.microphone.subarray(offset, offset + count), this.filled);
      this.filled += count; offset += count;
      if (this.filled < FRAME) break;
      // Reference first: AEC3 must know what was played before it hears it.
      this.aec.analyze([this.referenceFrame]);
      this.aec.process([this.cleaned], [this.microphoneFrame]);
      // A muted or missing microphone stays silent: AEC3 would add comfort noise.
      if (this.discardFrames || this.microphoneFrame.every(sample => sample === 0)) this.cleaned.fill(0);
      if (this.discardFrames) this.discardFrames--;
      this.output.push(this.cleaned); this.filled = 0;
    }
  }
}
registerProcessor("ownscreen-echo-canceller", EchoCanceller);
