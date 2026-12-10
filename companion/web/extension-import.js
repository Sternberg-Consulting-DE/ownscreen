// Keep a durable browser backup while saving extension captures to the shared private library.
(() => {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("extensionImport")) return;
  const nonce = url.searchParams.get("extensionImport"), extensionId = url.searchParams.get("extensionId");
  const maxChunk = 524288, maxBytes = 2 * 1024 ** 3;
  const pending = new Map();
  const status = (message, phase = "progress") => {
    const banner = document.getElementById("extensionImportStatus");
    if (!banner) return;
    banner.textContent = message; banner.dataset.state = phase; banner.hidden = false;
  };
  function receive(event) {
    const message = event.data;
    if (event.source !== window || event.origin !== window.location.origin || !message ||
        message.source !== "sternberg-recorder-extension" || message.extensionId !== extensionId) return;
    const request = pending.get(message.requestId);
    if (!request) return;
    pending.delete(message.requestId); clearTimeout(request.timer);
    if (message.ok !== true) request.reject(new Error(String(message.error || "The extension import failed.").slice(0, 300)));
    else request.resolve(message);
  }
  window.addEventListener("message", receive);
  const request = (type, data = {}) => new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error("The Chrome extension did not respond. Open this recording from the extension again."));
    }, 15000);
    pending.set(requestId, { resolve, reject, timer });
    window.postMessage({ source: "sternberg-recorder-app", requestId, type, nonce, extensionId, ...data }, window.location.origin);
  });
  function metadata(response) {
    const media = response.recording;
    const durationMs = media?.kind === "image" ? 0 : media?.durationMs;
    if (!media || typeof media.id !== "string" || !media.id || media.id.length > 160 ||
        typeof media.name !== "string" || !media.name.trim() || media.name.length > 160 ||
        !["video", "image"].includes(media.kind) || !Number.isSafeInteger(media.bytes) ||
        media.bytes < 1 || media.bytes > maxBytes ||
        !Number.isSafeInteger(media.width) || media.width < 1 || media.width > 100000 ||
        !Number.isSafeInteger(media.height) || media.height < 1 || media.height > 100000 ||
        !Number.isFinite(durationMs) || durationMs < 0 ||
        !Number.isSafeInteger(response.chunkSize) || response.chunkSize < 12 || response.chunkSize > maxChunk)
      throw new Error("The extension returned invalid recording details.");
    const mimeType = String(media.mimeType || "").split(";")[0].toLowerCase();
    const extensions = { "video/webm": "webm", "video/mp4": "mp4", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
    const extension = extensions[mimeType];
    if (!extension || !mimeType.startsWith(media.kind + "/")) throw new Error("This media format cannot be imported.");
    return { ...media, mimeType, extension, durationMs, name: media.name.trim(), chunkSize: response.chunkSize };
  }
  function chunk(response, offset, length, total) {
    if (response.offset !== offset || typeof response.data !== "string" ||
        response.data.length > Math.ceil(length / 3) * 4 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(response.data))
      throw new Error("An extension import chunk was invalid or out of order.");
    let decoded;
    try { decoded = atob(response.data); } catch { throw new Error("An extension import chunk could not be decoded."); }
    if (decoded.length !== length || btoa(decoded) !== response.data ||
        response.nextOffset !== offset + length || response.done !== (offset + length === total))
      throw new Error("The extension import size did not match the recording.");
    return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  }
  function signature(bytes, type, total) {
    const starts = (values) => values.every((value, index) => bytes[index] === value);
    const valid = type === "image/png" ? starts([137, 80, 78, 71, 13, 10, 26, 10])
      : type === "image/jpeg" ? starts([255, 216, 255])
      : type === "image/webp" ? bytes.length >= 12 && starts([82, 73, 70, 70]) &&
        String.fromCharCode(...bytes.slice(8, 12)) === "WEBP" &&
        new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) + 8 === total
      : type === "video/webm" ? starts([26, 69, 223, 163])
      : bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === "ftyp";
    if (!valid) throw new Error("The imported file does not match its media type.");
  }
  async function importMedia() {
    let manifest;
    if (!/^[a-f0-9]{64}$/.test(nonce || "") || !/^[a-p]{32}$/.test(extensionId || "")) {
      status("This Chrome extension import link is invalid. Open the recording from the extension again.", "error");
      window.removeEventListener("message", receive); return;
    }
    if (state.recorder || state.isPreparing || state.isUploading || state.isImporting) {
      status("Finish the current recording or upload before importing from Chrome.", "error");
      window.removeEventListener("message", receive); return;
    }
    state.isImporting = true; setControls(); status("Opening the recording from Chrome…");
    try {
      const authResponse = await fetch("/api/auth/session"), auth = await authResponse.json();
      if (!authResponse.ok || !auth.authenticated) throw new Error("Sign in to the recorder before importing.");
      const media = metadata(await request("IMPORT_METADATA"));
      const owner = auth.user?.email || "local@localhost";
      const backups = await RecordingStore.list(owner);
      manifest = backups.find(backup => backup.source === "chrome-extension" && backup.extensionId === extensionId &&
        backup.extensionRecordingId === media.id && backup.importComplete === true &&
        backup.bytes === media.bytes && backup.expectedBytes === media.bytes && backup.mimeType === media.mimeType &&
        backup.mediaType === media.kind);
      manifest ||= await RecordingStore.begin({
        owner, name: media.name,
        mimeType: media.mimeType, extension: media.extension, mediaType: media.kind,
        width: media.width, height: media.height, durationMs: media.durationMs,
        source: "chrome-extension", extensionId, extensionRecordingId: media.id,
        expectedBytes: media.bytes, importComplete: false,
      });
      let offset = manifest.importComplete ? media.bytes : 0;
      while (offset < media.bytes) {
        const length = Math.min(media.chunkSize, media.bytes - offset);
        const bytes = chunk(await request("IMPORT_CHUNK", { offset, length }), offset, length, media.bytes);
        if (offset === 0) signature(bytes, media.mimeType, media.bytes);
        await RecordingStore.append(manifest.id, new Blob([bytes], { type: media.mimeType }));
        offset += bytes.length;
        status(`Importing from Chrome · ${Math.round(offset / media.bytes * 100)}%`);
      }
      const stored = await RecordingStore.get(manifest.id);
      if (stored.bytes !== media.bytes) throw new Error("The browser copy is incomplete. Open the original from Chrome again.");
      const blob = await RecordingStore.blob(manifest.id);
      if (blob.size !== media.bytes || blob.type !== media.mimeType) throw new Error("The browser copy could not be verified.");
      if (!manifest.importComplete)
        manifest = await RecordingStore.update(manifest.id, { status: "finished", importComplete: true });
      const previewBlob = media.kind === "video"
        ? await finalizeBrowserBlob(blob, media.durationMs)
        : blob;
      showImportedMedia(previewBlob, manifest);
      try { await request("IMPORT_DONE"); } catch { /* The complete browser copy is safe; the original remains in Chrome. */ }
      url.searchParams.delete("extensionImport"); url.searchParams.delete("extensionId");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      status("Saving to your private recordings library…");
      const saved = await uploadRecording();
      if (saved?.filename) {
        status(media.kind === "image"
          ? "Screenshot saved privately. Find it in My recordings on the website or in Chrome."
          : "Recording saved privately. Find it in My recordings on the website or in Chrome.", "success");
      } else {
        status(`Online saving failed: ${els.uploadStatus.textContent || "Please try again."} Choose Save Online to retry. Your complete browser backup and Chrome original are safe.`, "error");
      }
    } catch (error) {
      if (manifest && !manifest.importComplete)
        await RecordingStore.update(manifest.id, { status: "interrupted", importComplete: false }).catch(() => {});
      status(`Import stopped: ${error.message} Your original is still saved in the Chrome extension.`, "error");
    } finally {
      state.isImporting = false; setControls(); window.removeEventListener("message", receive);
      for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("The import connection closed.")); }
      pending.clear();
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", importMedia, { once: true });
  else importMedia();
})();
