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
