// This function also runs as an isolated script in a page through chrome.scripting.
// Keep its DOM work self-contained.
export function renderRecordingCountdown({ token, seconds }) {
  if (![3, 5, 10].includes(seconds) || !token) return 0;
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
      display: grid !important; place-items: center !important;
    }
    output {
      display: block; min-width: 1em; text-align: center; color: #fff;
      font: 800 clamp(120px, 34vmin, 360px)/1 system-ui, sans-serif;
      font-variant-numeric: tabular-nums;
      /* Bare digits, readable on any page: dark outline plus a soft shadow. */
      -webkit-text-stroke: .03em #151921; paint-order: stroke fill;
      text-shadow: 0 0 .12em #000a, 0 .04em .3em #0009;
    }
    }`);
  shadow.adoptedStyleSheets = [style];
  const count = document.createElement("output");
  count.setAttribute("aria-live", "polite");
  count.setAttribute("aria-label", ({ de: "Aufnahme beginnt in Sekunden", en: "Recording starts in seconds", fr: "Démarrage de l’enregistrement dans quelques secondes", es: "La grabación empieza en segundos" })[navigator.language.split("-")[0]] || "Recording starts in seconds");
  shadow.append(count);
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
