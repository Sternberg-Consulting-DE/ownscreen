(() => {
  const button = document.getElementById("calendarButton");
  if (!navigator.platform.startsWith("Mac")) return;
  const dialog = document.getElementById("calendars");
  const accounts = document.getElementById("accounts");
  const message = document.getElementById("calendarMessage");
  const key = "ownscreen.calendars";
  const call = window.__TAURI__.core.invoke;
  const selected = () => JSON.parse(localStorage.getItem(key) || "[]");
  let wake,
    refreshTimer,
    generation = 0;
  const detection = document.getElementById("detectCalls");
  const setDetection = async enabled => {
    await call("meeting_detection", { enabled });
    localStorage.setItem("ownscreen.calls", String(enabled));
    detection.checked = enabled;
  };
  detection.onchange = () =>
    setDetection(detection.checked).catch(error => {
      message.textContent = String(error);
    });
  if (localStorage.getItem("ownscreen.calls") === "true")
    setDetection(true).catch(error => {
      message.textContent = String(error);
    });
  button.hidden = false;
  button.onclick = () => {
    message.textContent = selected().length + " selected";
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
  function schedule(deadline) {
    clearTimeout(wake);
    if (deadline) wake = setTimeout(update, Math.max(100, deadline * 1000 - Date.now() + 100));
  }
  async function update() {
    try {
      schedule(await call("meeting_refresh"));
    } catch (error) {
      message.textContent = String(error);
    }
  }
  async function sync(profiles) {
    const version = ++generation;
    clearTimeout(refreshTimer);
    clearTimeout(wake);
    try {
      const deadline = await call("calendar_sync", { profiles });
      if (version === generation) schedule(deadline);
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
  document.getElementById("disconnect").onclick = () => {
    accounts.replaceChildren();
    localStorage.removeItem(key);
    setDetection(false).catch(error => {
      message.textContent = String(error);
    });
    sync([]);
    dialog.close();
  };
  window.addEventListener("ownscreen-meeting-changed", () => setTimeout(update, 200));
  window.addEventListener("ownscreen-meeting-armed", async () => {
    if (document.getElementById("refresh").disabled) return;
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
