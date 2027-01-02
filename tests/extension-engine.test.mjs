import { desktopJoinedRoom } from "../chrome-extension/ai-helper.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { normalizePreferences } from "../chrome-extension/preferences.js";
import { badgeTime, canExpireVideo, CLOUD_DESTINATIONS, COUNTDOWN_SECONDS, externalCopyConfirmed, normalizeRecordingRetention, ECHO_CANCELLATION_KEY, echoCancellationEnabled, MEETING_ORIGINS, RECORDING_RETENTION_KEY, finalizeWebm, isFinishedVideo, isMeetingUrl, missingAudio, recordingUrlCache, safeFolderName, screenshotSaveDestination, SHARE_BLOCKED_NOTICE, shareBlockedByFirefox, tabRegionAudioOf } from "../chrome-extension/capture-core.js";
import { CLOUD_PROVIDERS } from "../chrome-extension/cloud-storage.js";
import { renameRecording } from "../chrome-extension/names.js";
import { translateText } from "../chrome-extension/i18n.js";
import { removeRecordingCountdown, renderRecordingCountdown } from "../chrome-extension/recording-countdown.js";
import { showClipboardNotice } from "../chrome-extension/screenshot-clipboard.js";
import * as recordingLinks from "../chrome-extension/recording-links.js";
import { installGlobalErrorLogging, recordDiagnostic } from "../chrome-extension/error-log.js";
import { createBackgroundCloud } from "../chrome-extension/background-cloud.js";
import { createBackgroundScreenshots } from "../chrome-extension/background-screenshots.js";
import { createBackgroundRetention } from "../chrome-extension/background-retention.js";
import { createBackgroundSync } from "../chrome-extension/background-sync.js";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const EXT = `chrome-extension://${ID}/`;
// A bar already placed in another web page, as a stored session restores it.
const EMBEDDED_BAR = { barEmbedded: true, barTabId: 9, barSecret: "old" };
async function background(initial = {}, stored = {}, configureChrome = () => {}) {
  const events = [], session = { captureState: { status: "idle", targetTabId: 1, elapsedMs: 0, ...initial }, controlsWindowId: 2, controlsTabId: 3, readyControlsTabId: 3, ...stored };
  let sourceAudio = true, microphoneAudio = true, meetingDetection, optOutWriteFails = false, warningUrls = [], audioChoices = [], embedAllowed = false, barEmbedWait, barEmbedReached, displayPicker = false, lastBarUrl = stored.barSecret ? `${EXT}floatingbar.html#tab=${stored.barTabId}&key=${stored.barSecret}` : undefined, barInTab = stored.barEmbedded ? stored.barTabId : undefined, ownPages = new Set();
  let engineState = { ...session.captureState }, allowHide = true, pauseReply, resumeFailure = false, cancelSelection = false, beginFailure = false, stopReply, helperExists = true, controlsExist = true, controlCreations = 0, controlsCreated;
  let removedWindow, removedTab, activatedTab, updatedTab, focusChanged, actionClicked, shortcutCommand, pickerWait, hostTabExists = true, hostTabActive = false, hostTabWindow = stored.controlsHostMode === "tab" ? 5 : 2, hostTabCreations = 0, hostTabPinned = false;
  let settings = {}, selectedSource, pickerRequest, regionSelection = { x: 10, y: 20, width: 160, height: 120, viewportWidth: 800, viewportHeight: 600 }, tabCaptureRequest;
  const mediaRequests = [], navigations = [], openedTabs = [], clipboardNotices = [];
  let clipboardCopy = { ok: true, copied: true };
  const folderExports = [], removedRecordings = [];
  const cloudCalls = [], missingItems = new Set();
  let itemCheckError;
  const folderCopies = new Set(), copyCheckHolds = new Map();
  let expiredVideos = [], editorTabs = [];
  const holdCopyCheck = async key => { const hold = copyCheckHolds.get(key); if (hold) { hold.reached(); await hold.release; } };
  const missingCloudFolders = new Set();
  const cloudFake = {
    requireFolder: async provider => { if (missingCloudFolders.has(provider)) throw new Error(`Kein Ordner in ${provider} gewählt`); return { id: "folder-" + provider }; },
    copyUnchanged: async (provider, item) => { cloudCalls.push({ call: "check", provider, itemId: item.itemId }); return true; },
    upload: async (provider, blob, filename) => { cloudCalls.push({ call: "upload", provider, filename, size: blob.size }); return { itemId: "item-" + provider, webUrl: "https://drive.example/" + provider, name: filename }; },
    createLink: async (provider, itemId, scope, options) => { cloudCalls.push({ call: "link", provider, itemId, scope, options }); return "https://share.example/" + scope; },
    invite: async (provider, itemId, options) => { cloudCalls.push({ call: "invite", provider, itemId, options });
      if (options.recipients.includes("refused@example.org")) throw Object.assign(new Error("Abgelehnt"), { blockDownload: options.blockDownload });
      return { url: "https://drive.example/" + provider, invited: options.recipients.slice(1), failed: options.recipients.slice(0, 1) }; },
    sharingFeatures: async provider => { cloudCalls.push({ call: "features", provider }); return { account: "business" }; },
    itemExists: async (provider, itemId) => { cloudCalls.push({ call: "check", provider, itemId }); if (itemCheckError) throw itemCheckError; return !missingItems.has(itemId); },
    status: async () => ({}), connect: async () => {}, disconnect: async () => {},
  };
  let folderError, recordingUpdateError, editorWait, editorReached, stopReturnsRecording = false, folderWait, folderReached, pageScriptWait, pageScriptReached;
  let countdownInBegin = false, countdownTabUnavailable = false, pageScriptsBlocked = false, captureDenied = false, captureError, navigateDuringCapture, switchTabDuringCapture, replaceDocumentDuringCapture = false, pageDocument = 1, heldProbe, handoffTabGone = false;
  const savedImages = [];
  const pageScripts = [];
  let barCreations = 0, barRemoved, barAttempt;
  let meetingTabs = [], goneTabs = new Set(), tabStreamFails = false, audioOnlyInfo, infoAnswers = [], infoUrls = [], tabCaptureFails = false, popupDocuments = [], holdPopup = false, importFailure = false, activeTab = { id: 1, windowId: 5, url: "https://fixture.test/", title: "Fixture" };
  const media = { id: "video", name: "Fixture", kind: "video", status: "finished", mimeType: "video/webm", bytes: 5, width: 640, height: 360, durationMs: 2000 };
  // Like bar-host.js: an intact bar stays as it is, a new one loads and reports back.
  async function placeBar(tabId, url) {
    if (barEmbedWait) { barEmbedReached?.(); await barEmbedWait; }
    if (barInTab === tabId) return "kept:" + new URLSearchParams(lastBarUrl.split("#")[1]).get("key");
    events.push("BAR_EMBED:" + tabId); lastBarUrl = url; barInTab = tabId;
    setTimeout(() => api("INIT_FLOATING_BAR", { barTabId: tabId }, { id: ID, url, tab: { id: tabId }, frameId: 4 }).catch(() => {}), 0);
    return true;
  }
  async function removeBarFrom(tabId) {
    if (barInTab !== tabId) return;
    events.push("BAR_CLOSE"); if (barRemoved) await barRemoved;
    barInTab = undefined;
  }
  const chrome = {
    runtime: { id: ID, getURL: path => EXT + path, getContexts: async filter => filter?.contextTypes?.includes("POPUP") ? popupDocuments : filter?.contextTypes?.includes("TAB") ? editorTabs : helperExists ? [{ contextType: "OFFSCREEN_DOCUMENT" }] : [],
      onMessage: { addListener() {} }, sendMessage: async message => {
        events.push(message.type);
        if (message.target === "popup") { events.push("POPUP_HIDE"); if (!holdPopup) popupDocuments = []; return { ok: true }; }
        if (message.target === "controls") return { ok: allowHide };
        // OwnScreen's own pages place the bar themselves (page-bar.js).
        if (message.target === "page-bar") {
          if (!ownPages.has(message.tabId)) return undefined;
          if (message.action === "show") return { result: await placeBar(message.tabId, message.url) };
          if (message.action === "destroy") { removeBarFrom(message.tabId); return { result: true }; }
          return undefined;
        }
        if (!["offscreen", "capture-controls"].includes(message.target)) return {};
        mediaRequests.push(message);
        if (message.target === "capture-controls") assert.equal(message.controllerTabId, 3);
        if (message.type === "SELECT_SOURCE" && message.hosted) {
          if (!displayPicker) return { ok: true, fallback: true, state: { ...engineState } };
          events.push("DISPLAY_PICKER");
          hostTabActive = false; // Chrome brings the chosen tab to the front.
          if (cancelSelection) { engineState.status = "idle"; return { ok: true, cancelled: true, state: { ...engineState } }; }
          const sourceMode = selectedSource || message.options.source;
          engineState = { ...engineState, status: "preparing", sourceReady: true, recordingId: null, sourceMode, settings: { ...message.options, source: sourceMode },
            sourceAudioAvailable: sourceAudio, microphoneAvailable: microphoneAudio };
          return { ok: true, state: { ...engineState }, chosenTabId: sourceMode === "tab" ? 1 : null };
        }
        if (message.type === "SELECT_SOURCE") {
          events.push("PICKER");
          if (cancelSelection) { engineState.status = "idle"; return { ok: true, cancelled: true, state: { ...engineState } }; }
          events.push("PREPARE");
          engineState = { ...engineState, status: "preparing", sourceMode: message.options.source, settings: message.options };
        }
        if (message.type === "PREPARE" && message.tabStream && tabStreamFails) return { ok: false, error: "Could not start tab capture" };
        if (message.type === "PREPARE") {
          if (message.options.source === "camera") assert.equal(message.cameraOnly, true);
          else assert.equal(message.streamId, message.tabStream ? "tab-stream" : "desktop-token");
          const sourceMode = selectedSource || message.options.source;
          engineState = { ...engineState, status: "preparing", sourceReady: true, recordingId: null, sourceMode, settings: { ...message.options, source: sourceMode },
            sourceAudioAvailable: sourceAudio, microphoneAvailable: microphoneAudio };
        }
        if (message.type === "SET_CAPTURE_REGION") engineState.settings = { ...engineState.settings, region: message.region };
        if (message.type === "BEGIN") {
          if (session.controlsHostMode === "tab") assert.equal(hostTabActive, false, "Restore the original browser tab before capture begins");
          if (countdownInBegin) {
            const countdown = { controllerTabId: 3, token: "countdown-test", seconds: engineState.settings.countdown };
            assert.ok((await api("COUNTDOWN_SHOW", countdown)).until > Date.now());
            await api("COUNTDOWN_HIDE", countdown);
            events.push("RECORDING_STARTED");
          }
          engineState.status = "recording";
          if (beginFailure) return { ok: false, error: "Begin acknowledgment missing" };
        }
        if (message.type === "PAUSE") {
          if (pauseReply) await pauseReply;
          engineState.status = "paused";
        }
        if (message.type === "RESUME") {
          engineState.status = "recording";
          if (resumeFailure) return { ok: false, error: "Resume acknowledgment missing" };
        }
        if (message.type === "SET_AUTO_STOP") engineState.settings = { ...engineState.settings, autoStopSeconds: message.seconds };
        if (message.type === "STOP") {
          if (stopReply) await stopReply; engineState.status = "idle";
          // Like the real recorder: the stop answer carries the finished recording.
          if (stopReturnsRecording) return { ok: true, state: { ...engineState }, recording: { id: engineState.recordingId } };
        }
        if (message.type === "SAVE_IMAGE") savedImages.push(message.sourceUrl);
        if (message.type === "SAVE_IMAGE") return { ok: true, recording: { ...media, id: "image", kind: "image", mimeType: "image/png" } };
        if (message.type === "COPY_IMAGE") { events.push("COPY_IMAGE"); return clipboardCopy; }
        return { ok: true, state: { ...engineState } };
      } },
    storage: { session: { get: async () => session, set: async value => { Object.assign(session, value); events.push("STORE"); }, remove: async keys => { for (const key of keys) delete session[key]; } },
      local: { get: async () => ({ captureSettings: settings, meetingDetection, audioOnlyInfo }), set: async value => {
        if ("audioOnlyInfo" in value) audioOnlyInfo = value.audioOnlyInfo;
        if (optOutWriteFails && value.captureSettings?.sourceAudioWarning === false) throw new Error("Storage unavailable");
        if (value.captureSettings) settings = value.captureSettings;
        if ("meetingDetection" in value) meetingDetection = value.meetingDetection;
      } } },
    action: { setBadgeText: async ({ text }) => { if (/^\d+$/.test(text)) events.push("COUNTDOWN_BADGE:" + text); }, setBadgeBackgroundColor: async () => {}, setTitle: async () => {},
      setPopup: async ({ popup }) => { events.push(popup ? "POPUP_ENABLE" : "POPUP_DISABLE"); },
      openPopup: async () => { events.push("OPEN_POPUP"); }, onClicked: { addListener(listener) { actionClicked = listener; } } },
    offscreen: { createDocument: async () => {} },
    windows: { get: async id => { if (id === 2 && !controlsExist) throw new Error("Window missing"); return { id }; }, update: async (id, settings) => { if (id === 2 && !controlsExist) throw new Error("Window missing"); events.push(id === 2 ? settings.state === "minimized" ? "MINIMIZE" : "SHOW" : "NORMAL_FOCUS"); },
      create: async options => {
        if (options.url.startsWith(EXT + "audio-only-info.html?")) {
          events.push("AUDIO_ONLY_INFO");
          const url = new URL(options.url), { choice, dontShowAgain = false } = infoAnswers.shift() || {};
          infoUrls.push(url);
          if (choice) setTimeout(() => api("AUDIO_ONLY_INFO_CHOICE", { token: url.searchParams.get("token"), choice, dontShowAgain }, { id: ID, url: url.href, tab: { id: 16, windowId: 15 }, frameId: 0 }), 0);
          return { id: 15, tabs: [{ id: 16 }] };
        }
        if (options.url.startsWith(EXT + "audio-warning.html?")) {
          events.push("AUDIO_WARNING");
          const url = new URL(options.url), answer = audioChoices.shift();
          warningUrls.push(url);
          const { choice, dontShowAgain = false } = typeof answer === "object" ? answer : { choice: answer };
          if (choice === "retry" && answer?.fixesAudio !== false) sourceAudio = true;
          setTimeout(() => choice === "close" ? removedWindow(13)
            : api("AUDIO_WARNING_CHOICE", { token: url.searchParams.get("token"), choice, dontShowAgain }, { id: ID, url: url.href, tab: { id: 14, windowId: 13 }, frameId: 0 }), 0);
          return { id: 13, tabs: [{ id: 14 }] };
        }
        // The bar must never become a window; counted so tests can tell.
        if (options.url.endsWith("floatingbar.html")) { events.push("BAR_CREATE"); barCreations++; return { id: 6, tabs: [{ id: 7 }] }; }
        events.push(options.state === "minimized" && options.focused === false ? "CONTROL_CREATE_HIDDEN" : "CONTROL_CREATE_VISIBLE"); controlCreations++; if (controlsCreated) await controlsCreated; controlsExist = true; return { id: 2, tabs: [{ id: 3 }] };
      },
      remove: async id => { if (id === 2) { controlsExist = false; hostTabExists = false; events.push("LEGACY_CLOSE"); await removedWindow(2); } if (id === 10) events.push("COUNTDOWN_POPUP_HIDE"); }, getAll: async () => [{ id: 5, type: "normal" }], getLastFocused: async () => ({ id: 5, type: "normal" }),
      onFocusChanged: { addListener(listener) { focusChanged = listener; } }, onRemoved: { addListener(listener) { removedWindow = listener; } } },
    tabs: { get: async id => {
      if (goneTabs.has(id)) throw new Error("Tab missing");
      if (id === 8 && handoffTabGone) throw new Error("Tab missing");
      if (id === 3) { if (!hostTabExists) throw new Error("Tab missing"); return { id: 3, windowId: hostTabWindow, active: hostTabActive }; }
      return { ...activeTab, active: !hostTabActive };
    },
      query: async filter => filter?.url ? (assert.deepEqual(filter.url, MEETING_ORIGINS), meetingTabs) : filter?.active ? [hostTabActive ? { id: 3, windowId: hostTabWindow, active: true } : { ...activeTab, active: true }] : [{ ...activeTab, active: !hostTabActive }, ...(hostTabExists ? [{ id: 3, windowId: hostTabWindow, active: hostTabActive }] : [])],
      create: async value => {
        if (value.url === EXT + "controls.html") {
          events.push("CONTROL_TAB_CREATE"); hostTabCreations++; hostTabExists = true; hostTabWindow = value.windowId; hostTabActive = value.active === true; hostTabPinned = value.pinned === true;
          await api("CONTROLS_READY", { controllerTabId: 3 });
          return { id: 3, windowId: hostTabWindow, active: hostTabActive };
        }
        openedTabs.push(value.url);
        if (value.url.includes("editor.html?id=") && editorWait) { editorReached?.(); await editorWait; }
        events.push(value.url === "about:blank" ? "CREATE_BLANK" : value.url.endsWith("/library.html") ? "LIBRARY" : "EDITOR"); return { id: 8, url: value.url };
      },
      update: async (id, value) => {
        if (value.url) { events.push(value.url.includes("?view=recordings") ? "LIBRARY" : "NAVIGATE_IMPORT"); navigations.push(value.url); if (importFailure) throw new Error("Recorder unavailable"); }
        if (value.active) {
          hostTabActive = id === 3; events.push(hostTabActive ? "TAB_ACTIVATE_HOST" : "TAB_RESTORE");
          activatedTab?.({ tabId: id, windowId: 5 });
        }
        return id === 3 ? { id: 3, windowId: hostTabWindow, active: hostTabActive } : { ...activeTab, active: !hostTabActive };
      },
      captureVisibleTab: async () => {
        // Without the activeTab grant Chrome refuses pages the extension may not script.
        if (captureDenied) throw new Error("Either the '<all_urls>' or 'activeTab' permission is required.");
        if (captureError) throw new Error(captureError);
        if (navigateDuringCapture) activeTab = { ...activeTab, url: navigateDuringCapture };
        // Chrome shows another tab for the moment of the capture and then the chosen tab again.
        if (switchTabDuringCapture) { activatedTab?.({ tabId: switchTabDuringCapture, windowId: 5 }); activatedTab?.({ tabId: activeTab.id, windowId: 5 }); }
        if (replaceDocumentDuringCapture) pageDocument++;
        return "data:image/png;base64,AAAA";
      },
      onActivated: { addListener(listener) { activatedTab = listener; } }, onUpdated: { addListener(listener) { updatedTab = listener; } }, onRemoved: { addListener(listener) { removedTab = listener; } } },
    desktopCapture: { chooseDesktopMedia: (sources, targetTab, callback) => {
      assert.equal(targetTab.id, 3);
      assert.equal(hostTabActive, true, "Chrome needs a visible parent tab for its native chooser");
      assert.equal(targetTab.url, EXT + "controls.html");
      pickerRequest = { sources: [...sources], targetTab };
      events.push("PICKER");
      setTimeout(() => Promise.resolve(pickerWait).then(() => callback(cancelSelection ? "" : "desktop-token", { canRequestAudioTrack: sources.includes("audio") })), 0);
      return 12;
    }, cancelChooseDesktopMedia: () => {} },
    tabCapture: { getMediaStreamId: async request => { events.push("TAB_TOKEN"); tabCaptureRequest = request; if (tabCaptureFails) throw new Error("Extension has not been invoked for the current page"); return "tab-stream"; } },
    scripting: { executeScript: async params => {
      // Chrome refuses scripts in extension pages, OwnScreen's own included.
      if (ownPages.has(params.target.tabId)) throw new Error("Cannot access a chrome-extension:// URL of different extension");
      if (typeof params.args?.[0] === "string" && params.args[0].startsWith(EXT + "floatingbar.html#tab=")) {
        if (!embedAllowed) throw new Error("The fixture page does not allow the bar");
        return [{ result: await placeBar(params.target.tabId, params.args[0]) }];
      }
      if (heldProbe?.tabId === params.target.tabId && !params.files) await heldProbe.wait;
      // Chrome pages and the Web Store refuse every extension script.
      const refused = params.target.tabId === activeTab.id && (pageScriptsBlocked || !/^(https?|file):/.test(activeTab.url || ""));
      if (params.files?.includes("bar-host.js") && barAttempt) { const { wait, reached } = barAttempt; barAttempt = null; reached(); await wait; }
      if (refused) throw new Error("Cannot access contents of the page");
      if (params.target.tabId === activeTab.id) pageScripts.push(params.files?.join() || "func");
      // Like Chrome, every injection result names the document it ran in.
      if (params.func && String(params.func).replace(/\s/g, "") === "()=>true") return [{ result: true, documentId: "document-" + pageDocument }];
      if (params.files?.includes("content.js") && pageScriptWait) { pageScriptReached?.(); await pageScriptWait; }
      if (params.files) return [];
      if (String(params.func).includes("__ownscreenMeetingPrompt")) { events.push("MEETING_PROMPT_CLOSE:" + params.target.tabId); return []; }
      if (String(params.func).includes("__ownscreenBarHost?.destroy")) { await removeBarFrom(params.target.tabId); return []; }
      if (params.func === renderRecordingCountdown) {
        if (countdownTabUnavailable) throw new Error("The fixture does not allow scripts");
        events.push("COUNTDOWN_TAB_SHOW");
        assert.equal(params.target.tabId, 1);
        return [{ result: Date.now() + params.args[0].seconds * 1000 }];
      }
      if (params.func === removeRecordingCountdown) { events.push("COUNTDOWN_TAB_HIDE"); return []; }
      if (params.func === showClipboardNotice) { events.push("CLIPBOARD_NOTICE"); clipboardNotices.push({ tabId: params.target.tabId, text: params.args[0], ok: params.args[1] }); return [{ result: true }]; }
      if (params.args?.[0] === "selectRegion") { events.push("SELECT_REGION"); return [{ result: regionSelection }]; }
      return [{ result: { width: 800, height: 600, totalHeight: 600, x: 0, y: 0 } }];
    } },
    commands: { onCommand: { addListener(listener) { shortcutCommand = listener; } } }, downloads: { download: async () => 1 },
  };
  configureChrome(chrome);
  const context = vm.createContext({ chrome, messageRecording: record => record, ExtensionStore: { get: async id => ({ ...media, id }), remove: async id => { removedRecordings.push(id); },
    list: async () => [{ ...media }, ...expiredVideos.map(item => ({ ...item }))],
    removeExpiredVideos: async (cutoff, isProtected) => {
      const removed = expiredVideos.filter(item => canExpireVideo(item, cutoff) && !isProtected(item.id, item)).map(item => item.id);
      expiredVideos = expiredVideos.filter(item => !removed.includes(item.id));
      return removed;
    },
    blob: async () => new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: media.mimeType }),
    readRange: async (_id, start, end) => new Uint8Array([1, 2, 3, 4, 5].slice(start, end)),
    update: async (id, changes) => {
      if (recordingUpdateError) throw recordingUpdateError;
      Object.assign(media, changes); return { ...media, id };
    } },
    COUNTDOWN_SECONDS, MEETING_ORIGINS, RECORDING_RETENTION_KEY, isMeetingUrl, missingAudio, badgeTime, tabRegionAudioOf, ECHO_CANCELLATION_KEY, echoCancellationEnabled,
    canExpireVideo, externalCopyConfirmed, normalizeRecordingRetention, folderCopyExists: async (record, blob) => {
      await holdCopyCheck(record.folderFile);
      return blob instanceof Blob && folderCopies.has(record.folderFile);
    },
    CLOUD_DESTINATIONS, CLOUD_PROVIDERS, createCloudStorage: () => cloudFake, finalizeWebm, isFinishedVideo, screenshotSaveDestination, writeRecordingToFolder: async (recording, blob) => {
      if (folderError) throw folderError;
      if (folderWait) { folderReached?.(); await folderWait; }
      folderExports.push({ id: recording.id, blob });
      return recording.name + (blob.type.includes("mp4") ? ".mp4" : ".webm");
    },
    normalizeOptions: input => ({ source: "tab", ...input }), normalizePreferences, safeFilename: () => "fixture.webm", safeFolderName, translateText, crypto: webcrypto, URL, URLSearchParams,
    removeRecordingCountdown, renderRecordingCountdown, showClipboardNotice, renameRecording, ...recordingLinks,
    installGlobalErrorLogging, recordDiagnostic,
    desktopJoinedRoom, createBackgroundCloud, createBackgroundScreenshots, createBackgroundRetention, createBackgroundSync,
    btoa: value => Buffer.from(value, "binary").toString("base64"), setTimeout, clearTimeout, setInterval, clearInterval, console });
  const source = (await readFile(new URL("../chrome-extension/background.js", import.meta.url), "utf8"))
    .replace(/^import[^\n]+\n/gm, "") + "\nglobalThis.engineTest={handle,ready,cleanExpiredRecordings,getState:()=>state,settled:()=>!queuedPopupStart&&!operation,menusSettled:()=>contextMenuUpdate};";
  vm.runInContext(source, context); await context.engineTest.ready;
  const sender = { id: ID, url: EXT + "controls.html", tab: { id: 3 }, frameId: 0 };
  const api = (type, values = {}, customSender = sender) => context.engineTest.handle({ type, ...values }, customSender);
  const prepare = async (options, actualSource = options.source) => {
    events.push('PICKER');
    if (cancelSelection) {
      engineState = { ...engineState, status: 'idle', sourceReady: false };
      await api('CONTROL_CAPTURE_STATE', { controllerTabId: 3, state: engineState });
      return { cancelled: true, state: context.engineTest.getState() };
    }
    events.push('PREPARE');
    engineState = { ...engineState, status: 'preparing', sourceReady: true, sourceMode: actualSource,
      settings: { ...options, source: actualSource }, sourceAudioAvailable: sourceAudio, microphoneAvailable: microphoneAudio };
    await api('CONTROL_CAPTURE_STATE', { controllerTabId: 3, state: engineState });
    return api('START_PREPARED_RECORDING');
  };
  const settled = async () => {
    const until = Date.now() + 3000;
    while (!context.engineTest.settled()) {
      if (Date.now() >= until) throw new Error("Start did not settle: " + JSON.stringify(context.engineTest.getState()));
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    return context.engineTest.getState();
  };
  const start = async options => {
    await api('START_RECORDING', { options });
    const state = await settled();
    if (state.error) throw new Error(state.error);
    return { state, cancelled: state.status === "idle" && !state.sourceReady };
  };
  return { missingCloudFolders, openedTabs, events, session, media, mediaRequests, navigations, clipboardNotices, setClipboardCopy: value => { clipboardCopy = value; }, api, start, prepare, settled, focusControls: () => { focusChanged(2); activatedTab?.({ tabId: 3, windowId: 5 }); }, activateHost: () => chrome.tabs.update(3, { active: true }), leaveHost: () => { hostTabActive = false; }, removeHost: () => { hostTabExists = false; return removedTab(3); }, hostTabActive: () => hostTabActive, hostTabPinned: () => hostTabPinned, hostTabCreations: () => hostTabCreations, holdPicker: value => { pickerWait = value; }, pickerRequest: () => pickerRequest, setSelectionMode: value => { selectedSource = value; }, setRegionSelection: value => { regionSelection = value; }, tabCaptureRequest: () => tabCaptureRequest,
    folderExports, removedRecordings, cloudCalls, missingItems, setItemCheckError: error => { itemCheckError = error; }, folderCopies, setExpiredVideos: items => { expiredVideos = items; }, expiredVideos: () => expiredVideos,
    updateExpiredVideo: (id, changes) => { expiredVideos = expiredVideos.map(item => item.id === id ? { ...item, ...changes } : item); },
    openEditorTab: id => { editorTabs = [...editorTabs, { contextType: "TAB", documentUrl: EXT + "editor.html?id=" + id }]; },
    holdCopyCheck: key => { let release, reached; const held = new Promise(resolve => { reached = resolve; }); copyCheckHolds.set(key, { release: new Promise(resolve => { release = resolve; }), reached }); return { held, release: () => release() }; },
    cleanExpiredRecordings: context.engineTest.cleanExpiredRecordings, setFolderError: error => { folderError = error; },
    setRecordingUpdateError: error => { recordingUpdateError = error; }, clickAction: () => actionClicked(activeTab), stopShortcut: () => shortcutCommand("stop-recording"),
    state: context.engineTest.getState, setHide: value => { allowHide = value; }, setPause: value => { pauseReply = value; }, setResumeFailure: value => { resumeFailure = value; },
    setBeginFailure: value => { beginFailure = value; }, setStop: value => { stopReply = value; }, setHelperExists: value => { helperExists = value; },
    makeControlsMissing: wait => { controlsExist = false; controlsCreated = wait; }, controlCreations: () => controlCreations,
    cancelSelection: (value = true) => { cancelSelection = value; }, resetController: () => { engineState = { status: "idle", elapsedMs: 0, startedAt: 0 }; }, removeControls: () => removedWindow(2),
    popupSender: { id: ID, url: EXT + "popup.html", documentId: "popup-document", frameId: 0 },
    openPopup: () => { popupDocuments = [{ contextType: "POPUP", documentId: "popup-document" }]; },
    holdPopup: () => { holdPopup = true; }, openMeetingTab: tab => { meetingTabs.push(tab); }, answerAudioOnlyInfo: (...answers) => { infoAnswers = answers; }, infoUrls: () => infoUrls, audioOnlyInfo: () => audioOnlyInfo, failTabCapture: () => { tabCaptureFails = true; }, skipAudioOnlyInfo: () => { audioOnlyInfo = false; }, failTabStream: () => { tabStreamFails = true; }, closeTab: id => { goneTabs.add(id); }, closeWindow: id => removedWindow(id), closePopup: () => { popupDocuments = []; }, setActiveTab: tab => { activeTab = tab; }, blockPageScripts: () => { pageScriptsBlocked = true; }, pageScripts, denyCapture: () => { captureDenied = true; }, failCapture: message => { captureError = message; }, navigateDuringCapture: url => { navigateDuringCapture = url; }, switchTabDuringCapture: id => { switchTabDuringCapture = id; }, replaceDocumentDuringCapture: () => { replaceDocumentDuringCapture = true; }, savedImages, shortcut: (command, tab) => shortcutCommand(command, tab), holdTargetProbe: (tabId, wait) => { heldProbe = { tabId, wait }; },
    barCreations: () => barCreations, savedSettings: () => settings, 
    holdBarRemoval: value => { barRemoved = value; }, holdBarAttempt: (wait, reached) => { barAttempt = { wait, reached }; },
    setImportFailure: value => { importFailure = value; }, closeHandoffTab: () => { handoffTabGone = true; },
    useCountdown: ({ blockedTab = false } = {}) => { countdownInBegin = true; countdownTabUnavailable = blockedTab; },
    setSourceAudio: value => { sourceAudio = value; }, barUrl: () => lastBarUrl, activateTab: async id => { await activatedTab?.({ tabId: id, windowId: 5 }); await new Promise(resolve => setTimeout(resolve, 30)); }, useDisplayPicker: (value = true) => { displayPicker = value; }, answerAudioWarning: (...choices) => { audioChoices = choices; }, failOptOutWrite: () => { optOutWriteFails = true; }, warningUrls: () => warningUrls, setMicrophoneAudio: value => { microphoneAudio = value; }, enableMeetings: () => { meetingDetection = true; }, disableMeetings: () => { meetingDetection = false; }, meetingDetection: () => meetingDetection, saveSettings: value => { settings = value; }, allowEmbeddedBar: (value = true) => { embedAllowed = value; }, holdBarEmbed: (value, reached) => { barEmbedWait = value; barEmbedReached = reached; }, holdEditorOpen: (value, reached) => { editorWait = value; editorReached = reached; }, stopReturnsRecording: () => { stopReturnsRecording = true; }, holdFolderWrite: (value, reached) => { folderWait = value; folderReached = reached; }, holdScreenshotPage: (value, reached) => { pageScriptWait = value; pageScriptReached = reached; },
    barSender: { id: ID, url: EXT + "floatingbar.html#tab=9&key=old", tab: { id: 9 }, frameId: 4 },
    placedBar: () => ({ id: ID, url: lastBarUrl, tab: { id: barInTab }, frameId: 4 }), barTab: () => barInTab,
    openOwnPage: tab => { ownPages.add(tab.id); activeTab = tab; },
    loadTab: async tab => { activeTab = tab; await updatedTab?.(tab.id, { status: "complete" }, { ...tab, active: true }); await new Promise(resolve => setTimeout(resolve, 30)); }, menusSettled: context.engineTest.menusSettled };
}

test("restored context menus survive worker wakes and a queued disable removes all six items", async () => {
  const ids = ["visible", "fullpage", "region", "screen", "edit", "record"].map(id => "recorder-" + id);
  const menus = new Map(ids.map(id => [id, { title: "Old title" }]));
  const calls = [];
  let preferences = { showContextMenu: true }, onInstalled, onChanged;
  const run = await background({}, {}, chrome => {
    chrome.runtime.onInstalled = { addListener(listener) { onInstalled = listener; } };
    chrome.storage.onChanged = { addListener(listener) { onChanged = listener; } };
    chrome.storage.local.get = async () => ({ recorderPreferences: preferences });
    chrome.scripting.unregisterContentScripts = async () => {};
    chrome.contextMenus = {
      onClicked: { addListener() {} },
      create({ id, ...properties }, callback) {
        calls.push(["create", id]);
        setImmediate(() => {
          if (menus.has(id)) chrome.runtime.lastError = { message: `Cannot create item with duplicate id ${id}` };
          else menus.set(id, properties);
          callback();
          delete chrome.runtime.lastError;
        });
      },
      update: async (id, properties) => {
        calls.push(["update", id]);
        menus.set(id, properties);
      },
      removeAll: async () => {
        calls.push(["removeAll"]);
        menus.clear();
      },
    };
  });
  const setPreference = showContextMenu => {
    const oldValue = preferences;
    preferences = { showContextMenu };
    onChanged({ recorderPreferences: { oldValue, newValue: preferences } }, "local");
  };

  await run.menusSettled();
  assert.deepEqual(calls, [], "waking an existing worker should leave Chrome's stored menus alone");
  onInstalled({ reason: "update" });
  await run.menusSettled();
  assert.deepEqual(calls, ids.flatMap(id => [["create", id], ["update", id]]));
  assert.ok([...menus.values()].every(({ title }) => title.startsWith("OwnScreen · ")));

  calls.length = 0;
  onInstalled({ reason: "update" });
  await new Promise(resolve => setImmediate(resolve));
  setPreference(false);
  await run.menusSettled();
  assert.deepEqual(calls, [...ids.flatMap(id => [["create", id], ["update", id]]), ["removeAll"]]);
  assert.equal(menus.size, 0);

  setPreference(true);
  await run.menusSettled();
  assert.deepEqual([...menus.keys()], ids);
});

test("context menu entries follow the interface language", async () => {
  const menus = new Map();
  let language = "en", onInstalled, onChanged;
  const run = await background({}, {}, chrome => {
    chrome.runtime.onInstalled = { addListener(listener) { onInstalled = listener; } };
    chrome.storage.onChanged = { addListener(listener) { onChanged = listener; } };
    chrome.storage.local.get = async () => ({ recorderPreferences: { showContextMenu: true }, captureDeskLanguage: language });
    chrome.scripting.unregisterContentScripts = async () => {};
    chrome.contextMenus = {
      onClicked: { addListener() {} },
      create({ id, ...properties }, callback) {
        setImmediate(() => {
          if (menus.has(id)) chrome.runtime.lastError = { message: `Cannot create item with duplicate id ${id}` };
          else menus.set(id, properties);
          callback();
          delete chrome.runtime.lastError;
        });
      },
      update: async (id, properties) => { menus.set(id, properties); },
      removeAll: async () => { menus.clear(); },
    };
  });
  onInstalled({ reason: "update" });
  await run.menusSettled();
  assert.equal(menus.get("recorder-region").title, "OwnScreen · Select an area");
  assert.equal(menus.get("recorder-screen").title, "OwnScreen · Record a screen or window");
  language = "de";
  onChanged({ captureDeskLanguage: { oldValue: "en", newValue: "de" } }, "local");
  await run.menusSettled();
  assert.equal(menus.get("recorder-region").title, "OwnScreen · Bereich auswählen");
});

test("the toolbar tooltip of a running recording follows the interface language", async () => {
  const titles = [];
  let language = "en", onChanged;
  await background({ status: "recording" }, {}, chrome => {
    chrome.storage.onChanged = { addListener(listener) { onChanged = listener; } };
    const get = chrome.storage.local.get;
    chrome.storage.local.get = async keys => ({ ...await get(keys), captureDeskLanguage: language });
    chrome.action.setTitle = async ({ title }) => { titles.push(title); };
  });
  onChanged({ captureDeskLanguage: { oldValue: "de", newValue: "en" } }, "local");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(titles.at(-1), "OwnScreen · Stop recording");
  language = "fr";
  onChanged({ captureDeskLanguage: { oldValue: "en", newValue: "fr" } }, "local");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(titles.at(-1), "OwnScreen · Arrêter l’enregistrement");
});

test("the countdown appears on an available tab before the recorder starts", async () => {
  const run = await background();
  run.useCountdown();
  await run.start({ source: "tab", countdown: 4, controlBar: false });
  assert.deepEqual(run.events.filter(event => event.startsWith("COUNTDOWN_") || event === "RECORDING_STARTED"),
    ["COUNTDOWN_TAB_SHOW", "COUNTDOWN_TAB_HIDE", "RECORDING_STARTED"]);
});
test("window and screen recordings also count down inside the visible page, never in a window", async () => {
  for (const source of ["window", "screen"]) {
    const run = await background();
    run.useCountdown();
    await run.start({ source, countdown: 3, controlBar: false });
    assert.deepEqual(run.events.filter(event => event.startsWith("COUNTDOWN_TAB") || event === "RECORDING_STARTED"),
      ["COUNTDOWN_TAB_SHOW", "COUNTDOWN_TAB_HIDE", "RECORDING_STARTED"]);
  }
});
test("audio-only recordings count down in the visible page too", async () => {
  const run = await background();
  run.useCountdown();
  await run.start({ source: "screen", audioOnly: true, systemAudio: true, countdown: 4, controlBar: false });
  assert.deepEqual(run.events.filter(event => event.startsWith("COUNTDOWN_TAB") || event === "RECORDING_STARTED"),
    ["COUNTDOWN_TAB_SHOW", "COUNTDOWN_TAB_HIDE", "RECORDING_STARTED"]);
});
test("audio only on a meeting tab without Chrome's dialog still counts down", async () => {
  const run = await background();
  run.setActiveTab({ id: 1, windowId: 5, url: "https://meet.google.com/abc-defg-hij", title: "Meet" });
  run.useCountdown();
  run.openPopup(); await run.api("INIT_POPUP", {}, run.popupSender);
  await run.start({ source: "screen", audioOnly: true, systemAudio: true, countdown: 4, controlBar: false });
  assert.equal(run.events.includes("PICKER"), false);
  assert.deepEqual(run.events.filter(event => event.startsWith("COUNTDOWN_TAB") || event === "RECORDING_STARTED"),
    ["COUNTDOWN_TAB_SHOW", "COUNTDOWN_TAB_HIDE", "RECORDING_STARTED"]);
});
test("a page that accepts no script counts down on the toolbar symbol", async () => {
  const run = await background();
  run.useCountdown({ blockedTab: true });
  await run.start({ source: "screen", countdown: 3, controlBar: false });
  assert.ok(run.events.includes("COUNTDOWN_BADGE:3"));
  assert.ok(run.events.indexOf("COUNTDOWN_BADGE:3") < run.events.indexOf("RECORDING_STARTED"));
  assert.ok(!run.events.includes("COUNTDOWN_TAB_SHOW"));
});

test("a requested control bar opens inside the page only after recording begins", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "tab" }); run.setActiveTab({ id: 9, windowId: 5, url: "https://other.test/" }); await run.api("SHOW_FLOATING_BAR");
  assert.ok(run.events.indexOf("BAR_EMBED:9") > run.events.indexOf("BEGIN"));
  assert.equal(run.state().barVisible, true); assert.equal(run.barCreations(), 0);
  const initialized = await run.api("INIT_FLOATING_BAR", { barTabId: 9 }, run.placedBar());
  assert.equal(initialized.barSafe, true);
});
test("one toolbar Start opens Chrome selection and begins without showing another setup window", async () => {
  const run = await background(); run.openPopup();
  const popup = await run.api("INIT_POPUP", {}, run.popupSender);
  const result = await run.api("START_RECORDING", { popupSession: popup.popupSession, options: { source: "window", systemAudio: true } }, run.popupSender);
  assert.equal(result.accepted, true);
  await run.settled();
  assert.equal(run.state().status, "recording");
  assert.equal(run.state().captureSetup, false);
  assert.equal(run.pickerRequest().targetTab.id, 3);
  assert.equal(run.pickerRequest().sources[0], "window");
  assert.ok(run.pickerRequest().sources.includes("tab") && run.pickerRequest().sources.includes("screen") && run.pickerRequest().sources.includes("audio"));
  assert.equal(run.events.filter(event => event === "PICKER").length, 1);
  assert.ok(run.events.indexOf("POPUP_HIDE") < run.events.indexOf("PICKER"));
  assert.ok(run.events.indexOf("PICKER") < run.events.indexOf("PREPARE"));
  assert.ok(run.events.indexOf("PREPARE") < run.events.indexOf("BEGIN"));
  assert.ok(!run.events.includes("SHOW") && !run.events.includes("CONTROL_CREATE_VISIBLE"));
});
test("a first recording creates a tab in the existing window and restores the original page", async () => {
  const run = await background();
  run.makeControlsMissing();
  await run.start({ source: "tab", systemAudio: false, controlBar: false });
  assert.equal(run.controlCreations(), 0);
  assert.equal(run.hostTabCreations(), 1);
  assert.equal(run.hostTabActive(), false);
  assert.ok(run.events.includes("CONTROL_TAB_CREATE"));
  assert.ok(!run.events.includes("CONTROL_CREATE_VISIBLE") && !run.events.includes("SHOW"));
  assert.equal(run.pickerRequest().sources.includes("audio"), false);
  assert.equal(run.state().status, "recording");
});
test("canceling Chrome selection preserves options and the next single Start records", async () => {
  const run = await background();
  run.cancelSelection();
  const options = { source: "window", microphone: false, resolution: 720, saveDestination: "local", controlBar: false };
  const cancelled = await run.start(options);
  assert.equal(cancelled.cancelled, true);
  assert.equal(run.state().popupHidden, false);
  assert.equal(run.events.includes("BEGIN"), false);
  assert.equal(run.savedSettings().resolution, 720);
  // Pages that follow a start (the welcome page) learn that this idle ends it.
  assert.equal(run.state().startAbandoned, true);
  run.cancelSelection(false);
  await run.start(options);
  assert.equal(run.state().status, "recording");
  assert.equal(run.state().startAbandoned, false);
  assert.equal(run.events.filter(event => event === "PICKER").length, 2);
  assert.equal(run.events.filter(event => event === "BEGIN").length, 1);
  assert.ok(!run.events.includes("SHOW") && !run.events.includes("CONTROL_CREATE_VISIBLE"));
});
test("capture-host focus during source selection never pauses the uninitialized engine", async () => {
  const run = await background();
  let choose;
  run.holdPicker(new Promise(resolve => { choose = resolve; }));
  await run.api("START_RECORDING", { options: { source: "window", controlBar: false } });
  const until = Date.now() + 1000;
  while (!run.events.includes("PICKER")) {
    if (Date.now() >= until) throw new Error("Native source selection did not begin");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(run.state().status, "selecting");
  run.focusControls();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(run.events.includes("PAUSE"), false);
  assert.equal(run.state().error, "");
  choose();
  await run.settled();
  assert.equal(run.state().status, "recording");
});
test("the capture tab is pinned and visiting it does not pause a live recording", async () => {
  const run = await background();
  await run.start({ source: "window", controlBar: false });
  assert.equal(run.hostTabPinned(), true);
  assert.equal(run.hostTabActive(), false);
  await run.activateHost();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(run.state().status, "recording");
  assert.ok(!run.events.includes("PAUSE"));
});
test("closing the capture tab reports interruption and retains the recording identity", async () => {
  const run = await background({ status: "recording", sourceMode: "window", engineContext: "controls", recordingId: "video", hostOnly: true }, { controlsHostMode: "tab", controlsWindowId: undefined });
  await run.removeHost();
  assert.equal(run.state().status, "error");
  assert.equal(run.state().recordingId, "video");
  assert.equal(run.state().popupHidden, false);
  assert.match(run.state().error, /Tab.*geschlossen/);
});
test("a stale hidden-popup flag cannot make the paused recording menu inaccessible", async () => {
  const run = await background({ status: "paused", sourceMode: "screen", engineContext: "controls", hostOnly: true, popupHidden: true });
  run.openPopup();
  const opened = await run.api("INIT_POPUP", {}, run.popupSender);
  assert.equal(opened.popupSafe, true);
  assert.equal(opened.state.popupHidden, false);
});
test("prepared capture can only begin from the registered persistent controls", async () => {
  const run = await background({ status: "preparing", sourceReady: true, engineContext: "controls", sourceMode: "screen", settings: { source: "tab" } });
  await assert.rejects(run.api("START_PREPARED_RECORDING", {}, { id: ID, url: EXT + "editor.html" }), /capture controller/);
  assert.ok(!run.events.includes("BEGIN"));
});
test("window capture removes an old bar before source selection and places a fresh one after BEGIN", async () => {
  const run = await background({}, EMBEDDED_BAR);
  run.allowEmbeddedBar();
  await run.start({ source: "window" }); await run.api("SHOW_FLOATING_BAR");
  assert.ok(run.events.indexOf("BAR_CLOSE") < run.events.indexOf("PICKER"));
  assert.ok(run.events.indexOf("BAR_EMBED:1") > run.events.indexOf("BEGIN"));
  assert.equal(run.state().barVisible, true); assert.equal(run.barCreations(), 0);
});
test("screen capture shows the requested bar after BEGIN without pausing", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "screen" }); await run.api("SHOW_FLOATING_BAR");
  assert.ok(run.events.indexOf("BAR_EMBED:1") > run.events.indexOf("BEGIN"));
  assert.equal(run.state().status, "recording"); assert.equal(run.state().barVisible, true);
  assert.ok(!run.events.includes("PAUSE"));
});
test("screen resume keeps the visible bar and a foreign bar cannot control capture", async () => {
  const run = await background({ status: "paused", sourceMode: "screen", engineContext: "controls", hostOnly: true, barVisible: true }, EMBEDDED_BAR);
  run.allowEmbeddedBar();
  await run.api("RESUME_RECORDING", { barTabId: 9 }, run.barSender);
  assert.equal(run.state().status, "recording"); assert.equal(run.state().barVisible, true);
  assert.ok(!run.events.includes("BAR_CLOSE"));
  await assert.rejects(run.api("PAUSE_RECORDING", { barTabId: 8 }, { ...run.barSender, tab: { id: 8 } }), /bar|Steuerleiste/);
});
test("the disabled control-bar preference shows no bar and explicit stop closes only the bar", async () => {
  const disabled = await background();
  disabled.allowEmbeddedBar();
  await disabled.start({ source: "tab", controlBar: false });
  assert.ok(!disabled.events.some(event => event.startsWith("BAR_EMBED"))); assert.equal(disabled.barCreations(), 0);
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "tab" }); run.setActiveTab({ id: 9, windowId: 5, url: "https://other.test/" }); await run.api("SHOW_FLOATING_BAR");
  await run.api("STOP_RECORDING", { barTabId: 9 }, run.placedBar());
  assert.equal(run.state().status, "idle"); assert.equal(run.state().barVisible, false);
  assert.ok(run.events.includes("BAR_CLOSE"));
});
test("a live bar-off preference persists and cannot be reverted by old engine settings", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "tab", controlBar: true }); run.setActiveTab({ id: 9, windowId: 5, url: "https://other.test/" }); await run.api("SHOW_FLOATING_BAR");
  await run.api("SET_CONTROL_BAR", { enabled: false });
  assert.equal(run.savedSettings().controlBar, false);
  await run.api("GET_STATE"); await run.api("PAUSE_RECORDING");
  assert.equal(run.state().controlBarEnabled, false); assert.equal(run.state().barVisible, false);
  assert.equal(run.events.filter(event => event.startsWith("BAR_EMBED")).length, 1);
  await run.api("SET_CONTROL_BAR", { enabled: true });
  // The paused controls are in front, where no bar may live; asked again on
  // the page, it shows there.
  assert.equal(run.savedSettings().controlBar, true); assert.equal(run.state().barVisible, false);
  run.leaveHost(); await run.api("SHOW_FLOATING_BAR");
  assert.equal(run.state().barVisible, true); assert.equal(run.barCreations(), 0);
});
test("rapid show-bar requests place one bar and a live screen recording shows it without pausing", async () => {
  const run = await background({ status: "paused", sourceMode: "tab", engineContext: "controls" });
  run.allowEmbeddedBar();
  await Promise.all([run.api("SHOW_FLOATING_BAR"), run.api("SHOW_FLOATING_BAR")]);
  assert.equal(run.events.filter(event => event.startsWith("BAR_EMBED")).length, 1);
  const screen = await background({ status: "recording", sourceMode: "screen", engineContext: "controls" });
  screen.allowEmbeddedBar();
  await screen.api("SHOW_FLOATING_BAR");
  assert.equal(screen.state().status, "recording"); assert.equal(screen.state().barVisible, true);
  assert.ok(!screen.events.includes("PAUSE"));
});
test("a recording stopped while the bar loads leaves no late visible bar", async () => {
  const run = await background({ status: "paused", sourceMode: "tab", engineContext: "controls", recordingId: "video" });
  run.allowEmbeddedBar();
  let finish; run.holdBarEmbed(new Promise(resolve => { finish = resolve; }));
  const showing = run.api("SHOW_FLOATING_BAR");
  await new Promise(resolve => setTimeout(resolve, 0));
  const stopping = run.api("STOP_RECORDING");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(!run.events.includes("STOP"));
  finish(); await Promise.all([showing, stopping]);
  assert.equal(run.state().status, "idle"); assert.equal(run.state().barVisible, false);
  assert.ok(run.events.includes("BAR_CLOSE")); assert.equal(run.barTab(), undefined);
});
// A step that allows the menu again before it has fully finished: a click
// then waits for that moment instead of closing the menu again at once.
async function menuDuringStep(run, hold, step) {
  let finish, reached; const holding = new Promise(resolve => { reached = resolve; });
  hold(new Promise(resolve => { finish = resolve; }), reached);
  const stepping = step();
  await holding;
  run.openPopup();
  let answered = false;
  const opening = run.api("INIT_POPUP", {}, run.popupSender).finally(() => { answered = true; });
  // Without waiting, the worker answers "close" within a few event-loop turns.
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(answered, false, "The menu waits for the step to finish");
  return { finish, opening, stepping };
}
test("the menu opened while a tab or camera recording finishes starting waits instead of closing", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  const { finish, opening } = await menuDuringStep(run, run.holdBarEmbed, () => run.api("START_RECORDING", { options: { source: "camera", controlBar: true } }));
  assert.equal(run.state().status, "recording");
  finish();
  const popup = await opening;
  assert.equal(popup.close, undefined); assert.equal(popup.popupSafe, true);
  await run.settled();
  assert.equal(run.state().status, "recording");
});
test("the menu opened while pausing from the bar finishes waits instead of closing", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "camera" });
  const embedded = { id: ID, url: run.barUrl(), tab: { id: 1 }, frameId: 4 };
  const { finish, opening, stepping } = await menuDuringStep(run, run.holdBarEmbed, () => run.api("PAUSE_RECORDING", { barTabId: 1 }, embedded));
  assert.equal(run.state().status, "paused");
  finish(); await stepping;
  const popup = await opening;
  assert.equal(popup.close, undefined); assert.equal(popup.popupSafe, true);
});
test("the menu opened while a stopped recording is handed to the editor waits instead of closing", async () => {
  const run = await background({ status: "recording", sourceMode: "camera", engineContext: "controls", hostOnly: true, recordingId: "video" });
  run.media.saveDestination = "local"; run.stopReturnsRecording();
  const { finish, opening, stepping } = await menuDuringStep(run, run.holdEditorOpen, () => run.api("STOP_RECORDING"));
  assert.equal(run.state().status, "idle");
  finish(); await stepping;
  const popup = await opening;
  assert.equal(popup.close, undefined); assert.equal(popup.popupSafe, true);
});
test("a menu opened during a step that does not bring the menu back closes at once", async () => {
  // Such as a delayed screenshot or a pause from elsewhere: no empty menu for seconds.
  const run = await background({ status: "recording", sourceMode: "tab", engineContext: "controls", hostOnly: true, recordingId: "video" });
  let finish; run.setPause(new Promise(resolve => { finish = resolve; }));
  const pausing = run.api("PAUSE_RECORDING");
  await new Promise(resolve => setTimeout(resolve, 0));
  run.openPopup();
  const started = Date.now();
  const popup = await run.api("INIT_POPUP", {}, run.popupSender);
  assert.equal(popup.close, true);
  assert.ok(Date.now() - started < 1000, "The menu was not kept waiting");
  finish(); await pausing;
});
// The step is held; the menu must answer "close" quickly instead of waiting.
async function menuClosesAtOnce(run) {
  run.openPopup();
  const started = Date.now();
  const popup = await run.api("INIT_POPUP", {}, run.popupSender);
  assert.equal(popup.close, true);
  assert.ok(Date.now() - started < 1000, "The menu was not kept waiting");
}
test("discarding stops the running recording and deletes it without saving or opening the editor", async () => {
  const run = await background({ status: "recording", sourceMode: "camera", engineContext: "controls", hostOnly: true, recordingId: "video" });
  run.media.saveDestination = "folder"; run.stopReturnsRecording();
  await run.api("DISCARD_RECORDING");
  assert.equal(run.state().status, "idle");
  assert.deepEqual(run.removedRecordings, ["video"]);
  assert.equal(run.folderExports.length, 0);
  assert.ok(!run.events.includes("EDITOR") && !run.events.includes("NAVIGATE_IMPORT"));
  assert.match(run.state().notice, /verworfen/);
  assert.ok(!run.state().lastRecordingResult);
});
test("a discard refused because a pause is under way does not delete the recording on a later stop", async () => {
  const run = await background({ status: "recording", sourceMode: "camera", engineContext: "controls", hostOnly: true, recordingId: "video" });
  run.media.saveDestination = "folder"; run.stopReturnsRecording();
  let finish; run.setPause(new Promise(resolve => { finish = resolve; }));
  const pausing = run.api("PAUSE_RECORDING");
  await new Promise(resolve => setTimeout(resolve, 0));
  await assert.rejects(run.api("DISCARD_RECORDING"));
  finish(); await pausing;
  await run.api("STOP_RECORDING");
  assert.deepEqual(run.removedRecordings, []);
  assert.equal(run.folderExports.length, 1);
});
test("a confirmed discard is marked before it waits for a moving bar", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "screen" });
  run.session.captureState.recordingId = "video"; run.state().recordingId = "video";
  let release, reached; const embedding = new Promise(resolve => { reached = resolve; });
  run.holdBarEmbed(new Promise(resolve => { release = resolve; }), reached);
  const switching = run.activateTab(4);
  await embedding;
  const discarding = run.api("DISCARD_RECORDING");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(run.state().discardRecordingId, run.state().recordingId, "the mark is stored before the bar is done");
  release(); await switching; await discarding.catch(() => {});
});
test("a discard whose stop reply is lost still deletes the recording when it finishes", async () => {
  const run = await background({ status: "recording", sourceMode: "camera", engineContext: "controls", hostOnly: true, recordingId: "video" });
  run.media.saveDestination = "folder";
  run.setStop(Promise.reject(new Error("The recorder did not answer")));
  await assert.rejects(run.api("DISCARD_RECORDING"));
  await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" }, state: { status: "idle", recordingId: "video" } });
  assert.deepEqual(run.removedRecordings, ["video"]);
  assert.equal(run.folderExports.length, 0);
  assert.ok(!run.events.includes("EDITOR"));
});
test("after a failed discard a normal stop of the still running recording saves it", async () => {
  const run = await background({ status: "recording", sourceMode: "camera", engineContext: "controls", hostOnly: true, recordingId: "video" });
  run.media.saveDestination = "folder"; run.stopReturnsRecording();
  run.setStop(Promise.reject(new Error("The recorder did not answer")));
  await assert.rejects(run.api("DISCARD_RECORDING"));
  run.setStop(null);
  await run.api("STOP_RECORDING");
  assert.deepEqual(run.removedRecordings, []);
  assert.equal(run.folderExports.length, 1);
});
test("a discard survives a worker restart before the recording is finished", async () => {
  const run = await background({ status: "idle", engineContext: "controls", hostOnly: true, recordingId: "video", discardRecordingId: "video" });
  run.media.saveDestination = "folder";
  await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } });
  assert.deepEqual(run.removedRecordings, ["video"]);
  assert.equal(run.folderExports.length, 0);
  assert.ok(!run.events.includes("EDITOR"));
});
test("a bar the user hid stays hidden when the recording is paused", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "screen" });
  assert.equal(run.state().barVisible, true);
  await run.api("HIDE_FLOATING_BAR");
  await run.api("PAUSE_RECORDING");
  assert.equal(run.state().barVisible, false);
  await run.api("RESUME_RECORDING");
  assert.equal(run.state().barVisible, false);
  await run.api("SHOW_FLOATING_BAR");
  assert.equal(run.state().barVisible, true);
});
test("discarding needs a running recording", async () => {
  const run = await background({ status: "idle" });
  await assert.rejects(run.api("DISCARD_RECORDING"), /keine Aufnahme/);
});
test("the live camera switch only reaches the engine during a recording", async () => {
  const idle = await background({ status: "idle" });
  await assert.rejects(idle.api("SET_CAMERA_STATE", { enabled: false }), /keine Aufnahme/);
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true, recordingId: "video" });
  await assert.rejects(run.api("SET_CAMERA_STATE", { enabled: "no" }), /Invalid camera state/);
  await run.api("SET_CAMERA_STATE", { enabled: false });
  assert.ok(run.events.includes("SET_CAMERA_STATE"));
  await assert.rejects(run.api("SET_CAMERA_DEVICE", { deviceId: 7 }), /Invalid camera/);
  await run.api("SET_CAMERA_DEVICE", { deviceId: "usb-cam" });
  assert.ok(run.events.includes("SET_CAMERA_DEVICE"));
  await assert.rejects(idle.api("SET_CAMERA_DEVICE", { deviceId: "usb-cam" }), /keine Aufnahme/);
});
test("a menu opened while a stopped recording is written to a folder closes at once", async () => {
  const run = await background({ status: "recording", sourceMode: "camera", engineContext: "controls", hostOnly: true, recordingId: "video" });
  run.media.saveDestination = "folder"; run.stopReturnsRecording();
  let finish, reached; const writing = new Promise(resolve => { reached = resolve; });
  run.holdFolderWrite(new Promise(resolve => { finish = resolve; }), reached);
  const stopping = run.api("STOP_RECORDING");
  await writing;
  await menuClosesAtOnce(run);
  finish(); await stopping;
});
// A held step: resolves "reached" once it is under way, finishes on release.
function gate() {
  let release, reached; const underWay = new Promise(resolve => { reached = resolve; });
  return { hold: new Promise(resolve => { release = resolve; }), reached, underWay, release: () => release() };
}
async function screenshotUnderWay(run) {
  const page = gate(); run.holdScreenshotPage(page.hold, page.reached);
  const shooting = run.api("CAPTURE_SCREENSHOT", { options: { mode: "visible" } });
  await page.underWay;
  return { shooting, release: page.release };
}
test("a recording that ended by itself never makes a later screenshot's menu wait", async () => {
  const run = await background({ status: "idle", engineContext: "controls", hostOnly: true, recordingId: "video" }, EMBEDDED_BAR);
  run.media.saveDestination = "local";
  let releaseBar; run.holdBarRemoval(new Promise(resolve => { releaseBar = resolve; }));
  const finishing = run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } });
  for (const until = Date.now() + 5000; !run.events.includes("BAR_CLOSE");) {
    assert.ok(Date.now() < until, "The bar removal never began");
    await new Promise(resolve => setImmediate(resolve));
  }
  const screenshot = await screenshotUnderWay(run);
  releaseBar(); await finishing;
  await menuClosesAtOnce(run);
  screenshot.release(); await screenshot.shooting;
});
test("a recording that ends during a screenshot never makes that screenshot's menu wait", async () => {
  const run = await background({ status: "idle", engineContext: "controls", hostOnly: true, recordingId: "video" });
  run.media.saveDestination = "local";
  const screenshot = await screenshotUnderWay(run);
  await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } });
  await menuClosesAtOnce(run);
  screenshot.release(); await screenshot.shooting;
});
test("a menu closed while it waits for a step is not registered", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  const { finish, opening } = await menuDuringStep(run, run.holdBarEmbed, () => run.api("START_RECORDING", { options: { source: "camera", controlBar: true } }));
  run.closePopup();
  finish();
  await assert.rejects(opening, /Invalid recorder popup/);
  await run.settled();
});
test("a delayed pause reserves its whole transaction against a concurrent full-screen resume", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true });
  let finish; run.setPause(new Promise(resolve => { finish = resolve; }));
  const pausing = run.api("PAUSE_RECORDING");
  await new Promise(resolve => setTimeout(resolve, 0));
  await assert.rejects(run.api("RESUME_RECORDING"), /operation.*progress/);
  assert.ok(!run.events.includes("RESUME") && !run.events.includes("BAR_CREATE"));
  finish(); await pausing;
  await run.api("RESUME_RECORDING");
  assert.ok(!run.events.includes("BAR_CLOSE"));
  assert.equal(run.state().status, "recording"); assert.notEqual(run.state().barVisible, true);
});
test("a new capture waits for earlier completion window cleanup and online handoff", async () => {
  const run = await background({ status: "idle", sourceMode: "tab", engineContext: "controls", hostOnly: true, recordingId: "old" }, EMBEDDED_BAR);
  let finish; run.holdBarRemoval(new Promise(resolve => { finish = resolve; }));
  const completed = run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "old" } });
  await new Promise(resolve => setTimeout(resolve, 0));
  const starting = run.start({ source: "screen" });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(!run.events.includes("PICKER"));
  finish(); await Promise.all([completed, starting]);
  assert.ok(run.events.indexOf("EDITOR") >= 0);
  assert.ok(run.events.indexOf("EDITOR") < run.events.indexOf("PICKER"));
  assert.equal(run.state().status, "recording"); assert.equal(run.state().barVisible, false);
});
test("a completed video opens the extension editor after closing controls", async () => {
  const run = await background({ status: "idle", engineContext: "controls", hostOnly: true, recordingId: "video" }, EMBEDDED_BAR);
  await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } });
  assert.ok(run.events.indexOf("BAR_CLOSE") < run.events.indexOf("EDITOR"));
  assert.equal(run.media.bytes, 5);
});
test("local destination keeps the finished video in browser backup and opens its download editor", async () => {
  const run = await background({ status: "idle", engineContext: "controls", recordingId: "video", settings: { saveDestination: "cloud" } });
  run.media.saveDestination = "local";
  await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } });
  assert.ok(run.events.includes("EDITOR"));
  assert.ok(!run.events.includes("NAVIGATE_IMPORT"));
  assert.equal(run.media.status, "finished"); assert.equal(run.media.bytes, 5);
});
test("a OneDrive recording uploads once, opens the editor and never uses the server handoff", async () => {
  const run = await background({ status: "idle", engineContext: "controls", recordingId: "video", settings: { saveDestination: "cloud" } });
  run.media.saveDestination = "onedrive";
  await Promise.all([run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } }), run.api("UPLOAD_TO_CLOUD", { id: "video", provider: "onedrive" })]);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(run.events.includes("EDITOR"));
  assert.ok(!run.events.includes("NAVIGATE_IMPORT"));
  assert.equal(run.cloudCalls.filter(call => call.call === "upload").length, 1, "the editor joins the running upload");
  assert.equal(run.media.cloud.onedrive.itemId, "item-onedrive");
  assert.equal(run.state().lastRecordingResult.message, "In OneDrive gespeichert.");
});
test("a share link reuses the uploaded item, stores the chosen scope and rejects unknown providers", async () => {
  const run = await background();
  const shared = await run.api("CREATE_CLOUD_LINK", { id: "video", provider: "gdrive", scope: "organization" });
  assert.equal(shared.url, "https://share.example/organization");
  await run.api("CREATE_CLOUD_LINK", { id: "video", provider: "gdrive", scope: "anyone" });
  assert.equal(run.cloudCalls.filter(call => call.call === "upload").length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(run.media.cloud.gdrive)), { itemId: "item-gdrive", webUrl: "https://drive.example/gdrive", name: run.cloudCalls[0].filename, shareUrl: "https://share.example/anyone", scope: "anyone", openScope: "anyone", expiresAt: null, blockDownload: false });
  // An invitation does not remove the open link, so the record keeps it.
  await run.api("CLOUD_INVITE", { id: "video", provider: "gdrive", recipients: ["x@example.org", "klaus@gmail.com"] });
  assert.equal(run.media.cloud.gdrive.scope, "people");
  assert.equal(run.media.cloud.gdrive.openScope, "anyone");
  await assert.rejects(run.api("UPLOAD_TO_CLOUD", { id: "video", provider: "dropbox" }), /Online-Speicher/);
});
test("link settings reach the provider and are stored with the link", async () => {
  const run = await background();
  const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
  await run.api("CREATE_CLOUD_LINK", { id: "video", provider: "onedrive", scope: "organization", expiresAt, blockDownload: true });
  const plain = value => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(run.cloudCalls.find(call => call.call === "link").options), { expiresAt, blockDownload: true });
  assert.deepEqual(plain({ ...run.media.cloud.onedrive, name: undefined }), { itemId: "item-onedrive", webUrl: "https://drive.example/onedrive",
    shareUrl: "https://share.example/organization", scope: "organization", openScope: "organization", expiresAt, blockDownload: true });
});
test("inviting people uploads once, passes the invitation on and reports who was not invited", async () => {
  const run = await background();
  const result = await run.api("CLOUD_INVITE", { id: "video", provider: "gdrive", recipients: ["petra@example.org", "klaus@gmail.com"], message: "Bitte ansehen", blockDownload: true });
  const plain = value => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain({ invited: result.invited, failed: result.failed, url: result.url }), { invited: ["klaus@gmail.com"], failed: ["petra@example.org"], url: "https://drive.example/gdrive" });
  const invite = run.cloudCalls.find(call => call.call === "invite");
  assert.deepEqual(plain(invite.options), { recipients: ["petra@example.org", "klaus@gmail.com"], message: "Bitte ansehen", blockDownload: true });
  assert.equal(invite.itemId, "item-gdrive");
  assert.equal(run.media.cloud.gdrive.scope, "people");
  assert.equal(run.media.cloud.gdrive.blockDownload, true);
  assert.equal(run.media.cloud.gdrive.openScope, undefined);
  assert.equal((await run.api("CLOUD_SHARING_FEATURES", { provider: "gdrive" })).features.account, "business");
  await assert.rejects(run.api("CLOUD_INVITE", { id: "video", provider: "dropbox", recipients: ["a@b.de"] }), /Online-Speicher/);
  // The provider changed the file's download block before it refused the invitation.
  await assert.rejects(run.api("CLOUD_INVITE", { id: "video", provider: "gdrive", recipients: ["refused@example.org"], blockDownload: false }), /Abgelehnt/);
  assert.equal(run.media.cloud.gdrive.blockDownload, false);
});
test("a OneDrive file deleted since the last upload is uploaded again instead of reusing the cached item", async () => {
  const run = await background();
  run.media.cloud = { onedrive: { itemId: "deleted-item", webUrl: "https://drive.example/old", shareUrl: "https://share.example/old", scope: "anyone" } };
  run.missingItems.add("deleted-item");
  const { item } = await run.api("UPLOAD_TO_CLOUD", { id: "video", provider: "onedrive" });
  assert.equal(item.itemId, "item-onedrive");
  assert.deepEqual(run.cloudCalls.map(call => call.call), ["check", "upload"]);
  assert.equal(run.cloudCalls[0].itemId, "deleted-item");
  assert.equal(run.media.cloud.onedrive.itemId, "item-onedrive");
  assert.equal(run.media.cloud.onedrive.shareUrl, undefined, "the old link pointed to the deleted file");
});
test("a cached cloud file that still exists is reused without a second upload", async () => {
  const run = await background();
  run.media.cloud = { gdrive: { itemId: "kept-item", webUrl: "https://drive.example/kept" } };
  const { item } = await run.api("UPLOAD_TO_CLOUD", { id: "video", provider: "gdrive" });
  assert.equal(item.itemId, "kept-item");
  assert.deepEqual(run.cloudCalls.map(call => call.call), ["check"]);
});
test("a failed check of a cached cloud file reports the error and uploads no duplicate", async () => {
  const run = await background();
  run.media.cloud = { onedrive: { itemId: "unknown-item" } };
  run.setItemCheckError(new Error("OneDrive ist gerade nicht erreichbar."));
  await assert.rejects(run.api("UPLOAD_TO_CLOUD", { id: "video", provider: "onedrive" }), /nicht erreichbar/);
  assert.equal(run.cloudCalls.filter(call => call.call === "upload").length, 0);
  assert.equal(run.media.cloud.onedrive.itemId, "unknown-item");
});
test("a folder recording writes the actual recorded format once and keeps its browser backup", async () => {
  for (const mimeType of ["video/mp4", "video/webm"]) {
    const run = await background({ status: "idle", engineContext: "controls", recordingId: "video", settings: { saveDestination: "cloud" } });
    Object.assign(run.media, { mimeType, saveDestination: "folder" });
    const finish = () => run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } });
    await Promise.all([finish(), finish()]);
    assert.equal(run.folderExports.length, 1);
    assert.equal(run.folderExports[0].id, "video");
    assert.equal(run.folderExports[0].blob.type, mimeType);
    assert.deepEqual([...new Uint8Array(await run.folderExports[0].blob.arrayBuffer())], [1, 2, 3, 4, 5]);
    assert.equal(run.media.status, "finished");
    assert.equal(run.events.filter(event => event === "EDITOR").length, 1, "the editor opens after the folder save");
    assert.ok(!run.events.includes("NAVIGATE_IMPORT"));
    assert.ok(run.media.folderSavedAt > 0, "the editor can tell that the video is in the folder");
    assert.match(run.state().lastRecordingResult.message, /Im Aufnahmeordner gespeichert/);
  }
});
test("a failed folder write retains the backup, explains recovery and can be retried locally", async () => {
  const run = await background({ status: "idle", engineContext: "controls", recordingId: "video" });
  run.media.saveDestination = "folder";
  run.setFolderError(new Error("Bitte den Aufnahmeordner erneut freigeben."));
  await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } });
  assert.equal(run.media.bytes, 5);
  assert.ok(run.events.includes("EDITOR"));
  assert.equal(run.state().folderSaveError.recordingId, "video");
  assert.match(run.state().folderSaveError.message, /Aufnahmen in Chrome/);
  assert.match(run.state().folderSaveError.message, /freigeben/);
  await assert.rejects(run.api("SAVE_RECORDING_TO_FOLDER", { id: "video" }), /freigeben/);
  run.setFolderError(null);
  const retry = await run.api("SAVE_RECORDING_TO_FOLDER", { id: "video" });
  assert.equal(retry.filename, "Fixture.webm");
  assert.equal(run.folderExports.length, 1);
  assert.equal(run.state().folderSaveError, null);
  assert.ok(!run.events.includes("NAVIGATE_IMPORT"));
});
test("saving to a folder rejects incomplete captures and unrelated media", async () => {
  const run = await background({ status: "idle" });
  for (const changes of [{ status: "interrupted" }, { bytes: 0 }, { error: "write failed" }, { kind: "image" }]) {
    Object.assign(run.media, { kind: "video", bytes: 5, status: "finished", error: "" }, changes);
    await assert.rejects(run.api("SAVE_RECORDING_TO_FOLDER", { id: "video" }), /Video|Aufnahme/);
  }
  assert.equal(run.folderExports.length, 0);
});
test("concurrent retries share one write for a legacy video with only a MIME type", async () => {
  const run = await background({ status: "idle" });
  delete run.media.kind;
  const save = () => run.api("SAVE_RECORDING_TO_FOLDER", { id: "video" });
  const results = await Promise.all([save(), save()]);
  assert.ok(results.every(result => result.filename === "Fixture.webm"));
  assert.equal(run.folderExports.length, 1);
});
test("interrupted, empty, and failed videos are never handed off automatically", async () => {
  for (const changes of [{ status: "interrupted" }, { bytes: 0 }, { error: "write failed" }]) {
    const run = await background({ status: "idle", engineContext: "controls", recordingId: "video" });
    Object.assign(run.media, changes);
    await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } });
    assert.ok(!run.events.includes("NAVIGATE_IMPORT"));
    assert.equal(run.events.includes("EDITOR"), changes.bytes !== 0);
  }
});
test("Chrome can end sharing before the separate stop message arrives and still save exactly once", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true, recordingId: "video" });
  run.media.saveDestination = "folder";
  const state = { status: "idle", recordingId: "video" };
  await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" }, state });
  await run.api("CONTROL_CAPTURE_STATE", { controllerTabId: 3, state });
  await run.api("CONTROL_CAPTURE_STATE", { controllerTabId: 3, state: { status: "paused", recordingId: "video" } });
  assert.equal(run.state().status, "idle");
  assert.equal(run.folderExports.length, 1);
  assert.match(run.state().lastRecordingResult.message, /Im Aufnahmeordner gespeichert/);
});
test("a terminal capture state is enough to restore the popup and surface the durable backup", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true, recordingId: "video", popupHidden: true });
  run.media.saveDestination = "local";
  await run.api("CONTROL_CAPTURE_STATE", { controllerTabId: 3, state: { status: "idle", recordingId: "video" } });
  assert.equal(run.state().popupHidden, false);
  assert.match(run.state().lastRecordingResult.message, /Browser-Backup/);
  assert.ok(run.events.includes("EDITOR"));
});
test("a failed capture never auto uploads even if its stored video metadata says finished", async () => {
  const run = await background({ status: "error", engineContext: "controls", recordingId: "video", error: "Capture failed" });
  await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } });
  assert.ok(!run.events.includes("NAVIGATE_IMPORT"));
  assert.ok(run.events.includes("EDITOR"));
});
test("duplicate completion messages open just one editor tab", async () => {
  const run = await background({ status: "idle", engineContext: "controls", recordingId: "video" });
  await Promise.all([run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } }),
    run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } })]);
  assert.equal(run.events.filter(event => event === "EDITOR").length, 1);
});
test("a completion cannot open the editor while that video is still recording", async () => {
  const run = await background({ status: "recording", engineContext: "controls", recordingId: "video" });
  await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "video" } });
  assert.ok(!run.events.includes("EDITOR"));
});
test("My recordings opens the extension library page", async () => {
  const run = await background();
  const result = await run.api("OPEN_LIBRARY");
  assert.ok(run.events.includes("LIBRARY"));
  assert.equal(result.tab.url, EXT + "library.html");
});
test("late completion and terminal state from an old recording cannot affect a new capture", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true, recordingId: "new", popupHidden: true, controlsHidden: true });
  await run.api("RECORDING_FINISHED", { controllerTabId: 3, recording: { id: "old" } });
  await run.api("CONTROL_CAPTURE_STATE", { controllerTabId: 3, state: { status: "idle", recordingId: "old" } });
  assert.equal(run.state().status, "recording"); assert.equal(run.state().recordingId, "new");
  assert.equal(run.state().popupHidden, true);
  assert.ok(!run.events.includes("EDITOR") && !run.events.includes("POPUP_ENABLE"));
});
test("the bar never opens a window: on a Chrome page a request waits, says so, and follows to the next web page", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "screen" });
  run.events.length = 0;
  await run.api("HIDE_FLOATING_BAR");
  run.setActiveTab({ id: 9, windowId: 5, url: "chrome://newtab/" });
  run.allowEmbeddedBar(false);
  await run.api("SHOW_FLOATING_BAR");
  assert.equal(run.barCreations(), 0);
  assert.equal(run.state().barVisible, false); assert.equal(run.state().barWaiting, true);
  assert.match(run.state().notice, /Steuerleiste erscheint/);
  assert.equal(run.state().status, "recording");
  run.allowEmbeddedBar();
  run.setActiveTab({ id: 1, windowId: 5, url: "https://fixture.test/" });
  await run.activateTab(1);
  assert.equal(run.state().barVisible, true); assert.equal(run.state().barWaiting, false);
  assert.equal(run.state().notice, ""); assert.equal(run.barCreations(), 0);
});
test("the bar icon opens the menu instead where the bar cannot show", async () => {
  const run = await background();
  await run.start({ source: "screen" });
  run.setActiveTab({ id: 9, windowId: 5, url: "chrome://newtab/" });
  run.events.length = 0;
  run.shortcut("show-controls");
  for (const until = Date.now() + 2000; !run.events.includes("OPEN_POPUP") && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(run.events.includes("OPEN_POPUP")); assert.equal(run.barCreations(), 0);
  assert.equal(run.state().barVisible, false);
  assert.match(run.state().notice, /Steuerleiste erscheint/);
});
test("OwnScreen's own pages hold the bar themselves, where Chrome refuses injected scripts", async () => {
  const run = await background();
  run.openOwnPage({ id: 11, windowId: 5, url: EXT + "library.html" });
  await run.start({ source: "screen" });
  assert.ok(run.events.includes("BAR_EMBED:11")); assert.equal(run.barCreations(), 0);
  assert.equal(run.state().barVisible, true);
  await run.api("PAUSE_RECORDING", { barTabId: 11 }, run.placedBar());
  assert.equal(run.state().status, "paused");
  await run.api("HIDE_FLOATING_BAR", { barTabId: 11 }, run.placedBar());
  assert.equal(run.barTab(), undefined); assert.equal(run.state().barVisible, false);
});
test("a request moves the bar to the page in front, and on a Chrome page it makes way for the menu", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true, barVisible: true, recordingId: "video" }, EMBEDDED_BAR);
  run.allowEmbeddedBar();
  await run.api("SHOW_FLOATING_BAR");
  assert.ok(run.events.includes("BAR_EMBED:1")); assert.equal(run.barTab(), 1);
  assert.equal(run.state().barVisible, true);
  run.setActiveTab({ id: 12, windowId: 5, url: "chrome://newtab/" });
  run.events.length = 0;
  run.shortcut("show-controls");
  for (const until = Date.now() + 2000; !run.events.includes("OPEN_POPUP") && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(run.events.includes("OPEN_POPUP") && run.events.includes("BAR_CLOSE"));
  assert.equal(run.barTab(), undefined); assert.equal(run.barCreations(), 0);
  assert.equal(run.state().barVisible, false); assert.equal(run.state().barWaiting, true);
});
test("a page loaded in front takes over the bar from a tab out of sight", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true, barVisible: true, recordingId: "video" }, EMBEDDED_BAR);
  run.allowEmbeddedBar();
  await run.loadTab({ id: 1, windowId: 5, url: "https://fixture.test/next" });
  assert.ok(run.events.includes("BAR_EMBED:1")); assert.equal(run.barTab(), 1);
  assert.equal(run.state().barVisible, true);
});
test("switching to a Chrome page removes the bar from the tab out of sight and waits", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true, barVisible: true, recordingId: "video" }, EMBEDDED_BAR);
  run.allowEmbeddedBar();
  run.setActiveTab({ id: 12, windowId: 5, url: "chrome://newtab/" });
  await run.activateTab(12);
  assert.ok(run.events.includes("BAR_CLOSE")); assert.equal(run.barTab(), undefined);
  assert.equal(run.state().barVisible, false); assert.equal(run.state().barWaiting, true);
  run.setActiveTab({ id: 1, windowId: 5, url: "https://fixture.test/" });
  await run.activateTab(1);
  assert.equal(run.barTab(), 1); assert.equal(run.state().barVisible, true);
});
test("a page that finishes loading while a placement runs still gets the waiting bar", async () => {
  const run = await background();
  run.setActiveTab({ id: 12, windowId: 5, url: "chrome://newtab/" });
  await run.start({ source: "screen" });
  assert.equal(run.state().barWaiting, true);
  run.allowEmbeddedBar();
  // A fresh tab is activated while still blank, and loads a web page before
  // that placement attempt has failed.
  let release, reached; const held = new Promise(resolve => { reached = resolve; });
  run.holdBarAttempt(new Promise(resolve => { release = resolve; }), reached);
  run.setActiveTab({ id: 13, windowId: 5, url: "chrome://newtab/" });
  const activating = run.activateTab(13);
  await held;
  await run.loadTab({ id: 13, windowId: 5, url: "https://fixture.test/fresh" });
  release(); await activating;
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(run.barTab(), 13); assert.equal(run.state().barVisible, true);
});
test("an OwnScreen page that loads while the bar waits takes it at once", async () => {
  const run = await background();
  run.setActiveTab({ id: 9, windowId: 5, url: "chrome://newtab/" });
  await run.start({ source: "screen" });
  assert.equal(run.state().barWaiting, true);
  run.openOwnPage({ id: 11, windowId: 5, url: EXT + "library.html" });
  // A foreign or background tab cannot claim the bar.
  await run.api("BAR_HOST_READY", {}, { id: ID, url: EXT + "library.html", tab: { id: 11, active: false }, frameId: 0 });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(run.state().barVisible, false);
  await run.api("BAR_HOST_READY", {}, { id: ID, url: EXT + "library.html", tab: { id: 11, active: true }, frameId: 0 });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(run.events.includes("BAR_EMBED:11")); assert.equal(run.state().barVisible, true);
});

test("desktop recording selects and consumes its source before hiding controls and beginning", async () => {
  const run = await background();
  await run.start({ source: "screen" });
  const order = ["PICKER", "PREPARE", "TAB_RESTORE", "HIDE_FOR_CAPTURE", "BEGIN"].map(event => run.events.indexOf(event));
  assert.ok(order.every((position, index) => position >= 0 && (!index || position > order[index - 1])));
});
test("no recording can start without an explicit source type", async () => {
  const run = await background();
  await assert.rejects(run.api("START_RECORDING", { options: {} }), /quelle/i);
  assert.ok(!run.events.includes("BEGIN") && !run.events.includes("PICKER"));
});
test("native picker cancellation returns retryable idle without showing a setup window", async () => {
  const run = await background(); run.cancelSelection();
  const result = await run.start({ source: "window" });
  assert.equal(result.cancelled, true); assert.equal(run.state().status, "idle");
  assert.equal(run.state().captureSetup, false); assert.equal(run.state().popupHidden, false);
  assert.ok(!run.events.includes("BEGIN") && !run.events.includes("SHOW") && !run.events.includes("CONTROL_CREATE_VISIBLE"));
});
test("tab mode also requires genuine native source selection", async () => {
  const run = await background();
  await run.start({ source: "tab" });
  assert.ok(run.events.indexOf("PICKER") >= 0 && run.events.indexOf("PICKER") < run.events.indexOf("BEGIN"));
  assert.ok(run.events.indexOf("TAB_RESTORE") < run.events.indexOf("BEGIN"));
});
test("closing the active capture controller clears REC and leaves committed chunks recoverable", async () => {
  const run = await background({ status: "recording", sourceMode: "window", engineContext: "controls", recordingId: "video" });
  await run.removeControls();
  assert.equal(run.state().status, "error"); assert.equal(run.state().controlsHidden, false);
  assert.equal(run.state().recordingId, "video"); assert.match(run.state().error, /Aufnahmen/);
});
test("lost BEGIN acknowledgment cannot reveal desktop controls until the controls engine confirms STOP", async () => {
  const run = await background(); run.setBeginFailure(true); run.setHelperExists(false);
  let acknowledge; run.setStop(new Promise(resolve => { acknowledge = resolve; }));
  const starting = run.start({ source: "window" });
  await new Promise(resolve => setTimeout(resolve, 230));
  assert.ok(run.events.includes("BEGIN") && run.events.includes("STOP"));
  assert.equal(run.state().controlsHidden, true);
  acknowledge(); await assert.rejects(starting, /Begin acknowledgment/);
  assert.equal(run.state().controlsHidden, false); assert.ok(run.events.includes("POPUP_ENABLE"));
});
test("reloading an active capture frame reports interruption and recovers a visible menu", async () => {
  const run = await background({ status: "recording", sourceMode: "window", engineContext: "controls", recordingId: "video", controlsHidden: true });
  run.resetController();
  await run.api("GET_STATE");
  assert.equal(run.state().status, "error"); assert.equal(run.state().controlsHidden, false);
  assert.equal(run.state().recordingId, "video"); assert.match(run.state().error, /neu geladen/);
});
test("rapid toolbar requests create only one persistent controls window", async () => {
  const run = await background(); let finishCreating;
  run.makeControlsMissing(new Promise(resolve => { finishCreating = resolve; }));
  const first = run.api("SHOW_CONTROLS"), second = run.api("SHOW_CONTROLS");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(run.controlCreations(), 1);
  finishCreating(); await Promise.all([first, second]); assert.equal(run.controlCreations(), 1);
});
test("a different controls frame cannot overwrite the registered recorder state", async () => {
  const run = await background({ status: "recording", sourceMode: "window", engineContext: "controls", recordingId: "video" });
  const extra = { controllerTabId: 4, state: { status: "idle", controlsHidden: false } };
  await assert.rejects(run.api("CONTROL_CAPTURE_STATE", extra, { id: ID, url: EXT + "controls.html", tab: { id: 4 } }), /instance/);
  assert.equal(run.state().status, "recording"); assert.equal(run.state().recordingId, "video");
});
test("showing desktop controls waits for the recorder pause acknowledgment", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", recordingId: "video" });
  let acknowledge;
  run.setPause(new Promise(resolve => { acknowledge = resolve; }));
  const operation = run.api("PAUSE_RECORDING");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(run.events.includes("PAUSE")); assert.ok(!run.events.includes("SHOW"));
  acknowledge(); await operation;
  assert.ok(run.events.includes("SHOW"));
});
test("paused desktop screenshot preserves capture identity and resume still hides controls first", async () => {
  const run = await background({ status: "paused", sourceMode: "window", recordingId: "video", name: "Original", settings: { source: "window" } });
  await run.api("CAPTURE_SCREENSHOT", { options: { mode: "visible" } });
  assert.equal(run.state().sourceMode, "window"); assert.equal(run.state().recordingId, "video"); assert.equal(run.state().name, "Original");
  run.events.length = 0;
  await run.api("RESUME_RECORDING");
  assert.ok(run.events.indexOf("HIDE_FOR_CAPTURE") < run.events.indexOf("MINIMIZE"));
  assert.ok(run.events.indexOf("MINIMIZE") < run.events.indexOf("RESUME"));
});
test("desktop resume stays paused if controller hiding is not acknowledged", async () => {
  const run = await background({ status: "paused", sourceMode: "screen", recordingId: "video" }); run.setHide(false);
  await assert.rejects(run.api("RESUME_RECORDING"), /confirm/);
  assert.ok(!run.events.includes("RESUME")); assert.equal(run.state().status, "paused");
});
test("duplicate start and resume commands never stop or relabel an active recorder", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", recordingId: "video" });
  await assert.rejects(run.start({ source: "screen" }), /Beende zuerst die laufende Aufnahme/);
  await assert.rejects(run.api("RESUME_RECORDING"), /not paused/);
  assert.ok(!run.events.includes("STOP")); assert.ok(!run.events.includes("HIDE_FOR_CAPTURE"));
  assert.equal(run.state().status, "recording");
});
test("failed resume acknowledgment requires a confirmed pause before controls restore", async () => {
  const run = await background({ status: "paused", sourceMode: "screen", recordingId: "video" });
  run.setResumeFailure(true);
  let acknowledge; run.setPause(new Promise(resolve => { acknowledge = resolve; }));
  const resumed = run.api("RESUME_RECORDING");
  await new Promise(resolve => setTimeout(resolve, 230));
  assert.ok(run.events.includes("RESUME")); assert.ok(run.events.includes("PAUSE")); assert.ok(!run.events.includes("SHOW"));
  acknowledge(); await assert.rejects(resumed, /Resume acknowledgment/);
  assert.ok(run.events.includes("SHOW")); assert.equal(run.state().status, "paused");
});
test("page scripts cannot issue controller commands and OPEN_LIBRARY opens the extension library page", async () => {
  const run = await background();
  const page = { id: ID, url: "https://recorder.example.test/", tab: { id: 8 }, frameId: 0 };
  await assert.rejects(run.api("START_RECORDING", {}, page), /Only recorder extension pages/);
  const result = await run.api("OPEN_LIBRARY");
  assert.equal(result.tab.url, `chrome-extension://${ID}/library.html`);
});

test("opening the anchored menu registers its current tab without creating a floating controller", async () => {
  const run = await background(); run.openPopup();
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  assert.equal(result.popupSafe, true);
  assert.equal(result.state.targetTabId, 1); assert.equal(run.controlCreations(), 0);
  assert.ok(!run.events.includes("SHOW")); assert.match(result.popupSession, /^[a-f0-9]{32}$/);
});
test("opening the menu on another extension's page clears a previous screenshot target", async () => {
  const run = await background(); run.openPopup(); run.setActiveTab({ id: 9, windowId: 5, url: "chrome-extension://otherextension/page.html" });
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  assert.equal(result.state.targetTabId, null); assert.equal(result.state.targetTitle, "");
  const failure = await run.api("CAPTURE_SCREENSHOT", { popupSession: result.popupSession, options: {} }, run.popupSender).then(() => null, error => error);
  assert.equal(failure?.message, "Öffne OwnScreen auf der Webseite, von der du einen Screenshot möchtest.");
  // The menu translates German messages, so the error must have a translation row.
  const { translateText } = await import("../chrome-extension/i18n.js");
  assert.equal(translateText(failure.message, "en"), "Open OwnScreen on the web page you want to capture.");
});
for (const [page, url, block] of [["a Chrome page", "chrome://newtab/", false], ["an Edge page", "edge://settings/", false], ["a page that blocks extension scripts", "https://chromewebstore.google.com/", true]]) {
  test(`on ${page} the menu offers only the visible part, which Chrome still lets the extension capture`, async () => {
    const run = await background(); run.openPopup(); run.setActiveTab({ id: 9, windowId: 5, url, title: "Protected" });
    if (block) run.blockPageScripts();
    const result = await run.api("INIT_POPUP", {}, run.popupSender);
    assert.equal(result.state.targetTabId, 9); assert.equal(result.state.targetPageAccess, false);
    const shot = await run.api("CAPTURE_SCREENSHOT", { popupSession: result.popupSession, options: { mode: "visible" } }, run.popupSender);
    assert.ok(shot.ok !== false); assert.equal(run.state().screenshotInProgress, false);
    for (const mode of ["fullpage", "region"]) {
      const failure = await run.api("CAPTURE_SCREENSHOT", { popupSession: result.popupSession, options: { mode } }, run.popupSender).then(() => null, error => error);
      assert.equal(failure?.message, "Auf dieser Seite geht nur ein Screenshot des sichtbaren Teils.");
      const { translateText } = await import("../chrome-extension/i18n.js");
      assert.equal(translateText(failure.message, "en"), "On this page, only the visible part can be captured.");
    }
  });
}
test("a slow page check from a menu opened earlier does not replace the tab of the menu opened now", async () => {
  const run = await background(); run.openPopup();
  let release; run.holdTargetProbe(1, new Promise(resolve => { release = resolve; }));
  const first = run.api("INIT_POPUP", {}, run.popupSender);
  await new Promise(resolve => setTimeout(resolve, 10));
  run.setActiveTab({ id: 9, windowId: 5, url: "https://second.test/", title: "Second" });
  await run.api("INIT_POPUP", {}, run.popupSender);
  release(); await first;
  assert.equal(run.state().targetTabId, 9); assert.equal(run.state().targetTitle, "Second");
});
test("when Chrome refuses the visible part because OwnScreen was not opened from its icon, the error says what to do", async () => {
  const run = await background(); run.openPopup(); run.setActiveTab({ id: 9, windowId: 5, url: "https://chromewebstore.google.com/", title: "Store" });
  run.blockPageScripts(); run.denyCapture();
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  const failure = await run.api("CAPTURE_SCREENSHOT", { popupSession: result.popupSession, options: { mode: "visible" } }, run.popupSender).then(() => null, error => error);
  assert.equal(failure?.message, "Chrome erlaubt diesen Screenshot nur, wenn du OwnScreen über das Symbol in der Symbolleiste öffnest.");
  const { translateText } = await import("../chrome-extension/i18n.js");
  assert.equal(translateText(failure.message, "en"), "Chrome only allows this screenshot when you open OwnScreen from its toolbar icon.");
});
test("a delayed screenshot is discarded when the tab shows another page by the time it is taken", async () => {
  const run = await background(); run.openPopup(); run.setActiveTab({ id: 9, windowId: 5, url: "chrome://settings/", title: "Settings" });
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  const shooting = run.api("CAPTURE_SCREENSHOT", { popupSession: result.popupSession, options: { mode: "visible", delaySeconds: 1 } }, run.popupSender).then(() => null, error => error);
  await new Promise(resolve => setTimeout(resolve, 200));
  run.setActiveTab({ id: 9, windowId: 5, url: "chrome://settings/payments", title: "Payments" });
  const failure = await shooting;
  assert.equal(failure?.message, "Die Seite hat sich während des Screenshots geändert. Versuche es erneut.");
  const { translateText } = await import("../chrome-extension/i18n.js");
  assert.equal(translateText(failure.message, "en"), "The page changed while the screenshot was being taken. Try again.");
});
test("a tab region recording on a Chrome page reports the block before it closes the menu", async () => {
  const run = await background(); run.openPopup(); run.setActiveTab({ id: 9, windowId: 5, url: "chrome://settings/", title: "Settings" });
  await run.api("INIT_POPUP", {}, run.popupSender);
  run.events.length = 0;
  await assert.rejects(run.start({ source: "tab", regionCapture: true }), /Chrome schützt diese Seite/);
  assert.equal(run.events.includes("POPUP_DISABLE"), false);
});
test("a capture shortcut overtaken by a newer menu captures nothing instead of the newer menu's tab", async () => {
  const run = await background(); run.openPopup();
  let release; run.holdTargetProbe(1, new Promise(resolve => { release = resolve; }));
  run.shortcut("capture-visible", { id: 1, windowId: 5, url: "https://fixture.test/", title: "Fixture" });
  await new Promise(resolve => setTimeout(resolve, 10));
  run.setActiveTab({ id: 9, windowId: 5, url: "chrome://settings/", title: "Settings" });
  await run.api("INIT_POPUP", {}, run.popupSender);
  release();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(run.savedImages, []);
});
test("a screenshot is discarded when the tab shows another page right before or during the capture", async () => {
  for (const during of [false, true]) {
    const run = await background(); run.openPopup(); run.setActiveTab({ id: 9, windowId: 5, url: "chrome://settings/", title: "Settings" });
    const result = await run.api("INIT_POPUP", {}, run.popupSender);
    if (during) run.navigateDuringCapture("chrome://settings/payments");
    const shooting = run.api("CAPTURE_SCREENSHOT", { popupSession: result.popupSession, options: { mode: "visible" } }, run.popupSender).then(() => null, error => error);
    if (!during) { await new Promise(resolve => setTimeout(resolve, 60)); run.setActiveTab({ id: 9, windowId: 5, url: "chrome://settings/payments", title: "Payments" }); }
    assert.equal((await shooting)?.message, "Die Seite hat sich während des Screenshots geändert. Versuche es erneut.");
    assert.deepEqual(run.savedImages, []);
  }
});
test("a screenshot is discarded when Chrome showed another tab during the capture, even if the chosen tab is back by the final check", async () => {
  const run = await background(); run.openPopup(); run.setActiveTab({ id: 9, windowId: 5, url: "https://first.test/", title: "First" });
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  run.switchTabDuringCapture(10);
  const failure = await run.api("CAPTURE_SCREENSHOT", { popupSession: result.popupSession, options: { mode: "visible" } }, run.popupSender).then(() => null, error => error);
  assert.equal(failure?.message, "Der aktive Tab hat gewechselt. Der Screenshot wurde abgebrochen, damit keine andere Seite aufgenommen wird.");
  assert.deepEqual(run.savedImages, []); assert.equal(run.state().screenshotInProgress, false);
});
test("the toolbar hint appears for a missing grant on any page, and other capture errors such as a policy block stay as they are", async () => {
  const granted = await background(); granted.openPopup(); granted.denyCapture();
  const normal = await granted.api("INIT_POPUP", {}, granted.popupSender);
  const missing = await granted.api("CAPTURE_SCREENSHOT", { popupSession: normal.popupSession, options: { mode: "visible" } }, granted.popupSender).then(() => null, error => error);
  assert.equal(missing?.message, "Chrome erlaubt diesen Screenshot nur, wenn du OwnScreen über das Symbol in der Symbolleiste öffnest.");
  const policy = await background(); policy.openPopup(); policy.setActiveTab({ id: 9, windowId: 5, url: "chrome://settings/", title: "Settings" });
  policy.failCapture("Taking screenshots has been disabled");
  const blocked = await policy.api("INIT_POPUP", {}, policy.popupSender);
  const failure = await policy.api("CAPTURE_SCREENSHOT", { popupSession: blocked.popupSession, options: { mode: "visible" } }, policy.popupSender).then(() => null, error => error);
  assert.equal(failure?.message, "Taking screenshots has been disabled");
});
test("a shortcut screenshot is discarded when the tab moved to another page of the same site before it started", async () => {
  const run = await background(); run.openPopup();
  let release; run.holdTargetProbe(1, new Promise(resolve => { release = resolve; }));
  run.shortcut("capture-visible", { id: 1, windowId: 5, url: "https://fixture.test/public", title: "Public" });
  await new Promise(resolve => setTimeout(resolve, 10));
  run.setActiveTab({ id: 1, windowId: 5, url: "https://fixture.test/private", title: "Private" });
  release();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(run.savedImages, []);
  assert.equal(run.state().error, "Die Seite hat sich während des Screenshots geändert. Versuche es erneut.");
});
test("a full page screenshot is discarded when the page is replaced while its last part is captured", async () => {
  const run = await background(); run.openPopup(); run.replaceDocumentDuringCapture();
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  const failure = await run.api("CAPTURE_SCREENSHOT", { popupSession: result.popupSession, options: { mode: "fullpage" } }, run.popupSender).then(() => null, error => error);
  assert.equal(failure?.message, "Die Seite hat sich während des Screenshots geändert. Versuche es erneut.");
  assert.deepEqual(run.savedImages, []);
});
test("a screenshot shortcut pressed while OwnScreen is busy leaves the current target alone", async () => {
  const run = await background(); run.openPopup();
  let release, reached; const held = new Promise(resolve => { reached = resolve; });
  run.holdScreenshotPage(new Promise(resolve => { release = resolve; }), reached);
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  const shooting = run.api("CAPTURE_SCREENSHOT", { popupSession: result.popupSession, options: { mode: "visible" } }, run.popupSender);
  await held;
  run.shortcut("capture-visible", { id: 9, windowId: 5, url: "https://other.test/", title: "Other" });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(run.state().targetTabId, 1);
  release(); await shooting;
});
test("a frozen page does not keep the menu from opening, and the menu keeps every capture available as before", async () => {
  const run = await background(); run.openPopup();
  run.holdTargetProbe(1, new Promise(() => {}));
  const result = await Promise.race([run.api("INIT_POPUP", {}, run.popupSender), new Promise(resolve => setTimeout(() => resolve("timeout"), 2000))]);
  assert.notEqual(result, "timeout");
  assert.equal(result.state.targetTabId, 1); assert.equal(result.state.targetPageAccess, true);
});
test("a full page screenshot is discarded when the tab is redirected to another page while the page script loads", async () => {
  const run = await background(); run.openPopup();
  let release, reached; const held = new Promise(resolve => { reached = resolve; });
  run.holdScreenshotPage(new Promise(resolve => { release = resolve; }), reached);
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  const shooting = run.api("CAPTURE_SCREENSHOT", { popupSession: result.popupSession, options: { mode: "fullpage" } }, run.popupSender).then(() => null, error => error);
  await held;
  run.setActiveTab({ id: 1, windowId: 5, url: "https://fixture.test/account", title: "Account" });
  release();
  assert.equal((await shooting)?.message, "Die Seite hat sich während des Screenshots geändert. Versuche es erneut.");
  assert.deepEqual(run.savedImages, []);
});
test("a tab whose address Chrome hides is not offered for capture, because a page change could not be noticed", async () => {
  const run = await background(); run.openPopup(); run.setActiveTab({ id: 9, windowId: 5, title: "Hidden" });
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  assert.equal(result.state.targetTabId, null);
});
test("a normal web page keeps full page and area capture", async () => {
  const run = await background(); run.openPopup();
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  assert.equal(result.state.targetTabId, 1); assert.equal(result.state.targetPageAccess, true);
});
test("the menu opened during a full-screen recording keeps it running", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true, controlsHidden: true });
  run.openPopup();
  const result = await run.api("INIT_POPUP", {}, run.popupSender);
  assert.ok(!run.events.includes("PAUSE")); assert.equal(result.popupSafe, true);
  assert.equal(run.state().status, "recording");
});
test("the full-screen recording icon opens the menu without pausing", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true, controlBarEnabled: true });
  run.clickAction();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(run.events.includes("OPEN_POPUP"));
  assert.ok(!run.events.includes("PAUSE") && !run.events.includes("BAR_CREATE"));
  assert.equal(run.state().status, "recording");
});
test("a full-screen recording turns the icon menu back on after it starts", async () => {
  const run = await background(); run.openPopup();
  const popup = await run.api("INIT_POPUP", {}, run.popupSender);
  await run.api("START_RECORDING", { popupSession: popup.popupSession, options: { source: "screen" } }, run.popupSender);
  await run.settled();
  assert.equal(run.state().status, "recording");
  const events = run.events;
  assert.ok(events.lastIndexOf("POPUP_ENABLE") > events.lastIndexOf("POPUP_DISABLE"));
  assert.equal(run.state().popupHidden, false);
});
test("the stop shortcut stops an ongoing full-screen recording without opening any controls", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true });
  run.stopShortcut();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(run.events.includes("STOP"));
  assert.ok(!run.events.includes("OPEN_POPUP") && !run.events.includes("BAR_CREATE"));
  assert.equal(run.state().status, "idle");
});
test("resuming a full-screen recording from the menu does not close or disable the menu", async () => {
  const run = await background({ status: "paused", sourceMode: "screen", engineContext: "controls", hostOnly: true, controlsHidden: true });
  run.openPopup(); const popup = await run.api("INIT_POPUP", {}, run.popupSender); run.events.length = 0;
  await run.api("RESUME_RECORDING", { popupSession: popup.popupSession }, run.popupSender);
  assert.ok(run.events.includes("RESUME"));
  assert.ok(!run.events.includes("POPUP_DISABLE") && !run.events.includes("POPUP_HIDE"));
  assert.equal(run.state().status, "recording"); assert.notEqual(run.state().popupHidden, true);
});
test("popup sessions remain document-bound across a service worker restart", async () => {
  const first = await background(); first.openPopup();
  const popup = await first.api("INIT_POPUP", {}, first.popupSender);
  const restarted = await background({}, first.session);
  restarted.openPopup();
  await restarted.api("GET_STATE", { popupSession: popup.popupSession }, restarted.popupSender);
  await assert.rejects(restarted.api("GET_STATE", { popupSession: popup.popupSession }, { ...restarted.popupSender, documentId: "foreign-document" }), /popup|Menü erneut/);
});
test("native popup senders without document fields bind to the actual POPUP context only", async () => {
  const run = await background(); run.openPopup();
  const native = { id: ID, url: EXT + "popup.html" };
  const popup = await run.api("INIT_POPUP", {}, native);
  assert.equal(popup.popupSafe, true);
  await run.api("GET_STATE", { popupSession: popup.popupSession }, native);
  await assert.rejects(run.api("INIT_POPUP", {}, { ...native, tab: { id: 9 } }), /Invalid recorder popup/);
  run.closePopup();
  await assert.rejects(run.api("GET_STATE", { popupSession: popup.popupSession }, native), /Invalid recorder popup/);
});
test("accepted popup setup survives popup closure and reserves against duplicate starts", async () => {
  const run = await background(); run.openPopup();
  const popup = await run.api('INIT_POPUP', {}, run.popupSender);
  const request = { popupSession: popup.popupSession, options: { source: 'window' } };
  const results = await Promise.allSettled([run.api('START_RECORDING', request, run.popupSender), run.api('START_RECORDING', request, run.popupSender)]);
  assert.equal(results.filter(result => result.status === 'fulfilled' && result.value.accepted).length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  run.closePopup();
  await run.settled();
  assert.equal(run.state().status, "recording");
  assert.equal(run.events.filter(event => event === 'PICKER').length, 1);
  assert.ok(run.events.indexOf('POPUP_DISABLE') < run.events.indexOf('BEGIN'));
  assert.equal(run.state().controlsHidden, true); assert.equal(run.state().hostOnly, true);
});

async function offscreen(globals = {}) {
  const context = vm.createContext({ ...globals, createSpeakerTracks: () => null, messageRecording: record => record, ExtensionStore: {}, normalizeOptions: value => value, finalizeWebm: value => value, recordingUrlCache, shareBlockedByFirefox, SHARE_BLOCKED_NOTICE,
    chrome: { runtime: { id: ID, onMessage: { addListener() {} }, sendMessage: async () => ({}) } },
    setTimeout, clearTimeout, setInterval, clearInterval, URL, Blob, console });
  const source = (await readFile(new URL("../chrome-extension/offscreen.js", import.meta.url), "utf8"))
    .replace(/^import[^\n]+\n/gm, "") + "\nglobalThis.engineTest={freshFrames,pause,sourceCrop,setAutoStop,setVideo:v=>sourceVideo=v,setSource:v=>source=v,setProcessor:c=>globalThis.MediaStreamTrackProcessor=c,setRecorder:r=>recorder=r,setState:s=>state=s,getState:()=>state};";
  vm.runInContext(source, context); return context.engineTest;
}
test("audio only waits for no picture frames, which a still meeting page never sends, but fails on an ended source", async () => {
  const engine = await offscreen();
  engine.setState({ status: "preparing", settings: { audioOnly: true } });
  engine.setVideo({ requestVideoFrameCallback: () => 1, cancelVideoFrameCallback() {} });
  const track = { readyState: "live" };
  engine.setSource({ getVideoTracks: () => [track], getAudioTracks: () => [{ readyState: "live" }] });
  await engine.freshFrames(3);
  track.readyState = "ended";
  await assert.rejects(engine.freshFrames(3), /ended/);
});
test("fresh-frame barrier requires three new capture frames before it resolves", async () => {
  const engine = await offscreen(); let callback, resolved = false;
  engine.setVideo({ requestVideoFrameCallback: next => { callback = next; return 1; }, cancelVideoFrameCallback() {} });
  const barrier = engine.freshFrames(3).then(() => { resolved = true; });
  callback(); await Promise.resolve(); assert.equal(resolved, false);
  callback(); await Promise.resolve(); assert.equal(resolved, false);
  callback(); await barrier; assert.equal(resolved, true);
});
test("a hidden Firefox tab, which paints no video, waits the time of the frames instead of frame callbacks", async () => {
  const engine = await offscreen({ document: { hidden: true } });
  engine.setVideo({ requestVideoFrameCallback: () => { throw new Error("A hidden tab never calls back"); } });
  engine.setSource({ getVideoTracks: () => [{ getSettings: () => ({ frameRate: 30 }) }] });
  const started = Date.now();
  await engine.freshFrames(3);
  assert.ok(Date.now() - started >= 300);
});
test("hidden offscreen frame barrier consumes and closes fresh source frames independently of video compositing", async () => {
  const engine = await offscreen(); let reads = 0, closed = 0, cancelled = false, stopped = false;
  const clone = { stop() { stopped = true; } };
  engine.setSource({ getVideoTracks: () => [{ clone: () => clone }] });
  engine.setProcessor(class {
    constructor(options) {
      assert.equal(options.track, clone);
      this.readable = { getReader: () => ({
        read: async () => { reads++; return { value: { close() { closed++; } }, done: false }; },
        cancel: async () => { cancelled = true; },
      }) };
    }
  });
  await engine.freshFrames(3);
  assert.equal(reads, 3); assert.equal(closed, 3); assert.equal(cancelled, true); assert.equal(stopped, true);
});
test("offscreen pause does not publish paused state until actual MediaRecorder pause event", async () => {
  const engine = await offscreen(); let acknowledge;
  const recorder = { state: "recording", addEventListener: (_type, listener) => { acknowledge = listener; }, pause() { this.state = "paused"; } };
  engine.setRecorder(recorder); engine.setState({ status: "recording", elapsedMs: 0, startedAt: Date.now() });
  const paused = engine.pause(); await Promise.resolve(); assert.equal(engine.getState().status, "recording");
  acknowledge(); await paused; assert.equal(engine.getState().status, "paused");
});

async function nativeChooser({ active = true, reject, userAgent = 'Chrome/140', delay = 0 } = {}) {
  const calls = [], selected = { getVideoTracks: () => [{ getSettings: () => ({ displaySurface: 'monitor' }) }] };
  const source = await readFile(new URL('../chrome-extension/offscreen.js', import.meta.url), 'utf8');
  const functions = source.slice(source.indexOf('function captureSourceMode('), source.indexOf('async function playable('));
  let state = { status: 'idle' }, prepared;
  const context = vm.createContext({ controlsFrame: true, controlsFrameTabId: 3, recorder: null,
    normalizeOptions: value => ({ frameRate: 30, systemAudio: true, ...value }),
    state, change: patch => { Object.assign(state, patch); }, stopStreams: () => {},
    publicState: () => ({ ...state }), shareBlockedByFirefox, SHARE_BLOCKED_NOTICE, Date,
    navigator: { userAgent, userActivation: { isActive: active }, mediaDevices: { getDisplayMedia: options => {
      calls.push(options);
      if (!reject) return Promise.resolve(selected);
      return delay ? new Promise((resolve, fail) => setTimeout(() => fail(reject), delay)) : Promise.reject(reject);
    } } },
    prepare: async value => { prepared = value; return { state: { status: 'preparing' } }; },
    chrome: { runtime: { sendMessage: async () => ({}) } }, setInterval, clearInterval,
  });
  vm.runInContext(functions + '\nglobalThis.chooser={selectSource,captureSourceMode};', context);
  return { ...context.chooser, calls, selected, prepared: () => prepared };
}
test('standard sharing chooser is called immediately from trusted host activation', async () => {
  const engine = await nativeChooser();
  const selection = engine.selectSource({ source: 'tab' });
  assert.equal(engine.calls.length, 1);
  assert.equal(engine.calls[0].video.displaySurface, 'browser');
  assert.equal(engine.calls[0].selfBrowserSurface, 'exclude');
  await selection;
  assert.equal(engine.prepared().stream, engine.selected);
});
test('source requests without a direct user gesture cannot open the standard chooser', async () => {
  const engine = await nativeChooser({ active: false });
  assert.throws(() => engine.selectSource({ source: 'window' }), /Schaltfläche/);
  assert.equal(engine.calls.length, 0);
});
test('the selected track controls source safety even when it differs from requested tab mode', async () => {
  const engine = await nativeChooser();
  for (const [surface, expected] of [['browser', 'tab'], ['window', 'window'], ['monitor', 'screen'], [undefined, 'screen'], ['future', 'screen']]) {
    const stream = { getVideoTracks: () => [{ getSettings: () => ({ displaySurface: surface }) }] };
    assert.equal(engine.captureSourceMode(stream), expected);
  }
});
test('standard chooser cancellation leaves a retryable idle setup', async () => {
  const error = new Error('Permission dismissed'); error.name = 'NotAllowedError';
  const engine = await nativeChooser({ reject: error });
  const result = await engine.selectSource({ source: 'window' });
  assert.equal(result.cancelled, true);
  assert.equal(result.state.status, 'idle');
  assert.equal(result.state.sourceReady, false);
});
test('Firefox: an instant refusal explains its remembered block, a slower one stays a cancel', async () => {
  const error = new Error('The request is not allowed'); error.name = 'NotAllowedError';
  const firefox = 'Mozilla/5.0 Gecko/20100101 Firefox/161.0';
  const blocked = await (await nativeChooser({ reject: error, userAgent: firefox })).selectSource({ source: 'screen' });
  assert.equal(blocked.cancelled, true);
  assert.equal(blocked.state.notice, SHARE_BLOCKED_NOTICE);
  const declined = await (await nativeChooser({ reject: error, userAgent: firefox, delay: 600 })).selectSource({ source: 'screen' });
  assert.match(declined.state.notice, /^Auswahl abgebrochen/);
  const chrome = await (await nativeChooser({ reject: error })).selectSource({ source: 'screen' });
  assert.match(chrome.state.notice, /^Auswahl abgebrochen/);
});
test('system-level screen permission denial is actionable rather than treated as cancellation', async () => {
  const error = new Error('Permission denied by system'); error.name = 'NotAllowedError';
  const engine = await nativeChooser({ reject: error });
  await assert.rejects(engine.selectSource({ source: 'window' }), /Systemeinstellungen.*Bildschirmaufnahme/);
});
test('an unreadable selected display reports a useful source permission error', async () => {
  const error = new Error('Could not start video source'); error.name = 'NotReadableError';
  const engine = await nativeChooser({ reject: error });
  await assert.rejects(engine.selectSource({ source: 'window' }), /Quelle.*Bildschirmaufnahme-Berechtigung/);
});
test('a monitor returned for a requested tab is recorded as a screen with the floating bar', async () => {
  const run = await background();
  run.setSelectionMode('screen');
  await run.start({ source: 'tab' });
  assert.equal(run.state().sourceMode, 'screen');
  assert.ok(run.events.includes('HIDE_FOR_CAPTURE'));
  assert.equal(run.state().barVisible, false); assert.equal(run.barCreations(), 0);
  assert.equal(run.state().popupHidden, false); // The icon opens the recording menu again.
});

test("camera-only recording skips the desktop picker and starts the persistent media engine", async () => {
  const run = await background();
  await run.start({ source: "camera", camera: true, microphone: false, controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.equal(run.state().sourceMode, "camera");
  assert.equal(run.events.includes("PICKER"), false);
  const prepared = run.mediaRequests.find(message => message.type === "PREPARE");
  assert.equal(prepared.cameraOnly, true);
  assert.equal(prepared.options.source, "camera");
});

test("custom tab region uses selected page coordinates and a consumer-bound tab token", async () => {
  const run = await background();
  await run.start({ source: "tab", regionCapture: true, controlBar: false, systemAudio: true });
  assert.equal(run.state().status, "recording");
  assert.equal(run.events.includes("PICKER"), false);
  assert.ok(run.events.indexOf("SELECT_REGION") < run.events.indexOf("TAB_TOKEN"));
  assert.deepEqual({ ...run.tabCaptureRequest() }, { targetTabId: 1, consumerTabId: 3 });
  const prepared = run.mediaRequests.find(message => message.type === "PREPARE");
  assert.equal(prepared.tabStream, true);
  assert.equal(prepared.options.region.width, 160);
  assert.equal(prepared.options.region.height, 120);
});

test("canceling the page region selector starts no picker, token, or recorder", async () => {
  const run = await background();
  run.setRegionSelection(null);
  const result = await run.start({ source: "tab", regionCapture: true });
  assert.equal(result.state.status, "idle");
  assert.match(result.state.notice, /abgebrochen/i);
  for (const event of ["PICKER", "TAB_TOKEN", "PREPARE", "BEGIN"]) assert.equal(run.events.includes(event), false, event);
});

test("window and monitor regions wait for confirmation after the native chooser", async () => {
  for (const source of ["window", "screen"]) {
    const run = await background();
    await run.start({ source, regionCapture: true, controlBar: false, systemAudio: false });
    assert.deepEqual(run.pickerRequest().sources, [source]);
    assert.equal(run.state().choosingRegion, true);
    assert.equal(run.state().status, "preparing");
    assert.ok(run.events.indexOf("TAB_RESTORE") < run.events.indexOf("PREVIEW_REGION"));
    assert.equal(run.events.includes("BEGIN"), false);
    const region = { x: 120, y: 80, width: 320, height: 240, viewportWidth: 800, viewportHeight: 600 };
    await run.api("CONFIRM_CAPTURE_REGION", { region });
    assert.equal(run.state().choosingRegion, false);
    assert.equal(run.state().status, "recording");
    assert.deepEqual(run.state().settings.region, region);
    assert.ok(run.events.indexOf("SET_CAPTURE_REGION") < run.events.indexOf("BEGIN"));
    assert.equal(run.hostTabActive(), false);
  }
});

test("canceling a desktop region releases the selected stream and returns to the original tab", async () => {
  const run = await background();
  await run.start({ source: "screen", regionCapture: true });
  await run.api("CANCEL_CAPTURE_REGION");
  assert.equal(run.state().status, "idle");
  assert.equal(run.state().choosingRegion, false);
  assert.match(run.state().notice, /abgebrochen/i);
  assert.equal(run.hostTabActive(), false);
  assert.equal(run.events.includes("STOP"), true);
  assert.equal(run.events.includes("BEGIN"), false);
  assert.equal(run.events.includes("POPUP_ENABLE"), true);
});

test("recording crop scales selected CSS coordinates to actual captured video pixels", async () => {
  const engine = await offscreen();
  engine.setVideo({ videoWidth: 1920, videoHeight: 1080 });
  engine.setState({ settings: { region: { x: 100, y: 50, width: 200, height: 120, viewportWidth: 1280, viewportHeight: 720 } } });
  assert.deepEqual({ ...engine.sourceCrop() }, { x: 150, y: 75, width: 300, height: 180 });
  engine.setState({ settings: {} });
  assert.deepEqual({ ...engine.sourceCrop() }, { x: 0, y: 0, width: 1920, height: 1080 });
});

test("auto-stop changes cannot mutate a stopped recorder and preserve other active settings", async () => {
  const engine = await offscreen();
  engine.setState({ status: "idle", settings: { source: "camera" } });
  assert.throws(() => engine.setAutoStop(10), /keine Aufnahme/);
  engine.setRecorder({ state: "paused" });
  engine.setState({ status: "paused", settings: { source: "camera", microphone: false } });
  const result = engine.setAutoStop(150);
  assert.equal(result.state.settings.source, "camera");
  assert.equal(result.state.settings.microphone, false);
  assert.equal(result.state.settings.autoStopSeconds, 150);
});

test("live auto-stop API preserves a paused capture and rejects out-of-range updates", async () => {
  const run = await background({ status: "paused", engineContext: "controls", sourceMode: "camera", settings: { source: "camera" } });
  const result = await run.api("SET_AUTO_STOP", { seconds: 150 });
  assert.equal(result.state.status, "paused");
  assert.equal(result.state.settings.autoStopSeconds, 150);
  for (const seconds of [-1, 21601, Infinity, "invalid"]) await assert.rejects(run.api("SET_AUTO_STOP", { seconds }), /Dauer/);
  const idle = await background();
  await assert.rejects(idle.api("SET_AUTO_STOP", { seconds: 150 }), /keine Aufnahme/);
});

test("camera-only sessions reject page drawing rather than injecting unrelated tabs", async () => {
  const run = await background({ status: "recording", engineContext: "controls", sourceMode: "camera" });
  await assert.rejects(run.api("SET_RECORDING_ANNOTATION", { mode: "pen" }), /Kameraaufnahme/);
});

test("a source viewport change pauses custom-region capture and prevents unsafe resume", async () => {
  const run = await background();
  await run.start({ source: "tab", regionCapture: true, controlBar: false });
  const page = { id: ID, url: "https://fixture.test/", tab: { id: 1 }, frameId: 0 };
  await run.api("REGION_VIEWPORT_CHANGED", { width: 900, height: 600 }, { ...page, tab: { id: 9 } });
  assert.equal(run.state().status, "recording");
  await run.api("REGION_VIEWPORT_CHANGED", { width: 800, height: 600 }, page);
  assert.equal(run.state().status, "recording");
  await run.api("REGION_VIEWPORT_CHANGED", { width: 900, height: 600 }, page);
  assert.equal(run.state().status, "paused");
  assert.equal(run.state().regionInvalid, true);
  await assert.rejects(run.api("RESUME_RECORDING"), /Seitengröße/);
  assert.equal(run.events.includes("RESUME"), false);
});

test("a full database still lists committed bytes for an interrupted recording", async () => {
  const run = await background();
  run.media.status = "recording";
  run.setRecordingUpdateError(new DOMException("Storage exhausted", "QuotaExceededError"));
  const { recordings } = await run.api("GET_RECORDINGS");
  assert.equal(recordings[0].id, run.media.id);
  assert.equal(recordings[0].bytes, run.media.bytes);
  assert.equal(recordings[0].status, "interrupted");
});

test("missing meeting sound stops the start and asks; choosing again records with sound", async () => {
  const run = await background();
  run.setSourceAudio(false); run.answerAudioWarning("retry");
  await run.start({ source: "window", systemAudio: true, controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.equal(run.events.filter(event => event === "AUDIO_WARNING").length, 1);
  assert.equal(run.events.filter(event => event === "PICKER").length, 2);
  assert.ok(run.events.indexOf("AUDIO_WARNING") < run.events.lastIndexOf("PICKER"));
  assert.ok(run.events.lastIndexOf("PICKER") < run.events.indexOf("BEGIN"));
});
test("recording without the missing sound needs an explicit confirmation", async () => {
  const run = await background();
  run.setSourceAudio(false); run.answerAudioWarning("continue");
  await run.start({ source: "window", systemAudio: true, controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.ok(run.events.includes("AUDIO_WARNING"), "asked about the missing sound");
  assert.ok(run.events.indexOf("AUDIO_WARNING") < run.events.indexOf("BEGIN"));
});
test("cancelling or closing the missing-sound question never starts a recording", async () => {
  for (const answer of ["cancel", "close"]) {
    const run = await background();
    run.setSourceAudio(false); run.answerAudioWarning(answer);
    const result = await run.start({ source: "screen", systemAudio: true, controlBar: false });
    assert.equal(result.state.status, "idle");
    assert.ok(run.events.includes("AUDIO_WARNING") && !run.events.includes("BEGIN"));
  }
});
test("a tab region recording with its source sound switched off is not questioned", async () => {
  const run = await background();
  run.setSourceAudio(false);
  await run.start({ source: "tab", regionCapture: true, systemAudio: false, controlBar: false });
  assert.ok(!run.events.includes("AUDIO_WARNING"));
});
test("with the message switched off, a missing source sound starts without asking", async () => {
  const run = await background();
  run.setSourceAudio(false);
  await run.start({ source: "screen", systemAudio: true, sourceAudioWarning: false, controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.ok(!run.events.includes("AUDIO_WARNING"));
});
test("\"don't show again\" is saved with the answer to the missing-sound message", async () => {
  const run = await background();
  run.setSourceAudio(false); run.answerAudioWarning({ choice: "continue", dontShowAgain: true });
  await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.equal(run.savedSettings().sourceAudioWarning, false);
});
test("after \"don't show again\", choosing a silent source again does not ask a second time", async () => {
  const run = await background();
  run.setSourceAudio(false); run.answerAudioWarning({ choice: "retry", dontShowAgain: true, fixesAudio: false });
  await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.equal(run.events.filter(event => event === "AUDIO_WARNING").length, 1);
});
test("a failed opt-out write still answers the missing-sound question", async () => {
  const run = await background();
  run.setSourceAudio(false); run.failOptOutWrite(); run.answerAudioWarning({ choice: "continue", dontShowAgain: true });
  await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(run.state().status, "recording");
});
test("with the microphone off, a missing source sound is a silent video and cannot be opted out of", async () => {
  const run = await background();
  run.setSourceAudio(false); run.answerAudioWarning("continue");
  await run.start({ source: "screen", systemAudio: true, microphone: false, sourceAudioWarning: false, controlBar: false });
  assert.equal(run.events.filter(event => event === "AUDIO_WARNING").length, 1);
  const url = run.warningUrls()[0];
  assert.equal(url.searchParams.get("optional"), null);
  assert.equal(url.searchParams.get("microphoneOff"), "1");
});
test("with the message switched off, a missing microphone still brings up the source sound too", async () => {
  // Otherwise only "Mikrofon fehlt" would show and the video would be silent.
  const run = await background();
  run.setSourceAudio(false); run.setMicrophoneAudio(false); run.answerAudioWarning("continue");
  await run.start({ source: "window", systemAudio: true, microphone: true, sourceAudioWarning: false, controlBar: false });
  assert.deepEqual(run.warningUrls()[0].searchParams.get("missing").split(","), ["source", "microphone"]);
});
test("a meeting recording keeps a tab-region sound saved as off before the update", async () => {
  const run = await background();
  run.enableMeetings(); run.saveSettings({ source: "tab", regionCapture: true, systemAudio: false });
  const meeting = { id: ID, url: "https://meet.google.com/abc-defg-hij", tab: { id: 1, windowId: 5, title: "Meet" }, frameId: 0 };
  await run.api("START_MEETING_RECORDING", { audioOnly: false }, meeting);
  await run.settled();
  assert.equal(run.savedSettings().tabRegionAudio, false);
});
test("a sound-only meeting recording does not make later recordings sound-only", async () => {
  const run = await background();
  run.enableMeetings(); run.saveSettings({ source: "screen", audioOnly: false }); run.skipAudioOnlyInfo();
  const meeting = { id: ID, url: "https://meet.google.com/abc-defg-hij", tab: { id: 1, windowId: 5, title: "Meet" }, frameId: 0 };
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, meeting);
  await run.settled();
  assert.equal(run.state().settings.audioOnly, true, "The meeting itself records sound only");
  assert.equal(run.savedSettings().audioOnly, false, "The saved choice for the next recording keeps its picture");
});
test("the opt-out is offered when only the source sound is missing", async () => {
  const run = await background();
  run.setSourceAudio(false); run.answerAudioWarning("continue");
  await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(run.warningUrls()[0].searchParams.get("optional"), "1");
});
test("cancelling keeps the missing-sound message even with \"don't show again\" ticked", async () => {
  const run = await background();
  run.setSourceAudio(false); run.answerAudioWarning({ choice: "cancel", dontShowAgain: true });
  const result = await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(result.state.status, "idle");
  assert.notEqual(run.savedSettings().sourceAudioWarning, false);
});
test("an answer without \"don't show again\" keeps the message switched on", async () => {
  const run = await background();
  run.setSourceAudio(false); run.answerAudioWarning("continue");
  await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.notEqual(run.savedSettings().sourceAudioWarning, false);
});
test("audio-only recording never offers a window, which Chrome cannot deliver sound for", async () => {
  const run = await background();
  await run.start({ source: "screen", audioOnly: true, systemAudio: true, controlBar: false });
  assert.deepEqual(run.pickerRequest().sources, ["screen", "tab", "audio"]);
});
test("the control bar is placed inside the page without a window where Chrome allows it", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "window" });
  assert.equal(run.state().barVisible, true);
  assert.ok(run.events.includes("BAR_EMBED:1") && !run.events.includes("BAR_CREATE"));
  const embedded = { id: ID, url: run.barUrl(), tab: { id: 1 }, frameId: 4 };
  // A copy of the bar framed by the page itself lacks the placement secret.
  await assert.rejects(run.api("INIT_FLOATING_BAR", { barTabId: 1 }, { ...embedded, url: EXT + "floatingbar.html#tab=1" }), /Invalid control bar/);
  assert.equal((await run.api("INIT_FLOATING_BAR", { barTabId: 1 }, embedded)).barSafe, true);
  await assert.rejects(run.api("INIT_FLOATING_BAR", { barTabId: 1 }, { ...embedded, tab: { id: 9 } }), /Invalid control bar/);
  await assert.rejects(run.api("INIT_FLOATING_BAR", { barTabId: 1 }, { ...embedded, frameId: 0 }), /Invalid control bar/);
  await run.api("PAUSE_RECORDING", { barTabId: 1 }, embedded);
  assert.equal(run.state().status, "paused");
  await run.api("STOP_RECORDING", { barTabId: 1 }, embedded);
  assert.equal(run.state().barVisible, false);
});
test("a meeting or shortcut start without a chosen cloud folder opens the folder choice instead of recording", async () => {
  const run = await background();
  run.enableMeetings(); run.saveSettings({ source: "tab", saveDestination: "onedrive" });
  run.missingCloudFolders.add("onedrive");
  const meeting = { id: ID, url: "https://meet.google.com/abc-defg-hij", tab: { id: 1, windowId: 5, title: "Meet" }, frameId: 0 };
  await assert.rejects(run.api("START_MEETING_RECORDING", { audioOnly: false }, meeting), /Ordner/);
  await run.settled();
  assert.ok(!run.events.some(event => ["PICKER", "DISPLAY_PICKER", "PREPARE"].includes(event)), "no recording was prepared");
  assert.ok(run.openedTabs.some(url => url.endsWith("options.html#cloudFolder-onedrive")), "the folder choice opens");
});
test("Firefox, which cannot share a tab with its sound, never offers to record a meeting", async () => {
  const run = await background({}, {}, firefox);
  run.enableMeetings();
  const meeting = { id: ID, url: "https://meet.google.com/abc-defg-hij", tab: { id: 1, windowId: 5, title: "Meet" }, frameId: 0 };
  await assert.rejects(run.api("MEETING_DETECTED", {}, meeting), /not enabled/);
  await assert.rejects(run.api("START_MEETING_RECORDING", { audioOnly: false }, meeting), /not enabled/);
});
test("meeting pages may not start a recording after detection was switched off", async () => {
  const run = await background();
  run.disableMeetings();
  const meeting = { id: ID, url: "https://meet.google.com/abc-defg-hij", tab: { id: 1, windowId: 5, title: "Meet" }, frameId: 0 };
  await assert.rejects(run.api("MEETING_DETECTED", {}, meeting), /not enabled/);
  await assert.rejects(run.api("START_MEETING_RECORDING", { audioOnly: true }, meeting), /not enabled/);
});

// The question lives in the page. The worker may have restarted since it was
// shown, so it never relies on remembering where it asked.
const meetMeeting = { id: ID, url: "https://meet.google.com/abc-defg-hij", tab: { id: 1, windowId: 5, title: "Meet" }, frameId: 0 };
test("audio only from the icon on a meeting tab takes the tab's sound without Chrome's share dialog", async () => {
  const run = await background();
  run.setActiveTab({ id: 1, windowId: 5, url: "https://meet.google.com/abc-defg-hij", title: "Meet" });
  run.openPopup(); await run.api("INIT_POPUP", {}, run.popupSender);
  await run.start({ source: "screen", audioOnly: true, systemAudio: true, controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.equal(run.events.includes("PICKER"), false);
  assert.deepEqual({ ...run.tabCaptureRequest() }, { targetTabId: 1, consumerTabId: 3 });
  const prepared = run.mediaRequests.find(message => message.type === "PREPARE");
  assert.equal(prepared.tabStream, true);
  assert.equal(prepared.canRequestAudioTrack, true);
  assert.equal(prepared.options.audioOnly, true);
});
test("audio only from the icon on another page still lets the user choose in Chrome's dialog", async () => {
  const run = await background();
  run.openPopup(); await run.api("INIT_POPUP", {}, run.popupSender);
  await run.start({ source: "screen", audioOnly: true, systemAudio: true, controlBar: false });
  assert.ok(run.events.includes("PICKER"));
  assert.equal(run.events.includes("TAB_TOKEN"), false);
});
test("audio only falls back to Chrome's dialog when Chrome refuses the meeting tab", async () => {
  const run = await background();
  run.setActiveTab({ id: 1, windowId: 5, url: "https://meet.google.com/abc-defg-hij", title: "Meet" });
  run.failTabCapture();
  run.openPopup(); await run.api("INIT_POPUP", {}, run.popupSender);
  await run.start({ source: "screen", audioOnly: true, systemAudio: true, controlBar: false });
  assert.ok(run.events.includes("TAB_TOKEN"));
  assert.ok(run.events.indexOf("TAB_TOKEN") < run.events.indexOf("PICKER"));
  assert.equal(run.state().status, "recording");
});
test("audio only falls back to Chrome's dialog when the meeting tab's stream cannot be opened", async () => {
  const run = await background();
  run.setActiveTab({ id: 1, windowId: 5, url: "https://meet.google.com/abc-defg-hij", title: "Meet" });
  run.failTabStream();
  run.openPopup(); await run.api("INIT_POPUP", {}, run.popupSender);
  await run.start({ source: "screen", audioOnly: true, systemAudio: true, controlBar: false });
  assert.ok(run.events.indexOf("TAB_TOKEN") < run.events.indexOf("PICKER"));
  assert.equal(run.state().status, "recording");
});
test("a second audio-only click shows the open explanation again instead of a second window", async () => {
  const run = await background();
  run.enableMeetings();
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, meetMeeting);
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, { ...meetMeeting, tab: { id: 9, windowId: 5, title: "Meet 2" } });
  assert.equal(run.events.filter(event => event === "AUDIO_ONLY_INFO").length, 1);
  assert.ok(run.events.includes("NORMAL_FOCUS"));
  // Closed with its own close button: the question is gone and the next click asks again.
  await run.closeWindow(15);
  assert.equal(run.session.audioOnlyInfo, undefined);
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, meetMeeting);
  assert.equal(run.events.filter(event => event === "AUDIO_ONLY_INFO").length, 2);
});
test("two audio-only clicks at the same moment open one explanation window", async () => {
  const run = await background();
  run.enableMeetings();
  await Promise.all([run.api("START_MEETING_RECORDING", { audioOnly: true }, meetMeeting),
    run.api("START_MEETING_RECORDING", { audioOnly: true }, { ...meetMeeting, tab: { id: 9, windowId: 5, title: "Meet 2" } })]);
  assert.equal(run.events.filter(event => event === "AUDIO_ONLY_INFO").length, 1);
});
test("continuing after the meeting tab was closed says so and saves no opt-out", async () => {
  const run = await background();
  run.enableMeetings();
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, meetMeeting);
  run.closeTab(1);
  const url = run.infoUrls()[0];
  await assert.rejects(run.api("AUDIO_ONLY_INFO_CHOICE", { token: url.searchParams.get("token"), choice: "continue", dontShowAgain: true }, { id: ID, url: url.href, tab: { id: 16, windowId: 15 }, frameId: 0 }), /nicht mehr geöffnet/);
  assert.notEqual(run.audioOnlyInfo(), false);
  assert.ok(run.session.audioOnlyInfo, "the window can still be cancelled");
  assert.equal(run.events.includes("PICKER"), false);
});
test("continuing an old explanation during a recording changes nothing and keeps the window", async () => {
  const run = await background();
  run.enableMeetings();
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, meetMeeting);
  await run.start({ source: "screen", controlBar: false });
  const before = { target: run.state().targetTabId, id: run.state().recordingId };
  const url = run.infoUrls()[0];
  await assert.rejects(run.api("AUDIO_ONLY_INFO_CHOICE", { token: url.searchParams.get("token"), choice: "continue", dontShowAgain: true }, { id: ID, url: url.href, tab: { id: 16, windowId: 15 }, frameId: 0 }), /laufende Aufnahme/);
  assert.notEqual(run.audioOnlyInfo(), false);
  assert.deepEqual({ target: run.state().targetTabId, id: run.state().recordingId }, before);
  assert.ok(run.session.audioOnlyInfo, "the window can still be answered after the recording");
});
test("audio only from the meeting notice first explains Chrome's share dialog", async () => {
  const run = await background();
  run.enableMeetings();
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, meetMeeting);
  assert.ok(run.events.includes("AUDIO_ONLY_INFO"));
  assert.equal(run.events.includes("PICKER"), false, "nothing starts before the user read it");
  assert.equal(run.state().status, "idle");
});
test("continuing the explanation opens Chrome's dialog; \"don't show again\" skips it next time", async () => {
  const run = await background();
  run.enableMeetings();
  run.setActiveTab({ id: 1, windowId: 5, url: "https://meet.google.com/abc-defg-hij", title: "Meet" });
  run.answerAudioOnlyInfo({ choice: "continue", dontShowAgain: true });
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, meetMeeting);
  const until = Date.now() + 3000;
  while (!run.events.includes("PICKER") && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 5));
  await run.settled();
  assert.equal(run.state().status, "recording");
  assert.equal(run.state().settings.audioOnly, true);
  assert.equal(run.audioOnlyInfo(), false);
  assert.notEqual(run.savedSettings().audioOnly, true, "the next recording keeps its picture");
  await run.api("STOP_RECORDING"); await run.settled();
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, meetMeeting);
  await run.settled();
  assert.equal(run.events.filter(event => event === "AUDIO_ONLY_INFO").length, 1);
});
test("cancelling the explanation starts nothing and keeps it, even with \"don't show again\" ticked", async () => {
  const run = await background();
  run.enableMeetings();
  run.answerAudioOnlyInfo({ choice: "cancel", dontShowAgain: true });
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, meetMeeting);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(run.events.includes("PICKER"), false);
  assert.notEqual(run.audioOnlyInfo(), false);
  assert.equal(run.state().status, "idle");
});
test("an answer with a wrong token or from another page starts nothing", async () => {
  const run = await background();
  run.enableMeetings();
  await run.api("START_MEETING_RECORDING", { audioOnly: true }, meetMeeting);
  const url = run.infoUrls()[0];
  await assert.rejects(run.api("AUDIO_ONLY_INFO_CHOICE", { token: "wrong", choice: "continue" }, { id: ID, url: url.href, tab: { id: 16 }, frameId: 0 }), /Invalid/);
  await assert.rejects(run.api("AUDIO_ONLY_INFO_CHOICE", { token: url.searchParams.get("token"), choice: "continue" }, { ...meetMeeting }), /Only recorder extension pages/);
  assert.equal(run.events.includes("PICKER"), false);
});
test("screen and audio from the meeting notice needs no explanation", async () => {
  const run = await background();
  run.enableMeetings();
  await run.api("START_MEETING_RECORDING", { audioOnly: false }, meetMeeting);
  await run.settled();
  assert.equal(run.events.includes("AUDIO_ONLY_INFO"), false);
  assert.ok(run.events.includes("PICKER"));
});
test("an open meeting question closes once a recording starts another way", async () => {
  const run = await background();
  run.enableMeetings(); run.openMeetingTab({ id: 9, url: "https://meet.google.com/abc-defg-hij" });
  await run.start({ source: "window", controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.deepEqual(run.events.filter(event => event.startsWith("MEETING_PROMPT_CLOSE")), ["MEETING_PROMPT_CLOSE:9"]);
  await run.api("PAUSE_RECORDING"); await run.api("RESUME_RECORDING");
  assert.equal(run.events.filter(event => event.startsWith("MEETING_PROMPT_CLOSE")).length, 1, "Resuming asks nothing again");
});
test("a cancelled source choice or screenshot leaves the meeting question open", async () => {
  const run = await background();
  run.enableMeetings(); run.openMeetingTab({ id: 9, url: "https://meet.google.com/abc-defg-hij" });
  const meeting = { id: ID, url: "https://meet.google.com/abc-defg-hij", tab: { id: 9, windowId: 5, title: "Meet" }, frameId: 0 };
  assert.equal((await run.api("MEETING_DETECTED", {}, meeting)).prompt, true);
  run.cancelSelection();
  assert.equal((await run.start({ source: "window", controlBar: false })).cancelled, true);
  assert.deepEqual(run.events.filter(event => event.startsWith("MEETING_PROMPT_CLOSE")), []);
  const screenshot = await run.api("CAPTURE_SCREENSHOT", { options: { mode: "window" } }).catch(error => ({ error: error.message }));
  assert.equal(screenshot.cancelled, true, JSON.stringify(screenshot));
  assert.equal(run.state().status, "idle");
  assert.deepEqual(run.events.filter(event => event.startsWith("MEETING_PROMPT_CLOSE")), []);
});
test("an open meeting question stays untouched while meeting detection is off", async () => {
  const run = await background();
  run.disableMeetings();
  run.openMeetingTab({ id: 9, url: "https://meet.google.com/abc-defg-hij" });
  await run.start({ source: "window", controlBar: false });
  assert.deepEqual(run.events.filter(event => event.startsWith("MEETING_PROMPT_CLOSE")), []);
});
test("meeting detection is on for users who never changed it, off only for those who switched it off", async () => {
  const meeting = { id: ID, url: "https://meet.google.com/abc-defg-hij", tab: { id: 9, windowId: 5, title: "Meet" }, frameId: 0 };
  const run = await background();
  assert.equal(run.meetingDetection(), undefined, "A fresh install has never saved the choice");
  const answer = await run.api("MEETING_DETECTED", {}, meeting);
  assert.equal(answer.prompt, true);
  // The page script cannot load the translations, so the worker sends the words.
  assert.deepEqual(Object.keys(answer.text).sort(), ["audio", "body", "hint", "later", "more", "never", "neverHint", "title", "video"]);
  assert.equal(answer.text.title, "Diese Besprechung aufnehmen?");
  assert.match(answer.text.neverHint, /Einstellungen.*„Besprechungen“/);
  run.disableMeetings();
  await assert.rejects(run.api("MEETING_DETECTED", {}, meeting), /not enabled/);
});
test("meeting scripts are registered on install, update and browser start without opening the options page", async () => {
  let onInstalled, onStartup;
  const registered = [], unregistered = [];
  const run = await background({}, {}, chrome => {
    chrome.runtime.onInstalled = { addListener(listener) { onInstalled = listener; } };
    chrome.runtime.onStartup = { addListener(listener) { onStartup = listener; } };
    chrome.scripting.registerContentScripts = async scripts => { registered.push(...scripts.map(script => script.id)); };
    chrome.scripting.unregisterContentScripts = async ({ ids }) => { unregistered.push(...ids); };
  });
  const ids = ["ownscreen-meeting-probe", "ownscreen-meeting-prompt"];
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  for (const fire of [() => onInstalled({ reason: "install" }), () => onInstalled({ reason: "update" }), () => onStartup()]) {
    registered.length = 0;
    fire(); await settle();
    assert.deepEqual(registered, ids);
  }
  run.disableMeetings(); registered.length = 0; unregistered.length = 0;
  onStartup(); await settle();
  assert.deepEqual(registered, [], "A user who switched it off stays off");
  assert.deepEqual(unregistered, ids);
});
test("only a fresh install opens the welcome page, updates and browser starts stay quiet", async () => {
  let onInstalled;
  const opened = [];
  await background({}, {}, chrome => {
    chrome.runtime.onInstalled = { addListener(listener) { onInstalled = listener; } };
    const create = chrome.tabs.create;
    chrome.tabs.create = async value => { opened.push(value.url); return create(value); };
  });
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  onInstalled({ reason: "update" }); await settle();
  onInstalled({ reason: "chrome_update" }); await settle();
  assert.deepEqual(opened.filter(url => url.endsWith("welcome.html")), []);
  onInstalled({ reason: "install" }); await settle();
  assert.deepEqual(opened.filter(url => url.endsWith("welcome.html")), [opened.find(url => url.endsWith("welcome.html"))]);
  assert.match(opened.at(-1), /^chrome-extension:\/\/.+\/welcome\.html$/);
});
// A meeting tab open before the install or update never got the scripts, so
// it gets the question script then. A browser start loads every tab afresh.
test("meeting tabs already open on install or update get the question script", async () => {
  let onInstalled, onStartup;
  const injected = [];
  const run = await background({}, {}, chrome => {
    chrome.runtime.onInstalled = { addListener(listener) { onInstalled = listener; } };
    chrome.runtime.onStartup = { addListener(listener) { onStartup = listener; } };
    chrome.scripting.registerContentScripts = async () => {};
    chrome.scripting.unregisterContentScripts = async () => {};
    const execute = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async params => {
      if (params.files?.includes("meeting-prompt.js")) { injected.push(`${params.target.tabId}:${params.files.join()}`); return [{ result: true }]; }
      return execute(params);
    };
  });
  run.openMeetingTab({ id: 9, url: "https://meet.google.com/abc-defg-hij" });
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  onInstalled({ reason: "update" }); await settle();
  assert.deepEqual(injected, ["9:meeting-prompt.js"]);
  injected.length = 0;
  onStartup(); await settle();
  assert.deepEqual(injected, []);
  run.disableMeetings();
  onInstalled({ reason: "update" }); await settle();
  assert.deepEqual(injected, [], "A user who switched it off gets nothing");
});
test("'Don't remind me again' on a meeting page switches meeting detection off", async () => {
  const unregistered = [];
  const run = await background({}, {}, chrome => {
    chrome.scripting.registerContentScripts = async () => {};
    chrome.scripting.unregisterContentScripts = async ({ ids }) => { unregistered.push(...ids); };
  });
  const meeting = { id: ID, url: "https://teams.microsoft.com/v2/", tab: { id: 9, windowId: 5, title: "Teams" }, frameId: 0 };
  await assert.rejects(run.api("MEETING_NEVER_REMIND", {}, { ...meeting, url: "https://fixture.test/" }), /not enabled/);
  await assert.rejects(run.api("MEETING_NEVER_REMIND", {}, { ...meeting, frameId: 3 }), /not enabled/);
  assert.equal(run.meetingDetection(), undefined, "Only the meeting page itself may switch it off");
  unregistered.length = 0;
  await run.api("MEETING_NEVER_REMIND", {}, meeting);
  // The same key as the options checkbox, so the settings show it as off.
  assert.equal(run.meetingDetection(), false);
  assert.deepEqual(unregistered, ["ownscreen-meeting-probe", "ownscreen-meeting-prompt"]);
  await assert.rejects(run.api("MEETING_DETECTED", {}, meeting), /not enabled/);
});

test("the recorder's own start opens Chrome's share dialog with system audio pre-ticked", async () => {
  const engine = await nativeChooser({ active: false });
  await engine.selectSource({ options: { source: 'screen' }, hosted: true });
  assert.equal(engine.calls.length, 1);
  assert.equal(engine.calls[0].systemAudio, 'include');
  assert.equal(engine.calls[0].audioSelection, 'preferred');
  assert.equal(engine.calls[0].windowAudio, 'system');
  assert.ok(engine.calls[0].audio);
});
test("a Chrome that refuses the share dialog without a click falls back to the worker's chooser", async () => {
  const error = new Error('requires transient activation'); error.name = 'InvalidStateError';
  const engine = await nativeChooser({ active: false, reject: error });
  const result = await engine.selectSource({ options: { source: 'screen' }, hosted: true });
  assert.equal(result.fallback, true);
  assert.equal(result.state.status, 'idle');
});
test("a start uses the share dialog first and never opens the worker's chooser after it", async () => {
  const run = await background();
  run.useDisplayPicker();
  await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.ok(run.events.indexOf("DISPLAY_PICKER") < run.events.indexOf("BEGIN"));
  assert.equal(run.events.includes("PICKER"), false);
  assert.equal(run.mediaRequests.some(request => request.type === "PREPARE"), false);
});
test("without Chrome's chooser (Firefox) the visible recorder tab asks for the click that opens the share dialog", async () => {
  const run = await background({}, {}, chrome => { delete chrome.desktopCapture; delete chrome.tabCapture; });
  await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(run.state().captureSetup, true);
  assert.equal(run.state().controlsHidden, false);
  assert.equal(run.state().pendingCaptureOptions.source, "screen");
  assert.equal(run.events.includes("PICKER"), false);
  await run.prepare({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.equal(run.state().captureSetup, false);
});
const firefox = chrome => { delete chrome.desktopCapture; delete chrome.tabCapture; };
test("Firefox: closing the recorder tab before the share click ends that start for pages that follow it", async () => {
  const run = await background({}, {}, firefox);
  await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(run.state().captureSetup, true);
  assert.notEqual(run.state().startAbandoned, true);
  await run.removeHost();
  assert.equal(run.state().startAbandoned, true);
});
test("Firefox: sound missing after the share click is asked about before recording starts", async () => {
  const run = await background({}, {}, firefox);
  const options = { source: "screen", systemAudio: true, microphone: true, controlBar: false };
  await run.start(options);
  run.setSourceAudio(false); run.answerAudioWarning("continue");
  await run.prepare(options);
  assert.ok(run.events.includes("AUDIO_WARNING"), "asked about the missing sound");
  assert.ok(run.events.indexOf("AUDIO_WARNING") < run.events.indexOf("BEGIN"));
  assert.equal(run.state().status, "recording");
});
test("Firefox: choosing again after missing sound shows the share button again", async () => {
  const run = await background({}, {}, firefox);
  const options = { source: "screen", systemAudio: true, microphone: true, controlBar: false };
  await run.start(options);
  run.setSourceAudio(false); run.answerAudioWarning({ choice: "retry", fixesAudio: false });
  await run.prepare(options);
  assert.equal(run.events.includes("BEGIN"), false);
  assert.equal(run.state().captureSetup, true);
  assert.equal(run.state().controlsHidden, false);
});
test("Firefox: a crop recording opens the crop selector after the share click instead of starting", async () => {
  const run = await background({}, {}, firefox);
  const options = { source: "window", regionCapture: true, controlBar: false };
  await run.start(options);
  await run.prepare(options);
  assert.equal(run.events.includes("BEGIN"), false);
  assert.equal(run.state().choosingRegion, true);
  assert.equal(run.state().error || "", "");
});
test("cancelling the share dialog returns to an idle menu", async () => {
  const run = await background();
  run.useDisplayPicker(); run.cancelSelection();
  const result = await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(result.state.status, "idle");
  assert.equal(run.events.includes("BEGIN"), false);
});
test("missing sound after the share dialog asks and opens the dialog again", async () => {
  const run = await background();
  run.useDisplayPicker(); run.setSourceAudio(false); run.answerAudioWarning("retry");
  await run.start({ source: "screen", systemAudio: true, controlBar: false });
  assert.equal(run.state().status, "recording");
  assert.equal(run.events.filter(event => event === "DISPLAY_PICKER").length, 2);
});

test("the bar never opens a framed window by itself; it waits for a page it can live in", async () => {
  const run = await background();
  await run.start({ source: "window" });
  assert.equal(run.barCreations(), 0);
  assert.equal(run.state().barVisible, false); assert.equal(run.state().barWaiting, true);
  run.allowEmbeddedBar();
  await run.activateTab(1);
  assert.equal(run.barCreations(), 0);
  assert.equal(run.state().barVisible, true); assert.equal(run.state().barWaiting, false);
});

test("a recorded screen shows the bar by default, and a hidden bar stays hidden on tab switches", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "screen" });
  assert.equal(run.state().barVisible, true);
  assert.ok(run.events.some(event => event.startsWith("BAR_EMBED")));
  await run.api("HIDE_FLOATING_BAR");
  assert.equal(run.state().barVisible, false);
  await run.activateTab(4);
  assert.equal(run.state().barVisible, false);
  await run.api("SHOW_FLOATING_BAR");
  assert.equal(run.state().barVisible, true);
});
test("a recorded tab never gets the bar drawn into it; other tabs do", async () => {
  const run = await background();
  run.allowEmbeddedBar(); run.useDisplayPicker();
  await run.start({ source: "tab" });
  assert.equal(run.state().recordedTabId, 1);
  assert.ok(!run.events.includes("BAR_EMBED:1"));
  await run.activateTab(1);
  assert.ok(!run.events.includes("BAR_EMBED:1"));
  await run.activateTab(4);
  assert.ok(run.events.includes("BAR_EMBED:4"));
});
test("a tab chosen in the older chooser cannot be identified, so no tab gets the bar by itself", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "tab" });
  assert.equal(run.state().recordedTabId, "unknown");
  await run.activateTab(4);
  assert.ok(!run.events.some(event => event.startsWith("BAR_EMBED")));
});
test("a denied microphone or a camera-only start still asks before recording without sound", async () => {
  const { missingAudio } = await import("../chrome-extension/capture-core.js");
  assert.deepEqual(missingAudio({ source: "camera", microphone: true }, { microphoneAvailable: false }), ["microphone"]);
});
test("with an unknown recorded tab, a bar opened by hand stays where it is", async () => {
  const run = await background();
  run.allowEmbeddedBar();
  await run.start({ source: "tab" });
  assert.equal(run.state().recordedTabId, "unknown");
  await run.activateTab(4);
  await run.api("SHOW_FLOATING_BAR");
  const embeds = run.events.filter(event => event.startsWith("BAR_EMBED"));
  await run.activateTab(1);
  assert.deepEqual(run.events.filter(event => event.startsWith("BAR_EMBED")), embeds);
});
test("a worker restart during a start that was still asking releases the source and the menu", async () => {
  const run = await background({ status: "preparing", sourceReady: true, engineContext: "controls", hostOnly: true, captureSetup: false, popupHidden: true, workerHeldStart: true });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(run.state().status, "idle");
  assert.ok(run.events.includes("STOP") && run.events.includes("POPUP_ENABLE"));
});
test("a worker restart while choosing a source or a crop area leaves that choice alone", async () => {
  for (const status of ["selecting", "preparing"]) {
    const run = await background({ status, sourceReady: status === "preparing", engineContext: "controls", hostOnly: true, captureSetup: false, popupHidden: true });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(run.state().status, status);
    assert.ok(!run.events.includes("STOP"));
  }
});
test("a silent audio-only start offers no way to record without sound", async () => {
  const run = await background();
  run.setSourceAudio(false); run.answerAudioWarning("continue");
  const result = await run.start({ source: "screen", audioOnly: true, systemAudio: true, microphone: false, controlBar: false });
  assert.equal(result.state.status, "idle");
  assert.ok(!run.events.includes("BEGIN"));
});
test("a failed echo removal reaches the control bar through the worker", async () => {
  const run = await background({ status: "recording", sourceMode: "screen", engineContext: "controls", hostOnly: true, recordingId: "video" });
  await run.api("CONTROL_CAPTURE_STATE", { controllerTabId: 3, state: { status: "recording", recordingId: "video", echoCancellerFailed: true } });
  assert.equal(run.state().echoCancellerFailed, true);
});

// --- Package F: screenshots to the clipboard ---
const withPreferences = preferences => chrome => {
  const get = chrome.storage.local.get;
  chrome.storage.local.get = async keys => ({ ...(await get(keys)), recorderPreferences: preferences });
};
const copyRequests = run => run.mediaRequests.filter(message => message.type === "COPY_IMAGE");
test("every screenshot is copied by the offscreen document, which works on any page", async () => {
  for (const skipAnnotation of ["always", "never"]) {
    const run = await background({ status: "idle" }, {}, withPreferences({ skipAnnotation }));
    await run.api("CAPTURE_SCREENSHOT", { options: { mode: "visible", saveDestination: "local" } });
    assert.deepEqual(copyRequests(run).map(({ target, id }) => ({ target, id })), [{ target: "offscreen", id: "image" }], skipAnnotation);
  }
});
test("without the editor, the captured page confirms the copy", async () => {
  const run = await background({ status: "idle" }, {}, withPreferences({ skipAnnotation: "always" }));
  await run.api("CAPTURE_SCREENSHOT", { options: { mode: "visible", saveDestination: "local" } });
  assert.deepEqual(run.clipboardNotices, [{ tabId: 1, text: "In die Zwischenablage kopiert", ok: true }]);
  assert.ok(!run.events.includes("EDITOR"));
});
test("the editor confirms the copy, because it opens on top of the page", async () => {
  let atEditorOpen;
  const run = await background({ status: "idle" }, {}, chrome => {
    const create = chrome.tabs.create;
    chrome.tabs.create = async value => {
      if (value.url.includes("editor.html?id=")) atEditorOpen = (await chrome.storage.session.get()).screenshotClipboard;
      return create(value);
    };
  });
  await run.api("CAPTURE_SCREENSHOT", { options: { mode: "visible", saveDestination: "local" } });
  assert.ok(run.events.indexOf("COPY_IMAGE") < run.events.indexOf("EDITOR"));
  assert.deepEqual({ ...atEditorOpen }, { id: "image", copied: true });
  assert.equal(run.clipboardNotices.length, 0);
});
test("a failed copy is never confirmed as copied and never costs the screenshot", async () => {
  for (const failure of [{ ok: true, copied: false }, { ok: false, error: "Offscreen document missing" }]) {
    const run = await background({ status: "idle" }, {}, withPreferences({ skipAnnotation: "always" }));
    run.setClipboardCopy(failure);
    const result = await run.api("CAPTURE_SCREENSHOT", { options: { mode: "visible", saveDestination: "local" } });
    assert.equal(result.id, "image");
    assert.equal(run.state().error, "");
    assert.deepEqual(run.clipboardNotices, [{ tabId: 1, text: "Der Screenshot konnte nicht in die Zwischenablage kopiert werden.", ok: false }]);
  }
  const run = await background({ status: "idle" });
  run.setClipboardCopy({ ok: true, copied: false });
  await run.api("CAPTURE_SCREENSHOT", { options: { mode: "visible", saveDestination: "local" } });
  assert.deepEqual({ ...run.session.screenshotClipboard }, { id: "image", copied: false });
});
test("a page that cannot show the confirmation never costs the screenshot", async () => {
  const run = await background({ status: "idle" }, {}, chrome => {
    withPreferences({ skipAnnotation: "always" })(chrome);
    const execute = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async params => {
      if (params.func === showClipboardNotice) throw new Error("Cannot access a chrome:// URL");
      return execute(params);
    };
  });
  const result = await run.api("CAPTURE_SCREENSHOT", { options: { mode: "visible", saveDestination: "local" } });
  assert.equal(result.id, "image");
  assert.equal(copyRequests(run).length, 1);
});
test("with copying switched off, no screenshot reaches the clipboard", async () => {
  for (const skipAnnotation of ["always", "never"]) {
    const run = await background({ status: "idle" }, {}, withPreferences({ skipAnnotation, copyScreenshotToClipboard: false }));
    await run.api("CAPTURE_SCREENSHOT", { options: { mode: "visible", saveDestination: "local" } });
    assert.equal(copyRequests(run).length, 0, skipAnnotation);
    assert.equal(run.clipboardNotices.length, 0, skipAnnotation);
    assert.equal(run.session.screenshotClipboard, undefined, skipAnnotation);
  }
});

test("auto-delete removes an old video only after its folder copy is confirmed; cloud-only videos are kept", async () => {
  const run = await background();
  const old = Date.now() - 40 * 86400000;
  const video = (id, fields) => ({ ...run.media, id, name: id, createdAt: old, saveDestination: "local", ...fields });
  run.setExpiredVideos([
    video("folder-present", { folderSavedAt: old, folderFile: "present.webm" }),
    video("folder-removed", { folderSavedAt: old, folderFile: "removed.webm" }),
    video("cloud-only", { cloud: { onedrive: { itemId: "od-live", revision: "c1" } } }),
    video("browser-only", {}),
  ]);
  run.folderCopies.add("present.webm");
  await run.cleanExpiredRecordings();
  assert.deepEqual(run.expiredVideos().map(item => item.id).sort(), ["browser-only", "cloud-only", "folder-removed"]);
  assert.deepEqual(run.cloudCalls, [], "cleanup never contacts the online storage");
});
test("saving a video to the folder remembers the file name so cleanup can find the copy later", async () => {
  const run = await background();
  await run.api("SAVE_RECORDING_TO_FOLDER", { id: "video" });
  assert.equal(run.media.folderFile, "Fixture.webm");
  assert.ok(run.media.folderSavedAt > 0);
});

async function cleanupRace(fields) {
  const run = await background();
  const old = Date.now() - 40 * 86400000;
  const video = (id, extra) => ({ ...run.media, id, name: id, createdAt: old, saveDestination: "local", ...extra });
  run.setExpiredVideos([video("first", { folderSavedAt: old, folderFile: "first.webm" }), video("second", fields)]);
  run.folderCopies.add("first.webm");
  return run;
}
test("each old video is deleted right after its own check, before the next video is checked", async () => {
  const run = await cleanupRace({ folderSavedAt: 1, folderFile: "second.webm" });
  run.folderCopies.add("second.webm");
  const hold = run.holdCopyCheck("second.webm");
  const cleaning = run.cleanExpiredRecordings();
  await hold.held;
  assert.deepEqual(run.expiredVideos().map(item => item.id), ["second"], "the first video's confirmed copy was used at once");
  hold.release(); await cleaning;
  assert.deepEqual(run.expiredVideos(), []);
});
test("a video whose save receipt changes during its check is kept", async () => {
  const run = await cleanupRace({ folderSavedAt: 1, folderFile: "second.webm" });
  run.folderCopies.add("second.webm");
  const hold = run.holdCopyCheck("second.webm");
  const cleaning = run.cleanExpiredRecordings();
  await hold.held;
  run.updateExpiredVideo("second", { folderFile: "second (2).webm" });
  hold.release(); await cleaning;
  assert.deepEqual(run.expiredVideos().map(item => item.id), ["second"]);
});
test("a video opened in the editor while its copy is checked is kept", async () => {
  const run = await cleanupRace({ folderSavedAt: 1, folderFile: "second.webm" });
  run.folderCopies.add("second.webm");
  const hold = run.holdCopyCheck("second.webm");
  const cleaning = run.cleanExpiredRecordings();
  await hold.held;
  await run.openEditorTab("second");
  hold.release(); await cleaning;
  assert.deepEqual(run.expiredVideos().map(item => item.id), ["second"]);
});

// Only the sound of an audio-only meeting is recorded, so its bar may sit in
// the meeting tab itself; a meeting recorded with its picture never gets it.
async function meetingRun(audioOnly) {
  const run = await background();
  run.enableMeetings(); run.allowEmbeddedBar(); run.useDisplayPicker(); run.saveSettings({ source: "tab" });
  // The explanation before Chrome's dialog was switched off earlier.
  run.skipAudioOnlyInfo();
  run.setActiveTab({ id: 1, windowId: 5, url: "https://meet.google.com/abc-defg-hij", title: "Meet" });
  const meeting = { id: ID, url: "https://meet.google.com/abc-defg-hij", tab: { id: 1, windowId: 5, title: "Meet" }, frameId: 0 };
  await run.api("START_MEETING_RECORDING", { audioOnly }, meeting);
  await run.settled();
  // The fixture recorder hands out no id of its own; a real BEGIN does.
  await run.api("CONTROL_CAPTURE_STATE", { controllerTabId: 3, state: { ...run.state(), recordingId: "video" } });
  return run;
}
test("an audio-only meeting recording shows its bar in the meeting tab", async () => {
  const run = await meetingRun(true);
  assert.equal(run.state().status, "recording");
  assert.equal(run.state().barVisible, true);
  assert.ok(run.events.includes("BAR_EMBED:1"));
});
test("a meeting recorded with its picture keeps the bar out of the recorded tab", async () => {
  const run = await meetingRun(false);
  assert.equal(run.state().status, "recording");
  assert.notEqual(run.state().barVisible, true);
  assert.ok(!run.events.includes("BAR_EMBED:1"));
});
test("Stop with a name renames the recording before it is saved", async () => {
  const run = await meetingRun(true);
  const embedded = { id: ID, url: run.barUrl(), tab: { id: 1 }, frameId: 4 };
  run.events.length = 0;
  await run.api("STOP_RECORDING", { barTabId: 1, name: "  Kundentermin  Müller " }, embedded);
  assert.equal(run.media.name, "Kundentermin Müller");
  assert.equal(run.state().status, "idle");
  assert.ok(run.events.indexOf("STOP") >= 0);
});
test("Stop with an empty name keeps the recording's name", async () => {
  const run = await meetingRun(true);
  const before = run.media.name;
  const embedded = { id: ID, url: run.barUrl(), tab: { id: 1 }, frameId: 4 };
  await run.api("STOP_RECORDING", { barTabId: 1, name: "   " }, embedded);
  assert.equal(run.media.name, before);
  assert.equal(run.state().status, "idle");
});

test("a collection downloads into its own folder without asking where to save each recording", async () => {
  const downloads = [];
  const run = await background({}, {}, chrome => {
    const get = chrome.storage.local.get;
    chrome.storage.local.get = async keys => ({ ...(await get(keys)), recorderPreferences: { askWhereToSave: true } });
    chrome.downloads.download = async options => { downloads.push(options); return downloads.length; };
  });
  await run.api("DOWNLOAD_RECORDING", { id: "other", folder: "Kunden: A/B" });
  await run.api("DOWNLOAD_RECORDING", { id: "other" });
  assert.deepEqual(downloads.map(({ filename, saveAs }) => ({ filename, saveAs })),
    [{ filename: "Kunden- A-B/fixture.webm", saveAs: false }, { filename: "fixture.webm", saveAs: true }]);
});

async function helperLifetime(initial = {}, stored = {}) {
  const fake = { alarm: null, closed: 0, open: [], running: [], revokeWait: null, contextsWait: null, contextsReached: null };
  const run = await background(initial, stored, chrome => {
    const send = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = async message => {
      if (message.type === "REVOKE_URLS" && fake.revokeWait) await fake.revokeWait;
      if (message.type === "GET_RECORDING" && message.id === "slow") await fake.slowWait;
      return send(message);
    };
    chrome.alarms = { create: async () => {}, get: async () => null, clear: async () => {}, onAlarm: { addListener(listener) { fake.alarm = listener; } } };
    chrome.offscreen.closeDocument = async () => { fake.closed++; };
    const contexts = chrome.runtime.getContexts;
    chrome.runtime.getContexts = async filter => {
      if (!(filter?.contextTypes?.includes("TAB") && filter.contextTypes.includes("POPUP"))) return contexts(filter);
      const open = fake.open;
      if (fake.contextsWait) { fake.contextsReached?.(); await fake.contextsWait; }
      return open;
    };
    chrome.downloads.search = async () => fake.running.map(id => ({ id }));
    chrome.downloads.onChanged = { addListener() {} };
  });
  const idle = async () => { fake.alarm({ name: "ownscreen-helper-idle" }); await new Promise(resolve => setTimeout(resolve, 20)); };
  const revoked = () => run.mediaRequests.filter(request => request.type === "REVOKE_URLS").map(request => request.ids);
  return { run, fake, idle, revoked };
}

test("the helper page lets go of videos no page or download uses and then closes", async () => {
  const { run, fake, idle, revoked } = await helperLifetime();
  fake.open = [{ contextType: "TAB", documentId: "editor-doc", tabId: 8 }];
  await run.api("GET_RECORDING", { id: "video" }, { id: ID, url: EXT + "editor.html?id=video", tab: { id: 8 }, documentId: "editor-doc", frameId: 0 });
  fake.running = [1];
  await run.api("DOWNLOAD_RECORDING", { id: "other" });
  await idle();
  assert.deepEqual(revoked(), []);
  assert.equal(fake.closed, 0);
  fake.open = [];
  await idle();
  assert.deepEqual(revoked(), [["video"]]);
  assert.equal(fake.closed, 0, "A running download still reads its video");
  fake.running = [];
  await idle();
  assert.deepEqual(revoked(), [["video"], ["other"]]);
  assert.equal(fake.closed, 1);
});

test("closing the library player lets go of its video while another page keeps its own", async () => {
  const { run, fake, idle, revoked } = await helperLifetime();
  const library = { id: ID, url: EXT + "library.html", tab: { id: 9 }, documentId: "library-doc", frameId: 0 };
  const editor = { id: ID, url: EXT + "editor.html?id=video", tab: { id: 8 }, documentId: "editor-doc", frameId: 0 };
  fake.open = [{ documentId: "library-doc", tabId: 9 }, { documentId: "editor-doc", tabId: 8 }];
  await run.api("GET_RECORDING", { id: "video" }, library);
  await run.api("GET_RECORDING", { id: "video" }, editor);
  await run.api("GET_RECORDING", { id: "clip" }, library);
  await run.api("RELEASE_RECORDING", { id: "video" }, library);
  await run.api("RELEASE_RECORDING", { id: "clip" }, library);
  assert.deepEqual(revoked(), [["clip"]]);
  await idle();
  assert.equal(fake.closed, 0);
});

test("the helper page stays open while it records", async () => {
  const { fake, idle } = await helperLifetime({ status: "recording", recordingId: "live" });
  await idle();
  assert.equal(fake.closed, 0);
});

test("a player reopened while its old link is being let go gets a fresh link", async () => {
  const { run, fake, revoked } = await helperLifetime();
  const library = { id: ID, url: EXT + "library.html", tab: { id: 9 }, documentId: "library-doc", frameId: 0 };
  await run.api("GET_RECORDING", { id: "video" }, library);
  let letGo; fake.revokeWait = new Promise(resolve => { letGo = resolve; });
  const releasing = run.api("RELEASE_RECORDING", { id: "video" }, library);
  const reopening = run.api("GET_RECORDING", { id: "video" }, library);
  await new Promise(resolve => setTimeout(resolve, 20));
  letGo(); await releasing; await reopening;
  const order = run.mediaRequests.map(request => request.type).filter(type => ["GET_RECORDING", "REVOKE_URLS"].includes(type));
  assert.deepEqual(order, ["GET_RECORDING", "REVOKE_URLS", "GET_RECORDING"]);
  assert.deepEqual(revoked(), [["video"]]);
});

test("a recording opened while the idle check looks at open pages keeps its link", async () => {
  const { run, fake, idle, revoked } = await helperLifetime();
  fake.open = [{ documentId: "first-doc", tabId: 8 }];
  await run.api("GET_RECORDING", { id: "first" }, { id: ID, url: EXT + "editor.html?id=first", tab: { id: 8 }, documentId: "first-doc", frameId: 0 });
  let resume, reached = new Promise(resolve => { fake.contextsReached = resolve; });
  fake.contextsWait = new Promise(resolve => { resume = resolve; });
  const checking = idle();
  await reached;
  fake.contextsWait = null;
  fake.open = [...fake.open, { documentId: "second-doc", tabId: 10 }];
  const opening = run.api("GET_RECORDING", { id: "second" }, { id: ID, url: EXT + "editor.html?id=second", tab: { id: 10 }, documentId: "second-doc", frameId: 0 });
  // Give the opening time to finish if it does not wait for the check.
  await new Promise(resolve => setTimeout(resolve, 20));
  resume(); await checking; await opening;
  await idle();
  assert.deepEqual(revoked(), []);
  assert.equal(fake.closed, 0);
});

test("a slow video open does not hold up a download of another recording", async () => {
  const { run, fake } = await helperLifetime();
  let finish; fake.slowWait = new Promise(resolve => { finish = resolve; });
  const slow = run.api("GET_RECORDING", { id: "slow" }, { id: ID, url: EXT + "library.html", tab: { id: 9 }, documentId: "library-doc", frameId: 0 });
  await new Promise(resolve => setTimeout(resolve, 10));
  const done = await Promise.race([run.api("DOWNLOAD_RECORDING", { id: "other" }), new Promise(resolve => setTimeout(() => resolve("blocked"), 500))]);
  assert.equal(done?.downloadId, 1, "The download waited for the other video");
  finish(); await slow;
});

test("a video a stopped worker was still opening is let go after the restart", async () => {
  const { fake, idle, revoked } = await helperLifetime({}, { recordingLinkHolders: { video: ["opening:old-worker:1"] } });
  await idle();
  assert.deepEqual(revoked(), [["video"]]);
  assert.equal(fake.closed, 1);
});

test("A desktop join suppresses only the matching prompt, with no URL sent to the helper", async () => {
  const calls = [];
  const run = await background({}, {}, browser => {
    browser.permissions = { contains: async () => true };
    browser.runtime.sendNativeMessage = async (host, message) => {
      calls.push(message);
      return { ok: true, joined: message.digest === "0fda202ad6af59e44672bc80b3f23d612692f0e7d7baa524fcb1abce0122fbae" };
    };
  });
  run.enableMeetings();
  const ask = url => run.api("MEETING_DETECTED", {}, { id: ID, url, tab: { id: 9, windowId: 5 }, frameId: 0 });
  assert.equal((await ask("https://meet.google.com/abc-defg-hij?secret=private")).prompt, false);
  assert.deepEqual(calls, [{ type: "meeting.joined", digest: "0fda202ad6af59e44672bc80b3f23d612692f0e7d7baa524fcb1abce0122fbae" }]);
  assert.equal((await ask("https://meet.google.com/xyz-defg-hij")).prompt, true);
  assert.equal((await ask("https://teams.microsoft.com/")).prompt, true);
  assert.equal(calls.length, 2);
});

test("only an explicit date and URL header passes the page address to screenshot processing", async () => {
  for (const addDateUrl of [undefined, false, true]) {
    const run = await background({ status: "idle" }, {}, withPreferences({ addDateUrl }));
    await run.api("CAPTURE_SCREENSHOT", { options: { mode: "visible" } });
    assert.deepEqual(run.savedImages, [addDateUrl ? "https://fixture.test/" : undefined]);
  }
});

test("Meeting confirmation requires the active matching top level tab and never includes credentials", async () => {
  const calls=[];
  const run=await background({}, {}, browser=>{
    browser.permissions={contains:async()=>true};
    browser.runtime.sendNativeMessage=async(host,msg)=>{calls.push(msg);return {ok:true,joined:true,record:true};};
  });
  run.enableMeetings();
  const url="https://meet.google.com/abc-defg-hij?private=1";
  const sender={id:ID,url,tab:{id:9,windowId:5,url,active:true},frameId:0};
  assert.equal((await run.api("MEETING_DETECTED",{},sender)).watch,true);
  const confirm=()=>run.api("MEETING_CONFIRMED",{},sender);
  sender.tab.active=false;
  assert.equal((await confirm()).confirmed,false);
  sender.tab.active=true;
  sender.tab.url="https://meet.google.com/xyz-defg-hij";
  assert.equal((await confirm()).confirmed,false);
  sender.tab.url=url;
  assert.equal((await confirm()).confirmed,true);
  assert.deepEqual(calls.map(c=>c.type),["meeting.joined","meeting.confirm"]);
  assert.deepEqual(Object.keys(calls[1]).sort(),["digest","type"]);
  assert.equal(calls[1].digest,calls[0].digest);
});
