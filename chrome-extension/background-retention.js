// Recording listing, library read tracking, and retention cleanup for the
// extension background service worker.
import { inSharedFolder } from "./capture-core.js";

const copyReceipt = record => JSON.stringify([record.bytes, record.folderSavedAt, record.folderFile]);

export function createBackgroundRetention({
  chrome,
  ExtensionStore,
  RECORDING_RETENTION_KEY,
  normalizeRecordingRetention,
  canExpireVideo,
  externalCopyConfirmed,
  folderCopyExists,
  messageRecording,
  exportBlob,
  retentionAlarm,
  terminalStates,
  folderWrites,
  cloudUploads,
  getState,
  isBusy,
  publish,
  forgetRecordingLinks,
  freeSharedCopy = async () => false,
}) {
  let libraryReads = 0;
  let cleaningRecordings = null;
  // Recordings being opened in the editor or handed off; their tab may not be
  // visible to getContexts yet. Cleanup leaves them alone for a while.
  const openingRecordings = new Map();

  async function listRecordings() {
    const cleaned = await globalThis.navigator?.locks?.request("ownscreen-video-exports", { ifAvailable: true }, async lock => {
      if (!lock) return;
      const records = await ExtensionStore.list({ includeExports: true });
      for (const item of records) {
        if (item.status === "exporting") await ExtensionStore.remove(item.id).catch(() => {});
      }
      return records.filter(item => item.status !== "exporting");
    });
    const recordings = cleaned ?? await ExtensionStore.list();
    const state = getState();
    for (const item of recordings) {
      const isActive = state.recordingId === item.id && ["recording", "paused", "stopping"].includes(state.status);
      if (item.status !== "recording" || isActive) continue;
      // Committed chunks remain readable even if the full database cannot save the new status.
      item.status = "interrupted";
      await ExtensionStore.update(item.id, { status: item.status }).catch(error => {
        if (error?.name !== "QuotaExceededError") throw error;
      });
    }
    return recordings.map(messageRecording);
  }

  async function withLibraryRead(task) {
    libraryReads++;
    try { return await task(); }
    finally { libraryReads--; }
  }

  function mayCleanRecordings() {
    return terminalStates.includes(getState().status) && !isBusy() &&
      !libraryReads && !cloudUploads.size && !folderWrites.size;
  }

  async function recordingRetention() {
    const stored = await chrome.storage.local.get(RECORDING_RETENTION_KEY);
    return normalizeRecordingRetention(stored[RECORDING_RETENTION_KEY]);
  }

  function recordingOpening(id) {
    for (const [key, until] of openingRecordings) if (until <= Date.now()) openingRecordings.delete(key);
    openingRecordings.set(id, Date.now() + 120000);
  }

  async function openEditorIds() {
    const editorUrl = chrome.runtime.getURL("editor.html");
    const ids = new Set();
    for (const context of await chrome.runtime.getContexts({ contextTypes: ["TAB"] })) {
      if (context.documentUrl?.startsWith(editorUrl + "?")) ids.add(new URL(context.documentUrl).searchParams.get("id"));
    }
    return ids;
  }

  // Read synchronously, so it stays current inside the delete transaction.
  function recordingInUse(id) {
    return (openingRecordings.get(id) || 0) > Date.now();
  }

  function cleanExpiredRecordings() {
    if (cleaningRecordings) return cleaningRecordings;
    cleaningRecordings = (async () => {
      const days = await recordingRetention();
      if (!days || !mayCleanRecordings()) return;
      const cutoff = Date.now() - days * 86400000;
      const checks = {
        folderCopyExists: async record => folderCopyExists(record, await exportBlob(record)),
      };
      const removed = new Set(), freed = new Set();
      // A save receipt is history. Each video is deleted right after its own
      // copy is confirmed, and only if nothing changed or opened it meanwhile.
      for (const candidate of await ExtensionStore.list()) {
        if (!canExpireVideo(candidate, cutoff) || recordingInUse(candidate.id) || !mayCleanRecordings()) continue;
        if ((await openEditorIds()).has(candidate.id)) continue;
        // In the folder shared with the desktop app the recording stays listed and plays from its file.
        if (inSharedFolder(candidate)) {
          const open = await openEditorIds();
          if (await freeSharedCopy(candidate, ({ id }) => mayCleanRecordings() && !open.has(id) && !recordingInUse(id)).catch(() => false))
            freed.add(candidate.id);
          continue;
        }
        if (!await externalCopyConfirmed(candidate, checks)) continue;
        if (days !== await recordingRetention()) break;
        const editors = await openEditorIds();
        const receipt = copyReceipt(candidate);
        const ids = await ExtensionStore.removeExpiredVideos(cutoff, (id, record) => id !== candidate.id ||
          copyReceipt(record) !== receipt || !mayCleanRecordings() || editors.has(id) || recordingInUse(id));
        for (const id of ids) removed.add(id);
      }
      if (freed.size) {
        chrome.runtime.sendMessage({ type: "RECORDINGS_CHANGED" }).catch(() => {});
        await forgetRecordingLinks([...freed]);
      }
      if (!removed.size) return;
      const state = getState();
      const patch = {};
      if (removed.has(state.recordingId)) patch.recordingId = null;
      if (removed.has(state.lastRecordingResult?.id)) patch.lastRecordingResult = null;
      if (Object.keys(patch).length) await publish(patch);
      chrome.runtime.sendMessage({ type: "RECORDINGS_REMOVED" }).catch(() => {});
      await forgetRecordingLinks([...removed]);
    })().finally(() => { cleaningRecordings = null; });
    return cleaningRecordings;
  }

  async function updateRetentionAlarm() {
    if (!chrome.alarms) return;
    if (!await recordingRetention()) await chrome.alarms.clear(retentionAlarm);
    else if (!await chrome.alarms.get(retentionAlarm)) await chrome.alarms.create(retentionAlarm, { periodInMinutes: 1440 });
  }

  return {
    listRecordings,
    withLibraryRead,
    mayCleanRecordings,
    recordingRetention,
    recordingOpening,
    openEditorIds,
    recordingInUse,
    cleanExpiredRecordings,
    updateRetentionAlarm,
  };
}
