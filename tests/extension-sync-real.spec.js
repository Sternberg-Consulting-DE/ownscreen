import { test, expect, chromium } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The real extension with its own service worker. A folder in the browser's private storage
// stands in for the desktop app's folder, because no one can answer the folder chooser here.
test("the real extension shares recordings with the desktop app's folder, plays its files and trashes deleted ones", async ({ browserName }) => {
  test.skip(browserName !== "chromium", "Firefox has no folder access.");
  const extension = fileURLToPath(new URL("../chrome-extension/", import.meta.url));
  const profile = await mkdtemp(join(tmpdir(), "ownscreen-sync-"));
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const page = await context.newPage();
    await page.goto(`chrome-extension://${new URL(worker.url()).host}/options.html`);
    await page.evaluate(async () => {
      const [{ ExtensionStore }, { setSyncFolder }] = await Promise.all([import("./capture-core.js"), import("./folder-handle.js")]);
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle("OwnScreen", { create: true });
      window.write = async (directory, name, content) => {
        const stream = await (await directory.getFileHandle(name, { create: true })).createWritable();
        await stream.write(content); await stream.close();
      };
      // A real video of the desktop app, drawn here.
      const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 36 }), draw = canvas.getContext("2d");
      const recorder = new MediaRecorder(canvas.captureStream(20), { mimeType: "video/webm" }), parts = [];
      recorder.ondataavailable = event => parts.push(event.data);
      recorder.start();
      for (let i = 0; i < 12; i++) { draw.fillStyle = `hsl(${i * 30} 80% 50%)`; draw.fillRect(0, 0, 64, 36); await new Promise(resolve => setTimeout(resolve, 50)); }
      await new Promise(resolve => { recorder.onstop = resolve; recorder.stop(); });
      await write(folder, "Vom Desktop.webm", new Blob(parts));
      await ExtensionStore.putBlob({ name: "Aus Chrome", kind: "image", tags: ["Kunde"] }, new Blob(["bild"], { type: "image/png" }));
      await setSyncFolder(folder);
      window.folder = folder;
      window.names = async directory => { const list = []; for await (const name of directory.keys()) list.push(name); return list.sort(); };
      window.send = async message => { const answer = await chrome.runtime.sendMessage({ target: "background", ...message }); if (!answer?.ok) throw new Error(answer?.error); return answer; };
    });
    const first = await page.evaluate(async () => {
      const { count, remaining, desktop } = await send({ type: "SYNC_LIBRARY", start: true });
      const sync = await folder.getDirectoryHandle(".OwnScreen-Sync"), [own] = await names(sync);
      return { count, remaining, desktop, files: await names(folder), own: JSON.parse(await (await (await sync.getFileHandle(own)).getFile()).text()).files };
    });
    expect(first).toMatchObject({ count: 2, remaining: 0, desktop: false });
    const copy = first.files.find(name => name.startsWith("Aus Chrome"));
    expect(first.files).toEqual([".OwnScreen-Sync", copy, "Vom Desktop.webm"]);
    expect(first.own[copy].tags[0]).toEqual(["Kunde"]);

    // What the desktop app writes next: a tag for its own video.
    await page.evaluate(async () => {
      const { formatSync } = await import("./library-sync.js");
      const { size } = await (await folder.getFileHandle("Vom Desktop.webm")).getFile();
      await write(await folder.getDirectoryHandle(".OwnScreen-Sync"), "desktop-1.json", formatSync("desktop", new Map([["Vom Desktop.webm", { size, tags: [["Demo"], Date.now()] }]])));
    });
    const library = await context.newPage();
    await library.goto(page.url().replace("options.html", "library.html"));
    const item = library.locator(".recording-item", { hasText: "Vom Desktop" });
    await expect(item).toContainText("Demo");
    await expect(library.locator(".recording-item")).toHaveCount(2);
    await expect(library.locator("#syncBar")).toBeHidden();

    // The desktop video has no copy in the browser and still plays in the editor.
    const id = await item.getAttribute("data-id");
    const editor = await context.newPage();
    await editor.goto(page.url().replace("options.html", `editor.html?id=${id}`));
    await expect.poll(() => editor.evaluate(() => [...document.querySelectorAll("video")].some(video => video.readyState >= 2 && video.videoWidth === 64))).toBe(true);
    await editor.close();

    await page.evaluate(id => send({ type: "DELETE_RECORDING", id }), id);
    await expect.poll(() => page.evaluate(async () => [await names(folder), await names(await folder.getDirectoryHandle(".OwnScreen-Trash").catch(() => folder))]))
      .toEqual([[".OwnScreen-Sync", ".OwnScreen-Trash", copy], ["Vom Desktop.webm"]]);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
