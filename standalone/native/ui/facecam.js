(() => {
  const get = id => document.getElementById(id);
  const invoke = window.__TAURI__.core.invoke;
  const panel = get("facePanel"),
    enabled = get("faceEnabled"),
    device = get("faceDevice");
  const stage = get("faceStage"),
    bubble = get("faceBubble"),
    video = get("faceView");
  const preview = get("facePreview"),
    notice = get("faceNotice");
  const fields = ["faceX", "faceY", "faceSize", "faceRadius", "faceMirror"].map(get);
  const placement = () => ({
    x: Number(get("faceX").value),
    y: Number(get("faceY").value),
    size: Number(get("faceSize").value),
    radius: Number(get("faceRadius").value),
    mirror: get("faceMirror").checked,
  });
  let media,
    clip,
    phase = "idle",
    revision = 0,
    queue = Promise.resolve(),
    cancelPending;
  function invalidate() {
    revision++;
    cancelPending?.();
    cancelPending = null;
    return revision;
  }
  function indicator() {
    get("faceState").textContent = enabled.checked ? (clip ? "On" : "Enabled") : "";
    // The circle shows on the stage while you set it up, never over a running recording.
    stage.hidden =
      !["idle", "counting"].includes(phase) || panel.hidden || !(panel.open || enabled.checked);
    draw();
  }
  function draw() {
    const p = placement();
    bubble.style.width = (Math.min(stage.clientWidth, stage.clientHeight) * p.size) / 100 + "px";
    bubble.style.left = p.x + "%";
    bubble.style.top = p.y + "%";
    bubble.style.transform = "translate(-" + p.x + "%,-" + p.y + "%)";
    bubble.style.borderRadius = p.radius + "%";
    video.style.transform = p.mirror ? "scaleX(-1)" : "";
    get("faceScale").textContent = p.size + "%";
    get("faceCurve").textContent = p.radius + "%";
  }
  for (const field of fields) {
    const stored = localStorage.getItem("record." + field.id);
    if (stored !== null) {
      if (field.type === "checkbox") field.checked = stored === "true";
      else if (Number.isFinite(Number(stored))) field.value = stored;
    }
    field.oninput = draw;
    field.onchange = () => {
      localStorage.setItem(
        "record." + field.id,
        field.type === "checkbox" ? String(field.checked) : field.value,
      );
      draw();
      if (phase === "live" && enabled.checked) change(false);
    };
  }
  new ResizeObserver(draw).observe(stage);
  function move(e) {
    if (!stage.hasPointerCapture(e.pointerId)) return;
    const r = stage.getBoundingClientRect(),
      half = bubble.offsetWidth / 2;
    get("faceX").value = Math.round(((e.clientX - r.left - half) * 100) / (r.width - 2 * half));
    get("faceY").value = Math.round(((e.clientY - r.top - half) * 100) / (r.height - 2 * half));
    draw();
  }
  stage.onpointerdown = e => {
    stage.setPointerCapture(e.pointerId);
    move(e);
  };
  stage.onpointermove = move;
  stage.onlostpointercapture = () => {
    localStorage.setItem("record.faceY", get("faceY").value);
    get("faceX").onchange();
  };
  async function list() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const cameras = (await navigator.mediaDevices.enumerateDevices()).filter(
      d => d.kind === "videoinput" && d.deviceId && d.deviceId !== "default",
    );
    const current = device.value;
    device.replaceChildren(
      new Option("System default", ""),
      ...cameras.map(
        (d, i) =>
          new Option(d.label || "Camera " + (i + 1), d.deviceId, false, d.deviceId === current),
      ),
    );
  }
  function release() {
    for (const track of media?.getTracks() || []) track.stop();
    media = null;
    video.srcObject = null;
    video.hidden = true;
    preview.textContent = "Preview camera";
  }
  function report(error) {
    notice.textContent = "Camera overlay · " + String(error);
    notice.hidden = false;
    enabled.checked = false;
    indicator();
    release();
  }
  async function acquire() {
    if (media) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
      throw Error("Camera recording is unavailable in this webview.");
    if (cancelPending) invalidate();
    const token = revision;
    const cancelled = new Promise(resolve => {
      cancelPending = () => resolve(null);
    });
    const request = navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...(device.value ? { deviceId: { exact: device.value } } : {}),
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 24, max: 30 },
      },
    });
    // A permission prompt may remain unanswered when Stop is pressed.
    const result = await Promise.race([request, cancelled]);
    if (!result || token !== revision) {
      request.then(
        stale => stale.getTracks().forEach(t => t.stop()),
        () => {},
      );
      return;
    }
    cancelPending = null;
    media = result;
    for (const track of media.getTracks())
      track.onended = () => {
        if (media !== result) return;
        enabled.checked = false;
        change(true);
        report("Camera disconnected. Choose another camera to continue.");
      };
    video.srcObject = result;
    video.hidden = false;
    video.play().catch(() => {});
    preview.textContent = "Close preview";
    list().catch(() => {});
  }
  async function begin() {
    if (!media || clip) return;
    const mimeType = ["video/mp4", "video/webm;codecs=vp8", "video/webm"].find(m =>
      MediaRecorder.isTypeSupported(m),
    );
    if (!mimeType) throw Error("No camera encoder available.");
    const recorder = new MediaRecorder(media, { mimeType, videoBitsPerSecond: 1200000 });
    const item = { recorder, write: Promise.resolve(), bytes: 0 };
    item.stopped = new Promise(resolve => {
      recorder.onstop = resolve;
    });
    const fail = error => {
      if (item.error) return;
      item.error = error;
      if (clip === item) {
        report(error);
        change(true);
      }
    };
    recorder.onerror = e => fail(e.error || "Encoding failed.");
    recorder.ondataavailable = ({ data }) => {
      if (!data.size || item.error) return;
      item.bytes += data.size;
      if (item.bytes > 32 * 1024 * 1024) return fail("Storage cannot keep up.");
      item.write = item.write
        .then(async () => {
          if (!item.error) await invoke("face_append", new Uint8Array(await data.arrayBuffer()));
        })
        .catch(fail)
        .finally(() => {
          item.bytes -= data.size;
        });
    };
    await invoke("face_begin", { webm: mimeType.includes("webm"), placement: placement() });
    try {
      recorder.start(1000);
      clip = item;
      indicator();
      notice.hidden = true;
    } catch (error) {
      await invoke("face_end", { discard: true });
      throw error;
    }
  }
  async function end(discard) {
    const item = clip;
    if (!item) return;
    clip = null;
    if (item.recorder.state !== "inactive") item.recorder.stop();
    await item.stopped;
    await item.write;
    await invoke("face_end", { discard: discard || Boolean(item.error) });
    if (item.error && !discard) throw item.error;
  }
  // Serialize changes so a final camera chunk never lands in a later clip.
  function schedule(action) {
    queue = queue.then(action).catch(report);
    return queue;
  }
  function change(reopen) {
    const token = invalidate();
    return schedule(async () => {
      await end(false);
      if (reopen || !enabled.checked) release();
      if (token !== revision || phase !== "live" || !enabled.checked) return;
      await acquire();
      if (media && phase === "live" && enabled.checked) await begin();
    });
  }
  enabled.onchange = () => {
    indicator();
    if (phase === "live") change(true);
    else if (!enabled.checked) {
      invalidate();
      release();
    }
  };
  device.onchange = () => change(true);
  preview.onclick = async () => {
    if (media) {
      invalidate();
      release();
      return;
    }
    preview.disabled = true;
    notice.hidden = true;
    try {
      await acquire();
    } catch (error) {
      report(error);
    } finally {
      preview.disabled = phase !== "idle";
    }
  };
  panel.ontoggle = () => {
    if (panel.open) {
      list().catch(() => {});
    } else if (phase === "idle") {
      invalidate();
      release();
    }
    indicator();
  };
  function reset() {
    if (phase !== "idle") return;
    invalidate();
    enabled.checked = false;
    indicator();
    release();
  }
  get("captureMode").addEventListener("change", reset);
  window.addEventListener("ownscreen-meeting-armed", reset);
  window.addEventListener("ownscreen-stop-preview", reset);
  window.addEventListener("pagehide", () => {
    invalidate();
    release();
  });
  window.facecam = {
    phase(next) {
      phase = next;
      panel.hidden = get("faceToggle").hidden = get("captureMode").value !== "screen";
      get("faceControls").disabled = enabled.disabled = !["idle", "live", "paused"].includes(next);
      preview.hidden = next !== "idle";
      if (next === "idle") preview.disabled = false;
      indicator();
    },
    async prepare() {
      invalidate();
      notice.hidden = true;
      await queue;
      if (enabled.checked) await acquire();
      else {
        invalidate();
        release();
      }
    },
    start() {
      if (enabled.checked) return schedule(begin);
    },
    cancel() {
      invalidate();
      release();
    },
    async stop(discard, final) {
      invalidate();
      await schedule(() => end(discard));
      release();
      if (final) enabled.checked = false;
      indicator();
    },
  };
})();
