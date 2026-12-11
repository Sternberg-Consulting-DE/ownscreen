// The extension menu (popup.html, controls.html, floatingbar.html, options.html)
// served from chrome-extension/ with a fake chrome API and background worker.
import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);

export async function popup(page, values = {}, { host = false, bar = false, options = false } = {}) {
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
    // Switches the interface language the way the options page does.
    window.__setLanguage = language => {
      localStorage.setItem("fixtureExtra", JSON.stringify({ ...JSON.parse(localStorage.getItem("fixtureExtra") || "{}"), captureDeskLanguage: language }));
      for (const listener of storageListeners) listener({ captureDeskLanguage: { newValue: language } }, "local");
    };
    window.__extensionMessages = [];
    window.__permissionRequests = [];
    // The stage asks the browser only whether microphone and camera are already allowed.
    window.__mediaRequests = [];
    window.__permissionQueries = [];
    const query = navigator.permissions?.query?.bind(navigator.permissions);
    if (query) navigator.permissions.query = async descriptor => {
      window.__permissionQueries.push(descriptor?.name);
      return ["microphone", "camera"].includes(descriptor?.name) ? { state: values.mediaPermissions?.[descriptor.name] || "prompt" } : query(descriptor);
    };
    const getUserMedia = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
    // Every stream is kept, so a test can check that the stage stopped it.
    window.__mediaStreams = [];
    if (getUserMedia) navigator.mediaDevices.getUserMedia = async constraints => {
      window.__mediaRequests.push(constraints);
      const stream = await getUserMedia(constraints);
      window.__mediaStreams.push(stream);
      return stream;
    };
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
          // A start that waits until the test calls __finishStart, like a Chrome dialog still open.
          if (message.type === "START_RECORDING" && values.startWaits) await new Promise(resolve => { window.__finishStart = resolve; });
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
      tabs: { getCurrent: async () => ({ id: 5 }),
        // The stage's tab picture; without it the menu draws the page, as in Firefox.
        ...(values.snapshot || values.snapshotError ? { captureVisibleTab: async () => {
          window.__snapshots = (window.__snapshots || 0) + 1;
          if (values.snapshotError) throw new Error(values.snapshotError);
          return values.snapshot;
        } } : {}) }, commands: { getAll: async () => values.commandShortcuts || [] },
      permissions: { request: async options => { window.__permissionRequests.push(options); return values.permissionGranted !== false; } },
    };
  }, values);
  await page.goto(`/extension-ui/${options ? "options" : bar ? "floatingbar" : host ? "controls" : "popup"}.html`);
  if (options) await expect(page.locator("#saveButton")).toBeEnabled();
  else if (bar) await expect(page.locator("#barTimer")).toHaveText(/\d\d:\d\d/);
  else await expect(page.locator("#statusText")).toHaveText(/Aufnahme|Bereit/);
}

// Recording options sit in the menu's "More options" sheet; opening it twice keeps it open.
export async function openMoreOptions(page) {
  const button = page.locator("#moreOptionsButton");
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  await expect(page.locator("#moreOptions")).toBeVisible();
}

// The source-sound pill only exists for a tab region: "Bereich" in the dock, taken from the tab.
export async function chooseTabRegion(page) {
  await page.locator('input[name="source"][value="area"]').check();
  await openMoreOptions(page);
  await page.locator("#areaSource").selectOption("tab");
  await page.locator("#closeMoreOptions").click();
}

// The quality card opens resolution, frame rate and quality; the format card the video format.
export async function openQuickPanel(page, which) {
  const button = page.locator(`#${which}Button`);
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  await expect(page.locator(`#${which}Panel`)).toBeVisible();
}


export const googleManifest = { oauth2: { client_id: "fixture.apps.googleusercontent.com" } };
// A connected account has a chosen folder unless a test says otherwise.
export const chosenFolder = { id: "folder1", name: "Kundenvideos", path: "/Kundenvideos" };
export const cloudStatus = (gdrive = false, onedrive = false) => ({
  onedrive: { name: "OneDrive", configured: true, connected: onedrive, folder: onedrive ? chosenFolder : null },
  gdrive: { name: "Google Drive", configured: true, connected: gdrive, folder: gdrive ? chosenFolder : null },
});

// WCAG contrast ratio of a text color over its backgrounds, nearest first.
// Translucent layers are laid over the ones below them; white is the last resort.
export function contrast(foreground, ...backgrounds) {
  const parse = color => { const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number); return [r, g, b, a]; };
  const over = (top, bottom) => top.slice(0, 3).map((value, index) => value * top[3] + bottom[index] * (1 - top[3])).concat(1);
  const backdrop = [...backgrounds].reverse().reduce((below, layer) => over(parse(layer), below), [255, 255, 255, 1]);
  const text = over(parse(foreground), backdrop);
  const luminance = color => { const [r, g, b] = color.slice(0, 3).map(value => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const [light, dark] = [luminance(text), luminance(backdrop)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

// The text color of the element and every background behind it, nearest first.
// Gradients other than the Studio background are not counted.
export async function colorsBehind(locator) {
  return locator.evaluate(element => {
    const layers = [];
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (!/rgba\(.*,\s*0\)$/.test(style.backgroundColor)) layers.push(style.backgroundColor);
      // The Studio gradient: count it as the plain color it fades into.
      if (style.backgroundImage.includes("gradient") && node.classList.contains("controller")) {
        const probe = document.createElement("i");
        probe.style.color = "var(--studio-base)";
        node.append(probe);
        layers.push(getComputedStyle(probe).color);
        probe.remove();
        break;
      }
    }
    return { text: getComputedStyle(element).color, layers };
  });
}
