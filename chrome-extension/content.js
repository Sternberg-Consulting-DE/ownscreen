// Isolated-world helpers only; no recording controls are inserted into the page.
(() => {
  if (globalThis.__sternbergPageCapture) return;
  let original, regionResizeListener;
  const documentHeight = () => document.scrollingElement?.scrollHeight || innerHeight;
  const panelRect = panel => {
    const rect = panel.getBoundingClientRect();
    return { x: rect.left + panel.clientLeft, y: rect.top + panel.clientTop,
      width: panel.clientWidth, height: panel.clientHeight };
  };
  function primaryScrollPanel(elements) {
    if (documentHeight() > innerHeight + 1) return null;
    let best = null, area = innerWidth * innerHeight / 2;
    for (const element of elements) {
      if (element.scrollHeight <= element.clientHeight + 1) continue;
      const rect = panelRect(element);
      const size = rect.width * rect.height;
      if (size <= area || rect.x < 0 || rect.y < 0 ||
        rect.x + rect.width > innerWidth || rect.y + rect.height > innerHeight) continue;
      if (!/^(auto|scroll|overlay)$/.test(getComputedStyle(element).overflowY)) continue;
      best = element;
      area = size;
    }
    return best;
  }
  const captureMetrics = () => {
    const panel = original?.panel;
    return panel ? { ...metrics(), y: panel.scrollTop, totalHeight: panel.scrollHeight, panel: panelRect(panel) } : metrics();
  };
  const metrics = () => ({ width: innerWidth, height: innerHeight,
    totalHeight: documentHeight(),
    dpr: devicePixelRatio, x: scrollX, y: scrollY, title: document.title, url: location.href });
  globalThis.__sternbergPageCapture = {
    metrics,
    watchRegion() {
      if (regionResizeListener) removeEventListener("resize", regionResizeListener);
      regionResizeListener = () => chrome.runtime.sendMessage({ target: "background", type: "REGION_VIEWPORT_CHANGED", width: innerWidth, height: innerHeight }).catch(() => {});
      addEventListener("resize", regionResizeListener, { passive: true });
      return metrics();
    },
    unwatchRegion() {
      if (regionResizeListener) removeEventListener("resize", regionResizeListener);
      regionResizeListener = null;
      return true;
    },
    selectRegion(text) {
      return new Promise(resolve => {
        const host = document.createElement("div");
        host.style.cssText = "position:fixed;inset:0;z-index:2147483647;cursor:crosshair;touch-action:none";
        const shadow = host.attachShadow({ mode: "closed" });
        const shade = document.createElement("div"), selection = document.createElement("div"), hint = document.createElement("div");
        shade.style.cssText = "position:absolute;inset:0;background:rgba(0,0,0,.22)";
        selection.style.cssText = "position:absolute;border:2px solid #5788ff;background:rgba(87,136,255,.1);display:none;box-sizing:border-box";
        hint.style.cssText = "position:absolute;top:16px;left:50%;transform:translateX(-50%);padding:10px 16px;border-radius:8px;background:#fff;color:#202735;font:14px system-ui,sans-serif;box-shadow:0 2px 16px #0003;white-space:nowrap";
        hint.textContent = typeof text === "string" && text ? text : "Bereich mit der Maus aufziehen · Esc zum Abbrechen";
        shadow.append(shade, selection, hint); document.documentElement.append(host);
        let start;
        const done = rect => { document.removeEventListener("keydown", keydown, true); host.remove(); resolve(rect); };
        const keydown = event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); done(null); } };
        document.addEventListener("keydown", keydown, true);
        host.addEventListener("pointerdown", event => {
          if (event.button !== 0) return;
          event.preventDefault(); event.stopPropagation();
          start = { x: Math.max(0, event.clientX), y: Math.max(0, event.clientY) };
          host.setPointerCapture(event.pointerId); selection.style.display = "block";
        });
        const rectFor = event => ({ x: Math.min(start.x, Math.max(0, event.clientX)), y: Math.min(start.y, Math.max(0, event.clientY)),
          width: Math.min(innerWidth, Math.abs(event.clientX - start.x)), height: Math.min(innerHeight, Math.abs(event.clientY - start.y)), viewportWidth: innerWidth, viewportHeight: innerHeight });
        host.addEventListener("pointermove", event => {
          if (!start) return;
          const rect = rectFor(event);
          Object.assign(selection.style, { left: rect.x + "px", top: rect.y + "px", width: rect.width + "px", height: rect.height + "px" });
        });
        host.addEventListener("pointerup", event => {
          if (!start) return;
          const rect = rectFor(event);
          if (rect.width < 4 || rect.height < 4) { start = null; selection.style.display = "none"; return; }
          done(rect);
        });
      });
    },
    prepare() {
      if (original) this.restore();
      const elements = document.querySelectorAll("body *");
      const panel = primaryScrollPanel(elements);
      const scroller = panel || document.scrollingElement || document.documentElement;
      original = { panel, x: panel ? panel.scrollLeft : scrollX, y: panel ? panel.scrollTop : scrollY, elements: [], styles: [] };
      for (const [property, value] of [["scroll-behavior", "auto"], ["scroll-snap-type", "none"]]) {
        original.styles.push([scroller, property, scroller.style.getPropertyValue(property), scroller.style.getPropertyPriority(property)]);
        scroller.style.setProperty(property, value, "important");
      }
      for (const element of elements) {
        if (panel && (!panel.contains(element) || element === panel)) continue;
        const style = getComputedStyle(element);
        if (["fixed", "sticky"].includes(style.position) && element.getBoundingClientRect().height > 0)
          original.elements.push([element, element.style.getPropertyValue("visibility"), element.style.getPropertyPriority("visibility")]);
      }
      return this.scroll(0);
    },
    captureMetrics,
    scroll(y) {
      if (!original) throw new Error("Page capture is not prepared");
      for (const [element, value, priority] of original.elements) {
        if (y > 0) element.style.setProperty("visibility", "hidden", "important");
        else if (value) element.style.setProperty("visibility", value, priority);
        else element.style.removeProperty("visibility");
      }
      const scroller = original.panel || window;
      scroller.scrollTo({ left: 0, top: y, behavior: "instant" });
      return captureMetrics();
    },
    restore() {
      if (!original) return;
      for (const [element, value, priority] of original.elements) {
        if (value) element.style.setProperty("visibility", value, priority);
        else element.style.removeProperty("visibility");
      }
      for (const [element, property, value, priority] of original.styles) {
        if (value) element.style.setProperty(property, value, priority);
        else element.style.removeProperty(property);
      }
      const scroller = original.panel || window;
      scroller.scrollTo({ left: original.x, top: original.y, behavior: "instant" });
      original = null;
    },
  };
})();
