(() => {
  const get = id => document.getElementById(id);
  const dialog = get("desktop"),
    theme = get("appearance"),
    call = window.__TAURI__.core.invoke;
  const status = message => {
    get("settingsStatus").textContent = message;
  };
  const key = id => "desktop." + id;
  if (navigator.platform.startsWith("Mac")) {
    document.documentElement.dataset.platform = "mac";
    // An open dialog covers the header, so the space around it moves the window instead.
    for (const dialog of document.querySelectorAll("dialog")) dialog.dataset.tauriDragRegion = "";
  }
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
  for (const setting of ["background", "login"]) {
    const input = get(setting);
    input.onchange = () => set(setting, input.checked);
    if (setting !== "login" && localStorage.getItem(key(setting)) === "true") set(setting, true);
  }
  const shortcutStatus = get("shortcutStatus");
  const shortcuts = ["shortcut", "pauseShortcut"];
  const mac = navigator.platform.startsWith("Mac");
  const errors = new Map();
  for (const setting of shortcuts) {
    const input = get(setting);
    const select = get(setting + "Key");
    const preference = key(select.id);
    for (const modifiers of ["Alt+Shift+", "Control+Alt+"]) {
      for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
        const value = modifiers + letter;
        const label = value.replace("Alt", mac ? "Option" : "Alt").replaceAll("+", " + ");
        select.add(new Option(label, value));
      }
    }
    select.value = localStorage.getItem(preference) || "";
    if (!select.value) select.value = setting === "shortcut" ? "Alt+Shift+R" : "Alt+Shift+P";
    let saved = select.value;
    let active = false;
    async function change(enabled) {
      input.disabled = select.disabled = true;
      const binding = select.value;
      try {
        if (enabled || active) await call("desktop_setting", { setting, enabled, binding });
        active = enabled;
        saved = binding;
        localStorage.setItem(preference, saved);
        localStorage.setItem(key(setting), String(active));
        errors.delete(setting);
      } catch (error) {
        if (!active) localStorage.removeItem(key(setting));
        errors.set(setting, error.message || String(error));
      } finally {
        input.checked = active;
        select.value = saved;
        input.disabled = select.disabled = false;
        if (setting === "shortcut") {
          get("startShortcut").hidden = !active;
          get("startShortcut").textContent = select.selectedOptions[0].textContent;
        }
        shortcutStatus.textContent = [...errors.values()].join(" ");
        shortcutStatus.hidden = !errors.size;
        status(shortcutStatus.textContent);
      }
    }
    input.onchange = () => change(input.checked);
    select.onchange = () => change(active);
    if (localStorage.getItem(key(setting)) === "true") change(true);
  }
  window.addEventListener("ownscreen-pause", () => {
    if (document.body.classList.contains("live")) get("pause").click();
  });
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
    get("saveFolderName").textContent = path.split(/[\\/]/).filter(Boolean).at(-1) || path;
    get("saveFolder").title = path;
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
  function addUpdates() {
    const section = document.createElement("details");
    section.id = "desktopUpdates";
    const add = (tag, text, id) => {
      const item = document.createElement(tag);
      if (id) item.id = id;
      item.textContent = text;
      section.append(item);
      return item;
    };
    add("summary", "Desktop updates");
    add(
      "p",
      "Check GitHub for a signed desktop release. After verification, open the installer yourself from Downloads.",
    );
    const check = add("button", "Check for updates", "checkUpdate");
    const download = add("button", "Download installer", "downloadUpdate");
    const result = add("p", "", "updateResult");
    result.setAttribute("role", "status");
    download.hidden = true;
    let offer;
    async function run(save) {
      if (check.disabled || (save && !offer)) return;
      check.disabled = true;
      download.hidden = true;
      result.textContent = save ? "Downloading and verifying…" : "Checking signature…";
      try {
        if (save) {
          const path = await call("download_update", {
            version: offer.version,
            sha256: offer.package.sha256,
          });
          result.textContent =
            "Verified installer saved to " +
            path +
            ". Finish recording and quit OwnScreen before installing.";
          return;
        }
        offer = await call("check_update");
        if (!offer) {
          result.textContent = "No newer signed release is available.";
          return;
        }
        result.textContent =
          "Signed release " +
          offer.version +
          " · " +
          offer.filename +
          " · " +
          (offer.package.bytes / 1048576).toFixed(1) +
          " MiB";
        download.hidden = false;
      } catch (error) {
        result.textContent = error.message || String(error);
      } finally {
        if (download.hidden) offer = null;
        check.disabled = false;
      }
    }
    check.onclick = () => run(false);
    download.onclick = () => run(true);
    get("settingsHelp").prepend(section);
  }
  window.openDesktopSettings = async section => {
    if (document.querySelector("dialog[open]")) return;
    await window.restoreStudio();
    if (document.querySelector("dialog[open]")) return;
    if (!get("desktopUpdates")) addUpdates();
    dialog.showModal();
    void window.connections.check(["codex", "speech"]);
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
    if (document.body.classList.contains("live")) return get("record").click();
    window.closeGuide();
    if (document.querySelector("dialog[open]")) return;
    if (get("record").disabled) get("source").focus();
    else get("record").click();
  });
})();
