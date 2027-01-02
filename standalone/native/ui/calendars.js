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
  if (mac)
    document.getElementById("remoteTitle").textContent = "Connect without this Mac's calendars";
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
  // The setup guide's list. It always shows the same calendars and choice as this dialog.
  const view = document.createElement("div");
  view.className = "calendar-list";
  let turnedOff = 0;
  const announce = off =>
    window.dispatchEvent(new CustomEvent("ownscreen-calendars", { detail: { off } }));
  const checked = list => [...list.querySelectorAll("input:checked")].map(input => input.value);
  let known; // The last list, unset before the first one.
  function fill(list, items, chosen) {
    list.replaceChildren();
    for (const [id, name] of items) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = id;
      input.checked = chosen.includes(id);
      label.append(input, name);
      list.append(label);
    }
  }
  // Returns nothing when reminders were turned off while macOS was asking.
  // Looking again leaves ticks alone that were not saved with Done yet.
  async function load(again = false) {
    const before = turnedOff;
    const items = await call("calendar_connect");
    if (before !== turnedOff) return;
    if (!again || JSON.stringify(items) !== JSON.stringify(known)) {
      fill(accounts, items, again && known ? checked(accounts) : selected());
      fill(view, items, selected());
    }
    known = items;
    return items.map(([id]) => id);
  }
  // Call this before an account is added. macOS lists its calendars one by one, for Microsoft
  // up to minutes later. The returned function looks again for a while and reports new ones.
  // It answers true when the time is up, and nothing when a dialog was closed or reminders were
  // turned off before that.
  let looking = 0;
  function expect() {
    const off = turnedOff;
    const earlier = known
      ? Promise.resolve(known.map(([id]) => id))
      : selected().length
        ? load().catch(() => {})
        : Promise.resolve();
    return async found => {
      const run = ++looking;
      let before = await earlier;
      for (const seconds of [0, 2, 3, 5, 10, 20, 30, 60]) {
        await new Promise(done => setTimeout(done, seconds * 1000));
        if (run !== looking || off !== turnedOff) return;
        const ids = await load(true);
        if (!ids || run !== looking) return;
        const added = before ? ids.filter(id => !before.includes(id)) : [];
        before = [...new Set([...(before || []), ...ids])];
        if (added.length) found(added);
      }
      return true;
    };
  }
  for (const closing of [dialog, document.getElementById("guide")])
    closing.addEventListener("close", () => looking++);
  // In this dialog new calendars are only ticked. Done saves them.
  document.getElementById("internetAccounts").onclick = async () => {
    const say = text => {
      message.textContent = text;
      message.scrollIntoView({ block: "nearest" });
    };
    try {
      const first = !known && !selected().length;
      const look = expect();
      await call("calendar_accounts");
      say(
        "Turn on Calendars there and come back. New calendars appear here by themselves, or click Choose calendars.",
      );
      await new Promise(back => window.addEventListener("focus", back, { once: true }));
      if (!dialog.open) return;
      say("Looking for new calendars. This can take a few minutes.");
      let count = 0;
      const finished = await look(ids => {
        for (const input of accounts.querySelectorAll("input"))
          if (ids.includes(input.value)) input.checked = true;
        count += ids.length;
        say(
          (count === 1 ? "1 new calendar" : count + " new calendars") +
            " selected. Click Done to save.",
        );
      });
      if (finished && !count)
        say(
          first && accounts.children.length
            ? "Select calendars and click Done."
            : "No new calendars yet. Check that Calendars is turned on for the account, then click Choose calendars.",
        );
    } catch (error) {
      say(String(error));
    }
  };
  function save(ids) {
    localStorage.setItem(key, JSON.stringify(ids));
    for (const list of [accounts, view])
      for (const input of list.querySelectorAll("input")) input.checked = ids.includes(input.value);
    announce(false);
    sync(ids);
  }
  view.onchange = () => save(checked(view));
  window.calendarChoice = {
    view,
    count: () => selected().length,
    // Connecting turns on every calendar. Each one can be removed again.
    async connect() {
      const ids = await load();
      if (!ids) return;
      const kept = selected().filter(id => ids.includes(id));
      save(kept.length ? kept : ids);
      return ids.length;
    },
    expect,
    add: ids => save([...new Set([...selected(), ...ids])]),
  };
  document.getElementById("connect").onclick = async () => {
    message.textContent = "Checking calendar access…";
    try {
      const ids = await load();
      if (!ids) return;
      message.textContent = ids.length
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
    if (accounts.children.length) save(checked(accounts));
    dialog.close();
  };
  document.getElementById("disconnect").onclick = async () => {
    turnedOff++;
    announce(true);
    await window.disconnectAgendas();
    if (!(await setDetection(false))) return;
    accounts.replaceChildren();
    view.replaceChildren();
    localStorage.removeItem(key);
    announce(true);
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
    // Two meetings are both in the list, without guessing between them.
    if (matches.length === 1) window.pickSource(matches[0].id);
    const hint = matches.length === 1 ? "verify the suggested window" : "select the meeting window";
    status.textContent =
      "After joining, " + hint + " and confirm that everyone agrees before starting.";
    if (automatic && matches.length === 1) window.waitForMeet(automatic, matches[0].id, pattern);
    return matches.length > 0;
  }
  window.addEventListener("ownscreen-meeting-armed", async event => {
    cancelSearch();
    if (refresh.matches(":disabled")) return;
    window.closeGuide();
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
      // The list follows the scan, so new windows appear and an empty list can recover.
      if (windows.length) window.listSources(windows);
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
