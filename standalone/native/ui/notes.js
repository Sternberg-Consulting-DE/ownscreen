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
  const online = get("onlineSpeech"),
    audioConsent = get("speechConsent"),
    speechModel = get("remoteModel"),
    track = get("remoteTrack"),
    stopAudio = get("stopSpeech"),
    sendAudio = get("sendSpeech"),
    progress = get("remoteProgress");
  const defaults = {
    openai: "whisper-1",
    gemini: "gemini-2.5-flash",
    openrouter: "~google/gemini-flash-latest",
  };
  let resume = null,
    stopRequested = false;
  const signature = () =>
    JSON.stringify([
      name,
      provider.value,
      speechModel.value.trim(),
      track.value,
      language.value,
      times.checked,
    ]);
  function resetAudio() {
    audioConsent.checked = false;
    online.open = false;
    online.hidden = !paid() || !Object.hasOwn(defaults, provider.value);
    speechModel.value = defaults[provider.value] || "";
    track.value = "mix";
    get("remoteHelp").textContent =
      provider.value === "openai"
        ? "Use whisper-1 or gpt-4o-transcribe-diarize. Speaker labels may change between clips."
        : "Choose a model that accepts WAV input.";
    progress.textContent = "";
  }
  function revoke() {
    audioConsent.checked = false;
    consent.checked = false;
    controls();
  }
  function controls() {
    for (const item of dialog.querySelectorAll("button,textarea,select,input"))
      item.disabled = busy;
    const plan = !only.checked && ["codex", "claude"].includes(provider.value);
    get("planPanel").hidden = !plan;
    get("checkUsage").hidden = !account || provider.value !== "codex";
    get("logoutPlan").hidden = !account || !get("logoutConfirm").hidden;
    get("retryPlan").hidden = get("planLink").hidden = !!account;
    get("summarize").disabled =
      busy ||
      !account ||
      !text.value.trim() ||
      (paid() && (!consent.checked || !model.value.trim() || !!key.value));
    get("setApiKey").disabled = busy || !key.value.trim();
    get("forgetApiKey").disabled = busy || !account;
    consent.disabled = busy || !account || !!key.value || !model.value.trim() || !text.value.trim();
    const continuing = resume && resume.signature === signature();
    audioConsent.disabled =
      busy ||
      online.hidden ||
      !account ||
      !!key.value ||
      !speechModel.value.trim() ||
      (!continuing && !!text.value.trim());
    sendAudio.disabled = audioConsent.disabled || !audioConsent.checked;
    sendAudio.textContent =
      (continuing ? "Resume from minute " + resume.offset / 60 + " via " : "Transcribe via ") +
      provider.value;
    stopAudio.disabled = stopRequested;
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
  summary.oninput = changed;
  text.oninput = () => {
    resume = null;
    changed();
  };
  speechModel.oninput = track.onchange = revoke;
  audioConsent.onchange = controls;
  stopAudio.onclick = () => {
    stopRequested = true;
    stopAudio.disabled = true;
  };
  function clock(seconds) {
    const ms = Math.round(seconds * 1000);
    return (
      [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
        .map(n => String(n).padStart(2, "0"))
        .join(":") +
      "." +
      String(ms % 1000).padStart(3, "0")
    );
  }
  sendAudio.onclick = () => {
    if (sendAudio.disabled || !audioConsent.checked) return;
    const id = signature();
    const options = {
      provider: provider.value,
      model: speechModel.value.trim(),
      name,
      track: track.value,
      language: language.value,
      consent: true,
    };
    audioConsent.checked = consent.checked = false;
    stopRequested = false;
    task("Transcribing online…", async () => {
      if (resume?.signature !== id) resume = { signature: id, offset: 0, revision: null };
      stopAudio.hidden = false;
      try {
        while (!stopRequested) {
          progress.textContent =
            "Sending " +
            options.track +
            " audio from minute " +
            resume.offset / 60 +
            " to " +
            options.provider +
            "…";
          const clip = await invoke("speech_clip", {
            request: { ...options, offset: resume.offset, revision: resume.revision },
          });
          const lines = clip.segments.map(
            row => (times.checked ? "[" + clock(row.start) + "] " : "") + row.text,
          );
          if (lines.length) {
            text.value = [text.value, ...lines].filter(Boolean).join("\n");
            dirty = true;
          }
          if (clip.next === null) {
            resume = null;
            progress.textContent = text.value
              ? "Finished. Review the transcript before saving."
              : "No speech detected.";
            status(progress.textContent);
            return;
          }
          resume = { signature: id, offset: clip.next, revision: clip.revision };
        }
        progress.textContent =
          "Stopped. Confirm again to resume from minute " + resume.offset / 60 + ".";
        status(progress.textContent);
      } catch (error) {
        progress.textContent =
          "Stopped at minute " +
          resume.offset / 60 +
          ". Retrying may incur another charge. " +
          String(error);
        throw error;
      } finally {
        stopAudio.hidden = true;
      }
    });
  };
  const language = get("speechLanguage"),
    times = get("speechTimes");
  language.addEventListener("change", revoke);
  times.addEventListener("change", revoke);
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
      resume = null;
      audioConsent.checked = false;
      status("Loaded the local transcript. Review it before sharing.");
    });
  get("transcribe").onclick = () =>
    task("Transcribing locally…", async () => {
      const speakers = get("speechSources").checked;
      const formatter = speakers ? await import("./speakers.js") : null;
      resume = null;
      audioConsent.checked = false;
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
  function planControls() {
    const panel = document.createElement("section");
    panel.id = "planPanel";
    panel.hidden = true;
    function add(tag, id, label = "", parent = panel) {
      const item = document.createElement(tag);
      item.id = id;
      item.textContent = label;
      parent.append(item);
      return item;
    }
    const link = add("div", "planLink");
    link.className = "group";
    link.dataset.connections = "codex claude";
    add("p", "planHint");
    add("button", "checkUsage", "Check Codex usage");
    add("button", "retryPlan", "Check sign-in again");
    add("p", "planUsage").setAttribute("role", "status");
    add("button", "logoutPlan");
    const confirmation = add("div", "logoutConfirm");
    confirmation.hidden = true;
    add("p", "logoutWarning", "", confirmation);
    add("button", "keepPlan", "Stay signed in", confirmation);
    add("button", "confirmLogout", "Sign out of the shared CLI", confirmation);
    get("account").after(panel);
  }
  planControls();
  const planName = () => (provider.value === "codex" ? "Codex" : "Claude Code");
  function renderProvider() {
    get("planUsage").textContent = "";
    get("logoutConfirm").hidden = true;
    get("logoutPlan").textContent = "Sign out of " + planName();
    get("planHint").textContent =
      provider.value === "codex"
        ? "Uses your ChatGPT plan through Codex. Checking usage does not send your notes."
        : "Uses your Claude plan through Claude Code. There, /usage shows your current limits.";
    get("planPanel").dataset.plan = provider.value;
    for (const option of provider.options) {
      if (option.value && option.value !== "ollama") option.disabled = only.checked;
    }
    resetAudio();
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
    audioConsent.checked = false;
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
      try {
        account = await invoke("assistant_status", { provider: provider.value });
      } catch (error) {
        // The row below then offers the next step.
        await window.connections.check([provider.value]);
        throw error;
      }
      get("account").textContent = "Connected via " + account;
      status("");
    });
  };
  window.addEventListener("ownscreen-connection", ({ detail: { id, status } }) => {
    if (dialog.open && !busy && !account && status === "ready" && id === provider.value)
      provider.onchange();
  });
  get("retryPlan").onclick = () => provider.onchange();
  get("checkUsage").onclick = () =>
    task("Checking usage…", async () => {
      const display = get("planUsage");
      display.textContent = "";
      const { windows, allowed } = await invoke("codex_usage");
      const rows = windows.map(({ used, minutes, reset }, index) => {
        const label = !minutes
          ? "Window " + (index + 1)
          : minutes % 1440 === 0
            ? minutes / 1440 + " d"
            : minutes % 60 === 0
              ? minutes / 60 + " h"
              : minutes + " min";
        const until = reset ? " · resets " + new Date(reset * 1000).toLocaleString() : "";
        return label + " · " + used + "% used" + until;
      });
      if (allowed === false)
        rows.unshift("Included usage unavailable. Check your plan before sending.");
      if (allowed === true) rows.unshift("Included usage available.");
      display.replaceChildren(
        ...rows.map(row => {
          const line = document.createElement("span");
          line.textContent = row;
          line.style.display = "block";
          return line;
        }),
      );
      status("Usage checked at " + new Date().toLocaleTimeString());
    });
  get("logoutPlan").onclick = () => {
    get("logoutWarning").textContent =
      "Signing out of " +
      planName() +
      " affects other apps and terminals using this login. Your notes will stay open.";
    get("logoutConfirm").hidden = false;
    controls();
    get("keepPlan").focus();
  };
  get("keepPlan").onclick = () => {
    get("logoutConfirm").hidden = true;
    controls();
    get("logoutPlan").focus();
  };
  get("confirmLogout").onclick = () =>
    task("Signing out…", async () => {
      if (!account || get("logoutConfirm").hidden || only.checked) return;
      const label = planName();
      get("logoutConfirm").hidden = true;
      get("planUsage").textContent = "";
      get("account").textContent = "";
      account = "";
      await invoke("assistant_logout", { provider: provider.value, confirmed: true });
      status("Signed out of " + label + ".");
    });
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
    resume = null;
    get("speechFile").textContent = "";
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
    resume = null;
    get("speechFile").textContent = file;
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
    // The connected plan is ready to use. Nothing is sent before Summarize.
    const plan = window.connections.plan();
    if (!plan || only.checked) return;
    provider.value = plan;
    provider.onchange();
  };
})();
