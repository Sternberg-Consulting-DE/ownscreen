// The setup guide: four short steps built from the rows in connect.js. It opens once on
// a new installation, can be left at any point and is always available in Settings.
(() => {
  const get = id => document.getElementById(id);
  const dialog = get("guide");
  const key = "desktop.guide",
    resumeKey = "desktop.guide.resume";
  const mac = navigator.platform.startsWith("Mac");
  const steps = [
    {
      name: "Recording",
      icon: "monitor",
      title: "Welcome to OwnScreen",
      text: mac
        ? "Record your screen, your meetings and your voice. macOS needs your permission once."
        : "Record your screen, your meetings and your voice. Everything stays on this computer.",
      rows: ["screen", "microphone", "folder"],
      hint: "A folder that syncs with OneDrive, iCloud or Google Drive uploads recordings by itself.",
      done: ["screen"],
    },
    {
      name: "Meetings",
      icon: "calendar",
      title: "Never miss a meeting",
      text: "Two minutes before a call you get a reminder with one button to join and record.",
      rows: mac ? ["calendars"] : ["outlook", "google"],
      switches: [["detectCalls", "Suggest recording when a call starts"]],
      hint: "OwnScreen only reads your calendar. Meeting details stay on this computer.",
      done: mac ? ["calendars"] : ["outlook", "google"],
    },
    {
      name: "AI assistant",
      icon: "sparkles",
      title: "Use the AI plan you already pay for",
      text: "Get summaries and answers from your recordings. No API key needed.",
      rows: ["codex", "claude", "speech"],
      hint: "Requests count toward your plan's limits. OwnScreen sends only the text you choose to send.",
      done: ["codex", "claude"],
    },
    {
      name: "Finish",
      icon: "check",
      title: "You are ready to record",
      text: "These options are useful for most people. You can change everything later in Settings.",
      switches: [
        ["background", "Keep running for meeting reminders"],
        ["login", "Open OwnScreen when I log in"],
        ["shortcut", "Start and stop with a shortcut"],
      ],
      done: [],
    },
  ];
  const saved = localStorage.getItem(key);
  let step = steps[Number(saved)] ? Number(saved) : 0;
  const intro = get("guideIntro");
  intro.hidden = saved === "done";

  const tabs = steps.map(({ name, icon }, index) => {
    const tab = document.createElement("button"),
      picture = document.createElement("span"),
      text = document.createElement("span");
    tab.type = "button";
    picture.className = "i";
    picture.dataset.icon = icon;
    text.textContent = name;
    tab.append(picture, text);
    tab.onclick = () => {
      step = index;
      render();
    };
    get("guideSteps").append(tab);
    return tab;
  });
  // A switch here works the matching one in Settings, including its checks and errors.
  function toggle([id, text]) {
    const source = get(id),
      label = document.createElement("label"),
      name = document.createElement("span"),
      note = document.createElement("small"),
      input = document.createElement("input");
    label.className = "setting";
    name.textContent = text;
    if (id === "shortcut") note.textContent = get("shortcutKey").selectedOptions[0].textContent;
    name.append(note);
    input.type = "checkbox";
    input.className = "switch";
    input.dataset.for = id;
    input.checked = source.checked;
    input.onchange = async () => {
      const wanted = input.checked;
      input.disabled = true;
      if (source.checked !== wanted) source.click();
      while (source.disabled) await new Promise(resolve => setTimeout(resolve, 50));
      input.checked = source.checked;
      input.disabled = false;
      if (source.checked !== wanted) note.textContent = "Not available on this computer.";
    };
    label.append(name, input);
    return label;
  }
  const bodies = steps.map(({ rows = [], switches = [], hint }) => {
    const body = document.createElement("div"),
      group = document.createElement("div");
    group.className = "group";
    group.append(...rows.map(window.connections.row));
    if (rows.includes("calendars")) group.append(window.calendarChoice.view);
    body.append(group);
    if (switches.length) {
      const more = document.createElement("div");
      more.className = "group";
      body.append(more);
      body.fill = () => more.replaceChildren(...switches.map(toggle));
      if (!rows.length) group.remove();
    }
    if (hint) {
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent = hint;
      body.append(note);
    }
    return body;
  });
  function marks() {
    for (const [index, { done }] of steps.entries()) {
      const states = done.map(window.connections.state);
      tabs[index].dataset.done = String(states.includes("ready"));
    }
  }
  window.addEventListener("ownscreen-connection", marks);

  function render() {
    const { title, text, rows = [] } = steps[step];
    get("guideStep").textContent = "Step " + (step + 1) + " of " + steps.length;
    get("guideTitle").textContent = title;
    get("guideText").textContent = text;
    get("guideBody").replaceChildren(bodies[step]);
    bodies[step].fill?.();
    for (const [index, tab] of tabs.entries())
      if (index === step) tab.setAttribute("aria-current", "step");
      else tab.removeAttribute("aria-current");
    get("guideBack").hidden = step === 0;
    get("guideNext").textContent = step === steps.length - 1 ? "Start using OwnScreen" : "Next";
    get("openGuide").textContent = "Continue setup";
    localStorage.setItem(key, String(step));
    if (!dialog.open) dialog.showModal();
    get("guideTitle").focus();
    marks();
    void window.connections.check(rows);
  }
  if (saved !== null) get("openGuide").textContent = "Continue setup";
  function finish() {
    localStorage.setItem(key, "done");
    intro.hidden = true;
    dialog.close();
    document.querySelector("#dock input:checked")?.focus();
  }
  function open(at = step) {
    if (document.querySelector("dialog[open]")) return;
    step = at;
    render();
  }
  get("skipGuide").onclick = finish;
  get("guideLater").onclick = () => dialog.close();
  get("openGuide").onclick = () => open();
  get("fixAccess").onclick = () => open(0);
  get("replayGuide").onclick = () => {
    get("desktop").close();
    intro.hidden = false;
    open(0);
  };
  get("guideBack").onclick = () => {
    step--;
    render();
  };
  get("guideNext").onclick = () => {
    if (step === steps.length - 1) return finish();
    step++;
    render();
  };
  window.closeGuide = () => dialog.close();
  // It opens by itself only while nothing is being recorded, otherwise at the next launch.
  const idle = () => ["idle", "loading"].includes(document.body.dataset.status);
  // macOS applies the screen permission after a restart. The guide then goes on by itself.
  window.resumeGuide = again =>
    again ? localStorage.setItem(resumeKey, "true") : localStorage.removeItem(resumeKey);
  const resume = localStorage.getItem(resumeKey) === "true";
  localStorage.removeItem(resumeKey);
  if (resume) open();
  else if (saved === null)
    window.__TAURI__.core
      .invoke("setup_status")
      .then(status => {
        if (status && typeof status === "object" && idle()) open();
      })
      .catch(() => {});
})();
