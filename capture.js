/* Durable ordered chunks. Each transaction commits before a chunk is released. */
window.RecordingStore = (() => {
  let dbPromise;
  function db() {
    return (dbPromise ||= new Promise((resolve, reject) => {
      const r = indexedDB.open("screenrecorder-v2", 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("sessions", { keyPath: "id" });
        r.result.createObjectStore("chunks", { keyPath: ["id", "seq"] });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }));
  }
  async function transaction(stores, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(stores, mode);
      let value;
      try {
        value = fn(tx);
      } catch (e) {
        reject(e);
        return;
      }
      tx.oncomplete = () =>
        resolve(typeof value === "function" ? value() : value);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () =>
        reject(tx.error || new Error("Storage transaction cancelled"));
    });
  }
  const get = async (id) =>
    transaction(["sessions"], "readonly", (tx) => {
      const r = tx.objectStore("sessions").get(id);
      return () => r.result;
    });
  return {
    async begin(data) {
      const id = crypto.randomUUID();
      const session = {
        ...data,
        id,
        nextSeq: 0,
        bytes: 0,
        status: "recording",
        createdAt: Date.now(),
      };
      await transaction(["sessions"], "readwrite", (tx) =>
        tx.objectStore("sessions").put(session),
      );
      return session;
    },
    get,
    async update(id, data) {
      const s = await get(id);
      if (!s) return;
      Object.assign(s, data);
      await transaction(["sessions"], "readwrite", (tx) =>
        tx.objectStore("sessions").put(s),
      );
      return s;
    },
    async append(id, blob) {
      const data = await blob.arrayBuffer();
      const s = await get(id);
      if (!s) throw new Error("Recording recovery session missing");
      const seq = s.nextSeq++;
      s.bytes += blob.size;
      await transaction(["sessions", "chunks"], "readwrite", (tx) => {
        tx.objectStore("sessions").put(s);
        tx.objectStore("chunks").put({ id, seq, data, type: blob.type });
      });
    },
    async blob(id) {
      const s = await get(id);
      if (!s) throw new Error("Recording recovery session missing");
      const chunks = await transaction(["chunks"], "readonly", (tx) => {
        const blobs = [];
        const r = tx
          .objectStore("chunks")
          .openCursor(
            IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]),
          );
        r.onsuccess = () => {
          const cursor = r.result;
          if (!cursor) return;
          blobs.push(new Blob([cursor.value.data || cursor.value.blob]));
          cursor.continue();
        };
        return () => blobs;
      });
      return new Blob(chunks, { type: s.mimeType });
    },
    async list(owner, { recoverableOnly = false } = {}) {
      const list = await transaction(["sessions"], "readonly", (tx) => {
        const r = tx.objectStore("sessions").getAll();
        return () => r.result;
      });
      return list
        .filter((s) => s.owner === owner && s.bytes > 0 &&
          (!recoverableOnly || !["downloaded", "uploaded"].includes(s.status)))
        .sort((a, b) => b.createdAt - a.createdAt);
    },
    async remove(id) {
      await transaction(["sessions", "chunks"], "readwrite", (tx) => {
        tx.objectStore("sessions").delete(id);
        tx.objectStore("chunks").delete(
          IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]),
        );
      });
    },
  };
})();
window.makeWorkerTrack = async (source, camera, config) => {
  if (
    !window.MediaStreamTrackProcessor ||
    !window.MediaStreamTrackGenerator ||
    !window.OffscreenCanvas
  )
    return null;
  let worker, sourceClone, cameraClone, output;
  try {
    sourceClone = source.clone();
    cameraClone = camera?.clone();
    const readable = new MediaStreamTrackProcessor({ track: sourceClone })
      .readable;
    const cameraReadable = cameraClone
      ? new MediaStreamTrackProcessor({ track: cameraClone }).readable
      : null;
    output = new MediaStreamTrackGenerator({ kind: "video" });
    worker = new Worker("/compositor.js");
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Compositor unavailable")),
        3000,
      );
      worker.onmessage = (e) => {
        if (e.data.ready) {
          clearTimeout(timer);
          resolve();
        }
      };
      worker.onerror = (e) => {
        clearTimeout(timer);
        reject(new Error(e.message));
      };
      worker.postMessage(
        { readable, cameraReadable, writable: output.writable, config },
        [
          readable,
          output.writable,
          ...(cameraReadable ? [cameraReadable] : []),
        ],
      );
    });
    worker.onmessage = (e) => {
      if (e.data.frames) state.workerFrames = e.data.frames;
      if (e.data.error && state.recorder) stopRecording();
    };
    return {
      track: output,
      update: (c) => worker.postMessage({ config: c }),
      close: () => {
        sourceClone.stop();
        cameraClone?.stop();
        output.stop();
        worker.terminate();
      },
    };
  } catch (e) {
    worker?.terminate();
    sourceClone?.stop();
    cameraClone?.stop();
    output?.stop();
    return null;
  }
};
window.resumableUpload = async (blob, manifest, progress) => {
  const request = async (path, options = {}) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const r = await fetch(path, options);
        const data = await r.json();
        if (!r.ok) {
          const e = new Error(data.error || "Upload failed");
          e.status = r.status;
          throw e;
        }
        return data;
      } catch (e) {
        if ((e.status && e.status < 500) || attempt === 3) throw e;
        progress("Connection interrupted. Retrying…");
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      }
    }
  };
  let session;
  if (manifest.uploadId) {
    try {
      session = await request("/api/uploads/" + manifest.uploadId);
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }
  if (session?.result) return session.result;
  if (!session) {
    session = await request("/api/uploads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: manifest.name,
        extension: manifest.extension,
        bytes: blob.size,
      }),
    });
    manifest.uploadId = session.id;
    if (manifest.id)
      await RecordingStore.update(manifest.id, { uploadId: session.id });
  }
  const partSize = session.partSize;
  let offset = session.received || 0,
    part = session.nextPart || 0;
  while (offset < blob.size) {
    const end = Math.min(blob.size, offset + partSize);
    session = await request(`/api/uploads/${session.id}/parts/${part}`, {
      method: "PUT",
      body: blob.slice(offset, end),
    });
    offset = session.received;
    part = session.nextPart;
    progress(`Saving online · ${Math.round((offset / blob.size) * 100)}%`);
    session.id = manifest.uploadId || session.id;
  }
  // Store the id before any chunks are sent, including screenshot uploads without a recovery record.
  return request(`/api/uploads/${manifest.uploadId || session.id}/complete`, {
    method: "POST",
  });
};
/* Finalize the small WebM header without reading the entire recording into RAM. */
window.finalizeBrowserBlob = async (blob, durationMs) => {
  if (
    !blob.type.includes("webm") ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  )
    return blob;
  try {
    const bytes = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
    const vint = (offset, identifier = false) => {
      const first = bytes[offset];
      if (!first) throw new Error("Invalid EBML");
      let length = 1,
        mask = 128;
      while (!(first & mask)) {
        length++;
        mask >>= 1;
      }
      if (length > 8) throw new Error("Invalid EBML size");
      let value = identifier ? first : first & (mask - 1),
        unknown = !identifier && value === mask - 1;
      for (let i = 1; i < length; i++) {
        value = value * 256 + bytes[offset + i];
        unknown = unknown && bytes[offset + i] === 255;
      }
      return { length, value, unknown };
    };
    const element = (offset) => {
      const tag = vint(offset, true),
        size = vint(offset + tag.length);
      const start = offset + tag.length + size.length;
      return { id: tag.value, offset, start, end: start + size.value, size };
    };
    const ebml = element(0),
      segment = element(ebml.end);
    if (segment.id !== 0x18538067 || !segment.size.unknown) return blob;
    let info;
    for (let pos = segment.start; pos < bytes.length; ) {
      const e = element(pos);
      if (e.id === 0x114d9b74) return blob;
      if (e.id === 0x1549a966) {
        info = e;
        break;
      }
      if (e.end > bytes.length || e.end <= pos) return blob;
      pos = e.end;
    }
    if (!info || info.end > bytes.length) return blob;
    let scale = 1000000,
      duration;
    for (let pos = info.start; pos < info.end; ) {
      const e = element(pos);
      if (e.end > info.end) throw new Error("Invalid WebM Info");
      if (e.id === 0x2ad7b1) {
        scale = 0;
        for (let i = e.start; i < e.end; i++) scale = scale * 256 + bytes[i];
      }
      if (e.id === 0x4489) duration = e;
      pos = e.end;
    }
    const value = (durationMs * 1e6) / scale;
    if (duration) {
      const copy = bytes.slice(0, info.end),
        view = new DataView(copy.buffer);
      const width = duration.end - duration.start;
      if (width !== 4 && width !== 8) return blob;
      const existing =
        width === 4
          ? view.getFloat32(duration.start)
          : view.getFloat64(duration.start);
      if (existing > 0) return blob;
      if (width === 4) view.setFloat32(duration.start, value);
      else view.setFloat64(duration.start, value);
      return new Blob([copy, blob.slice(info.end)], { type: blob.type });
    }
    const extra = new Uint8Array(11);
    extra.set([0x44, 0x89, 0x88]);
    new DataView(extra.buffer).setFloat64(3, value);
    const payloadSize = info.end - info.start + extra.length;
    let sizeLength = info.size.length;
    while (payloadSize >= 2 ** (7 * sizeLength) - 1) sizeLength++;
    const sizeBytes = new Uint8Array(sizeLength);
    let remaining = payloadSize;
    for (let i = sizeLength - 1; i >= 0; i--) {
      sizeBytes[i] = remaining % 256;
      remaining = Math.floor(remaining / 256);
    }
    sizeBytes[0] |= 1 << (8 - sizeLength);
    return new Blob(
      [
        blob.slice(0, info.offset),
        new Uint8Array([0x15, 0x49, 0xa9, 0x66]),
        sizeBytes,
        blob.slice(info.start, info.end),
        extra,
        blob.slice(info.end),
      ],
      { type: blob.type },
    );
  } catch {
    return blob;
  }
};
