// Screenshot capture, clipboard copy, and download helpers for the extension
// background service worker.
function deviceScaleLimit(metrics) {
  return Math.max(1, Number(metrics.dpr) || 1) ** 2;
}

export function createBackgroundScreenshots({
  chrome,
  PAGE_CHANGED,
  delay,
  getState,
  assertNotBusy,
  setOperation,
  beginStep,
  syncState,
  publish,
  hidePopupSurfaces,
  ensureCaptureHost,
  chooseCaptureSource,
  restoreCaptureTab,
  setPopupEnabled,
  engine,
  recorderPreferences,
  withLibraryRead,
  useRecordingLink,
  safeFilename,
  safeFolderName,
  translateText,
  uiLanguage,
  showClipboardNotice,
  openEditor,
  screenshotSaveDestination,
  targetTab,
  injectPageScript,
  pageCall,
  pageDocument,
  selectPageRegion,
  ensureOffscreen,
  captureTabImage,
}) {
  // With a folder (a whole collection) every recording goes there without asking
  // where to save each one.
  async function downloadRecording(id, preferences, folder) {
    return withLibraryRead(async () => {
      // The link stays held while "Speichern unter" keeps Chrome waiting.
      return useRecordingLink(id, async result => {
        preferences ||= await recorderPreferences();
        const path = [preferences.downloadDirectory, folder && safeFolderName(folder), safeFilename(result.recording)].filter(Boolean).join("/");
        const downloadId = await chrome.downloads.download({ url: result.objectUrl, filename: path, saveAs: folder ? false : preferences.askWhereToSave });
        return { value: { downloadId }, holder: "download:" + downloadId };
      });
    });
  }

  // The offscreen document copies, so it works on any page. Without the editor
  // the captured page confirms it; otherwise the editor does when it opens.
  async function copyScreenshot(id, inPage) {
    const copied = await engine("COPY_IMAGE", { id }).then(reply => reply.copied === true, () => false);
    if (!inPage) return chrome.storage.session.set({ screenshotClipboard: { id, copied } });
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!Number.isInteger(tab?.id)) return;
    const text = translateText(copied ? "In die Zwischenablage kopiert" : "Der Screenshot konnte nicht in die Zwischenablage kopiert werden.", await uiLanguage());
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: showClipboardNotice, args: [text, copied] }).catch(() => {});
  }

  async function completeScreenshot(result, options, preferences) {
    const skip = !options.extractText && (preferences.skipAnnotation === "always" || (preferences.skipAnnotation === "fullpage" && options.mode === "fullpage"));
    // On by default; the stored choice counts while preferences do not carry it yet.
    const copy = (preferences.copyScreenshotToClipboard
      ?? (await chrome.storage.local.get("recorderPreferences")).recorderPreferences?.copyScreenshotToClipboard) !== false;
    if (copy) await copyScreenshot(result.recording.id, skip);
    if (preferences.autoDownload) await downloadRecording(result.recording.id, preferences);
    if (skip) {
      if (!preferences.autoDownload) await downloadRecording(result.recording.id, preferences);
    } else await openEditor(result.recording.id, options.extractText ? "ocr" : undefined);
    return { recording: result.recording, id: result.recording.id };
  }

  async function desktopScreenshot(options, preferences) {
    await publish({ status: "selecting", engineContext: "controls", hostOnly: true, controlsHidden: true,
      sourceReady: false, recordingId: null, error: "", popupHidden: true, captureSetup: false });
    try {
      await hidePopupSurfaces();
      await ensureCaptureHost({ hidden: true });
      const selected = await chooseCaptureSource({ source: options.mode, systemAudio: false });
      await restoreCaptureTab();
      if (!selected.streamId) {
        await publish({ status: "idle", notice: "Bildschirmauswahl abgebrochen.", sourceReady: false });
        return { cancelled: true };
      }
      const result = await engine("CAPTURE_DISPLAY_IMAGE", { ...selected, preferences, captureMode: options.mode,
        saveDestination: options.saveDestination, name: options.name || preferences.filenamePrefix,
        delaySeconds: Number.isFinite(Number(options.delaySeconds)) ? Math.min(10, Math.max(0, Number(options.delaySeconds))) : preferences.desktopDelaySeconds,
        devicePixelRatio: null });
      await publish({ status: "idle", sourceReady: false, error: "" });
      return completeScreenshot(result, options, preferences);
    } catch (error) {
      await publish({ status: "error", error: error.message, sourceReady: false }); throw error;
    } finally { await restoreCaptureTab(); await publish({ popupHidden: false }); await setPopupEnabled(true); }
  }

  // A shortcut or context menu passes the tab and page it was used on; the menu uses its target.
  async function screenshot(options = {}, target = getState()) {
    assertNotBusy();
    setOperation(true); beginStep();
    let tab, prepared = false;
    try {
      await syncState();
      const state = getState();
      if (["selecting", "recording", "preparing", "stopping"].includes(state.status)) throw new Error("Pausiere oder beende die Aufnahme, bevor du einen Screenshot erstellst.");
      const preferences = await recorderPreferences();
      options = { ...options, saveDestination: screenshotSaveDestination(options) };
      await publish({ screenshotInProgress: true, error: "" });
      if (["screen", "window"].includes(options.mode)) {
        if (state.status === "paused") throw new Error("Beende zuerst die pausierte Aufnahme, bevor du einen Bildschirm-Screenshot erstellst.");
        return await desktopScreenshot(options, preferences);
      }
      tab = await targetTab(target.targetTabId, target.targetUrl);
      // A paused desktop recording keeps its original source and settings. Changing
      // sourceMode here would incorrectly bypass the hide-before-resume barrier.
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      const pageAccess = await injectPageScript(tab.id);
      if (!pageAccess && (options.mode || "visible") !== "visible") throw new Error("Auf dieser Seite geht nur ein Screenshot des sichtbaren Teils.");
      // The visible part needs no page script: the image itself carries its size.
      const metrics = pageAccess ? await pageCall(tab.id, "metrics") : {};
      const documentId = pageAccess ? await pageDocument(tab.id) : undefined;
      // A redirect before the document was pinned would otherwise pass every later check.
      if ((await chrome.tabs.get(tab.id)).url !== tab.url) throw new Error(PAGE_CHANGED);
      if (options.mode === "region" && !options.rect) {
        options.rect = await selectPageRegion(tab.id);
        if (!options.rect) return { cancelled: true };
      }
      await ensureOffscreen();
      const request = { name: String(options.name || preferences.filenamePrefix + (tab.title ? " – " + tab.title : "")).slice(0, 120),
        ...(preferences.addDateUrl === true ? { sourceUrl: tab.url } : {}), viewportWidth: metrics.width, viewportHeight: metrics.height, devicePixelRatio: metrics.dpr,
        captureMode: options.mode || "visible", preferences, saveDestination: options.saveDestination };
      const delaySeconds = Math.min(10, Math.max(0, Number(options.delaySeconds) || 0));
      if (delaySeconds) await delay(delaySeconds * 1000);
      if (options.mode === "fullpage") {
        prepared = true;
        const initial = await pageCall(tab.id, "prepare");
        const panel = initial.panel;
        const tileHeight = panel?.height || initial.height;
        const tileWidth = panel?.width || initial.width;
        let y = 0, covered = 0, height = initial.totalHeight;
        const tiles = [];
        for (let index = 0; index < 100; index++) {
          if (index) await pageCall(tab.id, "scroll", y);
          await delay(650); // Chrome permits at most two visible-tab captures/second.
          const current = await pageCall(tab.id, "captureMetrics");
          if (current.width !== metrics.width || current.height !== metrics.height ||
            (panel && Object.keys(panel).some(key => current.panel?.[key] !== panel[key])))
            throw new Error("Das Browserfenster wurde während des Screenshots verändert. Versuche es erneut.");
          height = Math.max(height, current.totalHeight);
          if (height > 32760 || height * tileWidth * deviceScaleLimit(current) > 64000000)
            throw new Error("Diese Seite ist zu groß für ein einzelnes Bild. Nimm einen kleineren Ausschnitt auf.");
          if (current.y > covered + 1 || (tiles.length && current.y + tileHeight <= covered))
            throw new Error("Die Seite konnte nicht vollständig aufgenommen werden. Bitte versuche es erneut.");
          tiles.push({ y: current.y, dataUrl: await captureTabImage(tab, { documentId }) });
          covered = current.y + tileHeight;
          if (covered >= height - 1) break;
          y = Math.min(covered, height - tileHeight);
        }
        if (covered < height - 1) throw new Error("Diese Seite ist zu lang für einen Screenshot.");
        request.tiles = tiles; request.totalHeight = height; request.panel = panel;
      } else {
        await delay(150);
        request.dataUrl = await captureTabImage(tab, { samePage: true, documentId });
        if (options.rect) {
          if (!["x", "y", "width", "height"].every(key => Number.isFinite(options.rect[key]))) throw new Error("Der gewählte Ausschnitt ist ungültig.");
          request.rect = options.rect;
        }
      }
      const result = await engine("SAVE_IMAGE", request);
      return await completeScreenshot(result, options, preferences);
    } finally {
      if (prepared && tab) await pageCall(tab.id, "restore").catch(() => {});
      await publish({ screenshotInProgress: false });
      setOperation(false);
    }
  }

  return { downloadRecording, copyScreenshot, completeScreenshot, desktopScreenshot, screenshot };
}
