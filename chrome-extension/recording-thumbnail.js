import { ExtensionStore } from "./capture-core.js";

// Twice the widest library card (about 580×326), so it stays sharp on HiDPI screens.
const MAX_WIDTH = 1280, MAX_HEIGHT = 720;
// Raised when previews get bigger, so older, smaller ones are made again.
const THUMBNAIL_VERSION = 2;
// A video's first frame sits at its start; reading only the head keeps long
// recordings from being loaded into memory just for a preview.
const VIDEO_HEAD_BYTES = 4 * 1024 * 1024;
const VIDEO_TIMEOUT_MS = 8000;

export const isImageRecording = recording => recording.mimeType?.startsWith("image/") || recording.kind === "image";

function draw(source, width, height) {
  if (!(width > 0 && height > 0)) throw new Error("Recording has no picture");
  const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.8);
}

async function imageThumbnail(blob) {
  const bitmap = await createImageBitmap(blob);
  try { return draw(bitmap, bitmap.width, bitmap.height); } finally { bitmap.close(); }
}

async function videoThumbnail(blob) {
  const url = URL.createObjectURL(blob);
  const video = Object.assign(document.createElement("video"), { muted: true, playsInline: true, preload: "auto" });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Video preview timed out")), VIDEO_TIMEOUT_MS);
      video.onloadeddata = () => { clearTimeout(timer); resolve(); };
      video.onerror = () => { clearTimeout(timer); reject(new Error("Video preview failed")); };
      video.src = url;
    });
    return draw(video, video.videoWidth, video.videoHeight);
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

export const needsThumbnail = recording => !recording.thumbnail || recording.thumbnailVersion !== THUMBNAIL_VERSION;

// Makes a small JPEG from a stored recording and saves it on the record,
// so the library reads the recording only once.
export async function createRecordingThumbnail(recording, store = ExtensionStore) {
  const image = isImageRecording(recording);
  const end = image ? recording.bytes : Math.min(recording.bytes, VIDEO_HEAD_BYTES);
  if (!(end > 0)) throw new Error("Recording is empty");
  const bytes = await store.readRange(recording.id, 0, end);
  if (bytes.byteLength !== end) throw new Error("Recording data is missing");
  const blob = new Blob([bytes], { type: recording.mimeType || (image ? "image/png" : "video/webm") });
  const thumbnail = image ? await imageThumbnail(blob) : await videoThumbnail(blob);
  const saved = { thumbnail, thumbnailVersion: THUMBNAIL_VERSION };
  await store.update(recording.id, saved);
  return saved;
}
