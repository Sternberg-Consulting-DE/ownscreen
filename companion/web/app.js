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
