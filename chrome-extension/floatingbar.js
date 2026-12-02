import { sentByBackground } from "./capture-core.js";
import { captureAudioState } from "./audio-controls.js";
import { initializeTheme } from "./theme.js";
import "./i18n.js";

// Inside a page the bar is a frameless frame; bar-host.js moves it by the grip
// it lays over the timer.
const embedded = window.top !== window;
const tellHost = message => window.parent.postMessage(message, "*");
const themeReady = initializeTheme({ onChange: ({ resolved }) => {
  if (embedded) tellHost({ type: "scheme", value: resolved });
} }).catch(() => null);
const $ = id => document.getElementById(id);
for (const icon of document.querySelectorAll("[data-icon]"))
  icon.style.setProperty("--icon", `url("${chrome.runtime.getURL(`icons/${icon.dataset.icon}.svg`)}")`);
for (const swatch of document.querySelectorAll(".swatch")) swatch.style.setProperty("--swatch", swatch.dataset.color);
// The drawing tool and colour shown in the bar. Esc on the page reports "none"
// through bar-host.js; a newer state from the worker replaces both.
let tool = "none", inkColor = "#ff4d5e", cursorHighlight = false, seenAnnotation = "";
let barTabId, ready = false, hiddenForCapture = false, busy = false;
let current = { status: "idle", elapsedMs: 0 }, lastHeight = 0, lastWidth = 0;
// Space the bar may use: the page reports it for a frame, a window may use the screen.
let room = { width: Infinity, height: Infinity };

async function api(type, values = {}) {
  const result = await chrome.runtime.sendMessage({ target: "background", type, barTabId, ...values });
  if (!result || result.ok === false) throw new Error(result?.error || "Die Aufnahmesteuerung antwortet nicht.");
  return result;
}
function message(text = "", error = false) {
  $("barMessage").textContent = text;
  $("barMessage").hidden = !text;
  $("barMessage").classList.toggle("error", error);
  resize();
}
function audioState(channel) {
  return captureAudioState(current, channel);
}
function updateTimer() {
  const elapsed = Number(current.elapsedMs || 0) + (current.status === "recording" && current.startedAt ? Math.max(0, Date.now() - current.startedAt) : 0);
  const seconds = Math.floor(elapsed / 1000), hours = Math.floor(seconds / 3600);
  $("barTimer").textContent = hours
    ? `${hours}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
    : `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
let lastGeometry = "";
// When the full pill does not fit, the drawing tools are left out and the
// pill gets tighter. Pause, Stop and the sound buttons always stay; only the
// folded pill drops Pause and Stop when even that is too wide (strong page zoom).
function fit() {
  const main = document.querySelector("main"), focused = document.activeElement, tools = $("barAnnotationTools");
  tools.hidden = false;
  document.body.removeAttribute("data-compact");
  document.body.removeAttribute("data-no-room");
  const available = embedded ? room.width : screen.availWidth || Infinity;
  // Messages never get wider than the room either.
  if (Number.isFinite(available)) document.body.style.setProperty("--room", `${available}px`);
  if (main.getBoundingClientRect().width > available) {
    document.body.setAttribute("data-compact", "");
    tools.hidden = true;
    if (main.getBoundingClientRect().width > available) document.body.setAttribute("data-no-room", "");
  }
  // Everything above the pill scrolls inside the height that is left, so the
  // pill with Stop never drops below the page.
  const above = $("barAbove"), height = embedded ? room.height : screen.availHeight || Infinity;
  above.style.maxHeight = above.style.overflowY = "";
  const spare = height - main.getBoundingClientRect().height;
  if (Number.isFinite(spare) && spare < 0) {
    above.style.maxHeight = `${Math.max(0, above.getBoundingClientRect().height + spare)}px`;
    above.style.overflowY = "auto";
  }
  // A left-out button loses the focus; keyboard users land on the fold
  // button, never on Stop, so Enter cannot end the recording by accident.
  if (focused && focused !== document.body && !focused.checkVisibility())
    $("barCollapseButton").focus({ preventScroll: true });
}
function resize() {
  if (!ready) return;
  fit();
  if (embedded) {
    // The frame is exactly as large as the bar. The host keeps the pill in
    // place when the colour row or messages change the frame height, and lays
    // its drag grip over the handle and the timer.
    const main = document.querySelector("main"), box = main.getBoundingClientRect();
    const pill = document.querySelector(".cbar").getBoundingClientRect(), timer = $("barTimer").getBoundingClientRect();
    const geometry = { height: Math.ceil(box.height), width: Math.ceil(box.width), barTop: Math.round(pill.top - box.top),
      barLeft: Math.round(pill.left - box.left), grip: { x: Math.round(pill.left - box.left), y: Math.round(pill.top - box.top),
        width: Math.round(timer.right - pill.left), height: Math.round(pill.height) } };
    const key = JSON.stringify(geometry);
    if (key !== lastGeometry) { lastGeometry = key; tellHost({ type: "size", ...geometry }); }
    return;
  }
  const chromeHeight = Math.max(0, window.outerHeight - window.innerHeight);
  const box = document.querySelector("main").getBoundingClientRect();
  const height = Math.ceil(box.height + chromeHeight), width = Math.ceil(box.width + Math.max(0, window.outerWidth - window.innerWidth));
  if (height === lastHeight && width === lastWidth) return;
  lastHeight = height; lastWidth = width;
  api("RESIZE_FLOATING_BAR", { width, height }).catch(() => {});
}
function applyState(state) {
  current = state || current;
  document.body.dataset.status = current.status;
  const active = ["recording", "paused"].includes(current.status);
  document.body.toggleAttribute("data-audio-only", audioOnly());
  $("barLevel").hidden = !audioOnly();
  if (!active) $("barNameForm").hidden = true;
  const visible = ready && !hiddenForCapture && current.barVisible === true && active;
  document.body.style.visibility = visible ? "visible" : "hidden";
  $("barPauseButton").hidden = current.status !== "recording";
  $("barResumeButton").hidden = current.status !== "paused";
  for (const id of ["barPauseButton", "barResumeButton", "barStopButton"])
    $(id).disabled = busy || !active;
  const annotation = current.annotationState;
  if (annotation && JSON.stringify(annotation) !== seenAnnotation) {
    seenAnnotation = JSON.stringify(annotation);
    tool = annotation.destroyed ? "none" : annotation.mode || "none";
    if (annotation.color) inkColor = annotation.color;
    cursorHighlight = annotation.cursorHighlight === true;
  }
  if (!active) tool = "none";
  renderTools(active && current.sourceMode !== "camera");
  for (const [id, channel, label] of [["barMicrophoneButton", "microphone", "Mikrofon"], ["barSourceAudioButton", "source", "Quellton"]]) {
    const audio = audioState(channel), button = $(id);
    button.disabled = busy || !active || (channel !== "microphone" && !audio.available);
    button.setAttribute("aria-pressed", String(Boolean(audio.enabled && audio.available)));
    button.title = !audio.available && channel !== "microphone" ? `${label} ist für diese Quelle nicht verfügbar.` : `${label} ${audio.enabled && audio.available ? "ausschalten" : "einschalten"}`;
    button.setAttribute("aria-label", button.title);
  }
  const microphone = audioState("microphone"), sourceAudio = audioState("source");
  // Missing sound is the worst failure of a meeting recording: always say so.
  const silent = [];
  if (active && current.sourceMode !== "camera") {
    if (!sourceAudio.available) silent.push("Der Ton der anderen wird NICHT aufgenommen.");
    else if (!sourceAudio.enabled) silent.push("Der Ton der Quelle ist stumm.");
  }
  if (active && !(microphone.available && microphone.enabled)) silent.push("Dein Mikrofon wird NICHT aufgenommen.");
  else if (active && current.echoCancellerFailed) silent.push("Echo-Entfernung ausgefallen. Mit Lautsprechern kann Echo entstehen.");
  if ($("barAudioWarning").dataset.shown !== silent.join("|")) {
    $("barAudioWarning").dataset.shown = silent.join("|");
    $("barAudioWarning").replaceChildren(...silent.map(text => Object.assign(document.createElement("span"), { textContent: text + " " })));
  }
  $("barAudioWarning").hidden = !silent.length;
  if (current.error) message(current.error, true);
  $("barStorageWarning").hidden = !current.storageWarning;
  $("barStorageWarning").textContent = current.storageWarning || "";
  updateTimer();
  resize();
}
async function blankForCapture() {
  hiddenForCapture = true;
  document.body.style.visibility = "hidden";
  if (document.visibilityState === "hidden") return;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}
async function action(fn) {
  if (busy) return;
  busy = true; message(); applyState(current);
  try { const result = await fn(); if (result?.state) applyState(result.state); }
  catch (error) { message(error.message, true); }
  finally {
    busy = false;
    try { const result = await api("GET_STATE"); applyState(result.state || result); }
    catch (error) { message(error.message, true); }
    applyState(current);
  }
}
$("barPauseButton").onclick = () => action(() => api("PAUSE_RECORDING"));
$("barResumeButton").onclick = () => action(() => api("RESUME_RECORDING"));
$("barStopButton").onclick = () => audioOnly() ? askName() : action(() => api("STOP_RECORDING"));
// A sound-only recording pauses at Stop and asks for its name, so nothing
// more is recorded while the user types. Esc or "Weiter aufnehmen" resumes.
function audioOnly() { return current.settings?.audioOnly === true; }
async function askName() {
  if (current.status === "recording") await action(() => api("PAUSE_RECORDING"));
  if (current.status !== "paused") return;
  $("barNameInput").value = current.name || current.settings?.name || "";
  $("barNameForm").hidden = false;
  resize();
  $("barNameInput").focus();
  $("barNameInput").select();
}
function closeNameForm() {
  $("barNameForm").hidden = true;
  resize();
}
$("barNameForm").onsubmit = event => {
  event.preventDefault();
  const name = $("barNameInput").value;
  closeNameForm();
  return action(() => api("STOP_RECORDING", { name }));
};
$("barNameCancel").onclick = () => {
  closeNameForm();
  if (current.status === "paused") return action(() => api("RESUME_RECORDING"));
};
$("barNameInput").addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  event.preventDefault(); event.stopPropagation();
  $("barNameCancel").click();
});
// Only the recorder (offscreen document or capture tab) reports sound levels.
const levelSenders = ["offscreen.html", "controls.html"].map(path => chrome.runtime.getURL(path));
function showLevel(level) {
  const value = Math.min(1, Math.max(0, Number(level) || 0));
  $("barLevel").style.setProperty("--level", String(value));
  $("barLevel").dataset.active = String(value > 0.05);
}
$("barMicrophoneButton").onclick = () => action(() => api("SET_AUDIO_STATE", { microphoneEnabled: !audioState("microphone").enabled }));
$("barSourceAudioButton").onclick = () => action(() => api("SET_AUDIO_STATE", { sourceAudioEnabled: !audioState("source").enabled }));
function renderTools(available) {
  const drawing = available && tool !== "none";
  for (const button of document.querySelectorAll("[data-tool]")) {
    button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
    button.disabled = busy || !available;
  }
  $("barClearAnnotations").disabled = $("barUndoAnnotation").disabled = busy || !available;
  for (const swatch of document.querySelectorAll(".swatch")) {
    swatch.setAttribute("aria-pressed", String(swatch.dataset.color === inkColor.toLowerCase()));
    swatch.disabled = busy;
  }
  $("barColors").hidden = !drawing;
  $("barCursorHighlight").setAttribute("aria-pressed", String(cursorHighlight));
  $("barCursorHighlight").disabled = busy || !available;
}
async function annotate(command = {}) {
  const result = await api("SET_RECORDING_ANNOTATION", { mode: tool, color: inkColor, cursorHighlight, ...command });
  if (result.annotation) { seenAnnotation = ""; tool = result.annotation.mode || tool; }
  return result;
}
function chooseTool(next) {
  const previous = tool;
  tool = next;
  renderTools(true);
  return action(() => annotate().catch(error => { tool = previous; throw error; }));
}
for (const button of document.querySelectorAll("[data-tool]")) button.onclick = () => chooseTool(button.dataset.tool);
for (const swatch of document.querySelectorAll(".swatch")) swatch.onclick = () => { inkColor = swatch.dataset.color; return action(() => annotate()); };
$("barCursorHighlight").onclick = () => { cursorHighlight = !cursorHighlight; renderTools(true); return action(() => annotate().catch(error => { cursorHighlight = !cursorHighlight; throw error; })); };
$("barUndoAnnotation").onclick = () => action(() => annotate({ action: "undo" }));
$("barClearAnnotations").onclick = () => action(() => annotate({ action: "clear" }));
// Esc in the bar returns to the pointer and Cmd/Ctrl+Z undoes, like on the page.
function onKey(event) {
  if (event.key === "Escape" && tool !== "none" && !busy) { event.preventDefault(); chooseTool("none"); }
  else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "z" && !$("barUndoAnnotation").disabled && event.target.tagName !== "INPUT") { event.preventDefault(); $("barUndoAnnotation").click(); }
}
document.addEventListener("keydown", onKey);
// bar-host.js reports the page width and forwards Esc on the page, which
// already stopped drawing there.
window.addEventListener("message", event => {
  if (!embedded || event.source !== window.parent) return;
  if (event.data?.type === "room" && Number.isFinite(event.data.width) && Number.isFinite(event.data.height)) {
    room = { width: event.data.width, height: event.data.height }; resize(); return;
  }
  if (event.data?.type !== "annotation-stopped") return;
  tool = "none";
  renderTools(["recording", "paused"].includes(current.status) && current.sourceMode !== "camera");
  resize();
});
$("hideBarButton").onclick = () => action(() => api("HIDE_FLOATING_BAR"));
// Collapsed, the time, Pause and Stop stay; the choice applies to every page.
function setCollapsed(collapsed) {
  document.body.toggleAttribute("data-collapsed", collapsed);
  $("barCollapseButton").setAttribute("aria-expanded", String(!collapsed));
  $("barCollapseButton").title = collapsed ? "Alle Bedienelemente zeigen" : "Leiste einklappen";
  $("barCollapseButton").setAttribute("aria-label", $("barCollapseButton").title);
  resize();
}
$("barCollapseButton").onclick = () => {
  const collapsed = !document.body.hasAttribute("data-collapsed");
  setCollapsed(collapsed);
  chrome.storage.local.set({ controlBarCollapsed: collapsed }).catch(() => {});
};
chrome.storage.local.get("controlBarCollapsed").then(saved => setCollapsed(saved.controlBarCollapsed === true)).catch(() => {});
chrome.runtime.onMessage.addListener((event, sender, sendResponse) => {
  if (event?.type === "AUDIO_LEVEL" && sender?.id === chrome.runtime.id && levelSenders.includes(sender.url)) { showLevel(event.level); return; }
  const fromBackground = sentByBackground(sender);
  if (!fromBackground) return;
  if (event.target === "floatingbar" && event.type === "HIDE_FOR_CAPTURE" && event.barTabId === barTabId) {
    blankForCapture().then(() => sendResponse({ ok: true })).catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (event.type === "STATE_CHANGED" && event.state) {
    if (event.state.barVisible === true && current.barVisible !== true) hiddenForCapture = false;
    applyState(event.state);
  }
});
setInterval(updateTimer, 250);
try {
  await themeReady;
  barTabId = embedded ? Number(new URLSearchParams(location.hash.slice(1)).get("tab")) : (await chrome.tabs.getCurrent())?.id;
  if (embedded) {
    document.documentElement.dataset.embedded = "true";
    tellHost({ type: "scheme", value: document.documentElement.dataset.theme });
  }
  const result = await api("INIT_FLOATING_BAR");
  if (!result.barSafe) throw new Error("Die Steuerung kann gerade nicht sicher angezeigt werden.");
  ready = true;
  applyState(result.state || result);
} catch (error) { message(error.message, true); }
