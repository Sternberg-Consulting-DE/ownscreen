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
  const key = get("apiKey"),
    consent = get("apiConsent");
  const paid = () => provider.selectedOptions[0]?.hasAttribute("data-api");
  function revoke() {
    consent.checked = false;
    controls();
  }
  function controls() {
    for (const item of dialog.querySelectorAll("button,textarea,select,input"))
      item.disabled = busy;
    get("summarize").disabled =
      busy ||
      !account ||
      !text.value.trim() ||
      (paid() && (!consent.checked || !model.value.trim() || !!key.value));
    get("setApiKey").disabled = busy || !key.value.trim();
    get("forgetApiKey").disabled = busy || !account;
    consent.disabled = busy || !account || !!key.value || !model.value.trim() || !text.value.trim();
    get("saveNotes").disabled = busy || !text.value.trim();
    get("transcribe").disabled = busy || Boolean(text.value.trim());
    get("readSpeech").disabled = busy || Boolean(text.value.trim());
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
    revoke();
  }
  text.oninput = summary.oninput = changed;
  const language = get("speechLanguage"),
    times = get("speechTimes");
  language.value = localStorage.getItem("ownscreen.speechLanguage") || "auto";
  times.checked = localStorage.getItem("ownscreen.speechTimes") === "true";
  language.onchange = () => localStorage.setItem("ownscreen.speechLanguage", language.value);
  times.onchange = () => localStorage.setItem("ownscreen.speechTimes", String(times.checked));
  window.addEventListener("ownscreen-transcribing", event => {
    const offset = event.detail.offset ?? event.detail;
    const source = ["locally", "system audio", "microphone"][event.detail.track || 0];
    if (busy && dialog.open) status("Transcribing " + source + " from minute " + offset / 60 + "…");
  });
  get("readSpeech").onclick = () =>
    task("Loading transcript…", async () => {
      text.value = await invoke("read_automatic", { name });
      status("Loaded the local transcript. Review it before sharing.");
    });
  get("transcribe").onclick = () =>
    task("Transcribing locally…", async () => {
      const speakers = get("speechSources").checked;
      const formatter = speakers ? await import("./speakers.js") : null;
      const result = await invoke("local_transcript", {
        ...(speakers ? { speakers: true } : {}),
        name,
        language: language.value,
        timestamps: times.checked,
      });
      text.value = speakers
        ? formatter.speakerText(
            result,
            times.checked,
            language.value === "auto" ? navigator.language : language.value,
          )
        : result;
      dirty = true;
      status("Review the transcript before sharing.");
    });
  const model = get("aiModel");
  const question = get("aiQuestion");
  const local = () => provider.value === "ollama";
  const only = get("localOnly"),
    installed = get("localModel");
  function renderProvider() {
    for (const option of provider.options) {
      if (option.value && option.value !== "ollama") option.disabled = only.checked;
    }
    key.value = "";
    consent.checked = false;
    get("apiSettings").hidden = get("apiApproval").hidden = !paid() || only.checked;
    get("modelTitle").textContent = paid() ? "API model ID (required)" : "Model (optional)";
    model.placeholder = paid() ? "Enter the exact model ID" : "Use CLI default";
    model.maxLength = paid() ? 160 : 96;
    model.parentElement.hidden = local() || only.checked;
    get("localModelLabel").hidden = !local();
    get("onlineNotice").hidden = local() || only.checked || paid();
    question.oninput();
  }
  function policy(enabled) {
    only.checked = enabled;
    provider.value = account = "";
    get("account").textContent = "";
    renderProvider();
    controls();
  }
  only.onchange = () =>
    task("Updating AI settings…", async () => {
      const desired = only.checked;
      policy(true);
      policy(await invoke("local_only", { enabled: desired }));
      status("");
    });
  installed.onchange = () => localStorage.setItem("ownscreen.model.ollama", installed.value);
  key.oninput = model.oninput = revoke;
  consent.onchange = controls;
  function updateKey(value) {
    return task("Checking session…", async () => {
      account = "";
      get("account").textContent = "";
      const active = await invoke("api_key", { provider: provider.value, key: value });
      account = active ? "session" : "";
      get("account").textContent = active
        ? "Session key set · checked on first request"
        : "No session key set";
      status("");
    });
  }
  get("setApiKey").onclick = () => {
    const entered = key.value.trim();
    key.value = "";
    consent.checked = false;
    return updateKey(entered);
  };
  get("forgetApiKey").onclick = () => {
    key.value = "";
    consent.checked = false;
    return updateKey("");
  };
  question.oninput = () => {
    revoke();
    if (paid()) {
      get("summarize").textContent =
        "Send to " + provider.selectedOptions[0].textContent.split(" · ")[0];
      return;
    }
    if (local() || only.checked) {
      get("summarize").textContent = question.value.trim() ? "Ask locally" : "Summarize locally";
      return;
    }
    get("summarize").textContent = question.value.trim()
      ? "Send transcript and ask"
      : "Send transcript and summarize";
  };
  model.onchange = () => {
    if (provider.value)
      localStorage.setItem("ownscreen.model." + provider.value, model.value.trim());
  };
  policy(true);
  invoke("local_only")
    .then(value => policy(Boolean(value)))
    .catch(() => policy(true));
  provider.onchange = () => {
    if (only.checked && !local()) provider.value = "";
    renderProvider();
    model.value = localStorage.getItem("ownscreen.model." + provider.value) || "";
    account = "";
    get("account").textContent = "";
    controls();
    if (!provider.value) return;
    if (paid()) return updateKey(null);
    if (local())
      return task("Checking Ollama…", async () => {
        installed.replaceChildren();
        const names = await invoke("local_models");
        installed.replaceChildren(
          ...names.map(name => new Option(name, name, false, name === model.value)),
        );
        account = installed.value;
        get("account").textContent = "Local Ollama · 127.0.0.1";
        status("");
      });
    task("Checking local sign-in…", async () => {
      account = await invoke("assistant_status", { provider: provider.value });
      get("account").textContent = "Connected via " + account;
      status("");
    });
  };
  get("summarize").onclick = () =>
    task("Requesting analysis…", async () => {
      const approved = consent.checked;
      consent.checked = false;
      const answer = paid()
        ? await invoke("api_summary", {
            request: {
              provider: provider.value,
              model: model.value.trim(),
              text: text.value,
              question: question.value.trim() || null,
              consent: approved,
            },
          })
        : local()
          ? await invoke("local_summary", {
              model: installed.value,
              text: text.value,
              question: question.value.trim() || null,
            })
          : await invoke("summarize", {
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
    renderProvider();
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
    get("speechSources").checked = false;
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
