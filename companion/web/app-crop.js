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
