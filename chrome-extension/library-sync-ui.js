// The sync with the desktop app as pages show it: one line of text, and a hint on
// "Meine Aufnahmen" while copying or when something needs the user.
import { folderAccess, getSyncFolder } from "./folder-handle.js";

const count = (n, one, many) => n === 1 ? one : `${n} ${many}`;
export function syncText(result) {
  if (result.error) return result.error;
  if (result.paused) return "Die Synchronisierung mit der Desktop-App pausiert. Chrome braucht wieder Zugriff auf den Ordner.";
  if (result.busy) return "Der Abgleich mit der Desktop-App geht nach der Aufnahme weiter.";
  if (result.remaining) return count(result.remaining, "Noch 1 Aufnahme wird für die Desktop-App kopiert…", "Aufnahmen werden noch für die Desktop-App kopiert…");
  return result.desktop ? count(result.count, "1 Aufnahme ist in beiden Apps.", "Aufnahmen sind in beiden Apps.")
    : count(result.count, "1 Aufnahme liegt im gemeinsamen Ordner.", "Aufnahmen liegen im gemeinsamen Ordner.") + " Öffne die Aufnahmen in der Desktop-App, damit sie Tags und Sammlungen übernimmt.";
}

// Runs passes until everything is copied and reports after each one.
export async function runSync(api, onUpdate, options = {}) {
  for (;;) {
    let result;
    try { result = await api("SYNC_LIBRARY", options); }
    catch (error) { result = { on: true, count: 0, remaining: 0, error: error.message }; }
    onUpdate(result);
    options = {};
    if (!result.remaining || result.error || result.busy || result.paused) return result;
  }
}

// Called directly from a click, while Chrome still accepts a question to the user.
export const allowSyncFolder = async folder => await folder?.requestPermission(folderAccess) === "granted";

export function createSyncBar({ $, api }) {
  const bar = $("syncBar"), text = $("syncText"), button = $("syncAction");
  let folder = null, running = null, asked = false;
  function show(result) {
    const paused = Boolean(result.paused), failed = Boolean(result.error);
    bar.hidden = !(paused || failed || result.remaining);
    bar.dataset.tone = failed ? "error" : paused ? "warn" : "info";
    text.textContent = bar.hidden ? "" : syncText(result);
    button.hidden = !paused && !failed;
    asked = paused;
    button.querySelector("span:last-child").textContent = paused ? "Zugriff erlauben" : "Einstellungen öffnen";
  }
  async function run() {
    folder = await getSyncFolder().catch(() => null);
    if (!folder) { bar.hidden = true; return; }
    return running ||= runSync(api, show).finally(() => { running = null; });
  }
  button.onclick = async () => {
    if (!asked) return api("OPEN_OPTIONS", { section: "desktopSync" });
    if (await allowSyncFolder(folder).catch(() => false)) await run();
  };
  // Changes made in the desktop app show up when the user comes back to this page.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void run(); });
  window.addEventListener("focus", () => void run());
  return { run };
}
