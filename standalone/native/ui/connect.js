// Permissions, calendars and AI plans as rows with one status and one next step.
// The setup guide, Settings and Notes show the same rows. Nothing is requested,
// opened or installed before a click.
(() => {
  const get = id => document.getElementById(id);
  const { invoke, Channel } = window.__TAURI__.core;
  const DEFAULT_PLAN = "ownscreen.assistant";
  const MODEL = "small";
  const items = {
    screen: ["monitor", "Screen recording", "Lets OwnScreen see the screen or window you record."],
    microphone: ["mic", "Microphone", "Optional. Adds your voice to recordings."],
    folder: ["folder", "Recordings folder", ""],
    calendars: ["calendar", "Calendar", "Google, Outlook and iCloud calendars on this Mac."],
    outlook: ["calendar", "Outlook", "Microsoft 365 work or school calendar."],
    google: ["calendar", "Google Calendar", "Your main Google calendar."],
    codex: ["message-square", "ChatGPT", "Use your Plus, Pro or Business plan."],
    claude: ["sparkles", "Claude", "Use your Pro, Max or Team plan."],
    speech: ["audio-lines", "Speech to text", "Turns recordings into text on this computer."],
  };
  const state = {},
    shown = {};
  let installer = false;

  // status: checking, todo, busy, ready or absent. buttons: [label, action, main?]
  function set(id, status, note = "", buttons = []) {
    state[id] = { status, note, buttons };
    for (const row of shown[id] || []) paint(row, id);
    window.dispatchEvent(new CustomEvent("ownscreen-connection", { detail: { id, status } }));
  }
  function paint(row, id) {
    const { status, note, buttons } = state[id] || { status: "checking", note: "", buttons: [] };
    row.hidden = status === "absent";
    row.dataset.status = status;
    row.querySelector("small").textContent = note || items[id][2];
    // Keep the keyboard focus on the row when its button changes.
    const focused = row.contains(document.activeElement);
    const actions = buttons.map(([label, action, main]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.setAttribute("aria-label", label + ", " + items[id][1]);
      if (main) button.className = "primary";
      // The second click of a double-click must not hit the button that replaced the first.
      button.onclick = event => event.detail < 2 && action();
      return button;
    });
    row.querySelector(".connection-actions").replaceChildren(...actions);
    if (focused) (actions[0] || row).focus();
  }
  function row(id) {
    const [icon, title] = items[id];
    const item = document.createElement("div"),
      picture = document.createElement("span"),
      text = document.createElement("div"),
      name = document.createElement("strong"),
      note = document.createElement("small"),
      actions = document.createElement("div");
    item.className = "connection";
    item.dataset.connection = id;
    item.tabIndex = -1;
    picture.className = "i";
    picture.dataset.icon = icon;
    name.textContent = title;
    note.setAttribute("role", "status");
    actions.className = "connection-actions";
    text.append(name, note);
    item.append(picture, text, actions);
    (shown[id] ||= []).push(item);
    paint(item, id);
    return item;
  }

  // Permissions
  function permissions(result) {
    if (!result || typeof result !== "object") {
      set("screen", "absent");
      set("microphone", "absent");
      return;
    }
    installer = result.installer;
    for (const id of ["screen", "microphone"]) {
      if (result[id] === null) set(id, "absent");
      else if (result[id]) set(id, "ready", "Allowed");
      else set(id, "todo", "", [["Allow", () => allow(id), id === "screen"]]);
    }
  }
  async function allow(id) {
    set(id, "busy", "Answer the question from macOS.");
    const result = await invoke("setup_allow", { item: id }).catch(() => null);
    if (result?.[id]) {
      permissions(result);
      if (id === "screen" && !get("source").value) window.refresh(true);
      return;
    }
    const settings = ["Open System Settings", () => allow(id)];
    if (id === "microphone")
      return set(id, "todo", "Turn on OwnScreen in the Microphone list.", [settings]);
    const note =
      "Turn on OwnScreen in the list macOS opens, then reopen the app. If it is already on, turn it off and on again.";
    set(id, "todo", note, [settings, ["Reopen OwnScreen", reopen, true]]);
  }
  async function reopen() {
    window.resumeGuide(true);
    try {
      await invoke("setup_restart");
    } catch (error) {
      window.resumeGuide(false);
      set("screen", "todo", String(error), [["Reopen OwnScreen", reopen, true]]);
    }
  }

  // Recordings folder
  function folder() {
    const change = async () => {
      await window.storageInfo("choose").catch(() => {});
      folder();
    };
    set("folder", "ready", get("saveFolder").title || "Movies", [["Change", change]]);
  }

  // Calendars
  function calendars() {
    const count = window.calendarChoice.count();
    if (count)
      return set("calendars", "ready", count === 1 ? "1 calendar" : count + " calendars", [
        ["Add account", addAccount],
        ["Choose", listCalendars],
      ]);
    set("calendars", "todo", "", [["Connect", listCalendars, true]]);
  }
  // Turn off in Meetings also ends whatever is still being connected here.
  window.addEventListener("ownscreen-calendars", ({ detail: { off } }) => {
    if (off)
      for (const source of ["outlook", "google"])
        if (state[source]?.status === "busy") stopLogin(source);
    calendars();
  });
  window.addEventListener("ownscreen-agenda", ({ detail: source }) => {
    if (state[source] && state[source].status !== "busy") agenda(source);
  });
  async function listCalendars() {
    returning = null;
    set("calendars", "busy", "Answer the question from macOS.");
    const attempt = state.calendars;
    try {
      const found = await window.calendarChoice.connect();
      if (found === undefined) return;
      calendars();
      if (!found)
        set("calendars", "todo", "This Mac has no calendars yet. Add your account first.", [
          ["Add account", addAccount, true],
        ]);
    } catch (error) {
      if (state.calendars === attempt)
        set("calendars", "todo", String(error), [["Try again", listCalendars]]);
    }
  }
  let returning;
  async function addAccount() {
    const look = window.calendarChoice.expect();
    const back = async () => {
      await listCalendars();
      if (!get("guide").open) return;
      await look(window.calendarChoice.add).catch(() => {});
    };
    returning = back;
    const next = "Add Google or Microsoft, turn on Calendars and come back here.";
    try {
      await invoke("calendar_accounts");
      set("calendars", "todo", next, [["Done", back, true]]);
    } catch (error) {
      set("calendars", "todo", String(error), [["Done", back, true]]);
    }
  }
  function agenda(source, problem = "") {
    const link = window.agendaLink.state(source);
    if (link.address && link.checking) return set(source, "checking", link.address);
    if (link.address && !link.problem) return set(source, "ready", link.address);
    problem ||= link.problem;
    set(source, "todo", problem, [
      [problem ? "Try again" : "Sign in", () => agendaLogin(source), !problem],
    ]);
  }
  function stopLogin(source) {
    invoke("calendar_login", { source, cancel: true }).catch(() => {});
    state[source] = null;
    agenda(source);
  }
  async function agendaLogin(source) {
    set(source, "busy", "Finish signing in in your browser.", [
      ["Cancel", () => stopLogin(source)],
    ]);
    let attempt = state[source];
    try {
      const address = await invoke("calendar_login", { source, cancel: false });
      if (state[source] !== attempt) return;
      set(source, "busy", "Checking your calendar…");
      attempt = state[source];
      await window.agendaLink.connect(source, address);
      if (state[source] === attempt) agenda(source);
    } catch (error) {
      if (state[source] !== attempt) return;
      agenda(source, /^Install /.test(error) ? unavailable[source] : String(error));
    }
  }
  const unavailable = {
    google: "Needs Google's gws tool with your own OAuth client. You can skip this.",
    outlook: "Needs PowerShell 7 with the Microsoft Graph module. You can skip this.",
  };

  // AI plans
  const plan = () => localStorage.getItem(DEFAULT_PLAN) || "";
  function usePlan(id) {
    localStorage.setItem(DEFAULT_PLAN, id);
    return plans();
  }
  async function plans(problems = {}) {
    let result;
    try {
      result = await invoke("assistant_plans");
    } catch (error) {
      for (const id of ["codex", "claude"])
        set(id, "todo", String(error), [["Try again", () => plans()]]);
      return;
    }
    if (!result) return;
    const ready = ["codex", "claude"].filter(id => result[id] === "ready");
    if (ready.length && !ready.includes(plan())) localStorage.setItem(DEFAULT_PLAN, ready[0]);
    for (const id of ["codex", "claude"]) {
      if (state[id]?.status === "busy") continue;
      const install = installer ? "Install" : "Get it";
      const action =
        result[id] === "missing"
          ? [install, () => installPlan(id)]
          : ["Sign in", () => signIn(id), !ready.length];
      if (result[id] !== "ready")
        set(
          id,
          "todo",
          problems[id] ||
            (result[id] === "other-billing"
              ? "Signed in with an API key. Sign in with your plan instead."
              : ""),
          [action],
        );
      else if (plan() === id)
        set(id, "ready", ready.length > 1 ? "Connected and in use" : "Connected");
      else set(id, "ready", "Connected", [["Use this", () => usePlan(id)]]);
    }
  }
  async function signIn(id) {
    const cancel = () => {
      invoke("assistant_login", { provider: id, cancel: true }).catch(() => {});
      state[id] = null;
      plans();
    };
    set(id, "busy", "Finish signing in in your browser.", [["Cancel", cancel]]);
    const attempt = state[id];
    let problem = "";
    try {
      await invoke("assistant_login", { provider: id, cancel: false });
      if (state[id] === attempt) localStorage.setItem(DEFAULT_PLAN, id);
    } catch (error) {
      problem = String(error);
    }
    if (state[id] !== attempt) return;
    state[id] = null;
    await plans({ [id]: problem });
  }
  async function installPlan(id) {
    set(id, "busy", installer ? "Installing. This takes a minute or two." : "Opening the page…");
    let problem = "";
    try {
      if (await invoke("setup_install", { tool: id })) problem = "Installed. Sign in to finish.";
      else {
        problem = "Install it from the page that opened, then come back here.";
        returning = plans;
      }
    } catch (error) {
      problem = String(error);
    }
    state[id] = null;
    await plans({ [id]: problem });
  }

  // Speech to text
  async function speech(problem = "") {
    let data;
    try {
      data = await invoke("speech_models");
    } catch (error) {
      return set("speech", "todo", String(error), [["Try again", () => speech()]]);
    }
    if (!data?.items || state.speech?.status === "busy") return;
    const tools = data.whisper && data.ffmpeg;
    if (tools && (data.external || data.selected))
      return set("speech", "ready", "Ready on this computer");
    set(
      "speech",
      "todo",
      problem ||
        (tools || installer
          ? (tools ? "Downloads" : "Installs whisper.cpp and downloads") +
            " a free speech model (488 MB)."
          : "Needs whisper.cpp and FFmpeg on this computer."),
      [["Set up", () => setUpSpeech(tools, data)]],
    );
  }
  async function setUpSpeech(tools, data) {
    let problem = "";
    set("speech", "busy", "Installing. This can take a few minutes.");
    try {
      if (!tools && !(await invoke("setup_install", { tool: "speech" }))) {
        problem = "Install whisper.cpp and FFmpeg, then come back here.";
        returning = speech;
      } else if (!data.external && !data.selected) {
        const id = data.items.find(model => model.installed)?.id;
        const progress = new Channel();
        progress.onmessage = n => {
          if (state.speech.status === "busy")
            set("speech", "busy", "Downloading the speech model · " + n + "%");
        };
        await invoke("manage_speech_model", {
          action: id ? "activate" : "download",
          id: id || MODEL,
          progress,
        });
      }
    } catch (error) {
      problem = String(error);
    }
    state.speech = null;
    await speech(problem);
  }

  const checks = {
    screen: async () => permissions(await invoke("setup_status").catch(() => null)),
    folder,
    calendars,
    outlook: () => agenda("outlook"),
    google: () => agenda("google"),
    codex: plans,
    speech,
  };
  // Both permissions and both plans arrive with one answer.
  const same = { microphone: "screen", claude: "codex" };
  window.connections = {
    row,
    plan,
    state: id => state[id]?.status || "",
    async check(ids) {
      // Recording has priority over looking up accounts.
      if (document.body.classList.contains("taking")) return;
      if (ids.includes("speech") || ids.includes("codex")) await checks.screen();
      const wanted = new Set(ids.map(id => same[id] || id));
      await Promise.all([...wanted].map(id => state[id]?.status !== "busy" && checks[id]()));
    },
  };
  // Coming back from the browser or System Settings continues where it was left.
  window.addEventListener("focus", () => {
    const next = returning;
    returning = null;
    next?.();
  });
  for (const slot of document.querySelectorAll("[data-connections]"))
    slot.append(...slot.dataset.connections.split(" ").map(row));
})();
