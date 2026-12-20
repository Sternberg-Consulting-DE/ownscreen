(() => {
  const get = id => document.getElementById(id);
  const { invoke, convertFileSrc } = window.__TAURI__.core;
  const dialog = get("library"),
    player = get("player"),
    save = get("exportVideo");
  const status = message => {
    get("fileMessage").textContent = message;
  };
  let items = [],
    limit = 30,
    version = 0,
    trimmer,
    current,
    busy = false;

  function display() {
    const query = get("find").value.trim().toLocaleLowerCase();
    const matches = items.filter(item => item.name.toLocaleLowerCase().includes(query));
    const list = get("results");
    list.replaceChildren();
    for (const item of matches.slice(0, limit)) {
      const button = document.createElement("button");
      const name = document.createElement("strong");
      name.textContent = item.name;
      const info = document.createElement("small");
      info.textContent =
        new Date(item.modified * 1000).toLocaleString() +
        " · " +
        (item.size / 1048576).toFixed(1) +
        " MB";
      button.append(name, info);
      button.onclick = () => open(item.name);
      list.append(button);
    }
    get("more").hidden = matches.length <= limit;
    status(
      matches.length ? "" : query ? "No matches." : "Your saved MP4 recordings will appear here.",
    );
  }
  function release() {
    version++;
    trimmer?.dispose();
    trimmer = null;
    player.onloadedmetadata = player.onerror = null;
    player.pause();
    player.removeAttribute("src");
    player.load();
    get("timeline").replaceChildren();
    save.disabled = true;
  }
  async function browse() {
    release();
    const request = version;
    get("libraryTitle").textContent = "Recordings";
    get("files").hidden = false;
    get("edit").hidden = true;
    get("results").replaceChildren();
    get("more").hidden = true;
    items = [];
    status("Loading recordings…");
    if (!dialog.open) dialog.showModal();
    get("find").focus();
    try {
      const list = await invoke("recordings");
      if (request !== version) return;
      items = list;
      display();
    } catch (error) {
      if (request === version) status(String(error));
    }
  }
  async function open(name) {
    release();
    const request = version;
    current = name;
    get("libraryTitle").textContent = name;
    get("files").hidden = true;
    get("edit").hidden = false;
    status("Opening recording…");
    try {
      const [path, { createTrimmer }] = await Promise.all([
        invoke("playback", { name }),
        import("./shared/video-trimmer.js"),
      ]);
      if (request !== version) return;
      const url = convertFileSrc(path);
      player.onerror = () => status("This video cannot be played on this system.");
      player.onloadedmetadata = () => {
        if (request !== version || trimmer) return;
        if (!Number.isFinite(player.duration) || player.duration < 0.1) {
          status("Recording too short or incomplete.");
          return;
        }
        trimmer = createTrimmer({
          video: player,
          duration: player.duration,
          objectUrl: url,
          onChange: () => status(""),
        });
        get("timeline").append(trimmer.element);
        get("previewVideoEditButton").onclick = () =>
          trimmer.preview().catch(error => status(String(error)));
        save.disabled = false;
        status("Exports require FFmpeg. The original stays unchanged.");
      };
      player.src = url;
    } catch (error) {
      if (request === version) status(String(error));
    }
  }
  get("cloudButton").onclick = () => {
    player.pause();
    window.openCloud(current);
  };
  get("notesButton").onclick = () => {
    player.pause();
    window.openNotes(current);
  };
  save.onclick = async () => {
    if (!trimmer || busy) return;
    busy = true;
    player.pause();
    trimmer.setDisabled(true);
    save.disabled = get("back").disabled = get("closeLibrary").disabled = true;
    status("Saving edited copy…");
    try {
      const name = await invoke("export_video", {
        name: current,
        parts: trimmer.segments(),
        mutes: trimmer.value().mutes,
      });
      status("Saved " + name);
      get("find").value = "";
    } catch (error) {
      status(String(error));
    } finally {
      busy = false;
      trimmer.setDisabled(false);
      save.disabled = get("back").disabled = get("closeLibrary").disabled = false;
    }
  };
  get("find").oninput = () => {
    limit = 30;
    display();
  };
  get("more").onclick = () => {
    limit += 30;
    display();
  };
  get("browse").onclick = get("back").onclick = browse;
  get("closeLibrary").onclick = () => dialog.close();
  dialog.oncancel = event => {
    if (busy) event.preventDefault();
  };
  dialog.onclose = release;
})();
