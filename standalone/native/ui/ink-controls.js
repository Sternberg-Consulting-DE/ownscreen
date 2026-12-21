(() => {
  const get = id => document.getElementById(id);
  const tools = get("inkTools"),
    compact = get("showInk");
  let live = false,
    pending = false;
  window.inkState = (draw, halo) => {
    get("pen").setAttribute("aria-pressed", String(draw));
    get("halo").setAttribute("aria-pressed", String(halo));
  };
  window.inkPhase = phase => {
    live =
      phase === "live" &&
      get("captureMode").value === "screen" &&
      get("source").value.startsWith("display-");
    tools.hidden = !live;
    compact.hidden = !live;
    if (!live) {
      window.inkState(false, false);
      get("undoInk").disabled = get("clearInk").disabled = get("closeInk").disabled = true;
    }
  };
  compact.onclick = async () => {
    await window.restoreStudio();
    if (live) get("pen").focus();
  };
  for (const button of tools.querySelectorAll("button")) {
    button.onclick = async () => {
      if (!live || pending) return;
      pending = true;
      const action = button.dataset.action;
      try {
        const mode = await window.__TAURI__.core.invoke("ink_control", { action });
        if (live) {
          window.inkState(mode.draw, mode.halo);
          get("undoInk").disabled =
            get("clearInk").disabled =
            get("closeInk").disabled =
              action === "close";
        }
      } catch (error) {
        get("status").textContent = String(error);
      } finally {
        pending = false;
      }
    };
  }
})();
