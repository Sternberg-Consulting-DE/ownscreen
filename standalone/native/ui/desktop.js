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
  const ask = get("askStorage");
  ask.checked = localStorage.getItem(key("ask")) === "true";
  ask.onchange = () => localStorage.setItem(key("ask"), String(ask.checked));
  let libraryKey = "",
    revision = 0;
  window.libraryKey = () => libraryKey;
  window.storageInfo = async action => {
    const request = ++revision;
    const result = await call("storage_folder", { action });
    if (!result || request !== revision) return false;
    const [path, free, custom] = result;
    const size = (free / 1073741824).toFixed(1) + " GB";
    get("storagePath").textContent = path + " · " + size + " available";
    const warning = get("spaceWarning");
    warning.hidden = free >= 2 * 1073741824;
    warning.textContent = warning.hidden
      ? ""
      : "Low storage. " + size + " remaining. Free space or choose another folder.";
    libraryKey = custom ? path + "|" : "";
    return true;
  };
  const folderAction = async action => {
    get("chooseStorage").disabled = get("defaultStorage").disabled = true;
    try {
      await window.storageInfo(action);
    } catch (error) {
      get("storagePath").textContent = String(error);
    } finally {
      get("chooseStorage").disabled = get("defaultStorage").disabled = false;
    }
  };
  get("chooseStorage").onclick = () => folderAction("choose");
  get("defaultStorage").onclick = () => folderAction("default");
  get("storageSettings").ontoggle = () => {
    if (get("storageSettings").open) folderAction("status");
  };
  window.storageReady = window.storageInfo("status").catch(error => {
    get("storagePath").textContent = String(error);
  });
  window.openDesktopSettings = async section => {
    if (document.querySelector("dialog[open]")) return;
    await window.restoreStudio();
    if (document.querySelector("dialog[open]")) return;
    dialog.showModal();
    if (section) {
      section.open = true;
      section.querySelector("summary").focus();
      section.scrollIntoView({ block: "nearest" });
    }
    try {
      const [available, login] = await call("desktop_info");
      get("background").disabled = !available;
      get("login").checked = login;
    } catch (error) {
      status(error.message || String(error));
    }
  };
  get("settingsButton").onclick = () => window.openDesktopSettings();
  const reset = get("resetDialog");
  const idle = () => !document.querySelector("form fieldset").disabled;
  get("restoreDefaults").onclick = () => {
    if (!idle()) return status("Finish recording before restoring defaults.");
    reset.showModal();
  };
  get("cancelReset").onclick = () => reset.close();
  get("applyReset").onclick = () => {
    reset.close();
    if (!idle()) return status("Finish recording before restoring defaults.");
    // Use the original HTML defaults and each control's normal persistence path.
    // Never clear shared storage, which also holds annotations and calendar IDs.
    for (const id of [
      "height",
      "fps",
      "bitrate",
      "cursor",
      "limit",
      "countdown",
      "faceX",
      "faceY",
      "faceSize",
      "faceRadius",
      "faceMirror",
      "filenameDate",
      "filenameClock",
      "appearance",
      "autoCompact",
      "askStorage",
      "warnAudio",
      "autoSpeech",
      "speechLanguage",
      "speechTimes",
    ]) {
      const field = get(id);
      if (field.type === "checkbox") field.checked = field.defaultChecked;
      else if (field.options)
        field.value = ([...field.options].find(o => o.defaultSelected) || field.options[0]).value;
      else field.value = field.defaultValue;
      field.dispatchEvent(new Event("change"));
    }
    status("Recording defaults restored.");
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
