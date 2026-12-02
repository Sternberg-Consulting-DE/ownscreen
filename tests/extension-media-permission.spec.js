import { test, expect, chromium } from "@playwright/test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const extension = new URL("../chrome-extension/", import.meta.url);
test.setTimeout(20000);

async function serveExtension(page) {
  await page.route("**/extension-ui/**", async route => {
    const name = new URL(route.request().url()).pathname.replace("/extension-ui/", "");
    if (!/^[a-z0-9/.-]+$/i.test(name) || name.includes("..")) return route.abort();
    const contentType = name.endsWith(".html") ? "text/html" : name.endsWith(".js") ? "application/javascript" : name.endsWith(".css") ? "text/css" : name.endsWith(".svg") ? "image/svg+xml" : "image/png";
    await route.fulfill({ contentType, body: await readFile(new URL(name, extension)) });
  });
}

// Chrome's real prompt cannot be shown in a test: the permission states and
// devices are simulated, the media itself comes from Chrome's fake devices.
async function permissionPage(page, { states = {}, devices = [], kinds = "microphone,camera" } = {}) {
  await serveExtension(page);
  await page.addInitScript(({ states, devices }) => {
    const current = { microphone: "prompt", camera: "prompt", ...states }, statuses = {};
    window.__created = []; window.__saved = []; window.__requests = 0; window.__messages = [];
    window.__setPermission = (name, value) => { current[name] = value; statuses[name]?.onchange?.(); };
    navigator.permissions.query = async ({ name }) => {
      statuses[name] ||= { get state() { return current[name]; }, onchange: null, addEventListener(type, listener) { if (type === "change") this.onchange = listener; } };
      return statuses[name];
    };
    const realGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      window.__requests++;
      const kinds = [constraints.audio && "microphone", constraints.video && "camera"].filter(Boolean);
      if (kinds.some(kind => current[kind] === "denied")) throw new DOMException("Permission denied", "NotAllowedError");
      const stream = await realGetUserMedia(constraints);
      for (const kind of kinds) window.__setPermission(kind, "granted");
      return stream;
    };
    if (devices.length) {
      const realEnumerate = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
      navigator.mediaDevices.enumerateDevices = async () => [...devices.map(device => ({ groupId: "", toJSON() { return this; }, ...device })), ...(await realEnumerate())];
    }
    let settings = { source: "screen", microphone: true };
    window.chrome = {
      runtime: { id: "a".repeat(32), getURL: path => `${location.origin}/extension-ui/${path}`, getManifest: () => ({}), onMessage: { addListener() {} }, sendMessage: async message => { window.__messages.push(message); return { ok: true }; } },
      i18n: { getUILanguage: () => "de" },
      storage: { onChanged: { addListener() {}, removeListener() {} },
        local: { get: async () => ({ captureSettings: settings }), set: async value => { if (value.captureSettings) { settings = value.captureSettings; window.__saved.push(settings); } } } },
      tabs: { create: async value => { window.__created.push(value); return { id: 11 }; }, getCurrent: async () => ({ id: 10 }), remove: async () => {} },
    };
  }, { states, devices });
  await page.goto(`/extension-ui/media-permission.html?kinds=${kinds}`);
}

test("before Chrome asks, the page shows its question with the recommended answer highlighted", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await permissionPage(page);
  await expect(page.locator("#askView")).toBeVisible();
  const recommended = page.locator(".chrome-prompt [data-recommended]");
  await expect(recommended).toHaveText("Beim Besuch der Website zulassen");
  await expect(page.getByText(/Mikrofone mit „Virtual“ im Namen/)).toBeVisible();
  expect(await page.evaluate(() => window.__requests)).toBe(0);
  await page.getByRole("button", { name: "Zugriff erlauben" }).click();
  await expect(page.locator("#liveView")).toBeVisible();
  // Picture and level meter answer the question: the drawing of Chrome's question goes away.
  await expect(page.locator(".guide")).toBeHidden();
  await expect(page.locator("#cameraPreview")).toHaveJSProperty("paused", false);
  await expect.poll(() => page.locator("#microphoneSelect option").count()).toBeGreaterThan(0);
  await expect.poll(() => page.locator("#cameraSelect option").count()).toBeGreaterThan(0);
  await expect(page.locator("#microphoneLevel")).toBeVisible();
  // Only now may the recorder that asked hear that access was given.
  expect(await page.evaluate(() => window.__messages)).toContainEqual({ target: "media-permission", type: "MEDIA_PERMISSION_GRANTED", kinds: ["microphone", "camera"] });
});

test("an already allowed microphone goes straight to the live check and saves the chosen device", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await permissionPage(page, { kinds: "microphone", states: { microphone: "granted" },
    devices: [{ kind: "audioinput", deviceId: "virtual", label: "BlackHole Virtual Audio" }] });
  await expect(page.locator("#liveView")).toBeVisible();
  await expect(page.locator("#cameraPanel")).toBeHidden();
  await page.locator("#microphoneSelect").selectOption("virtual");
  await expect(page.locator("#virtualWarning")).toBeVisible();
  expect(await page.evaluate(() => window.__saved.at(-1))).toMatchObject({ microphoneDeviceId: "virtual", source: "screen" });
  const other = await page.locator("#microphoneSelect option:not([value=virtual])").first().getAttribute("value");
  await page.locator("#microphoneSelect").selectOption(other);
  await expect(page.locator("#virtualWarning")).toBeHidden();
});

test("a refused permission shows how to allow it again in Chrome and in the operating system", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await permissionPage(page, { kinds: "microphone", states: { microphone: "denied" } });
  await expect(page.locator("#deniedView")).toBeVisible();
  await expect(page.locator("#deniedView")).toContainText("Datenschutz & Sicherheit");
  for (const system of ["macOS", "Windows", "Linux"]) await expect(page.locator("#deniedView h3", { hasText: system })).toBeVisible();
  expect(await page.evaluate(() => window.__messages)).toEqual([]);
  await page.getByRole("button", { name: "Chrome-Einstellungen öffnen" }).click();
  expect(await page.evaluate(() => window.__created)).toEqual([{ url: `chrome://settings/content/siteDetails?site=${encodeURIComponent(new URL(page.url()).origin)}` }]);
  // Allowing it in Chrome's settings switches the page on by itself.
  await page.evaluate(() => window.__setPermission("microphone", "granted"));
  await expect(page.locator("#liveView")).toBeVisible();
});

test("the copy confirmation appears briefly, also on pages whose CSP forbids styles", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await serveExtension(page);
  await page.route("http://clipboard-notice.test/", route => route.fulfill({ contentType: "text/html",
    headers: { "Content-Security-Policy": "style-src 'none'" }, body: "<!doctype html><html><body><p>Page</p></body></html>" }));
  await page.goto("http://clipboard-notice.test/");
  const source = await readFile(new URL("screenshot-clipboard.js", extension), "utf8");
  // As chrome.scripting does: only the function's own source reaches the page.
  const notice = source.slice(source.indexOf("export function showClipboardNotice"), source.indexOf("// --- end of showClipboardNotice"));
  await page.evaluate(code => new Function(code.replace("export ", "") + "\nshowClipboardNotice('In die Zwischenablage kopiert', true);")(), notice);
  const status = page.getByRole("status").filter({ hasText: "In die Zwischenablage kopiert" });
  await expect(status).toBeVisible();
  expect(await status.evaluate(element => getComputedStyle(element.getRootNode().host).position)).toBe("fixed");
  await expect(status).toHaveCount(0, { timeout: 5000 });
});

// The real extension in Chromium: a plain HTTP page has no clipboard API, so
// the offscreen document must do the copy.
test("the real extension copies a JPEG screenshot as PNG while a plain HTTP page is in front", async ({ browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  test.setTimeout(60000);
  const server = createServer((_request, response) => { response.setHeader("Content-Type", "text/html"); response.end("<!doctype html><p>Plain page</p>"); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port, folder = fileURLToPath(extension);
  const profile = await mkdtemp(join(tmpdir(), "ownscreen-clipboard-"));
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`, "--host-resolver-rules=MAP ownscreen-plain.test 127.0.0.1"] });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const id = new URL(worker.url()).host;
    const store = await context.newPage();
    await store.goto(`chrome-extension://${id}/options.html`);
    const recordingId = await store.evaluate(async () => {
      const { ExtensionStore } = await import("./capture-core.js");
      const canvas = new OffscreenCanvas(7, 5);
      canvas.getContext("2d").fillRect(0, 0, 7, 5);
      return (await ExtensionStore.putBlob({ name: "Clipboard check", kind: "image" }, await canvas.convertToBlob({ type: "image/jpeg" }))).id;
    });
    const plain = await context.newPage();
    await plain.goto(`http://ownscreen-plain.test:${port}/`);
    await plain.bringToFront();
    expect(await plain.evaluate(() => Boolean(navigator.clipboard))).toBe(false);
    const reply = await worker.evaluate(async recordingId => {
      const url = chrome.runtime.getURL("offscreen.html");
      if (!(await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] })).length)
        await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["CLIPBOARD"], justification: "Clipboard test" });
      return chrome.runtime.sendMessage({ target: "offscreen", type: "COPY_IMAGE", id: recordingId });
    }, recordingId);
    expect(reply).toEqual({ ok: true, copied: true });
    await context.grantPermissions(["clipboard-read"], { origin: `http://127.0.0.1:${port}` });
    const reader = await context.newPage();
    await reader.goto(`http://127.0.0.1:${port}/`);
    const pasted = await reader.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const bitmap = await createImageBitmap(await item.getType("image/png"));
      return { png: item.types.includes("image/png"), width: bitmap.width, height: bitmap.height };
    });
    expect(pasted).toEqual({ png: true, width: 7, height: 5 });
  } finally {
    await context.close(); server.close(); await rm(profile, { recursive: true, force: true });
  }
});
