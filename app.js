const els = {
  statusText: document.getElementById("statusText"),
  sessionPill: document.getElementById("sessionPill"),
  sessionUserText: document.getElementById("sessionUserText"),
  recordingsButton: document.getElementById("recordingsButton"),
  sourceButton: document.getElementById("sourceButton"),
  resetButton: document.getElementById("resetButton"),
  systemAudioToggle: document.getElementById("systemAudioToggle"),
  micToggle: document.getElementById("micToggle"),
  cameraToggle: document.getElementById("cameraToggle"),
  micDeviceSelect: document.getElementById("micDeviceSelect"),
  cameraDeviceSelect: document.getElementById("cameraDeviceSelect"),
  refreshDevicesButton: document.getElementById("refreshDevicesButton"),
  fullAreaButton: document.getElementById("fullAreaButton"),
  cropAreaButton: document.getElementById("cropAreaButton"),
  clearCropButton: document.getElementById("clearCropButton"),
  frameRateSelect: document.getElementById("frameRateSelect"),
  bitrateSelect: document.getElementById("bitrateSelect"),
  formatSelect: document.getElementById("formatSelect"),
  cursorSelect: document.getElementById("cursorSelect"),
  cameraSettings: document.getElementById("cameraSettings"),
  cameraPositionSelect: document.getElementById("cameraPositionSelect"),
  cameraSizeRange: document.getElementById("cameraSizeRange"),
  cameraRoundnessRange: document.getElementById("cameraRoundnessRange"),
  cameraMirrorToggle: document.getElementById("cameraMirrorToggle"),
  recordingNameInput: document.getElementById("recordingNameInput"),
  countdownSelect: document.getElementById("countdownSelect"),
  transcriptSettings: document.getElementById("transcriptSettings"),
  transcriptAfterUploadToggle: document.getElementById(
    "transcriptAfterUploadToggle",
  ),
  recordingsDialog: document.getElementById("recordingsDialog"),
  closeRecordingsButton: document.getElementById("closeRecordingsButton"),
  refreshRecordingsButton: document.getElementById("refreshRecordingsButton"),
  recordingsStatus: document.getElementById("recordingsStatus"),
  recordingsList: document.getElementById("recordingsList"),
  pauseButton: document.getElementById("pauseButton"),
  recordButton: document.getElementById("recordButton"),
  stopButton: document.getElementById("stopButton"),
  timerText: document.getElementById("timerText"),
  recordDot: document.getElementById("recordDot"),
  previewFrame: document.getElementById("previewFrame"),
  previewVideo: document.getElementById("previewVideo"),
  cropOverlay: document.getElementById("cropOverlay"),
  cropHint: document.getElementById("cropHint"),
  cropSelection: document.getElementById("cropSelection"),
  recordingFrame: document.getElementById("recordingFrame"),
  cameraPreview: document.getElementById("cameraPreview"),
  cameraDragHandle: document.getElementById("cameraDragHandle"),
  emptyState: document.getElementById("emptyState"),
  countdownOverlay: document.getElementById("countdownOverlay"),
  resultPanel: document.getElementById("resultPanel"),
  resultMeta: document.getElementById("resultMeta"),
  downloadLink: document.getElementById("downloadLink"),
  uploadButton: document.getElementById("uploadButton"),
  uploadStatus: document.getElementById("uploadStatus"),
  transcribeButton: document.getElementById("transcribeButton"),
  transcriptDownloadLink: document.getElementById("transcriptDownloadLink"),
  transcriptStatus: document.getElementById("transcriptStatus"),
  shareBox: document.getElementById("shareBox"),
  shareLinkInput: document.getElementById("shareLinkInput"),
  copyShareLinkButton: document.getElementById("copyShareLinkButton"),
  recordedVideo: document.getElementById("recordedVideo"),
  recordedImage: document.getElementById("recordedImage"),
  floatingRecorder: document.getElementById("floatingRecorder"),
  floatingDragHandle: document.getElementById("floatingDragHandle"),
  floatingTimerText: document.getElementById("floatingTimerText"),
  floatingPauseButton: document.getElementById("floatingPauseButton"),
  floatingStopButton: document.getElementById("floatingStopButton"),
  floatingSettingsButton: document.getElementById("floatingSettingsButton"),
};

const state = {
  displayStream: null,
  micStream: null,
  cameraStream: null,
  recorder: null,
  chunks: [],
  recordingStream: null,
  audioContext: null,
  drawCanvas: document.createElement("canvas"),
  drawContext: null,
  drawRaf: 0,
  timerInterval: 0,
  startedAt: 0,
  pausedAt: 0,
  pausedMs: 0,
  sourceReady: false,
  isPreparing: false,
  cropMode: false,
  cropRect: null,
  previewAspectRatio: 16 / 9,
  cropInteraction: null,
  cameraPlacement: null,
  cameraDrag: null,
  floatingDrag: null,
  lastObjectUrl: null,
  lastBlob: null,
  lastMediaType: "video",
  lastFilename: "",
  lastDisplayName: "",
  lastExtension: "webm",
  lastShareUrl: "",
  lastRecording: null,
  isUploading: false,
  isImporting: false,
  recordings: [],
  isLoadingRecordings: false,
  deletingRecording: "",
  renamingRecording: "",
  transcribingRecording: "",
  isRequestingMic: false,
  canCreateTranscripts: false,
  canDownloadTranscripts: false,
};

state.drawContext = state.drawCanvas.getContext("2d", { alpha: false });

const supportsDisplayMedia = Boolean(
  navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia,
);
const supportsRecording = Boolean(window.MediaRecorder);
const supportsCanvasCapture = Boolean(
  HTMLCanvasElement.prototype.captureStream,
);
const recordingMimeTypes = {
  mp4: ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4"],
  webm: [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ],
};

function setStatus(text) {
  els.statusText.textContent = text;
}

// The page has three views: the recorder, My recordings and Settings.
const views = { home: "homeView", library: "recordingsDialog", settings: "settingsView" };
function showView(name) {
  if (!views[name]) return;
  for (const [view, id] of Object.entries(views))
    document.getElementById(id).hidden = view !== name;
  document.body.dataset.view = name;
  els.recordingsButton.setAttribute("aria-current", String(name === "library"));
  document.getElementById("settingsButton").setAttribute("aria-current", String(name === "settings"));
  window.scrollTo?.({ top: 0 });
}
window.showView = showView;

// Tiles are radio buttons that mirror a select, so the select stays the
// single source of truth for app.js, features.js and tests.
function bindChoiceTiles(select, name) {
  const radios = [...document.querySelectorAll(`input[name="${name}"]`)];
  const sync = () => { for (const radio of radios) radio.checked = radio.value === select.value; };
  for (const radio of radios)
    radio.addEventListener("change", () => {
      if (!radio.checked || select.value === radio.value) return;
      select.value = radio.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  select.addEventListener("change", sync);
  sync();
  return sync;
}

const sourceLabels = { screen: "Screen", camera: "Camera only", screenshot: "Screenshot" };
const qualityLabel = () => {
  const resolution = document.getElementById("resolutionSelect").value;
  return `${resolution === "source" ? "Source" : resolution === "2160" ? "4K" : `${resolution}p`} · ${els.frameRateSelect.value} fps`;
};
function renderRecordingSummary() {
  const mode = document.getElementById("captureMode").value;
  document.getElementById("summarySource").textContent = sourceLabels[mode] || "Screen";
  document.getElementById("summaryDestination").textContent =
    document.getElementById("saveDestination").value === "local" ? "This device" : "My library";
  document.getElementById("summaryQuality").textContent = qualityLabel();
  document.getElementById("summaryMicrophone").textContent = !els.micToggle.checked
    ? "Off" : els.micDeviceSelect.selectedOptions[0]?.textContent || "Default microphone";
  for (const [kind, toggle, on, off] of [["mic", els.micToggle, "Microphone on", "Microphone off"],
    ["system", els.systemAudioToggle, "System sound on", "System sound off"], ["camera", els.cameraToggle, "Camera on", "Camera off"]]) {
    const indicator = document.querySelector(`[data-live="${kind}"]`);
    indicator.classList.toggle("off", !toggle.checked);
    indicator.setAttribute("aria-label", toggle.checked ? on : off);
    indicator.title = indicator.getAttribute("aria-label");
  }
}

async function loadAuthSession() {
  try {
    const response = await fetch("/api/auth/session");
    const session = await response.json();
    const userLabel = session.user?.name || session.user?.email || "";
    state.canCreateTranscripts = Boolean(session.canCreateTranscripts);
    state.canDownloadTranscripts = Boolean(session.canDownloadTranscripts);
    els.sessionPill.hidden =
      !session.authEnabled || !session.authenticated || !userLabel;
    els.sessionUserText.textContent = userLabel;
  } catch {
    state.canCreateTranscripts = false;
    state.canDownloadTranscripts = false;
    els.sessionPill.hidden = true;
  } finally {
    renderResultTranscript();
    renderRecordings();
    setControls();
  }
}

function setControls() {
  updateCaptureWarnings();
  window.updateFeatureControls?.();
  const isRecording =
    state.recorder &&
    state.recorder.state !== "inactive" &&
    state.recorder.state !== undefined;
  const isPaused = state.recorder && state.recorder.state === "paused";
  const isBusy = Boolean(
    isRecording || state.isPreparing || state.isRequestingMic || state.isChoosingSource || state.isImporting,
  );
  const hasResult = Boolean(state.lastBlob && !els.resultPanel.hidden && !isBusy);
  document.body.classList.toggle("has-result", hasResult);
  document.body.classList.toggle("is-capturing", Boolean(isRecording || state.isPreparing));
  const resultTitle = document.getElementById("resultTitle");
  if (resultTitle)
    resultTitle.textContent = state.lastDisplayName || "Your recording";
  const isTranscribing = Boolean(state.transcribingRecording);
  const currentResultFilename = state.lastRecording?.filename || "";
  const isCurrentResultTranscribing =
    Boolean(currentResultFilename) &&
    state.transcribingRecording === currentResultFilename;

  els.transcriptSettings.hidden = !state.canCreateTranscripts;
  const resultIsImage = state.lastMediaType === "image" || state.lastBlob?.type.startsWith("image/");
  els.transcribeButton.hidden = !state.canCreateTranscripts || resultIsImage;
  els.sourceButton.disabled = isBusy || state.isUploading;
  document.getElementById("autoStartToggle").disabled = isBusy;
  els.resetButton.disabled = (!state.sourceReady && !state.lastBlob) || isBusy || state.isUploading;
  document.getElementById("newRecordingButton").disabled = isBusy || state.isUploading;
  els.recordButton.disabled = !state.sourceReady || isBusy;
  els.pauseButton.disabled = !isRecording;
  els.stopButton.disabled = !isRecording;
  els.cropAreaButton.disabled = !state.sourceReady || isBusy;
  els.clearCropButton.disabled = !state.cropRect || isBusy;
  els.systemAudioToggle.disabled = isBusy;
  els.micToggle.disabled = isBusy;
  els.cameraToggle.disabled = isBusy;
  els.micDeviceSelect.disabled = isBusy;
  els.cameraDeviceSelect.disabled = isBusy;
  els.refreshDevicesButton.disabled = isBusy;
  els.refreshRecordingsButton.disabled =
    isBusy ||
    state.isLoadingRecordings ||
    Boolean(state.deletingRecording || state.renamingRecording);
  els.recordingNameInput.disabled = isBusy;
  els.cameraRoundnessRange.disabled = isBusy;
  els.cameraMirrorToggle.disabled = isBusy;
  els.frameRateSelect.disabled = isBusy;
  els.bitrateSelect.disabled = isBusy;
  els.formatSelect.disabled = isBusy;
  els.cursorSelect.disabled = isBusy;
  els.countdownSelect.disabled = isBusy;
  els.transcriptAfterUploadToggle.disabled =
    !state.canCreateTranscripts ||
    isBusy ||
    state.isUploading ||
    isTranscribing;
  els.uploadButton.disabled = !state.lastBlob || isBusy || state.isUploading || Boolean(state.lastRecording);
  els.uploadButton.innerHTML = state.isUploading
    ? '<i data-lucide="loader-circle" aria-hidden="true"></i>Saving…'
    : state.lastRecording
      ? '<i data-lucide="check" aria-hidden="true"></i>Saved online'
      : '<i data-lucide="cloud-upload" aria-hidden="true"></i>Save Online';
  els.transcribeButton.disabled =
    !state.canCreateTranscripts ||
    resultIsImage ||
    !state.lastBlob ||
    isBusy ||
    state.isUploading ||
    isTranscribing;
  els.copyShareLinkButton.disabled = !state.lastShareUrl;
  els.recordingsList.querySelectorAll("button").forEach((button) => {
    button.disabled =
      isBusy || state.deletingRecording === button.dataset.filename;
    button.disabled =
      button.disabled || state.renamingRecording === button.dataset.filename;
    button.disabled =
      button.disabled ||
      state.transcribingRecording === button.dataset.filename ||
      (button.dataset.action === "transcribe" && isTranscribing);
  });

  els.recordButton.classList.toggle("recording", isRecording);
  els.recordButton.innerHTML = state.isPreparing
    ? '<i data-lucide="timer" aria-hidden="true"></i>Starting'
    : isRecording
      ? '<i data-lucide="circle-stop" aria-hidden="true"></i>Recording'
      : '<i data-lucide="circle" aria-hidden="true"></i>Record';
  els.pauseButton.setAttribute(
    "aria-label",
    isPaused ? "Resume recording" : "Pause recording",
  );
  els.pauseButton.setAttribute("title", isPaused ? "Resume" : "Pause");
  els.floatingPauseButton.setAttribute(
    "aria-label",
    isPaused ? "Resume recording" : "Pause recording",
  );
  els.floatingPauseButton.setAttribute("title", isPaused ? "Resume" : "Pause");
  els.pauseButton.innerHTML = isPaused
    ? '<i data-lucide="play" aria-hidden="true"></i>Resume'
    : '<i data-lucide="pause" aria-hidden="true"></i>Pause';
  els.floatingPauseButton.innerHTML = `<i data-lucide="${isPaused ? "play" : "pause"}" aria-hidden="true"></i>`;
  els.transcribeButton.innerHTML = isCurrentResultTranscribing
    ? '<i data-lucide="loader-circle" aria-hidden="true"></i>Transcribing'
    : state.lastRecording?.filename
      ? '<i data-lucide="file-text" aria-hidden="true"></i>Transcribe'
      : '<i data-lucide="file-text" aria-hidden="true"></i>Save &amp; Transcribe';

  const captureMode = document.getElementById("captureMode").value;
  const autoStart = document.getElementById("autoStartToggle").checked;
  els.sourceButton.innerHTML = captureMode === "screenshot"
    ? '<i data-lucide="monitor-up" aria-hidden="true"></i>Choose source'
    : `<i data-lucide="circle-dot" aria-hidden="true"></i>Choose ${captureMode === "camera" ? "camera" : "source"}${autoStart ? " and record" : ""}`;
  document.getElementById("screenshotButton").hidden = captureMode !== "screenshot";
  document.getElementById("recPill").hidden = !isRecording;
  document.getElementById("stageStateText").textContent = state.isPreparing ? "Starting"
    : isPaused ? "Paused" : isRecording ? "Recording" : state.sourceReady ? "Source ready" : "Ready";
  document.body.classList.toggle("is-recording", Boolean(isRecording));
  document.body.classList.toggle("source-ready", Boolean(state.sourceReady));
  renderRecordingSummary();
  els.recordDot.classList.toggle("active", Boolean(isRecording && !isPaused));
  els.recordDot.classList.toggle("paused", Boolean(isPaused));
  els.floatingRecorder.hidden =
    !isRecording || Boolean(state.desktopControlsWindow) || !document.getElementById("controlBarToggle").checked;
  const desktopSupported = Boolean(window.documentPictureInPicture?.requestWindow);
  for (const id of ["desktopControlsButton", "floatingDesktopButton"]) {
    const button = document.getElementById(id);
    button.disabled = !isRecording || !desktopSupported;
    button.title = desktopSupported ? "Open movable desktop controls" : "Desktop controls are not supported by this browser. Open the recorder in Chrome or Edge.";
  }
  updateDesktopControls();
  renderRecordingFrame();

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function updateCaptureWarnings() {
  const warnings = [];
  const mode = document.getElementById("captureMode").value;
  const source = state.displayStream?.getVideoTracks()[0];
  const mic = state.micStream?.getAudioTracks()[0];
  if (!state.sourceReady || !source || source.readyState !== "live" || source.muted) {
    warnings.push(mode === "camera"
      ? "Camera is not active. Choose a camera to record."
      : "Screen sharing is not active. Choose a screen to share.");
  }
  if (mode !== "screenshot") {
    if (!els.micToggle.checked) {
      warnings.push("Microphone is off. Your voice will not be recorded.");
    } else if (!mic || mic.readyState !== "live" || !mic.enabled || mic.muted) {
      warnings.push(state.recorder || mic || state.micError
        ? "Microphone is not active. Check your microphone and browser permissions."
        : "Microphone is not active yet. Allow microphone access when recording starts.");
    }
  }
  const panel = document.getElementById("captureWarnings");
  const message = warnings.join(" ");
  if (panel.textContent !== message) panel.textContent = message;
  const resultReady = Boolean(state.lastBlob && !els.resultPanel.hidden && !state.recorder && !state.isPreparing);
  panel.hidden = !message || resultReady || !state.hasAttemptedCapture;
  updateDesktopControls();
}

function watchCaptureTrack(track) {
  for (const event of ["mute", "unmute", "ended"])
    track.addEventListener(event, updateCaptureWarnings);
}

function setAreaMode(mode) {
  state.cropMode = mode === "crop";
  els.fullAreaButton.classList.toggle("active", !state.cropMode);
  els.cropAreaButton.classList.toggle("active", state.cropMode);
  els.cropOverlay.hidden = !state.cropMode || !state.sourceReady;
  if (state.cropMode) {
    ensureDefaultCrop();
    renderCropSelection();
    setStatus(state.cropRect ? "Section selected" : "Drag to select a section");
  } else {
    setStatus(state.sourceReady ? "Full source selected" : "Ready");
  }
  setControls();
}

function resetSelection() {
  state.cropRect =
    state.cropMode && state.sourceReady ? getDefaultCropRect() : null;
  state.cropInteraction = null;
  els.cropSelection.classList.remove("active");
  els.cropSelection.removeAttribute("style");
  els.cropHint.classList.remove("hidden");
  els.cropOverlay.hidden = !state.cropMode || !state.sourceReady;
  if (state.cropMode && state.sourceReady) {
    renderCropSelection();
    setStatus("Section selected");
  }
  setControls();
}

function stopStream(stream) {
  if (!stream) return;
  stream.getTracks().forEach((track) => track.stop());
}

function resetAll() {
  if (state.recorder || state.isPreparing) {
    stopRecording();
    return;
  }
  state.compositor?.close();
  clearTimeout(state.drawTimer);
  if (state.drawVideoCallback)
    els.previewVideo.cancelVideoFrameCallback?.(state.drawVideoCallback);
  stopRecordingIfNeeded();
  stopStream(state.displayStream);
  stopStream(state.micStream);
  stopStream(state.cameraStream);

  state.displayStream = null;
  state.micStream = null;
  state.cameraStream = null;
  state.recordingStream = null;
  state.audioContext?.close();
  state.audioContext = null;
  state.sourceReady = false;
  state.hasAttemptedCapture = false;
  state.isPreparing = false;
  state.cropMode = false;
  state.chunks = [];
  state.previewAspectRatio = 16 / 9;
  state.cameraPlacement = null;
  state.cameraDrag = null;
  state.isUploading = false;
  clearRecordingResult();

  cancelAnimationFrame(state.drawRaf);
  clearInterval(state.timerInterval);
  state.drawRaf = 0;
  state.timerInterval = 0;
  state.startedAt = 0;
  state.pausedMs = 0;
  state.pausedAt = 0;
  state.floatingDrag = null;

  els.previewVideo.srcObject = null;
  updatePreviewFrameSize();
  els.cameraPreview.srcObject = null;
  els.cameraPreview.hidden = true;
  els.cameraDragHandle.hidden = true;
  els.emptyState.hidden = false;
  els.resultPanel.hidden = true;
  els.uploadStatus.textContent = "";
  els.timerText.textContent = "00:00";
  resetSelection();
  setAreaMode("full");
  setStatus("Ready");
  setControls();
}

function stopRecordingIfNeeded() {
  if (state.recorder && state.recorder.state !== "inactive") {
    state.recorder.stop();
  }
}

function getDisplayConstraints() {
  const frameRate = Number(els.frameRateSelect.value);
  return {
    video: {
      frameRate: { ideal: frameRate, max: frameRate },
      cursor: els.cursorSelect.value,
      displaySurface: "monitor",
    },
    audio: els.systemAudioToggle.checked
      ? {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          suppressLocalAudioPlayback: false,
        }
      : false,
  };
}

async function chooseSource() {
  if (state.isChoosingSource || state.isPreparing || state.recorder) return;
  state.hasAttemptedCapture = true;
  if (
    !supportsDisplayMedia &&
    document.getElementById("captureMode").value !== "camera"
  ) {
    setStatus("Screen capture is not supported in this browser");
    return;
  }

  try {
    state.isChoosingSource = true;
    activateRecordingAudio();
    setControls();
    setStatus("Opening source picker");
    const cameraOnly =
      document.getElementById("captureMode").value === "camera";
    const stream = cameraOnly
      ? await navigator.mediaDevices.getUserMedia({
          video: {
            deviceId: getSelectedDeviceConstraint(els.cameraDeviceSelect),
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: Number(els.frameRateSelect.value) },
          },
          audio: false,
        })
      : await navigator.mediaDevices.getDisplayMedia(getDisplayConstraints());
    state.captureMode = cameraOnly ? "camera" : "screen";
    stopStream(state.displayStream);
    state.displayStream = stream;

    const [videoTrack] = stream.getVideoTracks();
    watchCaptureTrack(videoTrack);
    videoTrack.addEventListener("ended", handleSourceEnded);
    els.previewVideo.srcObject = stream;
    await playUntilSized(els.previewVideo, videoTrack);

    state.sourceReady = true;
    updatePreviewFrameSize();
    els.emptyState.hidden = true;
    els.resultPanel.hidden = true;
    resetSelection();
    setAreaMode("full");
    setStatus(getSourceLabel(videoTrack));
    state.isChoosingSource = false;
    setControls();
    if (document.getElementById("autoStartToggle").checked &&
        document.getElementById("captureMode").value !== "screenshot") {
      await startRecording();
    }
  } catch (error) {
    if (error?.name === "SourcePreviewError") {
      // A source without a usable picture is let go, so sharing stops and Record stays off.
      stopStream(state.displayStream);
      state.displayStream = null;
      state.sourceReady = false;
      els.previewVideo.srcObject = null;
    }
    setStatus(getMediaErrorMessage(error, "Could not start capture"));
    if (!isExpectedMediaError(error)) {
      console.error(error);
    }
  } finally {
    state.isChoosingSource = false;
    setControls();
  }
}

function handleSourceEnded() {
  state.sourceReady = false;
  if (state.recorder && state.recorder.state !== "inactive") stopRecording();
  else if (!state.isPreparing) {
    setStatus("Source ended. Choose a new source.");
    setControls();
  }
}
// Waits until the video knows its size. Newer Firefox fires loadedmetadata on a
// shared screen before the size is known and reports it with a later resize
// event. Ending the source, or no size within the time limit, rejects with a
// SourcePreviewError, so the user can choose the source again.
// Plays a live preview and waits for its size. The time limit runs from the start,
// so a source that never delivers a frame (and never finishes play()) fails too.
async function playUntilSized(video, track) {
  const sized = waitForVideoMetadata(video, { track });
  const playing = video.play();
  sized.catch(() => {});
  playing.catch(() => {});
  await Promise.race([playing, sized]);
  await sized;
}

function waitForVideoMetadata(video, { track, timeoutMs = 5000 } = {}) {
  if (video.videoWidth && video.videoHeight) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener("loadedmetadata", check);
      video.removeEventListener("resize", check);
      track?.removeEventListener("ended", ended);
    };
    const check = () => {
      if (!video.videoWidth || !video.videoHeight) return;
      cleanup();
      resolve();
    };
    const fail = (message) => {
      cleanup();
      reject(Object.assign(new Error(message), { name: "SourcePreviewError" }));
    };
    const ended = () => fail("Source ended. Choose a new source.");
    const timer = setTimeout(() => fail("The source could not be previewed. Choose it again."), timeoutMs);
    video.addEventListener("loadedmetadata", check);
    video.addEventListener("resize", check);
    track?.addEventListener("ended", ended);
  });
}

function updatePreviewFrameSize() {
  const shell = els.previewFrame.parentElement;
  if (!shell) return;

  const video = els.previewVideo;
  const videoRatio =
    state.sourceReady && video.videoWidth && video.videoHeight
      ? video.videoWidth / video.videoHeight
      : state.previewAspectRatio;
  state.previewAspectRatio = videoRatio || 16 / 9;
  els.previewFrame.style.setProperty(
    "--preview-aspect-ratio",
    String(state.previewAspectRatio),
  );

  const shellBox = shell.getBoundingClientRect();
  if (!shellBox.width || !shellBox.height) return;

  const shellStyle = getComputedStyle(shell);
  const paddingTop = parseFloat(shellStyle.paddingTop);
  const paddingRight = parseFloat(shellStyle.paddingRight);
  const paddingBottom = parseFloat(shellStyle.paddingBottom);
  const paddingLeft = parseFloat(shellStyle.paddingLeft);
  const availableWidth = Math.max(
    0,
    shellBox.width - paddingLeft - paddingRight,
  );
  const shellInnerHeight = Math.max(
    0,
    shellBox.height - paddingTop - paddingBottom,
  );
  const viewportInnerHeight = Math.max(
    0,
    window.innerHeight - shellBox.top - paddingBottom,
  );
  const availableHeight = Math.max(
    0,
    viewportInnerHeight > 120
      ? Math.min(shellInnerHeight, viewportInnerHeight)
      : shellInnerHeight,
  );

  if (!availableWidth || !availableHeight) return;

  let width = availableWidth;
  let height = width / state.previewAspectRatio;
  if (height > availableHeight) {
    height = availableHeight;
    width = height * state.previewAspectRatio;
  }

  els.previewFrame.style.width = `${Math.floor(width)}px`;
  els.previewFrame.style.height = `${Math.floor(height)}px`;
}

function handlePreviewLayoutChange() {
  updatePreviewFrameSize();
  renderCropSelection();
  renderRecordingFrame();
  updateCameraPreviewStyle();
}

function getSourceLabel(videoTrack) {
  const settings = videoTrack.getSettings ? videoTrack.getSettings() : {};
  const surface = settings.displaySurface || "source";
  const label = surface.charAt(0).toUpperCase() + surface.slice(1);
  return `${label} selected`;
}

function getMediaErrorMessage(error, fallback) {
  if (!error) return fallback;
  if (error.name === "SourcePreviewError") return error.message;
  if (error.name === "NotAllowedError") return "Permission was cancelled";
  if (error.name === "AbortError") return "No source was selected";
  if (error.name === "NotReadableError")
    return "Capture blocked by browser or macOS permission";
  if (error.name === "NotFoundError")
    return "No matching media device was found";
  if (error.name === "OverconstrainedError")
    return "Selected media device is unavailable";
  return fallback;
}

function getDeviceErrorMessage(error, deviceName) {
  if (!error) return `${deviceName} could not start`;
  if (error.name === "NotAllowedError")
    return `${deviceName} permission was denied or blocked`;
  if (error.name === "NotReadableError") {
    return `${deviceName} is blocked by browser or macOS permission`;
  }
  if (error.name === "NotFoundError") return `${deviceName} was not found`;
  if (error.name === "OverconstrainedError")
    return `Selected ${deviceName.toLowerCase()} is unavailable`;
  return `${deviceName} could not start`;
}

function getSelectedDeviceConstraint(select) {
  return select.value ? { exact: select.value } : undefined;
}

async function refreshDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return;
  }

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    fillDeviceSelect(
      els.micDeviceSelect,
      devices,
      "audioinput",
      "Default microphone",
      "Microphone",
    );
    fillDeviceSelect(
      els.cameraDeviceSelect,
      devices,
      "videoinput",
      "Default camera",
      "Camera",
    );
  } catch (error) {
    setStatus(getMediaErrorMessage(error, "Could not read devices"));
    if (!isExpectedMediaError(error)) {
      console.error(error);
    }
  }
}

function fillDeviceSelect(select, devices, kind, defaultLabel, fallbackLabel) {
  const currentValue = select.value;
  const matchingDevices = devices.filter((device) => device.kind === kind);
  select.innerHTML = "";
  select.append(new Option(defaultLabel, ""));

  matchingDevices.forEach((device, index) => {
    const label = device.label || `${fallbackLabel} ${index + 1}`;
    select.append(new Option(label, device.deviceId));
  });

  const values = new Set([...select.options].map((option) => option.value));
  select.value = values.has(currentValue) ? currentValue : "";
}

function isExpectedMediaError(error) {
  return [
    "NotAllowedError",
    "AbortError",
    "NotReadableError",
    "NotFoundError",
    "OverconstrainedError",
    "SourcePreviewError",
  ].includes(error?.name);
}

async function updateMicrophoneState() {
  state.isRequestingMic = true;
  setControls();

  try {
    if (els.micToggle.checked) {
      await ensureMic();
      await refreshDevices();
      setStatus("Microphone ready");
    } else {
      await ensureMic();
      setStatus("Microphone off");
    }
  } catch (error) {
    stopStream(state.micStream);
    state.micStream = null;
    els.micToggle.checked = false;
    setStatus(getDeviceErrorMessage(error, "Microphone"));
    if (!isExpectedMediaError(error)) {
      console.error(error);
    }
  } finally {
    state.isRequestingMic = false;
    setControls();
  }
}

async function ensureMic() {
  if (!els.micToggle.checked) {
    stopStream(state.micStream);
    state.micStream = null;
    return null;
  }

  if (state.micStream && state.micStream.active) {
    return state.micStream;
  }

  try {
    state.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: getSelectedDeviceConstraint(els.micDeviceSelect),
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    state.micError = false;
  } catch (error) {
    state.micError = true;
    throw error;
  }
  for (const track of state.micStream.getAudioTracks()) watchCaptureTrack(track);
  updateCaptureWarnings();
  return state.micStream;
}

async function ensureCamera() {
  if (!els.cameraToggle.checked || state.captureMode === "camera") {
    stopStream(state.cameraStream);
    state.cameraStream = null;
    els.cameraPreview.hidden = true;
    els.cameraDragHandle.hidden = true;
    els.cameraSettings.hidden = true;
    return null;
  }

  els.cameraSettings.hidden = false;
  if (state.cameraStream && state.cameraStream.active) {
    return state.cameraStream;
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      deviceId: getSelectedDeviceConstraint(els.cameraDeviceSelect),
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 30 },
    },
  });
  state.cameraStream = stream;
  els.cameraPreview.srcObject = stream;
  els.cameraPreview.hidden = false;
  els.cameraDragHandle.hidden = false;
  try {
    await playUntilSized(els.cameraPreview, stream.getVideoTracks()[0]);
  } catch (error) {
    // A camera without a picture is switched off completely, so its light goes out too.
    stopStream(stream);
    // A newer camera choice took over meanwhile: leave its stream, preview and switch alone.
    if (state.cameraStream !== stream) return state.cameraStream;
    state.cameraStream = null;
    els.cameraPreview.srcObject = null;
    els.cameraPreview.hidden = true;
    els.cameraDragHandle.hidden = true;
    throw error;
  }
  await refreshDevices();
  updateCameraPreviewStyle();
  return state.cameraStream;
}

function updateCameraPreviewStyle() {
  const size = Number(els.cameraSizeRange.value);
  const pos = els.cameraPositionSelect.value;
  const roundness = Number(els.cameraRoundnessRange.value);
  els.cameraPreview.style.width = `${size}%`;
  els.cameraPreview.style.borderRadius =
    roundness >= 50 ? "999px" : `${roundness}px`;
  els.cameraPreview.style.transform = els.cameraMirrorToggle.checked
    ? "scaleX(-1)"
    : "";
  els.cameraPreview.style.left = "";
  els.cameraPreview.style.right = "";
  els.cameraPreview.style.top = "";
  els.cameraPreview.style.bottom = "";

  if (state.cameraPlacement) {
    applyCameraCustomPosition();
  } else if (pos.includes("right")) {
    els.cameraPreview.style.right = "24px";
  } else {
    els.cameraPreview.style.left = "24px";
  }

  if (pos.includes("bottom")) {
    els.cameraPreview.style.bottom = "24px";
  } else {
    els.cameraPreview.style.top = "24px";
  }
  positionCameraDragHandle();
}

function applyCameraCustomPosition() {
  if (!state.cameraPlacement) return;
  const frame = els.previewFrame.getBoundingClientRect();
  const camera = els.cameraPreview.getBoundingClientRect();
  const width =
    camera.width || frame.width * (Number(els.cameraSizeRange.value) / 100);
  const height = camera.height || width * 0.625;
  els.cameraPreview.style.left = `${state.cameraPlacement.x * Math.max(0, frame.width - width)}px`;
  els.cameraPreview.style.top = `${state.cameraPlacement.y * Math.max(0, frame.height - height)}px`;
  els.cameraPreview.style.right = "";
  els.cameraPreview.style.bottom = "";
  positionCameraDragHandle();
}

function positionCameraDragHandle() {
  if (els.cameraPreview.hidden || els.cameraDragHandle.hidden) return;
  requestAnimationFrame(() => {
    const frame = els.previewFrame.getBoundingClientRect();
    const camera = els.cameraPreview.getBoundingClientRect();
    els.cameraDragHandle.style.left = `${camera.left - frame.left + 8}px`;
    els.cameraDragHandle.style.top = `${camera.top - frame.top + 8}px`;
  });
}

function compositorConfig() {
  return {
    width: state.drawCanvas.width,
    height: state.drawCanvas.height,
    fps: Number(els.frameRateSelect.value),
    crop: getActiveCropRect(),
    camera: state.cameraStream
      ? {
          size: Number(els.cameraSizeRange.value) / 100,
          position: els.cameraPositionSelect.value,
          placement: state.cameraPlacement,
          roundness: Number(els.cameraRoundnessRange.value),
          mirror: els.cameraMirrorToggle.checked,
        }
      : null,
  };
}
async function prepareRecordingStream() {
  await ensureMic();
  await ensureCamera();
  updateCanvasSize();
  const source = state.displayStream.getVideoTracks()[0];
  await source
    .applyConstraints({
      frameRate: {
        ideal: Number(els.frameRateSelect.value),
        max: Number(els.frameRateSelect.value),
      },
    })
    .catch(() => {});
  let videoTrack;
  if (
    !getActiveCropRect() &&
    !state.cameraStream &&
    state.drawCanvas.width === els.previewVideo.videoWidth &&
    state.drawCanvas.height === els.previewVideo.videoHeight
  ) {
    videoTrack = source.clone();
    state.capturePath = "direct";
  } else {
    state.compositor = await makeWorkerTrack(
      source,
      state.cameraStream?.getVideoTracks()[0],
      compositorConfig(),
    );
    if (state.compositor) {
      videoTrack = state.compositor.track;
      state.capturePath = "worker";
    } else {
      startDrawing();
      videoTrack = state.drawCanvas
        .captureStream(Number(els.frameRateSelect.value))
        .getVideoTracks()[0];
      state.capturePath = "canvas";
    }
  }
  const audioTrack = await buildMixedAudioTrack();
  state.recordingStream = new MediaStream([
    videoTrack,
    ...(audioTrack ? [audioTrack] : []),
  ]);
  return state.recordingStream;
}

async function buildMixedAudioTrack() {
  const audioTracks = [];
  state.audioNodes = [];
  if (els.systemAudioToggle.checked && state.displayStream) {
    audioTracks.push(
      ...state.displayStream
        .getAudioTracks()
        .map((track) => ({ track, kind: "system" })),
    );
  }
  if (state.micStream) {
    audioTracks.push(
      ...state.micStream
        .getAudioTracks()
        .map((track) => ({ track, kind: "mic" })),
    );
  }

  if (!audioTracks.length) {
    return null;
  }

  activateRecordingAudio();
  const destination = state.audioContext.createMediaStreamDestination();

  for (const { track, kind } of audioTracks) {
    const sourceStream = new MediaStream([track]);
    const sourceNode = state.audioContext.createMediaStreamSource(sourceStream);
    const gain = state.audioContext.createGain(),
      analyser = state.audioContext.createAnalyser();
    gain.gain.value = Number(document.getElementById(kind + "Volume").value);
    analyser.fftSize = 256;
    sourceNode.connect(gain);
    gain.connect(analyser);
    analyser.connect(destination);
    state.audioNodes.push({ kind, gain, analyser, data: new Uint8Array(256) });
  }

  if (state.audioContext.state === "suspended") {
    await state.audioContext.resume();
  }

  return destination.stream.getAudioTracks()[0] || null;
}

function activateRecordingAudio() {
  if (!els.micToggle.checked && !els.systemAudioToggle.checked) return;
  if (!state.audioContext || state.audioContext.state === "closed") {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    state.audioContext = new AudioContextClass();
  }
  // Unlock audio in the source-button gesture, before the picker/countdown.
  if (state.audioContext.state === "suspended") {
    state.audioContext.resume().catch(() => {});
  }
}

function updateCanvasSize() {
  const video = els.previewVideo;
  const videoWidth = video.videoWidth || 1920;
  const videoHeight = video.videoHeight || 1080;
  const crop = getActiveCropRect();
  const sourceWidth = crop
    ? Math.max(2, Math.round(crop.w * videoWidth))
    : videoWidth;
  const sourceHeight = crop
    ? Math.max(2, Math.round(crop.h * videoHeight))
    : videoHeight;
  const resolution =
    document.getElementById("resolutionSelect")?.value || "1080";
  const maxHeight = resolution === "source" ? sourceHeight : Number(resolution);
  const scale = Math.min(
    1,
    maxHeight / sourceHeight,
    (maxHeight * 16) / 9 / sourceWidth,
  );
  const canvasWidth = Math.max(2, Math.floor((sourceWidth * scale) / 2) * 2);
  const canvasHeight = Math.max(2, Math.floor((sourceHeight * scale) / 2) * 2);

  if (
    state.drawCanvas.width !== canvasWidth ||
    state.drawCanvas.height !== canvasHeight
  ) {
    state.drawCanvas.width = canvasWidth;
    state.drawCanvas.height = canvasHeight;
  }
}

function getActiveCropRect() {
  if (!state.cropMode || !state.cropRect) {
    return null;
  }
  return state.cropRect;
}

function startDrawing() {
  clearTimeout(state.drawTimer);
  if (state.drawVideoCallback)
    els.previewVideo.cancelVideoFrameCallback?.(state.drawVideoCallback);
  let next = 0;
  const drawFrame = (now) => {
    const period = 1000 / Number(els.frameRateSelect.value);
    if (now + 1 >= next) {
      drawCurrentFrame();
      next = next ? next + period : now + period;
      if (next < now - period * 2) next = now + period;
      state.renderedFrames = (state.renderedFrames || 0) + 1;
    }
    if (els.previewVideo.requestVideoFrameCallback)
      state.drawVideoCallback =
        els.previewVideo.requestVideoFrameCallback(drawFrame);
    else
      state.drawTimer = setTimeout(
        () => drawFrame(performance.now()),
        1000 / Number(els.frameRateSelect.value),
      );
  };
  drawFrame(performance.now());
}

function drawCurrentFrame() {
  const ctx = state.drawContext;
  const canvas = state.drawCanvas;
  const video = els.previewVideo;
  const crop = getActiveCropRect();

  if (!video.videoWidth || !video.videoHeight) {
    return;
  }

  updateCanvasSize();

  const sx = crop ? crop.x * video.videoWidth : 0;
  const sy = crop ? crop.y * video.videoHeight : 0;
  const sw = crop ? crop.w * video.videoWidth : video.videoWidth;
  const sh = crop ? crop.h * video.videoHeight : video.videoHeight;

  ctx.fillStyle = "#050608";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

  if (
    state.cameraStream &&
    !els.cameraPreview.hidden &&
    els.cameraPreview.videoWidth
  ) {
    drawCameraOverlay(ctx, canvas);
  }
}

function drawCameraOverlay(ctx, canvas) {
  const camera = els.cameraPreview;
  const sizePercent = Number(els.cameraSizeRange.value) / 100;
  const width = Math.round(canvas.width * sizePercent);
  const height = Math.round(width * 0.625);
  const margin = Math.max(18, Math.round(canvas.width * 0.018));
  const pos = els.cameraPositionSelect.value;
  const x = state.cameraPlacement
    ? Math.round(state.cameraPlacement.x * Math.max(0, canvas.width - width))
    : pos.includes("right")
      ? canvas.width - width - margin
      : margin;
  const y = state.cameraPlacement
    ? Math.round(state.cameraPlacement.y * Math.max(0, canvas.height - height))
    : pos.includes("bottom")
      ? canvas.height - height - margin
      : margin;
  const roundness = Number(els.cameraRoundnessRange.value);
  const radius =
    roundness >= 50
      ? Math.min(width, height) / 2
      : Math.round(roundness * (width / 180));

  ctx.save();
  roundedRect(ctx, x, y, width, height, radius);
  ctx.clip();
  if (els.cameraMirrorToggle.checked) {
    ctx.translate(x + width, y);
    ctx.scale(-1, 1);
    ctx.drawImage(camera, 0, 0, width, height);
  } else {
    ctx.drawImage(camera, x, y, width, height);
  }
  ctx.restore();

  ctx.save();
  roundedRect(ctx, x, y, width, height, radius);
  ctx.lineWidth = Math.max(2, Math.round(canvas.width * 0.002));
  ctx.strokeStyle = "rgba(255, 255, 255, 0.88)";
  ctx.stroke();
  ctx.restore();
}

function roundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

async function startRecording() {
  if (!state.sourceReady || state.isPreparing || state.recorder) return;

  try {
    activateRecordingAudio();
    state.isPreparing = true;
    setStatus("Starting");
    setControls();
    await runCountdown(Number(els.countdownSelect.value));
    if (!state.sourceReady || state.displayStream?.getVideoTracks()[0]?.readyState !== "live") {
      throw new DOMException("Source ended before recording started", "AbortError");
    }
    state.chunks = [];
    const stream = await prepareRecordingStream();
    const mimeType = getSupportedMimeType();
    const bitrate = Number(els.bitrateSelect.value);
    const options = {
      videoBitsPerSecond: bitrate,
      audioBitsPerSecond: 128000,
    };
    if (mimeType) {
      options.mimeType = mimeType;
    }

    const owner =
      (await fetch("/api/auth/session").then((r) => r.json())).user?.email ||
      "local@localhost";
    const manifest = await RecordingStore.begin({
      owner,
      name: els.recordingNameInput.value.trim() || getRecordingBaseName(),
      mimeType: mimeType || "video/webm",
      extension: mimeType.includes("mp4") ? "mp4" : "webm",
      width: state.drawCanvas.width,
      height: state.drawCanvas.height,
    });
    state.recoveryId = manifest.id;
    state.chunkWrites = Promise.resolve();
    state.persistError = null;
    if (!state.sourceReady || state.displayStream?.getVideoTracks()[0]?.readyState !== "live") {
      throw new DOMException("Source ended before recording started", "AbortError");
    }
    state.recorder = new MediaRecorder(stream, options);
    state.recorder.addEventListener("dataavailable", (event) => {
      if (event.data && event.data.size > 0) {
        state.chunkWrites = state.chunkWrites.then(async () => {
          if (state.persistError) {
            state.chunks.push(event.data);
            return;
          }
          try {
            await RecordingStore.append(state.recoveryId, event.data);
            await RecordingStore.update(state.recoveryId, {
              durationMs: Math.max(
                0,
                (state.pausedAt || performance.now()) -
                  state.startedAt -
                  state.pausedMs,
              ),
            });
          } catch (error) {
            state.persistError = error;
            state.chunks.push(event.data);
            setStatus("Browser storage is full. Finishing recording.");
            stopRecording();
          }
        });
      }
    });
    state.recorder.addEventListener(
      "stop",
      () =>
        finishRecording().catch((error) => {
          state.isPreparing = false;
          state.recorder = null;
          state.compositor?.close();
          setStatus("Could not finalize. Reload to recover saved chunks.");
          setControls();
        }),
      { once: true },
    );
    state.recorder.addEventListener("error", () => {
      setStatus("Encoder failed. Finishing saved recording.");
      stopRecording();
    });
    state.recorder.start(1000);

    state.startedAt = performance.now();
    state.pausedMs = 0;
    state.pausedAt = 0;
    state.isPreparing = false;
    startTimer();
    setStatus("Recording");
    setControls();
  } catch (error) {
    state.isPreparing = false;
    state.compositor?.close();
    state.compositor = null;
    stopStream(state.recordingStream);
    setStatus(getMediaErrorMessage(error, "Recording could not start"));
    if (!isExpectedMediaError(error)) {
      console.error(error);
    }
    setControls();
  }
}

function getSupportedMimeType() {
  if (!supportsRecording) return "";
  const preferredFormat = els.formatSelect.value === "webm" ? "webm" : "mp4";
  const fallbackFormat = preferredFormat === "mp4" ? "webm" : "mp4";
  const types = [
    ...recordingMimeTypes[preferredFormat],
    ...recordingMimeTypes[fallbackFormat],
  ];
  return types.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function getSupportedMimeTypeForFormat(format) {
  if (!supportsRecording) return "";
  return (
    (recordingMimeTypes[format] || []).find((type) =>
      MediaRecorder.isTypeSupported(type),
    ) || ""
  );
}

function setupFormatSelect() {
  const defaultFormat = getDefaultRecordingFormat();
  for (const option of els.formatSelect.options) {
    option.disabled = !getSupportedMimeTypeForFormat(option.value);
  }

  const defaultSupported = getSupportedMimeTypeForFormat(defaultFormat);
  if (defaultSupported) {
    els.formatSelect.value = defaultFormat;
    return;
  }

  const fallback = [...els.formatSelect.options].find(
    (option) => !option.disabled,
  );
  if (fallback) {
    els.formatSelect.value = fallback.value;
  }
}

function getDefaultRecordingFormat() {
  // Chromium MP4 yielded only a 36-byte header before stop in our codec probe.
  // WebM permits durable incremental recovery. Safari's MP4 path is preferred.
  const safari =
    /Safari/.test(navigator.userAgent) &&
    !/Chrome|Chromium|Edg/.test(navigator.userAgent);
  return safari && getSupportedMimeTypeForFormat("mp4") ? "mp4" : "webm";
}

function getClientPlatform() {
  return (
    navigator.userAgentData?.platform ||
    navigator.platform ||
    navigator.userAgent ||
    ""
  );
}

function runCountdown(seconds) {
  if (!seconds) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let remaining = seconds;
    const count = els.countdownOverlay.querySelector("output");
    els.countdownOverlay.hidden = false;
    count.value = String(remaining);
    const interval = window.setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        window.clearInterval(interval);
        els.countdownOverlay.hidden = true;
        count.value = "";
        resolve();
      } else {
        count.value = String(remaining);
      }
    }, 1000);
  });
}

function pauseRecording() {
  if (!state.recorder) return;
  if (state.recorder.state === "recording") {
    state.recorder.pause();
    state.pausedAt = performance.now();
    setStatus("Paused");
  } else if (state.recorder.state === "paused") {
    state.recorder.resume();
    if (state.pausedAt) {
      state.pausedMs += performance.now() - state.pausedAt;
    }
    state.pausedAt = 0;
    setStatus("Recording");
  }
  setControls();
}

function stopRecording() {
  if (!state.recorder || state.recorder.state === "inactive") {
    return;
  }
  state.recorder.stop();
  setStatus("Finishing export");
  setControls();
}

function startTimer() {
  clearInterval(state.timerInterval);
  state.timerInterval = window.setInterval(updateTimer, 250);
  updateTimer();
}

function updateTimer() {
  if (!state.startedAt) return;
  const now =
    state.recorder?.state === "paused" && state.pausedAt
      ? state.pausedAt
      : performance.now();
  const elapsed = Math.max(0, now - state.startedAt - state.pausedMs);
  const formatted = formatDuration(elapsed);
  els.timerText.textContent = formatted;
  els.floatingTimerText.textContent = formatted;
  updateDesktopControls();
}

function formatDuration(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

async function markRecordingSaved(status) {
  if (!state.recoveryId) return;
  const id = state.recoveryId;
  await RecordingStore.update(id, { status });
  window.onRecordingSaved?.(id);
}

async function openDesktopControls() {
  if (!state.recorder || state.recorder.state === "inactive") return;
  if (state.desktopControlsWindow) {
    state.desktopControlsWindow.focus();
    return;
  }
  if (state.isOpeningDesktopControls) return;
  try {
    state.isOpeningDesktopControls = true;
    const pip = await window.documentPictureInPicture.requestWindow({ width: 330, height: 160 });
    if (!state.recorder || state.recorder.state === "inactive") {
      pip.close();
      return;
    }
    state.desktopControlsWindow = pip;
    pip.document.title = "Recording controls";
    const style = pip.document.createElement("style");
    style.textContent = `
      :root { color-scheme: light; font-family: system-ui, sans-serif; --bg:#fff; --text:#202733; --line:#cbd4e0; --button:#eef2f7; --danger:#b5263c; --warning:#8f600a; }
      :root[data-theme=dark] { color-scheme:dark; --bg:#181a1f; --text:#f6f7f9; --line:#343944; --button:#272b33; --danger:#ff8b8e; --warning:#f2b84b; }
      body { margin: 0; padding: 12px; background: var(--bg); color: var(--text); }
      .controls { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      #desktopTimer { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; }
      button { font: inherit; padding: 10px 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--button); color: inherit; cursor: pointer; }
      #desktopStop { border-color: var(--danger); color: var(--danger); }
      #desktopWarnings { font-size: 12px; color: var(--warning); margin: 8px 0; }
      #desktopReturn { padding: 4px 0; border: 0; background: transparent; font-size: 12px; }
      [hidden] { display: none; }
    `;
    pip.document.head.append(style);
    const updateTheme = () => { pip.document.documentElement.dataset.theme = window.RecorderTheme?.resolved || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"); };
    updateTheme();
    document.addEventListener("recorder-theme-change", updateTheme);
    pip.document.body.innerHTML = '<div class="controls"><span id="desktopTimer">00:00</span><button id="desktopPause">Pause</button><button id="desktopStop">Stop</button></div><p id="desktopWarnings" role="status" aria-live="polite"></p><button id="desktopReturn">Return controls to recorder</button>';
    pip.document.getElementById("desktopPause").onclick = pauseRecording;
    pip.document.getElementById("desktopStop").onclick = stopRecording;
    pip.document.getElementById("desktopReturn").onclick = () => pip.close();
    pip.addEventListener("pagehide", () => {
      document.removeEventListener("recorder-theme-change", updateTheme);
      if (state.desktopControlsWindow === pip) state.desktopControlsWindow = null;
      setControls();
    }, { once: true });
    setControls();
  } catch {
    setStatus("Could not open desktop controls. Use the controls in the recorder window.");
  } finally {
    state.isOpeningDesktopControls = false;
  }
}

function updateDesktopControls() {
  const pip = state.desktopControlsWindow;
  if (!pip) return;
  if (!state.recorder || state.recorder.state === "inactive") {
    state.desktopControlsWindow = null;
    pip.close();
    return;
  }
  pip.document.getElementById("desktopTimer").textContent = els.timerText.textContent;
  const paused = state.recorder.state === "paused";
  const pause = pip.document.getElementById("desktopPause");
  pause.textContent = paused ? "Resume" : "Pause";
  pause.setAttribute("aria-label", paused ? "Resume recording" : "Pause recording");
  pip.document.getElementById("desktopStop").setAttribute("aria-label", "Stop recording");
  const warnings = pip.document.getElementById("desktopWarnings");
  const message = document.getElementById("captureWarnings").textContent;
  if (warnings.textContent !== message) warnings.textContent = message;
  warnings.hidden = !message;
}

async function finishRecording() {
  state.isPreparing = true;
  await state.chunkWrites;
  const persisted = await RecordingStore.blob(state.recoveryId);
  await RecordingStore.update(state.recoveryId, { status: "finished" });
  state.compositor?.close();
  state.compositor = null;
  clearTimeout(state.drawTimer);
  if (state.drawVideoCallback)
    els.previewVideo.cancelVideoFrameCallback?.(state.drawVideoCallback);
  clearInterval(state.timerInterval);
  cancelAnimationFrame(state.drawRaf);

  if (state.recordingStream) {
    state.recordingStream.getTracks().forEach((track) => track.stop());
  }

  const mimeType =
    persisted.type ||
    state.chunks[0]?.type ||
    getSupportedMimeType() ||
    "video/webm";
  const durationMs = Math.max(
    0,
    (state.pausedAt || performance.now()) - state.startedAt - state.pausedMs,
  );
  const blob = await finalizeBrowserBlob(
    new Blob([persisted, ...state.chunks], { type: mimeType }),
    durationMs,
  );
  state.chunks = [];
  if (!blob.size) {
    clearRecordingResult();
    els.resultPanel.hidden = false;
    els.resultMeta.textContent = "No video data captured";
    els.uploadStatus.textContent =
      "Try recording for a few seconds and make sure the source stays shared until you stop.";
    state.recorder = null;
    state.recordingStream = null;
    state.audioContext?.close();
    state.audioContext = null;
    state.isPreparing = false;
    setStatus("Recording failed");
    setControls();
    return;
  }

  const objectUrl = URL.createObjectURL(blob);
  if (state.lastObjectUrl) {
    URL.revokeObjectURL(state.lastObjectUrl);
  }
  state.lastObjectUrl = objectUrl;

  const extension = mimeType.includes("mp4") ? "mp4" : "webm";
  const baseName = getRecordingBaseName();
  const displayName = els.recordingNameInput.value.trim() || baseName;
  const filename = `${baseName}.${extension}`;
  state.lastBlob = blob;
  state.lastMediaType = "video";
  state.lastFilename = filename;
  state.lastDisplayName = displayName;
  state.lastExtension = extension;
  state.lastShareUrl = "";
  state.lastRecording = null;
  els.downloadLink.href = objectUrl;
  els.downloadLink.removeAttribute("aria-disabled");
  els.downloadLink.download = filename;
  renderRecordedMedia(objectUrl, "video");
  els.resultMeta.textContent = `${getFormatLabel(mimeType)} - ${formatBytes(blob.size)} - ${state.drawCanvas.width} x ${state.drawCanvas.height}`;
  els.resultPanel.hidden = false;
  els.uploadStatus.textContent = "";
  els.transcriptStatus.textContent = "";
  els.shareBox.hidden = true;
  els.shareLinkInput.value = "";
  renderResultTranscript();
  state.recorder = null;
  state.recordingStream = null;
  state.audioContext?.close();
  state.audioContext = null;
  stopStream(state.micStream);
  state.micStream = null;
  state.isPreparing = false;
  setStatus("Export ready");
  setControls();
  if (document.getElementById("saveDestination").value === "cloud")
    await uploadRecording();
}

function clearRecordingResult() {
  if (state.lastObjectUrl) {
    URL.revokeObjectURL(state.lastObjectUrl);
  }
  state.lastObjectUrl = null;
  state.lastBlob = null;
  state.lastMediaType = "video";
  state.lastFilename = "";
  state.lastDisplayName = "";
  state.lastExtension = "webm";
  state.lastShareUrl = "";
  state.lastRecording = null;
  els.downloadLink.removeAttribute("href");
  els.downloadLink.setAttribute("aria-disabled", "true");
  clearRecordedVideo();
  els.shareBox.hidden = true;
  els.shareLinkInput.value = "";
  els.transcriptStatus.textContent = "";
  renderResultTranscript();
}

function clearRecordedVideo() {
  els.recordedVideo.removeAttribute("src");
  els.recordedVideo.load();
  els.recordedVideo.hidden = false;
  if (els.recordedImage) {
    els.recordedImage.removeAttribute("src");
    els.recordedImage.hidden = true;
  }
}

function renderRecordedMedia(objectUrl, mediaType = state.lastMediaType) {
  state.lastMediaType = mediaType === "image" ? "image" : "video";
  const image = state.lastMediaType === "image";
  els.recordedVideo.hidden = image;
  if (els.recordedImage) {
    els.recordedImage.hidden = !image;
    if (image) {
      els.recordedImage.src = objectUrl;
      els.recordedImage.alt = state.lastDisplayName || "Imported screenshot";
    } else els.recordedImage.removeAttribute("src");
  }
  if (image) {
    els.recordedVideo.pause();
    els.recordedVideo.removeAttribute("src");
    els.recordedVideo.load();
  } else {
    els.recordedVideo.src = objectUrl;
    els.recordedVideo.load();
  }
}

window.showImportedMedia = (blob, manifest) => {
  if (state.recorder || state.isPreparing || state.isUploading)
    throw new Error("Finish the current recording or upload before importing.");
  if (state.lastObjectUrl) URL.revokeObjectURL(state.lastObjectUrl);
  state.recoveryId = manifest.id;
  state.lastBlob = blob;
  state.lastMediaType = manifest.mediaType === "image" ? "image" : "video";
  state.lastDisplayName = manifest.name || (state.lastMediaType === "image" ? "Screenshot" : "Recording");
  state.lastExtension = manifest.extension;
  state.lastFilename = `${sanitizeFilenamePart(state.lastDisplayName) || "recording"}.${manifest.extension}`;
  state.lastRecording = null;
  state.lastShareUrl = "";
  state.lastObjectUrl = URL.createObjectURL(blob);
  els.downloadLink.href = state.lastObjectUrl;
  els.downloadLink.download = state.lastFilename;
  els.downloadLink.removeAttribute("aria-disabled");
  renderRecordedMedia(state.lastObjectUrl, state.lastMediaType);
  els.resultMeta.textContent = `${state.lastExtension.toUpperCase()} · ${formatBytes(blob.size)} · ${manifest.width} x ${manifest.height}`;
  els.resultPanel.hidden = false;
  els.uploadStatus.textContent = "Saved in this browser. Choose Save Online to upload privately.";
  els.shareBox.hidden = true;
  els.shareLinkInput.value = "";
  els.transcriptStatus.textContent = "";
  renderResultTranscript();
  setStatus(state.lastMediaType === "image" ? "Screenshot imported" : "Recording imported");
  setControls();
};

function getFormatLabel(mimeType) {
  return mimeType.includes("mp4") ? "MP4" : "WebM";
}

function getRecordingBaseName() {
  const typedName = sanitizeFilenamePart(els.recordingNameInput.value);
  if (typedName) return typedName;
  return `screen-recording-${new Date().toISOString().replace(/[:.]/g, "-")}`;
}

function sanitizeFilenamePart(value) {
  return value
    .trim()
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "")
    .slice(0, 90);
}

async function uploadRecording({ transcribe = false } = {}) {
  if (!state.lastBlob) return null;
  if (state.isUploading) return null;
  if (state.lastRecording) return state.lastRecording;

  state.isUploading = true;
  els.uploadStatus.textContent = "Saving online";
  setControls();
  let savedRecording = null;

  try {
    const manifest = await RecordingStore.get(state.recoveryId);
    const result = await resumableUpload(
      state.lastBlob,
      manifest || {
        name: state.lastDisplayName,
        extension: state.lastExtension,
      },
      (text) => (els.uploadStatus.textContent = text),
    );
    state.lastShareUrl = result.shareUrl || "";
    state.lastRecording = result.recording || null;
    savedRecording = state.lastRecording;
    await markRecordingSaved("uploaded").catch(() => {});
    els.uploadStatus.textContent = result.shareUrl
      ? "Saved online. Share link ready."
      : "Saved privately. Choose Share to decide who can watch.";
    const importStatus = document.getElementById("extensionImportStatus");
    if (manifest?.source === "chrome-extension" && importStatus && !importStatus.hidden) {
      importStatus.dataset.state = "success";
      importStatus.textContent = els.uploadStatus.textContent;
    }
    els.shareBox.hidden = !result.shareUrl;
    els.shareLinkInput.value = result.shareUrl || "";
    renderResultTranscript();
    await loadRecordings({ silent: true });
  } catch (error) {
    els.uploadStatus.textContent = error.message || "Upload failed";
    state.lastShareUrl = "";
    state.lastRecording = null;
    els.shareBox.hidden = true;
    els.shareLinkInput.value = "";
    renderResultTranscript();
  } finally {
    state.isUploading = false;
    setControls();
  }

  if (transcribe && state.canCreateTranscripts && savedRecording?.filename) {
    await createTranscript(savedRecording.filename, { updateResult: true });
  }

  return savedRecording;
}

async function copyShareLink() {
  if (!state.lastShareUrl) return;
  await copyText(state.lastShareUrl);
  els.uploadStatus.textContent = "Share link copied.";
}

async function transcribeCurrentRecording() {
  if (!state.canCreateTranscripts || !state.lastBlob || state.lastMediaType === "image") return;
  let recording = state.lastRecording;
  if (!recording?.filename) {
    recording = await uploadRecording();
  }
  if (recording?.filename) {
    await createTranscript(recording.filename, { updateResult: true });
  }
}

async function createTranscript(filename, { updateResult = false } = {}) {
  if (!state.canCreateTranscripts || !filename || state.transcribingRecording)
    return;

  state.transcribingRecording = filename;
  let finalStatus = "";
  if (updateResult) {
    els.transcriptStatus.textContent = "Transcribing with Deepgram";
  } else {
    els.recordingsStatus.textContent = "Transcribing with Deepgram";
  }
  setControls();

  try {
    const response = await fetch(
      `/api/recordings/${encodeURIComponent(filename)}/transcript`,
      {
        method: "POST",
      },
    );
    const result = await response.json().catch(() => ({}));
    const updatedRecording = result.recording;

    if (!response.ok) {
      if (updatedRecording) {
        updateRecordingState(updatedRecording);
      }
      throw new Error(result.error || "Transcription failed");
    }

    if (updatedRecording) {
      updateRecordingState(updatedRecording);
    }

    if (updateResult) {
      finalStatus = "Transcript ready.";
    } else {
      finalStatus = "Transcript ready";
    }
  } catch (error) {
    finalStatus = error.message || "Transcription failed";
  } finally {
    state.transcribingRecording = "";
    renderRecordings();
    renderResultTranscript();
    if (finalStatus) {
      if (updateResult) {
        els.transcriptStatus.textContent = finalStatus;
      } else {
        els.recordingsStatus.textContent = finalStatus;
      }
    }
    setControls();
  }
}

function updateRecordingState(recording) {
  state.recordings = state.recordings.map((item) =>
    item.filename === recording.filename ? recording : item,
  );
  if (!state.recordings.some((item) => item.filename === recording.filename)) {
    state.recordings = [recording, ...state.recordings];
  }
  if (state.lastRecording?.filename === recording.filename) {
    state.lastRecording = recording;
  }
}

function renderResultTranscript() {
  const transcript = state.lastRecording?.transcript;
  const hasReadyTranscript =
    state.canDownloadTranscripts &&
    transcript?.status === "ready" &&
    transcript.downloadUrl;

  els.transcriptDownloadLink.hidden = !hasReadyTranscript;
  if (hasReadyTranscript) {
    els.transcriptDownloadLink.href = transcript.downloadUrl;
    els.transcriptDownloadLink.download =
      transcript.filename ||
      `${state.lastFilename || state.lastRecording.filename}.transcript.md`;
  } else {
    els.transcriptDownloadLink.removeAttribute("href");
    els.transcriptDownloadLink.removeAttribute("download");
  }

  if (transcript?.status === "failed" && !els.transcriptStatus.textContent) {
    els.transcriptStatus.textContent =
      transcript.error || "Transcription failed";
  }
}

async function loadRecordings({ silent = false } = {}) {
  state.isLoadingRecordings = true;
  if (!silent) {
    els.recordingsStatus.textContent = "Loading recordings";
  }
  setControls();

  try {
    const response = await fetch(
      `/api/recordings?limit=30&q=${encodeURIComponent(document.getElementById("historySearch")?.value || "")}`,
    );
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error || "Could not load recordings");
    }
    state.recordings = result.recordings || [];
    state.nextCursor = result.nextCursor;
    document.getElementById("loadMoreHistory").hidden = !result.nextCursor;
    if (state.lastRecording?.filename) {
      const currentRecording = state.recordings.find(
        (recording) => recording.filename === state.lastRecording.filename,
      );
      if (currentRecording) {
        state.lastRecording = currentRecording;
        renderResultTranscript();
      }
    }
    renderRecordings();
  } catch (error) {
    state.recordings = [];
    els.recordingsList.innerHTML = "";
    els.recordingsStatus.textContent =
      error.message || "Could not load recordings";
  } finally {
    state.isLoadingRecordings = false;
    setControls();
  }
}

function libraryButton(label, icon, action, recording, className = "menu-item") {
  const button = document.createElement("button");
  button.className = className;
  button.type = "button";
  if (action) button.dataset.action = action;
  button.dataset.filename = recording.filename;
  button.innerHTML = `<i data-lucide="${icon}" aria-hidden="true"></i><span></span>`;
  button.querySelector("span").textContent = label;
  return button;
}

function renderStorage() {
  const card = document.getElementById("storageCard");
  const quota = state.storageQuotaBytes;
  // The total is only known once every page of recordings is loaded.
  card.hidden = !quota || !state.recordings.length || Boolean(state.nextCursor);
  if (card.hidden) return;
  const used = state.recordings.reduce((sum, recording) => sum + (Number(recording.bytes) || 0), 0);
  document.getElementById("storageText").textContent = `${formatBytes(used)} of ${formatBytes(quota)} used`;
  document.getElementById("storageMeter").value = Math.min(1, used / quota);
  document.getElementById("storageCount").textContent =
    `${state.recordings.length} ${state.recordings.length === 1 ? "recording" : "recordings"}`;
}

function renderRecordings() {
  els.recordingsList.innerHTML = "";
  renderStorage();

  if (!state.recordings.length) {
    els.recordingsStatus.textContent = "No saved recordings";
    return;
  }

  els.recordingsStatus.textContent = `${state.recordings.length} saved`;
  const filter = document.querySelector('input[name="libraryFilter"]:checked')?.value || "all";
  const shown = state.recordings.filter((recording) =>
    filter === "all" || (filter === "image") === (recording.mediaType === "image"));
  if (!shown.length) {
    const empty = document.createElement("p");
    empty.className = "library-empty";
    empty.textContent = filter === "image" ? "No screenshots yet." : "No videos yet.";
    els.recordingsList.append(empty);
  }

  for (const recording of shown) {
    const name = recording.displayName || recording.filename;
    const url = recording.mediaUrl || recording.shareUrl || "";
    const item = document.createElement("article");
    item.className = "recording-item card";
    item.dataset.filename = recording.filename;
    item.dataset.media = recording.mediaType === "image" ? "image" : "video";

    const previewLink = document.createElement("a");
    previewLink.className = "recording-preview";
    previewLink.href = url || "#";
    previewLink.target = "_blank";
    previewLink.rel = "noopener";
    previewLink.setAttribute("aria-label", `Open ${name}`);
    if (url) {
      const preview = document.createElement(recording.mediaType === "image" ? "img" : "video");
      preview.src = `${url}#t=0.1`;
      preview.muted = true;
      preview.playsInline = true;
      preview.preload = "metadata";
      if (recording.mediaType === "image") preview.alt = "";
      previewLink.append(preview);
    } else {
      previewLink.innerHTML = `<i data-lucide="${recording.mediaType === "image" ? "image" : "film"}" aria-hidden="true"></i>`;
    }
    const seconds = Number(recording.duration);
    const duration = Number.isFinite(seconds) && seconds > 0 ? formatDuration(seconds * 1000) : "";
    if (duration) {
      const pill = document.createElement("span");
      pill.className = "durpill";
      pill.textContent = duration;
      previewLink.append(pill);
    }

    const title = document.createElement("strong");
    title.textContent = name;
    const meta = document.createElement("span");
    meta.className = "recording-meta";
    meta.textContent = `${formatRecordingDate(recording.createdAt)} · ${formatBytes(recording.bytes)}`;
    const content = document.createElement("div");
    content.className = "recording-content";
    content.append(title, meta);
    const transcriptStatus =
      state.canCreateTranscripts || state.canDownloadTranscripts
        ? getTranscriptStatusLabel(recording.transcript)
        : "";
    if (transcriptStatus) {
      const transcriptMeta = document.createElement("span");
      transcriptMeta.className = `recording-transcript ${recording.transcript?.status || ""}`;
      transcriptMeta.textContent = transcriptStatus;
      content.append(transcriptMeta);
    }

    // Share stays one click away; everything else sits in the More menu.
    const share = document.createElement("button");
    share.className = "icon-button recording-share-button";
    share.type = "button";
    share.dataset.action = "share";
    share.dataset.filename = recording.filename;
    share.dataset.url = recording.shareUrl || "";
    share.setAttribute("aria-label", "Share recording");
    share.title = `Share ${name}`;
    share.innerHTML = '<i data-lucide="link" aria-hidden="true"></i>';

    const more = document.createElement("details");
    more.className = "recording-more";
    const summary = document.createElement("summary");
    summary.className = "icon-button";
    summary.setAttribute("aria-label", `More actions for ${name}`);
    summary.title = "More actions";
    summary.innerHTML = '<i data-lucide="ellipsis" aria-hidden="true"></i>';
    const actions = document.createElement("div");
    actions.className = "recording-actions";
    more.append(summary, actions);
    more.addEventListener("toggle", () => {
      if (!more.open) return;
      for (const other of els.recordingsList.querySelectorAll(".recording-more[open]")) if (other !== more) other.open = false;
    });

    const openLink = document.createElement("a");
    openLink.className = "menu-item";
    openLink.href = url || "#";
    openLink.target = "_blank";
    openLink.rel = "noopener";
    openLink.setAttribute("aria-label", "Open recording");
    openLink.innerHTML = '<i data-lucide="external-link" aria-hidden="true"></i><span>Open</span>';
    actions.append(openLink);

    if (state.canDownloadTranscripts && recording.transcript?.status === "ready" && recording.transcript.downloadUrl) {
      const transcriptDownloadLink = document.createElement("a");
      transcriptDownloadLink.className = "menu-item";
      transcriptDownloadLink.href = recording.transcript.downloadUrl;
      transcriptDownloadLink.download = recording.transcript?.filename || `${recording.filename}.transcript.md`;
      transcriptDownloadLink.setAttribute("aria-label", "Download transcript");
      transcriptDownloadLink.innerHTML = '<i data-lucide="file-down" aria-hidden="true"></i><span>Transcript MD</span>';
      actions.append(transcriptDownloadLink);
    } else if (state.canCreateTranscripts) {
      const transcribe = libraryButton(getTranscriptButtonLabel(recording.transcript),
        state.transcribingRecording === recording.filename ? "loader-circle" : "file-text", "transcribe", recording);
      transcribe.setAttribute("aria-label", getTranscriptButtonLabel(recording.transcript));
      actions.append(transcribe);
    }
    if (recording.mediaType !== "image") {
      const edit = libraryButton("Edit", "scissors", "edit", recording);
      edit.setAttribute("aria-label", "Edit video");
      actions.append(edit);
      if (recording.transcript?.status === "ready") actions.append(libraryButton("Text", "text", "viewTranscript", recording));
    }
    const rename = libraryButton("Rename", "pencil", "rename", recording);
    rename.setAttribute("aria-label", "Rename recording");
    const remove = libraryButton("Delete", "trash-2", "delete", recording, "menu-item danger");
    remove.setAttribute("aria-label", "Delete recording");
    actions.append(rename, remove);

    const quick = document.createElement("div");
    quick.className = "recording-quick";
    quick.append(share, more);
    const row = document.createElement("div");
    row.className = "recording-row";
    row.append(content, quick);
    item.append(previewLink, row);
    els.recordingsList.append(item);
  }

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function getTranscriptStatusLabel(transcript) {
  if (!transcript?.status) return "";
  if (transcript.status === "ready") {
    const size = transcript.bytes ? ` - ${formatBytes(transcript.bytes)}` : "";
    return `Transcript ready${size}`;
  }
  if (transcript.status === "processing") return "Transcript processing";
  if (transcript.status === "failed")
    return transcript.error || "Transcript failed";
  return "";
}

function getTranscriptButtonLabel(transcript) {
  if (transcript?.status === "failed") return "Retry transcript";
  if (transcript?.status === "processing") return "Transcript processing";
  return "Create transcript";
}

async function openRecordingsDialog() {
  showView("library");
  if (!state.storageQuotaBytes)
    fetch("/api/recordings/config").then((response) => response.ok ? response.json() : {}).then((config) => {
      state.storageQuotaBytes = Number(config.storageQuotaBytes) || 0;
      renderStorage();
    }).catch(() => {});
  await loadRecordings();
}

function closeRecordingsDialog() {
  showView("home");
}

async function handleRecordingListAction(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const { action, filename, url } = button.dataset;
  if (action === "share") {
    openShare(filename);
    return;
  }
  if (action === "edit") {
    openVideoEditor(filename);
    return;
  }
  if (action === "viewTranscript") {
    showTranscript(filename);
    return;
  }
  if (action === "copy") {
    await copyText(url);
    els.recordingsStatus.textContent = "Share link copied";
    return;
  }

  if (action === "rename") {
    await renameRecording(filename);
    return;
  }

  if (action === "transcribe") {
    await createTranscript(filename);
    return;
  }

  if (action === "delete") {
    await deleteRecording(filename);
  }
}

async function renameRecording(filename) {
  if (!filename) return;
  const recording = state.recordings.find((item) => item.filename === filename);
  const currentName = recording?.displayName || filename;
  const displayName = window.prompt("Rename recording", currentName);
  if (displayName === null) {
    return;
  }

  const nextName = displayName.trim().replace(/\s+/g, " ");
  if (!nextName) {
    els.recordingsStatus.textContent = "Name cannot be empty";
    return;
  }

  state.renamingRecording = filename;
  els.recordingsStatus.textContent = "Renaming recording";
  setControls();

  try {
    const response = await fetch(
      `/api/recordings/${encodeURIComponent(filename)}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ displayName: nextName }),
      },
    );
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error || "Rename failed");
    }

    const renamed = result.recording;
    state.recordings = state.recordings.map((item) =>
      item.filename === filename
        ? renamed || { ...item, displayName: nextName }
        : item,
    );
    renderRecordings();
    els.recordingsStatus.textContent = `Renamed "${renamed?.displayName || nextName}"`;
  } catch (error) {
    els.recordingsStatus.textContent = error.message || "Rename failed";
  } finally {
    state.renamingRecording = "";
    setControls();
  }
}

async function deleteRecording(filename) {
  if (!filename) return;
  const recording = state.recordings.find((item) => item.filename === filename);
  const label = recording?.displayName || filename;
  if (!window.confirm(`Delete "${label}"?`)) {
    return;
  }

  state.deletingRecording = filename;
  els.recordingsStatus.textContent = "Deleting recording";
  setControls();

  try {
    const response = await fetch(
      `/api/recordings/${encodeURIComponent(filename)}`,
      {
        method: "DELETE",
      },
    );
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error || "Delete failed");
    }
    state.recordings = state.recordings.filter(
      (item) => item.filename !== filename,
    );
    renderRecordings();
  } catch (error) {
    els.recordingsStatus.textContent = error.message || "Delete failed";
  } finally {
    state.deletingRecording = "";
    setControls();
  }
}

async function copyText(value) {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const input = document.createElement("input");
    input.value = value;
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.append(input);
    input.select();
    document.execCommand("copy");
    input.remove();
  }
}

function formatRecordingDate(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "Unknown date";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** index;
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function getVideoContentRect() {
  const frame = els.previewFrame.getBoundingClientRect();
  const video = els.previewVideo;
  const vw = video.videoWidth || 16;
  const vh = video.videoHeight || 9;
  const frameRatio = frame.width / frame.height;
  const videoRatio = vw / vh;

  if (frameRatio > videoRatio) {
    const width = frame.height * videoRatio;
    const x = frame.left + (frame.width - width) / 2;
    return { x, y: frame.top, width, height: frame.height };
  }

  const height = frame.width / videoRatio;
  const y = frame.top + (frame.height - height) / 2;
  return { x: frame.left, y, width: frame.width, height };
}

function pointerToVideoPoint(event) {
  const rect = getVideoContentRect();
  const x = clamp((event.clientX - rect.x) / rect.width, 0, 1);
  const y = clamp((event.clientY - rect.y) / rect.height, 0, 1);
  return { x, y, contentRect: rect };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function ensureDefaultCrop() {
  if (state.cropRect || !state.sourceReady) return;
  state.cropRect = getDefaultCropRect();
}

function getDefaultCropRect() {
  return {
    x: 0.15,
    y: 0.15,
    w: 0.7,
    h: 0.7,
  };
}

function startCropDrag(event) {
  if (!state.cropMode || !state.sourceReady || state.recorder) return;
  if (state.cameraDrag) return;
  if (state.cropInteraction) return;
  if (event.type === "mousedown" && event.button !== 0) return;
  event.preventDefault();
  const point = pointerToVideoPoint(event);
  const handle = event.target?.closest("[data-handle]")?.dataset?.handle || "";
  const selectionTarget = event.target?.closest("#cropSelection");

  state.cropInteraction = {
    type: handle ? "resize" : selectionTarget ? "move" : "draw",
    handle,
    startPoint: point,
    startRect: state.cropRect ? { ...state.cropRect } : null,
  };

  updateCropDrag(event);
}

function updateCropDrag(event) {
  if (!state.cropInteraction) return;
  const point = pointerToVideoPoint(event);
  const interaction = state.cropInteraction;

  if (interaction.type === "move" && interaction.startRect) {
    const dx = point.x - interaction.startPoint.x;
    const dy = point.y - interaction.startPoint.y;
    state.cropRect = {
      ...interaction.startRect,
      x: clamp(interaction.startRect.x + dx, 0, 1 - interaction.startRect.w),
      y: clamp(interaction.startRect.y + dy, 0, 1 - interaction.startRect.h),
    };
  } else if (interaction.type === "resize" && interaction.startRect) {
    state.cropRect = resizeCropRect(
      interaction.startRect,
      interaction.startPoint,
      point,
      interaction.handle,
    );
  }

  renderCropSelection();
}

function endCropDrag() {
  if (!state.cropInteraction) return;
  state.cropInteraction = null;

  if (!state.cropRect || state.cropRect.w < 0.02 || state.cropRect.h < 0.02) {
    resetSelection();
    return;
  }

  setStatus("Section selected");
  setControls();
}

function resizeCropRect(startRect, startPoint, point, handle) {
  let left = startRect.x;
  let top = startRect.y;
  let right = startRect.x + startRect.w;
  let bottom = startRect.y + startRect.h;

  if (handle.includes("w")) left = clamp(point.x, 0, right - 0.04);
  if (handle.includes("e")) right = clamp(point.x, left + 0.04, 1);
  if (handle.includes("n")) top = clamp(point.y, 0, bottom - 0.04);
  if (handle.includes("s")) bottom = clamp(point.y, top + 0.04, 1);

  return {
    x: left,
    y: top,
    w: right - left,
    h: bottom - top,
  };
}

function renderCropSelection() {
  if (!state.cropRect) return;
  const content = getVideoContentRect();
  const frame = els.previewFrame.getBoundingClientRect();
  const left = content.x - frame.left + state.cropRect.x * content.width;
  const top = content.y - frame.top + state.cropRect.y * content.height;
  const width = state.cropRect.w * content.width;
  const height = state.cropRect.h * content.height;

  els.cropSelection.classList.add("active");
  els.cropHint.classList.toggle(
    "hidden",
    state.cropRect.w >= 0.02 && state.cropRect.h >= 0.02,
  );
  els.cropSelection.style.left = `${left}px`;
  els.cropSelection.style.top = `${top}px`;
  els.cropSelection.style.width = `${width}px`;
  els.cropSelection.style.height = `${height}px`;
  renderRecordingFrame();
}

function shouldShowRecordingFrame() {
  const isRecording =
    state.recorder &&
    state.recorder.state !== "inactive" &&
    state.recorder.state !== undefined;
  return Boolean(state.sourceReady && (state.isPreparing || isRecording));
}

function renderRecordingFrame() {
  const shouldShow = shouldShowRecordingFrame();
  els.previewFrame.classList.toggle("is-recording", shouldShow);

  if (!shouldShow) {
    els.recordingFrame.hidden = true;
    els.recordingFrame.removeAttribute("style");
    return;
  }

  const box = getRecordingFrameBox();
  els.recordingFrame.hidden = false;
  els.recordingFrame.style.left = `${box.left}px`;
  els.recordingFrame.style.top = `${box.top}px`;
  els.recordingFrame.style.width = `${box.width}px`;
  els.recordingFrame.style.height = `${box.height}px`;
}

function getRecordingFrameBox() {
  const content = getVideoContentRect();
  const frame = els.previewFrame.getBoundingClientRect();
  const crop = getActiveCropRect();

  if (!crop) {
    return {
      left: content.x - frame.left,
      top: content.y - frame.top,
      width: content.width,
      height: content.height,
    };
  }

  return {
    left: content.x - frame.left + crop.x * content.width,
    top: content.y - frame.top + crop.y * content.height,
    width: crop.w * content.width,
    height: crop.h * content.height,
  };
}

function startFloatingDrag(event) {
  if (event.button !== 0) return;
  if (state.floatingDrag) return;
  event.preventDefault();
  const rect = els.floatingRecorder.getBoundingClientRect();
  state.floatingDrag = {
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
  };
}

function updateFloatingDrag(event) {
  if (!state.floatingDrag) return;
  const width = els.floatingRecorder.offsetWidth;
  const height = els.floatingRecorder.offsetHeight;
  const left = clamp(
    event.clientX - state.floatingDrag.offsetX,
    8,
    window.innerWidth - width - 8,
  );
  const top = clamp(
    event.clientY - state.floatingDrag.offsetY,
    8,
    window.innerHeight - height - 8,
  );
  els.floatingRecorder.style.left = `${left}px`;
  els.floatingRecorder.style.top = `${top}px`;
  els.floatingRecorder.style.bottom = "auto";
  els.floatingRecorder.style.transform = "none";
}

function endFloatingDrag() {
  state.floatingDrag = null;
}

function startCameraDrag(event) {
  if (els.cameraPreview.hidden || state.recorder) return;
  if (event.type === "mousedown" && event.button !== 0) return;
  if (state.cameraDrag) return;
  event.preventDefault();
  const rect = els.cameraPreview.getBoundingClientRect();
  state.cameraDrag = {
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
  };
}

function maybeStartCameraDrag(event) {
  if (els.cameraPreview.hidden || state.recorder) return;
  const rect = els.cameraPreview.getBoundingClientRect();
  const isInside =
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom;
  if (isInside) {
    startCameraDrag(event);
  }
}

function updateCameraDrag(event) {
  if (!state.cameraDrag) return;
  const frame = els.previewFrame.getBoundingClientRect();
  const camera = els.cameraPreview.getBoundingClientRect();
  const maxX = Math.max(1, frame.width - camera.width);
  const maxY = Math.max(1, frame.height - camera.height);
  const left = clamp(
    event.clientX - frame.left - state.cameraDrag.offsetX,
    0,
    maxX,
  );
  const top = clamp(
    event.clientY - frame.top - state.cameraDrag.offsetY,
    0,
    maxY,
  );
  state.cameraPlacement = {
    x: left / maxX,
    y: top / maxY,
  };
  applyCameraCustomPosition();
}

function endCameraDrag() {
  state.cameraDrag = null;
}

function bindEvents() {
  document.getElementById("desktopControlsButton").addEventListener("click", openDesktopControls);
  document.getElementById("floatingDesktopButton").addEventListener("click", openDesktopControls);
  els.downloadLink.addEventListener("click", () => {
    if (state.lastBlob) markRecordingSaved("downloaded").catch(() => {
      els.uploadStatus.textContent = "Download started, but the browser backup could not be updated.";
    });
  });
  els.sourceButton.addEventListener("click", chooseSource);
  els.resetButton.addEventListener("click", resetAll);
  els.recordButton.addEventListener("click", startRecording);
  els.pauseButton.addEventListener("click", pauseRecording);
  els.stopButton.addEventListener("click", stopRecording);
  els.floatingPauseButton.addEventListener("click", pauseRecording);
  els.floatingStopButton.addEventListener("click", stopRecording);
  els.floatingSettingsButton.addEventListener("click", () => {
    showView("home");
    document.getElementById("recordingSummary").scrollIntoView({ behavior: "smooth", block: "center" });
  });
  els.floatingDragHandle.addEventListener("pointerdown", startFloatingDrag);
  els.fullAreaButton.addEventListener("click", () => setAreaMode("full"));
  els.cropAreaButton.addEventListener("click", () => setAreaMode("crop"));
  els.clearCropButton.addEventListener("click", resetSelection);
  els.refreshDevicesButton.addEventListener("click", refreshDevices);
  els.recordingsButton.addEventListener("click", openRecordingsDialog);
  els.closeRecordingsButton.addEventListener("click", closeRecordingsDialog);
  document.getElementById("settingsBackButton").addEventListener("click", () => showView("home"));
  document.getElementById("moreSettingsButton").addEventListener("click", () => document.getElementById("settingsButton").click());
  document.getElementById("newRecordingButton").addEventListener("click", () => {
    showView("home");
    if (!els.resetButton.disabled) resetAll();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && document.body.dataset.view !== "home" && !document.querySelector("dialog[open]"))
      showView("home");
  });
  for (const input of document.querySelectorAll('input[name="libraryFilter"]'))
    input.addEventListener("change", renderRecordings);
  bindChoiceTiles(document.getElementById("captureMode"), "captureModeChoice");
  bindChoiceTiles(document.getElementById("saveDestination"), "saveDestinationChoice");
  bindChoiceTiles(document.getElementById("saveDestination"), "saveDestinationSetting");
  for (const id of ["autoStartToggle", "saveDestination", "resolutionSelect", "frameRateSelect", "micDeviceSelect"])
    document.getElementById(id).addEventListener("change", setControls);
  els.refreshRecordingsButton.addEventListener("click", () => loadRecordings());
  els.recordingsList.addEventListener("click", handleRecordingListAction);
  els.uploadButton.addEventListener("click", () =>
    uploadRecording({ transcribe: els.transcriptAfterUploadToggle.checked }),
  );
  els.transcribeButton.addEventListener("click", transcribeCurrentRecording);
  els.copyShareLinkButton.addEventListener("click", copyShareLink);
  els.recordedVideo.addEventListener("error", () => {
    if (!state.lastBlob || state.lastMediaType === "image") return;
    els.uploadStatus.textContent =
      "Preview playback failed in this browser. Download the file or save it online and try the share link.";
  });
  els.micDeviceSelect.addEventListener("change", async () => {
    stopStream(state.micStream);
    state.micStream = null;
    if (els.micToggle.checked) {
      await updateMicrophoneState();
    }
  });
  els.micToggle.addEventListener("change", updateMicrophoneState);
  els.cameraDeviceSelect.addEventListener("change", async () => {
    stopStream(state.cameraStream);
    state.cameraStream = null;
    els.cameraPreview.srcObject = null;
    els.cameraDragHandle.hidden = true;
    if (els.cameraToggle.checked) {
      try {
        await ensureCamera();
      } catch (error) {
        els.cameraToggle.checked = false;
        setStatus(getMediaErrorMessage(error, "Camera could not start"));
      }
    }
  });
  els.cameraToggle.addEventListener("change", async () => {
    try {
      await ensureCamera();
      setControls();
    } catch (error) {
      els.cameraToggle.checked = false;
      setStatus(getMediaErrorMessage(error, "Camera could not start"));
      if (!isExpectedMediaError(error)) {
        console.error(error);
      }
    }
  });
  els.cameraPositionSelect.addEventListener("change", () => {
    state.cameraPlacement = null;
    updateCameraPreviewStyle();
  });
  els.cameraSizeRange.addEventListener("input", updateCameraPreviewStyle);
  els.cameraRoundnessRange.addEventListener("input", updateCameraPreviewStyle);
  els.cameraMirrorToggle.addEventListener("change", updateCameraPreviewStyle);
  els.cameraPreview.addEventListener("pointerdown", startCameraDrag);
  els.cameraPreview.addEventListener("mousedown", startCameraDrag);
  els.cameraDragHandle.addEventListener("pointerdown", startCameraDrag);
  els.cameraDragHandle.addEventListener("mousedown", startCameraDrag);
  els.previewFrame.addEventListener("pointerdown", maybeStartCameraDrag, true);
  els.previewFrame.addEventListener("mousedown", maybeStartCameraDrag, true);

  els.cropOverlay.addEventListener("pointerdown", startCropDrag);
  els.cropOverlay.addEventListener("mousedown", startCropDrag);
  window.addEventListener("pointermove", updateCropDrag);
  window.addEventListener("mousemove", updateCropDrag);
  window.addEventListener("pointermove", updateCameraDrag);
  window.addEventListener("mousemove", updateCameraDrag);
  window.addEventListener("pointermove", updateFloatingDrag);
  window.addEventListener("mousemove", updateFloatingDrag);
  window.addEventListener("pointerup", endCropDrag);
  window.addEventListener("mouseup", endCropDrag);
  window.addEventListener("pointerup", endCameraDrag);
  window.addEventListener("mouseup", endCameraDrag);
  window.addEventListener("pointerup", endFloatingDrag);
  window.addEventListener("mouseup", endFloatingDrag);
  window.addEventListener("resize", () => {
    handlePreviewLayoutChange();
  });
  els.previewVideo.addEventListener("resize", handlePreviewLayoutChange);
  navigator.mediaDevices?.addEventListener?.("devicechange", refreshDevices);

  window.addEventListener("beforeunload", () => {
    stopStream(state.displayStream);
    stopStream(state.micStream);
    stopStream(state.cameraStream);
    if (state.lastObjectUrl) URL.revokeObjectURL(state.lastObjectUrl);
  });
}

function init() {
  bindEvents();
  setupFormatSelect();
  updatePreviewFrameSize();
  refreshDevices();
  loadAuthSession();
  loadRecordings({ silent: true });
  if (new URLSearchParams(window.location.search).get("view") === "recordings") {
    openRecordingsDialog();
  }
  const missingCapabilities = [];
  if (!supportsDisplayMedia) missingCapabilities.push("screen capture");
  if (!supportsRecording) missingCapabilities.push("recording");
  if (!supportsCanvasCapture) missingCapabilities.push("section capture");

  if (missingCapabilities.length) {
    els.sourceButton.disabled = true;
    setStatus(`Browser missing ${missingCapabilities.join(", ")}`);
  }
  setControls();
  if (window.lucide) {
    window.lucide.createIcons();
  } else {
    window.addEventListener("load", () => window.lucide?.createIcons());
  }
}

init();
