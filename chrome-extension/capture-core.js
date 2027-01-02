import { sharedFile } from "./folder-handle.js";
// Shared extension-origin storage. Chunk writes commit before memory is released.
const DATABASE = "sternberg-recorder-extension";
let database;
const open = () => database ||= new Promise((resolve, reject) => {
  const request = indexedDB.open(DATABASE, 1);
  request.onupgradeneeded = () => {
    const db = request.result;
    db.createObjectStore("recordings", { keyPath: "id" });
    const chunks = db.createObjectStore("chunks", { keyPath: ["id", "seq"] });
    chunks.createIndex("byOffset", ["id", "offset"]);
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function transaction(stores, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    try { result = work(tx); } catch (error) { tx.abort(); reject(error); return; }
    tx.oncomplete = () => resolve(typeof result === "function" ? result() : result);
    // The request error bubbles before the transaction's abort reason is set.
    tx.onabort = () => reject(tx.error?.name === "QuotaExceededError"
      ? new DOMException(STORAGE_FULL, "QuotaExceededError") : tx.error || new Error("Browser storage write failed"));
  });
}
// Extension messages cannot carry Blobs: the separate speaker tracks stay in the
// database and messages only say that they exist.
export function messageRecording(record) {
  if (!record?.audioTracks) return record;
  const { audioTracks, ...rest } = record;
  return { ...rest, speakerTracks: true };
}
export const ExtensionStore = {
  async get(id) {
    return transaction(["recordings"], "readonly", tx => {
      const request = tx.objectStore("recordings").get(id);
      return () => request.result;
    });
  },
  async list({ includeExports = false } = {}) {
    const values = await transaction(["recordings"], "readonly", tx => {
      const request = tx.objectStore("recordings").getAll();
      return () => request.result;
    });
    return values.filter(item => item.status === "exporting" ? includeExports : item.bytes > 0).sort((a, b) => b.createdAt - a.createdAt);
  },
  async begin(metadata = {}) {
    const record = { durationMs: 0, ...metadata, id: crypto.randomUUID(), bytes: 0, nextSeq: 0,
      createdAt: Date.now(), status: metadata.status || "recording" };
    await transaction(["recordings"], "readwrite", tx => tx.objectStore("recordings").add(record));
    return record;
  },
  async update(id, changes) {
    return transaction(["recordings"], "readwrite", tx => {
      const store = tx.objectStore("recordings"), request = store.get(id);
      let result;
      request.onsuccess = () => {
        if (!request.result) return;
        result = { ...request.result, ...changes, id };
        store.put(result);
      };
      return () => result;
    });
  },
  // One transaction for many recordings; IDs that no longer exist are skipped.
  async updateMany(ids, changes) {
    return transaction(["recordings"], "readwrite", tx => {
      const store = tx.objectStore("recordings");
      let count = 0;
      for (const id of ids) {
        const request = store.get(id);
        request.onsuccess = () => {
          if (!request.result) return;
          // A function works out the change from each stored record (e.g. its tags).
          store.put({ ...request.result, ...(typeof changes === "function" ? changes(request.result) : changes), id });
          count++;
        };
      }
      return () => count;
    });
  },
  async append(id, blob) {
    const data = await blob.arrayBuffer();
    return transaction(["recordings", "chunks"], "readwrite", tx => {
      const store = tx.objectStore("recordings"), request = store.get(id);
      request.onsuccess = () => {
        const record = request.result;
        if (!record) { tx.abort(); return; }
        tx.objectStore("chunks").add({ id, seq: record.nextSeq++, offset: record.bytes, data });
        record.bytes += data.byteLength;
        store.put(record);
      };
    });
  },
  async putBlob(metadata, blob) {
    const record = await this.begin({ ...metadata, mimeType: blob.type || metadata.mimeType });
    try {
      for (let offset = 0; offset < blob.size; offset += 524288)
        await this.append(record.id, blob.slice(offset, offset + 524288));
      return this.update(record.id, { status: "finished" });
    } catch (error) {
      await this.update(record.id, { status: "interrupted", error: error.message }).catch(() => {});
      throw error;
    }
  },
  async blob(id) {
    const record = await this.get(id);
    if (!record) throw new Error("Recording not found");
    const size = record.bytes;
    if (record.external) return (await sharedFile(record)).slice(0, size, record.mimeType);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("Die Aufnahme ist unvollständig.");
    // Keep the recorded byte count fixed if capture continues. Only one batch
    // of raw bytes is needed at a time; the browser manages the immutable Blobs.
    const parts = [], batchSize = 4 * 1024 * 1024;
    for (let offset = 0; offset < size; offset += batchSize) {
      const end = Math.min(offset + batchSize, size);
      const bytes = await this.readRange(id, offset, end);
      if (bytes.byteLength !== end - offset) throw new Error("Die Aufnahme ist unvollständig.");
      parts.push(new Blob([bytes]));
    }
    return new Blob(parts, { type: record.mimeType || "video/webm" });
  },
  async readRange(id, start, end) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start)
      throw new Error("Invalid recording range");
    const parts = await transaction(["chunks"], "readonly", tx => {
      const chunks = [];
      const request = tx.objectStore("chunks").index("byOffset").openCursor(
        IDBKeyRange.bound([id, 0], [id, end - 1]), "prev");
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const item = cursor.value;
        const from = Math.max(0, start - item.offset), to = Math.min(item.data.byteLength, end - item.offset);
        if (to > from) chunks.unshift(item.data.slice(from, to));
        if (item.offset > start) cursor.continue();
      };
      return () => chunks;
    });
    if (!parts.length) {
      const record = await this.get(id);
      if (record?.external) return new Uint8Array(await (await sharedFile(record)).slice(start, end).arrayBuffer());
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  },
  // Recordings that are only in the folder shared with the desktop app: listed here like any
  // other, but read from their file, so nothing is stored twice.
  async addExternal(list) {
    const records = list.map(metadata => ({ durationMs: 0, ...metadata, id: crypto.randomUUID(), nextSeq: 0, status: "finished", external: true }));
    await transaction(["recordings"], "readwrite", tx => { for (const record of records) tx.objectStore("recordings").add(record); });
    return records;
  },
  // Frees the browser copy of a recording whose file in the shared folder was just confirmed.
  // isCurrent sees the stored record inside the transaction and can still say no.
  async release(id, isCurrent = () => true) {
    return transaction(["recordings", "chunks"], "readwrite", tx => {
      const store = tx.objectStore("recordings"), request = store.get(id);
      let released = false;
      request.onsuccess = () => {
        const record = request.result;
        if (!record?.syncFile || record.external || !isCurrent(record)) return;
        tx.objectStore("chunks").delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
        store.put({ ...record, external: true, bytes: record.syncFile.size, nextSeq: 0 });
        released = true;
      };
      return () => released;
    });
  },
  async remove(id) {
    await transaction(["recordings", "chunks"], "readwrite", tx => {
      tx.objectStore("recordings").delete(id);
      tx.objectStore("chunks").delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    });
  },
  async removeExpiredVideos(cutoff, isProtected) {
    return transaction(["recordings", "chunks"], "readwrite", tx => {
      const removed = [];
      const recordings = tx.objectStore("recordings");
      const chunks = tx.objectStore("chunks");
      const request = recordings.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const record = cursor.value;
        if (canExpireVideo(record, cutoff) && !isProtected(record.id, record)) {
          chunks.delete(IDBKeyRange.bound([record.id, 0], [record.id, Number.MAX_SAFE_INTEGER]));
          cursor.delete();
          removed.push(record.id);
        }
        cursor.continue();
      };
      return removed;
    });
  },
};

export function isFinishedVideo(recording) {
  if (!recording || recording.status !== "finished" || !(recording.bytes > 0) || recording.error) return false;
  return recording.kind === "video" || (!recording.kind && recording.mimeType?.startsWith("video/") === true);
}

export const RECORDING_RETENTION_KEY = "recordingRetentionDays";
// Echo removal for recordings over speakers: on unless switched off in the
// options. Chrome's own microphone processing remains the fallback.
export const ECHO_CANCELLATION_KEY = "echoCancellation";
export const echoCancellationEnabled = stored => stored?.[ECHO_CANCELLATION_KEY] !== false;
export const STORAGE_WARNING = "Der Chrome-Speicher ist fast voll. Lade wichtige Videos herunter und lösche alte Aufnahmen in Chrome.";
export const STORAGE_FULL = "Der Chrome-Speicher ist voll. Lade wichtige Videos herunter und lösche alte Aufnahmen in Chrome.";
// Off only when switched off explicitly; otherwise 30 days.
export function normalizeRecordingRetention(value) {
  if (value === 0 || value === "0") return 0;
  return [7, 30, 90].includes(Number(value)) ? Number(value) : 30;
}
// Whether a recording has a file in the folder for videos or in the one shared with the desktop app.
export const inSharedFolder = record => Boolean(record?.syncFile && !record.syncFile.missing);
export const hasFolderCopy = record => Boolean(record?.folderSavedAt) || inSharedFolder(record);
export function canExpireVideo(record, cutoff) {
  if (!isFinishedVideo(record) || record.external || !(record.createdAt > 0 && record.createdAt < cutoff)) return false;
  // Only a folder receipt counts, also after a later manual save. Videos kept
  // only in the browser or only online are never deleted automatically.
  return hasFolderCopy(record);
}
// A receipt only says a copy was made once; it may have been deleted since.
// Auto-delete needs the folder check to answer exactly true. An error, a
// missing permission or any other answer keeps the video.
export async function externalCopyConfirmed(record, { folderCopyExists }) {
  if (!record?.folderSavedAt || !record.folderFile) return false;
  try { return await folderCopyExists(record) === true; } catch { return false; }
}
export async function browserStorageEstimate(storage = globalThis.navigator?.storage) {
  try {
    const estimate = await storage?.estimate();
    if (Number.isFinite(estimate?.usage) && estimate.usage >= 0 && Number.isFinite(estimate.quota) && estimate.quota > 0)
      return { usage: estimate.usage, quota: estimate.quota };
  } catch { /* Quotas are unavailable when Chrome disallows local storage. */ }
  return null;
}
export function browserStorageWarning(estimate) {
  if (!estimate) return "";
  if (estimate.usage >= estimate.quota) return STORAGE_FULL;
  return estimate.usage / estimate.quota >= 0.9 || estimate.quota - estimate.usage < 128 * 1024 * 1024 ? STORAGE_WARNING : "";
}
export function normalizeRegion(region) {
  if (!region || !["x", "y", "width", "height", "viewportWidth", "viewportHeight"].every(key => Number.isFinite(region[key]))) return null;
  const { x, y, viewportWidth, viewportHeight } = region;
  if (x < 0 || y < 0 || viewportWidth < 4 || viewportHeight < 4 || viewportWidth > 32760 || viewportHeight > 32760) return null;
  const width = Math.min(region.width, viewportWidth - x), height = Math.min(region.height, viewportHeight - y);
  return width >= 4 && height >= 4 ? { x, y, width, height, viewportWidth, viewportHeight } : null;
}
// Save targets in the user's own online drive (see cloud-storage.js).
export const CLOUD_DESTINATIONS = ["onedrive", "gdrive"];
export function screenshotSaveDestination(settings = {}) {
  if (["local", "cloud"].includes(settings.screenshotDestination)) return settings.screenshotDestination;
  return ["local", "folder", ...CLOUD_DESTINATIONS].includes(settings.saveDestination) ? "local" : "cloud";
}
// The tab-region sound switch. Settings saved before it had its own field
// keep their old "Ton der Quelle" choice.
export function tabRegionAudioOf(settings = {}) {
  return typeof settings.tabRegionAudio === "boolean" ? settings.tabRegionAudio : settings.systemAudio !== false;
}
// Seconds the recording countdown may last; 0 means none.
export const COUNTDOWN_SECONDS = Object.freeze([0, 3, 4, 5, 10]);
export const DEFAULT_COUNTDOWN = 4;
// Firefox remembers a "Block" in its share prompt for the tab and then refuses
// at once without asking. Nobody dismisses a prompt that fast, so a quick
// refusal there means the remembered block, not a cancel.
export const SHARE_BLOCKED_MS = 400;
export function shareBlockedByFirefox({ firefox, errorName, elapsedMs }) {
  return Boolean(firefox) && errorName === "NotAllowedError" && elapsedMs < SHARE_BLOCKED_MS;
}
export const SHARE_BLOCKED_NOTICE = "Firefox blockiert die Bildschirmfreigabe für OwnScreen. Klicke links in der Adressleiste auf das durchgestrichene Bildschirm-Symbol, entferne bei „Auf Bildschirm zugreifen“ die Sperre mit dem × und versuche es erneut. Steht dort „Temporär blockiert“, reicht es auch, diesen Tab zu schließen und die Aufnahme neu zu starten.";

export function normalizeOptions(input = {}) {
  const source = ["tab", "window", "screen", "camera"].includes(input.source) ? input.source : "tab";
  // Audio-only keeps a shared source just for its sound; no picture is saved.
  const audioOnly = source !== "camera" && input.audioOnly === true;
  const regionCapture = source !== "camera" && !audioOnly && input.regionCapture === true;
  return {
    source, audioOnly, name: String(input.name || "Screen recording").trim().slice(0, 120) || "Screen recording",
    // Chrome's share dialog has its own pre-ticked "Also share system audio"
    // box, so source sound is always requested there. Only a tab region,
    // captured without that dialog, keeps its own choice.
    microphone: input.microphone !== false,
    systemAudio: audioOnly || (source !== "camera" && (!(source === "tab" && regionCapture) || tabRegionAudioOf(input))),
    // Kept separately so recordings of other sources never overwrite it.
    tabRegionAudio: tabRegionAudioOf(input),
    sourceAudioWarning: input.sourceAudioWarning !== false,
    microphoneDeviceId: typeof input.microphoneDeviceId === "string" ? input.microphoneDeviceId.slice(0, 256) : "",
    cameraDeviceId: typeof input.cameraDeviceId === "string" ? input.cameraDeviceId.slice(0, 256) : "",
    format: ["mp4", "webm", "auto"].includes(input.format) ? input.format : "auto",
    saveDestination: ["local", "folder", ...CLOUD_DESTINATIONS].includes(input.saveDestination) ? input.saveDestination : "cloud",
    screenshotDestination: screenshotSaveDestination(input),
    controlBar: input.controlBar !== false,
    camera: source === "camera" || (!audioOnly && input.camera === true),
    regionCapture,
    region: regionCapture ? normalizeRegion(input.region) : null,
    microphoneReminder: input.microphoneReminder !== false,
    // Set for every start from the stored option (see echoCancellationEnabled).
    echoCancellation: input.echoCancellation === true,
    autoStopSeconds: Number.isFinite(Number(input.autoStopSeconds)) ? Math.min(21600, Math.max(0, Math.round(Number(input.autoStopSeconds)))) : 0,
    cameraPosition: ["bottom-right", "bottom-left", "top-right", "top-left"].includes(input.cameraPosition) ? input.cameraPosition : "bottom-right",
    frameRate: [24, 30, 60].includes(Number(input.frameRate)) ? Number(input.frameRate) : 30,
    bitrate: [2500000, 4000000, 8000000].includes(Number(input.bitrate)) ? Number(input.bitrate) : 4000000,
    resolution: [720, 1080, 2160].includes(Number(input.resolution)) ? Number(input.resolution) : "source",
    countdown: COUNTDOWN_SECONDS.includes(Number(input.countdown)) ? Number(input.countdown) : DEFAULT_COUNTDOWN,
  };
}
// Running time for the small toolbar badge: minutes and seconds, from one hour
// on hours and minutes. Below ten minutes the leading zero is dropped, because
// the badge only has room for about four characters.
export function badgeTime(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000)), minutes = Math.floor(seconds / 60);
  const pair = (major, minor) => `${major}:${String(minor).padStart(2, "0")}`;
  return minutes >= 60 ? pair(Math.floor(minutes / 60), minutes % 60) : pair(minutes, seconds % 60);
}
// Which requested sound is missing once Chrome has returned the shared source.
// "source" is the sound of the other meeting participants.
export function missingAudio(options = {}, media = {}) {
  const missing = [];
  if (options.systemAudio && options.source !== "camera" && media.sourceAudioAvailable !== true) missing.push("source");
  if (options.microphone && media.microphoneAvailable !== true) missing.push("microphone");
  return missing;
}
export const MEETING_ORIGINS = ["https://meet.google.com/*", "https://teams.microsoft.com/*", "https://teams.live.com/*", "https://teams.cloud.microsoft/*", "https://*.zoom.us/*"];
export function isMeetingUrl(url) {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" && (["meet.google.com", "teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft"].includes(hostname) || hostname === "zoom.us" || hostname.endsWith(".zoom.us"));
  } catch { return false; }
}
const AUDIO_FORMATS = { mp4: ["audio/mp4;codecs=mp4a.40.2", "audio/mp4"], webm: ["audio/webm;codecs=opus", "audio/webm"] };
export function audioRecordingMimeType(format = "auto", Recorder = globalThis.MediaRecorder) {
  // Opus in WebM is the reliable Chrome default; MP4 only on explicit request.
  for (const value of format === "mp4" ? ["mp4", "webm"] : ["webm", "mp4"]) {
    const supported = AUDIO_FORMATS[value].find(type => Recorder?.isTypeSupported?.(type));
    if (supported) return supported;
  }
  throw new Error("Diese Chrome-Version kann keine reine Tonaufnahme speichern.");
}
const RECORDING_FORMATS = {
  mp4: ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4"],
  webm: ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"],
};
export function supportedRecordingFormats(Recorder = globalThis.MediaRecorder) {
  return Object.entries(RECORDING_FORMATS).filter(([, candidates]) =>
    candidates.some(type => Recorder?.isTypeSupported?.(type))).map(([format]) => format);
}
export function recordingMimeType(format = "auto", Recorder = globalThis.MediaRecorder) {
  const formats = format === "auto" ? Object.keys(RECORDING_FORMATS) : [format];
  for (const value of formats) {
    const supported = RECORDING_FORMATS[value]?.find(type => Recorder?.isTypeSupported?.(type));
    if (supported) return supported;
  }
  const label = format === "mp4" ? "MP4" : format === "webm" ? "WebM" : "Dieses Videoformat";
  throw new Error(`${label} wird von dieser Chrome-Version nicht unterstützt. Wähle ein verfügbares Videoformat.`);
}
// Chrome's H.264 encoders refuse frames above level 5.2 (4096 × 2304), for
// example a window on a 5K display. MediaRecorder then fails at once.
const MP4_FRAME_LIMIT = Object.freeze({ width: 4096, height: 2304 });
export function recordingFrameLimit(mimeType) {
  return String(mimeType || "").startsWith("video/mp4") ? MP4_FRAME_LIMIT : null;
}
// Scales a frame down into the format's limit, keeping its shape; never up.
export function fitRecordingFrame(width, height, mimeType) {
  const limit = recordingFrameLimit(mimeType);
  const scale = limit ? Math.min(1, limit.width / width, limit.height / height) : 1;
  if (scale === 1) return { width, height };
  return { width: Math.max(2, Math.floor(width * scale / 2) * 2), height: Math.max(2, Math.floor(height * scale / 2) * 2) };
}
// What the capture track is asked for before recording. Legacy desktop-token
// constraints otherwise leave captured tabs at Chrome's generic 800px camera
// default. Never more than the format can encode: Chrome would otherwise scale
// a window on a high-density display up past it. A region is cropped on a
// canvas, so only its output is limited, when the recording begins.
export function captureTrackConstraints(options, { tabStream = false, mimeType = null } = {}) {
  // Audio-only keeps the picture track alive for Chrome, but as cheap as possible.
  if (options.audioOnly) return { width: { max: 320 }, height: { max: 180 }, frameRate: { max: 1 } };
  const limit = options.region ? null : recordingFrameLimit(mimeType);
  const requestedHeight = Math.min(options.resolution === "source" ? 4320 : options.resolution, limit?.height ?? Infinity);
  const tabHeight = tabStream && options.region ? Math.min(options.region.viewportHeight, requestedHeight) : null;
  const requestedWidth = Math.min(tabHeight ? Math.round(tabHeight * options.region.viewportWidth / options.region.viewportHeight)
    : options.source === "camera" ? Math.round((options.resolution === "source" ? 1080 : requestedHeight) * 16 / 9) : 7680, limit?.width ?? Infinity);
  return {
    width: { ideal: requestedWidth, max: requestedWidth },
    height: { ideal: tabHeight || (options.source === "camera" && options.resolution === "source" ? 1080 : requestedHeight), max: tabHeight || requestedHeight },
    frameRate: { ideal: options.frameRate, max: options.frameRate },
  };
}
const UNSAFE_FILENAME_CHARACTERS = /[\\/:*?"<>|\x00-\x1f]/g;
// Windows device names, which no folder or file may be called.
export const RESERVED_FILENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
export function safeFilename(record) {
  const extension = record.mimeType?.includes("png") ? "png" : record.mimeType?.includes("jpeg") ? "jpg" : record.mimeType?.includes("webp") ? "webp" : record.mimeType?.startsWith("audio/mp4") ? "m4a" : record.mimeType?.includes("mp4") ? "mp4" : "webm";
  return `${String(record.name || "recording").replace(UNSAFE_FILENAME_CHARACTERS, "-").slice(0, 120)}.${extension}`;
}
// A folder inside Downloads, e.g. for a collection. Chrome refuses a path part
// that starts or ends with a dot or a space.
export function safeFolderName(name) {
  const clean = String(name || "").replace(UNSAFE_FILENAME_CHARACTERS, "-").slice(0, 120).replace(/^[\s.]+|[\s.]+$/g, "") || "collection";
  return RESERVED_FILENAME.test(clean) ? "_" + clean : clean;
}

// One link per recording, shared by every page that opens it. Pages opening it at
// the same time wait for the same load, so revoking the cached link frees the video.
export function recordingUrlCache({ create = blob => URL.createObjectURL(blob), revoke = url => URL.revokeObjectURL(url) } = {}) {
  const links = new Map();
  return {
    get(id, load) {
      if (!links.has(id)) {
        const link = load().then(create);
        links.set(id, link);
        link.catch(() => { if (links.get(id) === link) links.delete(id); });
      }
      return links.get(id);
    },
    async revoke(ids) {
      for (const id of ids) {
        const link = links.get(id);
        if (!link) continue;
        links.delete(id);
        await link.then(revoke, () => {});
      }
    },
  };
}
// Adds duration to Chrome's live-header WebM without rewriting media clusters.
export async function finalizeWebm(blob, durationMs) {
  if (!blob.type.includes("webm") || !(durationMs > 0)) return blob;
  try {
    const bytes = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
    const vint = (offset, identifier = false) => {
      let mask = 128, length = 1;
      if (!bytes[offset]) throw new Error("Invalid WebM");
      while (!(bytes[offset] & mask)) { mask >>= 1; length++; }
      if (length > 8) throw new Error("Invalid WebM");
      let value = identifier ? bytes[offset] : bytes[offset] & (mask - 1);
      let unknown = !identifier && value === mask - 1;
      for (let i = 1; i < length; i++) { value = value * 256 + bytes[offset + i]; unknown &&= bytes[offset + i] === 255; }
      return { length, value, unknown };
    };
    const element = offset => {
      const tag = vint(offset, true), size = vint(offset + tag.length), start = offset + tag.length + size.length;
      return { id: tag.value, offset, start, end: start + size.value, size };
    };
    const segment = element(element(0).end);
    if (segment.id !== 0x18538067 || !segment.size.unknown) return blob;
    let info;
    for (let p = segment.start; p < bytes.length;) {
      const item = element(p);
      if (item.id === 0x114d9b74) return blob;
      if (item.id === 0x1549a966) { info = item; break; }
      if (item.end > bytes.length || item.end <= p) return blob;
      p = item.end;
    }
    if (!info || info.end > bytes.length) return blob;
    let scale = 1000000;
    for (let p = info.start; p < info.end;) {
      const item = element(p);
      if (item.id === 0x4489) return blob;
      if (item.id === 0x2ad7b1) {
        scale = 0;
        for (let i = item.start; i < item.end; i++) scale = scale * 256 + bytes[i];
      }
      p = item.end;
    }
    const duration = new Uint8Array(11); duration.set([0x44, 0x89, 0x88]);
    new DataView(duration.buffer).setFloat64(3, durationMs * 1e6 / scale);
    const size = info.end - info.start + duration.length;
    let length = info.size.length;
    while (size >= 2 ** (7 * length) - 1) length++;
    const sizeBytes = new Uint8Array(length); let remaining = size;
    for (let i = length - 1; i >= 0; i--) { sizeBytes[i] = remaining % 256; remaining = Math.floor(remaining / 256); }
    sizeBytes[0] |= 1 << (8 - length);
    return new Blob([blob.slice(0, info.offset), new Uint8Array([0x15, 0x49, 0xa9, 0x66]), sizeBytes, blob.slice(info.start, info.end), duration, blob.slice(info.end)], { type: blob.type });
  } catch { return blob; }
}
// Chrome's worker sends without a URL or as background.js; Firefox's
// background page has a generated URL.
export function sentByBackground(sender, runtime = globalThis.chrome?.runtime) {
  return sender?.id === runtime?.id && (!sender.url || ["background.js", "_generated_background_page.html"].some(path => sender.url === runtime.getURL(path)));
}
// Firefox has no tab capture, no chooser for screens and no folder access.
// Elements marked data-needs="<feature>" are hidden where the feature is missing.
export function missingFeatures(scope = globalThis) {
  return Object.entries({ tabCapture: scope.chrome?.tabCapture, desktopCapture: scope.chrome?.desktopCapture, folder: scope.showDirectoryPicker })
    .filter(([, api]) => !api).map(([feature]) => feature);
}
export function hideMissingFeatures(root = document) {
  for (const feature of missingFeatures()) for (const node of root.querySelectorAll(`[data-needs~="${feature}"]`)) node.hidden = true;
}
