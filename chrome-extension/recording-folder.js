import { safeFilename, screenshotSaveDestination } from "./capture-core.js";
import { folderAccess as access, folderSetting } from "./folder-handle.js";

const chooseAgain = "Klicke in den Recorder-Einstellungen auf „Schreibzugriff erlauben“ oder wähle den Speicherordner erneut.";

export async function pickRecordingFolder() {
  if (!globalThis.showDirectoryPicker) throw new Error("Öffne die Recorder-Einstellungen in Chrome, um einen Ordner auszuwählen.");
  // The native dialog must be called while the user's click still has transient activation.
  const folder = await globalThis.showDirectoryPicker({ id: "sternberg-recordings", mode: "readwrite" });
  if (await folder.queryPermission(access) !== "granted") throw new Error(chooseAgain);
  await folderSetting("readwrite", store => store.put(folder, "directory"));
  return folder.name;
}

// Turns the chosen folder on (or off) as the place for new videos. Screenshots keep where they went.
export async function setFolderDestination(selected) {
  const { captureSettings = {} } = await chrome.storage.local.get("captureSettings");
  const wasSelected = captureSettings.saveDestination === "folder";
  if (wasSelected === selected) return;
  const settings = { ...captureSettings, saveDestination: selected ? "folder" : "local" };
  if (selected && !settings.screenshotDestination)
    settings.screenshotDestination = screenshotSaveDestination(captureSettings);
  await chrome.storage.local.set({ captureSettings: settings });
}

export async function getRecordingFolder() {
  return (await folderSetting("readonly", store => store.get("directory"))) ?? null;
}

export async function clearRecordingFolder() {
  await folderSetting("readwrite", store => store.delete("directory"));
}

export function recordingFilename(record, blob) {
  const mimeType = blob.type.split(";")[0].trim().toLowerCase();
  if (!["video/mp4", "video/webm", "audio/mp4", "audio/webm", "image/png", "image/jpeg", "image/webp"].includes(mimeType) || !blob.size || !record.id)
    throw new Error("Die Aufnahme ist unvollständig oder das Dateiformat wird nicht unterstützt.");
  const safe = safeFilename({ name: record.name, mimeType });
  const extension = safe.slice(safe.lastIndexOf("."));
  const name = safe.slice(0, -extension.length).trim();
  // Leave room for the date and collision suffix on filesystems with a 255-byte limit.
  let title = "";
  const encoder = new TextEncoder();
  for (const character of name) {
    if (encoder.encode(title + character).length > 110) break;
    title += character;
  }
  // Title and day only (dd-mm-yyyy); a second recording with the same name that day gets " (2)".
  const date = new Date(record.createdAt), pad = value => String(value).padStart(2, "0");
  const day = Number.isFinite(date.getTime()) ? ` ${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()}` : "";
  return { stem: `${title || "Aufnahme"}${day}`, extension };
}

// Four bytes at a time: a recording can be several gigabytes.
function sameBytes(a, b) {
  const words = a.byteLength >> 2, [x, y] = [a, b].map(buffer => new Uint32Array(buffer, 0, words));
  for (let i = 0; i < words; i++) if (x[i] !== y[i]) return false;
  const [rest, other] = [a, b].map(buffer => new Uint8Array(buffer, words * 4));
  return a.byteLength === b.byteLength && rest.every((value, index) => value === other[index]);
}
export async function sameContents(file, blob) {
  if (file.size !== blob.size) return false;
  const block = 8 * 1024 * 1024;
  for (let at = 0; at < file.size; at += block) {
    const [a, b] = await Promise.all([file, blob].map(item => item.slice(at, at + block).arrayBuffer()));
    if (!sameBytes(a, b)) return false;
  }
  return true;
}

// A name in taken is skipped as if another file had it.
export async function saveFile(directory, stem, extension, blob, taken = new Set()) {
  for (let index = 1; ; index++) {
    const name = `${stem}${index === 1 ? "" : ` (${index})`}${extension}`;
    if (taken.has(name)) continue;
    try {
      const existing = await directory.getFileHandle(name);
      if (await sameContents(await existing.getFile(), blob)) return name;
      continue;
    } catch (error) {
      if (error.name === "TypeMismatchError") continue; // An existing directory occupies this name.
      if (error.name !== "NotFoundError") throw error;
    }
    const handle = await directory.getFileHandle(name, { create: true });
    let writer;
    try {
      // Chrome commits the replacement only when close succeeds.
      writer = await handle.createWritable({ mode: "exclusive" });
      if ((await handle.getFile()).size) {
        await writer.abort();
        continue;
      }
      await writer.write(blob);
      await writer.close();
      return name;
    } catch (error) {
      if (writer) {
        await writer.abort().catch(() => {});
        // Discard only the empty placeholder opened by this attempt.
        try {
          const current = await directory.getFileHandle(name);
          if (await current.isSameEntry(handle) && !(await current.getFile()).size)
            await directory.removeEntry(name);
        } catch { /* The folder can be unplugged or its permission revoked mid-write. */ }
      }
      throw error;
    }
  }
}

export async function writeRecordingToFolder(record, blob) {
  const directory = await getRecordingFolder();
  if (!directory) throw new Error("Wähle zuerst einen Speicherordner in den Recorder-Einstellungen.");
  const { stem, extension } = recordingFilename(record, blob);
  try {
    if (await directory.queryPermission(access) !== "granted")
      throw new DOMException(chooseAgain, "NotAllowedError");
    // Multiple extension pages and worker events may retry the same recording simultaneously.
    return await navigator.locks.request("sternberg-recording-file:" + stem + extension,
      () => saveFile(directory, stem, extension, blob));
  } catch (error) {
    if (["NotAllowedError", "SecurityError", "NotFoundError"].includes(error.name)) throw new Error(chooseAgain, { cause: error });
    throw new Error("Die Aufnahme konnte nicht in den Ordner geschrieben werden. Prüfe den Speicherplatz und den Schreibzugriff und versuche es erneut.", { cause: error });
  }
}

// Read-only check before auto-delete: never prompts, never writes. Confirms
// only the file this recording was saved as, with exactly these contents.
export async function folderCopyExists(record, blob) {
  if (!record?.folderFile || !(blob instanceof Blob) || !blob.size) return false;
  try {
    const directory = await getRecordingFolder();
    if (!directory || await directory.queryPermission(access) !== "granted") return false;
    return await sameContents(await (await directory.getFileHandle(record.folderFile)).getFile(), blob);
  } catch { return false; /* Missing, unreadable or replaced by a folder: not confirmed. */ }
}
