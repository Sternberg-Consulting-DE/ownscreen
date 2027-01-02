// The extension's side of the sync against real browser storage and file handles. A small
// stand-in for the desktop app uses the same folder and the same rules.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright";

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function setup(t, { copyOnly = false } = {}) {
  const context = await browser.newContext();
  t.after(() => context.close());
  await context.route("http://localhost/**", async route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name) return route.fulfill({ contentType: "text/html", body: "<title>Sync</title>" });
    return route.fulfill({ contentType: "text/javascript", body: await readFile(new URL(`../chrome-extension/${name}`, import.meta.url)) });
  });
  const page = await context.newPage();
  await page.goto("http://localhost/");
  await page.evaluate(async copyOnly => {
    // Files on disk cannot be moved in every browser.
    if (copyOnly) delete FileSystemFileHandle.prototype.move;
    const [core, handles, collectionsModule, syncModule, rules, { renameRecording }] = await Promise.all(["capture-core", "folder-handle", "recording-collections", "background-sync", "library-sync", "names"]
      .map(name => import(`/${name}.js`)));
    const values = {};
    const storage = {
      get: async key => structuredClone(typeof key === "string" ? { [key]: values[key] } : values),
      set: async update => { Object.assign(values, structuredClone(update)); },
      remove: async key => { delete values[key]; },
    };
    const { ExtensionStore } = core;
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle("OwnScreen", { create: true });
    const collections = collectionsModule.createCollectionStore({ storage, records: ExtensionStore });
    const open = new Set(), events = [];
    window.idle = true;
    const sync = syncModule.createBackgroundSync({
      ExtensionStore, storage, collections: () => collections,
      exportBlob: async record => core.finalizeWebm(await ExtensionStore.blob(record.id), record.durationMs),
      forgetRecordingLinks: async ids => { events.push(["links", ...ids]); },
      isIdle: () => window.idle, inUse: async id => open.has(id), changed: () => { events.push(["changed"]); },
    });
    const files = async (directory = folder) => {
      const list = [];
      for await (const [name, handle] of directory.entries()) if (handle.kind === "file") list.push([name, (await handle.getFile()).size]);
      return Object.fromEntries(list.sort());
    };
    const write = async (directory, name, content) => {
      const writer = await (await directory.getFileHandle(name, { create: true })).createWritable();
      await writer.write(content);
      await writer.close();
    };
    const sub = name => folder.getDirectoryHandle(name, { create: true });
    // The desktop app: details by file name, moves files itself and syncs when its library opens.
    const desktop = {
      meta: {},
      async sync() {
        const exchange = await sub(rules.SYNC_FOLDER), others = [];
        let own = new Map();
        for await (const [name, handle] of exchange.entries()) {
          const parsed = rules.parseSync(await (await handle.getFile()).text());
          if (name === "desktop-1.json") own = parsed.files; else others.push(parsed);
        }
        const next = new Map();
        for (const [name, size] of Object.entries(await files())) {
          const meta = this.meta[name] ||= { tags: [], group: "", favorite: false }, before = own.get(name);
          const local = { ...meta, title: before?.title?.[0] ?? rules.fileStem(name) };
          const { entry, changes } = rules.mergeFile({ own: before, others: rules.entriesFor(others, { name, size }), local, now: Date.now() });
          const { title, ...rest } = changes;
          Object.assign(meta, rest);
          let target = name;
          if (title) { target = rules.fileTitle(title) + name.slice(name.lastIndexOf(".")); await this.rename(name, target); }
          next.set(target, { size, ...entry });
        }
        await write(exchange, "desktop-1.json", rules.formatSync("desktop", next));
      },
      async rename(name, target) {
        await (await folder.getFileHandle(name)).move(target);
        this.meta[target] = this.meta[name];
        delete this.meta[name];
      },
      async trash(name) { await (await folder.getFileHandle(name)).move(await sub(rules.TRASH_FOLDER), name); },
      async restore(name) { await (await (await sub(rules.TRASH_FOLDER)).getFileHandle(name)).move(folder, name); },
    };
    window.t = { ExtensionStore, core, sync, storage, folder, collections, events, open, files, write, sub, desktop, rules, handles,
      rename: (id, name) => renameRecording(ExtensionStore, id, name),
      video: (name, content = name, extra = {}) => ExtensionStore.putBlob({ name, kind: "video", ...extra }, new Blob([content], { type: "video/mp4" })),
      list: async () => (await ExtensionStore.list()).map(({ name, tags, collectionId, external, bytes, kind, mimeType, syncFile, favorite }) =>
        ({ name, ...(tags?.length && { tags }), ...(collectionId && { collectionId }), ...(favorite && { favorite }), external: Boolean(external), bytes, kind, mimeType, file: syncFile?.name })).sort((a, b) => a.name < b.name ? -1 : 1),
      collectionNames: async () => (await collectionsModule.loadCollections(storage)).map(item => item.name),
      remove: async record => { await sync.deleted(await ExtensionStore.get(record.id)); await ExtensionStore.remove(record.id); },
      start: async () => { await handles.setSyncFolder(folder); return sync.run({ start: true }); } };
  }, copyOnly);
  return page;
}
const today = (() => { const date = new Date(), pad = value => String(value).padStart(2, "0"); return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()}`; })();

describe("one library in two apps", { concurrency: 6 }, () => {
  test("without a chosen folder nothing happens", async t => {
    const page = await setup(t);
    assert.deepEqual(await page.evaluate(async () => { await t.video("Demo"); return [await t.sync.run(), await t.files(), t.events]; }), [{ on: false }, {}, []]);
  });

  test("existing recordings and screenshots appear in both apps, without a second copy in the browser", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      await t.video("Meeting / Kunde");
      await t.ExtensionStore.putBlob({ name: "Bild", kind: "image" }, new Blob(["bild"], { type: "image/webp" }));
      await t.ExtensionStore.putBlob({ name: "Ton", kind: "video" }, new Blob(["ton"], { type: "audio/mp4" }));
      const running = await t.ExtensionStore.begin({ name: "Läuft", kind: "video", mimeType: "video/mp4" });
      await t.ExtensionStore.append(running.id, new Blob(["halb"]));
      await t.write(t.folder, "Desktop.mp4", "vom desktop");
      await t.write(t.folder, "Foto.png", "foto");
      await t.write(t.folder, "Notiz.txt", "keine Aufnahme");
      await t.write(t.folder, ".versteckt.mp4", "nein");
      const first = await t.start();
      const external = (await t.ExtensionStore.list()).find(item => item.name === "Desktop");
      return { first, files: await t.files(), list: await t.list(), second: await t.sync.run(), again: await t.files(), events: t.events.length,
        text: await (await t.ExtensionStore.blob(external.id)).text(), type: (await t.ExtensionStore.blob(external.id)).type,
        range: new TextDecoder().decode(await t.ExtensionStore.readRange(external.id, 4, 11)) };
    });
    assert.deepEqual(result.first, { on: true, folder: "OwnScreen", count: 5, remaining: 0, desktop: false });
    assert.deepEqual(result.files, { ".versteckt.mp4": 4, [`Bild ${today}.webp`]: 4, "Desktop.mp4": 11, "Foto.png": 4,
      [`Meeting - Kunde ${today}.mp4`]: 15, "Notiz.txt": 14, [`Ton ${today}.m4a`]: 3 });
    assert.deepEqual(result.list.map(({ name, external, kind, mimeType }) => [name, external, kind, mimeType]), [["Bild", false, "image", "image/webp"],
      ["Desktop", true, "video", "video/mp4"], ["Foto", true, "image", "image/png"], ["Läuft", false, "video", "video/mp4"],
      ["Meeting / Kunde", false, "video", "video/mp4"], ["Ton", false, "video", "audio/mp4"]]);
    // A second pass finds nothing to do.
    assert.deepEqual([result.second.count, result.again, result.events], [5, result.files, 1]);
    assert.deepEqual([result.text, result.type, result.range], ["vom desktop", "video/mp4", "desktop"]);
  });

  test("tags and collections follow in both directions, and a collection renamed in the desktop app keeps its place", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      const a = await t.video("A"), b = await t.video("B");
      await t.collections.edit({ op: "create", name: "Kunden" });
      const [{ id }] = (await t.collections.edit({ op: "create", name: "Leer" })).collections;
      await t.collections.move({ ids: [a.id, b.id], collectionId: id });
      await t.collections.tags({ ids: [a.id], add: ["wichtig"] });
      await t.start();
      await t.desktop.sync();
      const there = structuredClone(t.desktop.meta);
      for (const meta of Object.values(t.desktop.meta)) meta.group = "Kundschaft";
      t.desktop.meta[Object.keys(there)[1]].tags = ["Neu", "x"];
      await t.desktop.sync();
      const { desktop } = await t.sync.run();
      const renamed = [await t.collectionNames(), await t.list()];
      t.desktop.meta[Object.keys(there)[0]].group = "Archiv";
      await t.desktop.sync();
      await t.sync.run();
      return { id, desktop, there, renamed, names: await t.collectionNames(), list: await t.list() };
    });
    assert.deepEqual(Object.values(result.there), [{ tags: ["wichtig"], group: "Kunden", favorite: false }, { tags: [], group: "Kunden", favorite: false }]);
    assert.equal(result.desktop, true);
    assert.deepEqual(result.renamed[0], ["Kundschaft", "Leer"]);
    assert.deepEqual(result.renamed[1].map(item => [item.name, item.tags, item.collectionId]), [["A", ["wichtig"], result.id], ["B", ["Neu", "x"], result.id]]);
    assert.deepEqual(result.names, ["Kundschaft", "Leer", "Archiv"]);
    assert.notEqual(result.list[0].collectionId, result.id);
    assert.equal(result.list[1].collectionId, result.id);
  });

  for (const copyOnly of [false, true]) test(`deleting here puts the file into the OwnScreen trash${copyOnly ? " where files cannot be moved" : ""}, and restoring there brings it back with its details`, async t => {
    const page = await setup(t, { copyOnly });
    const result = await page.evaluate(async () => {
      const a = await t.video("A"), b = await t.video("B");
      await t.collections.tags({ ids: [a.id], add: ["wichtig"] });
      await t.start();
      await t.desktop.sync();
      await t.remove(a);
      await t.sync.run();
      const deleted = { files: await t.files(), trash: await t.files(await t.sub(".OwnScreen-Trash")), list: await t.list(), pending: (await t.storage.get("librarySync")).librarySync.trash };
      // The same title on the same day gets another name, so both stay restorable.
      const again = await t.video("A", "zweite");
      await t.sync.run();
      const names = Object.keys(await t.files());
      return { b: b.id, again: again.id, deleted, names };
    });
    assert.deepEqual([result.deleted.files, result.deleted.trash, result.deleted.pending], [{ [`B ${today}.mp4`]: 1 }, { [`A ${today}.mp4`]: 1 }, []]);
    assert.deepEqual(result.deleted.list.map(item => item.name), ["B"]);
    assert.deepEqual(result.names, [`A ${today} (2).mp4`, `B ${today}.mp4`]);
    if (copyOnly) return;
    const restored = await page.evaluate(async name => {
      await t.desktop.restore(name);
      await t.desktop.sync();
      await t.sync.run();
      return (await t.list()).filter(item => item.file === name);
    }, `A ${today}.mp4`);
    assert.deepEqual(restored.map(({ external, tags }) => [external, tags]), [[true, ["wichtig"]]]);
  });

  test("deleting in the desktop app removes the recording here, but not while it is open in the editor", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      const a = await t.video("A"), b = await t.video("B");
      await t.start();
      const [nameA, nameB] = Object.keys(await t.files());
      t.open.add(b.id);
      await t.desktop.trash(nameA);
      await t.desktop.trash(nameB);
      await t.sync.run();
      const first = (await t.list()).map(item => item.name);
      t.open.clear();
      await t.sync.run();
      return { first, then: await t.list(), files: await t.files(), links: t.events.filter(([type]) => type === "links"), a: a.id, b: b.id };
    });
    assert.deepEqual([result.first, result.then, result.files], [["B"], [], {}]);
    assert.deepEqual(result.links, [["links", result.a], ["links", result.b]]);
  });

  test("a file that is merely missing never deletes the copy in the browser and is not written again", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      await t.video("A");
      await t.write(t.folder, "Desktop.mp4", "nur dort");
      await t.start();
      for (const name of Object.keys(await t.files())) await t.folder.removeEntry(name);
      await t.sync.run();
      await t.sync.run();
      const [record] = await t.ExtensionStore.list();
      const missing = { list: await t.list(), files: await t.files(), copy: t.core.hasFolderCopy(record), text: await (await t.ExtensionStore.blob(record.id)).text() };
      await t.write(t.folder, record.syncFile.name, "A");
      await t.sync.run();
      return { missing, back: t.core.hasFolderCopy((await t.ExtensionStore.list())[0]), list: await t.list() };
    });
    assert.deepEqual([result.missing.list.map(item => item.name), result.missing.files, result.missing.copy, result.missing.text], [["A"], {}, false, "A"]);
    assert.deepEqual([result.back, result.list.length], [true, 1]);
  });

  test("another folder in the same place stops the sync instead of deleting", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      await t.video("A");
      await t.write(t.folder, "Desktop.mp4", "nur dort");
      await t.start();
      for await (const name of t.folder.keys()) await t.folder.removeEntry(name, { recursive: true });
      const error = await t.sync.run().catch(error => error.message);
      await t.sub(".OwnScreen-Sync");
      const empty = await t.sync.run().catch(error => error.message);
      const list = (await t.list()).map(item => item.name);
      // Choosing it again is the user's word that it is the right one.
      await t.start();
      return { error, empty, list, files: Object.keys(await t.files()) };
    });
    assert.match(result.error, /nicht erreichbar oder wurde ersetzt/);
    assert.equal(result.empty, result.error);
    assert.deepEqual(result.list, ["A", "Desktop"]);
  });

  test("names follow a rename in either app without a second recording", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      const a = await t.video("A"), b = await t.video("B");
      await t.collections.tags({ ids: [b.id], add: ["bleibt"] });
      await t.start();
      await t.desktop.sync();
      await t.rename(a.id, "Kunde: Demo");
      await t.sync.run();
      await t.desktop.sync();
      await t.desktop.rename(Object.keys(await t.files())[0], "Vom Desktop.mp4");
      t.desktop.meta["Vom Desktop.mp4"].tags = ["neu"];
      await t.desktop.sync();
      await t.sync.run();
      await t.desktop.sync();
      await t.sync.run();
      return { files: Object.keys(await t.files()), list: await t.list(), ids: (await t.ExtensionStore.list()).map(item => item.id).sort(), expected: [a.id, b.id].sort(), meta: t.desktop.meta };
    });
    assert.deepEqual(result.files, ["Kunde- Demo.mp4", "Vom Desktop.mp4"]);
    assert.deepEqual(result.list.map(({ name, file, tags }) => [name, file, tags]), [["Kunde: Demo", "Kunde- Demo.mp4", undefined], ["Vom Desktop", "Vom Desktop.mp4", ["neu"]]]);
    assert.deepEqual(result.ids, result.expected);
    assert.deepEqual(result.meta["Vom Desktop.mp4"].tags, ["neu"]);
  });

  test("a copy whose receipt was lost is found again instead of listed twice", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      const records = [await t.video("A", "eins"), await t.video("A", "zwei")];
      await t.start();
      const before = await t.list();
      for (const { id } of records) await t.ExtensionStore.update(id, { syncFile: null });
      await t.sync.run();
      return { before, after: await t.list(), files: Object.keys(await t.files()) };
    });
    assert.deepEqual(result.files, [`A ${today} (2).mp4`, `A ${today}.mp4`]);
    assert.deepEqual(result.after.map(item => item.file).sort(), result.files);
    assert.equal(result.before.length, 2);
  });

  test("another file with the name and size of a recording is never taken for it", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      const later = () => new Promise(resolve => setTimeout(resolve, 5)); // So the files differ in their date.
      const a = await t.video("A", "eins"), b = await t.video("B", "zwei"), c = await t.video("C", "drei");
      await t.collections.tags({ ids: [c.id], add: ["bleibt"] });
      await t.start();
      const [nameA, nameB, nameC] = Object.keys(await t.files()), trash = await t.sub(".OwnScreen-Trash");
      await later();
      // A: an older file in the trash, while the recording's own file was moved elsewhere.
      await t.write(trash, nameA, "alt!");
      await t.folder.removeEntry(nameA);
      // B: deleted here, but replaced in the folder before the next pass.
      await t.remove(b);
      await t.write(t.folder, nameB, "neu!");
      // C: replaced in the folder.
      await t.write(t.folder, nameC, "neu?");
      await t.sync.run();
      await t.sync.run();
      const text = async id => (await t.ExtensionStore.blob(id)).text();
      const external = (await t.ExtensionStore.list()).filter(item => item.external);
      return { a: await text(a.id), c: await text(c.id), external: await Promise.all(external.map(async item => [item.syncFile.name, await text(item.id)])),
        count: (await t.list()).length, files: await t.files(), trash: await t.files(trash) };
    });
    assert.deepEqual([result.a, result.c, result.count], ["eins", "drei", 4]);
    assert.deepEqual(result.external.sort(), [[`B ${today}.mp4`, "neu!"], [`C ${today}.mp4`, "neu?"]]);
    assert.deepEqual([result.files, result.trash], [{ [`B ${today}.mp4`]: 4, [`C ${today}.mp4`]: 4 }, { [`A ${today}.mp4`]: 4 }]);
  });

  test("two identical recordings have a file each, and deleting one keeps the other", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      const [a, b] = [await t.video("A", "gleich"), await t.video("A", "gleich")];
      await t.start();
      const files = Object.keys(await t.files());
      await t.remove(a);
      await t.sync.run();
      await t.sync.run();
      return { files, left: (await t.ExtensionStore.list()).map(item => item.id), b: b.id, now: Object.keys(await t.files()).length };
    });
    assert.deepEqual(result.files, [`A ${today} (2).mp4`, `A ${today}.mp4`]);
    assert.deepEqual([result.left, result.now], [[result.b], 1]);
  });

  test("files of the same size and date are told apart by their contents after a rename", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      Object.defineProperty(File.prototype, "lastModified", { get: () => 1700000000000 });
      const a = await t.video("A", "eins"), b = await t.video("B", "zwei");
      await t.write(t.folder, "C.mp4", "drei");
      await t.write(t.folder, "D.mp4", "vier");
      await t.start();
      await t.desktop.sync();
      const [nameA, nameB] = Object.keys(await t.files());
      for (const [name, target] of [[nameB, "Erste.mp4"], [nameA, "Zweite.mp4"], ["C.mp4", "Dritte.mp4"], ["D.mp4", "Vierte.mp4"]]) await t.desktop.rename(name, target);
      await t.desktop.sync();
      await t.sync.run();
      await t.sync.run();
      return { a: a.id, b: b.id, list: (await t.ExtensionStore.list()).map(({ id, name, external }) => [name, external ? "" : id]).sort() };
    });
    assert.deepEqual(result.list, [["Dritte", ""], ["Erste", result.b], ["Vierte", ""], ["Zweite", result.a]]);
  });

  test("a file another Chrome profile put into the trash under a new name is recognized", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      await t.video("A");
      await t.start();
      const [name] = Object.keys(await t.files()), trash = await t.sub(".OwnScreen-Trash");
      await t.write(trash, name, "eine andere");
      await (await t.folder.getFileHandle(name)).move(trash, name.replace(".mp4", " (2).mp4"));
      await t.sync.run();
      return t.list();
    });
    assert.deepEqual(result, []);
  });

  test("a recording deleted before the desktop app saw it comes back with its details", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      const a = await t.video("Kunde: A", "inhalt", { createdAt: 1700000000000 });
      await t.collections.tags({ ids: [a.id], add: ["wichtig"] });
      await t.start();
      const [name] = Object.keys(await t.files());
      await t.remove(a);
      await t.sync.run();
      await t.sync.run();
      // What the desktop app finds for the file in its trash.
      const exchange = await t.sub(".OwnScreen-Sync"), [own] = Object.keys(await t.files(exchange));
      const { files, trash } = t.rules.parseSync(await (await (await exchange.getFileHandle(own)).getFile()).text());
      await t.desktop.restore(name);
      await t.sync.run();
      const [back] = await t.ExtensionStore.list();
      return { name, files: files.size, trash: [...trash].map(([name, entry]) => [name, entry.tags[0]]), back: [back.name, back.tags, back.createdAt, back.external], created: a.createdAt };
    });
    assert.deepEqual([result.files, result.trash], [0, [[result.name, ["wichtig"]]]]);
    assert.deepEqual(result.back, ["Kunde: A", ["wichtig"], result.created, true]);
  });

  test("the browser copy is freed only when the file is the same, and the recording still plays", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      const a = await t.video("A", "inhalt");
      await t.start();
      const before = await t.ExtensionStore.get(a.id);
      const refused = await t.sync.free(before, () => false);
      await t.write(t.folder, before.syncFile.name, "ANDERS");
      const changed = await t.sync.free(before);
      await t.write(t.folder, before.syncFile.name, "inhalt");
      const freed = await t.sync.free(before);
      const db = await new Promise(resolve => { const request = indexedDB.open("sternberg-recorder-extension"); request.onsuccess = () => resolve(request.result); });
      const chunks = await new Promise(resolve => { const request = db.transaction("chunks").objectStore("chunks").count(); request.onsuccess = () => resolve(request.result); });
      await t.sync.run();
      return { refused, changed, freed, chunks, text: await (await t.ExtensionStore.blob(a.id)).text(), list: await t.list(), again: await t.sync.free(await t.ExtensionStore.get(a.id)) };
    });
    assert.deepEqual([result.refused, result.changed, result.freed, result.chunks, result.text, result.again], [false, false, true, 0, "inhalt", false]);
    assert.deepEqual(result.list.map(({ name, external, bytes }) => [name, external, bytes]), [["A", true, 6]]);
  });

  test("without permission or during a recording nothing is touched; turning it off leaves the files", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      const a = await t.video("A");
      await t.write(t.folder, "Desktop.mp4", "nur dort");
      await t.start();
      window.idle = false;
      const busy = await t.sync.run();
      window.idle = true;
      const query = FileSystemHandle.prototype.queryPermission;
      FileSystemHandle.prototype.queryPermission = async () => "prompt";
      FileSystemHandle.prototype.requestPermission = () => { throw new Error("Unexpected permission prompt"); };
      await t.remove(a);
      const paused = await t.sync.run();
      const external = (await t.ExtensionStore.list())[0];
      const unread = await t.ExtensionStore.blob(external.id).catch(error => error.message);
      const waiting = Object.keys(await t.files());
      FileSystemHandle.prototype.queryPermission = query;
      const b = await t.video("B");
      await t.sync.run();
      const later = Object.keys(await t.files());
      await t.sync.stop();
      return { busy, paused, unread, waiting, later, list: await t.list(), stored: await t.storage.get(), folder: await t.handles.getSyncFolder(),
        files: Object.keys(await t.files()), exchange: await t.files(await t.sub(".OwnScreen-Sync")), b: b.id };
    });
    assert.deepEqual([result.busy, result.paused], [{ on: true, busy: true }, { on: true, folder: "OwnScreen", count: 0, remaining: 0, paused: true }]);
    assert.match(result.unread, /Erlaube den Zugriff/);
    assert.deepEqual([result.waiting, result.later], [[`A ${today}.mp4`, "Desktop.mp4"], [`B ${today}.mp4`, "Desktop.mp4"]]);
    assert.deepEqual(result.list.map(({ name, external, file }) => [name, external, file]), [["B", false, undefined]]);
    assert.deepEqual([result.stored, result.folder, result.files, result.exchange], [{}, null, [`B ${today}.mp4`, "Desktop.mp4"], {}]);
  });

  test("copying many recordings goes on in the next pass, and a full drive is reported", async t => {
    const page = await setup(t);
    const result = await page.evaluate(async () => {
      for (const name of ["A", "B", "C"]) await t.video(name);
      const now = Date.now;
      let time = now();
      Date.now = () => time += 10000; // Every look at the clock takes ten seconds.
      const first = await t.start();
      Date.now = now;
      const some = Object.keys(await t.files()).length;
      const second = await t.sync.run();
      await t.video("D");
      const write = FileSystemWritableFileStream.prototype.write;
      FileSystemWritableFileStream.prototype.write = function (data) {
        if (data instanceof Blob) throw new DOMException("Voll", "QuotaExceededError");
        return write.call(this, data);
      };
      const full = await t.sync.run();
      FileSystemWritableFileStream.prototype.write = write;
      return { first, some, second, full, files: Object.keys(await t.files()).length };
    });
    assert.ok(result.first.remaining > 0 && result.some === 3 - result.first.remaining, JSON.stringify(result.first));
    assert.deepEqual([result.second.remaining, result.second.count], [0, 3]);
    assert.deepEqual([result.full.remaining, result.full.error, result.full.count, result.files], [1, "Auf dem Laufwerk der Desktop-App ist zu wenig Platz.", 3, 3]);
  });
});
