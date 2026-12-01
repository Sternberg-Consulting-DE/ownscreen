// This function also runs as an isolated script in a page through chrome.scripting.
// Keep its DOM work self-contained.
export function renderRecordingCountdown({ token, seconds }) {
  // Self-contained: the allowed durations are checked by the caller.
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 10 || !token) return 0;
  const marker = "data-ownscreen-recording-countdown";
  document.querySelector(`[${marker}]`)?.remove();
  const host = document.createElement("div");
  host.setAttribute(marker, token);
  host.setAttribute("popover", "manual");
  const shadow = host.attachShadow({ mode: "open" });
  const style = new CSSStyleSheet();
  style.replaceSync(`
    :host {
      all: initial !important; position: fixed !important; inset: 0 !important;
      width: 100% !important; height: 100% !important; margin: 0 !important;
      padding: 0 !important; border: 0 !important; background: transparent !important;
      pointer-events: none !important; z-index: 2147483647 !important;
      display: grid !important; place-content: center !important;
      justify-items: center !important; gap: 2vmin !important;
    }
    p, output {
      color: #fff; text-align: center;
      /* Readable on any page: dark outline plus a soft shadow. The caption
         gets the same outline width as the big number. */
      -webkit-text-stroke: calc(clamp(120px, 34vmin, 360px) * .03) #3a3f47; paint-order: stroke fill;
      text-shadow: 0 0 .12em #2a2e3566, 0 .04em .3em #2a2e3559;
    }
    p { margin: 0; font: 800 clamp(22px, 5vmin, 48px)/1.2 system-ui, sans-serif; }
    output {
      display: block; min-width: 1em;
      font: 800 clamp(120px, 34vmin, 360px)/1 system-ui, sans-serif;
      font-variant-numeric: tabular-nums;
    }`);
  shadow.adoptedStyleSheets = [style];
  const caption = document.createElement("p");
  caption.textContent = ({ de: "Aufnahme startet in …", en: "Recording starting in …", fr: "L’enregistrement commence dans …", es: "La grabación empieza en …" })[navigator.language.split("-")[0]] || "Recording starting in …";
  const count = document.createElement("output");
  count.setAttribute("aria-live", "polite");
  shadow.append(caption, count);
  const until = Date.now() + seconds * 1000;
  count.value = String(seconds);
  document.documentElement.append(host);
  try { host.showPopover(); } catch { host.removeAttribute("popover"); }
  const tick = setInterval(() => {
    const remaining = Math.ceil((until - Date.now()) / 1000);
    if (!host.isConnected || remaining <= 0) {
      clearInterval(tick);
      host.remove();
    } else if (count.value !== String(remaining)) count.value = String(remaining);
  }, 80);
  return until;
}

export async function removeRecordingCountdown(token) {
  const host = document.querySelector("[data-ownscreen-recording-countdown]");
  if (host?.getAttribute("data-ownscreen-recording-countdown") !== token) return;
  host.remove();
  // Let the removal paint before the engine samples fresh capture frames.
  await new Promise(resolve => {
    const timeout = setTimeout(resolve, 150);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timeout); resolve(); }));
  });
}
