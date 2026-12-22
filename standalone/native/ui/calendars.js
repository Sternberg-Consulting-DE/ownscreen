(() => {
  const button = document.getElementById("calendarButton");
  const language = document.getElementById("reminderLanguage");
  const languageKey = "ownscreen.reminderLanguage";
  const savedLanguage = localStorage.getItem(languageKey);
  if ([...language.options].some(option => option.value === savedLanguage))
    language.value = savedLanguage;
  language.onchange = () => {
    if (language.value === "system") localStorage.removeItem(languageKey);
    else localStorage.setItem(languageKey, language.value);
  };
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
  const platforms = new Map([
    ["Microsoft Teams", /\b(?:Microsoft Teams|Teams Meeting)\b/i],
    ["Google Meet", /\b(?:Google Meet|Meet [–-] [a-z]{3}-[a-z]{4}-[a-z]{3})\b/i],
    ["Zoom", /\bZoom (?:Meeting|Webinar|Workplace)\b/i],
    ["Webex", /\bWebex\b/i],
    ["Slack", /\b(?:Slack|Huddle)\b/i],
    ["FaceTime", /\bFaceTime\b/i],
    ["Discord", /\bDiscord\b/i],
  ]);
  const source = document.getElementById("source");
  const refresh = document.getElementById("refresh");
  const mode = document.getElementById("captureMode");
  const status = document.getElementById("status");
  let search = 0,
    retry;
  function cancelSearch() {
    search++;
    clearTimeout(retry);
  }
  for (const input of [source, mode]) input.addEventListener("change", cancelSearch);
  for (const id of ["refresh", "record", "photo", "browse"])
    document.getElementById(id).addEventListener("click", cancelSearch);
  source.addEventListener("pointerdown", cancelSearch);
  source.addEventListener("keydown", cancelSearch);
  window.addEventListener("pagehide", cancelSearch);
  window.addEventListener("ownscreen-cancel-meet", cancelSearch);

  function suggest(items, pattern, automatic) {
    const matches = items.filter(item => item.id.startsWith("window-") && pattern?.test(item.name));
    if (matches.length === 1) {
      const { id, name } = matches[0];
      let option = [...source.options].find(item => item.value === id);
      if (!option) {
        option = new Option(name, id);
        source.add(option);
      } else option.textContent = name;
      source.value = id;
      source.dispatchEvent(new Event("change"));
    } else if (matches.length > 1) {
      // Make late arrivals available without guessing between two meetings.
      for (const { name, id } of matches) {
        if (![...source.options].some(o => o.value === id)) source.add(new Option(name, id));
      }
    }
    const hint = matches.length === 1 ? "verify the suggested window" : "select the meeting window";
    status.textContent =
      "After joining, " + hint + " and confirm that everyone agrees before starting.";
    if (automatic && matches.length === 1) window.waitForMeet(automatic, matches[0].id, pattern);
    return matches.length > 0;
  }
  window.addEventListener("ownscreen-meeting-armed", async event => {
    cancelSearch();
    if (refresh.matches(":disabled")) return;
    const ticket = search;
    source.value = "";
    mode.value = "screen";
    mode.onchange();
    await window.refresh();
    const ready = () =>
      ticket === search &&
      !refresh.matches(":disabled") &&
      mode.value === "screen" &&
      !source.value;
    if (!ready()) return;
    const platform = event.detail?.platform ?? event.detail;
    window.offerCallStop(platform);
    const code = event.detail?.meetCode;
    // A different open Meet room may be the only window until the requested tab loads.
    const pattern =
      platform === "Google Meet" && /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(code)
        ? {
            test: title =>
              platforms.get(platform).test(title) &&
              title
                .toLowerCase()
                .match(/\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/g)
                ?.join() === code,
          }
        : platforms.get(platform);
    const automatic =
      event.detail?.automatic && platform === "Google Meet" && code
        ? { code, ticket: event.detail.ticket }
        : null;
    const items = [...source.options].map(o => ({ id: o.value, name: o.textContent }));
    source.focus();
    // Preserve the permission error from refresh until a scan succeeds.
    if (items.length > 1 && suggest(items, pattern, automatic)) return;
    if (!pattern || items.some(o => o.id === "portal")) return;
    // A browser or desktop client may take several seconds to open after joining.
    // No timer is active outside this brief, user-initiated search.
    const delays = [1000, 2000, 4000, 8000, 15000];
    const deadline = Date.now() + 35000;
    const valid = () => ready() && Date.now() < deadline && !document.querySelector("dialog[open]");
    async function check() {
      if (!valid()) return;
      let windows;
      try {
        windows = await call("sources");
      } catch {
        // A client may be replacing its lobby window. Keep the same retry budget.
        if (valid() && delays.length) retry = setTimeout(check, delays.shift());
        return;
      }
      if (!valid()) return;
      // A previously empty list can recover, including the Wayland portal.
      if (source.options.length === 1) {
        for (const { id, name } of windows) source.add(new Option(name, id));
      }
      if (
        windows.length &&
        (suggest(windows, pattern, automatic) || windows.some(o => o.id === "portal"))
      )
        return;
      if (delays.length) retry = setTimeout(check, delays.shift());
    }
    retry = setTimeout(check, delays.shift());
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
