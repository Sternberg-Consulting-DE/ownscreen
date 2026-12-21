(() => {
  const { invoke, Channel } = window.__TAURI__.core;
  const get = id => document.getElementById(id);
  const dialog = get("collectionShare"),
    account = get("collectionAccount"),
    folder = get("collectionFolder"),
    access = get("collectionAccess"),
    start = get("startCollection"),
    stop = get("stopCollection"),
    close = get("closeCollection"),
    links = get("collectionLinks"),
    copy = get("copyCollection");
  const status = text => {
    get("collectionStatus").textContent = text;
  };
  function line(list, text) {
    const li = document.createElement("li");
    li.textContent = text;
    get(list).append(li);
  }
  let generation = 0,
    busy = false;
  dialog.oncancel = e => {
    if (busy) e.preventDefault();
  };
  close.onclick = () => {
    if (!busy) dialog.close();
  };
  dialog.onclose = () => {
    ++generation;
    links.value = "";
    get("collectionList").replaceChildren();
    get("collectionErrors").replaceChildren();
    account.onchange =
      access.onchange =
      folder.oninput =
      start.onclick =
      stop.onclick =
      copy.onclick =
        null;
  };
  window.shareLibraryCollection = async (group, members, belongs) => {
    if (dialog.open || busy || !members.length) return;
    const token = ++generation;
    const recordings = members.map(({ name, size, modified }) => ({
      id: name,
      name,
      size,
      modified,
    }));
    const files = new Map(recordings.map(item => [item.id, item]));
    get("collectionTitle").textContent = "Share " + group;
    get("collectionCount").textContent =
      "All files in this collection (" + files.size + "), including files hidden by filters";
    for (const file of recordings) line("collectionList", file.name);
    folder.value = "OwnScreen";
    account.replaceChildren(new Option("Choose an account", ""));
    access.replaceChildren(new Option("Choose access", ""));
    get("collectionWarning").textContent = "";
    stop.hidden = get("collectionResult").hidden = true;
    start.disabled = access.disabled = account.disabled = true;
    close.disabled = folder.disabled = stop.disabled = false;
    status("Checking accounts…");
    dialog.showModal();
    try {
      const [accounts, { shareCollection, collectionShareText }] = await Promise.all([
        invoke("cloud_accounts"),
        import("./shared/library-share-collection.js"),
      ]);
      if (token !== generation || !dialog.open) return;
      if (!accounts.length) {
        status("Connect OneDrive or Google Drive in rclone first.");
        return;
      }
      accounts.forEach((remote, index) => account.add(new Option(remote.name, String(index))));
      account.disabled = false;
      status("");
      function update() {
        start.disabled = busy || !accounts[account.value] || !access.value || !folder.value.trim();
        get("collectionWarning").textContent =
          access.value === "anyone"
            ? "Anyone with a link can view and download that file without signing in."
            : access.value
              ? "People in your organization with a link can view that file. Earlier public links remain valid."
              : "";
      }
      account.onchange = () => {
        const remote = accounts[account.value];
        access.replaceChildren(new Option("Choose access", ""));
        access.disabled = !remote;
        if (remote?.type === "onedrive") access.add(new Option("Organization", "organization"));
        if (remote) access.add(new Option("Anyone with the link", "anyone"));
        update();
      };
      folder.oninput = access.onchange = update;
      let stopped = false;
      stop.onclick = () => {
        stopped = true;
        stop.disabled = true;
      };
      const valid = name => {
        try {
          return belongs(name);
        } catch {
          return false;
        }
      };
      start.onclick = async () => {
        if (start.disabled || busy) return;
        const remote = accounts[account.value],
          scope = access.value,
          target = folder.value;
        busy =
          start.disabled =
          account.disabled =
          folder.disabled =
          access.disabled =
          close.disabled =
            true;
        stop.hidden = false;
        try {
          const result = await shareCollection({
            recordings,
            provider: remote.type,
            scope,
            current: item => (!stopped && valid(item.name) ? item : null),
            async api(_, { id: name }) {
              const { size, modified } = files.get(name);
              const request = { name, remote, folder: target, selection: { size, modified } };
              status("Uploading " + name);
              if (Channel) {
                request.progress = new Channel();
                request.progress.onmessage = n => {
                  if (request.progress && token === generation)
                    status("Uploading " + name + " (" + n + "%)");
                };
              }
              try {
                const id = await invoke("upload_recording", request);
                request.progress = null;
                if (!valid(name))
                  throw Error("Uploaded, but the collection changed. Link skipped.");
                status("Creating link for " + name);
                return { url: await invoke("cloud_link", { id, access: scope }) };
              } catch (error) {
                throw error instanceof Error ? error : new Error(String(error));
              } finally {
                request.progress = null;
              }
            },
          });
          for (const item of result.failures)
            line("collectionErrors", item.name + " — " + item.error);
          for (const name of result.skipped) line("collectionErrors", name + " — skipped");
          status(
            result.links.length +
              (result.links.length === 1 ? " link ready · " : " links ready · ") +
              result.failures.length +
              " failed · " +
              result.skipped.length +
              " skipped",
          );
          if (result.links.length) {
            links.value = collectionShareText(group, result.links);
            get("collectionResult").hidden = false;
            copy.onclick = async () => {
              try {
                await navigator.clipboard.writeText(links.value);
                if (token === generation) status("Links copied.");
              } catch {
                if (token === generation) {
                  links.select();
                  status("Copy the selected links manually.");
                }
              }
            };
          }
        } catch (error) {
          status(String(error));
        } finally {
          busy = close.disabled = false;
          stop.hidden = true;
        }
      };
    } catch (error) {
      if (token === generation) status(String(error));
    }
  };
})();
