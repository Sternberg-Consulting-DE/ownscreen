import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);
test.setTimeout(15000);

async function popup(page, values = {}, { host = false, bar = false, options = false } = {}) {
  await page.route("**/extension-ui/**", async route => {
    const name = new URL(route.request().url()).pathname.replace("/extension-ui/", "");
    if (!/^[a-z0-9/.-]+$/i.test(name) || name.includes("..")) return route.abort();
    const contentType = name.endsWith(".html") ? "text/html" : name.endsWith(".js") ? "application/javascript" : name.endsWith(".css") ? "text/css" : name.endsWith(".svg") ? "image/svg+xml" : "image/png";
    let body = await readFile(new URL(name, extension));
    if (host && name === "controls.html") body = body.toString().replace('<script type="module" src="offscreen.js"></script>', "");
    await route.fulfill({ contentType, body });
  });
  await page.addInitScript(values => {
    let state = { status: "recording", sourceMode: "tab", elapsedMs: 12000, recordingId: "fixture", barVisible: false, targetTabId: 7,
      microphoneAvailable: true, microphoneMuted: false, sourceAudioAvailable: true, sourceAudioMuted: false,
      settings: { source: "tab", microphone: true, systemAudio: true }, ...values };
    const listeners = [], storageListeners = [];
    const savedPreferences = () => JSON.parse(localStorage.getItem("fixtureRecorderPreferences") || "null") || values.recorderPreferences || {};
    window.__setRecorderPreferences = preferences => {
      const oldValue = savedPreferences();
      localStorage.setItem("fixtureRecorderPreferences", JSON.stringify(preferences));
      for (const listener of storageListeners) listener({ recorderPreferences: { oldValue, newValue: preferences } }, "local");
    };
    window.__setCaptureSettings = captureSettings => {
      localStorage.setItem("fixtureCaptureSettings", JSON.stringify(captureSettings));
      for (const listener of storageListeners) listener({ captureSettings: { newValue: captureSettings } }, "local");
    };
    window.__extensionMessages = [];
    window.__permissionRequests = [];
    const cloud = structuredClone(values.cloud || {});
    window.__setCloud = providers => Object.assign(cloud, structuredClone(providers));
    window.__extensionEvent = (message, sender, respond = () => {}) => { for (const listener of listeners) listener(message, sender, respond); };
    window.__setExtensionState = patch => {
      state = { ...state, ...patch };
      for (const listener of listeners) listener({ type: "STATE_CHANGED", state }, { id: "a".repeat(32) }, () => {});
    };
    window.recorderCapture = { regionPreview: () => values.regionPreview || null, selectSource: options => {
      window.__pickerGesture = { active: navigator.userActivation.isActive, options };
      state = { ...state, sourceReady: true };
      return Promise.resolve({ state });
    } };
    window.chrome = {
      // Like Chrome; without them the menu hides tab recording as in Firefox.
      tabCapture: {}, desktopCapture: {},
      runtime: {
        id: "a".repeat(32), getURL: path => `${location.origin}/extension-ui/${path}`, getManifest: () => values.manifest || {},
        onMessage: { addListener: listener => listeners.push(listener) },
        sendMessage: async message => {
          window.__extensionMessages.push(message);
          if (message.type === "INIT_POPUP") {
            // The worker publishes state while initializing the popup, before returning its session.
            window.__setExtensionState({});
          } else if (document.documentElement.dataset.surface === "popup" && message.popupSession !== "fixture-session") {
            return { ok: false, error: "Öffne das Menü erneut über den roten Aufnahmepunkt." };
          }
          if (message.type === "SET_AUDIO_STATE") {
            if (typeof message.microphoneEnabled === "boolean") state.microphoneMuted = !message.microphoneEnabled;
            if (typeof message.sourceAudioEnabled === "boolean") state.sourceAudioMuted = !message.sourceAudioEnabled;
          }
          if (message.type === "SET_MICROPHONE_DEVICE") state.microphoneDeviceId = message.deviceId;
          if (message.type === "SET_CAMERA_STATE") state.cameraEnabled = message.enabled;
          if (message.type === "SET_CAMERA_DEVICE") state.cameraDeviceId = message.deviceId;
          if (message.type === "CLOUD_STATUS") return { ok: true, providers: cloud };
          if (message.type === "CLOUD_CONNECT") {
            if (values.cloudConnectError) return { ok: false, error: values.cloudConnectError };
            if (values.cloudConnectWaits) await new Promise(resolve => { window.__finishCloudConnect = resolve; });
            cloud[message.provider] = { ...cloud[message.provider], connected: true, folder: values.cloudFolderOnConnect || null };
            return { ok: true, providers: cloud };
          }
          if (message.type === "GET_RECORDING") return window.__recordingUrls?.[message.id] ? { ok: true, objectUrl: window.__recordingUrls[message.id] } : { ok: false, error: "Recording not found" };
          if (message.type === "UPLOAD_TO_CLOUD") return { ok: true, item: { itemId: `item-${message.id}`, webUrl: "https://example.test/item" } };
          if (message.type === "CREATE_CLOUD_LINK") return { ok: true, url: "https://example.test/link", item: { itemId: `item-${message.id}`, webUrl: "https://example.test/item" } };
          if (message.type === "CLOUD_SHARING_FEATURES") return { ok: true, features: { account: "business", domain: "firma.de", organization: true, link: { expiry: true, blockDownload: true }, people: { expiry: false, blockDownload: false } } };
          if (message.type === "STOP_RECORDING" && values.stopResult) window.__setExtensionState(values.stopResult);
          if (message.type === "PAUSE_RECORDING" && values.pauseResult) window.__setExtensionState(values.pauseResult);
          if (message.type === "RESUME_RECORDING" && values.resumeResult) window.__setExtensionState(values.resumeResult);
          if (message.type === "CONFIRM_CAPTURE_REGION") window.__setExtensionState({ status: "recording", choosingRegion: false, controlsHidden: true });
          if (message.type === "CANCEL_CAPTURE_REGION") window.__setExtensionState({ status: "idle", choosingRegion: false, controlsHidden: true });
          if (message.type === "GET_AUDIO_DEVICES") return { ok: true, devices: [{ deviceId: "default", label: "Standardmikrofon" }, { deviceId: "usb", label: "USB-Mikrofon" }], cameras: [{ deviceId: "camera-usb", label: "USB-Kamera" }], microphoneDeviceId: state.microphoneDeviceId || "" };
          return { ok: true, popupSafe: true, popupSession: "fixture-session", barSafe: true, state, recordings: window.__libraryRecordings || values.recordings || [] };
        },
      },
      storage: { onChanged: { addListener: listener => storageListeners.push(listener), removeListener: listener => { const index = storageListeners.indexOf(listener); if (index >= 0) storageListeners.splice(index, 1); } }, local: {
        get: async () => ({ captureSettings: JSON.parse(localStorage.getItem("fixtureCaptureSettings") || 'null') || values.captureSettings || { source: "tab", microphone: true, systemAudio: true }, soundDefaultsVersion: 1, recorderPreferences: savedPreferences(), ...JSON.parse(localStorage.getItem("fixtureExtra") || "{}") }),
        set: async data => { const { captureSettings: _settings, recorderPreferences: _preferences, ...extra } = data; localStorage.setItem("fixtureExtra", JSON.stringify({ ...JSON.parse(localStorage.getItem("fixtureExtra") || "{}"), ...extra })); if (data.captureSettings) localStorage.setItem("fixtureCaptureSettings", JSON.stringify(data.captureSettings)); if (data.recorderPreferences) window.__setRecorderPreferences(data.recorderPreferences); },
      } },
      tabs: { getCurrent: async () => ({ id: 5 }) }, commands: { getAll: async () => values.commandShortcuts || [] },
      permissions: { request: async options => { window.__permissionRequests.push(options); return values.permissionGranted !== false; } },
    };
  }, values);
  await page.goto(`/extension-ui/${options ? "options" : bar ? "floatingbar" : host ? "controls" : "popup"}.html`);
  if (options) await expect(page.locator("#saveButton")).toBeEnabled();
  else if (bar) await expect(page.locator("#barTimer")).toHaveText(/\d\d:\d\d/);
  else await expect(page.locator("#statusText")).toHaveText(/Aufnahme|Bereit/);
}

// Recording options sit in the menu's "More options" disclosure; opening it twice keeps it open.
async function openMoreOptions(page) {
  const button = page.locator("#moreOptionsButton");
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  await expect(page.locator("#moreOptions")).toBeVisible();
}

// The source-sound chip only exists for a tab region; the region switch is in More options.
async function chooseTabRegion(page) {
  await page.locator('input[name="source"][value="tab"]').check();
  await openMoreOptions(page);
  await page.locator("#regionCapture").check();
}

test("reopening the popup after a recording loads backups with the initialized session", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: "finished" });
  await expect(page.locator("body")).toHaveCSS("visibility", "visible");
  const requests = await page.evaluate(() => window.__extensionMessages.filter(message => message.type === "GET_RECORDINGS"));
  expect(requests.map(request => request.popupSession)).toEqual(["fixture-session"]);
  await expect(page.locator("#message")).toBeHidden();
});

test("region capture is a setting for window, screen and tab sources", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  for (const source of ["window", "screen", "tab"]) {
    await page.locator(`input[name="source"][value="${source}"]`).check();
    await openMoreOptions(page);
    await expect(page.locator("#regionCaptureSetting")).toBeVisible();
    await expect(page.locator("#regionCapture")).toBeEnabled();
  }
  await page.locator("#regionCapture").check();
  await expect(page.locator("#startButton")).toHaveText("Ausschnitt auswählen");
  await page.locator('input[name="source"][value="camera"]').check();
  await openMoreOptions(page);
  await expect(page.locator("#regionCaptureSetting")).toBeHidden();
});

test("a disabled Start explains on hover that a source must be chosen first", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, settings: { source: "" } });
  await expect(page.locator("#startButton")).toBeDisabled();
  await expect(page.locator("#startButton")).toHaveAttribute("title", "Wähle zuerst eine Aufnahmequelle aus.");
  await page.locator('input[name="source"][value="window"]').check();
  await expect(page.locator("#startButton")).toBeEnabled();
  await expect(page.locator("#startButton")).not.toHaveAttribute("title", /.+/);
});

test("the desktop preview sends source-pixel coordinates and removes its image on confirmation", async ({ page }) => {
  const dataUrl = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="olive"/></svg>');
  await popup(page, { status: "preparing", sourceMode: "window", hostOnly: true, choosingRegion: true,
    regionPreview: { dataUrl, width: 800, height: 600 } }, { host: true });
  await expect(page.locator("#confirmCaptureRegion")).toBeDisabled();
  const preview = await page.locator("#captureRegionStage").boundingBox();
  await page.mouse.move(preview.x + preview.width * .75, preview.y + preview.height * .75);
  await page.mouse.down();
  await page.mouse.move(preview.x + preview.width * .25, preview.y + preview.height * .25);
  await page.mouse.up();
  await expect(page.locator("#captureRegionOutline")).toBeVisible();
  await expect(page.locator("#captureRegionX")).toHaveValue("200");
  await expect(page.locator("#captureRegionY")).toHaveValue("150");
  await expect(page.locator("#captureRegionWidth")).toHaveValue("400");
  await expect(page.locator("#captureRegionHeight")).toHaveValue("300");
  await page.locator("#captureRegionWidth").fill("601");
  await expect(page.locator("#confirmCaptureRegion")).toBeDisabled();
  await page.locator("#captureRegionWidth").fill("400");
  await page.locator("#confirmCaptureRegion").click();
  const confirmed = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "CONFIRM_CAPTURE_REGION"));
  expect(confirmed.region).toEqual({ x: 200, y: 150, width: 400, height: 300, viewportWidth: 800, viewportHeight: 600 });
  await expect(page.locator("#captureRegionPanel")).toBeHidden();
  expect(await page.locator("#captureRegionImage").getAttribute("src")).toBeNull();
});

test("a recording setup message stays above Start inside the 600 px popup", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null });
  await page.evaluate(() => window.__setExtensionState({ error: "Die Aufnahme konnte nicht gestartet werden. Bitte wähle eine andere Quelle." }));
  await expect(page.locator("#message")).toBeVisible();
  const start = await page.locator("#startButton").boundingBox();
  const note = await page.locator("#message").boundingBox();
  expect(note.y + note.height).toBeLessThanOrEqual(start.y);
  expect(start.y + start.height).toBeLessThanOrEqual(600);
  const height = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--popup-height")));
  expect(height).toBeLessThanOrEqual(600);
});

for (const host of [false, true]) {
  test(`the ${host ? "host" : "popup"} setup can scroll from a long error to Start on a small display`, async ({ page }) => {
    const width = host ? 320 : 420;
    await page.setViewportSize({ width, height: 290 });
    await popup(page, { status: "idle", recordingId: null, error: "Quelle nicht verfügbar. ".repeat(100) }, { host });
    await page.locator('input[name="source"][value="tab"]').check();
    await page.mouse.move(160, 180);
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => page.evaluate(() => {
      const button = document.getElementById("startButton").getBoundingClientRect();
      return button.top >= 0 && button.bottom <= innerHeight;
    })).toBe(true);
    await page.locator("#startButton").click();
    expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "START_RECORDING"))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test("a paused window popup exposes the microphone but no system-sound switch that looks like a speaker", async ({ page }) => {
  await popup(page, { status: "paused", sourceMode: "window", settings: { source: "window", microphone: true, systemAudio: true } });
  await expect(page.locator("body")).toHaveCSS("visibility", "visible");
  await expect(page.locator("#liveMicrophone")).toBeEnabled();
  await expect(page.locator("#liveSourceAudio")).toHaveCount(0);
  await expect(page.locator(".active-head [data-icon=volume-2]")).toHaveCount(0);
  await page.locator("#liveMicrophone").uncheck();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "SET_AUDIO_STATE" && message.microphoneEnabled === false))).toBe(true);
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "PAUSE_RECORDING"))).toBe(false);
});

test("sound rows stack with their switches and the device menus and settings pass real capture options", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null });
  await expect(page.locator("#systemAudioControl")).toBeHidden();
  const microphone = await page.locator("#microphoneControl").boundingBox();
  const camera = await page.locator("#cameraControl").boundingBox();
  for (const row of [microphone, camera]) {
    expect(row.height).toBeGreaterThanOrEqual(44);
    expect(row.height).toBeLessThanOrEqual(60);
    expect(Math.abs(row.x - microphone.x)).toBeLessThan(1);
    expect(Math.abs(row.width - microphone.width)).toBeLessThan(1);
  }
  expect(microphone.y + microphone.height).toBeLessThanOrEqual(camera.y);
  // Each row names its device; the picker sits left of the switch.
  await expect(page.locator("#microphoneDeviceName")).toHaveText("Standardmikrofon");
  const picker = await page.locator("#microphoneDeviceButton").boundingBox(), track = await page.locator("#microphoneControl .sw").boundingBox();
  expect(picker.x + picker.width).toBeLessThanOrEqual(track.x);
  await page.locator("#cameraDeviceButton").click();
  await page.locator("#cameraDevice").selectOption("camera-usb");
  await page.locator("#microphoneDeviceButton").click();
  await expect(page.locator("#cameraDeviceMenu")).toBeHidden();
  await page.locator("#microphoneDevice").selectOption("usb");
  await page.locator("#microphoneDeviceButton").click();
  await openMoreOptions(page);
  await page.locator("#resolution").selectOption("720");
  await page.locator("#recordingFormat").selectOption("webm");
  await page.locator("#controlBar").uncheck();
  await page.getByRole("radio", { name: "Im Browser" }).check();
  await page.locator('input[name="source"][value="tab"]').check();
  await expect(page.locator("#startButton")).toHaveText("Aufnahme starten");
  const start = await page.locator("#startButton").boundingBox();
  expect(start.y).toBeGreaterThanOrEqual(camera.y + camera.height);
  expect(start.height).toBeGreaterThanOrEqual(44);
  expect(start.y + start.height).toBeLessThanOrEqual(600);
  expect(await page.locator(".controller").evaluate(element => element.getBoundingClientRect().width)).toBe(420);
  await page.screenshot({ path: "test-results/compact-menu-popup.png" });
  await page.locator("#startButton").click();
  const started = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "START_RECORDING"));
  expect(started.options).toMatchObject({ microphoneDeviceId: "usb", cameraDeviceId: "camera-usb", resolution: 720, saveDestination: "local", format: "webm", controlBar: false });
});

test("microphone, source sound and camera show crossed-out icons only while off in both themes", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null });
  await chooseTabRegion(page);
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const [name, control, icon] of [["Mikrofon", "#microphoneControl", "mic-off"], ["Ton der Quelle", "#systemAudioControl", "volume-x"], ["Kamera", "#cameraControl", "video-off"]]) {
      const toggle = page.getByRole("switch", { name, exact: true });
      const offIcon = page.locator(control + " .when-off"), onIcon = page.locator(control + " .when-on");
      await toggle.uncheck();
      await expect(offIcon).toBeVisible();
      expect(await offIcon.evaluate(element => getComputedStyle(element).maskImage || getComputedStyle(element).webkitMaskImage)).toContain(`icons/${icon}.svg`);
      await expect(onIcon).toBeHidden();
      await toggle.check();
      await expect(onIcon).toBeVisible();
      await expect(offIcon).toBeHidden();
    }
  }
});

test("Control Bar stays optional across reopen", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await expect(page.locator("#microphone")).toBeChecked();
  await openMoreOptions(page);
  await expect(page.locator("#controlBar")).toBeChecked();
  await page.locator("#controlBar").uncheck();
  await page.reload();
  await openMoreOptions(page);
  await expect(page.locator("#controlBar")).not.toBeChecked();
  await page.locator("#controlBar").check();
  await page.reload();
  await openMoreOptions(page);
  await expect(page.locator("#controlBar")).toBeChecked();
});

test("the source-sound switch only appears for a tab region, where Chrome asks nothing", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  for (const source of ["tab", "window", "screen"]) {
    await page.locator(`input[name="source"][value="${source}"]`).check();
    await expect(page.locator("#systemAudioControl")).toBeHidden();
  }
  await chooseTabRegion(page);
  await expect(page.locator("#systemAudioControl")).toBeVisible();
  await expect(page.locator("#systemAudio")).toBeChecked();
});

test("the headphone hint sits below the sound chips while microphone and source sound are both on", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await page.locator('input[name="source"][value="screen"]').check();
  await expect(page.locator("#echoHint")).toBeVisible();
  await expect(page.locator("#echoHint")).toContainText("Kopfhörern");
  const chips = await page.locator("#microphoneControl").boundingBox(), hint = await page.locator("#echoHint").boundingBox();
  expect(hint.y).toBeGreaterThan(chips.y + chips.height);
  await page.locator("#microphone").uncheck();
  await expect(page.locator("#echoHint")).toBeHidden();
});

test("a switched-off tab-region sound stays off after recording another source", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await chooseTabRegion(page);
  await page.locator("#systemAudio").uncheck();
  await page.locator('input[name="source"][value="screen"]').check();
  // The hidden switch cannot be flipped through its label for other sources.
  await expect(page.locator("#systemAudio")).toBeDisabled();
  await page.locator("#startButton").click();
  const started = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "START_RECORDING"));
  expect(started.options).toMatchObject({ source: "screen", systemAudio: true, tabRegionAudio: false });
});

test("switching the microphone on from the reminder leaves the tab-region sound alone", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await chooseTabRegion(page);
  await page.locator("#systemAudio").uncheck();
  await page.locator('input[name="source"][value="screen"]').check();
  await page.locator("#microphone").uncheck();
  await page.locator("#startButton").click();
  await page.locator("#enableMicrophoneButton").click();
  const started = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "START_RECORDING"));
  expect(started.options).toMatchObject({ microphone: true, tabRegionAudio: false });
});

test("a tab-region sound saved as off before the update stays off", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("fixtureCaptureSettings", JSON.stringify({ source: "tab", regionCapture: true, microphone: true, systemAudio: false })));
  await popup(page, { status: "idle", recordingId: null });
  await chooseTabRegion(page);
  await expect(page.locator("#systemAudio")).not.toBeChecked();
});

test("with the microphone off, the missing-sound message calls the video silent", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await page.goto("/extension-ui/audio-warning.html?token=t&missing=source&source=screen&microphoneOff=1");
  await expect(page.locator("#warningTitle")).toHaveText("Achtung: Es wird gar kein Ton aufgenommen");
  await expect(page.locator("#warningText")).toContainText("Mikrofon ist ausgeschaltet");
  await expect(page.locator("#dontShowAgain")).toBeHidden();
});

test("the audio-only explanation says why Chrome's dialog comes and sends one answer with its opt-out", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await page.goto("/extension-ui/audio-only-info.html?token=t");
  await expect(page.locator("#infoTitle")).toHaveText("Warum Chrome gleich nach dem Teilen fragt");
  await expect(page.locator("#infoSteps li")).toHaveCount(2);
  await expect(page.locator("#infoTip")).toContainText("OwnScreen-Symbol");
  await expect(page.locator("#continueButton")).toBeFocused();
  await page.locator("#dontShowAgain").check();
  await page.locator("#continueButton").click();
  const answers = await page.evaluate(() => window.__extensionMessages.filter(message => message.type === "AUDIO_ONLY_INFO_CHOICE"));
  expect(answers).toEqual([expect.objectContaining({ token: "t", choice: "continue", dontShowAgain: true })]);
  await expect(page.locator("#cancelButton")).toBeDisabled();
});

test("audio only on a meeting tab promises no Chrome dialog; elsewhere it still explains the dialog", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, targetUrl: "https://meet.google.com/abc-defg-hij" });
  await page.locator('input[name="source"][value="audio"]').check();
  await expect(page.locator("#sourceHint")).toHaveText("Der Ton dieses Besprechungs-Tabs wird direkt aufgenommen, ohne Chrome-Dialog.");
  await expect(page.locator("#sourceHint")).toBeVisible();
  await page.evaluate(() => window.__setExtensionState({ status: "idle", recordingId: null, targetUrl: "https://example.test/" }));
  await page.locator('input[name="source"][value="screen"]').check();
  await page.locator('input[name="source"][value="audio"]').check();
  await expect(page.locator("#sourceHint")).toContainText("Für Besprechungen");
  await expect(page.locator("#sourceHint")).toBeVisible();
  // Other sources keep the slim menu without the hint.
  await page.locator('input[name="source"][value="screen"]').check();
  await expect(page.locator("#sourceHint")).toBeHidden();
});

test("a refused audio-only answer is shown in the window, which stays usable", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await page.goto("/extension-ui/audio-only-info.html?token=t");
  await page.evaluate(() => { chrome.runtime.sendMessage = async () => ({ ok: false, error: "Beende zuerst die laufende Aufnahme." }); });
  await page.locator("#continueButton").click();
  await expect(page.getByRole("alert")).toHaveText("Beende zuerst die laufende Aufnahme.");
  await expect(page.locator("#continueButton")).toBeEnabled();
});

test("the options page switches the audio-only explanation back on", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("fixtureExtra", JSON.stringify({ audioOnlyInfo: false })));
  await popup(page, {}, { options: true });
  await expect(page.locator("#audioOnlyInfo")).not.toBeChecked();
  await page.locator("#audioOnlyInfo").check();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fixtureExtra")).audioOnlyInfo)).toBe(true);
  await expect(page.locator("#saveStatus")).not.toHaveText("Noch nicht gespeichert.");
});

test("the options page saves the missing-sound switch at once, outside the form", async ({ page }) => {
  await popup(page, {}, { options: true });
  await page.locator("#sourceAudioWarning").uncheck();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fixtureCaptureSettings") || "{}").sourceAudioWarning)).toBe(false);
  await expect(page.locator("#saveStatus")).not.toHaveText("Noch nicht gespeichert.");
});

test("the missing-sound switch never hides that other options still need saving", async ({ page }) => {
  await popup(page, {}, { options: true });
  await page.locator("#countdown").selectOption("10");
  await expect(page.locator("#saveStatus")).toHaveText("Noch nicht gespeichert.");
  await page.locator("#sourceAudioWarning").uncheck();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fixtureCaptureSettings") || "{}").sourceAudioWarning)).toBe(false);
  await expect(page.locator("#saveStatus")).toHaveText("Noch nicht gespeichert.");
});

test("an opt-out made during a recording survives opening the menu and starting the next one", async ({ page }) => {
  // The running recording's settings were taken before "Nicht mehr anzeigen".
  await page.addInitScript(() => localStorage.setItem("fixtureCaptureSettings", JSON.stringify({ source: "screen", microphone: true, sourceAudioWarning: false })));
  await popup(page, { status: "recording", sourceMode: "screen", settings: { source: "screen", microphone: true, systemAudio: true, sourceAudioWarning: true } });
  await page.evaluate(() => window.__setExtensionState({ status: "idle", recordingId: null }));
  await page.locator('input[name="source"][value="screen"]').check();
  await page.locator("#startButton").click();
  const started = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "START_RECORDING"));
  expect(started.options.sourceAudioWarning).toBe(false);
});

test("the missing-sound message offers \"don't show again\" only where it can be switched off", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  for (const [query, offered] of [["missing=source&source=screen&optional=1", true], ["missing=microphone&source=screen", false], ["missing=source,microphone&source=screen&silent=1", false]]) {
    await page.goto(`/extension-ui/audio-warning.html?token=t&${query}`);
    await expect(page.locator("#dontShowAgain")).toBeVisible({ visible: offered });
  }
});

test("an opt-out made elsewhere is not undone by saving the options page", async ({ page }) => {
  await popup(page, {}, { options: true });
  await expect(page.locator("#sourceAudioWarning")).toBeChecked();
  await page.evaluate(() => window.__setCaptureSettings({ source: "tab", sourceAudioWarning: false }));
  await expect(page.locator("#sourceAudioWarning")).not.toBeChecked();
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fixtureCaptureSettings")).sourceAudioWarning)).toBe(false);
});

test("a recording without microphone only asks about the microphone, never the source sound", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, settings: { source: "screen", microphone: false, systemAudio: false } });
  await page.locator('input[name="source"][value="screen"]').check();
  await page.locator("#microphone").uncheck();
  await page.locator("#startButton").click();
  await expect(page.locator("#microphoneReminderTitle")).toHaveText("Ohne Mikrofon aufnehmen?");
  await page.locator("#continueMicrophoneButton").click();
  const started = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "START_RECORDING"));
  expect(started.options).toMatchObject({ microphone: false, systemAudio: true });
});

test("a tab recording keeps its menu visible and can switch microphones", async ({ page }) => {
  await popup(page);
  await expect(page.locator("body")).toHaveCSS("visibility", "visible");
  await page.locator("#liveMicrophoneDevice").selectOption("usb");
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "SET_MICROPHONE_DEVICE" && message.deviceId === "usb"))).toBe(true);
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "PAUSE_RECORDING"))).toBe(false);
});

test("the persistent setup opens the standard chooser directly from a trusted click", async ({ page }) => {
  await popup(page, { status: "idle", hostOnly: true, captureSetup: true, pendingCaptureOptions: { source: "window", microphone: true, systemAudio: true, microphoneDeviceId: "usb" } }, { host: true });
  await expect(page.locator("body")).toHaveCSS("visibility", "visible");
  await expect(page.locator("#startButton")).toBeEnabled();
  await page.locator("#startButton").click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "START_PREPARED_RECORDING"))).toBe(true);
  const gesture = await page.evaluate(() => window.__pickerGesture);
  expect(gesture.active).toBe(true);
  expect(gesture.options.source).toBe("window");
  expect(gesture.options.microphoneDeviceId).toBe("usb");
});

test("the popup keeps control-bar and microphone actions reachable with long warnings on a short display", async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 290 });
  await popup(page, { sourceMode: "tab", barVisible: true, warning: "Eine lange Statusmeldung zur Quelle. ".repeat(15) });
  await expect(page.locator("#controlBarButton")).toBeVisible();
  await page.locator("#liveMicrophone").uncheck();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(460);
});

test("the control bar is an icon next to the microphone that shows or hides the bar", async ({ page }) => {
  await popup(page, { barVisible: true });
  const button = page.locator("#controlBarButton");
  await expect(page.locator("#showControlBarButton")).toHaveCount(0);
  await expect(page.locator(".active-head #controlBarButton")).toBeVisible();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(button).toHaveAttribute("aria-label", "Steuerleiste ausblenden");
  await button.click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "HIDE_FLOATING_BAR"))).toBe(true);
  await page.evaluate(() => window.__setExtensionState({ barVisible: false }));
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await expect(button).toHaveAttribute("aria-label", "Steuerleiste anzeigen");
  await button.click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "SHOW_FLOATING_BAR"))).toBe(true);
});

test("a running recording shows no summary or hint text under the timer", async ({ page }) => {
  await popup(page);
  await expect(page.locator("#timer")).toBeVisible();
  await expect(page.locator("#captureSummary")).toBeHidden();
  await expect(page.locator("#activeHint")).toBeHidden();
  await page.evaluate(() => window.__setExtensionState({ status: "paused" }));
  await expect(page.locator("#activeHint")).toBeHidden();
});

test("the trash button discards the recording only after a second click", async ({ page }) => {
  await popup(page);
  const discard = page.locator("#discardButton");
  await expect(discard).toBeVisible();
  await discard.click();
  await expect(discard).toHaveAttribute("data-armed", "true");
  await expect(discard).toHaveAttribute("aria-label", "Aufnahme wirklich verwerfen?");
  await expect(page.locator("#pauseButton")).toBeHidden();
  await expect(page.locator("#stopButton")).toBeHidden();
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "DISCARD_RECORDING"))).toBe(false);
  await discard.click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "DISCARD_RECORDING"))).toBe(true);
  await expect(discard.locator("[data-icon=trash-2]")).toHaveCount(1);
});

test("the camera switch hides the camera bubble while recording, and is off without a camera", async ({ page }) => {
  await popup(page, { cameraAvailable: true, cameraEnabled: true });
  const camera = page.locator(".active-head #liveCamera");
  await expect(camera).toBeChecked();
  await camera.uncheck();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "SET_CAMERA_STATE" && message.enabled === false))).toBe(true);
  await page.evaluate(() => window.__setExtensionState({ cameraAvailable: false }));
  await expect(camera).toBeDisabled();
  await expect(camera).not.toBeChecked();
});

test("the camera is chosen from a dropdown next to the camera icon", async ({ page }) => {
  await popup(page, { cameraAvailable: true, cameraEnabled: true });
  const select = page.locator(".active-head #liveCameraDevice");
  await expect(select).toBeEnabled();
  await select.focus();
  await expect(select.locator("option[value=camera-usb]")).toHaveCount(1);
  await select.selectOption("camera-usb");
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "SET_CAMERA_DEVICE" && message.deviceId === "camera-usb"))).toBe(true);
  await page.evaluate(() => window.__setExtensionState({ cameraAvailable: false }));
  await expect(select).toBeDisabled();
});

test("the microphone is chosen from a dropdown next to the microphone icon", async ({ page }) => {
  await popup(page);
  const select = page.locator(".active-head #liveMicrophoneDevice");
  await expect(select).toBeAttached();
  await expect(page.locator("#liveDeviceField")).toHaveCount(0);
  await select.selectOption("usb");
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "SET_MICROPHONE_DEVICE" && message.deviceId === "usb"))).toBe(true);
});

test("the control bar icon is not offered before recording starts", async ({ page }) => {
  await popup(page, { status: "preparing" });
  await expect(page.locator("#controlBarButton")).toBeHidden();
});

test("unavailable source audio is secondary information and does not block the microphone or stop action", async ({ page }) => {
  await popup(page, { sourceAudioAvailable: false, warning: "Für diese Quelle stellt Chrome keinen Quellton bereit. Die Mikrofoneinstellung gilt unabhängig davon." });
  await expect(page.locator("#activeMessage")).toBeHidden();
  await expect(page.locator("#liveMicrophone")).toBeEnabled();
  await expect(page.locator("#stopButton")).toBeEnabled();
});

test("the recording menu is visible during a full-screen recording", async ({ page }) => {
  await popup(page, { sourceMode: "screen", settings: { source: "screen", microphone: true } });
  await expect(page.locator("body")).toHaveCSS("visibility", "visible");
  await expect(page.locator("#activePanel")).toBeVisible();
  await expect(page.locator("#timer")).toBeVisible();
  await expect(page.locator("#pauseButton")).toBeVisible();
  await expect(page.locator("#stopButton")).toBeVisible();
});

test("screen setup explains how to end Chrome sharing and shows the assigned shortcut", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 430 });
  await popup(page, { status: "idle", recordingId: null, commandShortcuts: [{ name: "stop-recording", shortcut: "⌘⇧8" }] });
  await page.locator('input[name="source"][value="screen"]').check();
  await expect(page.locator("#actionHint")).toContainText("Warte auf REC.");
  await expect(page.locator("#actionHint")).toContainText("⌘⇧8");
  await page.locator('input[name="source"][value="tab"]').check();
  await expect(page.locator("#actionHint")).toBeHidden();
});

test("ending a paused screen recording opens local recordings and displays the saving result", async ({ page }) => {
  const result = { id: "fixture", message: "Im Aufnahmeordner gespeichert: Besprechung.webm" };
  await page.setViewportSize({ width: 420, height: 440 });
  await popup(page, {
    status: "paused", sourceMode: "screen", popupHidden: false, warning: "Frühere Warnung",
    stopResult: { status: "idle", lastRecordingResult: result },
    recordings: [{ id: "fixture", name: "Besprechung", kind: "video", status: "finished", bytes: 5000 },
      { id: "previous", name: "Ältere Aufnahme", kind: "video", status: "interrupted", bytes: 1200 }],
  });
  await page.getByRole("button", { name: "Beenden und speichern" }).click();
  await expect(page.getByRole("heading", { name: "Browser-Aufnahmen" })).toBeVisible();
  await expect(page.locator("#libraryRecordingResult")).toHaveText(result.message);
  await expect(page.locator(".recording-row").filter({ hasText: "Ältere Aufnahme" })).toContainText("Unterbrochen");
  await page.getByRole("button", { name: "Zurück zur Aufnahme" }).click();
  await expect(page.locator("#lastRecordingMessage")).toHaveText(result.message);
  await expect(page.getByRole("button", { name: "Letzte Aufnahme öffnen" })).toBeVisible();
  await page.getByRole("button", { name: "Letzte Aufnahme öffnen" }).click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "OPEN_EDITOR" && message.id === "fixture"))).toBe(true);
  await page.getByRole("button", { name: "Browser-Aufnahmen anzeigen" }).click();
  await expect(page.getByRole("heading", { name: "Browser-Aufnahmen" })).toBeVisible();
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "OPEN_LIBRARY"))).toBe(false);
});

test("a folder error keeps the direct link to the recorded video visible", async ({ page }) => {
  const message = "Speichern im Ordner fehlgeschlagen.";
  await popup(page, { status: "idle", recordingId: "fixture",
    lastRecordingResult: { id: "fixture", message: "Video als Browser-Backup gespeichert." },
    folderSaveError: { recordingId: "fixture", message } });
  await expect(page.locator("#message")).toHaveText(message);
  await expect(page.locator("#lastRecordingMessage")).toBeHidden();
  await expect(page.getByRole("button", { name: "Letzte Aufnahme öffnen" })).toBeVisible();
});

test("the control bar is a plain dark pill with sound buttons and no More panel", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await popup(page, { barVisible: true, microphoneAvailable: false, settings: { microphone: false, source: "tab" } }, { bar: true });
  await expect(page.locator("body")).toHaveCSS("visibility", "visible");
  const pill = await page.locator(".cbar").boundingBox();
  expect(pill.width).toBeLessThanOrEqual(740);
  expect(pill.height).toBeLessThanOrEqual(56);
  await expect(page.locator(".cbar")).toHaveCSS("background-color", "rgb(31, 35, 41)");
  await expect(page.locator("#barStopButton")).toBeVisible();
  await expect(page.locator("#barMicrophoneButton")).toBeEnabled();
  await expect(page.locator("#barMicrophoneButton")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#barMicrophoneButton .when-off")).toBeVisible();
  await expect(page.locator("#barSourceAudioButton")).toBeVisible();
  await expect(page.locator("#barDetailsButton, #barDetails, #barOverflow, #pinBarButton")).toHaveCount(0);
  await page.screenshot({ path: "test-results/control-bar.png" });
});

// The page around the bar reports the room it has, as bar-host.js does.
const setRoom = (page, width, height = 600) => page.evaluate(([width, height]) => window.postMessage({ type: "room", width, height }, "*"), [width, height]);
test("on a narrow page the drawing tools are left out so Stop, fold and close stay on screen", async ({ page }) => {
  await page.setViewportSize({ width: 500, height: 600 });
  await popup(page, { barVisible: true }, { bar: true });
  await setRoom(page, 500);
  await expect(page.locator("body")).toHaveAttribute("data-compact", "");
  expect((await page.locator("main").boundingBox()).width).toBeLessThanOrEqual(500);
  for (const selector of ["#barStopButton", "#barCollapseButton", "#hideBarButton"]) {
    const box = await page.locator(selector).boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(500);
  }
  await expect(page.locator('[data-tool="pen"]')).toBeHidden();
  await expect(page.locator("#barMicrophoneButton")).toBeVisible();
  await page.screenshot({ path: "test-results/control-bar-compact.png" });
});

test("on a 320 px page pause, stop and the sound buttons stay, and the tools return when there is room", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await popup(page, { barVisible: true }, { bar: true });
  await setRoom(page, 320);
  for (const selector of ["#barPauseButton", "#barStopButton", "#barMicrophoneButton", "#barSourceAudioButton", "#barCollapseButton", "#hideBarButton"]) {
    await expect(page.locator(selector)).toBeVisible();
    const box = await page.locator(selector).boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  await expect(page.locator('[data-tool="pen"]')).toBeHidden();
  await page.screenshot({ path: "test-results/control-bar-320.png" });
  await page.evaluate(() => window.__setExtensionState({ storageWarning: "Der Speicher ist fast voll. Lade die Aufnahme bald herunter, damit nichts verloren geht, und schließe andere Tabs." }));
  await expect(page.locator("#barStorageWarning")).toBeVisible();
  expect((await page.locator("main").boundingBox()).width).toBeLessThanOrEqual(320);
  const close = await page.locator("#hideBarButton").boundingBox();
  expect(close.x + close.width).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 900, height: 600 });
  await setRoom(page, 900);
  await expect(page.locator('[data-tool="pen"]')).toBeVisible();
  await expect(page.locator("#barMicrophoneButton")).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-compact", "");
});

test("on a very short page warnings and colour row scroll so Stop stays on screen", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 320 });
  await popup(page, { barVisible: true, microphoneAvailable: false, settings: { microphone: false, source: "tab" } }, { bar: true });
  await setRoom(page, 800, 320);
  await page.evaluate(() => window.__setExtensionState({ storageWarning: "Der Speicher ist fast voll. Lade die Aufnahme bald herunter, damit nichts verloren geht." }));
  await page.getByRole("button", { name: "Stift" }).click();
  await expect(page.locator("#barColors")).toBeVisible();
  await expect.poll(async () => (await page.locator("main").boundingBox()).height).toBeLessThanOrEqual(320);
  for (const selector of ["#barStopButton", "#barCollapseButton"]) {
    const box = await page.locator(selector).boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(320);
  }
});

test("a focused drawing tool that is left out on a narrow screen hands the focus to the fold button", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await popup(page, { barVisible: true }, { bar: true });
  await page.locator('[data-tool="pen"]').focus();
  await setRoom(page, 500);
  await expect(page.locator('[data-tool="pen"]')).toBeHidden();
  await expect(page.locator("#barCollapseButton")).toBeFocused();
});

test("the control bar folds to grip, timer, Pause, Stop and chevron and remembers it", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 400 });
  await popup(page, { barVisible: true }, { bar: true });
  await expect(page.locator("#barCollapseButton")).toHaveAttribute("aria-expanded", "true");
  await page.locator("#barCollapseButton").click();
  await expect(page.locator("#barCollapseButton")).toHaveAttribute("aria-expanded", "false");
  for (const selector of ["#barMicrophoneButton", '[data-tool="pen"]']) await expect(page.locator(selector)).toBeHidden();
  await expect(page.locator("#barTimer")).toBeVisible();
  expect((await page.locator(".cbar").boundingBox()).width).toBeLessThan(240);
  for (const selector of ["#barPauseButton", "#barStopButton", "#hideBarButton"]) await expect(page.locator(selector)).toBeVisible();
  await expect(page.locator("#barResumeButton")).toBeHidden();
  await page.locator(".cbar").screenshot({ path: "test-results/control-bar-folded.png" });
  // Paused, the folded bar offers Resume in the same place.
  await page.evaluate(() => window.__setExtensionState({ status: "paused" }));
  await expect(page.locator("#barResumeButton")).toBeVisible();
  await expect(page.locator("#barPauseButton")).toBeHidden();
  await page.reload();
  await expect(page.locator("#barCollapseButton")).toHaveAttribute("aria-expanded", "false");
  await page.locator("#barCollapseButton").click();
  await expect(page.locator("#barMicrophoneButton")).toBeVisible();
});

test("folded on a very narrow page, Stop is left out so the chevron and close stay on screen", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 400 });
  await popup(page, { barVisible: true }, { bar: true });
  await setRoom(page, 150, 400);
  await page.locator("#barCollapseButton").click();
  await expect(page.locator("#barStopButton")).toBeHidden();
  for (const selector of ["#barCollapseButton", "#hideBarButton"]) await expect(page.locator(selector)).toBeVisible();
  await setRoom(page, 900, 400);
  await expect(page.locator("#barStopButton")).toBeVisible();
});

// A sound-only recording draws nothing, so its bar is small: a live level
// meter, Pause and Stop. Stop asks for the recording's name first.
const audioBar = { barVisible: true, sourceMode: "tab", pauseResult: { status: "paused" }, resumeResult: { status: "recording" }, name: "Besprechung 02.12.2026", settings: { source: "tab", audioOnly: true, microphone: true, systemAudio: true } };
test("an audio-only recording shows a small bar with a level meter, Pause and Stop only", async ({ page }) => {
  await popup(page, audioBar, { bar: true });
  await expect(page.locator("body")).toHaveCSS("visibility", "visible");
  await expect(page.locator("#barLevel")).toBeVisible();
  await expect(page.locator("#barPauseButton")).toBeVisible();
  await expect(page.locator("#barStopButton")).toBeVisible();
  for (const id of ["#barMicrophoneButton", "#barSourceAudioButton", "#barAnnotationTools", "#barCollapseButton"])
    await expect(page.locator(id)).toBeHidden();
  const bar = await page.locator(".cbar").boundingBox();
  expect(bar.width).toBeLessThanOrEqual(260);
  // Levels from the recorder move the meter; foreign senders are ignored.
  const recorder = { id: "a".repeat(32), url: `${page.url().replace(/floatingbar\.html.*/, "")}offscreen.html` };
  await page.evaluate(sender => window.__extensionEvent({ type: "AUDIO_LEVEL", level: 0.8 }, sender), recorder);
  await expect(page.locator("#barLevel")).toHaveAttribute("data-active", "true");
  await expect.poll(() => page.locator("#barLevel i:nth-child(3)").evaluate(bar => bar.getBoundingClientRect().height)).toBeGreaterThan(18);
  await page.evaluate(() => window.__extensionEvent({ type: "AUDIO_LEVEL", level: 0 }, { id: "a".repeat(32), url: "https://evil.test/" }));
  await expect(page.locator("#barLevel")).toHaveAttribute("data-active", "true");
  await page.screenshot({ path: "test-results/audio-bar.png" });
});
test("a video recording keeps the full bar without the level meter", async ({ page }) => {
  await popup(page, { barVisible: true }, { bar: true });
  await expect(page.locator("#barLevel")).toBeHidden();
  await expect(page.locator("#barMicrophoneButton")).toBeVisible();
});
test("Stop on the audio bar pauses and asks for a name, then saves under that name", async ({ page }) => {
  await popup(page, audioBar, { bar: true });
  await page.locator("#barStopButton").click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.map(message => message.type))).toContain("PAUSE_RECORDING");
  const name = page.locator("#barNameInput");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("Besprechung 02.12.2026");
  await name.fill("Kundentermin Müller");
  await page.screenshot({ path: "test-results/audio-bar-name.png" });
  await name.press("Enter");
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.find(message => message.type === "STOP_RECORDING")?.name)).toBe("Kundentermin Müller");
});
test("closing the name question resumes the audio recording without stopping", async ({ page }) => {
  await popup(page, audioBar, { bar: true });
  await page.locator("#barStopButton").click();
  await page.locator("#barNameInput").press("Escape");
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.map(message => message.type))).toContain("RESUME_RECORDING");
  await expect(page.locator("#barNameForm")).toBeHidden();
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "STOP_RECORDING"))).toBe(false);
});

test("the close button above the bar hides it", async ({ page }) => {
  await popup(page, { barVisible: true }, { bar: true });
  await page.locator("#hideBarButton").click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "HIDE_FLOATING_BAR"))).toBe(true);
});

test("a drawing tool shows the colour row, colours apply to it and Esc returns to the pointer", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 400 });
  await popup(page, { barVisible: true }, { bar: true });
  const annotations = () => page.evaluate(() => window.__extensionMessages.filter(message => message.type === "SET_RECORDING_ANNOTATION"));
  await expect(page.locator('[data-tool="none"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#barColors")).toBeHidden();
  await page.getByRole("button", { name: "Stift" }).click();
  await expect(page.locator('[data-tool="pen"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#barColors")).toBeVisible();
  await expect.poll(async () => (await annotations()).at(-1)).toMatchObject({ mode: "pen", color: "#ff4d5e" });
  await page.getByRole("button", { name: "Blau" }).click();
  await expect.poll(async () => (await annotations()).at(-1)).toMatchObject({ mode: "pen", color: "#4d8bff" });
  await expect(page.getByRole("button", { name: "Blau" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Rahmen" }).click();
  await expect.poll(async () => (await annotations()).at(-1)).toMatchObject({ mode: "rectangle", color: "#4d8bff" });
  await page.screenshot({ path: "test-results/control-bar-drawing.png" });
  await page.getByRole("button", { name: "Letzte Markierung rückgängig machen" }).click();
  await expect.poll(async () => (await annotations()).at(-1)).toMatchObject({ action: "undo" });
  await page.getByRole("button", { name: "Alle Markierungen löschen" }).click();
  await expect.poll(async () => (await annotations()).at(-1)).toMatchObject({ action: "clear" });
  await page.getByRole("button", { name: "Maus hervorheben" }).click();
  await expect(page.locator("#barCursorHighlight")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await annotations()).at(-1)).toMatchObject({ cursorHighlight: true });
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-tool="none"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#barColors")).toBeHidden();
  await expect.poll(async () => (await annotations()).at(-1)).toMatchObject({ mode: "none" });
});

test("a camera recording cannot draw on the tab", async ({ page }) => {
  await popup(page, { barVisible: true, sourceMode: "camera", settings: { source: "camera", camera: true, microphone: true } }, { bar: true });
  await expect(page.getByRole("button", { name: "Stift" })).toBeDisabled();
  await expect(page.locator("#barClearAnnotations")).toBeDisabled();
  await expect(page.locator("#barCursorHighlight")).toBeDisabled();
});

test("all screenshot shortcuts send capture options and fit the smaller popup", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 430 });
  await popup(page, { status: "idle", recordingId: null });
  await page.locator("#screenshotTab").click();
  await expect(page.locator("#screenshotButton")).toBeHidden();
  const body = await page.locator("#screenshotPanel").boundingBox();
  expect(body.y + body.height).toBeLessThanOrEqual(430);
  // Without a companion server screenshots are always kept in the browser.
  await expect(page.locator("#screenshotSave")).toBeHidden();
  const buttons = [
    ['[data-capture="visible"]', { mode: "visible" }],
    ['[data-capture="fullpage"]', { mode: "fullpage" }],
    ['[data-capture="region"]', { mode: "region" }],
    ['#delayedScreenshotButton', { mode: "visible", delaySeconds: 3 }],
    ['#displayScreenshotButton', { mode: "screen" }],
    ['#extractTextButton', { mode: "visible", extractText: true }],
  ];
  let count = 0;
  for (const [selector, options] of buttons) {
    await page.locator(selector).click();
    await expect.poll(() => page.evaluate(() => window.__extensionMessages.filter(message => message.type === "CAPTURE_SCREENSHOT").length)).toBe(++count);
    const message = await page.evaluate(() => window.__extensionMessages.filter(message => message.type === "CAPTURE_SCREENSHOT").at(-1));
    expect(message.options).toMatchObject({ ...options, saveDestination: "local" });
    await expect(page.locator(selector)).toBeEnabled();
  }
  await page.locator("#importImageButton").click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "OPEN_IMAGE_WORKSPACE"))).toBe(true);
  await page.screenshot({ path: "test-results/compact-screenshot-popup.png" });
});

test("microphone-off reminder requires a choice and can enable the microphone", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await page.locator('input[name="source"][value="tab"]').check();
  await page.locator("#microphone").uncheck();
  await page.locator("#startButton").click();
  await expect(page.locator("#microphoneReminderPanel")).toBeVisible();
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "START_RECORDING"))).toBe(false);
  await page.locator("#cancelMicrophoneButton").click();
  await expect(page.locator("#startButton")).toBeVisible();
  await page.locator("#startButton").click();
  await page.locator("#enableMicrophoneButton").click();
  const started = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "START_RECORDING"));
  expect(started.options.microphone).toBe(true);
});

test("Settings preserve countdown, auto-stop and custom-tab settings through reopen", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await page.locator('input[name="source"][value="tab"]').check();
  await openMoreOptions(page);
  await page.locator("#regionCapture").check();
  await page.locator("#microphoneReminder").uncheck();
  await page.locator("#sourceAudioWarning").uncheck();
  await page.locator("#countdown").selectOption("10");
  await page.locator("#autoStopEnabled").check();
  await page.locator("#autoStopMinutes").fill("2.5");
  await page.locator("#autoStopMinutes").press("Tab");
  await page.reload();
  await page.locator('input[name="source"][value="tab"]').check();
  await openMoreOptions(page);
  await expect(page.locator("#regionCapture")).toBeChecked();
  await expect(page.locator("#microphoneReminder")).not.toBeChecked();
  await expect(page.locator("#sourceAudioWarning")).not.toBeChecked();
  await expect(page.locator("#countdown")).toHaveValue("10");
  await expect(page.locator("#autoStopEnabled")).toBeChecked();
  await expect(page.locator("#autoStopMinutes")).toHaveValue("2.5");
  await page.locator("#startButton").click();
  const started = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "START_RECORDING"));
  expect(started.options).toMatchObject({ countdown: 10, autoStopSeconds: 150, microphoneReminder: false, sourceAudioWarning: false, regionCapture: true });
});

test("camera-only capture and general preferences stay reachable", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, recorderPreferences: { defaultTab: "screenshot", theme: "dark", screenshotDelaySeconds: 10 } });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("#screenshotTab")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#screenshotDelayLabel")).toHaveText("10 s");
  await page.locator("#recordTab").click();
  await page.locator('input[name="source"][value="camera"]').check();
  await expect(page.locator("#camera")).toBeChecked();
  await expect(page.locator("#camera")).toBeDisabled();
  await page.locator("#startButton").click();
  const started = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "START_RECORDING"));
  expect(started.options).toMatchObject({ source: "camera", camera: true });
  await page.locator("#settingsButton").click();
  await page.locator("#optionsButton").click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "OPEN_OPTIONS"))).toBe(true);
});

test("the 420 px popup stays readable in light and dark themes", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 430 });
  await popup(page, { status: "idle", recordingId: null });
  await page.locator('input[name="source"][value="window"]').check();
  const width = await page.locator(".controller").evaluate(element => element.getBoundingClientRect().width);
  expect(width).toBe(420);
  expect(await page.locator(".label").first().evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(12);
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.locator(".controller").screenshot({ path: `artifacts/ScreenRecorder-Menu-${theme}.png` });
    await page.locator("#screenshotTab").click();
    const list = await page.locator("#screenshotPanel .list").boundingBox();
    expect(list.y + list.height).toBeLessThanOrEqual(430);
    await page.locator(".controller").screenshot({ path: `artifacts/ScreenRecorder-Screenshots-${theme}.png` });
    await page.locator("#recordTab").click();
  }
});

test("popup theme follows Chrome by default and explicit overrides persist without replacing other preferences", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await popup(page, { status: "idle", recordingId: null, recorderPreferences: { futurePreference: "keep", defaultTab: "record" } });
  await expect(page.locator("html")).toHaveAttribute("data-theme-preference", "system");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.locator("#settingsButton").click();
  await page.getByRole("radio", { name: "Hell" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "light" }); await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fixtureRecorderPreferences")))).toMatchObject({ theme: "light", futurePreference: "keep", defaultTab: "record" });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("data-theme-preference", "light");
  await page.locator("#settingsButton").click(); await page.getByRole("radio", { name: "Wie Chrome" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.evaluate(() => window.__setRecorderPreferences({ theme: "dark", futurePreference: "keep" }));
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("radio", { name: "Dunkel" })).toBeChecked();
});

test("floating bar respects explicit light and dark choices across live preference and Chrome changes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await popup(page, { barVisible: true, recorderPreferences: { theme: "light" } }, { bar: true });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("#barStorageWarning")).toBeHidden();
  // The pill itself stays dark so it reads on light and dark pages.
  await expect(page.locator(".cbar")).toHaveCSS("background-color", "rgb(31, 35, 41)");
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => window.__setRecorderPreferences({ theme: "dark" }));
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".cbar")).toHaveCSS("background-color", "rgb(31, 35, 41)");
  await page.evaluate(() => window.__setRecorderPreferences({ theme: "system" }));
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("options persist theme immediately and apply external theme changes without resetting unsaved fields", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await popup(page, { recorderPreferences: { theme: "system", futurePreference: "retained" } }, { options: true });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.locator("#filenamePrefix").fill("Unsaved prefix");
  await page.locator("#theme").selectOption("light");
  await expect(page.locator("#saveStatus")).toHaveText("Darstellung gespeichert.");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fixtureRecorderPreferences")))).toMatchObject({ theme: "light", futurePreference: "retained" });
  await page.evaluate(() => window.__setRecorderPreferences({ theme: "dark", futurePreference: "retained" }));
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("#theme")).toHaveValue("dark");
  await expect(page.locator("#filenamePrefix")).toHaveValue("Unsaved prefix");
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("#filenamePrefix")).toHaveValue("Unsaved prefix");
  await page.locator("#theme").selectOption("system");
  await expect(page.locator("html")).toHaveAttribute("data-theme-preference", "system");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

const googleManifest = { oauth2: { client_id: "fixture.apps.googleusercontent.com" } };
// A connected account has a chosen folder unless a test says otherwise.
const chosenFolder = { id: "folder1", name: "Kundenvideos", path: "/Kundenvideos" };
const cloudStatus = (gdrive = false, onedrive = false) => ({
  onedrive: { name: "OneDrive", configured: true, connected: onedrive, folder: onedrive ? chosenFolder : null },
  gdrive: { name: "Google Drive", configured: true, connected: gdrive, folder: gdrive ? chosenFolder : null },
});

test("the start menu groups screen sources, other sources, sound and save locations with tooltips", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest });
  const screen = page.getByRole("radiogroup", { name: "Bildschirm aufnehmen" });
  await expect(screen.getByRole("radio")).toHaveCount(3);
  for (const name of ["Gesamter Bildschirm", "Fenster", "Chrome-Tab"]) await expect(screen.getByRole("radio", { name })).toBeVisible();
  const other = page.getByRole("radiogroup", { name: "Oder ohne Bildschirm" });
  for (const name of ["Nur Ton", "Nur Kamera"]) await expect(other.getByRole("radio", { name })).toBeVisible();
  const save = page.getByRole("radiogroup", { name: "Speichern in" });
  // Without a companion server there is no own-server tile.
  await expect(save.getByRole("radio")).toHaveCount(4);
  for (const name of ["Im Browser", /^Ordner/, "OneDrive", "Google Drive"]) await expect(save.getByRole("radio", { name })).toBeVisible();
  for (const tile of await page.locator("#recordPanel .tile, #recordPanel .chip").all())
    expect(await tile.getAttribute("data-tip")).toMatch(/\S{3}/);
  for (const tile of await save.locator(".tile").all()) {
    const box = await tile.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeLessThanOrEqual(56);
  }
  const tip = page.locator("#recordPanel .tile").first();
  await tip.hover();
  await expect.poll(() => tip.evaluate(element => getComputedStyle(element, "::after").opacity)).toBe("1");
});

test("Google Drive without a connection warns, blocks Start and signs in from the menu", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest, cloud: cloudStatus(false, true), cloudFolderOnConnect: chosenFolder,
    captureSettings: { source: "tab", microphone: true, systemAudio: true, saveDestination: "gdrive" } });
  await expect(page.getByRole("radio", { name: "Google Drive" })).toBeChecked();
  await page.getByRole("radio", { name: "Chrome-Tab" }).check();
  await expect(page.locator("#startBlocker")).toBeVisible();
  await expect(page.locator("#startBlockerTitle")).toHaveText("Melde dich zuerst bei Google Drive an.");
  await expect(page.locator("#destinationNote")).toHaveAttribute("data-tone", "warn");
  await expect(page.locator("#destinationNoteTitle")).toHaveText("Google Drive ist nicht verbunden");
  const signIn = page.locator("#destinationNote").getByRole("button", { name: "Bei Google Drive anmelden" });
  await expect(signIn).toHaveText("Anmelden");
  await expect(signIn.locator("img")).toHaveAttribute("src", "icons/logo-google.svg");
  await expect(page.locator("#startButton")).toBeDisabled();
  await expect(page.locator("#startButton")).toHaveText("Aufnahme starten");
  await expect(page.locator('[data-connected="onedrive"]')).toBeVisible();
  await expect(page.locator('[data-connected="gdrive"]')).toBeHidden();
  await signIn.click();
  await expect(page.locator("#startBlocker")).toBeHidden();
  // The tile shows the connection and the chosen folder; no extra note.
  await expect(page.locator("#destinationNote")).toBeHidden();
  await expect(page.locator('[data-cloud-folder="gdrive"]')).toHaveText(chosenFolder.name);
  await expect(page.locator('[data-connected="gdrive"]')).toBeVisible();
  await expect(page.locator("#startButton")).toBeEnabled();
  await expect(page.locator("#startButton")).toHaveText("Aufnahme starten");
  expect(await page.evaluate(() => window.__permissionRequests.length)).toBe(1);
  const connect = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "CLOUD_CONNECT"));
  expect(connect).toMatchObject({ provider: "gdrive", popupSession: "fixture-session" });
  await page.locator("#startButton").click();
  const started = await page.evaluate(() => window.__extensionMessages.find(message => message.type === "START_RECORDING"));
  expect(started.options.saveDestination).toBe("gdrive");
});

test("a cancelled sign-in shows a plain German sentence and another location unblocks Start", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest, cloud: cloudStatus(),
    cloudConnectError: "The user did not approve access.",
    captureSettings: { source: "tab", microphone: true, systemAudio: true, saveDestination: "gdrive" } });
  await page.getByRole("radio", { name: "Chrome-Tab" }).check();
  await page.locator("#destinationAction").click();
  await expect(page.locator("#destinationNoteText")).toHaveText("Die Anmeldung bei Google Drive wurde abgebrochen. Versuche es erneut, wenn du bereit bist.");
  await expect(page.locator("#destinationNote")).not.toContainText("approve");
  await expect(page.locator("#startButton")).toBeDisabled();
  await page.getByRole("radio", { name: "Im Browser" }).check();
  await expect(page.locator("#startBlocker")).toBeHidden();
  await expect(page.locator("#startButton")).toBeEnabled();
  await page.getByRole("radio", { name: "OneDrive" }).check();
  await expect(page.locator("#destinationNoteTitle")).toHaveText("OneDrive ist nicht verbunden");
  await expect(page.locator("#destinationAction img")).toHaveAttribute("src", "icons/logo-microsoft.svg");
  await expect(page.locator("#startBlockerTitle")).toHaveText("Melde dich zuerst bei OneDrive an.");
  await expect(page.locator("#startButton")).toHaveText("Aufnahme starten");
  expect(await page.evaluate(() => window.__extensionMessages.filter(message => message.type === "CLOUD_STATUS").length)).toBeGreaterThanOrEqual(2);
});

test("switching to another cloud during a sign-in does not lock the menu", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest, cloud: cloudStatus(), cloudConnectWaits: true, cloudFolderOnConnect: chosenFolder,
    captureSettings: { source: "tab", microphone: true, systemAudio: true, saveDestination: "gdrive" } });
  await page.getByRole("radio", { name: "Chrome-Tab" }).check();
  await page.locator("#destinationAction").click();
  await expect(page.locator("#startBlockerTitle")).toHaveText("Anmeldung bei Google Drive…");
  await expect(page.locator("#destinationAction")).toBeDisabled();
  await page.getByRole("radio", { name: "OneDrive" }).check();
  await page.evaluate(() => window.__finishCloudConnect());
  await expect(page.locator("#destinationNoteTitle")).toHaveText("OneDrive ist nicht verbunden");
  await expect(page.locator("#destinationAction")).toBeEnabled();
  await page.getByRole("radio", { name: "Google Drive" }).check();
  await expect(page.locator("#destinationNote")).toBeHidden();
  await expect(page.locator("#startButton")).toBeEnabled();
});

test("a running sign-in to another cloud does not block the folder choice", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest, cloudConnectWaits: true,
    cloud: { ...cloudStatus(), onedrive: { name: "OneDrive", configured: true, connected: true, folder: null } },
    captureSettings: { source: "tab", microphone: true, systemAudio: true, saveDestination: "gdrive" } });
  await page.getByRole("radio", { name: "Chrome-Tab" }).check();
  await page.locator("#destinationAction").click();
  await expect(page.locator("#startBlockerTitle")).toHaveText("Anmeldung bei Google Drive…");
  await page.getByRole("radio", { name: "OneDrive" }).check();
  await expect(page.locator("#destinationNoteTitle")).toHaveText("Kein Ordner in OneDrive gewählt");
  await expect(page.locator("#destinationNote").getByRole("button", { name: "Ordner wählen" })).toBeEnabled();
});

test("reopening the menu with a cloud that is not connected keeps the screen sources in view", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null, cloud: cloudStatus(),
    captureSettings: { source: "", microphone: true, systemAudio: true, saveDestination: "onedrive" } });
  await expect(page.locator("#destinationNoteTitle")).toHaveText("OneDrive ist nicht verbunden");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.locator("#settingsForm").evaluate(form => form.scrollTop)).toBe(0);
  await expect(page.locator("#screenSourcesLabel")).toBeInViewport({ ratio: 1 });
});

test("a connected cloud without a chosen folder blocks Start and opens the folder choice in the settings", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest,
    cloud: { ...cloudStatus(false, true), onedrive: { name: "OneDrive", configured: true, connected: true, folder: null } },
    captureSettings: { source: "tab", microphone: true, systemAudio: true, saveDestination: "onedrive" } });
  await page.getByRole("radio", { name: "Chrome-Tab" }).check();
  await expect(page.locator("#startBlocker")).toBeVisible();
  await expect(page.locator("#startBlockerTitle")).toHaveText("Kein Ordner in OneDrive gewählt");
  await expect(page.locator("#destinationNoteTitle")).toHaveText("Kein Ordner in OneDrive gewählt");
  await expect(page.locator("#destinationNoteText")).toHaveText("Wähle, in welchem Ordner OneDrive deine Aufnahmen speichert.");
  await expect(page.locator("#destinationAction img")).toBeHidden();
  await expect(page.locator("#startButton")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Stattdessen im Browser speichern" })).toHaveCount(0);
  await expect(page.locator("#destinationNote")).not.toContainText("OwnScreen");
  await expect(page.locator('[data-cloud-folder="onedrive"]')).toBeHidden();
  await page.getByRole("radio", { name: "Im Browser" }).check();
  await expect(page.locator("#startBlocker")).toBeHidden();
  await expect(page.locator("#startButton")).toBeEnabled();
  await page.getByRole("radio", { name: "OneDrive" }).check();
  await page.locator("#destinationNote").getByRole("button", { name: "Ordner wählen" }).click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.find(message => message.type === "OPEN_OPTIONS"))).toMatchObject({ section: "cloudFolder", provider: "onedrive" });
});

test("cloud tiles show the chosen folder as typed, beside the badge, and refresh on focus", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  const folder = { id: "folder2", name: "Ordner", path: "/Ordner" };
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest,
    cloud: { onedrive: { name: "OneDrive", configured: true, connected: true, folder }, gdrive: { name: "Google Drive", configured: true, connected: true, folder } },
    captureSettings: { source: "tab", microphone: true, systemAudio: true, saveDestination: "local" } });
  await page.evaluate(() => localStorage.setItem("fixtureExtra", JSON.stringify({ ...JSON.parse(localStorage.getItem("fixtureExtra") || "{}"), captureDeskLanguage: "en" })));
  await page.reload();
  // A folder name is user data and must not be translated ("Ordner" is also a UI word).
  await expect(page.locator('[data-cloud-folder="onedrive"]')).toHaveText("Ordner");
  await expect(page.locator('[data-cloud-folder="gdrive"]')).toHaveText("Ordner");
  // A long name is cut after two lines, so the native title holds the exact name.
  await expect(page.locator('input[value="onedrive"]')).toHaveAttribute("title", "Ordner");
  for (const provider of ["onedrive", "gdrive"]) {
    const tile = page.locator("label").filter({ has: page.locator(`[data-cloud-folder="${provider}"]`) });
    const name = await tile.locator(".tile-text > span").first().evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect().right; });
    const badge = await tile.locator(".badge").boundingBox();
    expect(name).toBeLessThanOrEqual(badge.x);
  }
  await page.evaluate(() => {
    window.__setCloud({ onedrive: { name: "OneDrive", configured: true, connected: false, folder: null },
      gdrive: { name: "Google Drive", configured: true, connected: true, folder: { id: "folder3", name: "Neu", path: "/Neu" } } });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.locator('[data-cloud-folder="onedrive"]')).toBeHidden();
  await expect(page.locator('[data-connected="onedrive"]')).toBeHidden();
  await expect(page.locator('[data-cloud-folder="gdrive"]')).toHaveText("Neu");
  await expect(page.locator('input[value="gdrive"]')).toHaveAttribute("title", "Neu");
  await expect(page.locator('input[value="onedrive"]')).not.toHaveAttribute("title", /./);
  const long = "01  Annual Client Videos 2026 – Internal Reviews and Final Cuts for the Board";
  await page.evaluate(name => {
    window.__setCloud({ gdrive: { name: "Google Drive", configured: true, connected: true, folder: { id: "folder4", name, path: `/${name}` } } });
    window.dispatchEvent(new Event("focus"));
  }, long);
  const label = page.locator('[data-cloud-folder="gdrive"]');
  // The transparent radio covers the tile, so it carries the hover title.
  await label.scrollIntoViewIfNeeded();
  const hovered = await label.evaluate(element => { const box = element.getBoundingClientRect(); const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return { tag: target.tagName, title: target.title }; });
  expect(hovered).toEqual({ tag: "INPUT", title: long });
  const { lines, height } = await label.evaluate(element => ({ lines: parseFloat(getComputedStyle(element).lineHeight), height: element.getBoundingClientRect().height }));
  expect(height).toBeGreaterThan(lines * 1.5);
  expect(height).toBeLessThanOrEqual(lines * 2 + 1);
});

test("arrow keys from a cloud to the browser keep the focused tile in view on a short display", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 300 });
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest, cloud: cloudStatus(true, true),
    captureSettings: { microphone: true, systemAudio: true, saveDestination: "gdrive" } });
  await page.getByRole("radio", { name: "Google Drive" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Im Browser" })).toBeChecked();
  await expect(page.locator("#destinationNote")).toBeVisible();
  await page.waitForTimeout(100);
  const tile = await page.locator("label").filter({ has: page.getByRole("radio", { name: "Im Browser" }) }).boundingBox();
  const start = await page.locator("#actionArea").boundingBox();
  expect(tile.y).toBeGreaterThanOrEqual(0);
  expect(tile.y + tile.height).toBeLessThanOrEqual(start.y);
});

test("switching from a connected cloud to the browser shows the whole note above Start", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest, cloud: cloudStatus(true, true),
    captureSettings: { source: "tab", microphone: true, systemAudio: true, saveDestination: "gdrive" } });
  await expect(page.locator("#destinationNote")).toBeHidden();
  await page.getByRole("radio", { name: "Im Browser" }).check();
  await expect(page.locator("#destinationNote")).toBeVisible();
  await expect.poll(async () => {
    const note = await page.locator("#destinationNote").boundingBox(), start = await page.locator("#actionArea").boundingBox();
    return note.y + note.height <= start.y;
  }).toBe(true);
});

test("a connected OneDrive is confirmed with a check badge and the Folder tile opens the settings without a folder", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, cloud: cloudStatus(false, true),
    captureSettings: { source: "tab", microphone: true, systemAudio: true, saveDestination: "onedrive" } });
  await expect(page.locator('[data-connected="onedrive"]')).toBeVisible();
  await expect(page.locator('[data-cloud-folder="onedrive"]')).toHaveText("Kundenvideos");
  await expect(page.locator("#destinationNote")).toBeHidden();
  await expect(page.getByRole("radio", { name: "Google Drive" })).toHaveCount(0);
  await page.getByRole("radio", { name: "Fenster" }).check();
  await expect(page.locator("#startButton")).toBeEnabled();
  await page.getByRole("radio", { name: /^Ordner/ }).click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "OPEN_OPTIONS" && message.section === "recordingFolder"))).toBe(true);
  await expect(page.getByRole("radio", { name: "OneDrive" })).toBeChecked();
});

test("on a page Chrome cannot capture the screenshot tab explains why and keeps screen capture and image editing", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, targetTabId: null });
  await page.locator("#screenshotTab").click();
  await expect(page.locator("#screenshotTargetNote")).toBeVisible();
  for (const selector of ['[data-capture="visible"]', '[data-capture="fullpage"]', '[data-capture="region"]', "#delayedScreenshotButton", "#extractTextButton"])
    await expect(page.locator(selector)).toBeDisabled();
  await expect(page.locator("#displayScreenshotButton")).toBeEnabled();
  await expect(page.locator("#importImageButton")).toBeEnabled();
  await page.evaluate(() => window.__setExtensionState({ targetTabId: 12 }));
  await expect(page.locator("#screenshotTargetNote")).toBeHidden();
  await expect(page.locator('[data-capture="visible"]')).toBeEnabled();
});

test("on a page that only allows the visible part, full page and area are greyed out and the visible part stays available", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, targetTabId: 12, targetPageAccess: false });
  await page.locator("#screenshotTab").click();
  await expect(page.locator("#screenshotTargetNote")).toBeHidden();
  await expect(page.locator("#screenshotVisibleOnlyNote")).toBeVisible();
  for (const selector of ['[data-capture="fullpage"]', '[data-capture="region"]']) await expect(page.locator(selector)).toBeDisabled();
  for (const selector of ['[data-capture="visible"]', "#delayedScreenshotButton", "#extractTextButton", "#displayScreenshotButton", "#importImageButton"])
    await expect(page.locator(selector)).toBeEnabled();
  await page.evaluate(() => window.__setExtensionState({ targetPageAccess: true }));
  await expect(page.locator("#screenshotVisibleOnlyNote")).toBeHidden();
  await expect(page.locator('[data-capture="fullpage"]')).toBeEnabled();
});

test("a folder chosen in the options shows its name in the menu when the menu gets the focus back", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await expect(page.locator("#folderTileName")).toBeHidden();
  await page.evaluate(async () => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Kundenvideos", { create: true });
    const { pickRecordingFolder } = await import("/extension-ui/recording-folder.js");
    await pickRecordingFolder();
    localStorage.setItem("fixtureCaptureSettings", JSON.stringify({ source: "tab", microphone: true, systemAudio: true, saveDestination: "folder" }));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.locator("#folderTileName")).toHaveText("Kundenvideos");
  await expect(page.getByRole("radio", { name: /^Ordner/ })).toBeChecked();
  await expect(page.locator("#destinationNote")).toBeHidden();
});

// --- Browser recordings list, theme icons and the pinned start blocker ---
const NOW = new Date(2026, 10, 28, 15, 0, 0);
const at = (days, hours, minutes) => new Date(2026, 10, 28 - days, hours, minutes).getTime();
const libraryFixture = [
  { id: "fresh", name: "Bildschirmaufnahme", kind: "video", status: "finished", bytes: 18.4 * 1024 ** 2, durationMs: 138000, createdAt: NOW.getTime() - 5 * 60000, saveDestination: "local" },
  { id: "shot", name: "Screenshot – Eine sehr lange Seitenüberschrift, die nicht in eine Zeile passt", kind: "image", mimeType: "image/png", status: "finished", bytes: 1.1 * 1024 ** 2, createdAt: at(0, 9, 40), saveDestination: "folder", folderSavedAt: at(0, 9, 41) },
  { id: "shared", name: "Kundentermin", kind: "video", status: "finished", bytes: 4.4 * 1024 ** 2, durationMs: 32000, createdAt: at(1, 16, 21), saveDestination: "onedrive", cloud: { onedrive: { itemId: "item-1", shareUrl: "https://example.test/s" } } },
  { id: "backup", name: "Monatsbericht", kind: "video", status: "finished", bytes: 2 * 1024 ** 2, durationMs: 60000, createdAt: at(1, 11, 5), saveDestination: "gdrive", cloud: { gdrive: { itemId: "item-2" } } },
  { id: "older", name: "Besprechung", kind: "video", status: "finished", bytes: 96 * 1024 ** 2, durationMs: 2292000, createdAt: at(4, 9, 30), saveDestination: "local" },
];
const libraryRow = (page, name) => page.locator(".recording-row").filter({ hasText: name });
async function openLibrary(page, values = {}) {
  await page.clock.setFixedTime(NOW);
  await popup(page, { status: "idle", recordingId: null, recordings: libraryFixture, ...values });
  await page.getByRole("button", { name: "Browser-Aufnahmen anzeigen" }).click();
  await expect(page.getByRole("heading", { name: "Browser-Aufnahmen" })).toBeVisible();
}

test("browser recordings are one compact row each, grouped by day, and a click on the row opens it", async ({ page }) => {
  await openLibrary(page);
  await expect(page.locator(".recording-day")).toHaveText(["Heute", "Gestern", /^Di\.?,? 24\. Nov/]);
  await expect(page.locator(".recording-row")).toHaveCount(5);
  const fresh = libraryRow(page, "Bildschirmaufnahme");
  await expect(fresh.locator(".recording-duration")).toHaveText("2:18");
  await expect(fresh).toContainText("vor 5 Min.");
  await expect(fresh).toContainText("18.4 MB");
  await expect(fresh.locator(".location-pill")).toHaveText("Nur im Browser");
  await expect(fresh.locator(".location-pill")).toHaveAttribute("data-location", "local");
  await expect(libraryRow(page, "Screenshot").locator(".location-pill")).toHaveText("Im Ordner");
  await expect(libraryRow(page, "Screenshot")).toContainText("09:40");
  await expect(libraryRow(page, "Screenshot").locator(".recording-duration")).toHaveCount(0);
  await expect(libraryRow(page, "Kundentermin").locator(".location-pill")).toHaveText("Geteilt");
  await expect(libraryRow(page, "Monatsbericht").locator(".location-pill")).toHaveText("Online gespeichert");
  await expect(libraryRow(page, "Monatsbericht").locator(".location-pill")).toHaveAttribute("data-location", "online");
  await expect(libraryRow(page, "Besprechung").locator(".recording-duration")).toHaveText("38:12");
  // One line per title, the full title on hover, and no separate Open button.
  const title = libraryRow(page, "Screenshot").locator(".recording-title");
  await expect(title).toHaveCSS("white-space", "nowrap");
  await expect(title).toHaveAttribute("title", libraryFixture[1].name);
  await expect(page.getByRole("button", { name: "Öffnen", exact: true })).toHaveCount(0);
  const height = (await fresh.boundingBox()).height;
  expect(height).toBeLessThan(70);
  await libraryRow(page, "Kundentermin").locator(".recording-open").click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.find(message => message.type === "OPEN_EDITOR")?.id)).toBe("shared");
});

test("library filter chips show videos or screenshots and a small storage meter shows the space used", async ({ page }) => {
  await openLibrary(page);
  await expect(page.getByRole("button", { name: /^Alle/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /^Alle/ })).toContainText("5");
  await page.getByRole("button", { name: "Screenshots" }).click();
  await expect(page.getByRole("button", { name: "Screenshots" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".recording-row")).toHaveCount(1);
  await expect(page.locator(".recording-day")).toHaveText(["Heute"]);
  await page.getByRole("button", { name: "Videos" }).click();
  await expect(page.locator(".recording-row")).toHaveCount(4);
  await expect(libraryRow(page, "Screenshot")).toHaveCount(0);
  await expect(page.locator("#libraryStorage")).toBeVisible();
  await expect(page.locator("#libraryStorage")).toHaveAttribute("title", "Belegter Speicher im Browser");
  await expect(page.locator("#libraryStorage")).toHaveText(/\d+(\.\d)? (KB|MB|GB)/);
});

test("the storage meter stays visible when the used share of Chrome's quota is tiny", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator.storage, "estimate", { value: async () => ({ usage: 89.5 * 1024 ** 2, quota: 300 * 1024 ** 3 }) }));
  await openLibrary(page);
  await expect(page.locator("#libraryStorage")).toHaveText("89.5 MB");
  // The track stands out from the panel and the fill is at least a few pixels wide.
  const meter = await page.locator("#libraryStorage .meter").evaluate(meter => ({
    track: getComputedStyle(meter).backgroundColor, panel: getComputedStyle(document.body).backgroundColor,
    fill: meter.firstElementChild.getBoundingClientRect().width,
  }));
  expect(meter.fill).toBeGreaterThanOrEqual(3);
  const lightness = color => { const [r, g, b] = color.match(/\d+/g).map(Number); return (Math.max(r, g, b) + Math.min(r, g, b)) / 2; };
  expect(Math.abs(lightness(meter.track) - lightness(meter.panel))).toBeGreaterThan(40);
});

// Seeds the real browser store, as the recorder does, and lists what it saved.
async function seedLibrary(page, kind, extra = {}) {
  await page.evaluate(async ({ kind, extra }) => {
    const { ExtensionStore } = await import("/extension-ui/capture-core.js");
    const canvas = Object.assign(document.createElement("canvas"), { width: 1920, height: 1080 });
    const context = canvas.getContext("2d");
    const paint = () => { context.fillStyle = "#e0282e"; context.fillRect(0, 0, 1920, 1080); };
    paint();
    let blob;
    if (kind === "image") blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    else {
      const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm" });
      const parts = [];
      recorder.ondataavailable = event => parts.push(event.data);
      const timer = setInterval(paint, 30);
      recorder.start();
      await new Promise(resolve => setTimeout(resolve, 600));
      await new Promise(resolve => { recorder.onstop = resolve; recorder.stop(); });
      clearInterval(timer);
      blob = new Blob(parts, { type: "video/webm" });
    }
    const record = await ExtensionStore.putBlob({ name: kind === "image" ? "Rotes Bild" : "Rotes Video", kind, durationMs: kind === "image" ? 0 : 600 }, blob);
    window.__libraryRecordings = [Object.keys(extra).length ? await ExtensionStore.update(record.id, extra) : record];
  }, { kind, extra });
}
for (const kind of ["video", "image"]) {
  test(`a browser ${kind} gets a preview picture that is saved with the recording`, async ({ page }) => {
    await popup(page, { status: "idle", recordingId: null });
    await seedLibrary(page, kind);
    await page.getByRole("button", { name: "Browser-Aufnahmen anzeigen" }).click();
    const preview = page.locator(".recording-row .thumb img");
    await expect(preview).toBeVisible();
    await expect(page.locator(".recording-row .thumb [data-icon]")).toBeHidden();
    // The picture shows the recording: its centre is the red the test painted.
    const centre = await preview.evaluate(async image => {
      await image.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
      const context = canvas.getContext("2d");
      context.drawImage(image, image.naturalWidth / 2, image.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    });
    expect(centre[0]).toBeGreaterThan(180);
    expect(centre[1]).toBeLessThan(90);
    // The next opening reuses the saved picture instead of reading the recording again.
    const saved = await page.evaluate(async id => (await (await import("/extension-ui/capture-core.js")).ExtensionStore.get(id)).thumbnail,
      await page.evaluate(() => window.__libraryRecordings[0].id));
    expect(saved).toMatch(/^data:image\/(jpeg|webp|png);base64,/);
    // Sharp enough for a wide card on a HiDPI screen.
    expect(await preview.evaluate(image => image.naturalWidth)).toBeGreaterThanOrEqual(960);
  });
}

test("a blurry preview from an older version is made again at full size", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  // 1×1 GIF standing in for the old 128×80 preview, saved without a version.
  await seedLibrary(page, "image", { thumbnail: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" });
  await page.getByRole("button", { name: "Browser-Aufnahmen anzeigen" }).click();
  const preview = page.locator(".recording-row .thumb img");
  await expect.poll(() => preview.evaluate(image => image.naturalWidth)).toBeGreaterThanOrEqual(960);
  await expect(page.locator(".recording-row .thumb img")).toHaveCount(1);
});

test("a browser video plays right in the list from its preview", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await seedLibrary(page, "video");
  await page.evaluate(async () => {
    const { ExtensionStore } = await import("/extension-ui/capture-core.js");
    const [video] = window.__libraryRecordings;
    window.__libraryRecordings.push({ id: "shot", name: "Bildschirmfoto", kind: "image", mimeType: "image/png", status: "finished", bytes: 1000, createdAt: Date.now() - 60000 });
    window.__recordingUrls = { [video.id]: URL.createObjectURL(await ExtensionStore.blob(video.id)) };
  });
  await page.getByRole("button", { name: "Browser-Aufnahmen anzeigen" }).click();
  // Only videos offer playback; a screenshot row has nothing to play.
  await expect(page.getByRole("button", { name: "Video abspielen" })).toHaveCount(1);
  const play = libraryRow(page, "Rotes Video").locator(".thumb-play");
  await expect(play).toHaveAccessibleName("Video abspielen");
  await expect(play).toHaveAttribute("aria-expanded", "false");
  await play.click();
  const player = page.locator(".recording-item .recording-player video");
  await expect(player).toBeVisible();
  await expect(play).toHaveAttribute("aria-expanded", "true");
  await expect(play).toHaveAccessibleName("Video schließen");
  await expect.poll(() => player.evaluate(video => video.currentTime > 0 || video.ended)).toBe(true);
  // Playing does not open the editor.
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "OPEN_EDITOR"))).toBe(false);
  await play.click();
  await expect(page.locator(".recording-player")).toHaveCount(0);
  await expect(play).toHaveAttribute("aria-expanded", "false");
  await expect(play).toHaveAccessibleName("Video abspielen");
});

test("a video that cannot be loaded for playback says so", async ({ page }) => {
  await openLibrary(page);
  await libraryRow(page, "Bildschirmaufnahme").getByRole("button", { name: "Video abspielen" }).click();
  await expect(page.locator("#libraryMessage")).toContainText("Recording not found");
  await expect(page.locator(".recording-player")).toHaveCount(0);
});

test("a recording without readable data keeps the plain icon", async ({ page }) => {
  await openLibrary(page);
  await expect(libraryRow(page, "Bildschirmaufnahme").locator(".thumb [data-icon]")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator(".recording-row .thumb img")).toHaveCount(0);
});

test("row actions are icon buttons: download, share, delete with inline confirm, and save to folder for every video not yet in the folder", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The Chrome extension persists File System Access handles.");
  await openLibrary(page);
  // Without a folder, nothing offers to save into one.
  await expect(page.getByRole("button", { name: "Im Aufnahmeordner speichern" })).toHaveCount(0);
  await page.evaluate(async () => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Kundenvideos", { create: true });
    const { pickRecordingFolder } = await import("/extension-ui/recording-folder.js");
    await pickRecordingFolder();
    window.dispatchEvent(new Event("focus"));
  });
  await page.getByRole("button", { name: "Zurück zur Aufnahme" }).click();
  await page.getByRole("button", { name: "Browser-Aufnahmen anzeigen" }).click();
  const fresh = libraryRow(page, "Bildschirmaufnahme");
  await fresh.hover();
  for (const name of ["Herunterladen", "Im Aufnahmeordner speichern", "Aufnahme löschen"])
    await expect(fresh.getByRole("button", { name })).toBeVisible();
  await expect(libraryRow(page, "Besprechung").getByRole("button", { name: "Im Aufnahmeordner speichern" })).toHaveCount(1);
  // Online copies do not count for auto-delete, so they can still go to the folder.
  await expect(libraryRow(page, "Kundentermin").getByRole("button", { name: "Im Aufnahmeordner speichern" })).toHaveCount(1);
  await expect(libraryRow(page, "Screenshot").getByRole("button", { name: "Im Aufnahmeordner speichern" })).toHaveCount(0);
  await fresh.getByRole("button", { name: "Herunterladen" }).click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.find(message => message.type === "DOWNLOAD_RECORDING")?.id)).toBe("fresh");
  await fresh.hover();
  await fresh.getByRole("button", { name: "Im Aufnahmeordner speichern" }).click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.find(message => message.type === "SAVE_RECORDING_TO_FOLDER")?.id)).toBe("fresh");
  // A download or save never opens the recording.
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "OPEN_EDITOR"))).toBe(false);
  const older = libraryRow(page, "Besprechung");
  await older.hover();
  await older.getByRole("button", { name: "Aufnahme löschen" }).click();
  await expect(older.getByRole("button", { name: "Wirklich löschen?" })).toBeVisible();
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "DELETE_RECORDING"))).toBe(false);
  await older.getByRole("button", { name: "Wirklich löschen?" }).click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.find(message => message.type === "DELETE_RECORDING")?.id)).toBe("older");
});

test("Share online opens the cloud panel below its row", async ({ page }) => {
  await openLibrary(page, { cloud: cloudStatus(false, true) });
  const shot = libraryRow(page, "Screenshot");
  await shot.hover();
  await shot.getByRole("button", { name: "Online teilen…" }).click();
  await expect(page.locator(".recording-item").filter({ hasText: "Screenshot" }).locator(".cloud-share")).toBeVisible();
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "OPEN_EDITOR"))).toBe(false);
});

test("the appearance choice shows a monitor, sun and moon icon", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await page.locator("#settingsButton").click();
  for (const [name, icon] of [["Wie Chrome", "monitor"], ["Hell", "sun"], ["Dunkel", "moon"]]) {
    const option = page.locator("#uiTheme label").filter({ has: page.getByRole("radio", { name }) });
    await expect(option.locator(`[data-icon="${icon}"]`)).toBeVisible();
  }
});

test("a blocked Start says why in one line in a red box right above Start", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null, settings: { source: "" } });
  const blocker = page.locator("#startBlocker");
  await expect(blocker).toBeVisible();
  await expect(page.locator("#startBlockerTitle")).toHaveText("Wähle zuerst eine Aufnahmequelle.");
  // Right above Start, with a red border, and in view at the top and bottom of the form.
  const gap = async () => (await page.locator("#startButton").boundingBox()).y - ((await blocker.boundingBox()).y + (await blocker.boundingBox()).height);
  expect(await gap()).toBeGreaterThanOrEqual(0);
  expect(await gap()).toBeLessThan(16);
  expect(await blocker.evaluate(element => getComputedStyle(element).borderTopColor))
    .toBe(await page.evaluate(() => { const probe = document.createElement("i"); probe.style.color = "var(--error-line)"; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; }));
  await expect(blocker).toBeInViewport();
  await page.locator("#settingsForm").evaluate(form => { form.scrollTop = form.scrollHeight; });
  await expect(blocker).toBeInViewport();
  // Only the sentence; the fix sits where the choice is made.
  await expect(blocker.getByRole("button")).toHaveCount(0);
  // A long reason, like a long folder name, stays on one line.
  const oneLine = (await blocker.boundingBox()).height;
  await page.locator("#startBlockerTitle").evaluate(title => { title.textContent = "Schreibzugriff auf „Kundenaufnahmen für Marketing und Kommunikation im Standort Berlin 2026“ fehlt"; });
  expect((await blocker.boundingBox()).height).toBe(oneLine);
  await page.locator('input[name="source"][value="window"]').check();
  await expect(blocker).toBeHidden();
  await expect(page.locator("#startButton")).toBeEnabled();
});

test("a mouse press on a button at the bottom edge does not scroll it away, so the click lands", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null });
  await page.locator("#settingsButton").click();
  const button = page.locator("#optionsButton");
  await expect(button).toBeVisible();
  // Put the button's bottom edge just above the popup edge, inside the scroll padding.
  await page.evaluate(() => {
    const target = document.querySelector("#optionsButton");
    for (const element of [...document.querySelectorAll(".settings-form,.scroll")]) if (element.scrollHeight > element.clientHeight) {
      element.scrollTop += target.getBoundingClientRect().bottom - (window.innerHeight - 2);
    }
  });
  const box = await button.boundingBox();
  const before = await button.evaluate(element => element.getBoundingClientRect().top);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 3);
  await page.mouse.down();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await button.evaluate(element => element.getBoundingClientRect().top)).toBe(before);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "OPEN_OPTIONS"))).toBe(true);
});

test("a focused save location is scrolled above the red box and Start", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest, cloud: cloudStatus(false, true),
    captureSettings: { source: "tab", microphone: true, systemAudio: true, saveDestination: "gdrive" } });
  await page.getByRole("radio", { name: "Chrome-Tab" }).check();
  await expect(page.locator("#startBlocker")).toBeVisible();
  await page.locator("#settingsForm").evaluate(form => { form.scrollTop = 0; });
  const tile = page.locator('input[name="saveDestination"][value="gdrive"]');
  await tile.focus();
  const label = tile.locator("xpath=ancestor::label[1]");
  await expect.poll(async () => (await label.boundingBox()).y + (await label.boundingBox()).height)
    .toBeLessThanOrEqual((await page.locator("#actionArea").boundingBox()).y);
  // Choosing it with the arrow keys makes the red box appear; the tile and its tooltip stay clear of it.
  await page.getByRole("radio", { name: "Im Browser" }).check();
  await expect(page.locator("#startBlocker")).toBeHidden();
  await page.getByRole("radio", { name: "Im Browser" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(tile).toBeChecked();
  await expect(page.locator("#startBlocker")).toBeVisible();
  await expect.poll(async () => (await label.boundingBox()).y + (await label.boundingBox()).height)
    .toBeLessThanOrEqual((await page.locator("#actionArea").boundingBox()).y);
  const box = await page.locator("#startBlockerTitle").boundingBox();
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, { x: box.x + 4, y: box.y + box.height / 2 })).toBe("startBlockerTitle");
});

test("a cloud location without sign-in shows the sign-in with the logo right below the save locations, nothing at the top", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, cloud: cloudStatus(),
    captureSettings: { source: "tab", microphone: true, systemAudio: true, saveDestination: "onedrive" } });
  await page.getByRole("radio", { name: "Chrome-Tab" }).check();
  await expect(page.locator("#destinationNoteTitle")).toHaveText("OneDrive ist nicht verbunden");
  const tiles = await page.locator("#saveDestinations").boundingBox(), note = await page.locator("#destinationNote").boundingBox();
  expect(note.y).toBeGreaterThanOrEqual(tiles.y + tiles.height);
  expect(note.y - (tiles.y + tiles.height)).toBeLessThan(16);
  await expect(page.locator("#destinationNote").getByRole("button", { name: "Bei OneDrive anmelden" })).toBeVisible();
  await expect(page.locator("#recordPanel .start-blocker")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stattdessen im Browser speichern" })).toHaveCount(0);
  await expect(page.locator("#startBlockerTitle")).toHaveText("Melde dich zuerst bei OneDrive an.");
  await expect(page.locator("#startButton")).toBeDisabled();
  await expect(page.locator("#startButton")).toHaveText("Aufnahme starten");
  await page.getByRole("radio", { name: "Im Browser" }).check();
  await expect(page.locator("#startBlocker")).toBeHidden();
  await expect(page.locator("#startButton")).toBeEnabled();
});

test("a folder without write access blocks Start until access is allowed from the note below the save locations", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The Chrome extension persists File System Access handles.");
  await page.addInitScript(() => {
    window.__folderAccess = "granted";
    FileSystemDirectoryHandle.prototype.queryPermission = async () => window.__folderAccess;
    FileSystemDirectoryHandle.prototype.requestPermission = async () => { window.__folderAccess = "granted"; return "granted"; };
  });
  await popup(page, { status: "idle", recordingId: null });
  await page.evaluate(async () => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Kundenvideos", { create: true });
    const { pickRecordingFolder } = await import("/extension-ui/recording-folder.js");
    await pickRecordingFolder();
    window.__folderAccess = "prompt";
    localStorage.setItem("fixtureCaptureSettings", JSON.stringify({ source: "tab", microphone: true, systemAudio: true, saveDestination: "folder" }));
    window.dispatchEvent(new Event("focus"));
  });
  await page.getByRole("radio", { name: "Chrome-Tab" }).check();
  await expect(page.locator("#startBlockerTitle")).toHaveText("Schreibzugriff auf „Kundenvideos“ fehlt");
  await expect(page.locator("#startButton")).toBeDisabled();
  await expect(page.locator("#destinationNoteTitle")).toHaveText("Schreibzugriff auf „Kundenvideos“ fehlt");
  await page.locator("#destinationNote").getByRole("button", { name: "Schreibzugriff erlauben" }).click();
  await expect(page.locator("#startBlocker")).toBeHidden();
  await expect(page.locator("#startButton")).toBeEnabled();
});

test("in the 420 px popup the delete confirmation leaves the recording name readable", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await openLibrary(page);
  const row = libraryRow(page, "Besprechung");
  await row.hover();
  await row.getByRole("button", { name: "Aufnahme löschen" }).click();
  const confirm = row.getByRole("button", { name: "Wirklich löschen?" });
  await expect(confirm).toBeVisible();
  const title = await row.locator(".recording-title").boundingBox(), button = await confirm.boundingBox();
  // The confirmation sits below the title instead of on top of it.
  expect(button.y).toBeGreaterThanOrEqual(title.y + title.height);
  await expect(row.locator(".recording-title")).toHaveText("Besprechung");
  expect(await row.locator(".recording-title").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("an unnamed recording shows the translated default name, a user title stays as typed", async ({ page }) => {
  await openLibrary(page, { recordings: [
    { id: "unnamed", kind: "video", status: "finished", bytes: 1024 ** 2, createdAt: NOW.getTime() - 60 * 60000 },
    { id: "named", name: "Aufnahme", kind: "video", status: "finished", bytes: 1024 ** 2, createdAt: NOW.getTime() - 61 * 60000 },
  ] });
  await page.evaluate(() => localStorage.setItem("fixtureExtra", JSON.stringify({ ...JSON.parse(localStorage.getItem("fixtureExtra") || "{}"), captureDeskLanguage: "en" })));
  await page.reload();
  await page.getByRole("button", { name: "Show browser recordings" }).click();
  await expect(page.locator(".recording-row .recording-title")).toHaveText(["Recording", "Aufnahme"]);
});

test("uploading and sharing from an open row updates its pill and actions without reloading the list", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The Chrome extension persists File System Access handles.");
  await openLibrary(page, { cloud: cloudStatus(false, true) });
  await page.evaluate(async () => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Kundenvideos", { create: true });
    const { pickRecordingFolder } = await import("/extension-ui/recording-folder.js");
    await pickRecordingFolder();
    window.dispatchEvent(new Event("focus"));
  });
  await page.getByRole("button", { name: "Zurück zur Aufnahme" }).click();
  await page.getByRole("button", { name: "Browser-Aufnahmen anzeigen" }).click();
  const row = libraryRow(page, "Besprechung");
  await expect(row.getByRole("button", { name: "Im Aufnahmeordner speichern" })).toHaveCount(1);
  const reloads = () => page.evaluate(() => window.__extensionMessages.filter(message => message.type === "GET_RECORDINGS").length);
  const before = await reloads();
  await row.hover();
  await row.getByRole("button", { name: "Online teilen…" }).click();
  const item = page.locator(".recording-item").filter({ hasText: "Besprechung" });
  await item.getByRole("button", { name: "In OneDrive speichern" }).click();
  await expect(row.locator(".location-pill")).toHaveText("Online gespeichert");
  // Saved online, but not in the folder yet: the folder save stays.
  await expect(row.getByRole("button", { name: "Im Aufnahmeordner speichern" })).toHaveCount(1);
  await expect(item.locator(".cloud-share")).toBeVisible();
  await expect(row.getByRole("button", { name: "Online teilen…" })).toHaveAttribute("aria-expanded", "true");
  await item.getByRole("button", { name: "Link kopieren" }).click();
  await expect(row.locator(".location-pill")).toHaveText("Geteilt");
  await expect(item.locator(".cloud-link")).toHaveValue("https://example.test/link");
  expect(await reloads()).toBe(before);
});

test("a paused controller in a minimized window confirms hiding without waiting for frames", async ({ page }) => {
  await popup(page, { status: "paused", sourceMode: "screen", hostOnly: true, controlsHidden: false }, { host: true });
  // A minimized or covered window is hidden and receives no animation frames.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    window.requestAnimationFrame = () => 0;
  });
  const response = await page.evaluate(() => new Promise(resolve => {
    window.__extensionEvent({ target: "controls", type: "HIDE_FOR_CAPTURE" }, { id: "a".repeat(32) }, resolve);
    setTimeout(() => resolve("timeout"), 1000);
  }));
  expect(response).toEqual({ ok: true });
  await expect(page.locator("body")).toHaveCSS("visibility", "hidden");
});

// Menu redesign: 420 px popup, fixed header and Start, segmented controls and More options.
test("the 420 px menu never scrolls sideways and keeps header and Start in place while its body scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null, manifest: googleManifest, cloud: cloudStatus(true, true) });
  await page.locator('input[name="source"][value="screen"]').check();
  await page.locator("#moreOptionsButton").click();
  for (const selector of ["html", "#settingsForm", "#setupBody"])
    expect(await page.locator(selector).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
  await expect(page.locator("#startButton")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#modeTabs")).toBeInViewport({ ratio: 1 });
  const header = await page.locator("#appHeading").boundingBox();
  await page.locator("#settingsForm").evaluate(form => { form.scrollTop = form.scrollHeight; });
  expect(await page.locator("#settingsForm").evaluate(form => form.scrollTop)).toBeGreaterThan(0);
  expect((await page.locator("#appHeading").boundingBox()).y).toBe(header.y);
  await expect(page.locator("#startButton")).toBeInViewport({ ratio: 1 });
  const start = await page.locator("#startButton").boundingBox();
  expect(start.height).toBeGreaterThanOrEqual(44);
  expect(start.y + start.height).toBeLessThanOrEqual(600);
});

test("the record and screenshot switch is a keyboard-operable segmented control", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  await expect(page.getByRole("tablist", { name: "Aufnahmeart" })).toBeVisible();
  await page.locator("#recordTab").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#screenshotTab")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#screenshotTab")).toBeFocused();
  await expect(page.locator("#screenshotPanel")).toBeVisible();
  // Screenshot tiles capture at once; the footer keeps its links, without Start.
  await expect(page.locator("#startButton")).toBeHidden();
  await expect(page.locator("#footerLibraryButton")).toBeVisible();
  await page.keyboard.press("Home");
  await expect(page.locator("#recordTab")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#recordTab")).toBeFocused();
  await expect(page.locator("#recordPanel")).toBeVisible();
  // The source and save choices are radio groups: arrow keys move the choice.
  await page.locator('input[name="source"][value="screen"]').check();
  await page.locator('input[name="source"][value="screen"]').focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('input[name="source"][value="window"]')).toBeChecked();
});

test("More options opens and closes with mouse and keyboard and summarizes the video settings while closed", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null });
  const button = page.locator("#moreOptionsButton");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#moreOptions")).toBeHidden();
  await expect(page.locator("#moreOptionsSummary > span")).toHaveText(["1080p", "30 fps", /\S+/]);
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#moreOptions")).toBeVisible();
  for (const id of ["#recordingName", "#countdown", "#resolution", "#frameRate", "#bitrate", "#recordingFormat", "#microphoneReminder", "#sourceAudioWarning", "#autoStopEnabled", "#controlBar"])
    await expect(page.locator(id)).toBeAttached();
  await page.locator("#resolution").selectOption("720");
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#moreOptions")).toBeHidden();
  await expect(page.locator("#moreOptionsSummary > span")).toHaveText(["720p", "30 fps", /\S+/]);
  await page.keyboard.press("Space");
  await expect(page.locator("#moreOptions")).toBeVisible();
  // App settings (appearance, all settings, feedback) stay behind the header button.
  await page.locator("#settingsButton").click();
  await expect(page.locator("#uiTheme")).toBeVisible();
  await expect(page.locator("#optionsButton")).toBeVisible();
});

test("Start shows the start shortcut as a key chip and the footer links open recordings and settings", async ({ page }) => {
  await popup(page, { status: "idle", recordingId: null, commandShortcuts: [{ name: "start-recording", shortcut: "⌥⇧R" }] });
  await page.locator('input[name="source"][value="window"]').check();
  await expect(page.locator("#startButton")).toHaveAttribute("data-shortcut", "⌥⇧R");
  expect(await page.locator("#startButton").evaluate(element => getComputedStyle(element, "::after").content)).toBe('"⌥⇧R"');
  // The chip is drawn, so the button's name stays the action.
  await expect(page.locator("#startButton")).toHaveText("Aufnahme starten");
  await page.locator("#footerOptionsButton").click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "OPEN_OPTIONS"))).toBe(true);
  await page.locator("#footerLibraryButton").click();
  await expect(page.getByRole("heading", { name: "Browser-Aufnahmen" })).toBeVisible();
  await expect(page.locator("#appHeading")).toBeHidden();
});

test("opening More options on a short popup scrolls only the setup, never the header or Start away", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 420, height: 360 });
  await popup(page, { status: "idle", recordingId: null });
  await page.locator('input[name="source"][value="screen"]').check();
  const header = await page.locator("#appHeading").boundingBox();
  await page.locator("#moreOptionsButton").click();
  await expect.poll(() => page.locator("#settingsForm").evaluate(form => form.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => [document.scrollingElement.scrollTop, document.body.scrollTop, document.querySelector(".controller").scrollTop])).toEqual([0, 0, 0]);
  expect((await page.locator("#appHeading").boundingBox()).y).toBe(header.y);
  for (const id of ["#modeTabs", "#libraryButton", "#settingsButton", "#startButton"]) await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#moreOptionsButton")).toBeInViewport();
});

// WCAG contrast ratio of two rgb() colors.
function contrast(a, b) {
  const luminance = color => { const [r, g, bl] = color.match(/[\d.]+/g).slice(0, 3).map(value => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

for (const scheme of ["light", "dark"]) {
  test(`in ${scheme} the start shortcut chip has its own room beside a long label and readable text`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 420, height: 600 });
    await popup(page, { status: "idle", recordingId: null, commandShortcuts: [{ name: "start-recording", shortcut: "Alt+Shift+R" }] });
    await page.locator('input[name="source"][value="audio"]').check();
    // A long translation, as in French.
    await page.locator("#startButton .start-label").evaluate(label => { label.textContent = "Démarrer l’enregistrement audio"; });
    const layout = await page.locator("#startButton").evaluate(button => {
      const chip = getComputedStyle(button, "::after"), style = getComputedStyle(button), box = button.getBoundingClientRect();
      const label = button.querySelector(".start-label").getBoundingClientRect(), icon = button.querySelector(".i").getBoundingClientRect();
      return { chipPosition: chip.position, chipLeft: box.right - parseFloat(style.paddingRight) - parseFloat(chip.marginRight) - parseFloat(chip.width),
        labelLeft: label.left, labelRight: label.right, iconLeft: icon.left, buttonLeft: box.left, buttonRight: box.right, chipColor: chip.color, chipBackground: chip.backgroundColor };
    });
    expect(layout.chipPosition).not.toBe("absolute");
    expect(layout.labelRight).toBeLessThanOrEqual(layout.chipLeft);
    expect(layout.iconLeft).toBeGreaterThanOrEqual(layout.buttonLeft);
    expect(layout.chipLeft).toBeLessThan(layout.buttonRight);
    expect(contrast(layout.chipColor, layout.chipBackground)).toBeGreaterThanOrEqual(4.5);
  });
}

test("on a short display the header's Tab order follows the switch on the left, then the buttons", async ({ page }) => {
  const order = async () => {
    await page.locator("body").evaluate(body => { document.activeElement?.blur(); body.focus(); });
    const ids = [];
    for (let step = 0; step < 3; step++) { await page.keyboard.press("Tab"); ids.push(await page.evaluate(() => document.activeElement.id)); }
    return ids;
  };
  await page.setViewportSize({ width: 420, height: 400 });
  await popup(page, { status: "idle", recordingId: null });
  const [tabs, library] = [await page.locator("#modeTabs").boundingBox(), await page.locator("#libraryButton").boundingBox()];
  expect(tabs.x).toBeLessThan(library.x);
  expect(await order()).toEqual(["recordTab", "libraryButton", "settingsButton"]);
  // On a tall display the buttons sit in the logo row above the switch, and come first.
  await page.setViewportSize({ width: 420, height: 600 });
  await expect.poll(order).toEqual(["libraryButton", "settingsButton", "recordTab"]);
});

test("a focused mode tab keeps focus when the header changes layout, and the arrows still switch modes", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 440 });
  await popup(page, { status: "idle", recordingId: null });
  await page.locator("#screenshotTab").click();
  await expect(page.locator("#screenshotTab")).toBeFocused();
  for (const height of [441, 440]) {
    await page.setViewportSize({ width: 420, height });
    await expect(page.locator("#screenshotTab")).toBeFocused();
  }
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#recordTab")).toBeFocused();
});

test("hovering Start darkens it, so its white label keeps AA contrast", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  await popup(page, { status: "idle", recordingId: null });
  await page.locator('input[name="source"][value="audio"]').check();
  await expect(page.locator("#startButton")).toBeEnabled();
  await page.locator("#startButton").hover();
  await expect.poll(() => page.locator("#startButton").evaluate(button => getComputedStyle(button).filter)).toMatch(/brightness\(0\.\d+\)/);
});

for (const scheme of ["light", "dark"]) {
  test(`the ${scheme} menu takes its colors from the tokens`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await popup(page, { status: "idle", recordingId: null });
    await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
    await page.locator('input[name="source"][value="screen"]').check();
    const token = name => page.evaluate(name => { const probe = document.createElement("i"); probe.style.color = `var(${name})`; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; }, name);
    await expect(page.locator("body")).toHaveCSS("background-color", await token("--bg"));
    await expect(page.locator("body")).toHaveCSS("color", await token("--text"));
    const selected = page.locator("label.tile").filter({ has: page.locator('input[value="screen"]') });
    await expect(selected).toHaveCSS("border-top-color", await token("--accent"));
    await expect(selected).toHaveCSS("background-color", await token("--accent-soft"));
    await expect(page.locator("#microphoneControl .sw")).toHaveCSS("background-color", await token("--accent-bg"));
    // Start: blue fill under a subtle gradient with a soft glow; never green.
    await expect(page.locator("#startButton")).toHaveCSS("background-color", await token("--accent-bg"));
    expect(await page.locator("#startButton").evaluate(element => getComputedStyle(element).backgroundImage)).toContain("linear-gradient");
    expect(await page.locator("#startButton").evaluate(element => getComputedStyle(element).boxShadow)).not.toBe("none");
    expect(await page.locator("#modeTabs").evaluate(element => getComputedStyle(element).backgroundColor)).toBe(await token("--panel"));
  });
}

test("with reduced motion the menu switches without transitions", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await popup(page, { status: "idle", recordingId: null });
  for (const selector of [".tile", "#startButton", "#moreOptionsButton .disclosure-chevron", "#microphoneControl .sw"])
    expect(await page.locator(selector).first().evaluate(element => getComputedStyle(element).transitionDuration.split(",").every(value => parseFloat(value) === 0))).toBe(true);
});
