// "Desktop-App" in the settings: choose the shared folder, sync now, turn it off.
import { confirmingClick } from "./confirm-button.js";
import { folderAccess, getSyncFolder, setSyncFolder } from "./folder-handle.js";
import { allowSyncFolder, runSync, syncText } from "./library-sync-ui.js";

const NAME = "OwnScreen";
// The folder the desktop app uses always has this name, so its parent is fine as well.
async function pickFolder() {
  const picked = await showDirectoryPicker({ id: "ownscreen-library", mode: "readwrite", startIn: "videos" });
  const folder = picked.name === NAME ? picked : await picked.getDirectoryHandle(NAME, { create: true });
  if (await folder.queryPermission(folderAccess) !== "granted") throw new Error("Chrome hat den Schreibzugriff nicht erteilt. Wähle den Ordner erneut aus.");
  return folder;
}

export async function initSyncSettings({ $, api }) {
  const buttons = ["chooseSyncFolder", "allowSyncFolder", "syncNow", "stopSync"].map($);
  let folder = null, busy = false;
  const say = (text = "", error = false) => {
    $("syncStatus").textContent = text;
    $("syncStatus").dataset.error = String(error);
  };
  function show(result = {}) {
    $("syncFolderLabel").hidden = !folder;
    $("syncFolderName").textContent = folder ? folder.name : "Nicht eingerichtet.";
    $("chooseSyncFolder").querySelector("span:last-child").textContent = folder ? "Ordner ändern" : "Ordner der Desktop-App auswählen";
    $("chooseSyncFolder").classList.toggle("primary", !folder);
    $("allowSyncFolder").hidden = !folder || !result.paused;
    $("syncNow").hidden = !folder || Boolean(result.paused);
    $("stopSync").hidden = !folder;
    if (folder && "on" in result) say(syncText(result), Boolean(result.error));
  }
  async function action(work) {
    if (busy) return;
    busy = true;
    try { await work(); }
    catch (error) { if (error.name !== "AbortError") say(error.message || "Der Ordner konnte nicht ausgewählt werden.", true); }
    finally { busy = false; for (const button of buttons) button.disabled = false; }
  }
  const sync = options => {
    say("Wird abgeglichen…");
    for (const button of buttons) button.disabled = true;
    return runSync(api, show, options);
  };
  $("chooseSyncFolder").onclick = () => action(async () => {
    const chosen = await pickFolder();
    if (folder && !await folder.isSameEntry(chosen)) await api("STOP_LIBRARY_SYNC");
    await setSyncFolder(chosen);
    folder = chosen;
    await sync({ start: true });
  });
  $("allowSyncFolder").onclick = () => action(async () => {
    if (await allowSyncFolder(folder)) await sync();
    else say("Chrome hat den Schreibzugriff nicht erteilt. Wähle den Ordner erneut aus.", true);
  });
  $("syncNow").onclick = () => action(sync);
  $("stopSync").onclick = confirmingClick($("stopSync"), () => action(async () => {
    await api("STOP_LIBRARY_SYNC");
    folder = null;
    show();
    say("Synchronisierung ausgeschaltet. Die Dateien liegen weiter im Ordner.");
  }), { prompt: "Wirklich ausschalten?" });
  folder = await getSyncFolder().catch(() => null);
  show(folder && await folder.queryPermission(folderAccess).catch(() => "") !== "granted" ? { on: true, paused: true } : {});
}
