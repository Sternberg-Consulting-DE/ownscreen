import { initializeTheme } from "./theme.js";
import "./i18n.js";
import { requestCloudPermissions } from "./cloud-storage.js";
import { chooseCloudFolder } from "./cloud-folder-picker.js";
import { getRecordingFolder, pickRecordingFolder, setFolderDestination } from "./recording-folder.js";
import { cloudErrorText } from "./cloud-share.js";
import { startDotField } from "./dot-field.js";

// The page the worker opens after install: pin, allow microphone and camera,
// connect an online storage, then a first test recording.
const dots = startDotField();
const $ = id => document.getElementById(id);
const steps = [...document.querySelectorAll(".step")];
const panes = [...document.querySelectorAll(".pane")];
const last = panes.length - 1;
const firefox = /Firefox\//.test(navigator.userAgent);
// tracking: the test recording was asked for; recorded: it has really begun.
let current = 0, tracking = false, recorded = false;

async function api(type, values = {}) {
  const result = await chrome.runtime.sendMessage({ target: "background", type, ...values });
  if (!result?.ok) throw new Error(result?.error || "Die Erweiterung antwortet nicht.");
  return result;
}

function go(step) {
  current = Math.max(0, Math.min(last, step));
  steps.forEach((button, index) => {
    if (index === current) button.setAttribute("aria-current", "step"); else button.removeAttribute("aria-current");
    button.toggleAttribute("data-done", index < current);
  });
  panes.forEach((pane, index) => { pane.hidden = index !== current; });
  // The frame asks for access only when its step is shown, and is unloaded
  // when the step is left, so camera and microphone turn off.
  const frame = $("permissionFrame");
  if (current === 1 && !frame.getAttribute("src")) frame.src = "media-permission.html?kinds=microphone,camera&embedded";
  if (current !== 1 && frame.getAttribute("src")) { frame.removeAttribute("src"); dots?.release(frame); }
  if (current === 2) refreshCloud().catch(() => {});
  if (current === 1 || current === 0) checkPinned().catch(() => {});
}

async function checkPinned() {
  const settings = await chrome.action?.getUserSettings?.();
  $("pinnedNote").hidden = !settings?.isOnToolbar;
}

addEventListener("message", event => {
  if (event.origin !== location.origin || event.source !== $("permissionFrame").contentWindow) return;
  const data = event.data || {};
  if (data.source !== "ownscreen-permission") return;
  if ("pointer" in data) {
    const frame = $("permissionFrame"), box = frame.getBoundingClientRect();
    if (data.pointer) dots?.follow(box.left + frame.clientLeft + data.pointer.x, box.top + frame.clientTop + data.pointer.y, frame);
    else dots?.release(frame);
    return;
  }
  if (Number.isFinite(data.height)) $("permissionFrame").style.height = `${Math.ceil(data.height)}px`;
  if (data.done) go(current + 1);
});

// Nothing chosen yet: a small "Überspringen" link. Once a folder or a storage is set: "Weiter".
let folderName = "", cloudConnected = false;
function renderNext() {
  const chosen = Boolean(folderName) || cloudConnected;
  $("cloudNext").hidden = !chosen;
  $("cloudSkip").hidden = chosen;
}
function renderFolder(name) {
  folderName = name || "";
  const card = $("folderCard");
  card.toggleAttribute("data-connected", Boolean(folderName));
  $("folderNote").textContent = `„${folderName}“`;
  $("folderNote").hidden = !folderName;
  $("folderButton").textContent = folderName ? "Ordner ändern" : "Ordner auswählen";
  renderNext();
}
function renderCloud(providers = {}) {
  cloudConnected = false;
  for (const card of document.querySelectorAll(".cloud[data-provider]")) {
    const provider = providers[card.dataset.provider] || {};
    cloudConnected ||= Boolean(provider.connected);
    card.toggleAttribute("data-connected", Boolean(provider.connected));
    card.querySelector(".ok-note").hidden = !provider.connected;
    const button = card.querySelector(".connect");
    button.hidden = Boolean(provider.connected);
    button.disabled = provider.configured === false;
    if (provider.connected) showCloudError(card, "");
  }
  renderNext();
}
// A failed sign-in or folder choice is shown in its own card; sign-in buttons offer to try again.
function showCloudError(card, text) {
  const error = card.querySelector(".cloud-error");
  error.textContent = text;
  error.hidden = !text;
  card.toggleAttribute("data-error", Boolean(text));
  const button = card.querySelector(".connect");
  if (button.dataset.label) button.textContent = text ? "Erneut versuchen" : button.dataset.label;
}
async function refreshCloud() {
  const { captureSettings = {} } = await chrome.storage.local.get("captureSettings");
  const folder = captureSettings.saveDestination === "folder" ? await getRecordingFolder().catch(() => null) : null;
  renderFolder(folder?.name);
  renderCloud((await api("CLOUD_STATUS")).providers);
}
// The same folder as in the settings: new videos are written straight into it.
// Firefox has no folder picker, and its settings hide the folder too.
$("folderCard").hidden = !globalThis.showDirectoryPicker;
$("folderButton").addEventListener("click", async () => {
  const card = $("folderCard");
  showCloudError(card, "");
  try {
    const name = await pickRecordingFolder();
    await setFolderDestination(true);
    renderFolder(name);
  } catch (error) {
    if (error.name !== "AbortError") showCloudError(card, error.message || "Der Ordner konnte nicht ausgewählt werden.");
  }
});
for (const card of document.querySelectorAll(".cloud[data-provider]")) {
  const id = card.dataset.provider, name = card.querySelector("b").textContent;
  card.querySelector(".connect").addEventListener("click", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    showCloudError(card, "");
    button.textContent = `Anmeldung bei ${name}…`;
    try {
      await requestCloudPermissions(id);
      renderCloud((await api("CLOUD_CONNECT", { provider: id })).providers);
      // Recordings go into a folder the user picks, as in the settings.
      const providers = await chooseCloudFolder({ provider: id, name, api });
      if (providers) renderCloud(providers);
    } catch (error) {
      showCloudError(card, cloudErrorText(error, name));
    } finally {
      button.disabled = false;
      if (!card.hasAttribute("data-error")) button.textContent = button.dataset.label;
    }
  });
}

// Step 4: explain Chrome's screen picker first, then start like the shortcut does.
function showRecording(recording) {
  $("finishedView").hidden = recording;
  $("recordingView").hidden = !recording;
}
$("shareDialog").dataset.os = /Mac/.test(navigator.platform) ? "mac" : "other";
// Firefox's recorder tab explains its own share button, so the Chrome picker hint is skipped.
$("tryButton").addEventListener("click", () => {
  $("startError").hidden = true;
  if (firefox) startTry(); else $("shareDialog").showModal();
});
$("shareCancel").addEventListener("click", () => $("shareDialog").close());
$("shareConfirm").addEventListener("click", () => { $("shareDialog").close(); startTry(); });
async function startTry() {
  try {
    const { captureSettings = {} } = await chrome.storage.local.get("captureSettings");
    await api("START_RECORDING", { options: { ...captureSettings, source: "screen", regionCapture: false } });
    tracking = true; recorded = false;
  } catch (error) {
    $("startError").textContent = error.message;
    $("startError").hidden = false;
  }
}
chrome.runtime.onMessage.addListener(message => {
  if (message?.type !== "STATE_CHANGED" || !tracking) return;
  const status = message.state?.status;
  // "idle" also comes between the steps of a start (before the picker, and in
  // Firefox while the recorder tab waits for its share button), so only an
  // error or the end of a recording that really ran ends the tracking.
  const running = ["recording", "paused"].includes(status);
  showRecording(running);
  if (status === "error" && message.state.error) { $("startError").textContent = message.state.error; $("startError").hidden = false; }
  if (status === "error" || (status === "idle" && (recorded || message.state.startAbandoned))) tracking = false;
  recorded ||= running;
});
$("libraryButton").addEventListener("click", () => api("OPEN_LIBRARY").catch(() => {}));
$("shortcutsButton").addEventListener("click", () => api("OPEN_SHORTCUTS").catch(() => {}));
// Firefox cannot open its shortcut page for an extension.
$("shortcutsButton").hidden = firefox;
// The real shortcuts: macOS shows ⇧⌘8, and the user may have changed them.
// A command without a shortcut (Chrome skips keys another extension holds) reads "Nicht festgelegt".
function shortcutKeys(shortcut = "") {
  return shortcut.includes("+") ? shortcut.split("+") : [...shortcut];
}
function unsetShortcut() {
  const note = document.createElement("span");
  note.className = "muted";
  note.textContent = "Nicht festgelegt";
  return note;
}
async function showShortcuts() {
  const commands = new Map((await chrome.commands?.getAll?.() || []).map(command => [command.name, command.shortcut]));
  if (!commands.size) return;
  for (const slot of document.querySelectorAll("[data-command]")) {
    const shortcut = commands.get(slot.dataset.command);
    // The "Oder drücke …" hint has nothing to say without a shortcut.
    const hint = slot.closest("p");
    if (hint) hint.hidden = !shortcut;
    if (hint && !shortcut) continue;
    slot.replaceChildren(...(shortcut ? shortcutKeys(shortcut).flatMap((key, index) => {
      const kbd = document.createElement("kbd");
      kbd.textContent = key;
      return index ? [" ", kbd] : [kbd];
    }) : [unsetShortcut()]));
  }
}

steps.forEach((button, index) => button.addEventListener("click", () => go(index)));
for (const button of document.querySelectorAll(".next")) button.addEventListener("click", () => go(current + 1));
$("skipButton").addEventListener("click", () => go(last));
// Back from Chrome's toolbar or shortcut settings: show what changed there.
addEventListener("focus", () => { checkPinned().catch(() => {}); showShortcuts().catch(() => {}); });

showShortcuts().catch(() => {});
initializeTheme().catch(() => {});
go(0);
