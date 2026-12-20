(() => {
  const button = document.getElementById("calendarButton");
  const mac = navigator.platform.startsWith("Mac");
  document.getElementById("connect").hidden = !mac;
  if (!mac)
    document.getElementById("calendarHelp").textContent =
      "Detect active calls in Teams, Zoom, Slack, Webex and Discord. OwnScreen checks audio activity without listening to the call.";
  const dialog = document.getElementById("calendars");
  const accounts = document.getElementById("accounts");
  const message = document.getElementById("calendarMessage");
  const key = "ownscreen.calendars";
  const call = window.__TAURI__.core.invoke;
  const selected = () => (mac ? JSON.parse(localStorage.getItem(key) || "[]") : []);
  let refreshTimer,
    generation = 0;
  const detection = document.getElementById("detectCalls");
  const setDetection = async enabled => {
    detection.disabled = true;
    document.getElementById("disconnect").disabled = true;
    try {
      await call("meeting_detection", { enabled });
      localStorage.setItem("ownscreen.calls", String(enabled));
      detection.checked = enabled;
      message.textContent = enabled ? "Call detection is on." : "Call detection is off.";
      return true;
    } catch (error) {
      detection.checked = false;
      message.textContent = String(error);
      return false;
    } finally {
      detection.disabled = false;
      document.getElementById("disconnect").disabled = false;
    }
  };
  detection.onchange = () => setDetection(detection.checked);
  if (localStorage.getItem("ownscreen.calls") === "true") setDetection(true);
  button.hidden = false;
  button.onclick = () => {
    if (mac && !message.textContent) message.textContent = selected().length + " selected";
    dialog.showModal();
  };
  document.getElementById("connect").onclick = async () => {
    message.textContent = "Checking calendar access…";
    try {
      const items = await call("calendar_connect");
      accounts.replaceChildren();
      const current = selected();
      for (const [id, name] of items) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = id;
        input.checked = current.includes(id);
        label.append(input, name);
        accounts.append(label);
      }
      message.textContent = items.length
        ? "Select calendars and click Done."
        : "No calendars available.";
    } catch (error) {
      message.textContent = String(error);
    }
  };
  async function update() {
    try {
      await call("meeting_refresh");
    } catch (error) {
      message.textContent = String(error);
    }
  }
  async function sync(profiles) {
    const version = ++generation;
    clearTimeout(refreshTimer);
    try {
      await call("calendar_sync", { profiles });
    } catch (error) {
      message.textContent = String(error);
    }
    if (version === generation && profiles.length)
      refreshTimer = setTimeout(() => sync(selected()), 15 * 60000);
  }
  document.getElementById("apply").onclick = () => {
    if (accounts.children.length) {
      const ids = [...accounts.querySelectorAll("input:checked")].map(input => input.value);
      localStorage.setItem(key, JSON.stringify(ids));
      sync(ids);
    }
    dialog.close();
  };
  document.getElementById("disconnect").onclick = async () => {
    await window.disconnectAgendas();
    if (!(await setDetection(false))) return;
    accounts.replaceChildren();
    localStorage.removeItem(key);
    if (mac) sync([]);
    dialog.close();
  };
  window.addEventListener("ownscreen-meeting-changed", () => setTimeout(update, 200));
  window.addEventListener("ownscreen-meeting-armed", async () => {
    if (document.getElementById("refresh").disabled) return;
    document.getElementById("captureMode").value = "screen";
    document.getElementById("captureMode").onchange();
    await window.refresh();
    if (!document.getElementById("refresh").disabled) {
      document.getElementById("status").textContent =
        "After joining, select the meeting window and confirm that everyone agrees before starting.";
      document.getElementById("source").focus();
    }
  });
  let pending;
  function changed() {
    clearTimeout(pending);
    pending = setTimeout(() => {
      if (selected().length) sync(selected());
    }, 350);
  }
  window.addEventListener("ownscreen-calendar-changed", changed);
  window.addEventListener("pageshow", event => {
    if (event.persisted) changed();
  });
  if (selected().length) sync(selected());
})();
