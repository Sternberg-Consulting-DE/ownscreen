// The dock and the stage are a view of the recorder's own controls (#captureMode,
// #source and the selected area). A picture is taken only after you pick a source here
// or asked for previews before; listing the sources never captures anything.
(() => {
  const get = id => document.getElementById(id);
  const invoke = window.__TAURI__.core.invoke;
  const stage = get("stage"),
    source = get("source"),
    mode = get("captureMode"),
    canvas = get("stageShot"),
    picker = get("windowPicker"),
    toggle = get("togglePreview"),
    area = get("areaButton");
  const items = [...get("dock").querySelectorAll("input, button")];
  const radios = items.filter(item => item.type === "radio");
  const KEY = "desktop.preview";
  let previews = localStorage.getItem(KEY) === "on",
    kind = "screen",
    sources = [],
    offered = "",
    picture,
    pictureId = "",
    revision = 0,
    listed = "";

  for (const height of [14, 26, 40, 22, 54, 34, 62, 30, 46, 20, 58, 28, 40, 18, 30, 12]) {
    const bar = document.createElement("i");
    bar.style.height = height + "px";
    bar.style.animationDelay = get("stageWave").children.length * 70 + "ms";
    get("stageWave").append(bar);
  }

  const idle = () => document.body.dataset.status === "idle";
  const isDisplay = id => id.startsWith("display-");
  const isWindow = id => id.startsWith("window-");
  const ids = () => sources.map(item => item.id);
  const label = () => source.selectedOptions[0]?.textContent || "";
  const region = () => window.captureRegion().region;

  function current() {
    if (mode.value !== "screen") return mode.value;
    if (isWindow(source.value)) return "window";
    if (isDisplay(source.value)) return region() ? "area" : "screen";
    return kind;
  }
  // The list offers what the dock says: displays for Screen, windows for Window. The system
  // picker belongs to both, and a kind that does not exist here leaves nothing to separate.
  function offer(id = source.value) {
    const [own, other] = kind === "window" ? [isWindow, isDisplay] : [isDisplay, isWindow];
    const items = sources.some(item => own(item.id))
      ? sources.filter(item => !other(item.id))
      : sources;
    const key = JSON.stringify(items.map(item => [item.id, item.name]));
    if (key !== offered)
      source.replaceChildren(
        new Option("Choose a source", ""),
        ...items.map(item => new Option(item.name, item.id)),
      );
    offered = key;
    source.value = items.some(item => item.id === id) ? id : "";
  }
  function pick(id) {
    const before = source.value;
    if (isWindow(id) || isDisplay(id)) kind = isWindow(id) ? "window" : "screen";
    offer(id);
    if (source.value !== before) source.dispatchEvent(new Event("change", { bubbles: true }));
  }
  window.listSources = (items, id = "") => {
    sources = [...items];
    offer(id);
    if (idle()) render();
  };
  window.pickSource = pick;
  function setPreviews(on) {
    previews = on;
    localStorage.setItem(KEY, on ? "on" : "off");
  }

  // One still of a source, scaled down so a 5K display does not stay in memory.
  async function still(id, limit) {
    const image = await window.sourceStill(id);
    const scale = Math.min(1, limit / image.naturalWidth);
    const copy = document.createElement("canvas");
    copy.width = Math.max(1, Math.round(image.naturalWidth * scale));
    copy.height = Math.max(1, Math.round(image.naturalHeight * scale));
    copy.getContext("2d").drawImage(image, 0, 0, copy.width, copy.height);
    return copy;
  }
  function drop() {
    revision++;
    picture = null;
    pictureId = "";
    canvas.hidden = true;
    canvas.width = canvas.height = 1;
    stage.dataset.shot = "false";
    get("stageFrame").style.removeProperty("--ratio");
  }
  function draw() {
    const { width, height } = picture;
    const context = canvas.getContext("2d");
    canvas.width = width;
    canvas.height = height;
    canvas.setAttribute("aria-label", "Preview of " + label());
    canvas.hidden = false;
    stage.dataset.shot = "true";
    get("stageFrame").style.setProperty("--ratio", String(width / height));
    context.drawImage(picture, 0, 0);
    const chosen = region();
    if (!chosen) return;
    const scale = width / chosen.sourceWidth;
    const box = [chosen.x, chosen.y, chosen.width, chosen.height].map(n => n * scale);
    context.fillStyle = "rgba(5, 8, 20, 0.6)";
    context.fillRect(0, 0, width, height);
    context.drawImage(picture, ...box, ...box);
    context.lineWidth = Math.max(2, width / 400);
    context.strokeStyle = "#ffffff";
    context.strokeRect(...box);
  }
  async function show() {
    const id = source.value;
    if (!previews || mode.value !== "screen" || !(isDisplay(id) || isWindow(id))) return drop();
    if (pictureId === id) {
      if (picture) draw();
      return;
    }
    drop();
    pictureId = id;
    const request = revision;
    stage.dataset.shot = "loading";
    try {
      const result = await still(id, 1600);
      if (request !== revision) return;
      picture = result;
      draw();
    } catch {
      // The illustration stays; starting a recording reports why the source is unavailable.
      if (request === revision) stage.dataset.shot = "false";
    }
  }

  // Window cards. A picture is taken only for cards in view, one after the other.
  const waiting = [];
  let filling = false;
  const inView = new IntersectionObserver(
    entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        inView.unobserve(target);
        waiting.push(target);
      }
      void fill();
    },
    { root: picker },
  );
  async function fill() {
    if (filling) return;
    filling = true;
    while (waiting.length) {
      const card = waiting.shift();
      if (!card.isConnected || picker.hidden || !idle()) continue;
      try {
        card.querySelector(".thumb").replaceChildren(await still(card.value, 480));
      } catch {
        // A window can close while the list is open. Its card keeps the icon.
      }
    }
    filling = false;
  }
  function choices(open) {
    picker.hidden = !open;
    const windows = [...source.options].filter(option => isWindow(option.value));
    const key = open ? previews + windows.map(option => option.value).join() : "";
    if (key === listed) return;
    listed = key;
    inView.disconnect();
    picker.replaceChildren();
    for (const option of open ? windows : []) {
      const [app, ...rest] = option.textContent.split(" · ");
      const card = document.createElement("button"),
        thumb = document.createElement("span"),
        icon = document.createElement("span"),
        title = document.createElement("span"),
        name = document.createElement("small");
      card.type = "button";
      card.className = "window-card";
      card.value = option.value;
      card.title = option.textContent;
      thumb.className = "thumb";
      icon.className = "i";
      icon.dataset.icon = "app-window";
      title.textContent = rest.join(" · ") || app;
      name.textContent = rest.length ? app : "";
      thumb.append(icon);
      card.append(thumb, title, name);
      card.onclick = () => {
        pick(option.value);
        source.focus();
      };
      picker.append(card);
      if (previews) inView.observe(card);
    }
  }

  const names = {
    screen: "Entire screen",
    window: "App window",
    area: "Selected area",
    audio: "Audio only",
    camera: "Camera only",
  };
  function render() {
    const scene = current();
    const selected = source.value;
    if (selected && mode.value === "screen") kind = scene === "area" ? "screen" : scene;
    offer();
    for (const radio of radios) radio.checked = radio.value === scene;
    area.setAttribute("aria-pressed", String(scene === "area"));
    stage.dataset.scene = scene === "area" ? "screen" : scene;
    const live = document.body.classList.contains("taking");
    const choosing = idle() && scene === "window" && !selected && ids().some(isWindow);
    get("stageTag").textContent = choosing
      ? "Choose a window"
      : live && selected && mode.value === "screen"
        ? label()
        : names[scene];
    choices(choosing);
    toggle.hidden =
      !idle() ||
      mode.value !== "screen" ||
      !(choosing || isDisplay(selected) || isWindow(selected));
    toggle.textContent = previews ? "Hide preview" : "Show preview";
    if (live) drop();
    else if (idle()) void show();
  }
  window.stageChanged = () => {
    render();
    const root = document.documentElement;
    if (!idle() || "ready" in root.dataset) return;
    requestAnimationFrame(() => requestAnimationFrame(() => (root.dataset.ready = "")));
  };
  // Seconds left before the start, or nothing.
  window.stageCountdown = seconds => {
    get("countdownNumber").hidden = !seconds;
    get("countdownNumber").textContent = seconds || "";
  };
  // The main display is ready to record as soon as the app opens.
  window.preselectSource = () => {
    const display = ids().find(isDisplay);
    if (kind === "screen" && mode.value === "screen" && !source.value && display)
      source.value = display;
  };

  function choose(next) {
    if (localStorage.getItem(KEY) !== "off") setPreviews(true);
    if (next === "audio" || next === "camera") {
      if (mode.value === next) return;
      mode.value = next;
      mode.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    if (mode.value !== "screen") {
      mode.value = "screen";
      mode.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (next === "screen") window.clearRegion();
    kind = next === "area" ? "screen" : next;
    const wanted = next === "window" ? isWindow : isDisplay;
    const available = ids();
    if (next === "window" || !wanted(source.value)) {
      const fallback = available.includes("portal") ? "portal" : "";
      pick(next === "window" ? fallback : available.find(isDisplay) || fallback);
    }
    render();
    if (next !== "area") return;
    if (isDisplay(source.value)) get("previewSource").click();
    else get("status").textContent = "Areas need a display. Choose one from the list first.";
  }
  // Window again returns to the list of windows.
  for (const radio of radios) radio.onclick = () => choose(radio.value);
  area.onclick = () => choose("area");
  // One Tab stop. Arrow keys follow the visible order, where radios alone would skip the
  // buttons between them. Area and Chrome tab open a dialog, so they wait for Enter.
  for (const item of items) if (item.type !== "radio") item.tabIndex = -1;
  get("dock").onkeydown = event => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = items.at((items.indexOf(event.target) + step) % items.length);
    next.focus();
    if (next.type === "radio") next.click();
  };
  toggle.onclick = () => {
    setPreviews(!previews);
    render();
  };
  get("refresh").addEventListener("click", drop);
  window.addEventListener("ownscreen-meeting-armed", () => {
    kind = "window";
  });
  get("saveFolder").onclick = () => window.openDesktopSettings(get("storageSettings"));
})();
