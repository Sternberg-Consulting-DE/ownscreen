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
    layers,
    current,
    busy = false;

  let trash = false,
    action = "";
  const selection = new Set();
  const annotationKey = (name, removed = trash) =>
    (removed ? "ownscreen.trash." : "ownscreen.media.") + window.libraryKey() + name;
  const metadata = name =>
    JSON.parse(localStorage.getItem(annotationKey(name)) || '{"tags":"","group":""}');
  const sync = window.setupLibrarySync(annotationKey);
  // A recording from Chrome is older than its file here.
  const time = item => (item.created ? item.created / 1000 : item.modified);
  const kind = item =>
    item.name.endsWith(".mp4") || item.name.endsWith(".webm")
      ? "video"
      : item.name.endsWith(".m4a")
        ? "audio"
        : "image";
  // Only decode visible rows. Drop full-size sources as soon as a frame is drawn.
  let reading = 0;
  function previews() {
    const pending = new Set();
    const active = new Map();
    const observer = new IntersectionObserver(
      entries => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting) pending.add(target);
          else {
            pending.delete(target);
            active.get(target)?.();
            target.replaceChildren();
          }
        }
        pump();
      },
      { root: dialog },
    );
    function pump() {
      while (pending.size && active.size < 2 && reading < 2) {
        const slot = pending.values().next().value;
        pending.delete(slot);
        if (slot.isConnected && !active.has(slot)) load(slot);
      }
    }
    async function load(slot) {
      const { name, type } = slot.dataset;
      const video = type === "video";
      const media = document.createElement(video ? "video" : "img");
      let url;
      function finish() {
        if (active.get(slot) !== finish) return;
        active.delete(slot);
        clearTimeout(timer);
        media.onload = media.onloadeddata = media.onerror = null;
        media.removeAttribute("src");
        if (video) media.load();
        if (url) URL.revokeObjectURL(url);
        queueMicrotask(pump);
      }
      active.set(slot, finish);
      let timer;
      media.onerror = finish;
      const render = () => {
        if (active.get(slot) !== finish) return;
        try {
          const width = video ? media.videoWidth : media.naturalWidth;
          const height = video ? media.videoHeight : media.naturalHeight;
          if (!width || !height) return;
          const frame = document.createElement("canvas");
          const scale = Math.min(320 / width, 180 / height, 1);
          frame.width = Math.max(1, Math.round(width * scale));
          frame.height = Math.max(1, Math.round(height * scale));
          frame.getContext("2d").drawImage(media, 0, 0, frame.width, frame.height);
          slot.replaceChildren(frame);
        } finally {
          finish();
        }
      };
      try {
        // Native reads cannot be cancelled. Count them across filter changes.
        let source;
        reading++;
        try {
          source = await invoke(video ? "playback" : "library_image", { name });
        } finally {
          reading--;
          thumbnails?.pump();
        }
        if (active.get(slot) !== finish) return;
        timer = setTimeout(finish, 5000);
        if (video) {
          media.muted = true;
          media.playsInline = true;
          media.preload = "auto";
          media.onloadeddata = render;
          media.src = convertFileSrc(source);
        } else {
          url = URL.createObjectURL(new Blob([source], { type: window.imageType(name) }));
          media.onload = render;
          media.src = url;
        }
      } catch {
        finish();
      }
    }
    return {
      pump,
      add(button, item) {
        const slot = document.createElement("span");
        slot.className = "filePreview";
        slot.setAttribute("aria-hidden", "true");
        slot.dataset.name = item.name;
        slot.dataset.type = kind(item);
        button.prepend(slot);
        observer.observe(slot);
      },
      dispose() {
        observer.disconnect();
        observer.takeRecords();
        pending.clear();
        for (const finish of active.values()) finish();
        get("results")
          .querySelectorAll(".filePreview")
          .forEach(slot => slot.remove());
      },
    };
  }
  let thumbnails;
  function resetSelection() {
    selection.clear();
    controls();
  }
  function controls() {
    action = "";
    get("fileEntry").hidden = true;
    get("relinkFile").hidden = trash || selection.size !== 1;
    get("fileActions").hidden = !selection.size;
    get("countSelected").textContent = selection.size + " selected";
    get("renameFile").hidden = get("showFile").hidden = trash || selection.size !== 1;
    get("groupFiles").hidden = get("tagFiles").hidden = trash;
    get("removeFiles").textContent = trash ? "Restore" : "Move to trash";
  }
  const missing = get("missingFile");
  function candidates(target, files) {
    const prefix = annotationKey("", false);
    const suffix = target.slice(target.lastIndexOf("."));
    const available = new Set(files.map(file => file.name));
    return Object.keys(localStorage)
      .filter(key => key.startsWith(prefix) && key.endsWith(suffix))
      .map(key => key.slice(prefix.length))
      .filter(name => {
        // Custom folder keys contain a separator that cannot occur in a media name.
        if (name.includes("|") || available.has(name)) return false;
        const data = metadata(name);
        return data.tags || data.group || data.favorite;
      })
      .sort();
  }
  async function relink(target) {
    const source = missing.value;
    const folder = window.libraryKey();
    const files = await invoke("recordings");
    if (
      trash ||
      folder !== window.libraryKey() ||
      !files.some(file => file.name === target) ||
      !candidates(target, files).includes(source)
    ) {
      throw new Error("Files changed. Select the recording again.");
    }
    const currentData = metadata(target);
    if (currentData.tags || currentData.group || currentData.favorite)
      throw new Error("This item already has library details. Nothing was changed.");
    localStorage.setItem(annotationKey(target), JSON.stringify(metadata(source)));
    localStorage.removeItem(annotationKey(source));
  }
  function edit(mode) {
    action = mode;
    const name = [...selection][0];
    const field = get("fileValue");
    missing.hidden = mode !== "relink";
    if (mode === "relink") {
      const names = candidates(name, items);
      if (!names.length) {
        controls();
        status("No missing files with saved tags or collections of this type in this folder.");
        return;
      }
      missing.replaceChildren(
        ...names.map(old => {
          const data = metadata(old);
          return new Option([old, data.group, data.tags].filter(Boolean).join(" · "), old);
        }),
      );
    }
    field.hidden = mode === "relink" || mode === "trash" || mode === "restore";
    get("fileEntry").hidden = false;
    get("filePrompt").textContent = {
      relink: "Move tags and collection from a missing file to " + name + "? Files stay in place.",
      rename: "New name without extension",
      tags: "Replace tags (comma separated)",
      group: "Collection name (leave blank to remove)",
      trash: "Move " + selection.size + " selected files to OwnScreen trash?",
      restore: "Restore " + selection.size + " files?",
    }[mode];
    field.value =
      mode === "rename"
        ? name.slice(0, name.lastIndexOf("."))
        : selection.size === 1
          ? metadata(name)[mode] || ""
          : "";
    get("filePrompt").htmlFor = missing.hidden ? "fileValue" : "missingFile";
    if (!missing.hidden) missing.focus();
    if (!field.hidden) field.focus();
  }
  async function perform(mode) {
    if (busy || !mode || !selection.size) return;
    busy = true;
    const value = get("fileValue").value.trim();
    const names = [...selection];
    let error = "";
    get("files").inert = true;
    get("closeLibrary").disabled = true;
    try {
      for (const name of names) {
        if (mode === "relink") await relink(name);
        else if (mode === "tags" || mode === "group") {
          localStorage.setItem(
            annotationKey(name),
            JSON.stringify({ ...metadata(name), [mode]: value }),
          );
        } else {
          const updated = await invoke("media_action", { action: mode, name, title: value });
          if (mode === "trash" || mode === "restore" || (mode === "rename" && updated !== name)) {
            localStorage.setItem(
              annotationKey(updated, mode === "trash"),
              JSON.stringify(metadata(name)),
            );
            localStorage.removeItem(annotationKey(name));
          }
        }
      }
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
      get("files").inert = false;
      get("closeLibrary").disabled = false;
      if (mode !== "reveal") await browse();
      if (error) status(error);
    }
  }
  get("showFile").onclick = () => perform("reveal");
  get("relinkFile").onclick = () => edit("relink");
  get("renameFile").onclick = () => edit("rename");
  get("groupFiles").onclick = () => edit("group");
  get("tagFiles").onclick = () => edit("tags");
  get("removeFiles").onclick = () => edit(trash ? "restore" : "trash");
  get("cancelFiles").onclick = controls;
  get("applyFiles").onclick = () => perform(action);
  get("clearFiles").onclick = () => {
    resetSelection();
    display();
  };
  get("reviewBackup").onclick = () => {
    if (!trash && !busy)
      window.reviewBackups(
        async moved => {
          for (const name of moved) {
            localStorage.setItem(annotationKey(name, true), JSON.stringify(metadata(name)));
            localStorage.removeItem(annotationKey(name, false));
          }
          await browse();
        },
        name => metadata(name).favorite === true,
      );
  };
  get("showTrash").onclick = () => {
    trash = !trash;
    get("find").value = get("fileKind").value = get("fileCollection").value = "";
    browse();
  };
  get("gridView").onclick = () => {
    const grid = get("results").classList.toggle("grid");
    get("gridView").textContent = grid ? "List" : "Grid";
  };
  const renameCollection = window.setupCollectionRename({
    members: group => items.filter(item => item.group === group).map(item => item.name),
    key: name => annotationKey(name, false),
    refresh: browse,
  });
  get("shareCollection").onclick = () => {
    const group = get("fileCollection").value;
    if (!group || trash || busy) return;
    const key = window.libraryKey();
    const members = items.filter(item => item.group === group);
    window.shareLibraryCollection(
      group,
      members,
      name => !trash && key === window.libraryKey() && metadata(name).group === group,
    );
  };
  function display() {
    const query = get("find").value.trim().toLocaleLowerCase();
    const media = get("fileKind").value,
      order = get("fileOrder").value,
      collection = get("fileCollection").value;
    renameCollection.hidden = get("shareCollection").hidden = trash || !collection;
    const matches = items.filter(
      item =>
        (!media || kind(item) === media) &&
        (!collection || item.group === collection) &&
        [item.name, item.tags, item.group].some(value => value.toLocaleLowerCase().includes(query)),
    );
    if (order === "date") matches.sort((a, b) => time(b) - time(a));
    if (order === "name") matches.sort((a, b) => a.name.localeCompare(b.name));
    if (order === "size") matches.sort((a, b) => b.size - a.size);
    get("fileUsage").textContent =
      matches.length +
      " items · " +
      (matches.reduce((sum, item) => sum + item.size, 0) / 1048576).toFixed(1) +
      " MB";
    const list = get("results");
    thumbnails?.dispose();
    thumbnails = !trash && window.IntersectionObserver ? previews() : null;
    list.replaceChildren();
    for (const item of matches.slice(0, limit)) {
      const button = document.createElement("button");
      const name = document.createElement("strong");
      name.textContent = item.name;
      const info = document.createElement("small");
      info.textContent =
        new Date(time(item) * 1000).toLocaleString() +
        " · " +
        (item.size / 1048576).toFixed(1) +
        " MB";
      button.append(name, info);
      if (kind(item) !== "audio") thumbnails?.add(button, item);
      if (item.tags || item.group)
        info.textContent += [item.group, item.tags]
          .filter(Boolean)
          .map(value => " · " + value)
          .join("");
      const row = document.createElement("div"),
        check = document.createElement("input");
      check.type = "checkbox";
      check.setAttribute("aria-label", "Select " + item.name);
      check.checked = selection.has(item.name);
      check.onchange = () => {
        if (check.checked) selection.add(item.name);
        else selection.delete(item.name);
        controls();
      };
      button.onclick = () =>
        trash
          ? check.click()
          : kind(item) === "image"
            ? window.openLibraryImage(item.name)
            : open(item.name);
      row.append(check, button);
      list.append(row);
    }
    get("more").hidden = matches.length <= limit;
    status(
      matches.length
        ? ""
        : query
          ? "No matches."
          : trash
            ? "Trash is empty."
            : "Your saved videos and images will appear here.",
    );
  }
  const fields = get("effectFields");
  const speed = fields.querySelector("[name=speed]");
  speed.onchange = () => {
    player.playbackRate = Number(speed.value);
  };
  let musicId,
    musicRequest = 0;
  const sample = get("musicSample"),
    level = get("musicVolume"),
    duck = get("musicDuck");
  function removeMusic() {
    musicRequest++;
    musicId = undefined;
    sample.pause();
    sample.removeAttribute("src");
    sample.load();
    get("musicName").textContent = "";
    level.value = "20";
    duck.checked = false;
    get("removeMusic").hidden = get("musicOptions").hidden = true;
    get("pickMusic").disabled = false;
  }
  get("removeMusic").onclick = removeMusic;
  level.oninput = () => {
    if (level.checkValidity()) sample.volume = level.valueAsNumber / 100;
  };
  sample.onplay = () => {
    if (busy) sample.pause();
    else player.pause();
  };
  player.addEventListener("play", () => sample.pause());
  get("pickMusic").onclick = async () => {
    const request = ++musicRequest;
    get("pickMusic").disabled = true;
    sample.pause();
    try {
      const selection = await invoke("choose_music");
      if (!selection || request !== musicRequest || busy) return;
      const [id, path, name] = selection;
      musicId = id;
      get("musicName").textContent = name;
      sample.src = convertFileSrc(path);
      level.oninput();
      get("removeMusic").hidden = get("musicOptions").hidden = false;
    } catch (error) {
      if (request === musicRequest) status(String(error));
    } finally {
      if (request === musicRequest) get("pickMusic").disabled = false;
    }
  };
  get("speedPauses").onclick = () => {
    if (trimmer && !busy) window.pauseEdit.toggle(current, () => trimmer.segments());
  };
  function resetEffects() {
    window.pauseEdit.reset();
    removeMusic();
    for (const field of fields.querySelectorAll("input[name]")) {
      field.value = field.defaultValue;
      field.checked = false;
    }
    speed.value = "1";
    speed.onchange();
  }
  get("resetEffects").onclick = resetEffects;
  function effects() {
    const result = { speed: Number(speed.value) };
    for (const field of fields.querySelectorAll("input[name]")) {
      if (!field.checkValidity()) {
        get("effects").open = true;
        field.reportValidity();
        return null;
      }
      result[field.name] = field.type === "checkbox" ? field.checked : field.valueAsNumber;
    }
    if (musicId !== undefined) {
      if (!level.checkValidity()) {
        get("effects").open = true;
        level.reportValidity();
        return null;
      }
      result.music = { id: musicId, level: level.valueAsNumber, duck: duck.checked };
    }
    if (!window.pauseEdit.configure(result)) {
      status("Wait for pause analysis or cancel it before saving.");
      return null;
    }
    result.volume /= 100;
    if (
      (player.videoWidth && result.left + result.right >= player.videoWidth) ||
      (player.videoHeight && result.top + result.bottom >= player.videoHeight)
    ) {
      status("Crop must leave a visible image.");
      return null;
    }
    return result;
  }
  const panel = get("layers");
  panel.ontoggle = async () => {
    if (!panel.open || layers || !trimmer) return;
    const request = version;
    try {
      const { createLayers } = await import("./layers.js");
      if (request === version && panel.open && !layers) layers = createLayers(player);
    } catch (error) {
      if (request === version) status(String(error));
    }
  };
  function release() {
    thumbnails?.dispose();
    thumbnails = null;
    layers?.dispose();
    layers = null;
    panel.open = false;
    panel.hidden = true;
    resetEffects();
    get("effects").open = false;
    version++;
    get("speedPauses").disabled = true;
    trimmer?.dispose();
    trimmer = null;
    player.onloadedmetadata = player.onerror = null;
    player.pause();
    player.removeAttribute("src");
    player.load();
    get("timeline").replaceChildren();
    save.disabled = true;
  }
  function fill(list) {
    items = list.map(item => ({ ...item, ...metadata(item.name) }));
    const dropdown = get("fileCollection"),
      previous = dropdown.value;
    const groups = [...new Set(items.map(item => item.group).filter(Boolean))].sort();
    dropdown.replaceChildren(
      new Option("All collections", ""),
      ...groups.map(group => new Option(group, group, false, group === previous)),
    );
    display();
  }
  async function browse() {
    release();
    const request = version;
    resetSelection();
    get("libraryTitle").textContent = trash ? "OwnScreen trash" : "Recordings";
    renameCollection.hidden = get("shareCollection").hidden = true;
    get("reviewBackup").hidden = trash;
    get("showTrash").textContent = trash ? "Back to library" : "Trash";
    get("files").hidden = false;
    get("edit").hidden = true;
    get("results").replaceChildren();
    get("more").hidden = true;
    items = [];
    status("Loading recordings…");
    if (!dialog.open) dialog.showModal();
    get("find").focus();
    try {
      await window.storageReady;
      let problem = "";
      const synced = await sync().catch(error => {
        problem = "Could not match the details with Chrome. " + error;
      });
      const list = trash
        ? await invoke("trash_items")
        : synced?.files || (await invoke("recordings"));
      if (request !== version) return;
      fill(list);
      if (problem) status(problem);
    } catch (error) {
      if (request === version) status(String(error));
    }
  }
  // Back from Chrome with the list open: show what changed there.
  window.addEventListener("focus", async () => {
    const idle = () => dialog.open && !trash && !busy && !selection.size && !get("files").hidden;
    if (!idle()) return;
    const request = version;
    const synced = await sync().catch(() => null);
    if (!synced || request !== version || !idle()) return;
    const names = list => list.map(item => item.name).join("\n");
    if (synced.changed || names(synced.files) !== names(items)) fill(synced.files);
  });
  async function open(name) {
    release();
    const request = version;
    current = name;
    const audioOnly = name.endsWith(".m4a");
    get("exportFormat").hidden = get("effects").hidden = save.hidden = audioOnly;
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
        if (audioOnly) {
          status("Audio recording");
          return;
        }
        if (!Number.isFinite(player.duration) || player.duration < 0.1) {
          status("Recording too short or incomplete.");
          return;
        }
        trimmer = createTrimmer({
          video: player,
          duration: player.duration,
          objectUrl: url,
          onChange: () => {
            status("");
            if (trimmer) window.pauseEdit.update(trimmer.segments());
          },
        });
        get("speedPauses").disabled = false;
        get("timeline").append(trimmer.element);
        get("previewVideoEditButton").onclick = () =>
          trimmer.preview().catch(error => status(String(error)));
        panel.hidden = !player.videoWidth;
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
    window.openNotes(
      current,
      trimmer
        ? (window.pauseEdit.timeline() ??
            trimmer.segments().map(p => ({ ...p, rate: Number(speed.value) })))
        : null,
    );
  };
  save.onclick = async () => {
    if (!trimmer || busy || get("pickMusic").disabled) return;
    if (layers?.tracking()) return status("Finish or cancel motion tracking before exporting.");
    sample.pause();
    const settings = effects();
    if (!settings) return;
    get("layerFields").disabled = true;
    get("exportFormat").disabled = fields.disabled = true;
    busy = true;
    player.pause();
    trimmer.setDisabled(true);
    save.disabled = get("back").disabled = get("closeLibrary").disabled = true;
    status("Saving edited copy…");
    try {
      if (layers?.count()) settings.layers = await layers.encode();
      const name = await invoke("export_video", {
        name: current,
        parts: trimmer.segments(),
        mutes: trimmer.value().mutes,
        effects: settings,
        webm: get("exportFormat").value === "webm",
      });
      status("Saved " + name);
      get("find").value = "";
    } catch (error) {
      status(String(error));
    } finally {
      busy = false;
      get("layerFields").disabled = false;
      get("exportFormat").disabled = fields.disabled = false;
      trimmer.setDisabled(false);
      save.disabled = get("back").disabled = get("closeLibrary").disabled = false;
    }
  };
  get("fileCollection").onchange =
    get("fileKind").onchange =
    get("fileOrder").onchange =
    get("find").oninput =
      () => {
        resetSelection();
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
