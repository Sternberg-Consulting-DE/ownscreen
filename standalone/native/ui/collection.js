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

// The desktop library stores collection names on individual files. Recheck
// membership before applying the change, including rows hidden by filters.
window.setupCollectionRename = ({ members, key, refresh }) => {
  const select = document.getElementById("fileCollection");
  const button = document.createElement("button");
  button.hidden = true;
  button.id = "renameCollection";
  button.textContent = "Rename collection…";
  document.getElementById("shareCollection").before(button);
  const dialog = document.createElement("dialog");
  dialog.id = "collectionRename";
  dialog.setAttribute("aria-labelledby", "renameTitle");
  dialog.innerHTML = `
    <form>
      <h2 id="renameTitle">Rename collection</h2>
      <p></p>
      <label>New name<input type="text" maxlength="180" required /></label>
      <output role="alert"></output>
      <div class="row">
        <button type="button">Cancel</button>
        <button type="submit">Rename</button>
      </div>
    </form>`;
  document.body.append(dialog);
  const field = dialog.querySelector("input");
  const form = dialog.querySelector("form");
  const message = dialog.querySelector("output");
  const cancel = dialog.querySelector("button");
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => {
    if (form.inert) event.preventDefault();
  };
  button.onclick = () => {
    const group = select.value;
    const names = new Set(members(group));
    if (!group || !names.size || button.hidden) return;
    const folder = window.libraryKey();
    dialog.querySelector("p").textContent =
      names.size === 1
        ? "This collection contains one item. Its file name stays the same."
        : `This affects all ${names.size} items, including those hidden by filters. File names stay the same.`;
    field.value = group;
    message.textContent = "";
    dialog.showModal();
    field.select();
    form.onsubmit = async event => {
      event.preventDefault();
      if (form.inert) return;
      const next = field.value.trim();
      if (!next || next === group) {
        message.textContent = "Enter a different name.";
        return;
      }
      form.inert = true;
      try {
        const files = await window.__TAURI__.core.invoke("recordings");
        if (folder !== window.libraryKey() || select.value !== group || button.hidden)
          throw Error("Library changed. Reopen the collection.");
        const updates = [];
        for (const { name } of files) {
          const id = key(name);
          const raw = localStorage.getItem(id);
          if (!raw) continue;
          const data = JSON.parse(raw);
          if (data.group === next) throw Error("A collection with this name already exists.");
          if (data.group !== group) continue;
          if (!names.has(name)) throw Error("Collection changed. Reopen the library.");
          updates.push({ id, raw, value: JSON.stringify({ ...data, group: next }) });
        }
        if (updates.length !== names.size) throw Error("Collection changed. Reopen the library.");
        let written = 0;
        try {
          for (const { id, value } of updates) {
            localStorage.setItem(id, value);
            written++;
          }
        } catch {
          while (written) {
            const { id, raw } = updates[--written];
            localStorage.setItem(id, raw);
          }
          throw Error("Could not save the collection. Previous names restored.");
        }
        select.selectedOptions[0].value = next;
        select.selectedOptions[0].textContent = next;
        dialog.close();
        await refresh();
      } catch (error) {
        message.textContent = error.message || String(error);
      } finally {
        form.inert = false;
      }
    };
  };
  return button;
};
