// Hosts the recording bar inside the page: Chrome extensions cannot open a
// window without a frame, so the bar is a transparent frame with a drag grip.
(() => {
  if (globalThis.__ownscreenBarHost) return;
  const origin = new URL(chrome.runtime.getURL("")).origin;
  // position and placed are the pill's top-left corner. The frame around it
  // also holds the colour row and messages above, so the pill stays where the
  // user put it when those appear.
  let width = 330, host, frame, grip, position = null, placed = { x: 0, y: 0 }, height = 68, bar = { left: 0, top: 0 }, shield = null;
  // The host and the drag shield sit in the page itself, where a page rule such
  // as div{z-index:1!important} would otherwise move, hide or bury them below
  // the drawing canvas. Everything inside the closed shadow root is out of reach.
  function pin(element, styles) {
    for (const [property, value] of Object.entries(styles)) element.style.setProperty(property, value, "important");
  }
  // Above Chrome's "… is sharing your screen" notice at the bottom of the screen.
  const BOTTOM_GAP = 72;
  function place() {
    if (!host) return;
    const maxX = Math.max(0, innerWidth - width), maxY = Math.max(0, innerHeight - height);
    const wanted = position ? { x: position.x - bar.left, y: position.y - bar.top } : { x: Math.round(maxX / 2), y: maxY - BOTTOM_GAP };
    const frameAt = { x: Math.min(maxX, Math.max(0, wanted.x)), y: Math.min(maxY, Math.max(0, wanted.y)) };
    placed = { x: frameAt.x + bar.left, y: frameAt.y + bar.top };
    pin(host, { transform: `translate(${frameAt.x}px,${frameAt.y}px)` });
  }
  // The bar leaves out its drawing tools when the page is too narrow and lets
  // its messages scroll when it is too short.
  // It is told again with every size it reports, so a message sent before the
  // bar listened is not lost.
  function sendRoom() {
    frame?.contentWindow?.postMessage({ type: "room", width: innerWidth, height: innerHeight }, origin);
  }
  function onResize() { sendRoom(); place(); }
  function onMessage(event) {
    if (!frame || event.source !== frame.contentWindow || event.origin !== origin) return;
    const data = event.data || {};
    if (data.type === "size" && Number.isFinite(data.height)) {
      const number = (value, min, max, fallback) => Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
      height = number(data.height, 40, Math.max(40, innerHeight), height);
      width = number(data.width, 100, Math.max(100, innerWidth), width);
      bar = { left: number(data.barLeft, 0, width, 0), top: number(data.barTop, 0, height, 0) };
      frame.style.height = `${height}px`;
      frame.style.width = `${width}px`;
      pin(host, { width: `${width}px` });
      // The grip covers the handle and the timer but never the buttons next to it.
      const area = data.grip || {};
      Object.assign(grip.style, { left: `${number(area.x, 0, width, 6)}px`, top: `${number(area.y, 0, height, 6)}px`,
        width: `${number(area.width, 20, 160, 92)}px`, height: `${number(area.height, 20, 80, 52)}px` });
      sendRoom();
      place();
    } else if (data.type === "scheme" && ["light", "dark"].includes(data.value)) {
      // A frame is only transparent when both sides use the same color scheme.
      frame.style.colorScheme = data.value;
    }
  }
  function destroy() {
    removeEventListener("message", onMessage);
    removeEventListener("resize", onResize);
    host?.remove();
    shield?.remove();
    host = frame = grip = shield = null;
  }
  function show(url) {
    // Pause and resume ask for the bar again; an intact bar must not flicker.
    if (host?.isConnected && frame?.src.split("&key=")[0] === url.split("&key=")[0]) return `kept:${new URLSearchParams(frame.src.split("#")[1]).get("key") || ""}`;
    destroy();
    host = document.createElement("div");
    pin(host, { all: "initial", position: "fixed", left: "0", top: "0", width: `${width}px`, "z-index": "2147483647" });
    frame = document.createElement("iframe");
    frame.title = "OwnScreen";
    frame.style.cssText = `display:block;border:0;width:${width}px;height:${height}px;background:transparent;color-scheme:light`;
    frame.src = url;
    // The grip belongs to the page, not the frame: only here do pointer
    // coordinates stay reliable while the frame itself is moving.
    grip = document.createElement("div");
    grip.title = "OwnScreen";
    grip.style.cssText = "position:absolute;left:6px;top:6px;width:92px;height:52px;border-radius:16px 0 0 16px;cursor:grab;touch-action:none";
    // While dragging, a clear layer over the whole page receives the pointer:
    // at the edge of the page the bar stops while the pointer goes on, and a
    // release over the bar's own frame would otherwise never reach this page.
    let grabbed = null;
    function move(event) {
      if (!grabbed) return;
      position = { x: event.clientX - grabbed.x, y: event.clientY - grabbed.y };
      place();
    }
    function release() {
      if (!grabbed) return;
      grabbed = null; grip.style.cursor = "grab";
      shield?.remove(); shield = null;
      position = { ...placed };
      chrome.storage.local.set({ controlBarPosition: position }).catch(() => {});
    }
    function listen(target) {
      target.addEventListener("pointermove", move);
      for (const type of ["pointerup", "pointercancel"]) target.addEventListener(type, release);
    }
    grip.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      grabbed = { x: event.clientX - placed.x, y: event.clientY - placed.y };
      shield?.remove();
      shield = document.createElement("div");
      pin(shield, { all: "initial", position: "fixed", inset: "0", "z-index": "2147483647", cursor: "grabbing", "touch-action": "none" });
      listen(shield);
      document.documentElement.append(shield);
      grip.setPointerCapture(event.pointerId);
      grip.style.cursor = "grabbing";
      event.preventDefault();
    });
    listen(grip);
    host.attachShadow({ mode: "closed" }).append(frame, grip);
    document.documentElement.append(host);
    addEventListener("message", onMessage);
    addEventListener("resize", onResize);
    place();
    chrome.storage.local.get("controlBarPosition").then(saved => {
      const stored = saved.controlBarPosition;
      if (Number.isFinite(stored?.x) && Number.isFinite(stored?.y)) { position = { x: stored.x, y: stored.y }; place(); }
    }).catch(() => {});
    return true;
  }
  // Esc on the page ends drawing in recording-overlay.js; the bar shows the pointer again.
  function annotationStopped() { frame?.contentWindow?.postMessage({ type: "annotation-stopped" }, origin); }
  globalThis.__ownscreenBarHost = { show, destroy, annotationStopped };
})();
