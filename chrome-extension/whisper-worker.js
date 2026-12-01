// Runs Whisper on this computer (Transformers.js, bundled in vendor/whisper).
// Only the model weights are downloaded from Hugging Face, once, into the
// browser cache. Audio never leaves the computer.
import { env, pipeline } from "./vendor/whisper/transformers.min.js";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = new URL("./vendor/whisper/", import.meta.url).href;
// Extension pages are not cross-origin isolated, so WebAssembly runs single-threaded.
env.backends.onnx.wasm.numThreads = 1;

let recognizer = null, loadedKey = "";

async function load({ model, device, dtype }) {
  const key = JSON.stringify([model, device, dtype]);
  if (recognizer && loadedKey === key) return recognizer;
  await recognizer?.dispose?.();
  recognizer = null;
  const files = {};
  recognizer = await pipeline("automatic-speech-recognition", model, {
    device, dtype,
    progress_callback: event => {
      if (event.status !== "progress" || !event.file) return;
      files[event.file] = { loaded: event.loaded || 0, total: event.total || 0 };
      const all = Object.values(files);
      postMessage({ type: "progress", loaded: all.reduce((sum, file) => sum + file.loaded, 0), total: all.reduce((sum, file) => sum + file.total, 0) });
    },
  });
  loadedKey = key;
  return recognizer;
}

onmessage = async ({ data }) => {
  try {
    const asr = await load(data);
    if (data.type === "load") { postMessage({ type: "ready" }); return; }
    const output = await asr(data.audio, {
      chunk_length_s: 30, stride_length_s: 5, return_timestamps: true, task: "transcribe",
      ...(data.language && data.language !== "auto" ? { language: data.language } : {}),
    });
    const duration = data.audio.length / 16000;
    const segments = (output.chunks || [{ timestamp: [0, duration], text: output.text }]).map(chunk => ({
      start: chunk.timestamp?.[0] ?? 0, end: chunk.timestamp?.[1] ?? duration, text: chunk.text,
    }));
    postMessage({ type: "result", segments });
  } catch (error) {
    postMessage({ type: "error", message: String(error?.message || error) });
  }
};
