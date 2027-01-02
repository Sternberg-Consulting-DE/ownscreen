// Keeps "Meine Aufnahmen" and the library of the desktop app the same through one folder on
// this computer (see library-sync.js for the rules). Runs in the service worker only, one pass
// at a time, when something changed or a page asks for it; there is no polling.
import { inSharedFolder } from "./capture-core.js";
import { folderAccess, getSyncFolder, setSyncFolder, sharedFile } from "./folder-handle.js";
import { entriesFor, fileStem, fileTitle, formatSync, mergeFile, parseSync, SYNC_FOLDER, TRASH_FOLDER } from "./library-sync.js";
import { cleanName, RECORDING_NAME_LENGTH } from "./names.js";
import { collectionOf, COLLECTION_NAME_LENGTH, loadCollections } from "./recording-collections.js";
import { recordingFilename, sameContents, saveFile } from "./recording-folder.js";
import { normalizeTags } from "./recording-tags.js";

const SETTINGS_KEY = "librarySync";
// Copying stops after this time, so a page can show progress and a recording can start.
const PASS_MS = 15000;
const SOON_MS = 1500;
const TYPES = { mp4: "video/mp4", webm: "video/webm", m4a: "audio/mp4", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
const MEDIA = new RegExp(`^[^.].*\\.(${Object.keys(TYPES).join("|")})$`);
const extension = name => name.slice(name.lastIndexOf("."));
const stamp = ({ size, modified }) => `${size}:${modified}`;
const fileOf = ({ name, size, modified }) => ({ name, size, modified });
const tidy = (value, length) => { try { return cleanName(value, length); } catch { return ""; } };
// How this app shows a shared value, so a long tag from the desktop app is not a change.
const show = (field, value) => field === "tags" ? normalizeTags(value)
  : field === "group" ? tidy(value, COLLECTION_NAME_LENGTH) : field === "title" ? tidy(value, RECORDING_NAME_LENGTH) : value;

const existing = (folder, name) => folder.getDirectoryHandle(name).catch(error => {
  if (error.name === "NotFoundError") return null;
  throw error;
});
// The media files of a folder by name. names also holds files that could not be read just now.
async function mediaFiles(folder) {
  const handles = new Map();
  for await (const [name, handle] of folder.entries()) if (handle.kind === "file" && MEDIA.test(name)) handles.set(name, handle);
  const files = await Promise.all([...handles].map(async ([name, handle]) => {
    const file = await handle.getFile().catch(() => null);
    return file?.size ? [name, { name, size: file.size, modified: file.lastModified }] : null;
  }));
  return { files: new Map(files.filter(Boolean)), names: new Set(handles.keys()) };
}

export function createBackgroundSync({ ExtensionStore, storage, exportBlob, collections, forgetRecordingLinks, isIdle, inUse, changed }) {
  let running = null, timer, writes = Promise.resolve();
  const settings = async () => (await storage.get(SETTINGS_KEY))?.[SETTINGS_KEY] || null;
  const patch = change => {
    const write = writes.then(async () => {
      const current = await settings();
      if (current) await storage.set({ [SETTINGS_KEY]: { ...current, ...change(current) } });
    });
    writes = write.catch(() => {});
    return write;
  };
  const queueTrash = item => patch(({ trash = [] }) => ({ trash: [...trash, fileOf(item)] }));

  // The same trash the desktop app uses, so a file can be restored there.
  async function moveToTrash(folder, trashed, { name }) {
    const trash = await folder.getDirectoryHandle(TRASH_FOLDER, { create: true });
    const handle = await folder.getFileHandle(name), file = await handle.getFile();
    let target = name;
    for (let n = 2; trashed.names.has(target); n++) target = `${fileStem(name)} (${n})${extension(name)}`;
    try {
      await handle.move(trash, target);
    } catch { // Not every browser can move a file on disk.
      target = await saveFile(trash, fileStem(name), extension(name), file);
      await folder.removeEntry(name);
    }
    trashed.names.add(target);
    trashed.files.set(target, { ...fileOf(file), name: target, modified: file.lastModified });
    return target;
  }

  async function readExchange(folder, { client, started }) {
    let exchange;
    try { exchange = await folder.getDirectoryHandle(SYNC_FOLDER, { create: !started }); }
    catch (error) { if (error.name !== "NotFoundError") throw error; }
    const result = { exchange, content: "", own: { files: new Map(), trash: new Map() }, others: [] };
    if (exchange) for await (const [name, handle] of exchange.entries()) {
      if (handle.kind !== "file" || !/^[a-z0-9-]+\.json$/.test(name)) continue;
      const content = await (await handle.getFile()).text(), parsed = parseSync(content);
      if (name === `${client}.json`) Object.assign(result, { content, own: parsed || result.own });
      else if (parsed) result.others.push(parsed);
    }
    // Without this app's own file it is not the folder that was synced before. Carrying on
    // would take every recording in it for deleted.
    if (!exchange || (started && !result.content))
      throw new Error("Der Ordner der Desktop-App ist nicht erreichbar oder wurde ersetzt. Schließe das Laufwerk an oder wähle den Ordner in den Einstellungen erneut aus.");
    return result;
  }

  // Whether a file is the copy of this recording, byte for byte; null when it cannot be read now.
  async function isCopy(folder, { name, size }, recording) {
    if (recording.external || size !== recording.syncFile.size) return false;
    try { return await sameContents(await (await folder.getFileHandle(name)).getFile(), await exportBlob(recording)); }
    catch { return null; }
  }
  async function findCopy(folder, files, recording) {
    for (const file of files) if (await isCopy(folder, file, recording)) return file;
  }

  // Which recording belongs to which file: by name, after a rename in the desktop app by size and
  // date. A recording the browser still holds is compared with any other file before it is taken
  // for its copy or for deleted, because its name, size and date can also fit another file.
  async function matchFiles(folder, recordings, { files, names }, bin, trashed) {
    const owner = new Map(), renamed = new Map(), updates = new Map(), gone = [], open = [];
    const link = (recording, file) => {
      const before = recording.syncFile, changes = {};
      owner.set(file.name, recording.id);
      if (before.missing || before.name !== file.name || stamp(before) !== stamp(file)) changes.syncFile = fileOf(file);
      if (before.name !== file.name) {
        renamed.set(file.name, before.name);
        // The desktop app names files after the title given here; any other name was given there.
        if (fileStem(file.name) !== fileTitle(recording.name || "")) changes.name = tidy(fileStem(file.name), RECORDING_NAME_LENGTH);
      } else if (recording.external && stamp(before) !== stamp(file)) Object.assign(changes, { bytes: file.size, thumbnail: null });
      if (Object.keys(changes).length) updates.set(recording.id, changes);
    };
    for (const recording of recordings) {
      const file = files.get(recording.syncFile.name);
      if (file && stamp(file) === stamp(recording.syncFile) && !owner.has(file.name)) link(recording, file);
      else open.push(recording);
    }
    for (const recording of open) {
      const { name, missing } = recording.syncFile, key = stamp(recording.syncFile), alike = other => stamp(other) === key;
      const moved = [...files.values()].filter(other => !owner.has(other.name) && alike(other));
      // With several of the same size and date only the contents tell them apart.
      const unclear = moved.length > 1 || open.filter(other => alike(other.syncFile)).length > 1;
      const file = owner.has(name) ? null : files.get(name);
      const target = unclear ? await findCopy(folder, moved, recording) : moved[0];
      const deleted = async () => recording.external ? [...trashed.files.values()].some(alike) : Boolean(bin && await findCopy(bin, trashed.files.values(), recording));
      if (target) link(recording, target);
      else if (recording.external) {
        if (file && !await deleted()) link(recording, file); // Changed in another app.
        else if (names.has(name) && !files.has(name)) owner.set(name, recording.id);
        else gone.push(recording);
      } else {
        const same = file ? await isCopy(folder, file, recording) : false;
        if (same) link(recording, file);
        else if (same === null || (names.has(name) && !files.has(name))) owner.set(name, recording.id);
        else if (await deleted()) gone.push(recording);
        // A file that is merely missing never deletes the copy in the browser.
        else if (!missing) updates.set(recording.id, { syncFile: { ...recording.syncFile, missing: true } });
      }
    }
    return { owner, renamed, updates, gone, added: new Set() };
  }

  // Recordings without a file yet, each with the name its file will get.
  const unsaved = recordings => recordings.flatMap(recording => {
    if (recording.syncFile || recording.external || recording.error) return [];
    try { return [{ recording, stem: recordingFilename(recording, { type: recording.mimeType || "video/webm", size: recording.bytes }).stem }]; }
    catch { return []; }
  });

  // Files from the desktop app become recordings here that are read from the folder.
  async function addFiles(files, { own, others }) {
    const records = await ExtensionStore.addExternal(files.map(file => {
      const mimeType = TYPES[extension(file.name).slice(1)], known = entriesFor([...others, own], file);
      const restored = own.trash.get(file.name)?.size === file.size && own.trash.get(file.name).title?.[0];
      return { name: tidy(restored || fileStem(file.name), RECORDING_NAME_LENGTH), mimeType, kind: mimeType.startsWith("image/") ? "image" : "video",
        bytes: file.size, createdAt: known.find(entry => entry.created)?.created || file.modified, syncFile: fileOf(file) };
    }));
    return records.map(record => [record.syncFile.name, record.id]);
  }

  async function copyToFolder(folder, recording, taken) {
    const blob = await exportBlob(recording), { stem, extension } = recordingFilename(recording, blob);
    const name = await saveFile(folder, stem, extension, blob, taken);
    const file = await (await folder.getFileHandle(name)).getFile();
    const syncFile = { name, size: file.size, modified: file.lastModified };
    // Deleted here while it was being copied: the copy goes as well.
    if (!await ExtensionStore.update(recording.id, { syncFile })) await queueTrash(syncFile);
    return syncFile;
  }

  async function mergeDetails({ owner, renamed, added }, files, { own, others }) {
    const records = new Map((await ExtensionStore.list()).map(record => [record.id, record]));
    const list = await loadCollections(storage), now = Date.now();
    const next = new Map(), changes = new Map();
    for (const [name, id] of owner) {
      const record = records.get(id), file = files.get(name);
      if (!record || !file) { if (own.files.has(name)) next.set(name, own.files.get(name)); continue; }
      const collectionId = collectionOf(record, list);
      const local = { tags: normalizeTags(record.tags), group: tidy(list.find(item => item.id === collectionId)?.name, COLLECTION_NAME_LENGTH),
        favorite: record.favorite === true, title: tidy(record.name, RECORDING_NAME_LENGTH) };
      // A file that is new here, such as a restored one, takes what this app wrote about it before.
      const known = added.has(name) ? { others: entriesFor([...others, own], file) }
        : { own: own.files.get(name) || own.files.get(renamed.get(name)), others: entriesFor(others, file) };
      const merged = mergeFile({ ...known, local, now, show });
      next.set(name, { size: file.size, created: record.createdAt, ...merged.entry });
      if (Object.keys(merged.changes).length) changes.set(id, merged.changes);
    }
    const groups = new Map([...changes].filter(([, change]) => "group" in change).map(([id, { group }]) => [id, show("group", group)]));
    if (groups.size) await collections().assign(groups);
    await ExtensionStore.updateMany([...changes.keys()], ({ id }) => {
      const { tags, favorite, title } = changes.get(id);
      return { ...(tags && { tags: show("tags", tags) }), ...(favorite !== undefined && { favorite }), ...(title && { name: show("title", title) }) };
    });
    return { next, changed: changes.size > 0 };
  }

  // What this app knew about the files that are in the trash now.
  function trashDetails(trashed, moved, { files, trash }) {
    const kept = [...trashed.files.values()].map(({ name, size }) =>
      [name, [files.get(moved.get(name)), trash.get(name), files.get(name)].find(entry => entry?.size === size)]);
    return new Map(kept.filter(([, entry]) => entry));
  }

  async function pass(config) {
    const folder = await getSyncFolder();
    if (!folder) return { on: false };
    const result = { on: true, folder: folder.name, count: 0, remaining: 0 };
    if (await folder.queryPermission(folderAccess) !== "granted") return { ...result, paused: true };
    const exchange = await readExchange(folder, config);
    result.desktop = exchange.others.some(other => other.app === "desktop");
    const current = await mediaFiles(folder), bin = await existing(folder, TRASH_FOLDER);
    const trashed = bin ? await mediaFiles(bin) : { files: new Map(), names: new Set() };
    const { files } = current, skipped = new Set(), moved = new Map();
    const recordings = (await ExtensionStore.list()).filter(recording => recording.status === "finished");
    const linked = new Set(recordings.filter(inSharedFolder).map(recording => recording.syncFile.name));
    let touched = false;

    // Deleted here since the last pass. Only the very file goes, not another one with its name.
    for (const item of config.trash || []) {
      const alike = [...files.values()].filter(other => stamp(other) === stamp(item) && !linked.has(other.name));
      const file = alike.find(other => other.name === item.name) || (alike.length === 1 ? alike[0] : null);
      if (file) try { moved.set(await moveToTrash(folder, trashed, file), file.name); files.delete(file.name); }
      catch { skipped.add(file.name); result.error = "Eine gelöschte Aufnahme konnte nicht in den OwnScreen-Papierkorb gelegt werden."; continue; }
      await patch(({ trash = [] }) => ({ trash: trash.filter(other => other.name !== item.name || stamp(other) !== stamp(item)) }));
    }

    const matches = await matchFiles(folder, recordings.filter(recording => recording.syncFile), current, bin, trashed);
    for (const [id, changes] of matches.updates) await ExtensionStore.update(id, changes);
    for (const recording of matches.gone) {
      if (!isIdle() || await inUse(recording.id)) continue; // Open in the editor, for example. The next pass takes it.
      await forgetRecordingLinks([recording.id]).catch(() => {});
      await ExtensionStore.remove(recording.id);
      touched = true;
    }

    // A file that looks like one of these may be a copy whose receipt was not stored any more.
    const waiting = unsaved(recordings), stems = new Set(waiting.map(({ stem }) => stem));
    const unknown = [...files.values()].filter(({ name }) => !matches.owner.has(name) && !skipped.has(name) &&
      !stems.has(fileStem(name).replace(/ \(\d+\)$/, "")));
    if (unknown.length) for (const [name, id] of await addFiles(unknown, exchange)) {
      matches.owner.set(name, id);
      matches.added.add(name);
    }

    const until = Date.now() + PASS_MS;
    for (const [index, { recording }] of waiting.entries()) {
      if (!isIdle() || (index && Date.now() > until)) { result.remaining = waiting.length - index; break; }
      try {
        // Two recordings never share a file, even when they are the same.
        const file = await copyToFolder(folder, recording, new Set([...trashed.names, ...matches.owner.keys()]));
        files.set(file.name, file);
        matches.owner.set(file.name, recording.id);
        touched = true;
      } catch (error) {
        result.remaining = waiting.length - index;
        result.error = error.name === "QuotaExceededError" ? "Auf dem Laufwerk der Desktop-App ist zu wenig Platz."
          : "Eine Aufnahme konnte nicht in den Ordner der Desktop-App kopiert werden. Prüfe den Speicherplatz und den Schreibzugriff.";
        break;
      }
    }

    const details = await mergeDetails(matches, files, exchange);
    const content = formatSync("chrome", details.next, trashDetails(trashed, moved, exchange.own));
    if (content !== exchange.content) {
      const writer = await (await exchange.exchange.getFileHandle(`${config.client}.json`, { create: true })).createWritable();
      await writer.write(content);
      await writer.close();
    }
    if (!config.started) await patch(() => ({ started: true }));
    result.count = matches.owner.size;
    if (touched || details.changed || unknown.length || matches.updates.size) changed();
    return result;
  }

  // start: the user chose the folder just now.
  async function run({ start = false } = {}) {
    if (start) {
      await running?.catch(() => {});
      const { client = `chrome-${crypto.randomUUID().slice(0, 8)}`, trash } = await settings() || {};
      await storage.set({ [SETTINGS_KEY]: { client, ...(trash && { trash }), started: false } });
    }
    return running ||= (async () => {
      const config = await settings();
      if (!config) return { on: false };
      if (!isIdle()) return { on: true, busy: true };
      return pass(config);
    })().finally(() => { running = null; });
  }

  return {
    run,
    // After a change here. Several changes in a row lead to one pass.
    async soon() {
      if (!await settings()) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          await running?.catch(() => {});
          for (let result; !result || (result.remaining && !result.error && !result.busy);) result = await run();
        } catch { /* The library page shows what is wrong. */ }
      }, SOON_MS);
    },
    // Before a recording is removed here: its file goes to the trash with the next pass.
    async deleted(recording) { if (inSharedFolder(recording)) await queueTrash(recording.syncFile); },
    // Frees the browser copy once the file in the folder is confirmed byte for byte.
    async free(recording, isCurrent = () => true) {
      if (!inSharedFolder(recording) || recording.external) return false;
      const file = await sharedFile(recording).catch(() => null);
      if (!file || !await sameContents(file, await exportBlob(recording))) return false;
      return ExtensionStore.release(recording.id, current => current.bytes === recording.bytes && stamp(current.syncFile) === stamp(recording.syncFile) &&
        current.syncFile.name === recording.syncFile.name && isCurrent(current));
    },
    // Files stay in the folder. What is only there leaves the list here.
    async stop() {
      clearTimeout(timer);
      if ((await settings())?.trash?.length) await run().catch(() => {});
      await running?.catch(() => {});
      const config = await settings(), folder = await getSyncFolder().catch(() => null);
      if (config && folder && await folder.queryPermission(folderAccess).catch(() => "") === "granted")
        await folder.getDirectoryHandle(SYNC_FOLDER).then(exchange => exchange.removeEntry(`${config.client}.json`)).catch(() => {});
      await storage.remove(SETTINGS_KEY);
      await setSyncFolder(null);
      for (const { id, external, syncFile } of await ExtensionStore.list()) {
        if (external) { await forgetRecordingLinks([id]).catch(() => {}); await ExtensionStore.remove(id); }
        else if (syncFile) await ExtensionStore.update(id, { syncFile: null });
      }
      changed();
    },
  };
}
