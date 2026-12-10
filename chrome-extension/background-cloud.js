// Cloud upload, sharing, invitations, and local folder export helpers for the
// extension background service worker.
export function createBackgroundCloud({
  ExtensionStore,
  CLOUD_DESTINATIONS,
  CLOUD_PROVIDERS,
  createCloudStorage,
  exportBlob,
  safeFilename,
  isFinishedVideo,
  writeRecordingToFolder,
  folderWrites,
  getState,
  publish,
}) {
  let cloudStorage;
  const cloud = () => (cloudStorage ||= createCloudStorage());
  const cloudUploads = new Map();

  function cloudProvider(provider) {
    if (!CLOUD_DESTINATIONS.includes(provider)) throw new Error("Unbekannter Online-Speicher.");
    return provider;
  }

  function saveToCloud(id, provider) {
    cloudProvider(provider);
    const key = `${provider}:${id}`;
    if (cloudUploads.has(key)) return cloudUploads.get(key);
    const job = (async () => {
      const recording = await ExtensionStore.get(id);
      if (!recording?.bytes || recording.status === "recording") throw new Error("Die Aufnahme ist noch nicht vollständig gespeichert.");
      // The file may have been deleted in the online storage since the last upload.
      const cached = recording.cloud?.[provider];
      if (cached?.itemId && await cloud().itemExists(provider, cached.itemId)) return { item: cached };
      const blob = await exportBlob(recording);
      const stamp = new Date(recording.createdAt || Date.now()).toLocaleString("sv-SE").slice(0, 16).replace(":", "-");
      const filename = safeFilename({ name: `${recording.name || "Aufnahme"} ${stamp}`, mimeType: blob.type || recording.mimeType });
      const item = await cloud().upload(provider, blob, filename);
      const latest = await ExtensionStore.get(id);
      await ExtensionStore.update(id, { cloud: { ...latest?.cloud, [provider]: item } });
      return { item };
    })().finally(() => cloudUploads.delete(key));
    cloudUploads.set(key, job);
    return job;
  }

  // openScope: the open link that still works, since an invitation does not remove it.
  async function rememberShare(id, provider, item, url, scope, { expiresAt, blockDownload } = {}) {
    const latest = await ExtensionStore.get(id);
    const previous = latest?.cloud?.[provider]?.itemId === item.itemId ? latest.cloud[provider] : {};
    const openScope = scope === "people" ? previous.openScope ?? (["anyone", "organization"].includes(previous.scope) ? previous.scope : undefined) : scope;
    await ExtensionStore.update(id, { cloud: { ...latest?.cloud, [provider]: { ...item, shareUrl: url, scope, ...(openScope ? { openScope } : {}),
      expiresAt: expiresAt || null, blockDownload: blockDownload ?? Boolean(previous.blockDownload) } } });
  }

  // Deleting a recording also deletes its online copies, so shared links stop working.
  // An upload still running finishes first; if an online copy cannot be deleted, the recording is kept.
  async function trashCloudCopies(id) {
    await Promise.allSettled(Object.keys(CLOUD_PROVIDERS).map(provider => cloudUploads.get(`${provider}:${id}`)).filter(Boolean));
    const copies = Object.entries((await ExtensionStore.get(id))?.cloud || {}).filter(([, item]) => item?.itemId);
    await Promise.all(copies.map(([provider, item]) => cloud().trash(provider, item.itemId)));
  }

  async function shareFromCloud(id, provider, scope, options = {}) {
    const { item } = await saveToCloud(id, provider);
    const url = await cloud().createLink(provider, item.itemId, scope, options);
    await rememberShare(id, provider, item, url, scope, options);
    return { url, item };
  }

  async function inviteFromCloud(id, provider, { recipients, message, expiresAt, blockDownload }) {
    const { item } = await saveToCloud(id, provider);
    let result;
    try { result = await cloud().invite(provider, item.itemId, { recipients, message, expiresAt, blockDownload }); }
    catch (error) {
      // Google changes the download block before the invitations; keep what the file has now.
      if (error.blockDownload !== undefined) {
        const latest = await ExtensionStore.get(id);
        await ExtensionStore.update(id, { cloud: { ...latest?.cloud, [provider]: { ...latest?.cloud?.[provider], blockDownload: error.blockDownload } } });
      }
      throw error;
    }
    const url = result.url || item.webUrl;
    await rememberShare(id, provider, item, url, "people", { blockDownload });
    return { url, item, invited: result.invited, failed: result.failed };
  }

  function saveVideoToFolder(recording) {
    if (!isFinishedVideo(recording)) throw new Error("Wähle unter „Aufnahmen in Chrome“ ein vollständig gespeichertes Video.");
    if (folderWrites.has(recording.id)) return folderWrites.get(recording.id);
    const saving = (async () => {
      const filename = await writeRecordingToFolder(recording, await exportBlob(recording));
      await ExtensionStore.update(recording.id, { folderSavedAt: Date.now(), folderFile: filename }).catch(() => {});
      if (getState().folderSaveError?.recordingId === recording.id) await publish({ folderSaveError: null });
      return { filename };
    })().finally(() => folderWrites.delete(recording.id));
    folderWrites.set(recording.id, saving);
    return saving;
  }

  return {
    cloud,
    cloudUploads,
    cloudProvider,
    saveToCloud,
    rememberShare,
    trashCloudCopies,
    shareFromCloud,
    inviteFromCloud,
    saveVideoToFolder,
  };
}
