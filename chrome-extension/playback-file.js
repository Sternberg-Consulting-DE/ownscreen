import { ExtensionStore, finalizeWebm } from "./capture-core.js";

const directoryName = "playback-cache";
const batchSize = 4 * 1024 * 1024;
let directory;

// Only the singleton offscreen document owns this directory. Clear files
// left by a browser shutdown before opening the first new recording.
function playbackDirectory() {
  directory ??= (async () => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(directoryName, { recursive: true }).catch(error => {
      if (error.name !== "NotFoundError") throw error;
    });
    return root.getDirectoryHandle(directoryName, { create: true });
  })();
  return directory;
}

async function diskPlaybackFile(recording) {
  const { id, bytes, durationMs } = recording;
  const mimeType = recording.mimeType || "video/webm";
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("Die Aufnahme ist unvollständig.");

  const folder = await playbackDirectory();
  const name = crypto.randomUUID();
  const cleanup = () => folder.removeEntry(name).catch(() => {});
  let writer;
  try {
    const file = await folder.getFileHandle(name, { create: true });
    writer = await file.createWritable();
    for (let start = 0; start < bytes; start += batchSize) {
      const end = Math.min(start + batchSize, bytes);
      const data = await ExtensionStore.readRange(id, start, end);
      if (data.byteLength !== end - start) throw new Error("Die Aufnahme ist unvollständig.");
      // The existing duration patch only inspects the header. Later batches
      // can be copied unchanged, even if the patch grows the first batch.
      await writer.write(start === 0 && mimeType.includes("webm")
        ? await finalizeWebm(new Blob([data], { type: mimeType }), durationMs)
        : data);
    }
    await writer.close();
    writer = null;
    // The File is a disk-backed part. The typed wrapper supplies the media
    // type without reading the file into a JavaScript buffer.
    return { blob: new Blob([await file.getFile()], { type: mimeType }), cleanup };
  } catch (error) {
    await writer?.abort().catch(() => {});
    await cleanup();
    throw error;
  }
}

export async function openPlaybackFile(recording) {
  const { id, mimeType, durationMs, kind } = recording;
  // Already a file on disk, so it needs no temporary copy.
  if (recording.external) return { blob: await ExtensionStore.blob(id) };
  if (kind !== "image" && !mimeType?.startsWith("image/") &&
      globalThis.navigator?.storage?.getDirectory && globalThis.FileSystemFileHandle?.prototype.createWritable) {
    try {
      return await diskPlaybackFile(recording);
    } catch (error) {
      // Private browsing and full browser storage can prevent a temporary copy.
      if (!["NotSupportedError", "QuotaExceededError", "SecurityError"].includes(error.name)) throw error;
    }
  }
  return { blob: await finalizeWebm(await ExtensionStore.blob(id), durationMs) };
}
