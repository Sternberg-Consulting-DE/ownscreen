(() => {
  const get = id => document.getElementById(id);
  const dialog = get("notes"),
    text = get("transcript"),
    summary = get("summary"),
    provider = get("provider");
  const { invoke } = window.__TAURI__.core;
  let busy = false,
    account = "",
    name = "",
    dirty = false;
  const status = msg => {
    get("notesState").textContent = msg;
  };
  function controls() {
    for (const item of dialog.querySelectorAll("button,textarea,select,input"))
      item.disabled = busy;
    get("summarize").disabled = busy || !account || !text.value.trim();
    get("saveNotes").disabled = busy || !text.value.trim();
    get("transcribe").disabled = busy || Boolean(text.value.trim());
  }
  async function task(label, action) {
    if (busy) return;
    busy = true;
    controls();
    status(label);
    try {
      await action();
    } catch (error) {
      status(String(error));
    } finally {
      busy = false;
      controls();
    }
  }
  function changed() {
    dirty = true;
    controls();
  }
  text.oninput = summary.oninput = changed;
  const language = get("speechLanguage"),
    times = get("speechTimes");
  language.value = localStorage.getItem("ownscreen.speechLanguage") || "auto";
  times.checked = localStorage.getItem("ownscreen.speechTimes") === "true";
  language.onchange = () => localStorage.setItem("ownscreen.speechLanguage", language.value);
  times.onchange = () => localStorage.setItem("ownscreen.speechTimes", String(times.checked));
  window.addEventListener("ownscreen-transcribing", event => {
    if (busy && dialog.open) status("Transcribing locally from minute " + event.detail / 60 + "…");
  });
  get("transcribe").onclick = () =>
    task("Transcribing locally…", async () => {
      text.value = await invoke("local_transcript", {
        name,
        language: language.value,
        timestamps: times.checked,
      });
      dirty = true;
      status("Review the transcript before sharing.");
    });
  const model = get("aiModel");
  const question = get("aiQuestion");
  question.oninput = () => {
    get("summarize").textContent = question.value.trim()
      ? "Send transcript and ask"
      : "Send transcript and summarize";
  };
  model.onchange = () => {
    if (provider.value)
      localStorage.setItem("ownscreen.model." + provider.value, model.value.trim());
  };
  provider.onchange = () => {
    model.value = localStorage.getItem("ownscreen.model." + provider.value) || "";
    account = "";
    get("account").textContent = "";
    controls();
    if (!provider.value) return;
    task("Checking local sign-in…", async () => {
      account = await invoke("assistant_status", { provider: provider.value });
      get("account").textContent = "Connected via " + account;
      status("");
    });
  };
  get("summarize").onclick = () =>
    task("Requesting analysis…", async () => {
      const answer = await invoke("summarize", {
        provider: provider.value,
        account,
        text: text.value,
        ...(model.value.trim() ? { model: model.value.trim() } : {}),
        ...(question.value.trim() ? { question: question.value.trim() } : {}),
      });
      const entry = question.value.trim() ? question.value.trim() + "\n" + answer : answer;
      summary.value = [summary.value, entry].filter(Boolean).join("\n\n");
      dirty = true;
      status("Review the response before saving.");
    });
  get("saveNotes").onclick = () =>
    task("Saving…", async () => {
      const path = await invoke("save_notes", {
        name,
        transcript: text.value,
        summary: summary.value,
      });
      status("Saved to " + path);
      dirty = false;
    });
  function close() {
    if (busy) return;
    if (dirty && get("closeNotes").textContent !== "Discard notes") {
      get("closeNotes").textContent = "Discard notes";
      status("Unsaved changes. Save a local copy or choose Discard notes.");
      return;
    }
    text.value = summary.value = provider.value = account = name = "";
    get("account").textContent = "";
    model.value = question.value = "";
    question.oninput();
    dialog.close();
  }
  get("closeNotes").onclick = close;
  dialog.oncancel = e => {
    e.preventDefault();
    if (!dirty) close();
    else status("Save a copy or use Close to discard unsaved notes.");
  };
  let timeline;
  for (const format of ["srt", "vtt"]) {
    get(format === "srt" ? "saveSrt" : "saveVtt").onclick = () =>
      task("Saving captions…", async () => {
        const { captions } = await import("./captions.js");
        const data = captions(text.value, format, get("editedCaptions").checked ? timeline : null);
        const path = await invoke("save_captions", { name, format, data });
        status("Saved to " + path);
      });
  }
  window.openNotes = (file, edits = null) => {
    timeline = edits;
    get("editedCaptions").checked = false;
    get("editedCaptions").parentElement.hidden = !edits;
    get("captions").open = false;
    name = file;
    dirty = false;
    get("closeNotes").textContent = "Close";
    status("");
    controls();
    dialog.showModal();
  };
})();
