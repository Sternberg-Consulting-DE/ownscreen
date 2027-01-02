import { captureAudioState, fillMicrophoneDevices } from "./audio-controls.js";
import { CLOUD_DESTINATIONS, DEFAULT_COUNTDOWN, ECHO_CANCELLATION_KEY, echoCancellationEnabled, browserStorageEstimate, browserStorageWarning, sentByBackground, hideMissingFeatures, isMeetingUrl, normalizeRegion, supportedRecordingFormats, tabRegionAudioOf } from "./capture-core.js";
import { getRecordingFolder } from "./recording-folder.js";
import { translateText } from "./i18n.js";
import { confirmingClick } from "./confirm-button.js";
import { createRecordingLibrary, showIcons } from "./recording-library.js";
import { cloudErrorText, configuredCloudProviders, connectCloudProvider } from "./cloud-share.js";
import { initializeTheme, setTheme } from "./theme.js";
import { wireFeedbackLinks } from "./feedback.js";
import { installGlobalErrorLogging } from "./error-log.js";
import { createStudio, REGION_SOURCES } from "./studio.js";
installGlobalErrorLogging("controls");

const showTheme = preference => {
  for (const radio of document.querySelectorAll('input[name="uiTheme"]')) radio.checked = radio.value === preference;
};
const themeReady = initializeTheme({ onChange: ({ preference }) => showTheme(preference) }).catch(() => null);

const isPopup = document.documentElement.dataset.surface === "popup";
const view = await fetch(chrome.runtime.getURL("controls-view.html"));
if (!view.ok) throw new Error("Das Aufnahmemenü konnte nicht geladen werden.");
document.body.insertAdjacentHTML("afterbegin", await view.text());
const $ = id => document.getElementById(id);
const form = $("settingsForm");
showIcons();
const studio = createStudio({ $, isPopup, onDeviceMenu: () => refreshAudioDevices(), onLayout: () => resize() });
// Radio groups are set by value; a group with one radio is not a RadioNodeList.
const choices = name => form.querySelectorAll(`input[name="${name}"]`);
const choiceTile = (name, value) => form.querySelector(`input[name="${name}"][value="${value}"]`)?.closest("label");
// A choice the browser cannot offer stays hidden and is never selected.
function setChoice(name, value) { for (const radio of choices(name)) radio.checked = radio.value === value && !radio.closest("[data-needs]")?.hidden; }
hideMissingFeatures();
themeReady.then(theme => { if (theme) showTheme(theme.preference); });
$("uiTheme").addEventListener("change", event => {
  event.stopPropagation();
  setTheme(event.target.value).catch(error => message(error.message || "Die Darstellung konnte nicht gespeichert werden.", true));
});
const activeStatuses = ["selecting", "preparing", "recording", "paused", "stopping"];
let current = { status: "idle", elapsedMs: 0 }, busy = false, settingsOpen = false, libraryOpen = false;
let mode = "record", sourceSelected = false, lastRecordingId = "", lastSize = "";
let popupSession = "", popupReady = false, popupHidden = false;
let microphoneWarningOpen = false, preferences = {};
let stopShortcut = "", displayedStateMessage = "";
let recordingFolder = null, recordingFolderName = "", folderAccess = "granted", cloudProviders = [];
let destinationFix = null;
const cloudProviderIds = () => cloudProviders.map(provider => provider.id);
const cloudProviderName = id => cloudProviders.find(provider => provider.id === id)?.name || "";
// Connection state of OneDrive and Google Drive, checked when one is chosen.
let cloudConnections = {}, cloudCheck = 0, cloudChecking = false, cloudConnecting = false, cloudError = "";
let hostSetupApplied = false, microphoneDevices = [], cameraDevices = [];
const recordingFormats = supportedRecordingFormats();
const formatLabel = format => format === "webm" ? "WebM" : format.toUpperCase();
let echoCancellation = true;
const ECHO_HINT = "Mit Lautsprechern nimmt das Mikrofon den Ton ein zweites Mal auf (Echo). Nutze Kopfhörer.";
const ECHO_HINT_WITH_REMOVAL = "Am besten mit Kopfhörern aufnehmen. OwnScreen entfernt Echo so gut wie möglich, mit Lautsprechern bleibt trotzdem etwas Echo, besonders wenn Computerton und deine Stimme gleichzeitig zu hören sind.";
let localSettings = { source: "screen", name: "", microphone: true, systemAudio: true, camera: false, controlBar: true, cameraPosition: "bottom-right", resolution: 1080, frameRate: 30, bitrate: 4000000, countdown: DEFAULT_COUNTDOWN, screenshotMode: "visible", format: "auto", saveDestination: "cloud", cameraDeviceId: "", microphoneReminder: true, sourceAudioWarning: true, tabRegionAudio: true, autoStopSeconds: 0, screenshotDelaySeconds: 3, regionCapture: false };
const automaticFormat = new Option(formatLabel(recordingFormats[0] || "auto"), "auto");
automaticFormat.hidden = true;
$("recordingFormat").replaceChildren(automaticFormat, ...recordingFormats.map(format => new Option(formatLabel(format), format)));
const sourceNames = { tab: "Chrome-Tab", window: "Fenster", screen: "Bildschirm", camera: "Kamera" };
const labels = { idle: "Bereit", selecting: "Quelle in Chrome auswählen", preparing: "Aufnahme wird vorbereitet", recording: "Aufnahme läuft", paused: "Aufnahme pausiert", stopping: "Aufnahme wird gespeichert", error: "Aufnahme nicht gestartet" };

async function api(type, values = {}) {
  const response = await chrome.runtime.sendMessage({ target: "background", type,
    ...(isPopup && popupSession ? { popupSession } : {}), ...values });
  if (!response || response.ok === false) throw new Error(response?.error || "Die Erweiterung antwortet nicht.");
  return response;
}
let shownMessage = "";
function message(text = "", error = false) {
  const changed = text !== shownMessage;
  shownMessage = text;
  for (const id of ["message", "activeMessage", "screenshotMessage", "libraryMessage"]) {
    $(id).textContent = text;
    $(id).hidden = !text;
    $(id).classList.toggle("error", error);
  }
  if (isPopup) resize();
  // A message below the fold scrolls into view.
  if (text && changed) for (const id of ["message", "screenshotMessage"]) if ($(id).offsetParent) $(id).scrollIntoView({ block: "nearest" });
}
async function refreshStorageNotice() {
  const warning = browserStorageWarning(await browserStorageEstimate());
  $("storageNotice").textContent = warning;
  $("storageNotice").hidden = !warning;
  if (isPopup) resize();
}
function renderLastRecording() {
  const result = current.lastRecordingResult;
  const visible = !activeStatuses.includes(current.status) && Boolean(result?.id && result.message);
  const detail = visible ? result.message : "";
  $("lastRecording").hidden = !visible;
  $("lastRecordingMessage").textContent = detail;
  $("openLastRecordingButton").disabled = busy;
  $("libraryRecordingResult").hidden = !visible;
  $("libraryRecordingResult").textContent = detail;
}
function updateStopHint(source) {
  const hint = $("actionHint");
  hint.hidden = source !== "screen" || current.captureSetup === true;
  hint.textContent = "Warte auf REC."
    + (stopShortcut ? ` Du kannst auch mit ${stopShortcut} beenden.` : " Über REC öffnest du das Menü zum Beenden.");
}
let regionPreview, regionDrag;
const regionFields = ["X", "Y", "Width", "Height"].map(part => $(`captureRegion${part}`));
function selectedRegion() {
  if (!regionPreview || regionFields.some(field => !field.checkValidity() || !field.value)) return null;
  const [x, y, width, height] = regionFields.map(field => field.valueAsNumber);
  if (x + width > regionPreview.width || y + height > regionPreview.height) return null;
  return normalizeRegion({ x, y, width, height, viewportWidth: regionPreview.width, viewportHeight: regionPreview.height });
}
function drawRegion() {
  const region = selectedRegion(), outline = $("captureRegionOutline");
  outline.hidden = !region;
  $("confirmCaptureRegion").disabled = busy || !region;
  if (!region) return;
  Object.assign(outline.style, {
    left: `${region.x / region.viewportWidth * 100}%`,
    top: `${region.y / region.viewportHeight * 100}%`,
    width: `${region.width / region.viewportWidth * 100}%`,
    height: `${region.height / region.viewportHeight * 100}%`,
  });
}
function renderRegionSelection(active) {
  const candidate = active ? globalThis.recorderCapture?.regionPreview?.() : null;
  const image = $("captureRegionImage");
  $("captureRegionPanel").hidden = !candidate;
  $("cancelCaptureRegion").disabled = busy;
  document.body.dataset.choosingRegion = String(Boolean(candidate));
  if (candidate !== regionPreview) {
    regionPreview = candidate;
    regionDrag = null;
    $("captureRegionError").hidden = true;
    if (candidate) {
      image.src = candidate.dataUrl;
      image.width = candidate.width;
      image.height = candidate.height;
      $("captureRegionStage").style.setProperty("--preview-ratio", candidate.width / candidate.height);
      regionFields.forEach((field, index) => {
        field.max = index % 2 === 0 ? candidate.width : candidate.height;
        field.value = "";
      });
      $("captureRegionTitle").focus();
    } else image.removeAttribute("src");
  }
  drawRegion();
  return Boolean(candidate);
}
function regionPoint(event) {
  const bounds = $("captureRegionStage").getBoundingClientRect();
  return [
    Math.round(Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * regionPreview.width),
    Math.round(Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) * regionPreview.height),
  ];
}
function updateDraggedRegion(event) {
  if (!regionDrag || event.pointerId !== regionDrag.pointer) return;
  const [x, y] = regionPoint(event);
  const values = [Math.min(regionDrag.x, x), Math.min(regionDrag.y, y), Math.abs(regionDrag.x - x), Math.abs(regionDrag.y - y)];
  regionFields.forEach((field, index) => { field.value = values[index]; });
  drawRegion();
}
const regionStage = $("captureRegionStage");
regionStage.addEventListener("pointerdown", event => {
  if (!regionPreview || busy || event.button !== 0 || regionDrag) return;
  const [x, y] = regionPoint(event);
  regionDrag = { x, y, pointer: event.pointerId };
  regionStage.setPointerCapture(event.pointerId);
  updateDraggedRegion(event);
});
regionStage.addEventListener("pointermove", updateDraggedRegion);
regionStage.addEventListener("pointerup", event => { updateDraggedRegion(event); regionDrag = null; });
regionStage.addEventListener("lostpointercapture", () => { regionDrag = null; });
for (const field of regionFields) field.addEventListener("input", drawRegion);
function submitRegion(type, values) {
  const error = $("captureRegionError");
  error.hidden = true;
  return action(async () => {
    try {
      const result = await api(type, values);
      if (result.state) applyState(result.state);
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    }
  });
}
$("confirmCaptureRegion").onclick = () => {
  const region = selectedRegion();
  if (region) return submitRegion("CONFIRM_CAPTURE_REGION", { region });
};
$("cancelCaptureRegion").onclick = () => submitRegion("CANCEL_CAPTURE_REGION");
// "Bereich" in the dock is the region option of a tab, screen or window; the
// source it is taken from sits in More options and defaults to the tab.
function areaSource() {
  const options = [...$("areaSource").options].filter(option => !option.hidden);
  return (options.find(option => option.selected) || options[0]).value;
}
function readSettings() {
  const value = name => form.elements.namedItem(name)?.value;
  const picked = value("source"), audioOnly = picked === "audio", region = picked === "area";
  const source = audioOnly ? "screen" : region ? areaSource() : picked || "";
  // Only a tab region has no Chrome dialog that asks about the source sound.
  const tabRegion = region && source === "tab";
  return {
    // "Nur Ton" shares a screen or tab only for its sound.
    source, audioOnly, name: String(value("name") || "").trim(),
    microphone: $("microphone").checked, systemAudio: audioOnly || !tabRegion || $("systemAudio").checked, tabRegionAudio: $("systemAudio").checked, camera: picked === "camera" || (!audioOnly && $("camera").checked),
    microphoneDeviceId: value("microphoneDeviceId") || "",
    cameraDeviceId: value("cameraDeviceId") || "",
    format: value("format") || "auto", saveDestination: value("saveDestination") || "local",
    screenshotDestination: "local",
    controlBar: $("controlBar").checked,
    cameraPosition: value("cameraPosition"), resolution: value("resolution") === "source" ? "source" : Number(value("resolution")),
    frameRate: Number(value("frameRate")), bitrate: Number(value("bitrate")), countdown: Number(value("countdown")),
    screenshotMode: value("screenshotMode") || "visible",
    microphoneReminder: $("microphoneReminder").checked,
    sourceAudioWarning: $("sourceAudioWarning").checked,
    autoStopSeconds: $("autoStopEnabled").checked ? Math.max(6, Math.min(21600, Math.round(Number($("autoStopMinutes").value || 5) * 60))) : 0,
    screenshotDelaySeconds: Number($("screenshotDelay").value) || 3,
    regionCapture: region,
  };
}
function renderFolderTile() {
  $("destFolderText").textContent = recordingFolderName ? "Wird direkt in einen Ordner auf deinem Computer geschrieben."
    : "Wird direkt in einen Ordner auf deinem Computer geschrieben. Wähle ihn einmal in den Einstellungen.";
  $("folderTileName").textContent = recordingFolderName;
  $("folderTileName").hidden = !recordingFolderName;
}
function fillSettings(settings, selectSource = sourceSelected) {
  for (const [key, value] of Object.entries(settings)) {
    // The effective sound is not a form value; its switch is filled from tabRegionAudio.
    if (key === "systemAudio") continue;
    const input = form.elements.namedItem(key);
    if (!input) continue;
    if (key === "source") {
      const region = settings.regionCapture === true && REGION_SOURCES.includes(value);
      if (region) $("areaSource").value = value;
      setChoice("source", selectSource ? settings.audioOnly ? "audio" : region ? "area" : value : "");
    }
    else if (key === "screenshotMode") setChoice(key, value);
    else if (key === "saveDestination") setChoice(key, value === "cloud" || (CLOUD_DESTINATIONS.includes(value) && !cloudProviderIds().includes(value))
      || (value === "folder" && $("folderDestination").hidden) ? "local" : value);
    else if (key === "format") input.value = value === "auto" || recordingFormats.includes(value) ? value : "auto";
    else if (input.type === "checkbox") input.checked = Boolean(value);
    else input.value = String(value ?? "");
  }
  $("autoStopEnabled").checked = Number(settings.autoStopSeconds) > 0;
  $("autoStopMinutes").value = Number(settings.autoStopSeconds) > 0 ? String(Number(settings.autoStopSeconds) / 60) : "5";
  for (const provider of CLOUD_DESTINATIONS) choiceTile("saveDestination", provider).hidden = !cloudProviderIds().includes(provider);
  renderFolderTile();
  sourceSelected = Boolean(form.elements.namedItem("source")?.value);
  updateSummary();
}
function updateSummary() {
  const settings = readSettings();
  const microphoneStatus = activeStatuses.includes(current.status) && typeof current.microphoneAvailable === "boolean"
    ? current.microphoneAvailable ? current.microphoneMuted ? "stumm" : "an" : "aus"
    : settings.microphone ? "an" : "aus";
  $("captureSummary").textContent = settings.source
    ? `${settings.audioOnly ? "Nur Ton" : sourceNames[settings.source]} · Mikrofon ${microphoneStatus}${settings.camera ? " · Kamera an" : ""}`
    : "Keine Quelle ausgewählt";
  $("sourceHint").textContent = settings.audioOnly
    ? chrome.tabCapture && isMeetingUrl(current.targetUrl) ? "Der Ton dieses Besprechungs-Tabs wird direkt aufgenommen, ohne Chrome-Dialog." : "Für Besprechungen: Wähle im nächsten Schritt den ganzen Bildschirm (Teams- oder Zoom-App) oder den Tab der Besprechung und teile dort den Ton."
    : settings.source
    ? settings.source === "camera" ? "Deine Kamera wird als Video aufgenommen."
      : `Wähle im nächsten Schritt ${settings.source === "window" ? "das konkrete Fenster" : settings.source === "tab" ? "den konkreten Tab" : "den konkreten Bildschirm"}.`
    : "";
  $("sourceHint").hidden = !settings.source;
  // The menu shows only this hint: it says whether Chrome's dialog comes.
  $("sourceHint").classList.toggle("popup-visible", settings.audioOnly);
  $("systemAudioChip").dataset.tip = settings.source === "tab"
    ? settings.regionCapture ? "Ton des ausgewählten Tabs" : "Ton des Tabs. Aktiviere im Chrome-Freigabedialog das Teilen von Tab-Audio."
    : settings.source === "screen" ? "Was du hörst, zum Beispiel die anderen in einer Besprechung. Aktiviere im Chrome-Freigabedialog das Teilen von Systemaudio."
    : "Was du von der Quelle hörst, zum Beispiel die anderen in einer Besprechung";
  // Microphone and speakers together record the source twice. Echo removal
  // reduces that, but headphones are the only sure way.
  $("echoHint").hidden = !settings.microphone || !settings.systemAudio || settings.source === "camera";
  $("echoHint").textContent = chrome.tabCapture && echoCancellation ? ECHO_HINT_WITH_REMOVAL : ECHO_HINT;
  $("cameraOptions").hidden = !settings.camera;
  $("autoStopField").hidden = !$("autoStopEnabled").checked;
  $("screenshotDelayLabel").textContent = `${settings.screenshotDelaySeconds} s`;
  if (settings.source === "camera") $("camera").checked = true;
  if (settings.audioOnly) $("camera").checked = false;
  $("camera").disabled = busy || activeStatuses.includes(current.status) || settings.source === "camera" || settings.audioOnly;
  // Disabled as well, so its row's label cannot flip the hidden switch.
  const regionAudio = settings.source === "tab" && settings.regionCapture;
  $("systemAudio").disabled = settings.audioOnly || !regionAudio;
  $("systemAudioControl").hidden = !regionAudio;
  $("areaSourceField").hidden = !settings.regionCapture;
  const blocker = renderDestination(settings) || (!settings.source && "Wähle zuerst eine Aufnahmequelle.");
  // The red box right above Start says why in one line; the hover text repeats it.
  $("startBlocker").hidden = !blocker || mode !== "record";
  $("startBlockerTitle").textContent = blocker || "";
  $("startButton").disabled = busy || activeStatuses.includes(current.status) || Boolean(blocker);
  if (!settings.source) $("startButton").title = "Wähle zuerst eine Aufnahmequelle aus.";
  else if (blocker) $("startButton").title = blocker;
  else $("startButton").removeAttribute("title");
  renderOptionDetails();
  $("startButton").querySelector(".start-label").textContent = current.captureSetup ? "Chrome-Freigabe öffnen"
    : settings.regionCapture ? "Ausschnitt auswählen" : settings.audioOnly ? "Tonaufnahme starten" : "Aufnahme starten";
  updateStopHint(settings.source);
  // A pending Start suspends the stage's own microphone or camera picture, so
  // no second stream opens while the recording takes them.
  studio.render({ picked: form.elements.namedItem("source")?.value || "", settings,
    visible: mode === "record" && !busy && !settingsOpen && !setupHidden() && $("moreOptions").hidden,
    canSnapshot: isPopup && popupReady && Number.isInteger(current.targetTabId) });
  resize();
}
// The pills name the chosen device to screen readers; the settings row names quality and format.
function renderOptionDetails() {
  const chosen = id => $(id).selectedOptions[0]?.textContent || "";
  $("microphoneDeviceName").textContent = chosen("microphoneDevice");
  $("cameraDeviceName").textContent = chosen("cameraDevice");
  for (const [id, select] of [["qualityValue", "resolution"], ["formatValue", "recordingFormat"]])
    if ($(id).textContent !== chosen(select)) $(id).textContent = chosen(select);
  $("qualityButton").title = ["resolution", "frameRate", "bitrate"].map(chosen).join(" · ");
}
// More options replaces the stage, dock and settings row until it is closed; Start stays.
// The focus moves into its first field and back to More when it closes.
function showMoreOptions(open) {
  $("moreOptions").hidden = !open;
  $("studioMain").hidden = open;
  $("moreOptionsButton").setAttribute("aria-expanded", String(open));
  studio.closePanels();
  $("setupBody").scrollTop = 0;
  updateSummary();
  $(open ? "recordingName" : "moreOptionsButton").focus();
}
$("moreOptionsButton").onclick = () => showMoreOptions($("moreOptions").hidden);
$("closeMoreOptions").onclick = () => showMoreOptions(false);
// Shows the chosen save location in the note below it, with the sign-in or
// other fix as a button there. Returns why Start is blocked, if it is.
function renderDestination(settings) {
  const destination = settings.saveDestination, provider = CLOUD_DESTINATIONS.includes(destination) ? destination : "";
  const name = cloudProviderName(provider), connection = cloudConnections[provider];
  // The check badge and the folder name on the tile show a ready cloud.
  for (const badge of form.querySelectorAll("[data-connected]")) badge.hidden = !cloudConnections[badge.dataset.connected]?.connected;
  for (const label of form.querySelectorAll("[data-cloud-folder]")) {
    const connected = cloudConnections[label.dataset.cloudFolder];
    label.textContent = connected?.connected ? connected.folder?.name || "" : "";
    label.hidden = !label.textContent;
    // The transparent radio covers the tile and gets the hover, so it holds the exact name.
    const radio = label.closest("label").querySelector("input");
    if (label.textContent) radio.title = label.textContent;
    else radio.removeAttribute("title");
  }
  const cloudFolder = connection?.connected ? connection.folder : null;
  const waiting = cloudConnecting ? `Anmeldung bei ${name}…` : cloudChecking ? `Verbindung zu ${name} wird geprüft…` : "";
  const [tone, title, text, fix, blocker] = cloudFolder ? ["", "", ""]
    : provider && !connection?.connected ? (waiting ? ["", "", waiting, "signIn", waiting]
      : ["warn", `${name} ist nicht verbunden`, cloudError || (connection?.reconnectRequired ? "Die Anmeldung ist abgelaufen. Melde dich erneut an." : ""), "signIn", `Melde dich zuerst bei ${name} an.`])
    : provider ? ["warn", `Kein Ordner in ${name} gewählt`, `Wähle, in welchem Ordner ${name} deine Aufnahmen speichert.`, "cloudFolder", `Kein Ordner in ${name} gewählt`]
    : destination === "folder" && recordingFolderName && folderAccess !== "granted" ? ["warn", `Schreibzugriff auf „${recordingFolderName}“ fehlt`,
      "Chrome muss das Schreiben in diesen Ordner erneut erlauben. Erlaube es einmal oder speichere stattdessen im Browser.", "folderAccess", `Schreibzugriff auf „${recordingFolderName}“ fehlt`]
    : destination === "folder" ? ["", "", recordingFolderName ? "" : "Wähle in den Einstellungen einen Ordner auf deinem Computer."]
    : destination === "cloud" ? ["", "", "Wird nach der Aufnahme auf deinem eigenen Server gespeichert."]
    // In the browser needs no note: its tooltip and description say where it stays.
    : ["", "", ""];
  const note = $("destinationNote");
  note.hidden = mode !== "record" || !(title || text);
  note.dataset.tone = tone;
  $("destinationNoteTitle").textContent = title;
  $("destinationNoteText").textContent = text;
  const button = $("destinationAction");
  button.hidden = !fix;
  // Only the sign-in waits for a running sign-in or check; the folder fixes do not.
  button.disabled = busy || activeStatuses.includes(current.status) || (fix === "signIn" && (cloudConnecting || cloudChecking));
  $("destinationActionLogo").hidden = fix !== "signIn";
  $("destinationActionLogo").src = provider === "gdrive" ? "icons/logo-google.svg" : "icons/logo-microsoft.svg";
  $("destinationActionText").textContent = fix === "cloudFolder" ? "Ordner wählen" : fix === "folderAccess" ? "Schreibzugriff erlauben" : "Anmelden";
  if (fix === "signIn") button.setAttribute("aria-label", `Bei ${name} anmelden`);
  else button.removeAttribute("aria-label");
  destinationFix = fix === "signIn" ? signInToCloud : fix === "folderAccess" ? allowFolderAccess
    : fix === "cloudFolder" ? () => action(() => api("OPEN_OPTIONS", { section: "cloudFolder", provider })) : null;
  return blocker || "";
}
// Runs inside the click: a sign-in or folder permission needs its user activation.
$("destinationAction").onclick = () => destinationFix?.();
async function refreshCloudStatus() {
  if (!cloudProviders.length || (isPopup && !popupReady)) return;
  const revision = ++cloudCheck;
  cloudChecking = true;
  updateSummary();
  try {
    const { providers } = await api("CLOUD_STATUS");
    if (revision === cloudCheck) { cloudConnections = providers || {}; cloudError = ""; }
  } catch (error) {
    if (revision === cloudCheck) cloudError = cloudErrorText(error, cloudProviderName(readSettings().saveDestination) || undefined);
  } finally {
    if (revision === cloudCheck) { cloudChecking = false; updateSummary(); }
  }
}
async function signInToCloud() {
  const provider = readSettings().saveDestination;
  if (!CLOUD_DESTINATIONS.includes(provider) || cloudConnecting || busy) return;
  const revision = ++cloudCheck;
  cloudConnecting = true; cloudChecking = false; cloudError = "";
  // connectCloudProvider asks for the host permission first, inside this click.
  const connecting = connectCloudProvider(api, provider);
  updateSummary();
  try {
    const providers = await connecting;
    if (revision === cloudCheck) cloudConnections = providers || {};
  } catch (error) {
    if (revision === cloudCheck) cloudError = cloudErrorText(error, cloudProviderName(provider));
  } finally {
    // A location switched meanwhile made this result stale: the sign-in is
    // over either way, and a fresh check shows the new connection.
    cloudConnecting = false;
    if (revision === cloudCheck) updateSummary();
    else refreshCloudStatus();
  }
}
async function allowFolderAccess() {
  let access = "";
  // requestPermission must be called before any other await in this click.
  try { access = await recordingFolder.requestPermission({ mode: "readwrite" }); }
  catch { return action(() => api("OPEN_OPTIONS", { section: "recordingFolder" })); }
  folderAccess = access;
  updateSummary();
}
async function folderAccessOf(folder) {
  try { return (await folder?.queryPermission?.({ mode: "readwrite" })) ?? "granted"; }
  catch { return "granted"; } // Never block Start on a check Chrome cannot answer.
}
// A folder chosen in the options page shows up when the menu gets the focus back.
async function refreshRecordingFolder() {
  const folder = await getRecordingFolder().catch(() => null), name = folder?.name || "", access = await folderAccessOf(folder);
  if (name === recordingFolderName && access === folderAccess) return;
  recordingFolder = folder; recordingFolderName = name; folderAccess = access;
  const { captureSettings } = await chrome.storage.local.get("captureSettings");
  if (!activeStatuses.includes(current.status) && captureSettings?.saveDestination === "folder" && name) {
    setChoice("saveDestination", "folder");
    localSettings = { ...localSettings, saveDestination: "folder" };
  }
  renderFolderTile();
  updateSummary();
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) void refreshRecordingFolder(); });
// A sign-in window takes the focus; check again when the user comes back.
window.addEventListener("focus", () => {
  void refreshRecordingFolder();
  // Every cloud tile shows its badge and folder, so refresh even when another location is chosen.
  if ((!isPopup || popupReady) && !cloudConnecting) refreshCloudStatus();
});
// The setup scrolls above the Start area, whose height changes with the red box.
// When the red box appears or grows, the focused field moves back into view. Firefox
// scrolls only a tile's hidden input into view on keyboard focus, so the whole tile
// follows here. Not during a mouse press: moving the target away would lose the click.
function keepFocusedInView() {
  const focused = document.activeElement;
  if (focused && form.contains(focused) && !$("actionArea").contains(focused)) (focused.closest("label") || focused).scrollIntoView({ block: "nearest" });
}
let pointerPressed = false;
form.addEventListener("pointerdown", () => { pointerPressed = true; });
for (const type of ["pointerup", "pointercancel"]) addEventListener(type, () => { pointerPressed = false; });
form.addEventListener("focusin", () => { if (!pointerPressed) requestAnimationFrame(keepFocusedInView); });
new ResizeObserver(keepFocusedInView).observe($("actionArea"));
function resize() {
  if (isPopup) {
    // Measure the natural height of the visible view, keep scroll positions,
    // and let the popup grow up to Chrome's 600 px limit.
    const root = document.documentElement, scrollers = [...document.querySelectorAll(".settings-form,.scroll")];
    const positions = scrollers.map(element => element.scrollTop);
    root.classList.add("measuring");
    const natural = Math.ceil(document.querySelector(".controller").getBoundingClientRect().height);
    root.classList.remove("measuring");
    scrollers.forEach((element, index) => { element.scrollTop = positions[index]; });
    root.style.setProperty("--popup-height", `${Math.max(200, Math.min(600, natural))}px`);
    return;
  }
  if (current.hostOnly) return;
  const active = activeStatuses.includes(current.status);
  const desired = active ? (["selecting", "preparing"].includes(current.status) ? 280 : 560) : 704;
  const height = Math.min(desired, Math.max(350, screen.availHeight - 50));
  const size = `460:${height}`;
  if (size === lastSize) return;
  lastSize = size;
  api("RESIZE_CONTROLS", { width: 460, height }).catch(() => { try { window.resizeTo(460, height); } catch {} });
}
// The setup is hidden while recording, behind the sound warning or the library,
// and in a capture host that only keeps a recording running.
const setupHidden = () => microphoneWarningOpen || activeStatuses.includes(current.status) || libraryOpen
  || (!isPopup && Boolean(current.hostOnly) && !current.captureSetup);
function renderLayout() {
  document.body.dataset.mode = mode;
  const active = activeStatuses.includes(current.status);
  const choosingRegion = renderRegionSelection(!isPopup && current.choosingRegion && current.status === "preparing" && !current.controlsHidden);
  $("setupView").hidden = setupHidden();
  $("appHeading").hidden = $("setupView").hidden || settingsOpen;
  $("microphoneReminderPanel").hidden = !microphoneWarningOpen;
  $("setupBody").hidden = settingsOpen;
  $("settingsPanel").hidden = !settingsOpen;
  // In screenshot mode the tiles capture at once, so there is no shutter.
  $("actionArea").hidden = settingsOpen || mode !== "record";
  $("libraryPanel").hidden = !libraryOpen;
  $("activePanel").hidden = !active || choosingRegion;
  $("controlBarButton").hidden = !["recording", "paused"].includes(current.status);
  $("controlBarButton").setAttribute("aria-pressed", String(Boolean(current.barVisible)));
  $("controlBarButton").setAttribute("aria-label", $("controlBarButton").dataset.tip = current.barVisible ? "Steuerleiste ausblenden" : "Steuerleiste anzeigen");
  $("liveAudioPanel").hidden = $("discardButton").hidden = !["recording", "paused"].includes(current.status);
  $("captureSummary").hidden = ["recording", "paused"].includes(current.status);
  $("activeHint").hidden = !$("activeHint").textContent;
  $("recordPanel").hidden = mode !== "record";
  $("screenshotPanel").hidden = mode !== "screenshot";
  $("startButton").hidden = mode !== "record" || active;
  $("screenshotButton").hidden = true;
  $("settingsButton").setAttribute("aria-expanded", String(settingsOpen));
  for (const [id, selected] of [["recordTab", mode === "record"], ["screenshotTab", mode === "screenshot"]]) {
    $(id).setAttribute("aria-selected", String(selected));
    $(id).tabIndex = selected ? 0 : -1;
  }
  resize();
}
function drawer(which) {
  studio.closePanels();
  settingsOpen = which === "settings";
  libraryOpen = which === "library";
  updateSummary();
  renderLayout();
}
function setMode(next) {
  if (busy || activeStatuses.includes(current.status)) return;
  mode = next;
  chrome.storage.local.get("recorderPreferences").then(saved => {
    preferences = { ...preferences, ...saved.recorderPreferences, lastTab: next };
    return chrome.storage.local.set({ recorderPreferences: preferences });
  }).catch(() => {});
  drawer(null);
  message();
  applyState(current);
}
function updateTimer() {
  const elapsed = Number(current.elapsedMs || 0) + (current.status === "recording" && current.startedAt ? Math.max(0, Date.now() - current.startedAt) : 0);
  const seconds = Math.floor(elapsed / 1000), hours = Math.floor(seconds / 3600);
  $("timer").textContent = hours
    ? `${hours}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
    : `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
function applyState(state) {
  current = state || current;
  if (current.captureSetup && !hostSetupApplied) {
    hostSetupApplied = true;
    localSettings = { ...localSettings, ...current.pendingCaptureOptions };
    fillMicrophoneDevices($("microphoneDevice"), microphoneDevices, localSettings.microphoneDeviceId || "");
    fillSettings(localSettings, true);
  } else if (!current.captureSetup) hostSetupApplied = false;
  document.body.dataset.status = current.status;
  // Before BEGIN there is no MediaRecorder yet. After capture hiding is
  // requested, no stale selecting/preparing message may reveal the window.
  const hostPreflight = current.hostOnly && ["selecting", "preparing"].includes(current.status) && !current.controlsHidden;
  const allowSurface = isPopup ? popupReady && !popupHidden : !current.controlsHidden && (!current.hostOnly || hostPreflight || current.captureSetup);
  const captureTabStatus = !isPopup && current.hostOnly && ["recording", "paused", "stopping"].includes(current.status);
  const safeToShow = captureTabStatus || allowSurface && (["idle", "paused", "error", "selecting", "preparing"].includes(current.status)
    || ((isPopup || ["tab", "camera"].includes(current.sourceMode)) && ["recording", "stopping"].includes(current.status))
    || (isPopup && current.status === "stopping" && current.popupHidden === false));
  document.title = captureTabStatus ? (current.status === "paused" ? "⏸ OwnScreen · Pausiert" : "● OwnScreen · Aufnahme läuft") : "OwnScreen";
  document.body.classList.toggle("capture-hidden", !safeToShow);
  document.body.style.visibility = safeToShow ? "visible" : "hidden";
  const active = activeStatuses.includes(current.status);
  if (active) { settingsOpen = false; libraryOpen = false; }
  $("statusText").textContent = labels[current.status] || "Verbindung wird hergestellt…";
  $("pauseButton").hidden = current.status !== "recording";
  $("resumeButton").hidden = current.status !== "paused";
  $("stopButton").hidden = !["recording", "paused"].includes(current.status);
  $("timer").hidden = ["selecting", "preparing"].includes(current.status);
  $("recordingIndicator").hidden = current.status !== "recording";
  $("activeHint").textContent = current.status === "selecting" ? "Bestätige die gewünschte Quelle im Chrome-Dialog."
    : current.status === "preparing" ? "Deine Quelle wird geprüft. Gleich geht’s los."
    : current.status === "stopping" ? "Deine Aufnahme wird lokal gespeichert."
    : "";
  for (const control of form.elements) control.disabled = control.id === "closeSettingsButton" ? busy : active || busy;
  // The popup captures the tab it was opened on. Chrome and extension pages
  // (such as the editor that opens after a screenshot) cannot be captured.
  const pageCapture = !isPopup || Number.isInteger(current.targetTabId);
  $("screenshotTargetNote").hidden = pageCapture;
  if (!pageCapture) for (const button of form.querySelectorAll("[data-page-capture]")) button.disabled = true;
  // Chrome pages and the Web Store allow only the visible part, without page scripts.
  const visibleOnly = pageCapture && isPopup && current.targetPageAccess === false;
  $("screenshotVisibleOnlyNote").hidden = !visibleOnly;
  if (visibleOnly) for (const button of form.querySelectorAll("[data-page-script]")) button.disabled = true;
  for (const id of ["pauseButton", "resumeButton", "stopButton", "controlBarButton", "discardButton"]) $(id).disabled = busy || ["selecting", "preparing", "stopping"].includes(current.status);
  for (const id of ["libraryButton", "settingsButton", "recordTab", "screenshotTab"]) $(id).disabled = active || busy;
  $("libraryButton").hidden = !isPopup && Boolean(current.hostOnly);
  if (!isPopup && hostPreflight) $("activeHint").textContent = "Bestätige die Quelle und die angefragten Freigaben in Chrome.";
  else if (!isPopup && current.hostOnly && ["recording", "paused"].includes(current.status))
    $("activeHint").textContent = "Dieser Tab hält die Aufnahme am Laufen. Bitte nicht schließen. Du kannst jederzeit zu anderen Tabs wechseln.";
  const error = current.error || (!active && current.folderSaveError?.message);
  const warning = active && !(current.sourceAudioAvailable === false && /Quellton/.test(current.warning)) ? current.warning : "";
  const stateMessage = error || current.storageWarning || warning || current.notice || "";
  if (stateMessage) message(stateMessage, Boolean(error));
  else if (displayedStateMessage && [displayedStateMessage, translateText(displayedStateMessage)].includes($("message").textContent)) message();
  displayedStateMessage = stateMessage;
  renderLastRecording();
  // The running recording's settings were taken at its start; a later
  // "Nicht mehr anzeigen" lives only in the saved settings.
  if (current.settings && active) fillSettings({ ...localSettings, ...current.settings, sourceAudioWarning: localSettings.sourceAudioWarning,
    controlBar: current.controlBarEnabled ?? current.settings.controlBar ?? localSettings.controlBar }, true);
  if (current.recordingId && current.recordingId !== lastRecordingId && current.status === "idle") {
    lastRecordingId = current.recordingId;
    loadLibrary().catch(error => message(error.message, true));
  }
  updateSummary();
  const voice = captureAudioState(current, "microphone");
  const live = ["recording", "paused"].includes(current.status);
  $("liveMicrophone").checked = Boolean(voice.available && voice.enabled);
  $("liveMicrophone").disabled = busy || !live;
  $("liveMicrophoneHint").textContent = $("liveMicrophoneToggle").dataset.tip = !voice.available ? "Zum Einschalten Mikrofon freigeben" : voice.enabled ? "Deine Stimme wird aufgenommen" : "Deine Stimme ist stumm";
  $("liveCamera").checked = Boolean(current.cameraAvailable && current.cameraEnabled);
  $("liveCamera").disabled = busy || !live || !current.cameraAvailable;
  $("liveCameraHint").textContent = $("liveCameraToggle").dataset.tip = !current.cameraAvailable ? "Kamera vor dem Start einschalten" : current.cameraEnabled ? "Kamera ist im Video zu sehen" : "Kamera ist ausgeblendet";
  $("liveMicrophoneDevice").disabled = busy || !live;
  $("liveCameraDevice").disabled = busy || !live || !current.cameraAvailable;
  const selectedDevice = current.microphoneDeviceId ?? current.settings?.microphoneDeviceId;
  if (typeof selectedDevice === "string" && $("liveMicrophoneDevice").value !== selectedDevice)
    fillMicrophoneDevices($("liveMicrophoneDevice"), microphoneDevices, selectedDevice);
  if (current.sourceTitle && active && !/^(?:web-contents-media-stream|screen|window|tab):/i.test(current.sourceTitle))
    $("captureSummary").textContent = `${sourceNames[current.sourceMode] || "Quelle"} · ${current.sourceTitle}`;
  updateTimer();
  renderLayout();
}
async function action(fn) {
  if (busy) return;
  busy = true;
  message();
  applyState(current);
  try { await fn(); }
  catch (error) { message(error.message, true); }
  finally {
    busy = false;
    try { const result = await api("GET_STATE"); applyState(result.state || result); }
    catch (error) { message(error.message, true); }
    applyState(current);
  }
}
function startRecording() {
  if (!isPopup && current.captureSetup) {
    if (busy) return;
    const options = readSettings();
    // getDisplayMedia must run in this foreground frame's trusted click, before
    // storage, messaging or any other await can consume the user activation.
    let selection;
    try { selection = globalThis.recorderCapture.selectSource(options); }
    catch (error) { message(error.message, true); return; }
    return action(async () => {
      const prepared = await selection;
      if (prepared?.state) applyState({ ...current, ...prepared.state });
      if (prepared?.cancelled) return;
      localSettings = options;
      await chrome.storage.local.set({ captureSettings: localSettings });
      const result = await api("START_PREPARED_RECORDING");
      if (result.state) applyState(result.state);
    });
  }
  return action(async () => {
  localSettings = readSettings();
  if (!sourceNames[localSettings.source]) throw new Error("Wähle zuerst eine Aufnahmequelle.");
  await chrome.storage.local.set({ captureSettings: localSettings });
  drawer(null);
  const result = await api("START_RECORDING", { options: localSettings });
  if (result.state) applyState(result.state);
  });
}
$("startButton").onclick = () => {
  const settings = readSettings();
  if (!settings.source || busy) return;
  // The stage's own microphone or camera picture ends before the recording takes them.
  studio.stopLive();
  // Every switched-off sound is confirmed before the start, never assumed.
  // Firefox's recorder tab continues a start already confirmed in the menu.
  const silent = [!settings.microphone && "microphone", !settings.systemAudio && settings.source !== "camera" && "source"].filter(Boolean);
  if (silent.length && settings.microphoneReminder && !(current.captureSetup && !isPopup)) {
    const both = silent.length === 2, voice = silent[0] === "microphone";
    $("microphoneReminderTitle").textContent = both ? "Ganz ohne Ton aufnehmen?" : voice ? "Ohne Mikrofon aufnehmen?" : "Ohne Ton der Quelle aufnehmen?";
    $("microphoneReminderText").textContent = both ? "Weder deine Stimme noch der Ton der Quelle werden aufgenommen. Die Aufnahme bleibt stumm."
      : voice ? "Deine Stimme wird nicht aufgenommen. Du kannst das Mikrofon einschalten oder ohne Mikrofon fortfahren."
      : "Der Ton der Quelle ist ausgeschaltet. Bei einer Besprechung sind die anderen Teilnehmer dann nicht zu hören.";
    $("enableMicrophoneButton").textContent = both ? "Ton einschalten" : voice ? "Mikrofon einschalten" : "Ton der Quelle einschalten";
    $("continueMicrophoneButton").textContent = both ? "Ohne Ton fortfahren" : voice ? "Ohne Mikrofon fortfahren" : "Ohne Ton der Quelle fortfahren";
    // A picker left open would take the first Escape, hidden behind the warning.
    studio.closePanels();
    microphoneWarningOpen = true;
    renderLayout();
    $("enableMicrophoneButton").focus();
    return;
  }
  return startRecording();
};
$("continueMicrophoneButton").onclick = () => { microphoneWarningOpen = false; renderLayout(); return startRecording(); };
// The source-sound switch is only active (and only asked about) for a tab region.
$("enableMicrophoneButton").onclick = () => { $("microphone").checked = true; if (!$("systemAudio").disabled) $("systemAudio").checked = true; microphoneWarningOpen = false; renderLayout(); return startRecording(); };
// Cancelling returns to the setup as it was: Start focused, the stage's live picture back on.
function cancelMicrophoneWarning() { microphoneWarningOpen = false; renderLayout(); updateSummary(); $("startButton").focus(); }
$("cancelMicrophoneButton").onclick = cancelMicrophoneWarning;
$("pauseButton").onclick = () => action(async () => { const result = await api("PAUSE_RECORDING"); if (result.state) applyState(result.state); });
$("resumeButton").onclick = () => action(async () => { drawer(null); const result = await api("RESUME_RECORDING"); if (result.state) applyState(result.state); });
$("stopButton").onclick = () => action(async () => { const result = await api("STOP_RECORDING"); if (result.state) applyState(result.state); await loadLibrary(); drawer("library"); });
$("discardButton").onclick = confirmingClick($("discardButton"), () => action(async () => {
  const result = await api("DISCARD_RECORDING");
  if (result.state) applyState(result.state);
}), { prompt: "Aufnahme verwerfen?", label: "Aufnahme wirklich verwerfen?" });
$("controlBarButton").onclick = () => action(() => api(current.barVisible ? "HIDE_FLOATING_BAR" : "SHOW_FLOATING_BAR"));
for (const [id, type, field] of [["liveMicrophone", "SET_AUDIO_STATE", "microphoneEnabled"], ["liveCamera", "SET_CAMERA_STATE", "enabled"]]) {
  $(id).onchange = () => {
    const enabled = $(id).checked;
    return action(async () => {
      const result = await api(type, { [field]: enabled });
      if (result.state) applyState(result.state);
    });
  };
}
for (const [id, type] of [["liveMicrophoneDevice", "SET_MICROPHONE_DEVICE"], ["liveCameraDevice", "SET_CAMERA_DEVICE"]]) {
  $(id).onchange = () => {
    const deviceId = $(id).value;
    return action(async () => {
      const result = await api(type, { deviceId });
      if (result.state) applyState(result.state);
    });
  };
}
async function refreshAudioDevices() {
  try {
    const result = await api("GET_AUDIO_DEVICES");
    microphoneDevices = result.devices || [];
    cameraDevices = result.cameras || [];
    fillMicrophoneDevices($("microphoneDevice"), microphoneDevices, $("microphoneDevice").value || localSettings.microphoneDeviceId || "");
    fillMicrophoneDevices($("liveMicrophoneDevice"), microphoneDevices, current.microphoneDeviceId ?? current.settings?.microphoneDeviceId ?? result.microphoneDeviceId ?? "");
    fillMicrophoneDevices($("cameraDevice"), cameraDevices, $("cameraDevice").value || localSettings.cameraDeviceId || result.cameraDeviceId || "");
    $("cameraDevice").options[0].textContent = "Standardkamera";
    fillMicrophoneDevices($("liveCameraDevice"), cameraDevices, current.cameraDeviceId ?? current.settings?.cameraDeviceId ?? result.cameraDeviceId ?? "");
    $("liveCameraDevice").options[0].textContent = "Standardkamera";
    renderOptionDetails();
  } catch { /* The default device remains selectable before permission is granted. */ }
}
for (const id of ["microphoneDevice", "liveMicrophoneDevice", "cameraDevice", "liveCameraDevice"]) $(id).addEventListener("focus", refreshAudioDevices);
document.addEventListener("keydown", event => {
  // Escape closes the topmost layer and gives the focus back to what opened it.
  if (event.key === "Escape") {
    if (regionPreview) { event.preventDefault(); $("cancelCaptureRegion").click(); return; }
    if (studio.closePanels({ focus: true })) return;
    if (microphoneWarningOpen) cancelMicrophoneWarning();
    else if (!$("moreOptions").hidden) $("closeMoreOptions").click();
  }
  if (microphoneWarningOpen && event.key === "Tab") {
    const buttons = [$("enableMicrophoneButton"), $("continueMicrophoneButton"), $("cancelMicrophoneButton")];
    const index = buttons.indexOf(document.activeElement);
    event.preventDefault();
    buttons[(index + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus();
  }
});
function captureScreenshot(options = {}) { return action(async () => {
  const settings = readSettings();
  localSettings = { ...settings, source: settings.source || localSettings.source };
  await chrome.storage.local.set({ captureSettings: localSettings });
  const captureMode = options.mode || settings.screenshotMode;
  message(captureMode === "fullpage" ? "Die ganze Webseite wird aufgenommen. Bitte nicht scrollen." : "Screenshot wird erstellt…");
  await api("CAPTURE_SCREENSHOT", { options: { ...options, mode: captureMode, saveDestination: settings.screenshotDestination } });
  message("Screenshot gespeichert. Der Editor öffnet sich in einem Tab.");
  await loadLibrary();
}); }
$("screenshotButton").onclick = () => captureScreenshot();
for (const button of document.querySelectorAll("[data-capture]")) button.onclick = () => captureScreenshot({ mode: button.dataset.capture });
$("delayedScreenshotButton").onclick = () => captureScreenshot({ mode: "visible", delaySeconds: readSettings().screenshotDelaySeconds });
$("displayScreenshotButton").onclick = () => captureScreenshot({ mode: "screen" });
$("importImageButton").onclick = () => action(() => api("OPEN_IMAGE_WORKSPACE"));
$("extractTextButton").onclick = () => captureScreenshot({ mode: "visible", extractText: true });
$("saveDestinations").addEventListener("change", event => {
  const destination = event.target.value;
  // Without a chosen folder the tile opens the settings to choose one.
  if (destination === "folder" && !recordingFolderName) {
    event.stopPropagation();
    const previous = localSettings.saveDestination;
    setChoice("saveDestination", previous === "folder" || previous === "cloud" ? "local" : previous);
    updateSummary();
    action(() => api("OPEN_OPTIONS", { section: "recordingFolder" }));
    return;
  }
  cloudError = "";
  if (CLOUD_DESTINATIONS.includes(destination)) refreshCloudStatus();
  // The form's change handler shows or hides the note after this one.
  // If both don't fit above Start, the focused tile stays in view.
  const tile = event.target.closest("label");
  requestAnimationFrame(() => {
    if (!$("destinationNote").hidden) $("destinationNote").scrollIntoView({ block: "nearest" });
    if (tile?.contains(document.activeElement)) tile.scrollIntoView({ block: "nearest" });
  });
});
$("recordTab").onclick = () => setMode("record");
$("screenshotTab").onclick = () => setMode("screenshot");
// Where its labels do not fit beside the logo and buttons, in whatever language, the switch
// has its own row below them (studio.css), so it comes after them in the Tab order too.
const heading = $("appHeading"), modeTabs = $("modeTabs");
const cut = element => element.scrollWidth > element.clientWidth + 0.5;
let headingWidth = -1;
const placeModeTabs = () => {
  // Measured on one row; moving the switch drops focus, so a focused tab keeps it.
  const focused = modeTabs.contains(document.activeElement) ? document.activeElement : null;
  delete heading.dataset.wrap;
  $("libraryButton").before(modeTabs);
  const wrap = [...modeTabs.querySelectorAll("button > span:last-child"), heading.querySelector(".brand-name")].some(cut);
  if (wrap) { heading.dataset.wrap = ""; heading.append(modeTabs); }
  if (focused && document.activeElement !== focused) focused.focus();
};
// The content width, not clientWidth: the header's padding changes with the window height.
new ResizeObserver(([entry]) => { const width = entry.contentRect.width; if (width !== headingWidth) { headingWidth = width; placeModeTabs(); } }).observe(heading);
new MutationObserver(placeModeTabs).observe(modeTabs, { subtree: true, childList: true, characterData: true });
placeModeTabs();
$("modeTabs").addEventListener("keydown", event => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  setMode(event.key === "Home" ? "record" : event.key === "End" ? "screenshot" : mode === "record" ? "screenshot" : "record");
  $(mode === "record" ? "recordTab" : "screenshotTab").focus();
});
$("settingsButton").onclick = () => drawer("settings");
$("optionsButton").onclick = () => action(() => api("OPEN_OPTIONS"));
$("closeSettingsButton").onclick = () => drawer(null);
async function showLibrary() { drawer("library"); await loadLibrary().catch(error => message(error.message, true)); }
$("libraryButton").onclick = showLibrary;
wireFeedbackLinks();
{
  const manifest = globalThis.chrome?.runtime?.getManifest?.();
  const version = manifest ? `OwnScreen ${manifest.version_name || manifest.version}` : "";
  $("appVersion").textContent = version;
  $("appVersion").hidden = !version;
  document.querySelector(".brand")?.setAttribute("title", version || "OwnScreen");
}
$("openLastRecordingButton").onclick = () => action(() => api("OPEN_EDITOR", { id: current.lastRecordingResult.id }));
$("closeLibraryButton").onclick = () => drawer(null);
form.addEventListener("submit", event => event.preventDefault());
form.addEventListener("change", async () => {
  sourceSelected = Boolean(form.elements.namedItem("source")?.value);
  updateSummary();
  if (!activeStatuses.includes(current.status)) {
    const settings = readSettings();
    localSettings = { ...settings, source: settings.source || localSettings.source };
    try { await chrome.storage.local.set({ captureSettings: localSettings }); }
    catch (error) { message(error.message, true); }
  }
});
const library = createRecordingLibrary({ $, api, action, message, resize, onDeleted: refreshStorageNotice,
  folderName: () => recordingFolderName, cloudProviders: () => cloudProviders });
const loadLibrary = library.load;
chrome.runtime.onMessage.addListener((event, sender, sendResponse) => {
  const fromBackground = sentByBackground(sender);
  if (fromBackground && event.type === "HIDE_FOR_CAPTURE" && ((isPopup && event.target === "popup" && (event.closeAll || event.popupSession === popupSession))
    || (!isPopup && event.target === "controls"))) {
    if (isPopup) popupHidden = true;
    const alreadyHidden = document.body.style.visibility === "hidden" && document.body.classList.contains("capture-hidden");
    document.body.classList.add("capture-hidden");
    document.body.style.visibility = "hidden";
    // Minimized or covered hosts receive no animation frames and show nothing,
    // e.g. after a pause from the bar left the window minimized. BEGIN
    // separately verifies fresh source frames.
    if (!isPopup && (alreadyHidden || document.hidden)) { sendResponse({ ok: true }); return; }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      sendResponse({ ok: true });
      if (isPopup) setTimeout(() => window.close(), 0);
    }));
    return true;
  }
  // INIT_POPUP returns the current state and the session used for follow-up requests.
  if (fromBackground && event.type === "STATE_CHANGED" && event.state && (!isPopup || popupReady)) applyState(event.state);
  if (fromBackground && ["RECORDINGS_REMOVED", "RECORDINGS_CHANGED"].includes(event.type)) {
    if (libraryOpen) loadLibrary().catch(error => message(error.message, true));
    void refreshStorageNotice();
  }
});
// The echo hint follows the option, also while this view stays open.
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== "local" || !Object.hasOwn(changes, ECHO_CANCELLATION_KEY)) return;
  echoCancellation = echoCancellationEnabled({ [ECHO_CANCELLATION_KEY]: changes[ECHO_CANCELLATION_KEY].newValue });
  updateSummary();
});
setInterval(updateTimer, 250);
try {
  const [saved, folder, providers] = await Promise.all([
    chrome.storage.local.get(["captureSettings", "soundDefaultsVersion", "recorderPreferences", ECHO_CANCELLATION_KEY]),
    getRecordingFolder().catch(() => null),
    configuredCloudProviders().catch(() => []),
  ]);
  cloudProviders = providers;
  // Until the first status arrives, a chosen cloud is shown as being checked.
  cloudChecking = providers.length > 0;
  recordingFolder = folder; recordingFolderName = folder?.name || ""; folderAccess = await folderAccessOf(folder);
  preferences = saved.recorderPreferences || {};
  echoCancellation = echoCancellationEnabled(saved);
  mode = preferences.defaultTab === "screenshot" ? "screenshot" : preferences.defaultTab === "last" && preferences.lastTab === "screenshot" ? "screenshot" : "record";
  localSettings = { ...localSettings, ...saved.captureSettings, tabRegionAudio: tabRegionAudioOf(saved.captureSettings || {}) };
  if (Number.isFinite(Number(preferences.screenshotDelaySeconds))) localSettings.screenshotDelaySeconds = Number(preferences.screenshotDelaySeconds);
  if (saved.soundDefaultsVersion !== 1) {
    localSettings.microphone = true;
    localSettings.systemAudio = true;
    await chrome.storage.local.set({ captureSettings: localSettings, soundDefaultsVersion: 1 });
  }
  fillSettings(localSettings);
  if (isPopup) {
    const result = await api("INIT_POPUP");
    if (result.close) { window.close(); }
    if (!result.popupSafe || !result.popupSession) throw new Error("Die Aufnahme konnte noch nicht sicher pausiert werden. Öffne das Menü erneut.");
    popupSession = result.popupSession;
    popupReady = true;
    applyState(result.state || result);
  } else {
    const tab = await chrome.tabs.getCurrent();
    await api("CONTROLS_READY", { controllerTabId: tab?.id });
    const result = await api("GET_STATE"); applyState(result.state || result);
  }
  refreshAudioDevices();
  void refreshStorageNotice();
  void refreshCloudStatus();
  const commands = await chrome.commands.getAll();
  const pause = commands.find(command => command.name === "pause-resume"), stop = commands.find(command => command.name === "stop-recording");
  stopShortcut = stop?.shortcut || "";
  // The start shortcut shows under the shutter; it starts with the saved settings, as here.
  const start = commands.find(command => command.name === "start-recording");
  if (isPopup) studio.showShortcut(start?.shortcut);
  const shortcuts = [pause?.shortcut ? `Pause: ${pause.shortcut}` : "", stop?.shortcut ? `Beenden: ${stop.shortcut}` : ""].filter(Boolean);
  if (shortcuts.length) $("shortcutKeys").textContent = shortcuts.join(" · ");
  updateStopHint(readSettings().source);
  resize();
} catch (error) {
  message(error.message, true);
  $("statusText").textContent = "Verbindung nicht verfügbar";
  // An anchored popup stays blank when pause safety cannot be confirmed.
  if (!isPopup) applyState(current);
}
