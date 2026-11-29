// Asks once per meeting page whether the call should be recorded. The worker
// sends the words, because this page script cannot load the translations.
(() => {
  if (globalThis.__ownscreenMeetingPrompt || window.top !== window) return;
  let host, returnFocus, asked = false;
  const send = message => chrome.runtime.sendMessage({ target: "background", ...message });
  function close() {
    const focused = document.activeElement === host;
    host?.remove(); host = null;
    if (focused && returnFocus?.isConnected) returnFocus.focus();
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
  const style = `
    .card{--bg:#fff;--fg:#1f2a30;--muted:#5d6b72;--line:#0000001a;--soft:#eef1f2;--accent:#e8475d;
      box-sizing:border-box;width:min(440px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;overscroll-behavior:contain;padding:22px;border-radius:16px;background:var(--bg);color:var(--fg);
      font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 24px 64px #00000038,0 0 0 1px var(--line);
      pointer-events:auto;animation:appear .18s ease-out}
    @media(prefers-color-scheme:dark){.card{--bg:#20272b;--fg:#f2f5f5;--muted:#a9b4b9;--line:#ffffff24;--soft:#ffffff1a;box-shadow:0 24px 64px #000000a0,0 0 0 1px var(--line)}}
    @media(prefers-reduced-motion:reduce){.card{animation:none}}
    @media(max-height:420px){.card{padding:14px 16px}h2{margin:4px 0;font-size:16px}.choices{margin:10px 0}.choices button{padding:8px 10px}.footer{padding-top:8px}}
    @keyframes appear{from{opacity:0;transform:scale(.96)}}
    .eyebrow{display:flex;align-items:center;gap:8px;margin:0;color:var(--muted);font-size:13px}
    .eyebrow:before{content:"";flex:none;width:10px;height:10px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 4px #e8475d2e}
    h2{margin:8px 0 6px;font-size:19px;line-height:1.3;font-weight:650}
    .hint,.note{margin:0;color:var(--muted);font-size:13px}
    .choices{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}
    button{font:inherit;font-weight:600;border:0;border-radius:10px;cursor:pointer;color:var(--fg)}
    .choices button{flex:1 1 150px;padding:10px 12px;background:var(--soft)}
    .choices .primary{background:var(--accent);color:#fff}
    .footer{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;padding-top:12px;border-top:1px solid var(--line)}
    .footer button{padding:6px 8px;margin:0 -8px;background:none;font-weight:500;color:var(--muted)}
    .footer button:hover,.choices button:hover{filter:brightness(.96)}
    .note{margin-top:8px;font-size:12px}
    button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}`;
  function show(text) {
    returnFocus = document.activeElement;
    host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;pointer-events:none";
    const root = host.attachShadow({ mode: "closed" });
    const card = element("div", "card");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-labelledby", "title");
    card.setAttribute("aria-describedby", "body hint");
    const body = element("p", "eyebrow", text.body); body.id = "body";
    const title = element("h2", "", text.title); title.id = "title";
    const hint = element("p", "hint", text.hint); hint.id = "hint";
    const start = audioOnly => { close(); send({ type: "START_MEETING_RECORDING", audioOnly }).catch(() => {}); };
    const audio = button(text.audio, "primary", () => start(true));
    const choices = element("div", "choices");
    choices.append(audio, button(text.video, "", () => start(false)));
    const never = () => { close(); send({ type: "MEETING_NEVER_REMIND" }).catch(() => {}); };
    const footer = element("div", "footer");
    footer.append(button(text.never, "", never), button(text.later, "", close));
    card.append(body, title, hint, choices, footer, element("p", "note", text.neverHint));
    card.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.stopPropagation(); close();
    });
    const sheet = document.createElement("style"); sheet.textContent = style;
    root.append(sheet, card);
    document.documentElement.append(host);
    audio.focus();
  }
  addEventListener("message", async event => {
    if (event.source !== window || event.data?.ownscreenMeeting !== "microphone" || asked) return;
    asked = true;
    try {
      const answer = await send({ type: "MEETING_DETECTED" });
      if (answer?.prompt && answer.text) show(answer.text); else asked = false;
    } catch { asked = false; }
  });
})();
