import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);
test.setTimeout(20000);

// The welcome page with a simulated extension API: the worker's answers are recorded.
async function welcomePage(page, { pinned = false, providers = {}, start = { ok: true }, connect = { ok: true, providers }, commands = null } = {}) {
  await page.route("**/extension-ui/**", async route => {
    const name = new URL(route.request().url()).pathname.replace("/extension-ui/", "");
    if (!/^[a-z0-9/._-]+$/i.test(name) || name.includes("..")) return route.abort();
    const contentType = name.endsWith(".html") ? "text/html" : name.endsWith(".js") ? "application/javascript" : name.endsWith(".css") ? "text/css" : name.endsWith(".svg") ? "image/svg+xml" : "image/png";
    await route.fulfill({ contentType, body: await readFile(new URL(name, extension)) });
  });
  await page.addInitScript(({ pinned, providers, start, connect, commands }) => {
    window.__messages = [];
    // Kept across reloads, like chrome.storage.
    window.__storage = JSON.parse(sessionStorage.getItem("storage") || '{"captureSettings":{"source":"tab","microphone":true}}');
    // A real, storable folder handle: a folder in the page's private file system.
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Aufnahmen", { create: true });
    const listeners = [];
    window.__emit = message => listeners.forEach(listener => listener(message));
    const answers = { CLOUD_STATUS: { ok: true, providers }, START_RECORDING: start, CLOUD_CONNECT: connect, OPEN_LIBRARY: { ok: true } };
    window.chrome = {
      runtime: { id: "a".repeat(32), getURL: path => `${location.origin}/extension-ui/${path}`, getManifest: () => ({}),
        onMessage: { addListener: listener => listeners.push(listener) },
        sendMessage: async message => { if (message.target === "background") window.__messages.push(message); return answers[message.type] || { ok: true }; } },
      action: { getUserSettings: async () => ({ isOnToolbar: pinned }) },
      ...(commands && { commands: { getAll: async () => commands } }),
      i18n: { getUILanguage: () => "de" },
      permissions: { contains: async () => true, request: async () => true },
      storage: { onChanged: { addListener() {}, removeListener() {} },
        local: { get: async () => structuredClone(window.__storage), set: async values => { Object.assign(window.__storage, values); sessionStorage.setItem("storage", JSON.stringify(window.__storage)); } } },
      tabs: { create: async () => ({ id: 11 }), getCurrent: async () => ({ id: 10 }), remove: async () => {} },
    };
  }, { pinned, providers, start, connect, commands });
  await page.goto("/extension-ui/welcome.html");
}

test("the welcome page walks through pinning, permission, storage and a first recording", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await welcomePage(page, { pinned: true, providers: { onedrive: { configured: true, connected: true }, gdrive: { configured: true, connected: false } } });
  await expect(page.getByRole("heading", { name: "Willkommen bei OwnScreen" })).toBeVisible();
  await expect(page.locator("#pinnedNote")).toBeVisible();
  await expect(page.locator(".step").first()).toHaveAttribute("aria-current", "step");
  // Two numbered arrows: first the puzzle, then the pin.
  await expect(page.locator(".toolbar-drawing .hint")).toHaveText(["1", "2"]);

  await page.getByRole("button", { name: "Erledigt, weiter" }).click();
  await expect(page.locator("#permissionFrame")).toHaveAttribute("src", /media-permission\.html\?kinds=microphone,camera&embedded/);
  // Embedded, the permission page has no header of its own and shows the arrow at Chrome's answer.
  const frame = page.frameLocator("#permissionFrame");
  await expect(frame.locator(".setup-header")).toBeHidden();
  await expect(frame.locator(".prompt-buttons .hint")).toBeVisible();
  // Same color scheme inside and outside, or Chrome paints the frame opaque.
  const scheme = await page.locator("#permissionFrame").evaluate(frame => getComputedStyle(frame).colorScheme);
  await expect.poll(() => frame.locator("html").evaluate(root => getComputedStyle(root).colorScheme)).toBe(scheme);
  await expect(page.getByRole("button", { name: "Ohne Mikrofon weiter" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Mikrofon und Kamera erlauben" })).toBeVisible();

  await page.locator('.step[data-step="2"]').click();
  // Leaving the step unloads the frame, so camera and microphone turn off.
  await expect(page.locator("#permissionFrame")).not.toHaveAttribute("src", /.+/);
  await expect(page.locator('.cloud[data-provider="onedrive"] .ok-note')).toBeVisible();
  await expect(page.getByRole("button", { name: "Mit Microsoft anmelden" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Mit Google anmelden" })).toBeVisible();

  // Connected: one way on, "Weiter".
  await expect(page.getByRole("button", { name: "Überspringen", exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  // The last step shows where to find the real OwnScreen icon and splits shortcuts into keys.
  await expect(page.getByRole("heading", { name: "OwnScreen jederzeit finden" })).toBeVisible();
  await expect(page.locator(".find .toolbar-icon img")).toHaveAttribute("src", "icons/recorder.svg");
  await expect(page.locator(".shortcuts dl > div").first().locator("kbd")).toHaveText(["Alt", "Shift", "R"]);
  await page.getByRole("button", { name: "Erste Aufnahme starten" }).click();
  await expect(page.getByRole("dialog", { name: "Wähle, was du aufnehmen willst" })).toBeVisible();
  await page.getByRole("button", { name: "Verstanden" }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.find(message => message.type === "START_RECORDING")?.options))
    .toMatchObject({ source: "screen", regionCapture: false, microphone: true });
  // The worker reports "idle" once before the picker; the page keeps following it.
  // Firefox adds another "idle" while its recorder tab waits for the share button.
  for (const status of ["idle", "selecting", "idle", "preparing", "recording"]) await page.evaluate(status => window.__emit({ type: "STATE_CHANGED", state: { status } }), status);
  await expect(page.getByText("Aufnahme läuft …")).toBeVisible();
  await page.evaluate(() => window.__emit({ type: "STATE_CHANGED", state: { status: "idle" } }));
  await expect(page.getByRole("button", { name: "Erste Aufnahme starten" })).toBeVisible();
});

test("a cancelled picker ends the test recording, so a later recording elsewhere does not show here", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await welcomePage(page);
  await page.getByRole("button", { name: "Einrichtung überspringen" }).click();
  await page.getByRole("button", { name: "Erste Aufnahme starten" }).click();
  await page.getByRole("button", { name: "Verstanden" }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.some(message => message.type === "START_RECORDING"))).toBe(true);
  for (const state of [{ status: "selecting" }, { status: "idle", startAbandoned: true }, { status: "recording" }])
    await page.evaluate(state => window.__emit({ type: "STATE_CHANGED", state }), state);
  await expect(page.getByText("Aufnahme läuft …")).toBeHidden();
  await expect(page.getByRole("button", { name: "Erste Aufnahme starten" })).toBeVisible();
});

test("a refused start stays on the last step and says why", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await welcomePage(page, { start: { ok: false, error: "Eine Aufnahme wird bereits vorbereitet." } });
  await page.getByRole("button", { name: "Einrichtung überspringen" }).click();
  await page.getByRole("button", { name: "Erste Aufnahme starten" }).click();
  await page.getByRole("button", { name: "Verstanden" }).click();
  await expect(page.getByRole("alert")).toHaveText("Eine Aufnahme wird bereits vorbereitet.");
  await expect(page.getByText("Aufnahme läuft …")).toBeHidden();
});

test("a cancelled sign-in is explained in its card and can be tried again", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  const providers = { onedrive: { configured: true, connected: false }, gdrive: { configured: true, connected: false } };
  await welcomePage(page, { providers, connect: { ok: false, error: "The user did not approve access." } });
  await page.locator('.step[data-step="2"]').click();
  // Nothing chosen yet: only a small skip link leads on.
  await expect(page.getByRole("button", { name: "Weiter", exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Überspringen", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Mit Google anmelden" }).click();
  const card = page.locator('.cloud[data-provider="gdrive"]');
  await expect(card.getByRole("alert")).toHaveText("Die Anmeldung bei Google Drive wurde abgebrochen. Versuche es erneut, wenn du bereit bist.");
  await expect(card.getByRole("button", { name: "Erneut versuchen" })).toBeEnabled();
  await expect(page.locator('.cloud[data-provider="onedrive"] .cloud-error')).toBeHidden();
  await expect(page.getByText("The user did not approve access.")).toHaveCount(0);
});

// The test recording opens Chrome's picker on "Entire Screen". On a Mac it looks
// like the screenshot; elsewhere Chrome shows previews and a "Share" button.
for (const [platform, mac] of [["MacIntel", true], ["Win32", false]]) {
  test(`the picker hint fits ${mac ? "macOS" : "other systems"}`, async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
    await page.addInitScript(value => Object.defineProperty(Navigator.prototype, "platform", { get: () => value }), platform);
    await welcomePage(page);
    await page.getByRole("button", { name: "Einrichtung überspringen" }).click();
    await page.getByRole("button", { name: "Erste Aufnahme starten" }).click();
    const dialog = page.getByRole("dialog", { name: "Wähle, was du aufnehmen willst" });
    await expect(dialog.locator(".picker-shot")).toBeVisible({ visible: mac });
    await expect(dialog.getByText("Choose a screen with audio", { exact: false })).toBeVisible({ visible: mac });
    await expect(dialog.getByText("Wähle deinen Bildschirm, lass den Audio-Schalter an und klicke auf „Teilen“.", { exact: false })).toBeVisible({ visible: !mac });
    await expect(dialog.getByText("Tab“, „Fenster“", { exact: false })).toHaveCount(0);
  });
}

test("the dots behind the welcome page are drawn on a canvas that follows the mouse", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await welcomePage(page);
  const canvas = page.locator("canvas.dot-field");
  await expect(canvas).toHaveCount(1);
  await expect(page.locator("html")).toHaveClass(/dot-field-on/);
  const accentPixels = () => canvas.evaluate(element => {
    const data = element.getContext("2d").getImageData(0, 0, element.width, element.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] && data[i + 2] > data[i] + 60) count++;
    return count;
  });
  const before = await accentPixels();
  await page.mouse.move(40, 300);
  await page.mouse.move(60, 320, { steps: 5 });
  await expect.poll(accentPixels).toBeGreaterThan(before + 50);
});

test("the dots follow the mouse over the permission step as well", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await welcomePage(page);
  await page.getByRole("button", { name: "Erledigt, weiter" }).click();
  const frame = page.locator("#permissionFrame");
  await expect(frame).toHaveAttribute("src", /embedded/);
  await expect(page.frameLocator("#permissionFrame").locator(".prompt-buttons .hint")).toBeVisible();
  // The pulled dots sit where the mouse is, also while it is over the frame.
  const canvas = page.locator("canvas.dot-field");
  const pulledCenter = () => canvas.evaluate(element => {
    const data = element.getContext("2d").getImageData(0, 0, element.width, element.height).data;
    let x = 0, count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] && data[i + 2] > data[i] + 60) { x += (i / 4) % element.width; count++; }
    return count ? x / count / devicePixelRatio : -1;
  });
  const box = await frame.boundingBox();
  await page.mouse.move(box.x + 40, box.y + 40, { steps: 4 });
  await expect.poll(pulledCenter).toBeLessThan(box.x + 140);
  await page.mouse.move(box.x + box.width - 40, box.y + 40, { steps: 8 });
  await expect.poll(pulledCenter).toBeGreaterThan(box.x + box.width - 140);
  await expect(page.frameLocator("#permissionFrame").locator("canvas.dot-field")).toHaveCount(0);
});

test("step 3 can pick a folder on this computer for new videos", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await welcomePage(page, { providers: { onedrive: { configured: true }, gdrive: { configured: true } } });
  await page.locator('.step[data-step="2"]').click();
  await expect(page.getByRole("heading", { name: "Wo sollen deine Videos hin?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Überspringen", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Ordner auswählen" }).click();
  await expect(page.locator("#folderNote")).toHaveText("„Aufnahmen“");
  await expect(page.getByRole("button", { name: "Ordner ändern" })).toBeVisible();
  // The same setting as "Speichern" in the settings: new videos go into the folder.
  await expect.poll(() => page.evaluate(() => window.__storage.captureSettings.saveDestination)).toBe("folder");
  await expect(page.getByRole("button", { name: "Überspringen", exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await expect(page.getByRole("button", { name: "Erste Aufnahme starten" })).toBeVisible();

  // Coming back shows the chosen folder again.
  await page.reload();
  await page.locator('.step[data-step="2"]').click();
  await expect(page.locator("#folderNote")).toHaveText("„Aufnahmen“");
});

test("the shortcuts are the ones Chrome reports, and unset ones read „Nicht festgelegt“", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await welcomePage(page, { commands: [
    { name: "start-recording", shortcut: "⌥⇧R" }, { name: "stop-recording", shortcut: "⇧⌘8" },
    { name: "capture-region", shortcut: "Alt+Shift+S" }, { name: "capture-visible", shortcut: "" }] });
  await page.getByRole("button", { name: "Einrichtung überspringen" }).click();
  const rows = page.locator(".shortcuts dl > div");
  await expect(rows.nth(1).locator("kbd")).toHaveText(["⇧", "⌘", "8"]);
  await expect(rows.nth(2).locator("kbd")).toHaveText(["Alt", "Shift", "S"]);
  await expect(rows.nth(3).locator("dd")).toHaveText("Nicht festgelegt");
  await expect(page.locator("#recordingView kbd")).toHaveText(["⇧", "⌘", "8"]);
  // Cleared in Chrome's shortcut settings: coming back marks it unset without a reload.
  await page.evaluate(() => { const all = chrome.commands.getAll; chrome.commands.getAll = async () => (await all()).map(command => command.name === "stop-recording" ? { ...command, shortcut: "" } : command); });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(rows.nth(1).locator("dd")).toHaveText("Nicht festgelegt");
  await expect(page.locator("#recordingView p:has(kbd)")).toBeHidden();
});

test("without a folder picker (Firefox) step 3 leaves the local folder out", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await page.addInitScript(() => { Object.defineProperty(window, "showDirectoryPicker", { value: undefined, configurable: true, writable: false }); });
  await welcomePage(page, { providers: { onedrive: { configured: true }, gdrive: { configured: true } } });
  await page.locator('.step[data-step="2"]').click();
  await expect(page.locator("#folderCard")).toBeHidden();
  await expect(page.getByRole("button", { name: "Mit Google anmelden" })).toBeVisible();
});

test("in the permission step the camera preview sits beside the pickers so the next button stays in view", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The recorder extension runs in Chrome.");
  await page.setViewportSize({ width: 1280, height: 720 });
  await welcomePage(page);
  await page.getByRole("button", { name: "Erledigt, weiter" }).click();
  const frame = page.frameLocator("#permissionFrame");
  await frame.getByRole("button", { name: "Zugriff erlauben" }).click();
  await expect(frame.locator("#cameraPreview")).toHaveJSProperty("paused", false);
  // Wide enough: the preview sits beside the pickers and stays small.
  await expect.poll(async () => {
    const video = await frame.locator("#cameraPreview").boundingBox(), select = await frame.locator("#cameraSelect").boundingBox();
    return Boolean(video && select) && video.x + video.width < select.x && video.height < 200;
  }).toBe(true);
  // A long device name shortens the picker instead of pushing it out of the frame.
  await frame.locator("#cameraSelect, #microphoneSelect").evaluateAll(selects => selects.forEach(select => { select.options[0].textContent = "Sehr langer Gerätename ".repeat(8); }));
  for (const id of ["#cameraSelect", "#microphoneSelect"])
    expect(await frame.locator(id).evaluate(select => select.getBoundingClientRect().right <= document.documentElement.clientWidth)).toBe(true);
  const done = frame.getByRole("button", { name: "Passt, weiter" });
  const box = await done.boundingBox();
  expect(box.y + box.height).toBeLessThan(720);
});
