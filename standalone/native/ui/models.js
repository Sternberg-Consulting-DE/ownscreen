(() => {
  const get = id => document.getElementById(id);
  const { invoke, Channel } = window.__TAURI__.core;
  const panel = get("speechModels"),
    select = get("speechModel"),
    use = get("useModel"),
    remove = get("removeModel"),
    cancel = get("cancelModel"),
    status = get("modelStatus");
  let data,
    busy = false,
    confirming = false;
  function render() {
    const item = data?.items.find(m => m.id === select.value);
    select.disabled = busy || !item;
    use.disabled = busy || !item || data.external || (data.selected === item.id && item.installed);
    use.textContent = item?.installed
      ? data.selected === item.id && !data.external
        ? "In use"
        : "Use model"
      : "Download and use";
    remove.hidden = !item?.installed;
    remove.disabled = busy;
    remove.textContent = confirming ? "Confirm removal" : "Remove model";
  }
  async function load(message = "") {
    const previous = select.value;
    try {
      data = await invoke("speech_models");
      select.replaceChildren(
        ...data.items.map(
          m =>
            new Option(
              m.id[0].toUpperCase() +
                m.id.slice(1) +
                " · " +
                (m.bytes / 1000000).toFixed(1) +
                " MB" +
                (m.installed ? " · installed" : ""),
              m.id,
            ),
        ),
      );
      select.value = previous || data.selected || data.items[0].id;
      const missing = [!data.whisper && "whisper-cli", !data.ffmpeg && "FFmpeg"].filter(Boolean);
      get("modelTools").textContent = [
        data.external
          ? "OWNSCREEN_WHISPER_MODEL overrides the selection."
          : data.selected
            ? "Selected model · " + data.selected
            : "Uses ggml.bin in the recording folder if available.",
        missing.length ? "Required for transcription · " + missing.join(", ") : "",
      ]
        .filter(Boolean)
        .join(" ");
      status.textContent = message;
    } catch (error) {
      data = null;
      status.textContent = String(error);
    }
    render();
  }
  panel.ontoggle = () => {
    if (panel.open && !busy) load();
  };
  select.onchange = () => {
    confirming = false;
    status.textContent = "";
    render();
  };
  remove.onblur = () => {
    confirming = false;
    render();
  };
  async function manage(action) {
    if (busy || !data) return;
    const id = select.value;
    busy = true;
    confirming = false;
    render();
    cancel.hidden = action !== "download";
    status.textContent = action === "download" ? "Downloading…" : "Checking model…";
    const progress = new Channel();
    progress.onmessage = n => {
      if (busy) status.textContent = n === 100 ? "Checking download…" : "Downloading · " + n + "%";
    };
    let result;
    try {
      await invoke("manage_speech_model", { action, id, progress });
      result = action === "remove" ? "Model removed." : "Model ready.";
    } catch (error) {
      result = String(error);
    }
    cancel.hidden = true;
    busy = false;
    await load(result);
  }
  use.onclick = () =>
    manage(data.items.find(m => m.id === select.value).installed ? "activate" : "download");
  remove.onclick = () => {
    if (confirming) return manage("remove");
    confirming = true;
    render();
  };
  cancel.onclick = async () => {
    try {
      await invoke("manage_speech_model", {
        action: "cancel",
        id: select.value,
        progress: new Channel(),
      });
    } catch (error) {
      status.textContent = String(error);
    }
  };
  render();
})();
