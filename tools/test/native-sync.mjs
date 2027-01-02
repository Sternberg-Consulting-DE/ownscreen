// The desktop library shared with the Chrome extension: details, names and deletions follow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

async function open(t, { shared = true, files = {}, media = {} } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 700, height: 640 } });
  page.setDefaultTimeout(5000);
  await page.route("https://studio.test/**", route =>
    route.fulfill({
      path: fileURLToPath(
        new URL(
          "../../standalone/native/ui/" + new URL(route.request().url()).pathname.slice(1),
          import.meta.url,
        ),
      ),
    }),
  );
  await page.addInitScript(
    ({ shared, files, media }) => {
      for (const [name, data] of Object.entries(media))
        localStorage.setItem("ownscreen.media." + name, JSON.stringify(data));
      // The folder on disk: name → size, and the small files both apps exchange.
      window.disk = {
        files,
        trash: {},
        sync: shared ? { "chrome-1": '{"version":1,"files":{}}' } : null,
        writes: 0,
        calls: [],
      };
      const list = entries =>
        Object.entries(entries).map(([name, size], i) => ({ name, size, modified: 1.8e9 - i }));
      window.__TAURI__ = {
        core: {
          invoke: async (cmd, data) => {
            const { disk } = window;
            disk.calls.push(cmd);
            if (cmd === "sources") return [];
            if (cmd === "storage_folder") return ["/Movies/OwnScreen", 1e12, false];
            if (cmd === "recordings") return list(disk.files);
            if (cmd === "trash_items") return list(disk.trash);
            if (cmd === "sync_read") {
              if (window.syncError) throw window.syncError;
              return disk.sync && Object.entries(disk.sync);
            }
            if (cmd === "sync_write") {
              disk.sync[data.client] = data.content;
              disk.writes++;
            }
            if (cmd === "media_action") {
              const from = data.action === "restore" ? disk.trash : disk.files;
              const to = data.action === "trash" ? disk.trash : disk.files;
              const name =
                data.action === "rename"
                  ? data.title + data.name.slice(data.name.lastIndexOf("."))
                  : data.name;
              if (name in to) throw "Cannot create destination.";
              to[name] = from[data.name];
              delete from[data.name];
              return name;
            }
            return false;
          },
        },
      };
      // What the extension writes: { name: { size, tags: [value, time], … } }.
      window.chromeWrites = async (entries, removed = {}) => {
        const { formatSync } = await import("./shared/library-sync.js");
        const [files, trash] = [entries, removed].map(list => new Map(Object.entries(list)));
        (disk.sync ||= {})["chrome-1"] = formatSync("chrome", files, trash);
      };
      window.own = async () => {
        const { parseSync } = await import("./shared/library-sync.js");
        const id = Object.keys(disk.sync).find(name => name.startsWith("desktop-"));
        return Object.fromEntries(parseSync(disk.sync[id]).files);
      };
      window.stored = (name, place = "media") =>
        JSON.parse(localStorage.getItem("ownscreen." + place + "." + name));
    },
    { shared, files, media },
  );
  await page.goto("https://studio.test/index.html");
  return page;
}
const browse = async page => {
  if (await page.locator("#library").evaluate(dialog => dialog.open))
    await page.click("#closeLibrary");
  await page.click("#browse");
  await page.waitForFunction(() => !/Loading/.test(fileMessage.textContent));
};
const rows = page => page.locator("#results strong").allTextContents();

test("A library that is not shared stays as it was", async t => {
  const page = await open(t, { shared: false, files: { "A.mp4": 1 } });
  await browse(page);
  assert.deepEqual(await rows(page), ["A.mp4"]);
  const calls = await page.evaluate(() => disk.calls);
  assert.equal(calls.filter(cmd => cmd === "recordings").length, 1);
  assert.ok(!calls.includes("sync_write") && !calls.includes("trash_items"));
});

test("Tags, collections, names and dates from Chrome appear, and changes here are handed back once", async t => {
  const page = await open(t, {
    files: { "Alt 01-10-2026.mp4": 10, "Hier.mp4": 20, "Bild.webp": 30 },
    media: { "Hier.mp4": { tags: "a,b", group: "Kunden" } },
  });
  const october = Date.UTC(2026, 9, 1, 12);
  await page.evaluate(
    october =>
      chromeWrites({
        "Alt 01-10-2026.mp4": {
          size: 10,
          created: october,
          tags: [["wichtig", "Demo"], 5],
          group: ["Projekt", 6],
          favorite: [true, 7],
          title: ["Kunde: Demo", 8],
        },
        // Another file that once had this name.
        "Hier.mp4": { size: 99, tags: [["falsch"], 9] },
      }),
    october,
  );
  await browse(page);
  // The oldest recording is last, although its file is the newest.
  assert.deepEqual(await rows(page), ["Hier.mp4", "Bild.webp", "Kunde- Demo.mp4"]);
  assert.match(
    await page.locator("#results button").last().innerText(),
    /2026.*Projekt · wichtig, Demo/,
  );
  assert.deepEqual(await page.evaluate(() => stored("Kunde- Demo.mp4")), {
    tags: "wichtig, Demo",
    group: "Projekt",
    favorite: true,
    created: october,
  });
  assert.equal(await page.evaluate(() => stored("Alt 01-10-2026.mp4")), null);
  const own = await page.evaluate(() => window.own());
  assert.deepEqual(Object.keys(own), ["Bild.webp", "Hier.mp4", "Kunde- Demo.mp4"]);
  assert.deepEqual(own["Hier.mp4"].tags[0], ["a", "b"]);
  assert.equal(own["Hier.mp4"].group[0], "Kunden");
  assert.deepEqual(own["Kunde- Demo.mp4"].title, ["Kunde: Demo", 8]);
  // Nothing new, nothing written.
  await browse(page);
  assert.equal(await page.evaluate(() => disk.writes), 1);
  // A tag given here reaches Chrome.
  await page.check('[aria-label="Select Bild.webp"]');
  await page.click("#tagFiles");
  await page.fill("#fileValue", "neu");
  await page.click("#applyFiles");
  await page.waitForFunction(() => disk.writes === 2);
  assert.deepEqual((await page.evaluate(() => window.own()))["Bild.webp"].tags[0], ["neu"]);
});

test("A recording deleted in Chrome is in the trash here with its details and comes back with them", async t => {
  const page = await open(t, {
    files: { "A.mp4": 1, "B.mp4": 2 },
    media: { "A.mp4": { tags: "wichtig", group: "Kunden" } },
  });
  await browse(page);
  await page.evaluate(() => {
    disk.trash["A.mp4"] = disk.files["A.mp4"];
    delete disk.files["A.mp4"];
  });
  await browse(page);
  assert.deepEqual(await rows(page), ["B.mp4"]);
  await page.click("#showTrash");
  await page.waitForSelector('[aria-label="Select A.mp4"]');
  assert.match(await page.locator("#results button").innerText(), /Kunden · wichtig/);
  await page.check('[aria-label="Select A.mp4"]');
  await page.click("#removeFiles");
  await page.click("#applyFiles");
  await page.waitForFunction(() => "A.mp4" in disk.files);
  await page.click("#showTrash");
  await page.waitForSelector('[aria-label="Select A.mp4"]');
  assert.deepEqual(await page.evaluate(() => stored("A.mp4")), {
    tags: "wichtig",
    group: "Kunden",
  });
  assert.deepEqual((await page.evaluate(() => window.own()))["A.mp4"].tags[0], ["wichtig"]);
});

test("Details given in Chrome before the deletion are in the trash and return with the file", async t => {
  const page = await open(t, { media: { "Alt.mp4": { tags: "früher", group: "" } } });
  await page.evaluate(() => {
    disk.trash = { "Neu.mp4": 5, "Alt.mp4": 6 };
    return chromeWrites(
      {},
      {
        "Neu.mp4": { size: 5, tags: [["wichtig"], 5], group: ["Kunden", 5] },
        "Alt.mp4": { size: 6, tags: [["früher", "neu"], Date.now() + 1000] },
      },
    );
  });
  await browse(page);
  assert.deepEqual(await rows(page), []);
  await page.click("#showTrash");
  await page.waitForSelector('[aria-label="Select Neu.mp4"]');
  assert.match(await page.locator("#results").innerText(), /Kunden · wichtig/);
  assert.match(await page.locator("#results").innerText(), /früher, neu/);
  await page.check('[aria-label="Select Neu.mp4"]');
  await page.click("#removeFiles");
  await page.click("#applyFiles");
  await page.waitForFunction(() => "Neu.mp4" in disk.files);
  await page.click("#showTrash");
  await page.waitForSelector('[aria-label="Select Neu.mp4"]');
  const own = await page.evaluate(() => window.own());
  // The time of the change stays, so it does not look like a new one.
  assert.deepEqual(own["Neu.mp4"].tags, [["wichtig"], 5]);
});

test("After Chrome is turned off nothing more is written", async t => {
  const page = await open(t, { files: { "A.mp4": 1 } });
  await page.evaluate(() => chromeWrites({}));
  await browse(page);
  assert.equal(await page.evaluate(() => disk.writes), 1);
  await page.evaluate(() => {
    delete disk.sync["chrome-1"];
    disk.files["B.mp4"] = 2;
  });
  await browse(page);
  assert.deepEqual((await rows(page)).sort(), ["A.mp4", "B.mp4"]);
  assert.equal(await page.evaluate(() => disk.writes), 1);
  await page.click("#closeLibrary");
  await page.click("#settingsButton");
  await page.click("#chromeSync summary");
  await page.waitForFunction(() => /Not set up/.test(chromeSyncStatus.textContent));
});

test("A name from Chrome that is taken gets a number, and one that cannot be used is asked only once", async t => {
  const page = await open(t, { files: { "A.mp4": 1, "B.mp4": 2, "C.mp4": 3 } });
  await page.evaluate(() =>
    chromeWrites({
      "B.mp4": { size: 2, title: ["A", 5] },
      "C.mp4": { size: 3, title: ["...", 5] },
    }),
  );
  await browse(page);
  assert.deepEqual((await rows(page)).sort(), ["A (2).mp4", "A.mp4", "C.mp4"]);
  const renames = () =>
    page.evaluate(() => disk.calls.filter(cmd => cmd === "media_action").length);
  assert.equal(await renames(), 1);
  await browse(page);
  assert.equal(await renames(), 1);
});

test("Coming back from Chrome refreshes an open list, but not a selection or a search", async t => {
  const page = await open(t, { files: { "A.mp4": 1 } });
  await browse(page);
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.evaluate(() => (disk.files["Neu.mp4"] = 5));
  await focus();
  await page.waitForSelector('[aria-label="Select Neu.mp4"]');
  await page.check('[aria-label="Select A.mp4"]');
  await page.evaluate(() => (disk.files["Noch eine.mp4"] = 6));
  const before = await page.evaluate(() => disk.calls.length);
  await focus();
  assert.equal(await page.evaluate(() => disk.calls.length), before);
  assert.equal(await page.locator("#results input:checked").count(), 1);
  await page.click("#clearFiles");
  await page.fill("#find", "neu");
  await focus();
  await page.waitForFunction(() => disk.calls.filter(cmd => cmd === "recordings").length === 3);
  await page.waitForTimeout(50);
  assert.equal(await page.inputValue("#find"), "neu");
  assert.deepEqual(await rows(page), ["Neu.mp4"]);
  // Nothing changed: the list is left alone.
  await page.evaluate(() => (window.row = results.firstElementChild));
  await focus();
  await page.waitForFunction(() => disk.calls.filter(cmd => cmd === "recordings").length === 4);
  await page.waitForTimeout(50);
  assert.ok(await page.evaluate(() => row === results.firstElementChild));
});

test("A sync that fails is named and the library still opens", async t => {
  const page = await open(t, { files: { "A.mp4": 1 } });
  await page.evaluate(() => (window.syncError = "Drive busy"));
  await browse(page);
  assert.deepEqual(await rows(page), ["A.mp4"]);
  assert.match(await page.textContent("#fileMessage"), /match the details with Chrome.*Drive busy/);
});

test("Settings say how to connect Chrome and whether it is", async t => {
  const page = await open(t, { shared: false });
  await page.click("#settingsButton");
  await page.click("#chromeSync summary");
  await page.waitForFunction(() => /Not set up/.test(chromeSyncStatus.textContent));
  await page.evaluate(() => chromeWrites({}));
  await page.click("#chromeSync summary");
  await page.click("#chromeSync summary");
  await page.waitForFunction(() => /^Set up in Chrome/.test(chromeSyncStatus.textContent));
  await page.evaluate(
    () => (navigator.clipboard.writeText = async text => void (window.copied = text)),
  );
  await page.click("#copyLibraryPath");
  await page.waitForFunction(() => /copied/.test(chromeSyncStatus.textContent));
  assert.equal(await page.evaluate(() => window.copied), "/Movies/OwnScreen");
});
