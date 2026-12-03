import { badgeTime, canExpireVideo, CLOUD_DESTINATIONS, COUNTDOWN_SECONDS, externalCopyConfirmed, ECHO_CANCELLATION_KEY, messageRecording, echoCancellationEnabled, ExtensionStore, RECORDING_RETENTION_KEY, finalizeWebm, isFinishedVideo, isMeetingUrl, MEETING_ORIGINS, missingAudio, normalizeOptions, normalizeRecordingRetention, safeFilename, screenshotSaveDestination, tabRegionAudioOf } from "./capture-core.js";
import { CLOUD_PROVIDERS, createCloudStorage } from "./cloud-storage.js";
import { normalizePreferences } from "./preferences.js";
import { createCollectionStore } from "./recording-collections.js";
import { renameRecording } from "./names.js";
import { folderCopyExists, writeRecordingToFolder } from "./recording-folder.js";
import { APP_ORIGIN } from "./app-config.js";
import { translateText } from "./i18n.js";
import { removeRecordingCountdown, renderRecordingCountdown } from "./recording-countdown.js";
import { showClipboardNotice } from "./screenshot-clipboard.js";
import { HELPER_IDLE_ALARM, holdLink, LINK_HOLDERS_KEY, linkHolder, pruneLinkHolders, releaseLink } from "./recording-links.js";
import { installGlobalErrorLogging, recordDiagnostic } from "./error-log.js";
import "./media-permission-opener.js";
installGlobalErrorLogging("background");
const WELCOME_PAGE = "welcome.html";

const EXTENSION_ORIGIN = chrome.runtime.getURL("");
const CHUNK_SIZE = 524288;
const CONTROL_CAPTURE_OPERATIONS = new Set(["SELECT_SOURCE", "PREPARE", "PREVIEW_REGION", "SET_CAPTURE_REGION", "BEGIN", "PAUSE", "RESUME", "STOP", "GET_STATE", "SET_AUDIO_STATE", "SET_CAMERA_STATE", "SET_CAMERA_DEVICE", "GET_AUDIO_DEVICES", "SET_MICROPHONE_DEVICE", "SET_AUTO_STOP", "CAPTURE_DISPLAY_IMAGE"]);
let state = { status: "idle", elapsedMs: 0, startedAt: 0, targetTabId: null, controlsHidden: false };
const workerId = crypto.randomUUID();
let linkHolders = {}, linkQueue = Promise.resolve(), closingHelper = null, engineCalls = 0;
let controlsWindowId, controlsTabId, controlsHostMode, creatingControls, creatingOffscreen, openingMenu, operation = false, focusPause = false, queuedPopupStart = false, selectingRegion = false;
let handoffs = {};
let barWindowId, barTabId, barEmbedded = false, creatingBar, openingBar, finishingCapture;
let audioWarning;
let recordingCountdown;
const completedRecordings = new Set();
const folderWrites = new Map();
const retentionAlarm = "ownscreen-recording-retention";
let libraryReads = 0, cleaningRecordings;
const terminalStates = ["idle", "error"];
const popupSessions = new Map(), readyControls = new Set();
const POPUP_URL = chrome.runtime.getURL("popup.html");
const BAR_URL = chrome.runtime.getURL("floatingbar.html");
const AUDIO_WARNING_URL = chrome.runtime.getURL("audio-warning.html");
const AUDIO_ONLY_INFO_URL = chrome.runtime.getURL("audio-only-info.html");
const ready = chrome.storage.session.get(["captureState", "controlsWindowId", "controlsTabId", "controlsHostMode", "barWindowId", "barTabId", "barEmbedded", "barSecret", "handoffs", "popupSessions", "readyControlsTabId", LINK_HOLDERS_KEY]).then(values => {
  state = values.captureState || state;
  controlsWindowId = values.controlsWindowId;
  controlsTabId = values.controlsTabId;
  controlsHostMode = values.controlsHostMode;
  handoffs = values.handoffs || {};
  barWindowId = values.barWindowId;
  barTabId = values.barTabId;
  barEmbedded = values.barEmbedded === true;
  barSecret = values.barSecret || "";
  if (state.lastFinishedRecordingId) completedRecordings.add(state.lastFinishedRecordingId);
  for (const [token, session] of values.popupSessions || []) popupSessions.set(token, session);
  if (Number.isInteger(values.readyControlsTabId)) readyControls.add(values.readyControlsTabId);
  linkHolders = values[LINK_HOLDERS_KEY] || {};
});
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
function internal(sender) {
  return sender.id === chrome.runtime.id && typeof sender.url === "string" && sender.url.startsWith(EXTENSION_ORIGIN);
}
function mediaState(value = {}) {
  // Media frames report capture progress, never choose the browser target or
  // grant visibility to a menu/host owned by the worker.
  const fields = ["status", "elapsedMs", "startedAt", "sourceMode", "settings", "name", "recordingId", "error", "warning", "echoCancellerFailed", "storageWarning", "notice", "sourceReady", "sourceTitle", "microphoneAvailable", "microphoneMuted", "sourceAudioAvailable", "sourceAudioMuted", "microphoneDeviceId", "cameraAvailable", "cameraEnabled", "cameraDeviceId"];
  return Object.fromEntries(fields.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
}
function popupSender(sender) { return sender.url === POPUP_URL && (sender.frameId ?? 0) === 0; }
function barSender(sender) { return typeof sender.url === "string" && sender.url.split("#")[0] === BAR_URL; }
// floatingbar.html is reachable from every page, so a page could frame its own
// copy. Only the copy carrying the secret of the last placement may control.
let barSecret = "";
function placedBarSender(sender) { return new URLSearchParams(sender.url.split("#")[1] || "").get("key") === barSecret && Boolean(barSecret); }
function validateBar(message, sender) {
  // The frameless bar is a frame inside the one tab this worker injected it
  // into; the fallback window is a top-level extension page.
  const frame = sender.frameId ?? 0;
  const placed = barEmbedded ? frame !== 0 && sender.tab?.id === barTabId && placedBarSender(sender) : frame === 0 && (!sender.tab || sender.tab.id === barTabId);
  if (!barSender(sender) || !Number.isInteger(barTabId) || message.barTabId !== barTabId || !placed) throw new Error("Invalid control bar instance");
}
// A placement only counts once the frame's controls have loaded and reported
// back; a page that blocks the frame must not swallow the bar.
let barAck = null;
async function embedBar(tabId) {
  let timer;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["bar-host.js"] });
    // The old bar keeps its secret until the new one has really loaded.
    const secret = crypto.randomUUID(), url = `${BAR_URL}#tab=${tabId}&key=${secret}`;
    const loaded = new Promise(resolve => { barAck = { tabId, url, resolve }; timer = setTimeout(() => resolve(false), 4000); });
    const [shown] = await chrome.scripting.executeScript({ target: { tabId }, func: url => globalThis.__ownscreenBarHost.show(url), args: [url] });
    const kept = typeof shown?.result === "string" && shown.result.startsWith("kept:") ? shown.result.slice(5) : "";
    if (!kept && (shown?.result !== true || !(await loaded))) { await removeEmbeddedBar(tabId); return ""; }
    return kept || secret;
  } catch { return ""; } finally { clearTimeout(timer); barAck = null; }
}
// Adopts a loaded bar. Secret and tab are stored together, so a restarted
// worker restores a matching pair.
async function commitEmbeddedBar(tabId, secret) {
  barEmbedded = true; barTabId = tabId; barSecret = secret;
  await chrome.storage.session.set({ barSecret, barTabId, barEmbedded });
}
// A loaded bar only counts while its tab is still in front and the recording
// it belongs to is still running.
async function placementCurrent(tabId, recordingId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return Boolean(tab?.active) && barMayShow() && state.recordingId === recordingId;
}
function runPendingBarMove() {
  const next = pendingBarTab; pendingBarTab = undefined;
  if (next && barMayShow()) replaceEmbeddedBar(next.tabId, next);
}
async function removeEmbeddedBar(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__ownscreenBarHost?.destroy() }).catch(() => {});
}
async function activeTabId() {
  const window = await normalWindow().catch(() => null);
  const tab = window ? (await chrome.tabs.query({ active: true, windowId: window.id }))[0] : null;
  return Number.isInteger(tab?.id) && tab.id !== controlsTabId ? tab.id : null;
}
// Keeps the frameless bar with the user: follows tab switches and reloads
// where Chrome allows injection, otherwise falls back to the bar window.
let pendingBarTab;
function replaceEmbeddedBar(tabId, { fallback }) {
  if (!barMayShow() || tabId === state.recordedTabId) return;
  // A tab switch during a move is handled right after it, not dropped.
  if (creatingBar) { pendingBarTab = { tabId, fallback }; return; }
  if (state.barWaiting) { showFloatingBar({ tabId }).catch(() => {}); return; }
  if (!barEmbedded || !state.barVisible) return;
  // Any tab may be the recorded one: the bar stays where the user opened it,
  // reloads of that same tab included.
  if (state.recordedTabId === "unknown" && tabId !== barTabId) return;
  const recordingId = state.recordingId;
  creatingBar = (async () => {
    const previous = barTabId, secret = await embedBar(tabId);
    if (secret) {
      const current = previous === tabId ? barMayShow() && state.recordingId === recordingId : await placementCurrent(tabId, recordingId);
      if (!current) {
        // The user moved on, or the recording ended, while the bar loaded.
        // The previous bar keeps working with its own secret.
        await removeEmbeddedBar(tabId);
        return;
      }
      await commitEmbeddedBar(tabId, secret);
      if (previous !== tabId) await removeEmbeddedBar(previous);
    } else if (fallback) {
      barTabId = undefined; barEmbedded = false;
      await chrome.storage.session.remove(["barTabId", "barEmbedded", "barSecret"]);
      // Where no bar may show by itself it stays hidden, and says so.
      await publish({ barVisible: false });
      await showFloatingBarNow({ requested: false });
    }
  })().catch(() => {}).finally(() => { creatingBar = null; runPendingBarMove(); });
}
function barMayShow() {
  // The bar is shown for every source. In full-screen recordings it is part
  // of the video, like any other window; users can switch it off in the menu.
  return ["recording", "paused"].includes(state.status);
}
async function closeFloatingBar() {
  pendingBarTab = undefined;
  const id = barWindowId, embeddedTabId = barEmbedded ? barTabId : undefined;
  barWindowId = barTabId = undefined; barEmbedded = false;
  await chrome.storage.session.remove(["barWindowId", "barTabId", "barEmbedded"]);
  await publish({ barVisible: false, barPinned: false, barWaiting: false });
  if (id !== undefined) await chrome.windows.remove(id).catch(() => {});
  if (embeddedTabId !== undefined) await removeEmbeddedBar(embeddedTabId);
}
async function hideFloatingBar() {
  await publish({ barVisible: false });
  if (barEmbedded) { await closeFloatingBar(); return; }
  if (barWindowId === undefined) return;
  let window;
  try { window = await chrome.windows.get(barWindowId); }
  catch { await closeFloatingBar(); return; }
  let timer, response;
  try {
    response = await Promise.race([
      chrome.runtime.sendMessage({ target: "floatingbar", type: "HIDE_FOR_CAPTURE", barTabId }),
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Die Steuerleiste konnte nicht ausgeblendet werden. Die Aufnahme bleibt pausiert.")), 3000); }),
    ]);
  } finally { clearTimeout(timer); }
  if (!response?.ok) throw new Error("Die Steuerleiste hat das Ausblenden nicht bestätigt. Die Aufnahme bleibt pausiert.");
  await publish({ barPinned: false });
  await chrome.windows.update(barWindowId, { state: "minimized" });
}
function showFloatingBar({ requested = false, tabId } = {}) {
  // An explicit request must not be absorbed by an automatic placement that
  // is still loading: it runs once that one has finished.
  if (creatingBar && requested) return creatingBar.catch(() => {}).then(() => showFloatingBar({ requested, tabId }));
  if (!creatingBar) creatingBar = showFloatingBarNow({ requested, tabId }).finally(() => { creatingBar = null; runPendingBarMove(); });
  return creatingBar;
}
function requestFloatingBar({ legacy = false } = {}) {
  if (openingBar) return openingBar;
  if (operation || queuedPopupStart || openingMenu) throw new Error("Die Aufnahme wird gerade vorbereitet.");
  // Reserve before syncState/PAUSE can yield. A full-screen resume must wait
  // for an earlier UI request even when it has not created its window yet.
  openingBar = (async () => {
    await syncState();
    if (legacy) await showControls();
    else await showFloatingBar({ requested: true });
    return { state };
  })().finally(() => { openingBar = null; });
  return openingBar;
}
async function showFloatingBarNow({ requested, tabId }) {
  if (state.controlBarEnabled === false && !requested) return;
  if (!requested && state.barHidden) return;
  if (!barMayShow()) return;
  const recordingId = state.recordingId;
  const stillRelevant = () => barMayShow() && state.recordingId === recordingId && state.controlBarEnabled !== false;
  // A tab that cannot be told apart from the recorded one may be in the video.
  // There the bar only shows when asked for, and one already shown stays; the
  // toolbar shows the time. On a recorded screen it shows like any window.
  const unsafeSpot = state.recordedTabId === "unknown";
  if (!requested && unsafeSpot && !barEmbedded && barWindowId === undefined) return;
  await publish({ controlBarEnabled: true, barVisible: false, barWaiting: false, barHidden: false });
  // Chrome cannot open a window without a frame, so the bar preferably lives
  // inside the active page. Protected pages fall back to the bar window.
  const candidate = barEmbedded ? barTabId : barWindowId === undefined ? tabId ?? await activeTabId() : null;
  const embedTabId = candidate === state.recordedTabId ? null : candidate;
  const secret = Number.isInteger(embedTabId) ? await embedBar(embedTabId) : "";
  // An explicitly requested bar stays in the tab it was asked for.
  if (secret && !requested && embedTabId !== barTabId && !(await placementCurrent(embedTabId, recordingId))) {
    // The user left that tab while the bar loaded: it waits for the next one.
    await removeEmbeddedBar(embedTabId);
    if (stillRelevant()) await publish({ barWaiting: !unsafeSpot });
    return;
  }
  if (secret) {
    await commitEmbeddedBar(embedTabId, secret);
    if (!stillRelevant()) { await closeFloatingBar(); return; }
    await publish({ barVisible: true }); return;
  }
  if (barEmbedded) { barEmbedded = false; barTabId = undefined; await chrome.storage.session.remove(["barTabId", "barEmbedded"]); }
  // A bar window always has a frame, so it only opens when the user asks for
  // it. Otherwise the bar waits for the next page it may live in; the toolbar
  // symbol shows the running time meanwhile.
  if (!requested && barWindowId === undefined) { await publish({ barWaiting: true }); return; }
  if (barWindowId !== undefined) {
    try {
      if (state.barPinned) {
        const response = await chrome.runtime.sendMessage({ target: "floatingbar", type: "FOCUS_FLOATING_BAR", barTabId });
        if (response?.ok && stillRelevant()) { await publish({ barVisible: true }); return; }
        await publish({ barPinned: false });
      }
      await chrome.windows.update(barWindowId, { state: "normal", focused: true });
      if (!stillRelevant()) { await closeFloatingBar(); return; }
      await publish({ barVisible: true }); return;
    } catch { barWindowId = barTabId = undefined; }
  }
  const options = { url: BAR_URL, type: "popup", width: 330, height: 110, focused: true };
  try {
    const anchor = await normalWindow();
    if ([anchor?.left, anchor?.top, anchor?.width, anchor?.height].every(Number.isFinite)) {
      options.left = anchor.left + Math.max(12, Math.round((anchor.width - options.width) / 2));
      // Above Chrome's "… is sharing your screen" notice, like bar-host.js.
      options.top = anchor.top + Math.max(60, anchor.height - options.height - 72);
    }
  } catch { /* Let Chrome position the separate bar on a visible display. */ }
  let window;
  try { window = await chrome.windows.create(options); }
  catch { delete options.left; delete options.top; window = await chrome.windows.create(options); }
  barWindowId = window.id; barTabId = window.tabs?.[0]?.id;
  if (!Number.isInteger(barTabId)) { await closeFloatingBar(); throw new Error("Die Steuerleiste konnte nicht geöffnet werden."); }
  await chrome.storage.session.set({ barWindowId, barTabId });
  if (!stillRelevant()) { await closeFloatingBar(); return; }
  await publish({ barVisible: true });
}
async function popupDocument(sender) {
  if (!popupSender(sender) || sender.tab) throw new Error("Invalid recorder popup");
  const contexts = await popupContexts();
  const context = sender.documentId ? contexts.find(context => context.documentId === sender.documentId) : contexts.length === 1 ? contexts[0] : null;
  if (!context?.documentId) throw new Error("Invalid recorder popup");
  return context.documentId;
}
async function validatePopup(message, sender) {
  const session = popupSessions.get(message.popupSession);
  if (!session || session.documentId !== await popupDocument(sender))
    throw new Error("Öffne das Menü erneut über den roten Aufnahmepunkt.");
}
async function popupContexts() {
  return chrome.runtime.getContexts({ contextTypes: ["POPUP"], documentUrls: [POPUP_URL] });
}
async function setPopupEnabled(enabled) { await chrome.action.setPopup({ popup: enabled ? "popup.html" : "" }); }
// Every step (operation or queued start) gets a number. A step that has
// brought the menu back before it finished (a tab recording's start, a pause,
// a stop) records its number; only while that same step runs does a click wait.
let step = 0, menuBackInStep = null;
function beginStep() { step++; menuBackInStep = null; }
// The step of the stop running right now. Its recording's cleanup belongs to
// it; a cleanup while any other step runs (a screenshot, say) belongs to none.
let stopStep = null;
const cleanupStep = () => stopStep !== null && stopStep === step ? stopStep : null;
async function bringMenuBackEarly(inStep = step) {
  await setPopupEnabled(true);
  if (inStep !== null && inStep === step) menuBackInStep = inStep;
}
// Before slow work such as writing a file, a click closes the menu at once again.
function menuWaitOver(inStep) { if (menuBackInStep === inStep) menuBackInStep = null; }
async function normalWindow() {
  if (chrome.windows.getLastFocused) {
    try { return await chrome.windows.getLastFocused({ windowTypes: ["normal"] }); } catch { /* use an existing browser window */ }
  }
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  return windows.find(window => window.focused) || windows[0];
}
// Chrome pages and pages such as the Web Store refuse extension scripts, so
// full page and area capture fail there. With the activeTab grant from the
// toolbar click or shortcut, Chrome still captures their visible part.
const VISIBLE_CAPTURE_URL = /^(https?|file|chrome|edge):/;
async function injectPageScript(tabId) {
  return chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }).then(() => true, () => false);
}
// Rejects where Chrome refuses extension scripts; otherwise names the document.
async function pageDocument(tabId) {
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: () => true, injectImmediately: true });
  return result?.documentId;
}
// An unsupported page must not retain a previous page's capture permission.
// The URL is kept so that a capture can tell when the tab has moved on.
async function captureTarget(tab) {
  const none = { targetTabId: null, targetTitle: "", targetUrl: "", targetPageAccess: false };
  // A tab whose address Chrome hides cannot be checked for a page change during
  // the capture, nor told apart from another extension's page, so it is refused.
  if (!Number.isInteger(tab?.id) || !VISIBLE_CAPTURE_URL.test(tab.url || "")) return none;
  // A frozen page must not keep the menu from opening. It keeps every capture
  // available, as before this check existed; the capture itself checks again.
  const targetPageAccess = /^(https?|file):/.test(tab.url) &&
    await Promise.race([pageDocument(tab.id).then(() => true, () => false), delay(500).then(() => true)]);
  // Without file access Chrome refuses the visible part of a local file as well.
  if (!targetPageAccess && tab.url.startsWith("file:")) return none;
  return { targetTabId: tab.id, targetTitle: tab.title || "Chrome-Tab", targetUrl: tab.url, targetPageAccess };
}
// The page check can wait for a slow page. A later menu or shortcut has
// chosen its own tab by then, so an older check must not replace it. The
// result is null for such an overtaken check, so its caller captures nothing.
let targetChecks = 0;
async function rememberTarget(tab, extra = {}) {
  const check = ++targetChecks;
  const target = await captureTarget(tab);
  const current = check === targetChecks;
  await publish(current ? { ...extra, ...target } : extra);
  return current ? target : null;
}
async function rememberPopupTarget() {
  const window = await normalWindow();
  const tab = window ? (await chrome.tabs.query({ active: true, windowId: window.id }))[0] : null;
  await rememberTarget(tab, { normalWindowId: window?.id });
}
async function initPopup(sender) {
  const documentId = await popupDocument(sender);
  await syncState();
  await rememberPopupTarget();
  // Starting a tab or camera recording, pausing and stopping allow the menu
  // again before the step has fully finished (the bar is still being placed,
  // the editor still opening). A click then waits for that moment instead of
  // closing the menu again at once. Other steps still close it at once.
  const finishingStep = () => menuBackInStep === step && (operation || queuedPopupStart) && !["selecting", "preparing", "stopping"].includes(state.status);
  if (finishingStep()) {
    for (const until = Date.now() + 5000; finishingStep() && Date.now() < until;) await delay(25);
    await popupDocument(sender); // The menu may have been closed meanwhile.
  }
  if (operation || queuedPopupStart || ["selecting", "preparing", "stopping"].includes(state.status)) return { popupSafe: false, close: true, state };
  const popupSession = [...crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, "0")).join("");
  popupSessions.set(popupSession, { documentId });
  const activeDocuments = new Set((await popupContexts()).map(context => context.documentId));
  for (const [token, session] of popupSessions) if (!activeDocuments.has(session.documentId) && token !== popupSession) popupSessions.delete(token);
  await chrome.storage.session.set({ popupSessions: [...popupSessions] });
  await publish({ hostOnly: true, popupHidden: false });
  // Opening the menu lets the extension into this tab, so a waiting bar can
  // appear here now.
  if (state.barWaiting) { const tabId = await activeTabId(); if (Number.isInteger(tabId)) replaceEmbeddedBar(tabId, { fallback: false }); }
  return { state, popupSafe: true, popupSession, appOrigin: APP_ORIGIN };
}
async function hidePopupSurfaces() {
  await setPopupEnabled(false);
  await publish({ popupHidden: true });
  if ((await popupContexts()).length) {
    await Promise.race([
      chrome.runtime.sendMessage({ target: "popup", type: "HIDE_FOR_CAPTURE", closeAll: true }).catch(() => {}),
      delay(1500),
    ]);
  }
  const until = Date.now() + 4000;
  while ((await popupContexts()).length) {
    if (Date.now() >= until) throw new Error("Schließe zuerst das Erweiterungsmenü. Die Aufnahme bleibt angehalten.");
    await delay(25);
  }
  popupSessions.clear();
  await chrome.storage.session.set({ popupSessions: [] });
}
function openAnchoredMenu() {
  if (!openingMenu) openingMenu = openAnchoredMenuNow().finally(() => { openingMenu = null; });
  return openingMenu;
}
async function openAnchoredMenuNow() {
  if (operation || queuedPopupStart)
    throw new Error("Die Aufnahme wird gerade vorbereitet. Warte einen Moment.");
  await syncState();
  if (state.choosingRegion) return focusControls();
  if (["selecting", "preparing"].includes(state.status)) return;
  await publish({ popupHidden: false, hostOnly: true });
  await setPopupEnabled(true);
  const window = await normalWindow();
  if (window) await chrome.windows.update(window.id, { focused: true });
  await chrome.action.openPopup(window ? { windowId: window.id } : {});
}
function recordingBadge() {
  return state.startedAt ? badgeTime(Number(state.elapsedMs || 0) + Math.max(0, Date.now() - state.startedAt)) : "REC";
}
// A recording started another way closes a meeting question still open, so it
// does not sit above the drawing canvas. The question lives in the page and the
// worker may have restarted since, so the meeting tabs are looked up each time.
async function closeMeetingPrompts() {
  if (!(await meetingDetectionEnabled())) return;
  for (const tab of await chrome.tabs.query({ url: MEETING_ORIGINS }))
    chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => globalThis.__ownscreenMeetingPrompt?.close() }).catch(() => {});
}
async function publish(patch) {
  if (patch?.error) void recordDiagnostic({ source: "background", level: "error", message: patch.error });
  const started = state.status !== "recording" && state.status !== "paused" && patch.status === "recording";
  // A new recording shows its bar again, even if the last one had it hidden.
  state = { ...state, ...patch, ...(started ? { barHidden: false } : {}) };
  // Only a recording that really began: a cancelled picker or a screenshot keeps the question.
  if (started) closeMeetingPrompts().catch(() => {});
  await chrome.storage.session.set({ captureState: state });
  const saving = ["selecting", "preparing", "stopping"].includes(state.status);
  const badge = state.status === "recording" ? recordingBadge() : state.status === "paused" ? "Ⅱ" : saving ? "…" : state.status === "error" ? "!" : "";
  await chrome.action.setBadgeText({ text: badge });
  await chrome.action.setBadgeBackgroundColor({ color: state.status === "paused" || (state.status === "recording" && state.storageWarning) ? "#b7791f" : "#cf304a" });
  const title = ["recording", "paused"].includes(state.status) ? state.storageWarning || "Aufnahme beenden" : state.status === "stopping" ? "Aufnahme wird gespeichert" : "";
  await chrome.action.setTitle({ title: title ? `OwnScreen · ${title}` : "OwnScreen" });
  chrome.runtime.sendMessage({ type: "STATE_CHANGED", state }).catch(() => {});
  return state;
}
function publishMedia(value, patch = {}) {
  // A pause, resume or begin acknowledgement can arrive after Chrome has already
  // stopped sharing. It must not bring the finished recording back to life.
  if (value.recordingId && completedRecordings.has(value.recordingId)) return state;
  const published = publish({ ...mediaState(value), ...patch });
  // publish updates state synchronously. Claim this terminal recording before
  // a delayed acknowledgement has a chance to overwrite that state.
  if (terminalStates.includes(value.status) && value.recordingId)
    return completeRecording(value.recordingId, published);
  return published;
}
// Firefox has no offscreen documents. Its background page has a DOM, so the
// same helper page runs there in a hidden frame.
const offscreenFrame = () => globalThis.document?.querySelector('iframe[src="offscreen.html"]');
async function offscreenExists() {
  if (!chrome.offscreen) return Boolean(offscreenFrame());
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [chrome.runtime.getURL("offscreen.html")] });
  return contexts.length > 0;
}
function createOffscreenFrame() {
  return new Promise((resolve, reject) => {
    const frame = Object.assign(document.createElement("iframe"), { src: "offscreen.html", onload: resolve });
    frame.onerror = () => { frame.remove(); reject(new Error("The capture helper could not be loaded")); };
    document.body.append(frame);
  });
}
async function ensureOffscreen() {
  if (closingHelper) await closingHelper;
  scheduleHelperClose();
  if (await offscreenExists()) return;
  if (!creatingOffscreen) creatingOffscreen = (chrome.offscreen ? chrome.offscreen.createDocument({ url: "offscreen.html",
    reasons: ["USER_MEDIA", "DISPLAY_MEDIA", "BLOBS", "CLIPBOARD"], justification: "Record selected media in the background, retain local recording chunks and copy screenshots to the clipboard." })
    : createOffscreenFrame()).finally(() => { creatingOffscreen = null; });
  await creatingOffscreen;
}
async function engine(type, extra = {}) {
  const target = state.engineContext === "controls" && CONTROL_CAPTURE_OPERATIONS.has(type) ? "capture-controls" : "offscreen";
  engineCalls++;
  try {
    if (target === "offscreen") await ensureOffscreen();
    else if (!Number.isInteger(controlsTabId)) throw new Error("Öffne die Erweiterung über ihr Symbol in der Chrome-Leiste.");
    const response = await chrome.runtime.sendMessage({ target, type, ...(target === "capture-controls" ? { controllerTabId: controlsTabId } : {}), ...extra });
    if (!response?.ok) throw new Error(response?.error || "The capture engine did not respond");
    if (response.state) await publishMedia(response.state);
    return response;
  } finally { engineCalls--; }
}
// The helper page owns the links for opened recordings. A recording no page
// or download uses any more is let go, and an idle helper page is closed.
// Changes to the holders run one at a time. A recording being opened is held
// from the start, so a release or a clean-up never revokes a link that a page is
// about to be handed; loading it runs outside the queue, so it delays nothing else.
function linkTask(task) {
  const run = linkQueue.then(task);
  linkQueue = run.catch(() => {});
  return run;
}
async function saveLinkHolders(next) {
  linkHolders = next;
  await chrome.storage.session.set({ [LINK_HOLDERS_KEY]: linkHolders });
}
async function revokeRecordingLinks(ids) {
  if (!ids.length) return;
  if (ids.some(id => id in linkHolders)) await saveLinkHolders(Object.fromEntries(Object.entries(linkHolders).filter(([id]) => !ids.includes(id))));
  if (await offscreenExists()) await engine("REVOKE_URLS", { ids });
}
async function updateLinkHolders({ holders, unused }) {
  await saveLinkHolders(holders);
  await revokeRecordingLinks(unused).catch(() => {});
  scheduleHelperClose();
}
// `use` gets the opened recording and returns { value, holder }; the holder
// (a page or download) keeps the link afterwards.
async function useRecordingLink(id, use) {
  const opening = `opening:${workerId}:${crypto.randomUUID()}`;
  await linkTask(() => saveLinkHolders(holdLink(linkHolders, id, opening)));
  let holder = "";
  try {
    const used = await use(await engine("GET_RECORDING", { id }));
    holder = used.holder;
    return used.value;
  } finally {
    await swapRecordingLink(id, opening, holder).catch(() => {});
  }
}
function releaseRecordingLink(id, holder) {
  return linkTask(() => updateLinkHolders(releaseLink(linkHolders, id, holder)));
}
function swapRecordingLink(id, from, to) {
  return linkTask(() => updateLinkHolders(releaseLink(to ? holdLink(linkHolders, id, to) : linkHolders, id, from)));
}
function forgetRecordingLinks(ids) {
  return linkTask(() => revokeRecordingLinks(ids));
}
function pruneRecordingLinks() {
  return linkTask(pruneNow);
}
async function pruneNow() {
  if (!Object.keys(linkHolders).length) return;
  const contexts = chrome.runtime.getContexts ? await chrome.runtime.getContexts({ contextTypes: ["TAB", "POPUP"] }).catch(() => null) : null;
  const downloads = (await chrome.downloads?.search({ state: "in_progress" }).catch(() => []) || []).map(item => item.id);
  await updateLinkHolders(pruneLinkHolders(linkHolders, { contexts, downloads, worker: workerId }));
}
function scheduleHelperClose() {
  chrome.alarms?.create(HELPER_IDLE_ALARM, { delayInMinutes: 1 })?.catch?.(() => {});
}
function closeIdleHelper() {
  return linkTask(async () => {
    await pruneNow();
    if (!await offscreenExists()) return;
    const idle = mayCleanRecordings() && !engineCalls && !creatingOffscreen && !state.screenshotInProgress && !Object.keys(linkHolders).length;
    if (!idle) return scheduleHelperClose();
    closingHelper = (chrome.offscreen ? chrome.offscreen.closeDocument() : Promise.resolve(offscreenFrame()?.remove()))
      .catch(() => {}).finally(() => { closingHelper = null; });
    await closingHelper;
  });
}
async function syncState() {
  // The native chooser belongs to the worker; the hidden media frame is idle
  // until Chrome returns a token. Its idle state must not cancel that request.
  if ((queuedPopupStart || state.screenshotInProgress) && state.status === "selecting") return state;
  if (state.engineContext === "controls") {
    try {
      const previous = { ...state };
      const previousError = state.status === "error" ? state.error : "";
      const result = await engine("GET_STATE");
      const interrupted = ["selecting", "preparing", "recording", "paused", "stopping"].includes(previous.status) &&
        result.state?.status === "idle" && result.state.recordingId !== previous.recordingId;
      if (interrupted) {
        await clearRecordingAnnotations();
        await publish({ status: "error", controlsHidden: false, recordingId: previous.recordingId,
          error: "Das Aufnahmefenster wurde neu geladen. Bereits gespeicherte Teile findest du unter Aufnahmen." });
        await closeFloatingBar();
      }
      else if (previousError && result.state?.status === "idle") await publish({ status: "error", error: previousError, controlsHidden: false });
      if (state.hostOnly && interrupted) { await publish({ popupHidden: false }); await setPopupEnabled(true); }
    } catch {
      let vanished = false;
      if (controlsHostMode === "tab") {
        try { await chrome.tabs.get(controlsTabId); } catch { vanished = true; }
      } else if (controlsWindowId !== undefined) {
        try { await chrome.windows.get(controlsWindowId); } catch { vanished = true; }
      }
      if (vanished) {
        await clearRecordingAnnotations();
        await publish({ status: "error", startedAt: 0, controlsHidden: false, engineContext: null,
          error: "Das Aufnahmefenster wurde geschlossen. Bereits gespeicherte Teile findest du unter Aufnahmen." });
        await closeFloatingBar();
      }
      else await publish({ error: "Die Aufnahmesteuerung antwortet nicht. Die Steuerung bleibt bis zur bestätigten Pause oder Beendigung ausgeblendet." });
      if (vanished && state.hostOnly) { await publish({ popupHidden: false }); await setPopupEnabled(true); }
    }
  } else if (await offscreenExists()) {
    const previousError = state.status === "error" ? state.error : "";
    const result = await engine("GET_STATE");
    if (previousError && result.state?.status === "idle") await publish({ status: "error", error: previousError });
  }
  else if (["preparing", "recording", "paused", "stopping"].includes(state.status))
    await publish({ status: "error", startedAt: 0, controlsHidden: false, error: "Chrome stopped the capture process. Committed recording chunks remain in Library." });
  return state;
}
function focusControls(options = {}) {
  if (!creatingControls) creatingControls = focusControlsNow(options).finally(() => { creatingControls = null; });
  return creatingControls;
}
async function focusControlsNow({ hidden = false } = {}) {
  if (controlsHostMode === "tab" && Number.isInteger(controlsTabId)) {
    const tab = await chrome.tabs.update(controlsTabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return;
  }
  if (controlsWindowId !== undefined) {
    try { await chrome.windows.update(controlsWindowId, hidden ? { state: "minimized" } : { state: "normal", focused: true }); return; }
    catch { controlsWindowId = undefined; controlsTabId = undefined; }
  }
  const bounds = { width: 460, height: 650 };
  try {
    const tab = await chrome.tabs.get(state.targetTabId);
    const anchor = await chrome.windows.get(tab.windowId);
    if ([anchor.left, anchor.top, anchor.width, anchor.height].every(Number.isFinite)) {
      bounds.left = anchor.left + Math.max(16, anchor.width - bounds.width - 16);
      bounds.top = anchor.top + 80;
      bounds.height = Math.min(bounds.height, Math.max(460, anchor.height - 100));
    }
  } catch { /* Chrome chooses a safe default position when no page is available. */ }
  // Chrome forbids bounds together with a minimized initial state.
  const options = { url: chrome.runtime.getURL("controls.html"), type: "popup",
    ...(hidden ? { state: "minimized", focused: false } : { ...bounds, focused: true }) };
  let window;
  try { window = await chrome.windows.create(options); }
  catch {
    // Browser bounds can be outside the current display after a monitor change
    // or in a virtual test display. Let Chrome place the same single window.
    delete options.left; delete options.top;
    window = await chrome.windows.create(options);
  }
  controlsWindowId = window.id; controlsTabId = window.tabs?.[0]?.id;
  await chrome.storage.session.set({ controlsWindowId, controlsTabId });
  // Some macOS Chrome builds ignore the initial minimized state.
  if (hidden) await chrome.windows.update(controlsWindowId, { state: "minimized" });
}
async function ensureCaptureHost({ hidden = false } = {}) {
  await publish({ hostOnly: true, controlsHidden: hidden });
  if (hidden) await ensureCaptureTab();
  else await focusControls();
  const until = Date.now() + 10000;
  while (true) {
    if (readyControls.has(controlsTabId)) {
      try {
        const response = await chrome.runtime.sendMessage({ target: "capture-controls", type: "GET_STATE", controllerTabId: controlsTabId });
        if (response?.ok && response.state) return;
      } catch { /* The media module must finish initializing its frame identity. */ }
    }
    if (Date.now() >= until) throw new Error("Die Aufnahme konnte nicht vorbereitet werden. Öffne das Menü erneut.");
    await delay(25);
  }
}
async function ensureCaptureTab() {
  if (controlsHostMode === "tab" && Number.isInteger(controlsTabId)) {
    try {
      const tab = await chrome.tabs.get(controlsTabId);
      const active = (await chrome.tabs.query({ active: true, windowId: tab.windowId }))[0];
      if (active?.id !== controlsTabId) await publish({ captureReturnTabId: active?.id });
      await chrome.tabs.update(controlsTabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      return;
    } catch { /* Recreate a closed host. */ }
  }
  // A visible browser window must parent Chrome's chooser. A minimized
  // recorder window can also minimize the native dialog on macOS.
  const oldWindow = controlsWindowId;
  readyControls.delete(controlsTabId);
  controlsWindowId = controlsTabId = undefined;
  await chrome.storage.session.remove(["controlsWindowId", "controlsTabId", "controlsHostMode", "readyControlsTabId"]);
  if (oldWindow !== undefined) await chrome.windows.remove(oldWindow).catch(() => {});
  const anchor = await normalWindow();
  if (!Number.isInteger(anchor?.id)) throw new Error("Öffne zuerst ein Chrome-Fenster und starte die Aufnahme erneut.");
  const active = (await chrome.tabs.query({ active: true, windowId: anchor.id }))[0];
  await publish({ captureReturnTabId: active?.id });
  // Chrome binds the picked source to this tab, so it must stay open while
  // recording. Pinned, it stays small and out of the way of the user's tabs.
  const tab = await chrome.tabs.create({ url: chrome.runtime.getURL("controls.html"), windowId: anchor.id, active: true, pinned: true });
  controlsTabId = tab.id;
  controlsHostMode = "tab";
  await chrome.storage.session.set({ controlsTabId, controlsHostMode });
  await chrome.windows.update(anchor.id, { focused: true });
}
async function restoreCaptureTab() {
  if (controlsHostMode !== "tab") return;
  const host = await chrome.tabs.get(controlsTabId).catch(() => null);
  if (!host?.active) return;
  const previous = await chrome.tabs.get(state.captureReturnTabId).catch(() => null);
  const fallback = previous?.id !== controlsTabId && previous?.windowId === host.windowId ? previous
    : (await chrome.tabs.query({ windowId: host.windowId })).find(tab => tab.id !== controlsTabId);
  if (fallback) await chrome.tabs.update(fallback.id, { active: true });
}
async function minimizeCaptureHost() {
  if (controlsWindowId !== undefined) await chrome.windows.update(controlsWindowId, { state: "minimized" }).catch(() => {});
}
async function chooseCaptureSource(options) {
  // Bind the single-use token to the persistent consumer, so closing the
  // toolbar popup cannot cancel the chooser or end the resulting recording.
  const consumer = await chrome.tabs.get(controlsTabId);
  const consumerUrl = chrome.runtime.getURL("controls.html");
  if (consumer.id !== controlsTabId || (consumer.url && consumer.url !== consumerUrl))
    throw new Error("Die Aufnahme konnte nicht vorbereitet werden. Öffne das Menü erneut.");
  // Chrome never delivers sound for a single window, so audio-only omits it.
  const offered = options.audioOnly ? ["tab", "screen"] : ["tab", "window", "screen"];
  const sources = options.regionCapture ? [options.source] : [...offered.filter(source => source === options.source), ...offered.filter(source => source !== options.source)];
  if (options.systemAudio) sources.push("audio");
  return new Promise((resolve, reject) => {
    // tabs.get omits URL without the broad tabs permission. This worker owns
    // the tab and already knows its exact extension URL.
    chrome.desktopCapture.chooseDesktopMedia(sources, { ...consumer, url: consumerUrl }, (streamId, selected = {}) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve({ streamId, canRequestAudioTrack: selected.canRequestAudioTrack === true });
    });
  });
}
// Chrome's share dialog opened by the capture frame is the only one that
// pre-ticks "Also share system audio". The worker's chooser stays as fallback.
async function pickCaptureSource(options) {
  const picked = await engine("SELECT_SOURCE", { options, hosted: true });
  if (picked.cancelled) return { cancelled: true };
  if (!picked.fallback) { await publish({ chosenTabId: picked.chosenTabId ?? null }); return { prepared: true }; }
  if (!chrome.desktopCapture) {
    // Firefox has no chooser of its own for extensions and opens its share
    // dialog only from a click in the page. The recorder tab shows that button.
    await publish({ status: 'idle', captureSetup: true, pendingCaptureOptions: options, controlsHidden: false, sourceReady: false, popupHidden: false });
    await setPopupEnabled(true);
    return { setup: true };
  }
  await publish({ status: 'selecting', sourceMode: options.source, sourceReady: false, error: '', notice: '', chosenTabId: "unknown" });
  const chosen = await chooseCaptureSource(options);
  return chosen.streamId ? chosen : { cancelled: true };
}
// Shows the blocking "sound is missing" question and resolves with the answer
// { choice, dontShowAgain }: "retry" (choose the source again), "continue" or "cancel".
// "silent": an audio-only recording would have no sound at all and cannot start.
// "optional": the message about the source sound may be switched off for good.
// "microphoneOff": the microphone was switched off, so the video would be silent.
async function confirmMissingAudio(missing, sourceMode, { silent = false, optional = false, microphoneOff = false } = {}) {
  const token = crypto.randomUUID();
  const query = new URLSearchParams({ token, missing: missing.join(","), source: sourceMode || "", ...(silent ? { silent: "1" } : {}), ...(optional ? { optional: "1" } : {}), ...(microphoneOff ? { microphoneOff: "1" } : {}) });
  const window = await chrome.windows.create({ url: `${AUDIO_WARNING_URL}?${query}`, type: "popup", width: 480, height: 560, focused: true });
  // Chrome suspends an idle worker after about 30 seconds, which would lose
  // this question. Any extension call keeps it alive while the user decides.
  const alive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20000);
  let expiry;
  const question = { token, windowId: window.id, optional, dontShowAgain: false };
  const choice = await new Promise(resolve => {
    audioWarning = Object.assign(question, { resolve });
    expiry = setTimeout(() => resolve("cancel"), 10 * 60000);
  }).finally(() => { clearInterval(alive); clearTimeout(expiry); });
  audioWarning = null;
  await chrome.windows.remove(window.id).catch(() => {});
  return { choice: silent && choice === "continue" ? "cancel" : choice, dontShowAgain: question.dontShowAgain };
}
// A restarted worker has lost a start that was still choosing or asking about
// missing sound: that flow only lived in the old worker. Its question window
// is closed and the prepared source released, so the menu works again.
let recoveringWarning;
function recoverOrphanedWarning({ fresh = false } = {}) {
  recoveringWarning ||= (async () => {
    if (audioWarning || queuedPopupStart || operation) return;
    const orphans = (await chrome.runtime.getContexts({ contextTypes: ["TAB"] }).catch(() => []))
      .filter(context => context.documentUrl?.startsWith(AUDIO_WARNING_URL));
    // Between the chosen source and the start (or the crop preview) only the
    // worker carries the start. Choosing a source or a crop area continues on
    // its own and must not be cancelled.
    const lostStart = fresh && state.workerHeldStart === true && state.status === "preparing";
    if (!orphans.length && !lostStart) return;
    for (const context of orphans) if (Number.isInteger(context.windowId)) await chrome.windows.remove(context.windowId).catch(() => {});
    await engine("STOP").catch(() => {});
    await restoreCaptureTab().catch(() => {});
    await publish({ status: "idle", sourceReady: false, popupHidden: false, workerHeldStart: false, notice: "Auswahl abgebrochen. Du kannst die Aufnahme erneut starten." });
    await setPopupEnabled(true);
  })().finally(() => { recoveringWarning = null; });
  return recoveringWarning;
}
// On unless the user switched it off, on the options page or in the banner.
async function meetingDetectionEnabled() {
  // A meeting is recorded as its tab with sound, which Firefox cannot share.
  if (!chrome.tabCapture) return false;
  return (await chrome.storage.local.get("meetingDetection")).meetingDetection !== false;
}
// The page script cannot load the translations, so the worker sends the words.
const MEETING_TEXT = {
  title: "Diese Besprechung aufnehmen?", body: "OwnScreen hat eine Besprechung erkannt.", audio: "Nur Ton", video: "Bildschirm und Ton", later: "Nicht jetzt",
  more: "Weitere Optionen", never: "Nicht mehr erinnern", neverHint: "Du kannst das jederzeit in den OwnScreen-Einstellungen unter „Besprechungen“ wieder einschalten.",
  hint: "Wähle im nächsten Chrome-Dialog diesen Tab und lasse „Tab-Audio ebenfalls teilen“ eingeschaltet. Am besten mit Kopfhörern: Mit Lautsprechern kann etwas Echo bleiben.",
};
// Called on install, update and browser start, so the meeting sites are
// watched without the options page ever being opened.
async function updateMeetingDetection() {
  const ids = ["ownscreen-meeting-probe", "ownscreen-meeting-prompt"];
  await chrome.scripting.unregisterContentScripts({ ids }).catch(() => {});
  if (!(await meetingDetectionEnabled())) return;
  await chrome.scripting.registerContentScripts([
    { id: ids[0], js: ["meeting-probe.js"], matches: MEETING_ORIGINS, runAt: "document_start", world: "MAIN" },
    { id: ids[1], js: ["meeting-prompt.js"], matches: MEETING_ORIGINS, runAt: "document_start" },
  ]);
}
// Meeting tabs open before an install or update never got the scripts. The
// question script alone is enough there: it recognises the room by address.
async function askInOpenMeetingTabs() {
  if (!(await meetingDetectionEnabled())) return;
  for (const tab of await chrome.tabs.query({ url: MEETING_ORIGINS }))
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["meeting-prompt.js"] }).catch(() => {});
}
async function meetingMessage(message, sender) {
  if (sender.id !== chrome.runtime.id || !Number.isInteger(sender.tab?.id) || (sender.frameId ?? 0) !== 0 || !isMeetingUrl(sender.url) ||
      !(await meetingDetectionEnabled())) throw new Error("Meeting detection is not enabled for this page");
  const busy = state.status !== "idle" && state.status !== "error";
  if (message.type === "MEETING_DETECTED") {
    const language = await uiLanguage();
    const text = Object.fromEntries(Object.entries(MEETING_TEXT).map(([key, value]) => [key, translateText(value, language)]));
    return { prompt: !busy && !queuedPopupStart && !operation, text };
  }
  // Same key as the options checkbox, so the settings show it as off.
  if (message.type === "MEETING_NEVER_REMIND") {
    await chrome.storage.local.set({ meetingDetection: false });
    await updateMeetingDetection();
    return {};
  }
  // A click in the page cannot open the meeting's sound without Chrome's share
  // dialog. For audio only, a window first explains why the dialog comes.
  if (message.audioOnly === true && (await chrome.storage.local.get("audioOnlyInfo")).audioOnlyInfo !== false) return showAudioOnlyInfo(sender.tab);
  return startMeetingRecording(sender.tab, message.audioOnly === true);
}
// Checked before the target or a preference changes, so a meeting click never
// touches a recording that is already running.
function startBusy() {
  return Boolean(queuedPopupStart || operation || openingMenu || openingBar || ["selecting", "preparing", "recording", "paused", "stopping"].includes(state.status));
}
const BUSY_TEXT = "Beende zuerst die laufende Aufnahme.";
async function startMeetingRecording(tab, audioOnly) {
  if (startBusy()) throw new Error(BUSY_TEXT);
  const stored = (await chrome.storage.local.get("captureSettings")).captureSettings || {};
  await rememberTarget(tab, { normalWindowId: tab.windowId, captureReturnTabId: tab.id });
  // The forced source sound must not replace the saved tab-region choice.
  return startFromPopup({ ...stored, source: "tab", audioOnly, microphone: true, systemAudio: true, tabRegionAudio: tabRegionAudioOf(stored),
    regionCapture: false, camera: false, name: `Besprechung ${new Date().toLocaleDateString("de-DE")}` }, { savedAudioOnly: stored.audioOnly === true });
}
// Clicks in two meeting tabs at once must not both create a window.
let showingAudioOnlyInfo = Promise.resolve();
function showAudioOnlyInfo(tab) {
  const shown = showingAudioOnlyInfo.then(() => openAudioOnlyInfo(tab));
  showingAudioOnlyInfo = shown.catch(() => {});
  return shown;
}
// Kept in the session store, so a worker restarted while the user reads still
// knows the meeting tab the answer belongs to.
async function openAudioOnlyInfo(tab) {
  // One question at a time: a second click shows the open window again.
  const { audioOnlyInfo: open } = await chrome.storage.session.get("audioOnlyInfo");
  if (open && await chrome.windows.update(open.windowId, { focused: true }).then(() => true, () => false)) return {};
  const token = crypto.randomUUID();
  const window = await chrome.windows.create({ url: `${AUDIO_ONLY_INFO_URL}?token=${token}`, type: "popup", width: 460, height: 560, focused: true });
  await chrome.storage.session.set({ audioOnlyInfo: { token, tabId: tab.id, windowId: window.id } });
  return {};
}
async function answerAudioOnlyInfo(message, sender) {
  const { audioOnlyInfo: pending } = await chrome.storage.session.get("audioOnlyInfo");
  if (sender.url?.split("?")[0] !== AUDIO_ONLY_INFO_URL || (sender.frameId ?? 0) !== 0 || !pending || pending.token !== message.token)
    throw new Error("Invalid audio-only answer");
  // The window stays open and says why, so it can still be used afterwards.
  let tab;
  if (message.choice === "continue") {
    if (startBusy()) throw new Error(BUSY_TEXT);
    tab = await chrome.tabs.get(pending.tabId).catch(() => null);
    if (!tab || !isMeetingUrl(tab.url) || !(await meetingDetectionEnabled())) throw new Error("Die Besprechung ist nicht mehr geöffnet.");
  }
  await chrome.storage.session.remove(["audioOnlyInfo"]);
  await chrome.windows.remove(pending.windowId).catch(() => {});
  // Cancel never switches the explanation off.
  if (!tab) return {};
  if (message.dontShowAgain === true) await chrome.storage.local.set({ audioOnlyInfo: false });
  return startMeetingRecording(tab, true);
}
// Opened from the icon or a shortcut, Chrome lets OwnScreen take the sound of
// the meeting tab directly. Anywhere else, or when Chrome refuses, the user
// chooses in Chrome's dialog as before.
async function meetingTabStream(options) {
  if (!options.audioOnly || !Number.isInteger(state.targetTabId) || !isMeetingUrl(state.targetUrl)) return null;
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: state.targetTabId, consumerTabId: controlsTabId });
    return { streamId, tabStream: true, canRequestAudioTrack: true };
  } catch { return null; }
}
// invoked: started from the icon or a shortcut, which lets Chrome hand over a
// meeting tab without its dialog. savedAudioOnly: the "Nur Ton" choice to keep
// saved when this start's own choice must not carry over to later recordings
// (the meeting question).
async function startFromPopup(input = {}, { invoked = false, savedAudioOnly } = {}) {
  let echoCancellation = false;
  if (queuedPopupStart || operation || openingMenu || openingBar) throw new Error("Eine Aufnahme wird bereits vorbereitet.");
  queuedPopupStart = true; beginStep();
  try {
    if (finishingCapture) await finishingCapture;
    await syncState();
    if (["selecting", "preparing", "recording", "paused", "stopping"].includes(state.status)) throw new Error("Stop the current recording first");
    if (!['tab', 'window', 'screen', 'camera'].includes(input.source)) throw new Error("Wähle zuerst eine Aufnahmequelle aus.");
    // A new start: an earlier cancel no longer counts, also for the idle states before the picker.
    if (state.startAbandoned) await publish({ startAbandoned: false });
    // Meeting banner and shortcut skip the popup's Start check; never record
    // into an online storage without a folder.
    if (CLOUD_DESTINATIONS.includes(input.saveDestination)) {
      try { await cloud().requireFolder(input.saveDestination); }
      catch (error) {
        await normalTab(chrome.runtime.getURL(`options.html#cloudFolder-${input.saveDestination}`)).catch(() => {});
        throw error;
      }
    }
    // Read for every start, never taken from old capture settings.
    echoCancellation = echoCancellationEnabled(await chrome.storage.local.get(ECHO_CANCELLATION_KEY));
  } catch (error) { queuedPopupStart = false; throw error; }
  setTimeout(() => {
    (async () => {
      let beginning = false;
      try {
        const options = normalizeOptions(input);
        options.region = null;
        options.echoCancellation = echoCancellation;
        const tabRegion = options.source === "tab" && options.regionCapture;
        // The region belongs to this tab, even if a shortcut changes the target meanwhile.
        let regionTabId = null;
        if (tabRegion) {
          const tab = await targetTab();
          regionTabId = tab.id;
          // The menu stays open, so the user sees why a protected page fails.
          if (!await injectPageScript(tab.id)) throw new Error("Chrome schützt diese Seite. Öffne eine normale Webseite und versuche es erneut.");
          await hidePopupSurfaces();
          await chrome.tabs.update(tab.id, { active: true });
          await chrome.windows.update(tab.windowId, { focused: true });
          options.region = await selectPageRegion(tab.id);
          if (!options.region) {
            await publish({ status: 'idle', popupHidden: false, notice: 'Bereichsauswahl abgebrochen.' });
            await setPopupEnabled(true); return;
          }
          await publish({ regionTabId: tab.id });
          await pageCall(tab.id, "watchRegion");
        }
        await closeFloatingBar();
        await chrome.storage.local.set({ captureSettings: savedAudioOnly === undefined ? options : { ...options, audioOnly: savedAudioOnly } });
        await publish({ status: 'selecting', engineContext: 'controls', captureSetup: false, pendingCaptureOptions: null,
          settings: options, sourceMode: options.source, sourceReady: false, recordingId: null,
          hostOnly: true, controlsHidden: true, popupHidden: true, error: '', notice: '',
          controlBarEnabled: options.controlBar !== false, regionTabId, regionInvalid: false, choosingRegion: false });
        await hidePopupSurfaces();
        await ensureCaptureHost({ hidden: true });
        // Only the first try: choosing again after missing sound opens Chrome's dialog.
        let direct = invoked && chrome.tabCapture ? await meetingTabStream(options) : null;
        for (;;) {
          const selected = options.source === 'camera' ? { cameraOnly: true }
            : direct ? direct
            : tabRegion ? { streamId: await chrome.tabCapture.getMediaStreamId({ targetTabId: state.regionTabId, consumerTabId: controlsTabId }), tabStream: true, canRequestAudioTrack: options.systemAudio }
            : await pickCaptureSource(options);
          const directTry = selected === direct;
          direct = null;
          if (selected.setup) return;
          if (selected.cancelled) { await abandonStart(); return; }
          await publish({ workerHeldStart: true });
          if (!selected.prepared) {
            try { await engine('PREPARE', { options, ...selected }); }
            catch (error) {
              // The meeting tab could not be opened directly: the user chooses in Chrome's dialog.
              if (!directTry) throw error;
              await engine("STOP").catch(() => {});
              await publish({ status: 'selecting', sourceMode: options.source, sourceReady: false, error: '', notice: '' });
              continue;
            }
          }
          const next = await confirmSourceAudio(options);
          if (next === "ready") break;
          if (next === "cancel") { await abandonStart(); return; }
          await publish({ status: 'selecting', sourceMode: options.source, sourceReady: false, error: '', notice: '' });
        }
        if (tabRegion) {
          const current = await pageCall(state.regionTabId, "metrics");
          if (current.width !== options.region.viewportWidth || current.height !== options.region.viewportHeight)
            throw new Error("Die Seitengröße wurde geändert. Wähle den Aufnahmebereich erneut.");
        } else if (options.regionCapture) {
          await showRegionSelection();
          return;
        }
        beginning = true;
        await startRecording({}, { anchored: true });
      } catch (error) {
        // BEGIN owns its stop acknowledgment and visibility barriers. An
        // uncertain recorder must keep those barriers until STOP is confirmed.
        if (beginning) await publish({ error: error.message });
        else {
          if (state.engineContext === "controls" && state.status === "preparing") await engine("STOP").catch(() => {});
          await clearRecordingAnnotations();
          await restoreCaptureTab();
          await publish({ status: 'error', captureSetup: false, sourceReady: false, error: error.message, popupHidden: false });
          await setPopupEnabled(true);
        }
      } finally {
        queuedPopupStart = false;
        if (state.workerHeldStart) await publish({ workerHeldStart: false }).catch(() => {});
      }
    })().catch(error => publish({ error: error.message }));
  }, 0);
  return { accepted: true, state };
}
async function abandonStart() {
  await restoreCaptureTab();
  // startAbandoned tells pages that follow a start (the welcome page) that this idle ends it.
  await publish({ status: 'idle', captureSetup: false, sourceReady: false, popupHidden: false, startAbandoned: true,
    notice: 'Auswahl abgebrochen. Du kannst die Aufnahme erneut starten.' });
  await setPopupEnabled(true);
}
// Never start silently without a sound the user asked for. A switched-off
// message only skips the source sound while the microphone really records:
// a silent video is always asked about. Resolves "ready", "retry" (choose
// the source again) or "cancel"; the latter two release the source.
async function confirmSourceAudio(options) {
  const detected = missingAudio(options, state);
  const missing = detected.filter(kind => kind !== "source" || options.sourceAudioWarning !== false || options.audioOnly
    || options.microphone === false || detected.includes("microphone"));
  if (!missing.length) return "ready";
  const { choice, dontShowAgain } = await confirmMissingAudio(missing, state.sourceMode, {
    silent: options.audioOnly && missing.includes("source") && (!options.microphone || missing.includes("microphone")),
    optional: missing.length === 1 && missing[0] === "source" && !options.audioOnly && options.microphone !== false,
    microphoneOff: options.microphone === false });
  // The opt-out applies at once, also to a source chosen again now.
  // It is saved here, after the answer, so a closed window saves nothing.
  if (dontShowAgain && choice !== "cancel") {
    options.sourceAudioWarning = false;
    try {
      const stored = await chrome.storage.local.get("captureSettings");
      await chrome.storage.local.set({ captureSettings: { ...stored.captureSettings, sourceAudioWarning: false } });
    } catch {}
  }
  if (choice === "continue") return "ready";
  await engine("STOP").catch(() => {});
  return choice === "retry" ? "retry" : "cancel";
}
// Firefox: the click in the recorder tab has shared the source. The start
// goes on as after Chrome's chooser: the sound check, then crop or record.
async function continueSharedStart() {
  if (queuedPopupStart || operation || openingMenu) throw new Error("Eine Aufnahme wird bereits vorbereitet.");
  queuedPopupStart = true; beginStep();
  let options;
  try {
    const prepared = (await engine("GET_STATE")).state;
    options = normalizeOptions({ ...state.pendingCaptureOptions, ...prepared?.settings });
    await publish({ captureSetup: false, workerHeldStart: true, controlsHidden: true });
    const next = await confirmSourceAudio(options);
    if (next === "cancel") { await abandonStart(); return { state }; }
    if (next === "retry") {
      await publish({ status: 'idle', captureSetup: true, pendingCaptureOptions: options, controlsHidden: false, sourceReady: false });
      return { state };
    }
    if (options.regionCapture) { await showRegionSelection(); return { state }; }
  } catch (error) {
    if (state.status === "preparing") await engine("STOP").catch(() => {});
    await restoreCaptureTab();
    await publish({ status: 'error', sourceReady: false, error: error.message, popupHidden: false });
    await setPopupEnabled(true);
    throw error;
  } finally {
    queuedPopupStart = false;
    if (state.workerHeldStart) await publish({ workerHeldStart: false }).catch(() => {});
  }
  return startRecording({}, { anchored: true });
}
async function showRegionSelection() {
  await restoreCaptureTab();
  await engine("PREVIEW_REGION");
  if (state.status !== "preparing" || !state.sourceReady) throw new Error("Die Freigabe ist beendet. Wähle die Quelle erneut.");
  // The crop selector carries the start from here; until it is shown, a
  // restarted worker must still release the source.
  await publish({ choosingRegion: true, controlsHidden: false, workerHeldStart: false });
  await focusControls();
}
async function showControls() {
  await syncState();
  if (state.status === "recording" && !["tab", "camera"].includes(state.sourceMode)) await engine("PAUSE");
  if (["selecting", "preparing"].includes(state.status) && !["tab", "camera"].includes(state.sourceMode)) throw new Error("Wähle zuerst die Aufnahmequelle aus.");
  await publish({ controlsHidden: false });
  await focusControls();
}
async function hideControls() {
  await publish({ controlsHidden: true });
  await restoreCaptureTab();
  if (controlsWindowId === undefined && controlsHostMode !== "tab") return;
  try {
    if (controlsHostMode === "tab") {
      const tab = await chrome.tabs.get(controlsTabId);
      if (tab.active) throw new Error("Wechsle zuerst zum gewünschten Chrome-Tab und starte die Aufnahme erneut.");
    } else await chrome.windows.get(controlsWindowId);
  }
  catch (error) {
    if (controlsHostMode === "tab") throw error;
    controlsWindowId = undefined; controlsTabId = undefined; return;
  }
  let timer, hidden;
  try {
    hidden = await Promise.race([
      chrome.runtime.sendMessage({ target: "controls", type: "HIDE_FOR_CAPTURE" }),
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error("The controls did not hide. Recording stayed paused.")), 3000); }),
    ]);
  } finally { clearTimeout(timer); }
  if (!hidden?.ok) throw new Error("The controls did not confirm they were hidden. Recording stayed paused.");
  if (controlsHostMode !== "tab") await chrome.windows.update(controlsWindowId, { state: "minimized" });
  await delay(200);
}
async function showRecordingCountdown(token, seconds) {
  if (!operation || state.status !== "preparing" || !(seconds > 0 && COUNTDOWN_SECONDS.includes(seconds)) ||
      state.settings?.countdown !== seconds || typeof token !== "string" || !token || recordingCountdown) return {};
  const phase = { token };
  recordingCountdown = phase;
  phase.presented = (async () => {
    const anchor = await normalWindow().catch(() => null);
    if (recordingCountdown !== phase) return 0;
    // Chrome cannot draw outside its own pages without a framed window, so
    // the big digits go into the page the user is looking at, for every source.
    const tabId = state.regionTabId ?? (anchor && (await chrome.tabs.query({ active: true, windowId: anchor.id }))[0]?.id);
    if (recordingCountdown !== phase) return 0;
    if (Number.isInteger(tabId) && tabId !== controlsTabId) {
      phase.tabId = tabId;
      const [displayed] = await chrome.scripting.executeScript({ target: { tabId }, func: renderRecordingCountdown, args: [{ token, seconds }] }).catch(() => []);
      if (Number.isFinite(displayed?.result) && displayed.result > Date.now()) return displayed.result;
    }
    if (recordingCountdown !== phase) return 0;
    // A page that accepts no script: count down on the toolbar symbol instead.
    const until = Date.now() + seconds * 1000;
    const show = () => chrome.action.setBadgeText({ text: String(Math.max(1, Math.ceil((until - Date.now()) / 1000))) }).catch(() => {});
    await show();
    phase.badgeTimer = setInterval(show, 200);
    return until;
  })();
  return { until: await phase.presented.catch(() => 0) };
}
async function hideRecordingCountdown(token) {
  const phase = recordingCountdown;
  if (!phase || phase.token !== token) return;
  recordingCountdown = null;
  await phase.presented.catch(() => {});
  if (Number.isInteger(phase.tabId)) {
    await chrome.scripting.executeScript({ target: { tabId: phase.tabId }, func: removeRecordingCountdown, args: [token] }).catch(() => {});
  }
  if (phase.badgeTimer) { clearInterval(phase.badgeTimer); await publish({}); }
}
async function startRecording(input = {}, { anchored = false } = {}) {
  if (operation || openingMenu) throw new Error("A capture operation is already in progress");
  operation = true; beginStep();
  let attempted = false;
  try {
    if (finishingCapture) await finishingCapture;
    if (openingBar) await openingBar;
    if (creatingBar) await creatingBar;
    await syncState();
    const prepared = await engine('GET_STATE');
    if (prepared.state?.status !== 'preparing' || prepared.state.sourceReady !== true) throw new Error("Öffne zuerst die Chrome-Freigabe im Aufnahmefenster.");
    const options = normalizeOptions(prepared.state.settings || input);
    if (options.regionCapture && !options.region) throw new Error("Wähle zuerst einen Aufnahmebereich.");
    const sourceMode = ['tab', 'window', 'screen', 'camera'].includes(prepared.state.sourceMode) ? prepared.state.sourceMode : 'screen';
    attempted = true;
    await publish({ ...mediaState(prepared.state), sourceMode, captureSetup: false, folderSaveError: null,
      pendingCaptureOptions: null, engineContext: 'controls', hostOnly: true, choosingRegion: false,
      controlBarEnabled: options.controlBar !== false, recordedTabId: null });
    // The bar must never be drawn into a recorded tab, so find out which one
    // it is before the countdown. Without certainty no tab gets it by itself.
    // A sound-only recording has no picture, so the bar may sit in that tab.
    if (sourceMode === 'tab' && !options.audioOnly) await publish({ recordedTabId: state.regionTabId ?? (Number.isInteger(state.chosenTabId) ? state.chosenTabId : "unknown") });
    await hidePopupSurfaces();
    await hideControls();
    await engine('BEGIN');
    if (terminalStates.includes(state.status)) {
      await completeRecording(state.recordingId);
      return { state };
    }
    // The icon opens the recording menu for every source; it never pauses.
    await publish({ popupHidden: false }); await bringMenuBackEarly();
    await pauseIfControllerFocused();
    await showFloatingBar();
    return { state };
  } catch (error) {
    if (attempted) {
      // Absence of an offscreen helper says nothing about a recorder hosted in
      // the controls frame. An uncertain BEGIN still needs a STOP acknowledgment.
      let safe = state.engineContext !== "controls" && !(await offscreenExists());
      if (!safe) {
        try { const result = await engine("STOP"); safe = ["idle", "error"].includes(result.state?.status); }
        catch { /* Keep the controls hidden if stopping cannot be confirmed. */ }
      }
      await publish(safe ? { status: "error", error: error.message, startedAt: 0, controlsHidden: false } : { error: error.message });
      if (safe && anchored) {
        await minimizeCaptureHost(); await publish({ popupHidden: false }); await setPopupEnabled(true);
      } else if (safe) { await setPopupEnabled(true); await focusControls(); }
    }
    throw error;
  } finally { operation = false; }
}
async function pauseRecording({ anchored = false } = {}) {
  if (operation || queuedPopupStart || openingMenu || openingBar) throw new Error("Finish the current capture operation first");
  operation = true; beginStep();
  try {
    const result = await engine("PAUSE");
    await publish({ controlsHidden: false });
    if (anchored) { await publish({ popupHidden: false }); await bringMenuBackEarly(); }
    else await focusControls();
    await showFloatingBar();
    return { ...result, state };
  } finally { operation = false; }
}
async function stopRecording({ discard = false, name = "" } = {}) {
  if (operation || queuedPopupStart) throw new Error("Finish the current capture operation first");
  operation = true; beginStep();
  stopStep = step;
  try {
    // Marked before any wait, so an auto-stop meanwhile deletes it too, and
    // kept in the stored state, so a restarted worker still deletes it.
    // A plain stop saves, even after an earlier discard failed.
    const marked = discard ? state.recordingId : null;
    if (discard || state.discardRecordingId) await publish({ discardRecordingId: marked });
    let result, stopSent = false;
    try {
      if (openingBar) await openingBar;
      if (openingMenu) await openingMenu;
      if (creatingBar) await creatingBar;
      // The name asked for at Stop is stored before the recording is saved, so
      // a folder or online copy carries it too. A blank answer keeps the old one.
      if (!discard && String(name ?? "").trim() && state.recordingId) await renameRecording(ExtensionStore, state.recordingId, name);
      stopSent = true;
      result = await engine("STOP");
    } catch (error) {
      // Once STOP went out, or the recording already finished, the user's
      // choice stands: whatever ends this recording deletes it.
      if (discard && !stopSent && !completedRecordings.has(marked)) await publish({ discardRecordingId: null });
      throw error;
    }
    if (result.recording?.id) await completeRecording(result.recording.id);
    else {
      await closeFloatingBar();
      if (state.hostOnly) { await minimizeCaptureHost(); await publish({ popupHidden: false }); await bringMenuBackEarly(); }
    }
    return { ...result, state };
  } finally { operation = false; stopStep = null; }
}
async function pauseIfControllerFocused() {
  // The capture tab shows its own recording status; visiting it never pauses.
  if (["tab", "camera"].includes(state.sourceMode) || controlsHostMode === "tab") return;
  if (controlsWindowId === undefined) return;
  const window = await chrome.windows.get(controlsWindowId).catch(() => null);
  if (window?.focused && window.state !== "minimized") {
    await engine("PAUSE");
    await publish({ controlsHidden: false });
    await focusControls();
  }
}
async function resumeRecording({ anchored = false } = {}) {
  if (operation || queuedPopupStart || openingMenu) throw new Error("A recording operation is still in progress");
  operation = true; beginStep();
  let attempted = false, reopen = false, failure;
  try {
    // A concurrent pause/show request must finish creating its native window
    // before the full-screen hide/destroy barrier decides there is no bar.
    if (openingBar) await openingBar;
    if (creatingBar) await creatingBar;
    await syncState();
    if (state.status !== "paused") throw new Error("Recording is not paused");
    if (state.regionInvalid) throw new Error("Die Seitengröße wurde geändert. Beende diese Aufnahme und wähle den Bereich erneut.");
    attempted = true;
    if (anchored) {
      await hideControls();
    } else if (!["tab", "camera"].includes(state.sourceMode)) await hideControls();
    await engine("RESUME");
    await pauseIfControllerFocused();
    await showFloatingBar();
    return { state };
  } catch (error) {
    if (!attempted) throw error;
    // Even a missing resume acknowledgment must not reveal controls while a
    // recorder may already be running. Confirm PAUSE, or STOP, before restoring.
    let safe = false;
    try { const result = await engine("PAUSE"); safe = result.state?.status === "paused"; }
    catch {
      try { const result = await engine("STOP"); safe = ["idle", "error"].includes(result.state?.status); }
      catch { /* No acknowledgment: leave the controller hidden. */ }
    }
    await publish({ error: error.message, ...(safe ? { controlsHidden: false } : {}) });
    if (safe && anchored) { await publish({ popupHidden: false }); await setPopupEnabled(true); reopen = true; }
    else if (safe) { await setPopupEnabled(true); await focusControls(); }
    failure = error;
  } finally { operation = false; }
  if (reopen) await openAnchoredMenu().catch(() => {});
  throw failure;
}
async function openEditor(id, tool, { finished = false } = {}) {
  const url = new URL(chrome.runtime.getURL("editor.html")); url.searchParams.set("id", id);
  if (tool) url.searchParams.set("tool", tool);
  recordingOpening(id);
  // Marks a recording that just ended, so the editor may ask for a GitHub star.
  if (finished) url.searchParams.set("finished", "1");
  return withLibraryRead(() => normalTab(url.href));
}
async function completeRecording(recordingId, published) {
  const inStep = cleanupStep();
  if (!recordingId || recordingId !== state.recordingId || !terminalStates.includes(state.status)) return;
  if (completedRecordings.has(recordingId)) return finishingCapture;
  completedRecordings.add(recordingId);
  if (completedRecordings.size > 50) completedRecordings.delete(completedRecordings.values().next().value);
  return finishCaptureUI(recordingId, published, inStep);
}
// The exported bytes: the same as the normal download, including the WebM duration header.
async function exportBlob(recording) {
  const recorded = await ExtensionStore.blob(recording.id).catch(() => { throw new Error("Die Aufnahme konnte nicht aus dem Browser-Backup gelesen werden."); });
  return finalizeWebm(recorded, recording.durationMs);
}
let cloudStorage;
const cloud = () => (cloudStorage ||= createCloudStorage());
// Collections on "Meine Aufnahmen": edits and moves from all tabs, one after another.
let collectionStore;
const collections = () => (collectionStore ||= createCollectionStore({ records: ExtensionStore }));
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
// options: expiresAt and blockDownload, where the account supports them.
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
    if (state.folderSaveError?.recordingId === recording.id) await publish({ folderSaveError: null });
    return { filename };
  })().finally(() => folderWrites.delete(recording.id));
  folderWrites.set(recording.id, saving);
  return saving;
}
function finishCaptureUI(recordingId, published, inStep = null) {
  // Reserve all native-window work before yielding. A new recording waits for
  // the previous editor/cleanup rather than allowing it to surface after BEGIN.
  const previous = finishingCapture;
  const job = (async () => {
    if (previous) await previous;
    if (published) await published;
    await clearRecordingAnnotations();
    if (state.choosingRegion) await restoreCaptureTab();
    await publish({ controlsHidden: Boolean(state.hostOnly), popupHidden: false, choosingRegion: false });
    await closeFloatingBar();
    if (state.hostOnly) { await minimizeCaptureHost(); await bringMenuBackEarly(inStep); }
    if (!recordingId) return;
    if (state.discardRecordingId === recordingId) {
      await forgetRecordingLinks([recordingId]).catch(() => {});
      await ExtensionStore.remove(recordingId);
      await publish({ discardRecordingId: null, lastRecordingResult: null, notice: "Aufnahme verworfen." });
      return;
    }
    const recording = await ExtensionStore.get(recordingId);
    if (!recording?.bytes) {
      await publish({ status: "error", error: state.error || "Chrome hat kein Video geliefert. Starte die Aufnahme erneut und warte, bis REC am Recorder-Symbol erscheint." });
      return;
    }
    const finished = isFinishedVideo(recording) && state.status !== "error";
    await publish({ lastRecordingResult: {
      id: recordingId, createdAt: recording.createdAt,
      message: finished
        ? "Video als Browser-Backup gespeichert." : "Aufnahme unterbrochen. Der gespeicherte Teil liegt unter „Aufnahmen in Chrome“.",
    } });
    if (finished) {
      if (recording.saveDestination === "folder") {
        menuWaitOver(inStep);
        try {
          const { filename } = await saveVideoToFolder(recording);
          await publish({ lastRecordingResult: { id: recordingId, createdAt: recording.createdAt, message: `Im Aufnahmeordner gespeichert: ${filename}` } });
        }
        catch (error) {
          await publish({ folderSaveError: { recordingId, message: `Speichern im Ordner fehlgeschlagen. ${error.message} Unter „Aufnahmen in Chrome“ kannst du es erneut versuchen.` } });
        }
      } else if (CLOUD_DESTINATIONS.includes(recording.saveDestination)) {
        // The editor opens right away and joins this upload to offer the share link.
        const name = CLOUD_PROVIDERS[recording.saveDestination].name;
        saveToCloud(recordingId, recording.saveDestination)
          .then(() => publish({ lastRecordingResult: { id: recordingId, createdAt: recording.createdAt, message: `In ${name} gespeichert.` } }))
          .catch(error => publish({ folderSaveError: { recordingId, message: `Speichern in ${name} fehlgeschlagen. ${error.message} Im Editor kannst du es erneut versuchen.` } }));
      } else if (APP_ORIGIN && recording.kind === "video" && recording.saveDestination !== "local") {
        menuWaitOver(inStep);
        // The handoff counts only while its web app tab is open and in front; otherwise the editor opens.
        try { await showTab((await handoff(recordingId)).tabId); return; }
        catch {
          await publish({ notice: "Das Video ist als Browser-Backup gespeichert. Öffne es erneut, um es online zu speichern." });
        }
      }
    }
    await openEditor(recordingId, undefined, { finished }).catch(() => {});
  })().then(async () => {
    if (recordingId) await publish({ lastFinishedRecordingId: recordingId });
  }).finally(() => { if (finishingCapture === job) finishingCapture = null; });
  finishingCapture = job;
  return job;
}
// Brings an open tab and its window to the front; throws when the tab was closed.
async function showTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}
async function normalTab(url) {
  let windowId;
  try { const tab = await chrome.tabs.get(state.targetTabId); windowId = tab.windowId; } catch { /* use another browser window */ }
  if (windowId === controlsWindowId) windowId = undefined;
  if (windowId === undefined) {
    const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
    windowId = windows.find(window => window.focused)?.id ?? windows[0]?.id;
  }
  if (windowId === undefined) {
    const window = await chrome.windows.create({ url, type: "normal", focused: true });
    return window.tabs[0];
  }
  return chrome.tabs.create({ windowId, url, active: true });
}
const TAB_CHANGED = "Der aktive Tab hat gewechselt. Der Screenshot wurde abgebrochen, damit keine andere Seite aufgenommen wird.";
const PAGE_CHANGED = "Die Seite hat sich während des Screenshots geändert. Versuche es erneut.";
async function targetTab(tabId = state.targetTabId, url = "") {
  if (!Number.isInteger(tabId)) throw new Error("Öffne OwnScreen auf der Webseite, von der du einen Screenshot möchtest.");
  const tab = await chrome.tabs.get(tabId);
  if (!VISIBLE_CAPTURE_URL.test(tab.url || "")) throw new Error("Chrome schützt diese Seite. Öffne eine normale Webseite und versuche es erneut.");
  if (url && tab.url !== url) throw new Error(PAGE_CHANGED);
  return tab;
}
async function pageCall(tabId, method, argument = null) {
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: (method, argument) => globalThis.__sternbergPageCapture[method](argument), args: [method, argument] });
  return result.result;
}
async function uiLanguage() {
  const { captureDeskLanguage } = await chrome.storage.local.get("captureDeskLanguage");
  const language = (captureDeskLanguage && captureDeskLanguage !== "auto"
    ? captureDeskLanguage : chrome.i18n?.getUILanguage() || "de").split(/[-_]/)[0];
  return ["de", "en", "fr", "es"].includes(language) ? language : "en";
}
async function selectPageRegion(tabId) {
  const hint = translateText("Bereich mit der Maus aufziehen · Esc zum Abbrechen", await uiLanguage());
  return pageCall(tabId, "selectRegion", hint);
}
// captureVisibleTab takes whatever the window shows at that moment, so the
// tab and its page are checked right before and after. A tab switch that is
// undone before the second check is only seen in the count of activations. On a page that allows
// scripts the document ID shows a reload or a new page, even at the same URL;
// full page tiles rely on it alone, as pages may change their URL while
// scrolling. Pages that refuse scripts are compared by URL.
async function assertCaptureTarget(tab, samePage, documentId) {
  const active = (await chrome.tabs.query({ active: true, windowId: tab.windowId }))[0];
  if (active?.id !== tab.id) throw new Error(TAB_CHANGED);
  if (samePage && active.url !== tab.url) throw new Error(PAGE_CHANGED);
  if (documentId !== undefined && await pageDocument(tab.id).catch(() => null) !== documentId) throw new Error(PAGE_CHANGED);
}
const tabActivations = new Map();
async function captureTabImage(tab, { samePage = false, documentId } = {}) {
  const activations = tabActivations.get(tab.windowId) || 0;
  await assertCaptureTarget(tab, samePage, documentId);
  // The activeTab grant comes only from the toolbar icon or a page shortcut,
  // not from the global shortcut that opens the menu.
  const image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).catch(error => {
    throw /activeTab/.test(error?.message || "") ? new Error("Chrome erlaubt diesen Screenshot nur, wenn du OwnScreen über das Symbol in der Symbolleiste öffnest.") : error;
  });
  if ((tabActivations.get(tab.windowId) || 0) !== activations) throw new Error(TAB_CHANGED);
  await assertCaptureTarget(tab, samePage, documentId);
  return image;
}
async function recorderPreferences() {
  return normalizePreferences((await chrome.storage.local.get("recorderPreferences")).recorderPreferences);
}
async function recordingAnnotation(message) {
  if (!["recording", "paused"].includes(state.status)) throw new Error("Es läuft keine Aufnahme.");
  if (state.sourceMode === "camera") throw new Error("Tab-Markierungen stehen bei einer Kameraaufnahme nicht zur Verfügung.");
  const recordingId = state.recordingId;
  const stillActive = () => state.recordingId === recordingId && ["recording", "paused"].includes(state.status);
  const window = await normalWindow();
  const tab = (await chrome.tabs.query({ active: true, windowId: window?.id }))[0];
  if (!Number.isInteger(tab?.id) || !/^(https?|file):/.test(tab.url || "")) throw new Error("Öffne zuerst eine normale Webseite für die Tab-Markierungen.");
  if (!stillActive()) throw new Error("Die Aufnahme wurde beendet.");
  await publish({ annotationTabIds: [...new Set([...(state.annotationTabIds || []), tab.id])] });
  try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["recording-overlay.js"] }); }
  catch { throw new Error("Öffne das Recorder-Menü einmal über das Erweiterungssymbol im gewünschten Tab und wähle dann das Zeichenwerkzeug erneut."); }
  const removeLateOverlay = async () => chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => globalThis.__sternbergRecordingOverlay?.destroy() }).catch(() => {});
  if (!stillActive()) { await removeLateOverlay(); throw new Error("Die Aufnahme wurde beendet."); }
  const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id },
    func: options => {
      const overlay = globalThis.__sternbergRecordingOverlay;
      if (options.action === "clear") return overlay.clear();
      if (options.action === "undo") return overlay.undo();
      return overlay.configure(options);
    }, args: [{ mode: message.mode || "none", color: message.color || "#ff435b", cursorHighlight: message.cursorHighlight === true, action: message.action }] });
  if (!stillActive()) { await removeLateOverlay(); throw new Error("Die Aufnahme wurde beendet."); }
  await publish({ annotationTabIds: [...new Set([...(state.annotationTabIds || []), tab.id])], annotationState: result.result });
  return { annotation: result.result, state };
}
async function clearRecordingAnnotations() {
  if (Number.isInteger(state.regionTabId)) {
    await pageCall(state.regionTabId, "unwatchRegion").catch(() => {});
    await publish({ regionTabId: null });
  }
  for (const tabId of state.annotationTabIds || [])
    await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__sternbergRecordingOverlay?.destroy() }).catch(() => {});
  if (state.annotationTabIds?.length) await publish({ annotationTabIds: [], annotationState: null });
}
async function downloadRecording(id, preferences) {
  return withLibraryRead(async () => {
    // The link stays held while "Speichern unter" keeps Chrome waiting.
    return useRecordingLink(id, async result => {
      preferences ||= await recorderPreferences();
      const filename = (preferences.downloadDirectory ? preferences.downloadDirectory + "/" : "") + safeFilename(result.recording);
      const downloadId = await chrome.downloads.download({ url: result.objectUrl, filename, saveAs: preferences.askWhereToSave });
      return { value: { downloadId }, holder: "download:" + downloadId };
    });
  });
}
// The offscreen document copies, so it works on any page. Without the editor
// the captured page confirms it; otherwise the editor does when it opens.
async function copyScreenshot(id, inPage) {
  const copied = await engine("COPY_IMAGE", { id }).then(reply => reply.copied === true, () => false);
  if (!inPage) return chrome.storage.session.set({ screenshotClipboard: { id, copied } });
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!Number.isInteger(tab?.id)) return;
  const text = translateText(copied ? "In die Zwischenablage kopiert" : "Der Screenshot konnte nicht in die Zwischenablage kopiert werden.", await uiLanguage());
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: showClipboardNotice, args: [text, copied] }).catch(() => {});
}
async function completeScreenshot(result, options, preferences) {
  const skip = !options.extractText && (preferences.skipAnnotation === "always" || (preferences.skipAnnotation === "fullpage" && options.mode === "fullpage"));
  // On by default; the stored choice counts while preferences do not carry it yet.
  const copy = (preferences.copyScreenshotToClipboard
    ?? (await chrome.storage.local.get("recorderPreferences")).recorderPreferences?.copyScreenshotToClipboard) !== false;
  if (copy) await copyScreenshot(result.recording.id, skip);
  if (preferences.autoDownload) await downloadRecording(result.recording.id, preferences);
  if (skip) {
    if (APP_ORIGIN && options.saveDestination === "cloud") await handoff(result.recording.id);
    else if (!preferences.autoDownload) await downloadRecording(result.recording.id, preferences);
  } else await openEditor(result.recording.id, options.extractText ? "ocr" : undefined);
  return { recording: result.recording, id: result.recording.id };
}
async function desktopScreenshot(options, preferences) {
  await publish({ status: "selecting", engineContext: "controls", hostOnly: true, controlsHidden: true,
    sourceReady: false, recordingId: null, error: "", popupHidden: true, captureSetup: false });
  try {
    await hidePopupSurfaces();
    await ensureCaptureHost({ hidden: true });
    const selected = await chooseCaptureSource({ source: options.mode, systemAudio: false });
    await restoreCaptureTab();
    if (!selected.streamId) {
      await publish({ status: "idle", notice: "Bildschirmauswahl abgebrochen.", sourceReady: false });
      return { cancelled: true };
    }
    const result = await engine("CAPTURE_DISPLAY_IMAGE", { ...selected, preferences, captureMode: options.mode,
      saveDestination: options.saveDestination, name: options.name || preferences.filenamePrefix,
      delaySeconds: Number.isFinite(Number(options.delaySeconds)) ? Math.min(10, Math.max(0, Number(options.delaySeconds))) : preferences.desktopDelaySeconds,
      devicePixelRatio: null });
    await publish({ status: "idle", sourceReady: false, error: "" });
    return completeScreenshot(result, options, preferences);
  } catch (error) {
    await publish({ status: "error", error: error.message, sourceReady: false }); throw error;
  } finally { await restoreCaptureTab(); await publish({ popupHidden: false }); await setPopupEnabled(true); }
}
function assertNotBusy() {
  if (operation || queuedPopupStart) throw new Error("Es läuft bereits eine Aufnahme oder ein Screenshot.");
}
// A shortcut or context menu passes the tab and page it was used on; the menu uses its target.
async function screenshot(options = {}, target = state) {
  assertNotBusy();
  operation = true; beginStep();
  let tab, prepared = false;
  try {
    await syncState();
    if (["selecting", "recording", "preparing", "stopping"].includes(state.status)) throw new Error("Pausiere oder beende die Aufnahme, bevor du einen Screenshot erstellst.");
    const preferences = await recorderPreferences();
    options = { ...options, saveDestination: screenshotSaveDestination(options) };
    await publish({ screenshotInProgress: true, error: "" });
    if (["screen", "window"].includes(options.mode)) {
      if (state.status === "paused") throw new Error("Beende zuerst die pausierte Aufnahme, bevor du einen Bildschirm-Screenshot erstellst.");
      return await desktopScreenshot(options, preferences);
    }
    tab = await targetTab(target.targetTabId, target.targetUrl);
    // A paused desktop recording keeps its original source and settings. Changing
    // sourceMode here would incorrectly bypass the hide-before-resume barrier.
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    const pageAccess = await injectPageScript(tab.id);
    if (!pageAccess && (options.mode || "visible") !== "visible") throw new Error("Auf dieser Seite geht nur ein Screenshot des sichtbaren Teils.");
    // The visible part needs no page script: the image itself carries its size.
    const metrics = pageAccess ? await pageCall(tab.id, "metrics") : {};
    const documentId = pageAccess ? await pageDocument(tab.id) : undefined;
    // A redirect before the document was pinned would otherwise pass every later check.
    if ((await chrome.tabs.get(tab.id)).url !== tab.url) throw new Error(PAGE_CHANGED);
    if (options.mode === "region" && !options.rect) {
      options.rect = await selectPageRegion(tab.id);
      if (!options.rect) return { cancelled: true };
    }
    await ensureOffscreen();
    const request = { name: String(options.name || preferences.filenamePrefix + (tab.title ? " – " + tab.title : "")).slice(0, 120),
      sourceUrl: tab.url, viewportWidth: metrics.width, viewportHeight: metrics.height, devicePixelRatio: metrics.dpr,
      captureMode: options.mode || "visible", preferences, saveDestination: options.saveDestination };
    const delaySeconds = Math.min(10, Math.max(0, Number(options.delaySeconds) || 0));
    if (delaySeconds) await delay(delaySeconds * 1000);
    if (options.mode === "fullpage") {
      prepared = true;
      const initial = await pageCall(tab.id, "prepare");
      const panel = initial.panel;
      const tileHeight = panel?.height || initial.height;
      const tileWidth = panel?.width || initial.width;
      let y = 0, covered = 0, height = initial.totalHeight;
      const tiles = [];
      for (let index = 0; index < 100; index++) {
        if (index) await pageCall(tab.id, "scroll", y);
        await delay(650); // Chrome permits at most two visible-tab captures/second.
        const current = await pageCall(tab.id, "captureMetrics");
        if (current.width !== metrics.width || current.height !== metrics.height ||
          (panel && Object.keys(panel).some(key => current.panel?.[key] !== panel[key])))
          throw new Error("Das Browserfenster wurde während des Screenshots verändert. Versuche es erneut.");
        height = Math.max(height, current.totalHeight);
        if (height > 32760 || height * tileWidth * deviceScaleLimit(current) > 64000000)
          throw new Error("Diese Seite ist zu groß für ein einzelnes Bild. Nimm einen kleineren Ausschnitt auf.");
        if (current.y > covered + 1 || (tiles.length && current.y + tileHeight <= covered))
          throw new Error("Die Seite konnte nicht vollständig aufgenommen werden. Bitte versuche es erneut.");
        tiles.push({ y: current.y, dataUrl: await captureTabImage(tab, { documentId }) });
        covered = current.y + tileHeight;
        if (covered >= height - 1) break;
        y = Math.min(covered, height - tileHeight);
      }
      if (covered < height - 1) throw new Error("Diese Seite ist zu lang für einen Screenshot.");
      request.tiles = tiles; request.totalHeight = height; request.panel = panel;
    } else {
      await delay(150);
      request.dataUrl = await captureTabImage(tab, { samePage: true, documentId });
      if (options.rect) {
        if (!["x", "y", "width", "height"].every(key => Number.isFinite(options.rect[key]))) throw new Error("Der gewählte Ausschnitt ist ungültig.");
        request.rect = options.rect;
      }
    }
    const result = await engine("SAVE_IMAGE", request);
    return await completeScreenshot(result, options, preferences);
  } finally {
    if (prepared && tab) await pageCall(tab.id, "restore").catch(() => {});
    await publish({ screenshotInProgress: false });
    operation = false;
  }
}
function deviceScaleLimit(metrics) { return Math.max(1, Number(metrics.dpr) || 1) ** 2; }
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
  return terminalStates.includes(state.status) && !operation && !queuedPopupStart && !finishingCapture &&
    !libraryReads && !cloudUploads.size && !folderWrites.size;
}
async function recordingRetention() {
  const stored = await chrome.storage.local.get(RECORDING_RETENTION_KEY);
  return normalizeRecordingRetention(stored[RECORDING_RETENTION_KEY]);
}
// Recordings being opened in the editor or handed off; their tab may not be
// visible to getContexts yet. Cleanup leaves them alone for a while.
const openingRecordings = new Map();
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
  if ((openingRecordings.get(id) || 0) > Date.now()) return true;
  return Object.values(handoffs).some(grant => grant.recordingId === id && grant.expiresAt > Date.now());
}
const copyReceipt = record => JSON.stringify([record.bytes, record.folderSavedAt, record.folderFile]);
function cleanExpiredRecordings() {
  if (cleaningRecordings) return cleaningRecordings;
  cleaningRecordings = (async () => {
    const days = await recordingRetention();
    if (!days || !mayCleanRecordings()) return;
    const cutoff = Date.now() - days * 86400000;
    const checks = {
      folderCopyExists: async record => folderCopyExists(record, await exportBlob(record)),
    };
    const removed = new Set();
    // A save receipt is history. Each video is deleted right after its own
    // copy is confirmed, and only if nothing changed or opened it meanwhile.
    for (const candidate of await ExtensionStore.list()) {
      if (!canExpireVideo(candidate, cutoff) || recordingInUse(candidate.id) || !mayCleanRecordings()) continue;
      if ((await openEditorIds()).has(candidate.id)) continue;
      if (!await externalCopyConfirmed(candidate, checks)) continue;
      if (days !== await recordingRetention()) break;
      const editors = await openEditorIds();
      const receipt = copyReceipt(candidate);
      const ids = await ExtensionStore.removeExpiredVideos(cutoff, (id, record) => id !== candidate.id ||
        copyReceipt(record) !== receipt || !mayCleanRecordings() || editors.has(id) || recordingInUse(id));
      for (const id of ids) removed.add(id);
    }
    if (!removed.size) return;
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
async function handoff(id, { ai } = {}) {
  if (!APP_ORIGIN) throw new Error("Es wurde kein Online-Recorder eingebunden.");
  recordingOpening(id);
  const recording = await ExtensionStore.get(id);
  if (!recording || recording.bytes < 1) throw new Error("Recording not found");
  if (recording.id === state.recordingId && ["recording", "paused", "stopping"].includes(state.status)) throw new Error("Stop recording before opening it online");
  const nonce = [...crypto.getRandomValues(new Uint8Array(32))].map(value => value.toString(16).padStart(2, "0")).join("");
  const url = new URL(APP_ORIGIN); url.searchParams.set("extensionImport", nonce); url.searchParams.set("extensionId", chrome.runtime.id);
  if (ai === "1" || ai === "transcript") url.searchParams.set("ai", ai);
  const tab = await normalTab("about:blank");
  handoffs[nonce] = { tabId: tab.id, recordingId: id, expiresAt: Date.now() + 600000 };
  await chrome.storage.session.set({ handoffs });
  await chrome.tabs.update(tab.id, { url: url.href });
  return { tabId: tab.id };
}
async function importMessage(message, sender) {
  if (!APP_ORIGIN) throw new Error("Recorder import is unavailable");
  const grant = handoffs[message.nonce];
  let origin;
  try { origin = new URL(sender.url).origin; } catch { /* denied below */ }
  if (sender.id !== chrome.runtime.id || origin !== APP_ORIGIN || !sender.tab || (sender.frameId ?? 0) !== 0 || !grant ||
      sender.tab.id !== grant.tabId || grant.expiresAt < Date.now()) throw new Error("This recording import is not authorized or has expired");
  const recording = await ExtensionStore.get(grant.recordingId);
  if (!recording) throw new Error("Local recording not found");
  if (message.type === "IMPORT_METADATA") return { recording, chunkSize: CHUNK_SIZE };
  if (message.type === "IMPORT_DONE") {
    delete handoffs[message.nonce]; await chrome.storage.session.set({ handoffs }); return {};
  }
  const offset = message.offset, length = message.length;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= recording.bytes ||
      !Number.isSafeInteger(length) || length < 1 || length > CHUNK_SIZE) throw new Error("Invalid import chunk range");
  const bytes = await ExtensionStore.readRange(recording.id, offset, Math.min(recording.bytes, offset + length));
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return { data: btoa(binary), offset, nextOffset: offset + bytes.length, done: offset + bytes.length >= recording.bytes };
}
async function handle(message, sender) {
  await ready;
  if (message.type === "REGION_VIEWPORT_CHANGED") {
    if (sender.id !== chrome.runtime.id || sender.tab?.id !== state.regionTabId || (sender.frameId ?? 0) !== 0 || !state.settings?.region) return {};
    const region = state.settings.region;
    if (message.width === region.viewportWidth && message.height === region.viewportHeight) return {};
    if (state.status === "recording") await engine("PAUSE");
    if (["paused", "preparing", "selecting"].includes(state.status)) await publish({ regionInvalid: true,
      warning: "Die Seitengröße wurde geändert. Beende diese Aufnahme und wähle den Bereich erneut.", controlsHidden: false });
    return { state };
  }
  if (["IMPORT_METADATA", "IMPORT_CHUNK", "IMPORT_DONE"].includes(message.type)) return importMessage(message, sender);
  if (["MEETING_DETECTED", "START_MEETING_RECORDING", "MEETING_NEVER_REMIND"].includes(message.type)) return meetingMessage(message, sender);
  if (!internal(sender)) throw new Error("Only recorder extension pages can use this operation");
  if (message.type === "BADGE_TICK") {
    if (sender.url === chrome.runtime.getURL("controls.html") && sender.tab?.id === controlsTabId && state.status === "recording") await chrome.action.setBadgeText({ text: recordingBadge() });
    return {};
  }
  const anchored = popupSender(sender);
  const floating = barSender(sender);
  if (anchored && message.type !== "INIT_POPUP") await validatePopup(message, sender);
  if (floating) {
    if (message.type === "INIT_FLOATING_BAR" && barAck && sender.tab?.id === barAck.tabId && sender.url === barAck.url && (sender.frameId ?? 0) !== 0) barAck.resolve(true);
    if (message.type === "INIT_FLOATING_BAR" && creatingBar) await creatingBar;
    validateBar(message, sender);
  }
  switch (message.type) {
    case "INIT_POPUP": return initPopup(sender);
    case "COUNTDOWN_SHOW":
    case "COUNTDOWN_HIDE": {
      if (sender.url !== chrome.runtime.getURL("controls.html") || message.controllerTabId !== controlsTabId ||
          (sender.tab && sender.tab.id !== controlsTabId) || (sender.frameId ?? 0) !== 0) throw new Error("Invalid capture controller instance");
      if (message.type === "COUNTDOWN_SHOW") return showRecordingCountdown(message.token, message.seconds);
      await hideRecordingCountdown(message.token);
      return {};
    }
    case "AUDIO_WARNING_CHOICE":
      if (!audioWarning && sender.url.split("?")[0] === AUDIO_WARNING_URL) { await recoverOrphanedWarning(); return {}; }
      if (sender.url.split("?")[0] !== AUDIO_WARNING_URL || (sender.frameId ?? 0) !== 0 || !audioWarning || audioWarning.token !== message.token ||
          (sender.tab && sender.tab.windowId !== audioWarning.windowId)) return {};
      {
        const choice = ["retry", "continue"].includes(message.choice) ? message.choice : "cancel";
        // Only an offered opt-out counts, and Cancel never switches the message off.
        audioWarning.dontShowAgain = message.dontShowAgain === true && audioWarning.optional && choice !== "cancel";
        audioWarning.resolve(choice);
      }
      return {};
    case "AUDIO_ONLY_INFO_CHOICE": return answerAudioOnlyInfo(message, sender);
    case "UPDATE_MEETING_DETECTION": await updateMeetingDetection(); return {};
    case "INIT_FLOATING_BAR":
      if (!floating) throw new Error("Invalid control bar sender");
      await syncState(); return { barSafe: Boolean(state.barVisible && barMayShow()), state };
    case "SHOW_FLOATING_BAR":
      return requestFloatingBar();
    case "HIDE_FLOATING_BAR":
      if (creatingBar) await creatingBar;
      // Until the user asks again, pausing or switching tabs does not bring it back.
      await publish({ barHidden: true });
      await hideFloatingBar(); return { state };
    case "PIN_FLOATING_BAR":
      if (!floating) throw new Error("Invalid control bar sender");
      if (barEmbedded || operation || queuedPopupStart || !state.barVisible || !barMayShow()) throw new Error("Die Steuerleiste kann gerade nicht angeheftet werden.");
      await publish({ barPinned: true });
      await chrome.windows.update(barWindowId, { state: "minimized" }); return { state };
    case "UNPIN_FLOATING_BAR":
      if (!floating) throw new Error("Invalid control bar sender");
      await publish({ barPinned: false });
      if (!barEmbedded && !operation && !queuedPopupStart && state.barVisible && barMayShow())
        await chrome.windows.update(barWindowId, { state: "normal", focused: true });
      return { state };
    case "SET_CONTROL_BAR": {
      if (operation || queuedPopupStart || openingMenu) throw new Error("Die Aufnahme wird gerade vorbereitet.");
      if (typeof message.enabled !== "boolean") throw new Error("Invalid control bar preference");
      operation = true; beginStep();
      try {
        if (openingBar) await openingBar;
        if (creatingBar) await creatingBar;
        const stored = await chrome.storage.local.get("captureSettings");
        await chrome.storage.local.set({ captureSettings: { ...stored.captureSettings, controlBar: message.enabled } });
        await publish({ controlBarEnabled: message.enabled });
        if (!message.enabled) await closeFloatingBar();
        else await showFloatingBar({ requested: true });
        return { state };
      } finally { operation = false; }
    }
    case "RESIZE_FLOATING_BAR": {
      if (!floating) throw new Error("Invalid control bar sender");
      const width = Math.min(1000, Math.max(300, Number(message.width) || 420));
      const height = Math.min(1000, Math.max(60, Number(message.height) || 110));
      if (barWindowId !== undefined && !barEmbedded) await chrome.windows.update(barWindowId, { width, height });
      return {};
    }
    case "CONTROLS_READY": {
      if (sender.url !== chrome.runtime.getURL("controls.html") || (sender.frameId ?? 0) !== 0 || !Number.isInteger(message.controllerTabId) ||
          (sender.tab && sender.tab.id !== message.controllerTabId)) throw new Error("Invalid capture host registration");
      readyControls.add(message.controllerTabId);
      await chrome.storage.session.set({ readyControlsTabId: message.controllerTabId });
      return { state };
    }
    case "CAPTURE_HEARTBEAT":
      if (sender.url !== chrome.runtime.getURL("controls.html") || message.controllerTabId !== controlsTabId ||
          (sender.tab && sender.tab.id !== controlsTabId) || (sender.frameId ?? 0) !== 0) throw new Error("Invalid capture host heartbeat");
      return {};
    case "GET_STATE": return { state: await syncState() };
    case "START_RECORDING": return startFromPopup(message.options, { invoked: true });
    case "START_PREPARED_RECORDING":
      if (sender.url !== chrome.runtime.getURL('controls.html') || sender.tab?.id !== controlsTabId || (sender.frameId ?? 0) !== 0)
        throw new Error('Invalid capture controller instance');
      return state.captureSetup ? continueSharedStart() : startRecording({}, { anchored: true });
    case "CONFIRM_CAPTURE_REGION":
    case "CANCEL_CAPTURE_REGION":
      if (sender.url !== chrome.runtime.getURL("controls.html") || sender.tab?.id !== controlsTabId || (sender.frameId ?? 0) !== 0)
        throw new Error("Invalid capture controller instance");
      if (!state.choosingRegion || state.status !== "preparing" || !state.sourceReady)
        throw new Error("Die Freigabe ist beendet. Wähle die Quelle erneut.");
      if (operation || selectingRegion || queuedPopupStart) throw new Error("Die Aufnahme wird bereits vorbereitet.");
      selectingRegion = true;
      try {
        if (message.type === "CANCEL_CAPTURE_REGION") {
          await stopRecording();
          await restoreCaptureTab();
          await publish({ choosingRegion: false, controlsHidden: true, notice: "Bereichsauswahl abgebrochen." });
          return { state };
        }
        await engine("SET_CAPTURE_REGION", { region: message.region });
        return await startRecording({}, { anchored: true });
      } finally {
        selectingRegion = false;
      }
    case "GET_AUDIO_DEVICES":
      if (state.engineContext !== "controls" || !Number.isInteger(controlsTabId)) return { devices: [], cameras: [], microphoneDeviceId: '', cameraDeviceId: '' };
      return engine('GET_AUDIO_DEVICES');
    case "SET_MICROPHONE_DEVICE":
      if (!['recording', 'paused'].includes(state.status)) throw new Error('Es läuft keine Aufnahme.');
      return engine('SET_MICROPHONE_DEVICE', { deviceId: message.deviceId });
    case "SET_AUTO_STOP":
      if (!['recording', 'paused'].includes(state.status)) throw new Error('Es läuft keine Aufnahme.');
      if (!Number.isFinite(Number(message.seconds)) || Number(message.seconds) < 0 || Number(message.seconds) > 21600) throw new Error('Wähle eine Dauer zwischen 0 und 21600 Sekunden.');
      return engine('SET_AUTO_STOP', { seconds: Number(message.seconds) });
    case "SET_RECORDING_ANNOTATION": return recordingAnnotation(message);
    case "PAUSE_RECORDING": return pauseRecording({ anchored: anchored || floating });
    case "RESUME_RECORDING": return resumeRecording({ anchored: anchored || floating });
    case "SET_AUDIO_STATE": {
      if (!["recording", "paused"].includes(state.status)) throw new Error("Es läuft keine Aufnahme.");
      const patch = {};
      if (typeof message.microphoneEnabled === "boolean") patch.microphoneEnabled = message.microphoneEnabled;
      if (typeof message.sourceAudioEnabled === "boolean") patch.sourceAudioEnabled = message.sourceAudioEnabled;
      if (!Object.keys(patch).length) throw new Error("Invalid audio state");
      const result = await engine("SET_AUDIO_STATE", patch); return { ...result, state };
    }
    case "SET_CAMERA_STATE":
      if (!["recording", "paused"].includes(state.status)) throw new Error("Es läuft keine Aufnahme.");
      if (typeof message.enabled !== "boolean") throw new Error("Invalid camera state");
      return { ...(await engine("SET_CAMERA_STATE", { enabled: message.enabled })), state };
    case "SET_CAMERA_DEVICE":
      if (!["recording", "paused"].includes(state.status)) throw new Error("Es läuft keine Aufnahme.");
      if (typeof message.deviceId !== "string") throw new Error("Invalid camera device");
      return { ...(await engine("SET_CAMERA_DEVICE", { deviceId: message.deviceId })), state };
    case "STOP_RECORDING": return stopRecording({ name: typeof message.name === "string" ? message.name : "" });
    case "DISCARD_RECORDING":
      if (!["recording", "paused"].includes(state.status) || !state.recordingId) throw new Error("Es läuft keine Aufnahme.");
      return stopRecording({ discard: true });
    case "CAPTURE_SCREENSHOT": return screenshot(message.options);
    case "GET_RECORDINGS": return { recordings: await listRecordings() };
    case "GET_RECORDING": return withLibraryRead(() => useRecordingLink(message.id, result => ({ value: result, holder: linkHolder(sender) })));
    case "RELEASE_RECORDING": await releaseRecordingLink(message.id, linkHolder(sender)); return {};
    case "DOWNLOAD_RECORDING": return downloadRecording(message.id);
    case "SAVE_RECORDING_TO_FOLDER": return saveVideoToFolder(await ExtensionStore.get(message.id));
    case "CLOUD_STATUS": return { providers: await cloud().status() };
    case "CLOUD_CONNECT": await cloud().connect(cloudProvider(message.provider)); return { providers: await cloud().status() };
    case "CLOUD_DISCONNECT": { const { revoked } = await cloud().disconnect(cloudProvider(message.provider)); return { revoked, providers: await cloud().status() }; }
    case "CLOUD_SET_CLIENT": await cloud().setClientId(cloudProvider(message.provider), message.clientId); return { providers: await cloud().status() };
    case "CLOUD_FOLDERS": return cloud().listFolders(cloudProvider(message.provider), message.parentId);
    case "CLOUD_CREATE_FOLDER": return { folder: await cloud().createFolder(cloudProvider(message.provider), message.parentId, message.name) };
    case "CLOUD_SET_FOLDER": await cloud().setFolder(cloudProvider(message.provider), message.folderId); return { providers: await cloud().status() };
    case "CLOUD_PICK_FOLDER": { const picked = await cloud().pickFolder(cloudProvider(message.provider)); return { picked: picked || null, providers: await cloud().status() }; }
    case "UPLOAD_TO_CLOUD": return saveToCloud(message.id, message.provider);
    case "CREATE_CLOUD_LINK": return shareFromCloud(message.id, message.provider, message.scope, { expiresAt: message.expiresAt, blockDownload: message.blockDownload });
    case "CLOUD_INVITE": return inviteFromCloud(message.id, cloudProvider(message.provider), message);
    case "CLOUD_SHARING_FEATURES": return { features: await cloud().sharingFeatures(cloudProvider(message.provider)) };
    case "RENAME_RECORDING": return renameRecording(ExtensionStore, message.id, message.name);
    case "MOVE_RECORDINGS": return collections().move(message);
    case "SET_FAVORITE": return collections().favorite(message);
    case "SET_TAGS": return collections().tags(message);
    case "EDIT_COLLECTIONS": return collections().edit(message.edit);
    case "DELETE_RECORDING":
      if (state.recordingId === message.id && ["recording", "paused", "stopping"].includes(state.status)) throw new Error("Stop this recording before removing it");
      await forgetRecordingLinks([message.id]);
      await trashCloudCopies(message.id);
      await ExtensionStore.remove(message.id); return {};
    case "OPEN_RECORDER": return handoff(message.id);
    case "OPEN_AI_ASSISTANT": return handoff(message.id, { ai: message.mode === "transcript" ? "transcript" : "1" });
    case "OPEN_IMAGE_WORKSPACE": return { tab: await normalTab(chrome.runtime.getURL("editor.html?mode=import")) };
    case "OPEN_OPTIONS": {
      const section = message.section === "recordingFolder" ? "#recordingFolder"
        : message.section === "cloudFolder" ? `#cloudFolder-${cloudProvider(message.provider)}` : message.section === "ai" ? "#ai" : "";
      return { tab: await normalTab(chrome.runtime.getURL(`options.html${section}`)) };
    }
    case "OPEN_SHORTCUTS": return { tab: await normalTab("chrome://extensions/shortcuts") };
    case "OPEN_LIBRARY": {
      if (!APP_ORIGIN) return { tab: await normalTab(chrome.runtime.getURL("library.html")) };
      const tab = await normalTab("about:blank");
      await chrome.tabs.update(tab.id, { url: `${APP_ORIGIN}/?view=recordings` });
      return { tabId: tab.id };
    }
    case "SHOW_CONTROLS":
      if (operation || queuedPopupStart || openingMenu) throw new Error("Die Aufnahme wird gerade vorbereitet. Warte einen Moment.");
      if (["recording", "paused"].includes(state.status) && state.controlBarEnabled !== false) return requestFloatingBar();
      else if (state.hostOnly) await openAnchoredMenu(); else return requestFloatingBar({ legacy: true });
      return { state };
    case "OPEN_EDITOR": return { tab: await openEditor(message.id, message.tool) };
    case "RESIZE_CONTROLS": {
      if (anchored || state.hostOnly) return {};
      const width = Math.min(1000, Math.max(360, Number(message.width) || 460));
      const height = Math.min(1000, Math.max(150, Number(message.height) || 250));
      if (controlsWindowId !== undefined) await chrome.windows.update(controlsWindowId, { width, height });
      return {};
    }
    case "CONTROL_CAPTURE_STATE":
      if (sender.url !== chrome.runtime.getURL("controls.html")) throw new Error("Invalid capture controller sender");
      if (message.controllerTabId !== controlsTabId || (sender.tab && sender.tab.id !== controlsTabId) || (sender.frameId ?? 0) !== 0) throw new Error("Invalid capture controller instance");
      if (state.engineContext !== "controls") return {};
      if (terminalStates.includes(message.state?.status) && message.state.recordingId &&
          message.state.recordingId !== state.recordingId) return {};
      await publishMedia(message.state, terminalStates.includes(message.state?.status) ? { controlsHidden: Boolean(state.hostOnly && !state.captureSetup) } : {});
      if (!message.state.recordingId && state.hostOnly && !state.captureSetup && !operation && terminalStates.includes(message.state.status)) {
        await finishCaptureUI();
      }
      return {};
    case "OFFSCREEN_STATE":
      if (sender.url !== chrome.runtime.getURL("offscreen.html")) throw new Error("Invalid capture state sender");
      if (state.engineContext === "controls") return {};
      if (terminalStates.includes(message.state?.status) && message.state.recordingId &&
          message.state.recordingId !== state.recordingId) return {};
      await publishMedia(message.state, terminalStates.includes(message.state?.status) ? { controlsHidden: false } : {});
      return {};
    case "RECORDING_FINISHED":
      if (![chrome.runtime.getURL("offscreen.html"), chrome.runtime.getURL("controls.html")].includes(sender.url)) throw new Error("Invalid capture sender");
      if (sender.url === chrome.runtime.getURL("controls.html") &&
        (message.controllerTabId !== controlsTabId || (sender.tab && sender.tab.id !== controlsTabId) || (sender.frameId ?? 0) !== 0)) throw new Error("Invalid capture controller instance");
      if ((state.engineContext === "controls") !== (sender.url === chrome.runtime.getURL("controls.html"))) return {};
      const id = message.recording?.id;
      if (!id || id !== state.recordingId || completedRecordings.has(id)) return {};
      // The engine sends the terminal state with the durable recording receipt.
      // Either message may reach the worker first.
      if (message.state?.recordingId === id && terminalStates.includes(message.state.status))
        await publishMedia(message.state);
      await completeRecording(id);
      return {};
    default: throw new Error("Unknown recorder operation");
  }
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "background") return;
  handle(message, sender).then(result => sendResponse({ ok: true, ...result })).catch(error => sendResponse({ ok: false, error: error.message }));
  return true;
});
chrome.action.onClicked.addListener(tab => {
  (async () => {
    await ready;
    if (operation || queuedPopupStart || openingMenu) throw new Error("Die Aufnahme wird gerade vorbereitet. Warte einen Moment.");
    if (["idle", "error"].includes(state.status)) await rememberTarget(tab);
    await openAnchoredMenu();
  })().catch(error => publish({ error: error.message }));
});
chrome.commands.onCommand.addListener((command, tab) => {
  (async () => {
    await ready;
    if (command.startsWith("capture-") || command === "start-recording") {
      assertNotBusy(); // A busy OwnScreen must keep the target it works on.
      const candidate = tab || (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      const target = await rememberTarget(candidate);
      if (!target) return; // A newer menu or shortcut has taken over.
      const settings = (await chrome.storage.local.get("captureSettings")).captureSettings || {};
      if (command === "start-recording") await startFromPopup(normalizeOptions({ ...settings, source: settings.source || "screen" }), { invoked: true });
      else await screenshot({ mode: command.slice("capture-".length), saveDestination: screenshotSaveDestination(settings) }, target);
      return;
    }
    if (command === "show-controls") {
      if (operation || queuedPopupStart || openingMenu) throw new Error("Die Aufnahme wird gerade vorbereitet. Warte einen Moment.");
      if (["idle", "error"].includes(state.status)) {
        const candidate = tab || (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
        await rememberTarget(candidate);
      }
      if (["recording", "paused"].includes(state.status) && state.controlBarEnabled !== false)
        await requestFloatingBar();
      else await openAnchoredMenu();
    }
    if (command === "stop-recording" && ["recording", "paused"].includes(state.status)) await stopRecording();
    if (command === "pause-resume") {
      if (state.status === "recording") await pauseRecording({ anchored: Boolean(state.hostOnly) });
      else if (state.status === "paused") await resumeRecording({ anchored: Boolean(state.hostOnly) });
    }
  })().catch(error => publish({ error: error.message }));
});
chrome.windows.onFocusChanged.addListener(id => {
  if (id !== controlsWindowId || state.status !== "recording" || !state.controlsHidden || ["tab", "camera"].includes(state.sourceMode) || focusPause || operation || queuedPopupStart) return;
  focusPause = true;
  engine("PAUSE").then(() => publish({ controlsHidden: false })).catch(error => publish({ error: error.message })).finally(() => { focusPause = false; });
});
async function captureHostClosed() {
  await hideRecordingCountdown(recordingCountdown?.token).catch(() => {});
  await clearRecordingAnnotations();
  readyControls.delete(controlsTabId);
  controlsWindowId = controlsTabId = controlsHostMode = undefined;
  await chrome.storage.session.remove(["controlsWindowId", "controlsTabId", "controlsHostMode", "readyControlsTabId"]);
  // Firefox: the recorder tab closed while it waited for its share button ends that start.
  if (state.captureSetup && state.status === "idle") await publish({ startAbandoned: true });
  if (state.engineContext === "controls") {
    await closeFloatingBar();
    const interrupted = ["selecting", "preparing", "recording", "paused", "stopping"].includes(state.status);
    await publish({ engineContext: null, controlsHidden: false, startedAt: 0,
      ...(interrupted ? { status: "error", error: "Der Aufnahme-Tab wurde geschlossen. Bereits gespeicherte Teile findest du unter Aufnahmen." } : {}) });
    if (state.hostOnly) { await publish({ popupHidden: false }); await setPopupEnabled(true); }
  }
}
chrome.tabs.onActivated?.addListener(({ tabId, windowId }) => {
  tabActivations.set(windowId, (tabActivations.get(windowId) || 0) + 1);
  return ready.then(() => { if (tabId !== barTabId && tabId !== controlsTabId) replaceEmbeddedBar(tabId, { fallback: false }); });
});
chrome.tabs.onUpdated?.addListener((tabId, change, tab) => ready.then(() => { if (change.status === "complete" && (state.barWaiting ? tabId !== controlsTabId && tab?.active : barEmbedded && tabId === barTabId)) replaceEmbeddedBar(tabId, { fallback: true }); }));
ready.then(() => recoverOrphanedWarning({ fresh: true })).catch(() => {});
chrome.windows.onRemoved.addListener(async id => {
  if (id === audioWarning?.windowId) audioWarning.resolve("cancel");
  const { audioOnlyInfo: info } = await chrome.storage.session.get("audioOnlyInfo").catch(() => ({}));
  if (id === info?.windowId) await chrome.storage.session.remove(["audioOnlyInfo"]);
  if (id === barWindowId) {
    barWindowId = barTabId = undefined;
    await chrome.storage.session.remove(["barWindowId", "barTabId"]);
    await publish({ barVisible: false, barPinned: false });
    return;
  }
  if (id !== controlsWindowId) return;
  await captureHostClosed();
});
chrome.tabs.onRemoved.addListener(async id => {
  if (barEmbedded && id === barTabId) {
    barTabId = undefined; barEmbedded = false;
    await chrome.storage.session.remove(["barTabId", "barEmbedded"]);
    await publish({ barVisible: false });
    showFloatingBar().catch(() => {});
  }
  if (controlsHostMode === "tab" && id === controlsTabId) await captureHostClosed();
  for (const [nonce, grant] of Object.entries(handoffs)) if (grant.tabId === id) delete handoffs[nonce];
  chrome.storage.session.set({ handoffs });
  ready.then(pruneRecordingLinks).catch(() => {});
});
async function createContextMenu(id, properties) {
  const created = await new Promise((resolve, reject) => {
    chrome.contextMenus.create({ id, ...properties }, () => {
      const error = chrome.runtime.lastError;
      if (!error) resolve(true);
      else if (error.message === `Cannot create item with duplicate id ${id}`) resolve(false);
      else reject(new Error(error.message));
    });
  });
  // Chrome can restore the saved item while an extension is loading.
  if (!created) await chrome.contextMenus.update(id, properties);
}
let contextMenuUpdate = Promise.resolve();
function updateContextMenus() {
  if (!chrome.contextMenus) return;
  contextMenuUpdate = contextMenuUpdate.then(async () => {
    const preferences = await recorderPreferences();
    if (!preferences.showContextMenu) {
      await chrome.contextMenus.removeAll();
      return;
    }
    for (const [id, title] of [["visible", "Sichtbaren Bereich aufnehmen"], ["fullpage", "Ganze Seite aufnehmen"], ["region", "Bereich auswählen"], ["screen", "Bildschirm oder Fenster aufnehmen"], ["edit", "Bild bearbeiten"], ["record", "Aufnahmemenü öffnen"]]) {
      await createContextMenu("recorder-" + id, { title: "OwnScreen · " + title, contexts: ["page", "image", "selection", "video"], documentUrlPatterns: ["http://*/*", "https://*/*", "file:///*"] });
    }
  }).catch(error => console.error("Could not update the OwnScreen context menu", error));
}
chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (!String(info.menuItemId).startsWith("recorder-")) return;
  (async () => {
    await ready;
    const action = String(info.menuItemId).slice("recorder-".length);
    if (!["record", "edit"].includes(action)) assertNotBusy(); // A busy OwnScreen must keep the target it works on.
    const target = tab?.id ? await rememberTarget(tab) : state;
    if (!target) return; // A newer menu or shortcut has taken over.
    if (action === "record") return openAnchoredMenu();
    if (action === "edit") return normalTab(chrome.runtime.getURL("editor.html?mode=import"));
    const settings = (await chrome.storage.local.get("captureSettings")).captureSettings || {};
    return screenshot({ mode: action, saveDestination: screenshotSaveDestination(settings) }, target);
  })().catch(error => publish({ error: error.message }));
});
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== "local") return;
  const preference = changes.recorderPreferences;
  if (preference && normalizePreferences(preference.oldValue).showContextMenu !== normalizePreferences(preference.newValue).showContextMenu)
    updateContextMenus();
  if (changes[RECORDING_RETENTION_KEY])
    ready.then(updateRetentionAlarm).then(cleanExpiredRecordings).catch(() => {});
});
chrome.alarms?.onAlarm.addListener(alarm => {
  if (alarm.name === retentionAlarm) ready.then(cleanExpiredRecordings).catch(() => {});
  if (alarm.name === HELPER_IDLE_ALARM) ready.then(closeIdleHelper).catch(() => {});
});
chrome.downloads?.onChanged?.addListener(delta => {
  if (["complete", "interrupted"].includes(delta.state?.current)) ready.then(pruneRecordingLinks).catch(() => {});
});
chrome.runtime.onStartup?.addListener(() => {
  updateContextMenus();
  updateMeetingDetection().catch(() => {});
  ready.then(cleanExpiredRecordings).catch(() => {});
});
ready.then(updateRetentionAlarm).catch(() => {});
chrome.runtime.onInstalled?.addListener(details => {
  // Only a fresh install shows the setup; updates and reloads stay quiet.
  if (details?.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL(WELCOME_PAGE) }).catch(() => {});
  updateContextMenus();
  updateMeetingDetection().then(askInOpenMeetingTabs).catch(() => {});
});
chrome.permissions?.onRemoved?.addListener(() => updateMeetingDetection().catch(() => {}));
