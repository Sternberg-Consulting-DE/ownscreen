// Asks once per meeting page whether the call should be recorded, in a small
// notice at the top. The worker sends the words, because this page script
// cannot load the translations.
(() => {
  if (globalThis.__ownscreenMeetingPrompt || window.top !== window) return;
  const SHOW_FOR = 30_000;
  // Meeting rooms with their own address. Teams has none, so there only the
  // microphone from meeting-probe.js tells that a call is starting.
  const ROOMS = [
    location => location.hostname === "meet.google.com" && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}(?:\/|$)/.test(location.pathname),
    location => /(?:^|\.)zoom\.us$/.test(location.hostname) && /^\/wc\/\d+/.test(location.pathname),
  ];
  let host, asked = false, checkedRoom = "";
  const send = message => chrome.runtime.sendMessage({ target: "background", ...message });
  function close() {
    host?.remove(); host = null;
  }
  // The worker closes the question when a recording starts another way.
  globalThis.__ownscreenMeetingPrompt = { close };
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function button(label, className, onClick) {
    const node = element("button", className, label);
    node.type = "button";
    // Only a real click by the user may start a recording or change a setting.
    node.onclick = event => { if (event.isTrusted) onClick(); };
    return node;
  }
  // Paths only, built as nodes: meeting pages forbid HTML strings.
  const ICONS = {
    mic: ["M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0Z", "M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"],
    screen: ["M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z", "M8 21h8M12 17v4"],
    more: ["m6 9 6 6 6-6"],
    close: ["M18 6 6 18M6 6l12 12"],
  };
  function icon(paths) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) svg.appendChild(document.createElementNS(svg.namespaceURI, "path")).setAttribute("d", d);
    return svg;
  }
  // The OwnScreen icon, as in icons/recorder.svg.
  function logo() {
    const svg = icon([]);
    const add = (tag, attributes) => {
      const node = svg.appendChild(document.createElementNS(svg.namespaceURI, tag));
      for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    };
    add("path", { d: "M3.5 7h3l2-3h6l2 3h4A1.5 1.5 0 0 1 22 8.5V18a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 18V8.5A1.5 1.5 0 0 1 3.5 7Z", fill: "#111", stroke: "#737985", "stroke-width": "1" });
    add("circle", { cx: "11.5", cy: "12.5", r: "3.5", fill: "#111", stroke: "#a3adbd", "stroke-width": "1" });
    add("circle", { cx: "18.5", cy: "18.25", r: "4.25", fill: "#e83348", stroke: "#fff", "stroke-width": ".75" });
    return svg;
  }
  function iconButton(label, className, paths, onClick) {
    const node = button("", className, onClick);
    node.setAttribute("aria-label", label);
    node.title = label;
    node.append(icon(paths));
    return node;
  }
  const style = `
    .card{--bg:#fff;--fg:#1f2a30;--muted:#5d6b72;--line:#0000001a;--soft:#eef1f2;--accent:#e8475d;--accent-fg:#fff;
      position:relative;box-sizing:border-box;width:max-content;max-width:calc(100vw - 24px);border-radius:16px;background:var(--bg);color:var(--fg);
      font:13px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 10px 30px #0000002e,0 0 0 1px var(--line);
      pointer-events:auto;animation:appear .22s cubic-bezier(.2,.8,.2,1)}
    @media(prefers-color-scheme:dark){.card{--bg:#1d2226;--fg:#f2f5f5;--muted:#a3aeb4;--line:#ffffff1f;--soft:#ffffff14;box-shadow:0 10px 30px #00000090,0 0 0 1px var(--line)}}
    @media(prefers-reduced-motion:reduce){.card{animation:none}}
    @keyframes appear{from{opacity:0;transform:translateY(-10px) scale(.98)}}
    .row{display:flex;align-items:center;gap:10px;padding:6px 8px 8px 6px}
    .logo{flex:none;display:grid;place-items:center;width:32px;height:32px;border-radius:9px;background:var(--soft)}
    .logo svg{width:22px;height:22px}
    .text{flex:1 1 auto;min-width:0}
    h2{margin:0;font-size:13px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .body{margin:0;color:var(--muted);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .actions{flex:none;display:flex;align-items:center;gap:4px}
    button{display:inline-flex;align-items:center;justify-content:center;font:inherit;font-weight:600;border:0;padding:0;cursor:pointer;color:var(--fg);background:var(--soft)}
    button:hover{filter:brightness(.95)}
    @media(prefers-color-scheme:dark){button:hover{filter:brightness(1.2)}}
    button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
    .choice{width:32px;height:32px;border-radius:9px}
    .primary{background:var(--accent);color:var(--accent-fg)}
    .more{width:22px;height:32px;border-radius:7px;background:none;color:var(--muted)}
    .more[aria-expanded="true"] svg{transform:rotate(180deg)}
    /* Same as the close button on the control bar. */
    .close{position:absolute;top:-7px;right:-7px;width:20px;height:20px;border-radius:50%;background:rgba(31,35,41,.45);color:rgba(255,255,255,.85);
      opacity:.7;transition:opacity .15s,background .15s}
    .close svg{width:12px;height:12px}
    .close:hover,.close:focus-visible{opacity:1;background:#d42c41;color:#fff;filter:none}
    .menu{padding:8px 12px 12px;border-top:1px solid var(--line);color:var(--muted);font-size:12px;width:0;min-width:100%;box-sizing:border-box}
    .menu p{margin:0 0 8px}
    .menu button{height:28px;padding:0 10px;border-radius:8px}
    .menu .note{margin:8px 0 0;font-size:11px}
    .track{position:absolute;left:14px;right:14px;bottom:3px;height:2px;border-radius:2px;background:var(--line);overflow:hidden}
    .timer{height:100%;background:var(--muted);opacity:.7;transform-origin:left;animation:run ${SHOW_FOR}ms linear forwards}
    @keyframes run{to{transform:scaleX(0)}}`;
  function show(text) {
    host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;top:12px;left:0;right:0;z-index:2147483647;display:flex;justify-content:center;pointer-events:none";
    const root = host.attachShadow({ mode: "closed" });
    const card = element("div", "card");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-labelledby", "title");
    card.setAttribute("aria-describedby", "body");
    const title = element("h2", "", text.title); title.id = "title";
    const body = element("p", "body", text.body); body.id = "body";
    const words = element("div", "text"); words.append(title, body);
    const start = audioOnly => { close(); send({ type: "START_MEETING_RECORDING", audioOnly }).catch(() => {}); };
    const audio = iconButton(text.audio, "choice primary", ICONS.mic, () => start(true));
    const video = iconButton(text.video, "choice", ICONS.screen, () => start(false));
    const menu = element("div", "menu"); menu.id = "menu"; menu.hidden = true;
    const never = button(text.never, "", () => { close(); send({ type: "MEETING_NEVER_REMIND" }).catch(() => {}); });
    menu.append(element("p", "", text.hint), never, element("p", "note", text.neverHint));
    const toggleMenu = open => { menu.hidden = !open; more.setAttribute("aria-expanded", String(open)); hold(); };
    const more = iconButton(text.more, "more", ICONS.more, () => toggleMenu(menu.hidden));
    more.setAttribute("aria-expanded", "false");
    more.setAttribute("aria-controls", "menu");
    const actions = element("div", "actions");
    actions.append(audio, video, more);
    const row = element("div", "row");
    const mark = element("div", "logo"); mark.append(logo());
    row.append(mark, words, actions);
    // Closes by itself after a while, but never while it is being used.
    const timer = element("div", "timer");
    let left = SHOW_FOR, since = 0, closing = 0;
    function hold() {
      if (!closing) return;
      clearTimeout(closing); closing = 0;
      left -= Date.now() - since;
      timer.style.animationPlayState = "paused";
    }
    function run() {
      if (closing || card.matches(":hover") || card.contains(root.activeElement) || !menu.hidden) return;
      since = Date.now();
      closing = setTimeout(close, Math.max(left, 0));
      timer.style.animationPlayState = "running";
    }
    card.addEventListener("pointerenter", hold);
    card.addEventListener("focusin", hold);
    card.addEventListener("pointerleave", () => setTimeout(run));
    card.addEventListener("focusout", () => setTimeout(run));
    card.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (!menu.hidden) { toggleMenu(false); more.focus(); } else close();
    });
    const track = element("div", "track"); track.append(timer);
    card.append(row, menu, track, iconButton(text.later, "close", ICONS.close, close));
    const sheet = document.createElement("style"); sheet.textContent = style;
    root.append(sheet, card);
    document.documentElement.append(host);
    run();
  }
  // Only an explicit desktop record request starts this brief check. The lobby,
  // microphone access and a URL alone are not evidence of joining a call.
  function watchAdmission(path) {
    const deadline = Date.now() + 120000;
    let seen = 0;
    async function inspect() {
      if (location.pathname !== path || Date.now() >= deadline) return;
      const labels = document.hidden ? [] : [...document.querySelectorAll("button[aria-label], [role=button][aria-label]")]
        .filter(b => !b.matches(":disabled,[aria-disabled=true]") && !b.closest("[aria-hidden=true]") &&
          b.getClientRects().length && getComputedStyle(b).visibility === "visible")
        .map(b => b.getAttribute("aria-label").trim());
      const leave = /^(Leave call|Anruf verlassen|Anruf beenden|Salir de la llamada|Quitter l’appel|Quitter l'appel)(?:\s*\(.*\))?$/i;
      const people = /^(Show everyone|Show participants|Alle anzeigen|Teilnehmer anzeigen|Mostrar a todos|Afficher tous les participants)(?:\s*\(.*\))?$/i;
      if (labels.some(s => leave.test(s)) && labels.some(s => people.test(s))) {
        if (seen && Date.now() - seen >= 1500 && Date.now() - seen < 5000) {
          try { if ((await send({ type: "MEETING_CONFIRMED" }))?.confirmed) return; } catch { return; }
          seen = 0;
        } else if (!seen || Date.now() - seen >= 5000) seen = Date.now();
      } else seen = 0;
      setTimeout(inspect, 1000);
    }
    inspect();
  }
  async function ask() {
    if (asked) return;
    asked = true;
    try {
      const path = location.pathname;
      const answer = await send({ type: "MEETING_DETECTED" });
      if (answer?.watch && ROOMS[0](location) && path === location.pathname) {
        watchAdmission(path);
        return;
      }
      if (answer?.prompt && answer.text) show(answer.text); else asked = false;
    } catch { asked = false; }
  }
  addEventListener("message", event => {
    if (event.source === window && event.data?.ownscreenMeeting === "microphone") ask();
  });
  // Meeting pages move between rooms without loading a new page. Each room
  // is checked once, so a busy recorder is not asked every second.
  function watchRoom() {
    if (asked || location.pathname === checkedRoom || !ROOMS.some(test => test(location))) return;
    checkedRoom = location.pathname;
    ask();
  }
  watchRoom();
  const roomWatch = setInterval(() => (asked ? clearInterval(roomWatch) : watchRoom()), 1000);
})();
