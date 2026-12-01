import { openRouterReasoning } from "./ai-models.js";
import { transcribeCloud } from "./ai-transcribe.js";
import { mergeSpeakerTracks, normalizeTranscript, plausibleSegments, SAMPLE_RATE, speechRanges, splitAudio } from "./transcript-core.js";

// Local Whisper models. Sizes are the one-time download in MB. WebGPU uses the
// graphics card and is much faster; without it the processor does the work.
export const WHISPER_MODELS = Object.freeze({
  base: Object.freeze({ id: "onnx-community/whisper-base", webgpu: { dtype: { encoder_model: "fp16", decoder_model_merged: "q4" }, size: 165 }, wasm: { dtype: "q8", size: 77 } }),
  small: Object.freeze({ id: "onnx-community/whisper-small", webgpu: { dtype: { encoder_model: "fp16", decoder_model_merged: "q4" }, size: 410 }, wasm: { dtype: "q8", size: 250 } }),
  turbo: Object.freeze({ id: "onnx-community/whisper-large-v3-turbo", webgpu: { dtype: { encoder_model: "q4", decoder_model_merged: "q4" }, size: 760 }, wasm: null }),
});
const fileSuffix = { fp32: "", fp16: "_fp16", q8: "_quantized", q4: "_q4" };

// What this computer offers for local transcription.
export async function whisperSupport() {
  let webgpu = false, f16 = false;
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    webgpu = Boolean(adapter);
    f16 = Boolean(adapter?.features?.has("shader-f16"));
  } catch { /* No WebGPU. */ }
  return { webgpu, f16, memory: navigator.deviceMemory || null, cores: navigator.hardwareConcurrency || null };
}

// Which files and device a model uses here, or null when it cannot run on this computer.
export function whisperPlan(key, support) {
  const model = WHISPER_MODELS[key] || WHISPER_MODELS.base;
  const gpu = support?.webgpu && (support.f16 || key === "turbo");
  const variant = gpu ? model.webgpu : model.wasm;
  if (!variant) return null;
  const dtype = typeof variant.dtype === "string" ? { encoder_model: variant.dtype, decoder_model_merged: variant.dtype } : variant.dtype;
  const files = Object.entries(dtype).map(([name, type]) => `onnx/${name}${fileSuffix[type]}.onnx`);
  return { model: model.id, device: gpu ? "webgpu" : "wasm", dtype: variant.dtype, size: variant.size, files };
}

const cacheName = "transformers-cache";
const fileUrl = (model, file) => `https://huggingface.co/${model}/resolve/main/${file}`;
export async function whisperInstalled(plan) {
  if (!plan || !globalThis.caches) return false;
  try {
    const cache = await caches.open(cacheName);
    return (await Promise.all(plan.files.map(file => cache.match(fileUrl(plan.model, file))))).every(Boolean);
  } catch { return false; }
}
export async function deleteWhisperModels() {
  try { return await caches.delete(cacheName); } catch { return false; }
}

// One worker per job; terminating it is the only way to stop Whisper.
function whisperJob(plan, signal) {
  const worker = new Worker(new URL("./whisper-worker.js", import.meta.url), { type: "module" });
  let pending = null;
  const fail = error => { pending?.reject(error); pending = null; };
  worker.onmessage = ({ data }) => {
    if (data.type === "progress") pending?.onProgress?.(data);
    else if (data.type === "error") fail(new Error(data.message));
    else { pending?.resolve(data); pending = null; }
  };
  worker.onerror = event => { event.preventDefault(); fail(new Error(event.message || "Whisper stopped unexpectedly.")); };
  const abort = () => { worker.terminate(); fail(signal.reason || new DOMException("Cancelled", "AbortError")); };
  signal?.addEventListener("abort", abort, { once: true });
  return {
    send(message, transfer = [], onProgress) {
      signal?.throwIfAborted();
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, onProgress };
        worker.postMessage({ model: plan.model, device: plan.device, dtype: plan.dtype, ...message }, transfer);
      });
    },
    close() { signal?.removeEventListener("abort", abort); worker.terminate(); },
  };
}

export async function downloadWhisper(plan, { onProgress, signal } = {}) {
  const job = whisperJob(plan, signal);
  try { await job.send({ type: "load" }, [], ({ loaded, total }) => onProgress?.(total ? loaded / total : 0)); }
  finally { job.close(); }
}

// Decodes the sound of a video or audio file to 16 kHz mono samples.
export async function decodeAudio(blob) {
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  let buffer;
  try { buffer = await context.decodeAudioData(await blob.arrayBuffer()); }
  catch { throw new Error("The sound of this recording could not be read."); }
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
  const mono = new Float32Array(buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < mono.length; index++) mono[index] += data[index] / buffer.numberOfChannels;
  }
  return mono;
}

async function localTrack(job, samples, language, progress) {
  const ranges = speechRanges(samples, { maxLength: 120 });
  const total = ranges.reduce((sum, [start, end]) => sum + end - start, 0) || 1;
  const segments = [];
  let done = 0;
  for (const [start, end] of ranges) {
    const audio = samples.slice(start, end);
    const result = await job.send({ type: "run", audio, language }, [audio.buffer]);
    segments.push(...plausibleSegments(result.segments.map(segment => ({
      ...segment, start: segment.start + start / SAMPLE_RATE, end: Math.min(segment.end, (end - start) / SAMPLE_RATE) + start / SAMPLE_RATE,
    })).filter(segment => segment.text?.trim())));
    done += end - start;
    progress(done / total);
  }
  return segments;
}

// Transcribes a recording. `tracks` are the separately recorded microphone ("me")
// and tab or screen sound ("others"); without them the video's mixed sound is used.
// settings: { engine: "local"|"cloud", localModel, language, cloud: { provider, model, key } }.
export async function transcribe({ video, tracks = {} }, settings, { onProgress = () => {}, onStage = () => {}, signal } = {}) {
  const language = settings.language || "auto";
  const sources = tracks.me && tracks.others ? [["me", tracks.me], ["others", tracks.others]] : [["mixed", video]];
  const results = {};
  let job = null, model = "", support = null;
  try {
    if (settings.engine !== "cloud") {
      support = await whisperSupport();
      const plan = whisperPlan(settings.localModel, support);
      if (!plan) throw new Error("This Whisper model needs WebGPU, which this browser or computer does not offer. Choose a smaller model.");
      model = plan.model.split("/").pop();
      job = whisperJob(plan, signal);
      if (!await whisperInstalled(plan)) {
        onStage("download");
        await job.send({ type: "load" }, [], ({ loaded, total }) => onProgress(total ? loaded / total : 0));
      }
    } else if (settings.cloud?.provider === "openrouter") {
      settings = { ...settings, cloud: { ...settings.cloud, reasoning: await openRouterReasoning(settings.cloud.model) } };
    }
    for (const [index, [name, blob]] of sources.entries()) {
      signal?.throwIfAborted();
      onStage("decode");
      const samples = await decodeAudio(blob);
      onStage("transcribe");
      const progress = value => onProgress((index + value) / sources.length);
      progress(0);
      if (job) results[name] = await localTrack(job, samples, language, progress);
      else {
        const ranges = splitAudio(samples, { target: 300 }).filter(([start, end]) => speechRanges(samples.subarray(start, end)).length);
        const answer = await transcribeCloud(settings.cloud, samples, ranges, { language, speakers: name !== "me", signal, onProgress: progress });
        model = answer.model;
        results[name] = answer.segments;
      }
    }
  } finally { job?.close(); }
  const segments = results.mixed || mergeSpeakerTracks({
    me: results.me,
    // Cloud models tell the other voices apart; local Whisper calls them all "others".
    others: results.others,
  });
  return normalizeTranscript({ engine: settings.engine === "cloud" ? "cloud" : "whisper", model, language, createdAt: new Date().toISOString(), segments });
}
