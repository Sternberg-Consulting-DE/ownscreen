// The Studio menu: the stage above the source dock pictures the chosen source,
// and the quality, format and device pickers open from compact controls.
// Only the tab is a real picture: a still taken with captureVisibleTab, which
// the toolbar click allows (activeTab). Everything else is an illustration.
// A live sound level or camera picture runs only when the browser already
// allows it; opening the menu never asks for a permission.
const WAVE = [14, 26, 40, 22, 54, 34, 62, 30, 46, 20, 58, 28, 40, 18, 30, 12];
export const REGION_SOURCES = ["tab", "screen", "window"];
const LONG_PRESS_MS = 500;

async function permitted(name) {
  try { return (await navigator.permissions.query({ name })).state === "granted"; }
  catch { return false; } // Firefox may not know the name; then the illustration stays.
}

export function createStudio({ $, isPopup }) {
  const stage = $("stage"), snapshotImage = $("stageSnapshot"), cameraVideo = $("stageCamera");
  const bars = WAVE.map((height, index) => {
    const bar = document.createElement("i");
    bar.style.height = `${height}px`;
    bar.style.animationDelay = `${index * 70}ms`;
    return bar;
  });
  $("stageWave").replaceChildren(...bars);
  let snapshot = "idle", live = null;

  async function takeSnapshot() {
    snapshot = "loading";
    try {
      if (typeof globalThis.chrome?.tabs?.captureVisibleTab !== "function") throw new Error("No tab capture");
      const url = await chrome.tabs.captureVisibleTab({ format: "jpeg", quality: 70 });
      if (typeof url !== "string" || !url.startsWith("data:image/")) throw new Error("No picture");
      snapshotImage.src = url;
      await snapshotImage.decode();
      snapshotImage.hidden = false;
      snapshot = "done";
    } catch {
      // Chrome pages, the Web Store and Firefox restrictions keep the drawn page.
      snapshotImage.removeAttribute("src");
      snapshotImage.hidden = true;
      snapshot = "failed";
    }
    stage.dataset.snapshot = snapshot;
    $("snapshotBadge").hidden = snapshot !== "done";
  }

  function stopLive() {
    if (!live) return;
    const { stream, context, frame } = live;
    live = null;
    stream?.getTracks().forEach(track => track.stop());
    if (frame) cancelAnimationFrame(frame);
    context?.close().catch(() => {});
    cameraVideo.srcObject = null;
    cameraVideo.hidden = true;
    for (const bar of bars) bar.style.transform = "";
    delete stage.dataset.live;
  }

  function showLevel(session, stream) {
    const context = new AudioContext(), analyser = context.createAnalyser();
    analyser.fftSize = 64;
    context.createMediaStreamSource(stream).connect(analyser);
    const levels = new Uint8Array(analyser.frequencyBinCount);
    session.context = context;
    const draw = () => {
      analyser.getByteFrequencyData(levels);
      bars.forEach((bar, index) => { bar.style.transform = `scaleY(${0.12 + 0.88 * levels[(index + 1) % levels.length] / 255})`; });
      session.frame = requestAnimationFrame(draw);
    };
    draw();
  }

  async function startLive(kind, deviceId) {
    const key = `${kind}:${deviceId}`;
    if (live?.key === key) return;
    stopLive();
    const session = live = { key };
    if (!await permitted(kind) || live !== session || !navigator.mediaDevices?.getUserMedia) return;
    const constraint = deviceId ? { deviceId } : true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia(kind === "camera" ? { video: constraint } : { audio: constraint });
      if (live !== session) { stream.getTracks().forEach(track => track.stop()); return; }
      session.stream = stream;
      stage.dataset.live = kind;
      if (kind === "camera") {
        cameraVideo.srcObject = stream;
        cameraVideo.hidden = false;
        cameraVideo.play().catch(() => {});
      } else showLevel(session, stream);
    } catch { if (live === session) stopLive(); }
  }

  // picked: the dock choice; settings: the capture options it stands for.
  function render({ picked, settings, visible, canSnapshot }) {
    const area = picked === "area" && REGION_SOURCES.includes(settings.source);
    const scene = area ? settings.source : ["screen", "window", "tab", "audio", "camera"].includes(picked) ? picked : "none";
    stage.dataset.scene = scene;
    stage.dataset.area = String(area);
    if (visible && canSnapshot && scene === "tab" && snapshot === "idle") void takeSnapshot();
    const bubble = $("stageBubble");
    bubble.hidden = !settings.camera || !REGION_SOURCES.includes(scene);
    bubble.dataset.position = settings.cameraPosition || "bottom-right";
    if (visible && scene === "audio") void startLive("microphone", settings.microphoneDeviceId || "");
    else if (visible && scene === "camera") void startLive("camera", settings.cameraDeviceId || "");
    else stopLive();
  }

  // Quality and format open their pickers below the settings row, one at a time.
  const panels = [["qualityButton", "qualityPanel"], ["formatButton", "formatPanel"]];
  function closePanels(except = "") {
    for (const [button, panel] of panels) if (panel !== except) {
      $(panel).hidden = true;
      $(button).setAttribute("aria-expanded", "false");
    }
  }
  for (const [button, panel] of panels) $(button).addEventListener("click", () => {
    const open = $(panel).hidden;
    closePanels(panel);
    $(panel).hidden = !open;
    $(button).setAttribute("aria-expanded", String(open));
    if (open) requestAnimationFrame(() => $(panel).scrollIntoView({ block: "nearest" }));
  });

  // A long press on the microphone or camera pill opens its device picker
  // instead of switching it.
  for (const device of ["microphone", "camera"]) {
    const pill = $(device).closest("label");
    let timer = 0, pressed = false;
    const cancel = () => clearTimeout(timer);
    pill.addEventListener("pointerdown", event => {
      if (event.button !== 0 || $(device).disabled) return;
      pressed = false;
      timer = setTimeout(() => { pressed = true; $(`${device}DeviceButton`).click(); }, LONG_PRESS_MS);
    });
    for (const type of ["pointerup", "pointerleave", "pointercancel"]) pill.addEventListener(type, cancel);
    pill.addEventListener("click", event => { if (pressed) { pressed = false; event.preventDefault(); } }, true);
    pill.addEventListener("contextmenu", event => { if (pressed) event.preventDefault(); });
  }

  function showShortcut(shortcut) {
    $("startShortcut").textContent = shortcut || "";
    $("shutterHint").hidden = !shortcut;
  }

  addEventListener("pagehide", stopLive);
  if (!isPopup) snapshot = "failed";
  return { render, stopLive, closePanels, showShortcut };
}
