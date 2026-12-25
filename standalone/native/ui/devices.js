(() => {
  const get = id => document.getElementById(id);
  const invoke = window.__TAURI__.core.invoke;
  const mode = get("captureMode"),
    camera = get("deviceCamera"),
    mic = get("deviceMic");
  const screen = () => mode.value === "screen";
  const video = get("cameraView"),
    meter = get("micLevel");
  let stream,
    recorder,
    stopped,
    write,
    failure,
    context,
    input,
    analyser,
    bridge,
    frame,
    bytes = 0,
    revision = 0;
  function release() {
    revision++;
    bridge?.dispose();
    bridge = null;
    input = analyser = null;
    cancelAnimationFrame(frame);
    if (context) context.close().catch(() => {});
    context = null;
    meter.hidden = true;
    for (const track of stream?.getTracks() || []) track.stop();
    stream = null;
    video.srcObject = null;
    video.hidden = true;
    get("testDevices").textContent = "Preview devices";
  }
  function update() {
    release();
    const audio = mode.value === "audio";
    get("deviceOptions").hidden = screen();
    get("screenOptions").hidden = !screen();
    get("source").required = screen();
    get("cameraOptions").hidden = audio;
    get("includeMic").hidden = audio || screen();
    get("screenInputs").hidden = !screen();
    get("micOptions").hidden = !audio && !get("cameraMic").checked;
    window.deviceModeChanged?.();
  }
  mode.onchange = get("cameraMic").onchange = update;
  for (const input of [camera, mic, get("cancelEcho")]) input.onchange = release;
  get("mirrorCamera").onchange = () => {
    video.style.transform = get("mirrorCamera").checked ? "scaleX(-1)" : "";
  };
  async function devices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    for (const [kind, field] of [
      ["videoinput", camera],
      ["audioinput", mic],
    ]) {
      const current = field.value;
      const list = (await navigator.mediaDevices.enumerateDevices()).filter(
        d => d.kind === kind && d.deviceId && d.deviceId !== "default",
      );
      field.replaceChildren(
        new Option("System default", ""),
        ...list.map(
          (d, i) =>
            new Option(d.label || "Device " + (i + 1), d.deviceId, false, current === d.deviceId),
        ),
      );
    }
  }
  async function acquire() {
    if (stream?.getTracks().some(track => track.readyState === "ended")) release();
    if (stream) return stream;
    if (!navigator.mediaDevices?.getUserMedia)
      throw Error("Device access is unavailable in this system webview.");
    const request = ++revision;
    const preferred = field => (field.value ? { deviceId: { exact: field.value } } : {});
    const result = await navigator.mediaDevices.getUserMedia({
      audio:
        mode.value === "audio" || get("cameraMic").checked
          ? { ...preferred(mic), echoCancellation: get("cancelEcho").checked }
          : false,
      video:
        mode.value === "camera"
          ? { ...preferred(camera), height: { ideal: 1080 }, frameRate: { ideal: 30 } }
          : false,
    });
    if (request !== revision) {
      result.getTracks().forEach(t => t.stop());
      throw Error("Device selection changed.");
    }
    stream = result;
    for (const track of result.getTracks())
      track.onended = () => {
        if (stream !== result || recorder) return;
        release();
        get("status").textContent = "Device disconnected. Choose a device and preview again.";
        devices().catch(() => {});
      };
    devices().catch(() => {});
    if (stream.getVideoTracks().length) {
      video.srcObject = stream;
      video.hidden = false;
      video.play().catch(() => {});
    }
    if (stream.getAudioTracks().length && window.AudioContext) {
      context = new AudioContext();
      analyser = context.createAnalyser();
      analyser.fftSize = 512;
      input = context.createMediaStreamSource(stream);
      input.connect(analyser);
      const values = new Float32Array(analyser.fftSize);
      meter.hidden = false;
      function updateLevel() {
        analyser.getFloatTimeDomainData(values);
        let peak = 0;
        for (const value of values) peak = Math.max(peak, Math.abs(value));
        meter.value = peak;
        frame = requestAnimationFrame(updateLevel);
      }
      updateLevel();
    }
    get("testDevices").textContent = "Close preview";
    return stream;
  }
  get("testDevices").onclick = async () => {
    if (stream) return release();
    get("testDevices").disabled = true;
    try {
      await acquire();
    } catch (e) {
      release();
      get("status").textContent = String(e);
    } finally {
      get("testDevices").disabled = false;
    }
  };
  mode.addEventListener("change", () => {
    if (!screen()) devices().catch(() => {});
  });
  window.addEventListener("pagehide", () => {
    if (!recorder) release();
  });
  window.addEventListener("ownscreen-stop-preview", () => {
    if (!recorder) release();
  });
  get("muteDevice").onclick = () => {
    if (bridge) return bridge.toggleMute();
    for (const track of stream?.getAudioTracks() || []) {
      track.enabled = !track.enabled;
      get("muteDevice").textContent = track.enabled ? "Mute" : "Unmute";
    }
  };
  async function begin(ended) {
    let started = false;
    try {
      const media = await acquire();
      const audio = mode.value === "audio";
      const candidates = audio
        ? ["audio/mp4", "audio/webm;codecs=opus"]
        : ["video/mp4", "video/webm;codecs=vp8,opus", "video/webm"];
      const mimeType = candidates.find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw Error("This webview cannot encode the selected device.");
      if (context?.createMediaStreamDestination && media.getAudioTracks().length) {
        if (context.state === "suspended") await context.resume().catch(() => {});
        if (context?.state === "running" && stream === media)
          bridge = window.recoverableMic({ media, context, input, analyser });
      }
      if (stream !== media) throw Error("Device disconnected. Choose another device.");
      recorder = new MediaRecorder(bridge?.output || media, { mimeType });
      await invoke("device_begin", {
        name: get("takeName").value,
        audio,
        webm: mimeType.includes("webm"),
      });
      started = true;
      write = Promise.resolve();
      bytes = 0;
      failure = null;
      stopped = new Promise(resolve => {
        recorder.onstop = () => {
          resolve();
          ended();
        };
      });
      recorder.onerror = e => {
        failure = e.error || Error("Device recording failed");
        ended();
      };
      for (const track of recorder.stream.getTracks()) track.onended = ended;
      recorder.ondataavailable = ({ data }) => {
        if (!data.size || failure) return;
        bytes += data.size;
        if (bytes > 32 * 1024 * 1024) {
          failure = Error("Storage cannot keep up with the recording.");
          ended();
          return;
        }
        write = write
          .then(async () => {
            if (!failure) await invoke("device_append", new Uint8Array(await data.arrayBuffer()));
          })
          .catch(error => {
            failure = error;
            ended();
          })
          .finally(() => {
            bytes -= data.size;
          });
      };
      get("muteDevice").hidden = !media.getAudioTracks().length || Boolean(bridge?.lost());
      get("muteDevice").textContent = "Mute";
      recorder.start(1000);
      if (recorder.stream.getTracks().some(track => track.readyState === "ended")) ended();
    } catch (err) {
      if (started) await invoke("device_finish", { discard: true }).catch(() => {});
      recorder = null;
      release();
      throw err;
    }
  }
  async function finish(discard) {
    if (recorder.state !== "inactive") recorder.stop();
    await stopped;
    release();
    recorder = null;
    get("muteDevice").hidden = true;
    await write;
    const path = await invoke("device_finish", { discard });
    if (failure && !discard) throw Error("Recording interrupted. Partial file saved to " + path);
    return path;
  }
  window.deviceCapture = {
    screen,
    begin,
    finish,
    release,
    pause: () => recorder.pause(),
    resume: () => recorder.resume(),
  };
})();
