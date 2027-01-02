import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);
async function openOptions(page, hash = "") {
  await page.route("**/folder-options/**", async route => {
    const name = new URL(route.request().url()).pathname.slice("/folder-options/".length);
    const type = { js: "text/javascript", html: "text/html", css: "text/css", png: "image/png", svg: "image/svg+xml" }[name.split(".").pop()];
    if (!type || !/^[a-z\d./-]+$/i.test(name) || name.includes("..")) return route.abort();
    await route.fulfill({ contentType: type, body: await readFile(new URL(name, extension)) });
  });
  await page.addInitScript(() => {
    window.chrome = { storage: { local: {
      get: async () => JSON.parse(localStorage.getItem("settings") || '{"captureSettings":{"saveDestination":"local","microphone":false}}'),
      set: async update => {
        if (window.failSettingsWrite) throw new Error("Speichern fehlgeschlagen.");
        const current = await chrome.storage.local.get();
        localStorage.setItem("settings", JSON.stringify({ ...current, ...update }));
      },
    } } };
    window.folderToPick = "Meeting-Videos";
    window.showDirectoryPicker = async () => {
      if (!navigator.userActivation.isActive) throw new Error("Missing user activation");
      if (!window.folderToPick) throw new DOMException("Abgebrochen", "AbortError");
      const storage = await navigator.storage.getDirectory();
      return storage.getDirectoryHandle(window.folderToPick, { create: true });
    };
  });
  await page.goto("/folder-options/options.html" + hash);
  await expect(page.locator("#saveButton")).toBeEnabled();
}

// Every action button shows a loaded icon next to its label.
async function expectButtonIcon(button) {
  const loaded = await button.locator("[data-icon][aria-hidden=true]").evaluate(async node => {
    const url = getComputedStyle(node).getPropertyValue("--icon").match(/url\("?([^")]+)"?\)/)?.[1];
    return Boolean(url) && node.getBoundingClientRect().width > 0 && (await fetch(new URL(url, location.href))).ok;
  });
  expect(loaded, await button.textContent()).toBe(true);
}

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== "chromium", "The Chrome extension persists File System Access handles.");
});

test("settings display Chrome usage and persist the video retention period, which defaults to 30 days", async ({ page }) => {
  await openOptions(page);
  await page.evaluate(() => {
    navigator.storage.estimate = async () => ({ usage: 950_000_000, quota: 1_000_000_000 });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.locator("#browserStorageUsage")).toHaveText("Ca. 950 MB von 1 GB belegt");
  await expect(page.locator("#browserStorageMeter")).toHaveJSProperty("value", 95);
  await expect(page.locator("#browserStorageWarning")).toContainText("fast voll");
  const retention = page.locator("#recordingRetentionDays");
  await expect(retention).toHaveValue("30");
  await expect(page.locator("#recordingRetentionDays + small")).toContainText("nur im Browser");
  await retention.selectOption("0");
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.");
  await page.reload();
  await expect(retention).toHaveValue("0");
  await page.locator("#resetButton").click();
  await expect(retention).toHaveValue("30");
  expect(await page.evaluate(async () => (await chrome.storage.local.get()).recordingRetentionDays)).toBe(30);
});

test("video retention is 30 days unless switched off explicitly", async ({ page }) => {
  await openOptions(page);
  const values = await page.evaluate(async () => {
    const { normalizeRecordingRetention } = await import("/folder-options/capture-core.js");
    return [undefined, null, "", 0, "0", 7, "90", 12].map(normalizeRecordingRetention);
  });
  expect(values).toEqual([30, 30, 30, 0, 0, 7, 90, 30]);
});

test("cleanup deletes only expired videos saved in the folder or online, never videos kept only in the browser", async ({ page }) => {
  await openOptions(page);
  const result = await page.evaluate(async () => {
    const { ExtensionStore } = await import("/folder-options/capture-core.js");
    const day = 86400000;
    const old = Date.now() - 31 * day;
    const recent = Date.now() - 15 * day;
    const items = {
      local: { saveDestination: "local" },
      legacy: { kind: undefined },
      cloudSaved: { saveDestination: "gdrive", cloud: { gdrive: { itemId: "saved" } } },
      folderSaved: { saveDestination: "folder", folderSavedAt: old },
      pendingCloud: { saveDestination: "onedrive" },
      pendingFolder: { saveDestination: "folder" },
      manualFolder: { saveDestination: "local", folderSavedAt: old },
      manualCloud: { saveDestination: "local", cloud: { onedrive: { itemId: "uploaded" } } },
      otherCloud: { saveDestination: "gdrive", cloud: { onedrive: { itemId: "uploaded" } } },
      cloudWithoutReceipt: { saveDestination: "local", cloud: { gdrive: {} } },
      companion: { saveDestination: "cloud" },
      interrupted: { status: "interrupted" },
      recording: { status: "recording" },
      image: { kind: "image", mimeType: "image/png" },
      openEditor: { saveDestination: "local" },
      newVideo: { createdAt: recent },
    };
    const ids = {};
    for (const [name, fields] of Object.entries(items)) {
      const blob = new Blob(["stored media"], { type: fields.mimeType || "video/webm" });
      const record = await ExtensionStore.putBlob({ kind: "video", name }, blob);
      await ExtensionStore.update(record.id, { createdAt: old, ...fields });
      ids[name] = record.id;
    }
    const removed = await ExtensionStore.removeExpiredVideos(Date.now() - 30 * day, id => id === ids.openEditor);
    const remaining = (await ExtensionStore.list()).map(item => item.name).sort();
    const payload = new TextDecoder().decode(await ExtensionStore.readRange(ids.pendingCloud, 0, 12));
    const removedBytes = (await ExtensionStore.readRange(ids.folderSaved, 0, 12)).byteLength;
    return { removed: Object.keys(ids).filter(name => removed.includes(ids[name])).sort(), remaining, payload, removedBytes };
  });
  expect(result.removed).toEqual(["folderSaved", "manualFolder"]);
  expect(result.remaining).toEqual(["cloudSaved", "cloudWithoutReceipt", "companion", "image", "interrupted", "legacy", "local", "manualCloud", "newVideo", "openEditor", "otherCloud", "pendingCloud", "pendingFolder", "recording"]);
  expect(result.payload).toEqual("stored media");
  expect(result.removedBytes).toBe(0);
});

test("the extension switches all four interface languages and persists the choice", async ({ page }) => {
  await openOptions(page);
  const picker = page.locator("#uiLanguage");
  for (const [language, heading] of [["en", "Settings"], ["fr", "Paramètres"], ["es", "Configuración"], ["de", "Einstellungen"]]) {
    await picker.selectOption(language);
    await expect(page.locator("html")).toHaveAttribute("lang", language);
    await expect(page.locator("h1")).toHaveText(heading);
  }
  await picker.selectOption("fr");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await expect(page.locator("h1")).toHaveText("Paramètres");
});

test("a video folder can be selected, changed and removed without changing screenshot or microphone settings", async ({ page }) => {
  await openOptions(page);
  const capture = () => page.evaluate(async () => (await chrome.storage.local.get()).captureSettings);
  await page.getByRole("button", { name: "Ordner auswählen", exact: true }).click();
  await expect(page.locator("#recordingFolderName")).toHaveText("Meeting-Videos");
  await expect.poll(capture).toEqual({ saveDestination: "folder", screenshotDestination: "local", microphone: false });
  await page.reload();
  await expect(page.locator("#recordingFolderName")).toHaveText("Meeting-Videos");
  await page.evaluate(() => { window.folderToPick = "OneDrive-Unterordner"; });
  await page.getByRole("button", { name: "Ordner ändern" }).click();
  await expect(page.locator("#recordingFolderName")).toHaveText("OneDrive-Unterordner");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.");
  expect(await capture()).toMatchObject({ saveDestination: "folder", screenshotDestination: "local", microphone: false });
  await page.getByRole("button", { name: "Ordnerauswahl aufheben" }).click();
  await expect(page.locator("#recordingFolderName")).toHaveText("Kein Ordner ausgewählt.");
  expect(await capture()).toMatchObject({ saveDestination: "local", screenshotDestination: "local", microphone: false });
  await page.reload();
  await expect(page.locator("#removeRecordingFolder")).toBeHidden();
});

test("cancelling the folder chooser preserves the folder and resetting preserves a later cloud destination", async ({ page }) => {
  await openOptions(page);
  await page.locator("#chooseRecordingFolder").click();
  await expect(page.locator("#recordingFolderStatus")).toContainText("gespeichert");
  await page.evaluate(() => { window.folderToPick = ""; });
  await page.locator("#chooseRecordingFolder").click();
  await expect(page.locator("#recordingFolderName")).toHaveText("Meeting-Videos");
  await expect(page.locator("#recordingFolderStatus")).toBeEmpty();
  await page.evaluate(async () => {
    const { captureSettings } = await chrome.storage.local.get();
    await chrome.storage.local.set({ captureSettings: { ...captureSettings, saveDestination: "cloud" } });
  });
  await page.locator("#resetButton").click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.");
  await page.reload();
  await expect(page.locator("#chooseRecordingFolder")).toHaveText("Ordner auswählen");
  expect(await page.evaluate(async () => (await chrome.storage.local.get()).captureSettings.saveDestination)).toBe("cloud");
});

test("a storage failure leaves the selected folder visible and reports that video saving was not activated", async ({ page }) => {
  await openOptions(page);
  await page.evaluate(() => { window.failSettingsWrite = true; });
  await page.locator("#chooseRecordingFolder").click();
  await expect(page.locator("#recordingFolderStatus")).toContainText("nicht aktiviert");
  await expect(page.locator("#recordingFolderName")).toHaveText("Meeting-Videos");
  expect(await page.evaluate(async () => (await chrome.storage.local.get()).captureSettings.saveDestination)).toBe("local");
});

test("reopening the settings can reauthorize the saved folder directly from a click", async ({ page }) => {
  await openOptions(page);
  await page.locator("#chooseRecordingFolder").click();
  await expect(page.locator("#recordingFolderStatus")).toContainText("gespeichert");
  await expect(page.locator("#grantRecordingFolder")).toBeHidden();
  await page.addInitScript(() => {
    if (!localStorage.getItem("settings")) return;
    FileSystemHandle.prototype.queryPermission = async () => "prompt";
    FileSystemHandle.prototype.requestPermission = undefined;
    window.nativeGrant = async function ({ mode }) {
      window.grantRequest = { mode, name: this.name, active: navigator.userActivation.isActive };
      return "granted";
    };
  });
  await page.reload();
  const grant = page.getByRole("button", { name: "Schreibzugriff erlauben" });
  await expect(page.locator("#recordingFolderName")).toHaveText("Meeting-Videos");
  await expect(page.getByRole("button", { name: "Ordner ändern" })).toBeVisible();
  await grant.click();
  await expect(page.locator("#recordingFolderStatus")).toContainText("Ordner ändern");
  await page.evaluate(() => {
    window.showDirectoryPicker = () => { throw new Error("Directory picker reopened"); };
    FileSystemHandle.prototype.requestPermission = window.nativeGrant;
  });
  await grant.click();
  await expect(grant).toBeHidden();
  await expect(page.locator("#recordingFolderStatus")).toHaveText("Schreibzugriff erlaubt.");
  expect(await page.evaluate(() => window.grantRequest)).toEqual({ mode: "readwrite", name: "Meeting-Videos", active: true });
});

test("the menu's Folder tile lands on a highlighted folder chooser and the chosen folder is labelled", async ({ page }) => {
  await openOptions(page, "#recordingFolder");
  await expect(page.locator("#recordingFolder")).toHaveClass(/highlight/);
  await expect(page.locator("#chooseRecordingFolder")).toBeFocused();
  await expect(page.locator("#recordingFolder")).toBeInViewport();
  await expect(page.locator("#recordingFolderLabel")).toBeHidden();
  await page.locator("#chooseRecordingFolder").click();
  await expect(page.locator(".folder-current")).toHaveText("Aktueller Ordner: Meeting-Videos");
  await expect(page.getByRole("heading", { name: "Videos", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Screenshots und Downloads" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Speicher im Browser" })).toBeVisible();
});

test("the clipboard option is on by default and saved with the other screenshot preferences", async ({ page }) => {
  await openOptions(page);
  const box = page.getByRole("checkbox", { name: "Screenshots in die Zwischenablage kopieren" });
  await expect(box).toBeChecked();
  await box.uncheck();
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.");
  expect(await page.evaluate(async () => (await chrome.storage.local.get()).recorderPreferences.copyScreenshotToClipboard)).toBe(false);
  await page.reload();
  await expect(box).not.toBeChecked();
  await page.locator("#resetButton").click();
  await expect(box).toBeChecked();
});

test("every settings section has an icon and the browser storage section no longer mentions online storage", async ({ page }) => {
  await openOptions(page);
  const icons = await page.locator(".section-heading h2").evaluateAll(headings => headings.map(heading => {
    const icon = heading.querySelector(".i[aria-hidden=true]");
    return icon ? getComputedStyle(icon).getPropertyValue("--icon").includes("icons/") : false;
  }));
  expect(icons.length).toBeGreaterThan(5);
  expect(icons.every(Boolean)).toBe(true);
  await expect(page.locator("#browserStorageHeading + p")).toHaveText("Aufnahmen, die Chrome auf diesem Computer aufbewahrt.");
});

test("the folder card keeps its current folder, buttons and help text apart and shows only the folder name", async ({ page }) => {
  await openOptions(page);
  await page.locator("#chooseRecordingFolder").click();
  await expect(page.locator("#recordingFolderName")).toHaveText("Meeting-Videos");
  const gaps = await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const current = box(".folder-current"), actions = box("#recordingFolder .folder-actions"), help = box("#recordingFolder > small");
    return [actions.top - current.bottom, help.top - actions.bottom];
  });
  for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(14);
});

test("the new options texts are translated into all interface languages", async ({ page }) => {
  await openOptions(page);
  const translations = await page.evaluate(async () => {
    const { translateText } = await import("/folder-options/i18n.js");
    const texts = ["Screenshots in die Zwischenablage kopieren", "Aufnahmen, die Chrome auf diesem Computer aufbewahrt.",
      document.querySelector("#recordingRetentionDays + small").textContent];
    return texts.flatMap(text => ["en", "fr", "es"].map(language => translateText(text, language) !== text));
  });
  expect(translations.every(Boolean)).toBe(true);
});


test("meeting detection shows as on until the user switched it off", async ({ page }) => {
  await openOptions(page);
  await expect(page.locator("#meetingDetection")).toBeChecked();
  await page.evaluate(() => localStorage.setItem("settings", JSON.stringify({ meetingDetection: false })));
  await page.reload();
  await expect(page.locator("#meetingDetection")).not.toBeChecked();
});

test("meetings have their own settings section", async ({ page }) => {
  await openOptions(page);
  // This page has no tab capture, like Firefox, so the whole section is hidden.
  const section = page.locator("section.settings-section[aria-labelledby=meetingHeading]");
  await expect(section.locator("h2")).toHaveText("Besprechungen");
  await expect(section.locator("#meetingDetection")).toHaveCount(1);
  await expect(section).toBeHidden();
  await expect(page.locator("section.settings-section", { has: page.getByRole("heading", { name: "Videoaufnahme" }) }).locator("#meetingDetection")).toHaveCount(0);
  const translated = await page.evaluate(async () => {
    const { translateText } = await import("/folder-options/i18n.js");
    return ["Besprechungen", "Erkennen und aufnehmen", "Weitere Optionen", "Du kannst das jederzeit in den OwnScreen-Einstellungen unter „Besprechungen“ wieder einschalten."]
      .flatMap(text => ["en", "fr", "es"].map(language => translateText(text, language) !== text));
  });
  expect(translated.every(Boolean)).toBe(true);
});

test("every header and page bar link has an icon, bugs get their own link and the developer app ID is gone", async ({ page }) => {
  await openOptions(page);
  // The shared app header holds the pages; Settings' own links sit in its page bar.
  const header = page.locator(".app-bar");
  const actions = page.locator(".page-actions");
  for (const [bar, name] of [[actions, "KI-Assistent"], [actions, "Tastenkürzel"], [actions, "Fehler melden"], [header, "Feedback"], [header, "Meine Aufnahmen"], [header, "Einstellungen"], [header, "Neue Aufnahme"]]) {
    const item = bar.getByRole(/Fehler|Feedback/.test(name) ? "link" : "button", { name, exact: true });
    await expect(item).toBeVisible();
    const icon = item.locator(":is(.i, .ico)[aria-hidden=true]");
    const loaded = await icon.evaluate(async node => {
      const url = getComputedStyle(node).getPropertyValue("--icon").match(/url\("?([^")]+)"?\)/)?.[1];
      return Boolean(url) && (await fetch(new URL(url, location.href))).ok;
    });
    expect(loaded, name).toBe(true);
  }
  // Without a companion server the library button opens the extension's own page.
  await expect(header.getByRole("button", { name: "Meine Aufnahmen", exact: true })).toBeVisible();
  await expect(actions.getByRole("link", { name: "Fehler melden" })).toHaveAttribute("href", "feedback.html?kind=bug");
  await expect(header.getByRole("link", { name: "Feedback", exact: true })).toHaveAttribute("href", "feedback.html");
  const source = await readFile(new URL("options.js", extension), "utf8");
  expect(source).not.toContain("App-ID verwenden");
  expect(source).not.toContain("CLOUD_SET_CLIENT");
});

test("Fehler melden opens the bug report dialog with prefilled sanitized logs, mailto and log download", async ({ page }) => {
  await openOptions(page);
  await page.evaluate(async () => {
    const { recordDiagnostic } = await import("/folder-options/error-log.js");
    const fakeKey = ["sk", "proj", "1234567890abcdef"].join("-");
    await recordDiagnostic({ source: "whisper", level: "error", code: "DownloadError", message: `Failed for ${fakeKey}` });
  });
  await page.locator(".page-actions").getByRole("link", { name: "Fehler melden", exact: true }).click();
  const dialog = page.locator("dialog.bug-report-dialog");
  await expect(dialog).toBeVisible();
  await dialog.locator("summary").click();
  const preview = dialog.locator(".bug-report-preview");
  await expect(preview).toContainText("whisper/DownloadError");
  await expect(preview).not.toContainText("1234567890abcdef");

  // Intercept mailto click so the test verifies the exact mailto URL without launching Mail.app.
  await page.evaluate(() => {
    window.__capturedMailto = "";
    document.addEventListener("click", event => {
      const a = event.target?.closest?.("a[href^='mailto:']");
      if (a) { event.preventDefault(); window.__capturedMailto = a.getAttribute("href"); }
    }, true);
  });

  for (const name of ["E-Mail öffnen", "Log-Datei herunterladen", "Auf GitHub melden", "Bericht kopieren", "Log leeren"])
    await expectButtonIcon(dialog.getByRole("button", { name, exact: true }));

  // Submitting without description asks for one.
  await dialog.getByRole("button", { name: "E-Mail öffnen" }).click();
  await expect(dialog.locator(".bug-report-status")).toContainText("Bitte beschreibe kurz");
  expect(await page.evaluate(() => window.__capturedMailto)).toBe("");

  await dialog.locator('textarea[name="description"]').fill("Transkription bricht ab");
  await dialog.locator('textarea[name="steps"]').fill("1. Video öffnen\n2. Transkript erstellen");
  await dialog.getByRole("button", { name: "E-Mail öffnen" }).click();
  const mailto = await page.evaluate(() => window.__capturedMailto);
  expect(mailto).toMatch(/^mailto:feedback\x40sternberg-consulting\.com\?/);
  const parsed = new URL(mailto);
  expect(parsed.searchParams.get("body")).toContain("Transkription bricht ab");
  expect(parsed.searchParams.get("body")).toContain("whisper/DownloadError");

  // Downloading the log file triggers a text download and clears cleanly on request.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Log-Datei herunterladen" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("ownscreen-diagnostics.txt");

  await dialog.getByRole("button", { name: "Log leeren" }).click();
  await expect(preview).toContainText("Keine gespeicherten Fehler oder Warnungen.");
  await dialog.getByRole("button", { name: "Schließen" }).click();
  await expect(dialog).toHaveCount(0);
});

// Stands in for the hosted bot check and the feedback service, so no test
// reaches the internet. Returns the messages the service received; its
// `reply` can be changed between messages, and a `gate` promise holds the answer.
async function fakeFeedbackService(page, { status = 200, body = { ok: true }, token = "check-token" } = {}) {
  const received = [];
  received.reply = { status, body };
  await page.route("https://ownscreen.sternberg-consulting.com/feedback-check.html", route => route.fulfill({ contentType: "text/html", body: `<script>
    const origin = new URLSearchParams(location.hash.slice(1)).get("origin");
    ${token ? `parent.postMessage({ source: "ownscreen-feedback-check", type: "token", token: ${JSON.stringify(token)} }, origin);` : ""}
    addEventListener("message", () => parent.postMessage({ source: "ownscreen-feedback-check", type: "token", token: "renewed-token" }, origin));
  </script>` }));
  await page.route("https://ownscreen-feedback.sternberg-consulting.com/", async route => {
    const headers = { "access-control-allow-origin": new URL(page.url()).origin, "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST, OPTIONS" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    received.push(JSON.parse(route.request().postData()));
    await received.gate;
    return route.fulfill({ status: received.reply.status, headers, contentType: "application/json", body: JSON.stringify(received.reply.body) });
  });
  return received;
}

test("the feedback links open a form that sends feedback directly after the bot check", async ({ page }) => {
  const received = await fakeFeedbackService(page);
  await openOptions(page);
  const nav = page.locator(".app-bar");
  // "Fehler melden" (page bar) opens its dialog; a modifier click opens this form with "bug" preselected.
  await expect(page.locator(".page-actions").getByRole("link", { name: "Fehler melden" })).toHaveAttribute("href", "feedback.html?kind=bug");
  await nav.getByRole("link", { name: "Feedback", exact: true }).evaluate(link => { link.target = "_self"; });
  await nav.getByRole("link", { name: "Feedback", exact: true }).click();
  await expect(page).toHaveURL(/\/folder-options\/feedback\.html$/);
  await expect(page.getByRole("radio", { name: "Idee oder Wunsch" })).toBeChecked();
  await page.getByRole("radio", { name: "Etwas funktioniert nicht" }).check();
  await expect(page.getByRole("textbox", { name: "Schritte zum Nachstellen" })).toBeVisible();
  await expect(page.locator("#mailAddress")).toHaveAttribute("href", /^mailto:feedback\x40sternberg-consulting\.com$/);
  await expect(page.getByRole("button", { name: "Mail schreiben" })).toBeHidden();
  const sendButton = page.getByRole("button", { name: "Senden", exact: true });
  await expectButtonIcon(sendButton);
  await sendButton.click();
  await expect(page.getByRole("textbox", { name: "Beschreibung" })).toBeFocused(); // the description is required
  // The form's own message, so it is translated like the rest of the page.
  expect(await page.getByRole("textbox", { name: "Beschreibung" }).evaluate(node => node.validationMessage)).toBe("Bitte beschreibe kurz, worum es geht.");
  await expect(page.getByRole("link", { name: "Auf GitHub melden" })).toHaveAttribute("href", /kind=Something/);
  await page.getByRole("textbox", { name: "Beschreibung" }).fill("   ");
  await sendButton.click();
  await expect(page.getByRole("textbox", { name: "Beschreibung" })).toBeFocused(); // only spaces count as empty
  expect(await page.getByRole("textbox", { name: "Beschreibung" }).evaluate(node => node.validationMessage)).toBe("Bitte beschreibe kurz, worum es geht.");
  expect(received).toHaveLength(0);

  await page.getByRole("textbox", { name: "Beschreibung" }).fill("Der Ton fehlt");
  await page.getByRole("textbox", { name: "Schritte zum Nachstellen" }).fill("1. Fenster\n2. Start");
  await page.getByRole("textbox", { name: "Deine E-Mail-Adresse (optional, für Rückfragen)" }).fill("user@example.test");
  let answer;
  received.gate = new Promise(resolve => { answer = resolve; });
  await sendButton.click();
  // Nothing can be typed while sending, so clearing the form loses nothing.
  await expect(page.getByRole("textbox", { name: "Beschreibung" })).toBeDisabled();
  await expect(sendButton).toBeDisabled();
  answer();
  await expect(page.getByRole("status")).toHaveText("Danke! Deine Nachricht ist angekommen.");
  await expect(page.getByRole("textbox", { name: "Beschreibung" })).toBeFocused(); // ready for the next message
  expect([...received]).toEqual([expect.objectContaining({ kind: "bug", description: "Der Ton fehlt", steps: "1. Fenster\n2. Start", email: "user@example.test", website: "", token: "check-token" })]);
  await expect(page.getByRole("textbox", { name: "Beschreibung" })).toHaveValue("");

  // The next message uses a fresh token, and an idea sends no steps.
  await page.getByRole("radio", { name: "Idee oder Wunsch" }).check();
  await expect(page.getByRole("textbox", { name: "Schritte zum Nachstellen" })).toBeHidden();
  await expect(page.getByRole("link", { name: "Auf GitHub melden" })).toHaveAttribute("href", /kind=Idea/);
  await page.getByRole("textbox", { name: "Beschreibung" }).fill("Ein dunkles Symbol");
  await sendButton.click();
  await expect.poll(() => received.length).toBe(2);
  expect(received[1]).toEqual(expect.objectContaining({ kind: "idea", steps: "", token: "renewed-token" }));
  await page.locator(".feedback-card").screenshot({ path: "test-results/feedback-form.png" });
  await page.goto("/folder-options/feedback.html?kind=bug");
  await expect(page.getByRole("radio", { name: "Etwas funktioniert nicht" })).toBeChecked();
  await expect(page.getByRole("textbox", { name: "Beschreibung" })).toBeFocused();
});

test("the dots behind the feedback page follow the mouse like on the welcome page", async ({ page }) => {
  await openOptions(page);
  await page.goto("/folder-options/feedback.html");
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

test("a bug report sends the diagnostic log unless it is unticked; ideas never do", async ({ page }) => {
  const received = await fakeFeedbackService(page);
  await openOptions(page);
  await page.addInitScript(() => {
    window.languageListeners = [];
    window.chrome.storage.onChanged = { addListener: listener => window.languageListeners.push(listener) };
  });
  await page.evaluate(() => localStorage.setItem("settings", JSON.stringify({ diagnosticLog: [
    { time: "2026-12-05T08:00:00.000Z", source: "recorder", level: "error", message: "Kamera fehlt" },
  ] })));
  await page.goto("/folder-options/feedback.html?kind=bug");
  const include = page.getByRole("checkbox", { name: "Diagnose-Log beifügen" });
  await expect(include).toBeChecked();
  await page.getByText("Diagnose-Log anzeigen").click();
  await expect(page.locator(".log-preview")).toContainText("[recorder] Kamera fehlt");
  await page.locator(".feedback-card").screenshot({ path: "test-results/feedback-form-log.png" });
  const sendButton = page.getByRole("button", { name: "Senden", exact: true });
  await page.getByRole("textbox", { name: "Beschreibung" }).fill("Der Ton fehlt");
  await sendButton.click();
  await expect.poll(() => received.length).toBe(1);
  expect(received[0].log).toContain("=== OwnScreen Diagnose-Log ===");
  expect(received[0].log).toContain("[recorder] Kamera fehlt");

  await page.getByRole("textbox", { name: "Beschreibung" }).fill("Noch einmal, ohne Log");
  await include.uncheck();
  await sendButton.click();
  await expect.poll(() => received.length).toBe(2);
  expect(received[1].log).toBe("");

  await page.getByRole("radio", { name: "Idee oder Wunsch" }).check();
  await expect(include).toBeHidden();
  await page.locator("#includeLog").evaluate(input => { input.checked = true; }); // even a ticked box sends nothing for ideas
  await page.getByRole("textbox", { name: "Beschreibung" }).fill("Ein dunkles Symbol");
  await sendButton.click();
  await expect.poll(() => received.length).toBe(3);
  expect(received[2].log).toBe("");

  // Switching the language relabels the log, in the preview and in what is sent.
  await page.evaluate(() => window.languageListeners.forEach(listener => listener({ captureDeskLanguage: { newValue: "en" } }, "local")));
  await page.getByRole("radio", { name: "Something doesn’t work" }).check();
  await page.getByRole("checkbox", { name: "Include diagnostic log" }).check();
  await expect(page.locator(".log-preview")).toContainText("Recent events (1):");
  await expect(page.locator(".log-preview")).toContainText("Language: en");
  await page.getByRole("textbox", { name: "Description" }).fill("The sound is missing");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => received.length).toBe(4);
  expect(received[3].log).toContain("Recent events (1):");
  expect(received[3].log).toContain("Language: en");

  // A log cleared in the settings meanwhile is not sent from the open form.
  await page.evaluate(() => localStorage.setItem("settings", JSON.stringify({ diagnosticLog: [] })));
  await page.getByRole("textbox", { name: "Description" }).fill("After clearing");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => received.length).toBe(5);
  expect(received[4].log).not.toContain("Kamera fehlt");
  expect(received[4].log).toContain("No saved errors or warnings.");
});

test("a log cleared while the bot check is still running is not sent", async ({ page }) => {
  const received = await fakeFeedbackService(page, { token: "" });
  await openOptions(page);
  await page.evaluate(() => localStorage.setItem("settings", JSON.stringify({ diagnosticLog: [
    { time: "2026-12-05T08:00:00.000Z", source: "recorder", level: "error", message: "Kamera fehlt" },
  ] })));
  await page.goto("/folder-options/feedback.html?kind=bug");
  await page.getByRole("textbox", { name: "Beschreibung" }).fill("Der Ton fehlt");
  await page.getByRole("button", { name: "Senden", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Wird gesendet …");
  await page.evaluate(() => localStorage.setItem("settings", JSON.stringify({ diagnosticLog: [] })));
  const check = page.frames().find(frame => frame.url().includes("feedback-check"));
  await check.evaluate(() => parent.postMessage({ source: "ownscreen-feedback-check", type: "token", token: "late-token" }, new URLSearchParams(location.hash.slice(1)).get("origin")));
  await expect.poll(() => received.length).toBe(1);
  expect(received[0].token).toBe("late-token");
  expect(received[0].log).not.toContain("Kamera fehlt");
});

test("the two feedback kinds are tiles with an icon, not radio dots in a frame", async ({ page }) => {
  await openOptions(page);
  await page.goto("/folder-options/feedback.html");
  const bug = page.locator(".choice").filter({ hasText: "Etwas funktioniert nicht" });
  const idea = page.locator(".choice").filter({ hasText: "Idee oder Wunsch" });
  for (const tile of [bug, idea]) await expectButtonIcon(tile);
  // The radio stays for keyboard and screen readers, but its dot is not drawn.
  await expect(page.getByRole("radio", { name: "Idee oder Wunsch" })).toBeChecked();
  expect(await page.getByRole("radio", { name: "Idee oder Wunsch" }).evaluate(input => getComputedStyle(input).opacity)).toBe("0");
  // Both tiles are equally wide.
  const [a, b] = [await bug.boundingBox(), await idea.boundingBox()];
  expect(Math.abs(a.width - b.width)).toBeLessThan(1);
  await bug.click();
  await expect(page.getByRole("radio", { name: "Etwas funktioniert nicht" })).toBeChecked();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Idee oder Wunsch" })).toBeChecked();
  await page.locator(".feedback-card fieldset").screenshot({ path: "test-results/feedback-choice.png" });
  // While a message is sending the tiles dim, but the radio dots stay hidden.
  await page.locator(".choice input").evaluateAll(inputs => inputs.forEach(input => { input.disabled = true; }));
  for (const input of await page.locator(".choice input").all()) expect(await input.evaluate(node => getComputedStyle(node).opacity)).toBe("0");
});

test("when sending fails, the form says why and offers the mail app", async ({ page }) => {
  const received = await fakeFeedbackService(page, { status: 429, body: { error: "rate" } });
  await openOptions(page);
  await page.goto("/folder-options/feedback.html");
  await page.getByRole("textbox", { name: "Beschreibung" }).fill("Ein dunkles Symbol");
  await page.getByRole("button", { name: "Senden", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Zu viele Nachrichten in kurzer Zeit. Versuch es in einer Minute noch einmal.");
  const mail = page.getByRole("button", { name: "Mail schreiben" });
  await expect(mail).toBeFocused(); // the way out is next
  await expectButtonIcon(mail);
  await expect(page.getByRole("textbox", { name: "Beschreibung" })).toHaveValue("Ein dunkles Symbol");
  await page.locator(".feedback-card").screenshot({ path: "test-results/feedback-form-failed.png" });
  received.reply = { status: 200, body: { ok: true } };
  await page.getByRole("button", { name: "Senden", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Danke! Deine Nachricht ist angekommen.");
  await expect(mail).toBeHidden(); // the way out is gone once sending works
});

test("the bot check gets the saved language and theme", async ({ page }) => {
  await fakeFeedbackService(page);
  await page.emulateMedia({ colorScheme: "light" });
  await openOptions(page);
  await page.evaluate(() => localStorage.setItem("settings", JSON.stringify({ captureDeskLanguage: "fr", recorderPreferences: { theme: "dark" } })));
  await page.goto("/folder-options/feedback.html");
  await expect(page.locator("#botCheck")).toHaveAttribute("src", /[#&]theme=dark(&|$)/);
  expect(new URLSearchParams(new URL(await page.locator("#botCheck").getAttribute("src")).hash.slice(1)).get("lang")).toBe("fr");
});

// The service worker's side of the sync, answering what each test sets.
async function openSyncOptions(page) {
  await page.addInitScript(() => {
    window.syncCalls = [];
    window.syncAnswers = [];
    window.syncRuntime = { id: "test", onMessage: { addListener() {} }, sendMessage: async message => {
      if (!/SYNC/.test(message.type)) return { ok: true, providers: {} };
      window.syncCalls.push([message.type, ...(message.start ? ["start"] : [])]);
      return { ok: true, ...(message.type === "SYNC_LIBRARY" ? window.syncAnswers.shift() || { on: true, count: 3, remaining: 0, desktop: true } : {}) };
    } };
  });
  await openOptions(page);
  await page.evaluate(() => { chrome.runtime = window.syncRuntime; });
}

test("the desktop app's folder is chosen once, shows its progress and can be synced again or turned off", async ({ page }) => {
  await openSyncOptions(page);
  const name = page.locator("#syncFolderName"), status = page.locator("#syncStatus");
  await expect(name).toHaveText("Nicht eingerichtet.");
  for (const id of ["syncNow", "stopSync", "allowSyncFolder"]) await expect(page.locator("#" + id)).toBeHidden();
  await expectButtonIcon(page.locator("#chooseSyncFolder"));
  // Cancelling the chooser changes nothing.
  await page.evaluate(() => { window.folderToPick = ""; });
  await page.locator("#chooseSyncFolder").click();
  await expect(name).toHaveText("Nicht eingerichtet.");
  await expect(status).toBeEmpty();
  // The parent folder is fine: the app's own folder in it is used.
  await page.evaluate(() => {
    window.folderToPick = "Filme";
    window.syncAnswers = [{ on: true, count: 1, remaining: 2, desktop: false }, { on: true, count: 3, remaining: 0, desktop: false }];
  });
  await page.locator("#chooseSyncFolder").click();
  await expect(name).toHaveText("OwnScreen");
  await expect(status).toHaveText("3 Aufnahmen liegen im gemeinsamen Ordner. Öffne die Aufnahmen in der Desktop-App, damit sie Tags und Sammlungen übernimmt.");
  expect(await page.evaluate(async () => {
    const { getSyncFolder, folderSetting } = await import("/folder-options/folder-handle.js");
    const parent = await (await navigator.storage.getDirectory()).getDirectoryHandle("Filme");
    return [(await getSyncFolder()).name, (await parent.resolve(await getSyncFolder())).join("/"), await folderSetting("readonly", store => store.get("directory")) ?? null, window.syncCalls];
  })).toEqual(["OwnScreen", "OwnScreen", null, [["SYNC_LIBRARY", "start"], ["SYNC_LIBRARY"]]]);
  for (const id of ["syncNow", "stopSync", "chooseSyncFolder"]) await expectButtonIcon(page.locator("#" + id));
  await page.locator("#syncNow").click();
  await expect(status).toHaveText("3 Aufnahmen sind in beiden Apps.");
  await page.evaluate(() => { window.syncAnswers = [{ on: true, count: 3, remaining: 1, error: "Auf dem Laufwerk der Desktop-App ist zu wenig Platz." }]; });
  await page.locator("#syncNow").click();
  await expect(status).toHaveText("Auf dem Laufwerk der Desktop-App ist zu wenig Platz.");
  await expect(status).toHaveAttribute("data-error", "true");
  // Turning it off asks first.
  await page.locator("#stopSync").click();
  await expect(page.locator("#stopSync")).toHaveText("Wirklich ausschalten?");
  expect(await page.evaluate(() => window.syncCalls.at(-1))).toEqual(["SYNC_LIBRARY"]);
  await page.locator("#stopSync").click();
  await expect(name).toHaveText("Nicht eingerichtet.");
  await expect(status).toContainText("Die Dateien liegen weiter im Ordner.");
  expect(await page.evaluate(() => window.syncCalls.at(-1))).toEqual(["STOP_LIBRARY_SYNC"]);
});

test("another folder first ends the sync with the old one, the same folder keeps it", async ({ page }) => {
  await openSyncOptions(page);
  const choose = async folder => {
    await page.evaluate(folder => { window.folderToPick = folder; window.syncCalls = []; }, folder);
    await page.locator("#chooseSyncFolder").click();
    await expect.poll(() => page.evaluate(() => window.syncCalls.at(-1)?.[0])).toBe("SYNC_LIBRARY");
    await expect(page.locator("#syncStatus")).toHaveText("3 Aufnahmen sind in beiden Apps.");
    await expect(page.locator("#chooseSyncFolder")).toBeEnabled();
    return page.evaluate(() => window.syncCalls.map(([type]) => type));
  };
  expect(await choose("OwnScreen")).toEqual(["SYNC_LIBRARY"]);
  expect(await choose("OwnScreen")).toEqual(["SYNC_LIBRARY"]);
  expect(await choose("Archiv")).toEqual(["STOP_LIBRARY_SYNC", "SYNC_LIBRARY"]);
});

test("without access to the shared folder the settings offer to allow it again", async ({ page }) => {
  await openSyncOptions(page);
  await page.evaluate(async () => {
    const { setSyncFolder } = await import("/folder-options/folder-handle.js");
    await setSyncFolder(await (await navigator.storage.getDirectory()).getDirectoryHandle("OwnScreen", { create: true }));
  });
  await page.addInitScript(() => {
    let access = "prompt";
    FileSystemHandle.prototype.queryPermission = async () => access;
    FileSystemHandle.prototype.requestPermission = async () => navigator.userActivation.isActive ? (access = window.answer || "granted") : "denied";
  });
  await openOptions(page);
  await page.evaluate(() => { chrome.runtime = window.syncRuntime; window.answer = "denied"; });
  await expect(page.locator("#syncStatus")).toContainText("pausiert");
  await expect(page.locator("#syncNow")).toBeHidden();
  await page.locator("#allowSyncFolder").click();
  await expect(page.locator("#syncStatus")).toContainText("nicht erteilt");
  await page.evaluate(() => { window.answer = "granted"; });
  await page.locator("#allowSyncFolder").click();
  await expect(page.locator("#syncStatus")).toHaveText("3 Aufnahmen sind in beiden Apps.");
  await expect(page.locator("#allowSyncFolder")).toBeHidden();
});
