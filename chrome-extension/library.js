// "Meine Aufnahmen": every recording kept in this browser, as a page.
import "./i18n.js";
import { wireAppBar } from "./app-bar.js";
import { configuredCloudProviders } from "./cloud-share.js";
import { getRecordingFolder } from "./recording-folder.js";
import { sentByBackground } from "./capture-core.js";
import { createRecordingLibrary, showIcons } from "./recording-library.js";
import { createSyncBar } from "./library-sync-ui.js";
import { installGlobalErrorLogging } from "./error-log.js";
installGlobalErrorLogging("library");

const $ = id => document.getElementById(id);
async function api(type, values = {}) {
  const response = await chrome.runtime.sendMessage({ target: "background", type, ...values });
  if (!response || response.ok === false) throw new Error(response?.error || "Die Erweiterung antwortet nicht.");
  return response;
}
function message(text = "", error = false) {
  $("libraryMessage").textContent = text;
  $("libraryMessage").hidden = !text;
  $("libraryMessage").classList.toggle("error", error);
}
let busy = false;
async function action(fn) {
  if (busy) return;
  busy = true;
  message();
  try { await fn(); }
  catch (error) { message(error.message, true); }
  finally { busy = false; }
}
let folderName = "", providers = [];
const library = createRecordingLibrary({ $, api, action, message, folderName: () => folderName, cloudProviders: () => providers, cards: true });
const reload = () => library.load().catch(error => message(error.message, true));

wireAppBar({ api, status: message });
showIcons();
[folderName, providers] = await Promise.all([
  getRecordingFolder().then(folder => folder?.name || "").catch(() => ""),
  configuredCloudProviders().catch(() => []),
]);
await reload();
// A recording that finishes or is removed elsewhere shows up here at once.
let lastRecordingId = "";
chrome.runtime.onMessage.addListener((event, sender) => {
  if (!sentByBackground(sender)) return;
  if (["RECORDINGS_REMOVED", "RECORDINGS_CHANGED"].includes(event.type)) reload();
  if (event.type === "STATE_CHANGED" && event.state?.status === "idle" && event.state.recordingId && event.state.recordingId !== lastRecordingId) {
    lastRecordingId = event.state.recordingId;
    reload();
  }
});
// Last, so changes it finds reach the listener above.
void createSyncBar({ $, api }).run();
