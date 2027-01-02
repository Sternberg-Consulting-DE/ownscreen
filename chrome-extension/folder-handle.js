// The folders the user picked, kept as File System Access handles: "directory" for new videos
// and "library" for the folder shared with the desktop app.
export const folderAccess = { mode: "readwrite" };

export async function folderSetting(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("sternberg-recorder-storage-folder", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("settings");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("settings", mode);
      const request = operation(tx.objectStore("settings"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || new Error("Chrome konnte die Ordnereinstellung nicht speichern."));
    });
  } finally { db.close(); }
}

export const getSyncFolder = async () => (await folderSetting("readonly", store => store.get("library"))) ?? null;
export const setSyncFolder = folder => folderSetting("readwrite", store => folder ? store.put(folder, "library") : store.delete("library"));

// The file of a recording in the folder shared with the desktop app. Never asks for access.
export async function sharedFile(record) {
  const folder = await getSyncFolder();
  if (!folder || await folder.queryPermission(folderAccess) !== "granted")
    throw new Error("Diese Aufnahme liegt im Ordner der Desktop-App. Erlaube den Zugriff unter „Meine Aufnahmen“.");
  const file = await folder.getFileHandle(record.syncFile.name).then(handle => handle.getFile()).catch(() => null);
  if (!file?.size) throw new Error("Die Datei liegt nicht mehr im Ordner der Desktop-App.");
  return file;
}
