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

// Scrolls a panel that opened below its button into view as far as it goes, but
// never so far that the button itself leaves the top of the scroll area. Runs after
// the focused field was scrolled into view (controls.js), and brings the button back.
// Opened from the keyboard, the focused field stays in view even where the button then goes.
function reveal(panel, opener, keepField) {
  const scroller = panel.closest(".scroll");
  if (!scroller) return;
  const area = scroller.getBoundingClientRect(), above = opener.getBoundingClientRect().top - area.top;
  let delta = above < 0 ? above : Math.max(0, Math.min(panel.getBoundingClientRect().bottom - area.bottom, above));
  const field = keepField && panel.contains(document.activeElement) ? document.activeElement.getBoundingClientRect() : null;
  if (field) {
    // Respect the setup's scroll padding even while the reveal animation
    // still places the field slightly above its final position.
    const padding = parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0;
    delta = Math.min(Math.max(delta, field.bottom + padding - area.bottom), field.top - area.top);
  }
  scroller.scrollTop += delta;
}

// A closed picker hands the focus back to its button, unless a click put it elsewhere.
function returnFocus(opener, now) {
  if (now) opener.focus();
  else requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) opener.focus(); });
}

// onDeviceMenu: a device picker opened; onLayout: a picker opened or closed.
export function createStudio({ $, isPopup, onDeviceMenu = () => {}, onLayout = () => {} }) {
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
    // The sound level needs the microphone, so it runs only while Mic is on.
    if (visible && scene === "audio" && settings.microphone) void startLive("microphone", settings.microphoneDeviceId || "");
    else if (visible && scene === "camera") void startLive("camera", settings.cameraDeviceId || "");
    else stopLive();
  }

  // Quality and format open below the settings row, the device pickers above
  // the footer. One at a time; Escape or a click outside closes it.
  const pickers = [["qualityButton", "qualityPanel"], ["formatButton", "formatPanel"],
    ["microphoneDeviceButton", "microphoneDeviceMenu"], ["cameraDeviceButton", "cameraDeviceMenu"]];
  const openPicker = () => pickers.find(([, panel]) => !$(panel).hidden);
  // Returns the button of the picker it closed.
  function closePanels({ except = "", focus = false } = {}) {
    const open = openPicker();
    for (const [button, panel] of pickers) if (panel !== except) {
      $(panel).hidden = true;
      $(button).setAttribute("aria-expanded", "false");
    }
    if (!open || open[1] === except) return null;
    if (focus) returnFocus($(open[0]), true);
    onLayout();
    return $(open[0]);
  }
  for (const [button, panel] of pickers) $(button).addEventListener("click", event => {
    const open = $(panel).hidden;
    closePanels({ except: panel });
    $(panel).hidden = !open;
    $(button).setAttribute("aria-expanded", String(open));
    if (open && panel.endsWith("DeviceMenu")) onDeviceMenu();
    // The panel sits elsewhere in the Tab order, so its first field takes the focus.
    if (open) $(panel).querySelector("select, input, button")?.focus({ preventScroll: true });
    if (open && !panel.endsWith("DeviceMenu")) requestAnimationFrame(() => reveal($(panel), $(button), event.detail === 0));
    onLayout();
  });
  document.addEventListener("pointerdown", event => {
    const open = openPicker();
    if (!open || open.some(id => $(id).contains(event.target))) return;
    const opener = closePanels();
    if (opener) returnFocus(opener, false);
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
    // A long shortcut may end in an ellipsis beside the shutter; the title keeps it whole.
    if (shortcut) $("startShortcut").title = shortcut; else $("startShortcut").removeAttribute("title");
    $("shutterHint").hidden = !shortcut;
  }

  // Dock and Save to tooltips stay inside the scroll area: below their button when
  // there is no room above, and moved in from the edges (also up or down, over their
  // own button, where the area is too short for either side). Measured from the
  // layout boxes, so a running magnification of the dock does not change the result.
  function keepTipsInside(group, itemSelector, tipSelector, magnified) {
    const scroller = group.closest(".scroll") || document.documentElement;
    function placeTip(item) {
      const tip = item?.querySelector(tipSelector);
      if (!tip || item.closest("[hidden]")) return;
      const still = !magnified || matchMedia("(prefers-reduced-motion: reduce)").matches, grow = still ? 1 : 1.4, lift = still ? 0 : 4;
      const parent = item.offsetParent, bounds = parent.getBoundingClientRect(), area = scroller.getBoundingClientRect();
      const left = bounds.left + parent.clientLeft + item.offsetLeft, bottom = bounds.top + parent.clientTop + item.offsetTop + item.offsetHeight - lift;
      // The margin covers the overshoot of the dock's springy magnification.
      const margin = 12, top = Math.max(0, area.top) + margin, end = Math.min(innerHeight, area.bottom) - margin;
      const right = Math.min(document.documentElement.clientWidth, area.right) - margin, height = tip.offsetHeight;
      const aboveTop = bottom - (item.offsetHeight + 6) * grow - height, belowTop = bottom + 6 * grow;
      const above = aboveTop >= top || belowTop + height > end && aboveTop - top > end - belowTop - height;
      item.dataset.tipSide = above ? "above" : "below";
      const tipTop = above ? aboveTop : belowTop, settled = Math.max(top, Math.min(tipTop, end - height));
      const center = left + item.offsetWidth / 2, width = tip.offsetWidth;
      const start = Math.min(Math.max(center - width / 2, Math.max(0, area.left) + margin), right - width);
      item.style.setProperty("--tip-shift", `${(start - (center - width / 2)) / grow}px`);
      item.style.setProperty("--tip-rise", `${(settled - tipTop) / grow}px`);
    }
    group.addEventListener("pointerover", event => placeTip(event.target.closest?.(itemSelector)));
    group.addEventListener("focusin", event => placeTip(event.target.closest(itemSelector)));
    // Hidden tips are placed too, whenever a tip or the window changes size (a new
    // language, a shown dock), so none sticks out of the scroll area unseen.
    const items = [...group.querySelectorAll(itemSelector)], placeAll = () => items.forEach(placeTip);
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(placeAll);
      for (const item of items) { const tip = item.querySelector(tipSelector); if (tip) observer.observe(tip); }
    }
    addEventListener("resize", placeAll);
  }
  keepTipsInside($("sourceDock"), ".dock-item", ".dock-tip", true);
  keepTipsInside($("saveDestinations"), ".dest", ".dest-tip", false);

  addEventListener("pagehide", stopLive);
  if (!isPopup) snapshot = "failed";
  return { render, stopLive, closePanels, showShortcut };
}
