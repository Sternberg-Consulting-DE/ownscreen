import { initializeTheme } from "./theme.js";
import { localizeDocument } from "./i18n.js";
import { relayPointer, startDotField } from "./dot-field.js";
import { chromeSiteSettingsUrl, isVirtualDevice, mediaPermissionView, requestedKinds } from "./media-permission-state.js";

const $ = id => document.getElementById(id);
const kinds = requestedKinds(new URLSearchParams(location.search).get("kinds"));
const wants = kind => kinds.includes(kind);
const views = { ask: "askView", live: "liveView", denied: "deniedView", system: "systemView", missing: "missingView" };
const statuses = {};
let stream, audioContext, meterFrame, lastError, opening;
// The welcome page shows this page in a frame: it moves on instead of closing the tab.
const embedded = new URLSearchParams(location.search).has("embedded") && parent !== window;
const tellWelcome = message => parent.postMessage({ source: "ownscreen-permission", ...message }, location.origin);
if (embedded) {
  document.documentElement.dataset.embedded = "";
  $("doneButton").textContent = "Klingt gut, weiter";
  $("restartNote").hidden = true;
  // The content height, not scrollHeight: that never drops below the frame, so the frame could only grow.
  const main = document.querySelector("main");
  new ResizeObserver(() => tellWelcome({ height: main.offsetTop + main.offsetHeight })).observe(main);
  relayPointer(tellWelcome);
} else {
  startDotField();
}

$("pageTitle").textContent = wants("camera")
  ? wants("microphone") ? "OwnScreen braucht dein Mikrofon und deine Kamera" : "OwnScreen braucht deine Kamera"
  : "OwnScreen braucht dein Mikrofon";
for (const row of document.querySelectorAll(".prompt-row")) row.hidden = !wants(row.dataset.kind);
$("cameraPanel").hidden = !wants("camera");
$("microphonePanel").hidden = !wants("microphone");
for (const slot of document.querySelectorAll(".os-steps")) slot.append($("osSteps").content.cloneNode(true));

async function states() {
  const result = {};
  for (const kind of kinds) {
    if (!statuses[kind]) {
      statuses[kind] = await navigator.permissions.query({ name: kind });
      // Allowed later in Chrome's settings: the page follows by itself.
      statuses[kind].addEventListener("change", () => { lastError = null; render(); });
    }
    result[kind] = statuses[kind].state;
  }
  return result;
}
function show(view) {
  for (const [name, id] of Object.entries(views)) $(id).hidden = name !== view;
  // Picture and level meter answer the question: the drawing of Chrome's question goes away.
  document.querySelector(".guide").hidden = view === "live";
}
function stop() {
  cancelAnimationFrame(meterFrame);
  for (const track of stream?.getTracks() || []) track.stop();
  stream = null;
  audioContext?.close().catch(() => {});
  audioContext = null;
}
async function settings() { return (await chrome.storage.local.get("captureSettings")).captureSettings || {}; }
function constraints(saved) {
  const device = id => id ? { deviceId: { exact: id } } : true;
  return { audio: wants("microphone") && device(saved.microphoneDeviceId), video: wants("camera") && device(saved.cameraDeviceId) };
}
function meter(audio) {
  audioContext = new AudioContext();
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 512;
  audioContext.createMediaStreamSource(new MediaStream(audio)).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize), bar = $("microphoneLevel").firstElementChild;
  const draw = () => {
    analyser.getByteTimeDomainData(samples);
    const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value - 128)), 0);
    const level = Math.min(100, Math.round(peak / 128 * 160));
    bar.style.width = level + "%";
    $("microphoneLevel").setAttribute("aria-valuenow", String(level));
    meterFrame = requestAnimationFrame(draw);
  };
  draw();
}
async function fillSelect(select, kind, current) {
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === kind);
  select.replaceChildren(...devices.map((device, index) => new Option(device.label || `${select.id === "cameraSelect" ? "Kamera" : "Mikrofon"} ${index + 1}`, device.deviceId)));
  if (current && devices.some(device => device.deviceId === current)) select.value = current;
}
function markVirtual() {
  const select = $("microphoneSelect");
  $("virtualWarning").hidden = !isVirtualDevice(select.selectedOptions[0]?.textContent);
}
// Allowing in Chrome's question also fires the permission change: open once.
const ensureOpen = () => opening ||= openDevices().finally(() => { opening = null; });
async function openDevices() {
  stop();
  stream = await navigator.mediaDevices.getUserMedia(constraints(await settings()));
  if (stream.getVideoTracks().length) { $("cameraPreview").srcObject = stream; await $("cameraPreview").play().catch(() => {}); }
  if (stream.getAudioTracks().length) meter(stream.getAudioTracks());
  const active = track => track?.getSettings?.().deviceId || "";
  if (wants("microphone")) await fillSelect($("microphoneSelect"), "audioinput", active(stream.getAudioTracks()[0]));
  if (wants("camera")) await fillSelect($("cameraSelect"), "videoinput", active(stream.getVideoTracks()[0]));
  markVirtual();
  // The recorder that opened this page hears of success only for working devices.
  if ((!wants("microphone") || stream.getAudioTracks().length) && (!wants("camera") || stream.getVideoTracks().length))
    chrome.runtime.sendMessage({ target: "media-permission", type: "MEDIA_PERMISSION_GRANTED", kinds }).catch(() => {});
}
async function render() {
  const view = mediaPermissionView(await states(), lastError);
  if (view !== "live") stop();
  show(view);
  if (view === "live" && !stream) await ensureOpen().catch(error => { lastError = error; return render(); });
}
async function request() {
  try { lastError = null; await ensureOpen(); show("live"); }
  catch (error) { lastError = error; await render(); }
}
async function choose(select, key) {
  await chrome.storage.local.set({ captureSettings: { ...(await settings()), [key]: select.value } });
  markVirtual();
  $("deviceError").hidden = true;
  await (opening || Promise.resolve()).catch(() => {});
  await ensureOpen().catch(() => { $("deviceError").hidden = false; });
}

$("allowButton").addEventListener("click", request);
for (const button of document.querySelectorAll(".retry")) button.addEventListener("click", request);
$("settingsButton").addEventListener("click", () => chrome.tabs.create({ url: chromeSiteSettingsUrl(location.origin) }));
$("doneButton").addEventListener("click", async () => {
  stop();
  if (embedded) return tellWelcome({ done: true });
  const tab = await chrome.tabs.getCurrent(); if (tab?.id) await chrome.tabs.remove(tab.id); });
$("microphoneSelect").addEventListener("change", event => choose(event.target, "microphoneDeviceId"));
$("cameraSelect").addEventListener("change", event => choose(event.target, "cameraDeviceId"));
addEventListener("pagehide", stop);

initializeTheme().catch(() => {});
localizeDocument(document);
render();
