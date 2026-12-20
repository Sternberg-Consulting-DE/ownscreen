(() => {
  const get = id => document.getElementById(id);
  const dialog = get("desktop"),
    theme = get("appearance"),
    call = window.__TAURI__.core.invoke;
  const status = message => {
    get("settingsStatus").textContent = message;
  };
  const key = id => "desktop." + id;
  theme.value = localStorage.getItem(key("appearance")) || "system";
  document.documentElement.dataset.theme = theme.value;
  theme.onchange = () => {
    document.documentElement.dataset.theme = theme.value;
    localStorage.setItem(key("appearance"), theme.value);
  };
  async function set(setting, enabled) {
    const input = get(setting);
    input.disabled = true;
    try {
      await call("desktop_setting", { setting, enabled });
      input.checked = enabled;
      if (setting !== "login") localStorage.setItem(key(setting), String(enabled));
      status("");
    } catch (error) {
      input.checked = !enabled;
      if (enabled) localStorage.removeItem(key(setting));
      status(error.message || String(error));
    } finally {
      input.disabled = false;
    }
  }
  for (const setting of ["background", "login", "shortcut"]) {
    const input = get(setting);
    input.onchange = () => set(setting, input.checked);
    if (setting !== "login" && localStorage.getItem(key(setting)) === "true") set(setting, true);
  }
  get("settingsButton").onclick = async () => {
    if (document.querySelector("dialog[open]")) return;
    dialog.showModal();
    try {
      const [available, login] = await call("desktop_info");
      get("background").disabled = !available;
      get("login").checked = login;
    } catch (error) {
      status(error.message || String(error));
    }
  };
  get("closeSettings").onclick = () => dialog.close();
  window.addEventListener("ownscreen-stop", () => {
    if (document.body.classList.contains("live")) get("record").click();
  });
  window.addEventListener("ownscreen-toggle", () => {
    if (document.body.classList.contains("live")) get("record").click();
    else if (!document.querySelector("dialog[open]")) {
      if (get("record").disabled) get("source").focus();
      else get("record").click();
    }
  });
})();
