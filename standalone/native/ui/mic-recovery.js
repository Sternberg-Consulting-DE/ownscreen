// Hold the recorder's track set constant. Only swap the source feeding the audio graph.
window.recoverableMic = ({ media, context, input, analyser }) => {
  const get = id => document.getElementById(id);
  const dialog = get("replaceMic"),
    select = get("replacementMic"),
    connect = get("connectMic"),
    recovery = get("recoverMic"),
    mute = get("muteDevice"),
    status = get("replaceStatus");
  const destination = context.createMediaStreamDestination();
  const original = media.getAudioTracks()[0];
  const channels = original.getSettings?.().channelCount;
  if (channels === 1 && destination.channelCount !== 1) {
    // A fixed stereo destination is also valid on WebViews without adjustable channels.
    try {
      destination.channelCount = 1;
    } catch {
      /* use the system channel layout */
    }
  }
  const output = new MediaStream([
    ...media.getVideoTracks(),
    ...destination.stream.getAudioTracks(),
  ]);
  let track = original,
    muted = !track.enabled,
    revision = 0,
    disposed = false,
    pending = false;
  input.connect(destination);
  function disconnect() {
    if (disposed || !track) return;
    muted = !track.enabled;
    track.onended = null;
    track.stop();
    track = null;
    input.disconnect();
    recovery.hidden = false;
    mute.hidden = true;
    get("status").textContent =
      "Microphone disconnected. Select Mic lost to reconnect. Audio is silent.";
  }
  track.onended = disconnect;
  if (track.readyState === "ended") disconnect();
  async function refresh() {
    if (disposed || !dialog.open || pending) return;
    const token = ++revision;
    select.disabled = connect.disabled = true;
    const selected = select.value;
    select.replaceChildren(
      new Option("Choose a microphone", ""),
      new Option("System default", "default"),
    );
    status.textContent = "Checking microphones…";
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      if (token !== revision) return;
      const available = list.filter(
        d => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default",
      );
      available.forEach((d, i) =>
        select.add(new Option(d.label || "Microphone " + (i + 1), d.deviceId)),
      );
      if ([...select.options].some(o => o.value === selected)) select.value = selected;
      status.textContent = muted ? "Your microphone will stay muted." : "";
    } catch {
      if (token === revision)
        status.textContent = "Could not list microphones. You can try the system default.";
    } finally {
      if (token === revision) {
        select.disabled = false;
        connect.disabled = !select.value;
      }
    }
  }
  function cancel() {
    ++revision;
    pending = false;
    if (dialog.open) dialog.close();
    select.replaceChildren();
  }
  recovery.onclick = () => {
    if (disposed || track) return;
    dialog.showModal();
    refresh();
  };
  select.onchange = () => {
    connect.disabled = !select.value;
  };
  get("cancelMic").onclick = cancel;
  dialog.oncancel = e => {
    e.preventDefault();
    cancel();
  };
  navigator.mediaDevices.addEventListener("devicechange", refresh);
  connect.onclick = async () => {
    if (disposed || pending || !select.value || !dialog.open) return;
    const token = ++revision;
    pending = select.disabled = connect.disabled = true;
    status.textContent = "Connecting…";
    let replacement;
    try {
      replacement = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(select.value === "default" ? {} : { deviceId: { exact: select.value } }),
          echoCancellation: get("cancelEcho").checked,
        },
        video: false,
      });
      if (token !== revision) return;
      const next = replacement.getAudioTracks()[0];
      if (!next || next.readyState === "ended") throw Error("No live microphone");
      next.enabled = !muted;
      const source = context.createMediaStreamSource(replacement);
      source.connect(analyser);
      source.connect(destination);
      input = source;
      track = next;
      replacement = null;
      track.onended = disconnect;
      recovery.hidden = true;
      mute.hidden = false;
      mute.textContent = muted ? "Unmute" : "Mute";
      get("status").textContent = muted
        ? "Microphone reconnected and muted."
        : "Microphone reconnected.";
      cancel();
    } catch {
      if (token === revision)
        status.textContent =
          "Could not connect. Check device access or choose a different microphone.";
    } finally {
      replacement?.getTracks().forEach(t => t.stop());
      if (token === revision) {
        pending = select.disabled = false;
        connect.disabled = !select.value;
      }
    }
  };
  return {
    output,
    lost: () => !track,
    toggleMute() {
      if (!track) return;
      muted = !muted;
      track.enabled = !muted;
      mute.textContent = muted ? "Unmute" : "Mute";
    },
    dispose() {
      disposed = true;
      cancel();
      navigator.mediaDevices.removeEventListener("devicechange", refresh);
      if (track) {
        track.onended = null;
        track.stop();
      }
      input.disconnect();
      for (const t of destination.stream.getTracks()) {
        t.onended = null;
        t.stop();
      }
      recovery.hidden = true;
      recovery.onclick =
        dialog.oncancel =
        get("cancelMic").onclick =
        select.onchange =
        connect.onclick =
          null;
    },
  };
};
