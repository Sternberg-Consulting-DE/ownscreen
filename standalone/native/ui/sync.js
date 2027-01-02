// Keeps tags, collections, favorites and names the same as in the Chrome extension while both
// use this library. Chrome sets it up. It runs when the library opens or changes, never on its own.
(() => {
  const { invoke } = window.__TAURI__.core;
  const get = id => document.getElementById(id);
  const clientKey = "ownscreen.sync.client";
  function client() {
    let id = localStorage.getItem(clientKey);
    if (!id) {
      id = "desktop-" + crypto.randomUUID().slice(0, 8);
      localStorage.setItem(clientKey, id);
    }
    return id;
  }
  // Without a file from Chrome nobody reads this app's own, so nothing is written.
  const shared = contents =>
    Array.isArray(contents) && contents.some(([name]) => name.startsWith("chrome-"));
  // Tags are one text here and a list in the shared files.
  const show = (field, value) => (field === "tags" ? value.join(", ") : value);
  const read = (field, value) =>
    field === "tags"
      ? value
          .split(",")
          .map(tag => tag.trim())
          .filter(Boolean)
      : value;

  // key(name, removed) is where the library keeps a file's details. The returned function answers
  // null while the library is not shared, otherwise { files, changed }.
  window.setupLibrarySync = key => {
    const details = (name, removed) => JSON.parse(localStorage.getItem(key(name, removed)) || "{}");
    const move = (from, to) => {
      const data = localStorage.getItem(from);
      if (!data || localStorage.getItem(to)) return;
      localStorage.setItem(to, data);
      localStorage.removeItem(from);
    };
    // A new title given in Chrome becomes the file name.
    async function rename(name, title, present) {
      const extension = name.slice(name.lastIndexOf("."));
      if (!title || title + extension === name) return name;
      let free = title;
      for (let n = 2; present.has(free + extension); n++) free = title + " (" + n + ")";
      try {
        const updated = await invoke("media_action", { action: "rename", name, title: free });
        move(key(name, false), key(updated, false));
        present.delete(name);
        present.add(updated);
        return updated;
      } catch {
        return name; // Open in another app, for example. The file keeps its name.
      }
    }
    async function sync() {
      const folder = window.libraryKey();
      const contents = await invoke("sync_read");
      if (!shared(contents)) return null;
      const [{ entriesFor, fileStem, fileTitle, formatSync, mergeFile, parseSync }, files, trash] =
        await Promise.all([
          import("./shared/library-sync.js"),
          invoke("recordings"),
          invoke("trash_items"),
        ]);
      if (folder !== window.libraryKey()) return null;
      const me = client();
      const before = contents.find(([name]) => name === me)?.[1] ?? "";
      const own = parseSync(before);
      const others = contents
        .filter(([name]) => name !== me)
        .map(([, content]) => parseSync(content))
        .filter(Boolean);
      const present = new Set(files.map(file => file.name));
      // Files deleted in Chrome took the way to the trash without their details.
      for (const { name } of trash) if (!present.has(name)) move(key(name, false), key(name, true));
      const now = Date.now();
      let changed = false;
      // Takes over what is new about a file and returns what this app writes about it.
      function take(file, removed) {
        const data = details(file.name, removed),
          entries = entriesFor(others, file),
          [earlier] = own ? entriesFor([own], file) : [];
        const { entry, changes } = mergeFile({
          own: earlier,
          others: entries,
          local: {
            tags: data.tags || "",
            group: data.group || "",
            favorite: data.favorite === true,
            title: earlier?.title?.[0] ?? fileStem(file.name),
          },
          now,
          show,
          read,
        });
        const { title, ...update } = changes;
        // A copy from Chrome is as old as its recording, not as its file.
        const created = entries.find(other => other.created)?.created ?? data.created;
        if (created !== data.created) update.created = created;
        if (Object.keys(update).length) {
          if (update.tags) update.tags = show("tags", update.tags);
          localStorage.setItem(
            key(file.name, removed),
            JSON.stringify({ tags: "", group: "", ...data, ...update }),
          );
          changed = true;
        }
        return { entry: { size: file.size, ...(created && { created }), ...entry }, title };
      }
      const next = new Map(),
        kept = new Map();
      for (const file of files) {
        const { entry, title } = take(file, false);
        if (title !== undefined) {
          const name = await rename(file.name, fileTitle(title), present);
          if (folder !== window.libraryKey()) return null;
          changed ||= name !== file.name;
          file.name = name;
        }
        next.set(file.name, entry);
      }
      // A file in the trash keeps its name, and its details return with it.
      for (const file of trash) kept.set(file.name, take(file, true).entry);
      const content = formatSync("desktop", next, kept);
      if (content !== before) await invoke("sync_write", { client: me, content });
      return { files, changed };
    }
    let last = Promise.resolve();
    return () => (last = last.catch(() => {}).then(sync));
  };

  const section = get("chromeSync"),
    state = get("chromeSyncStatus");
  section.ontoggle = async () => {
    if (!section.open) return;
    try {
      const contents = await invoke("sync_read");
      state.textContent = shared(contents)
        ? "Set up in Chrome. Tags, collections and names are matched whenever you open Recordings."
        : "Not set up in Chrome yet.";
    } catch (error) {
      state.textContent = String(error);
    }
  };
  get("copyLibraryPath").onclick = async () => {
    try {
      const [path] = await invoke("storage_folder", { action: "status" });
      await navigator.clipboard.writeText(path);
      state.textContent = "Folder path copied.";
    } catch (error) {
      state.textContent = String(error);
    }
  };
})();
