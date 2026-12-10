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
