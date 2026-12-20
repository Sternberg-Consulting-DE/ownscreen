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
    for (const item of dialog.querySelectorAll("button,textarea,select")) item.disabled = busy;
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
  get("transcribe").onclick = () =>
    task("Transcribing locally…", async () => {
      text.value = await invoke("local_transcript", { name });
      dirty = true;
      status("Review the transcript before sharing.");
    });
  provider.onchange = () => {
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
    task("Requesting summary…", async () => {
      summary.value = await invoke("summarize", {
        provider: provider.value,
        account,
        text: text.value,
      });
      dirty = true;
      status("Review the summary before saving.");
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
    dialog.close();
  }
  get("closeNotes").onclick = close;
  dialog.oncancel = e => {
    e.preventDefault();
    if (!dirty) close();
    else status("Save a copy or use Close to discard unsaved notes.");
  };
  window.openNotes = file => {
    name = file;
    dirty = false;
    get("closeNotes").textContent = "Close";
    status("");
    controls();
    dialog.showModal();
  };
})();
