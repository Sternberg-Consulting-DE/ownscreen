(() => {
  const get = id => document.getElementById(id);
  const toggle = get("compact"),
    move = get("moveControls");
  const invoke = window.__TAURI__.core.invoke;
  const auto = get("autoCompact");
  auto.checked = localStorage.getItem("desktop.autoCompact") === "true";
  auto.onchange = () => localStorage.setItem("desktop.autoCompact", String(auto.checked));
  let started = false;
  let compact = false,
    active = false,
    pending = false;
  function render() {
    document.body.classList.toggle("compact", compact);
    get("compactTimer").hidden = !compact;
    toggle.hidden = !active && !compact;
    toggle.disabled = move.disabled = pending;
    toggle.textContent = compact ? "Studio" : "Compact";
    toggle.setAttribute("aria-pressed", String(compact));
    toggle.title = compact ? "Restore Studio" : "Show compact recording controls";
    if (!compact) move.hidden = true;
  }
  async function change(action) {
    if (pending) return;
    pending = true;
    render();
    try {
      const canMove = await invoke("compact_controls", { action });
      compact = action !== "restore";
      move.hidden = !compact || !canMove;
      if (action === "move") get("status").textContent = "Moved recording controls.";
    } catch (error) {
      get("status").textContent = String(error);
    } finally {
      pending = false;
      render();
    }
    // Stop or source loss can arrive while the OS is changing displays.
    if (!active && compact && action !== "restore") await change("restore");
  }
  toggle.onclick = () => change(compact ? "restore" : "collapse");
  move.onclick = () => change("move");
  window.compactPhase = phase => {
    const wasActive = active;
    active = ["live", "paused", "pausing", "starting"].includes(phase);
    render();
    toggle.hidden = !compact && !["live", "paused"].includes(phase);
    if (wasActive && !active && compact && !pending) change("restore");
    if (phase === "idle") started = false;
    if (phase === "paused") started = true;
    if (phase === "live" && !started) {
      started = true;
      if (auto.checked && !compact && !pending) change("collapse");
    }
  };
  get("liveName").onkeydown = event => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    }
  };
  window.addEventListener("keydown", event => {
    if (compact && event.key === "Escape" && !document.querySelector("dialog[open]"))
      change("restore");
  });
  window.restoreStudio = () => (compact ? change("restore") : Promise.resolve());
  window.addEventListener("ownscreen-restore", () => {
    if (compact) change("restore");
  });
  // A webview reload can lose the DOM while the native window stays small.
  if (innerHeight < 300) change("restore");
})();
