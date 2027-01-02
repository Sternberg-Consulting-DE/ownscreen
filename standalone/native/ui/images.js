(() => {
  const get = id => document.getElementById(id);
  const dialog = get("imageEditor"),
    canvas = get("drawing"),
    ctx = canvas.getContext("2d"),
    overlay = get("draft"),
    preview = overlay.getContext("2d"),
    tool = get("tool");
  const { invoke } = window.__TAURI__.core;
  let image,
    engine,
    draft,
    dirty = false,
    busy = false,
    past = [],
    future = [];
  const status = message => {
    get("photoStatus").textContent = message;
  };
  function controls() {
    get("photoTools").disabled = busy || !image;
    get("undoPhoto").disabled = busy || !past.length;
    get("redoPhoto").disabled = busy || !future.length;
    get("snapDelay").disabled = get("snapDirect").disabled = busy;
    get("snap").textContent = window.captureRegion?.().region ? "Capture area" : "Capture source";
    get("snap").disabled = busy || !get("source").value || dirty;
    get("importPhoto").disabled = busy || dirty;
    get("closePhoto").disabled = busy;
  }
  async function work(action) {
    if (busy) return;
    busy = true;
    controls();
    try {
      await action();
    } catch (error) {
      status(String(error));
    } finally {
      busy = false;
      controls();
    }
  }
  function clearText() {
    get("recognized").hidden = true;
    get("imageText").value = "";
  }
  function render() {
    clearText();
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    ctx.drawImage(image, 0, 0);
    for (const action of past) {
      if (["flip", "rotate", "resize", "crop"].includes(action.type)) engine.transform(action);
      else engine.drawShape(ctx, action);
    }
    overlay.width = canvas.width;
    overlay.height = canvas.height;
    get("paper").style.width =
      Math.min(canvas.width, (innerHeight * 0.52 * canvas.width) / canvas.height) + "px";
    draft = null;
    get("closePhoto").textContent = "Close";
    status(
      canvas.width +
        " × " +
        canvas.height +
        " · Use Redact to cover private details permanently in the saved copy.",
    );
    controls();
  }
  function commit(action) {
    past.push(action);
    future = [];
    dirty = true;
    render();
  }
  async function load(blob, unsaved) {
    const url = URL.createObjectURL(blob);
    try {
      const item = new Image();
      item.src = url;
      await item.decode();
      if (item.naturalWidth * item.naturalHeight > 40000000) throw Error("Image too large.");
      const { imageDrawing } = await import("./shared/image-drawing.js");
      engine = imageDrawing(canvas);
      image = item;
      past = [];
      future = [];
      dirty = unsaved;
      render();
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  get("photo").onclick = () => {
    controls();
    get("paper").hidden = true;
    status("Choose a source in Studio and capture it, or open, drop or paste an image here.");
    dialog.showModal();
  };
  const showImage = async (blob, dirty) => {
    await load(blob, dirty);
    get("paper").hidden = false;
  };
  window.imageType = name =>
    name.endsWith(".png") ? "image/png" : name.endsWith(".webp") ? "image/webp" : "image/jpeg";
  window.openLibraryImage = name =>
    work(async () => {
      dialog.showModal();
      get("paper").hidden = true;
      status("Opening image…");
      const data = await invoke("library_image", { name });
      await showImage(new Blob([data], { type: window.imageType(name) }), false);
    });
  let cancelTimer;
  get("cancelSnap").onclick = () => cancelTimer?.();
  async function countdown() {
    const cancel = get("cancelSnap");
    try {
      for (let seconds = Number(get("snapDelay").value); seconds > 0; seconds--) {
        cancel.hidden = false;
        status("Capturing in " + seconds + "…");
        const proceed = await new Promise(resolve => {
          const timer = setTimeout(() => resolve(true), 1000);
          cancelTimer = () => {
            clearTimeout(timer);
            resolve(false);
          };
        });
        if (!proceed) return false;
      }
      return true;
    } finally {
      cancel.hidden = true;
      cancelTimer = null;
    }
  }
  get("snap").onclick = () =>
    work(async () => {
      const id = get("source").value,
        cursor = get("cursor").checked;
      const area = window.captureRegion?.() || {};
      if (!(await countdown())) return status("Capture cancelled.");
      if (get("source").value !== id) return status("Source changed. Choose again.");
      status("Capturing…");
      const data = await invoke("screenshot", { id, cursor, nativePixels: true, ...area });
      if (get("snapDirect").checked) {
        const path = await invoke("save_image", data);
        return status("Saved to " + path);
      }
      await showImage(new Blob([data], { type: "image/png" }), true);
    });
  get("importPhoto").onclick = () => get("photoFile").click();
  function file(item) {
    if (!dirty && ["image/png", "image/webp", "image/jpeg"].includes(item?.type))
      work(() => showImage(item, false));
  }
  get("photoFile").onchange = event => {
    file(event.target.files[0]);
    event.target.value = "";
  };
  dialog.ondragover = event => event.preventDefault();
  dialog.ondrop = event => {
    event.preventDefault();
    file(event.dataTransfer.files[0]);
  };
  dialog.onpaste = event => {
    if (event.clipboardData.files.length) {
      event.preventDefault();
      file(event.clipboardData.files[0]);
    }
  };
  function point(event) {
    const rect = overlay.getBoundingClientRect();
    return {
      x: Math.min(
        canvas.width,
        Math.max(0, ((event.clientX - rect.left) * canvas.width) / rect.width),
      ),
      y: Math.min(
        canvas.height,
        Math.max(0, ((event.clientY - rect.top) * canvas.height) / rect.height),
      ),
    };
  }
  const textSize = document.createElement("select");
  textSize.setAttribute("aria-label", "Text size");
  textSize.add(new Option("Auto size", ""));
  for (const px of [12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 160, 192, 256]) {
    textSize.add(new Option(px + " px", String(px)));
  }
  textSize.hidden = true;
  get("caption").after(textSize);
  tool.onchange = () => {
    textSize.hidden = tool.value !== "text";
    get("caption").hidden = tool.value !== "text";
  };
  overlay.onpointerdown = event => {
    if (!image || busy || draft || event.button !== 0) return;
    const start = point(event);
    const action = {
      ...start,
      type: tool.value,
      color: get("ink").value,
      fill: get("solid").checked,
      lineWidth: Number(get("stroke").value),
      fontSize: Math.max(16, canvas.width / 42),
    };
    if (tool.value === "step")
      return commit({ ...action, number: past.filter(a => a.type === "step").length + 1 });
    if (tool.value === "text") {
      const text = get("caption").value.trim();
      if (!text) return get("caption").focus();
      return commit({ ...action, text, fontSize: Number(textSize.value) || action.fontSize });
    }
    overlay.setPointerCapture(event.pointerId);
    draft = { ...action, points: [start], pointer: event.pointerId };
  };
  overlay.onpointermove = event => {
    if (!draft || draft.pointer !== event.pointerId) return;
    const end = point(event);
    draft.endX = end.x;
    draft.endY = end.y;
    if (draft.type === "pen") draft.points.push(end);
    preview.clearRect(0, 0, canvas.width, canvas.height);
    engine.drawShape(preview, draft, true);
  };
  overlay.onpointercancel = () => {
    draft = null;
    preview.clearRect(0, 0, canvas.width, canvas.height);
  };
  overlay.onpointerup = event => {
    if (!draft || draft.pointer !== event.pointerId) return;
    overlay.onpointermove(event);
    const action = draft;
    overlay.onpointercancel();
    if (action.type === "crop") {
      const rect = engine.pixelBounds(action);
      if (rect.width >= 4 && rect.height >= 4) commit({ type: "crop", rect });
    } else commit(action);
  };
  get("undoPhoto").onclick = () => {
    future.push(past.pop());
    dirty = true;
    render();
  };
  get("redoPhoto").onclick = () => {
    past.push(future.pop());
    dirty = true;
    render();
  };
  get("rotate").onclick = () => commit({ type: "rotate", direction: 1 });
  get("flip").onclick = () => commit({ type: "flip", horizontal: true });
  get("scalePhoto").onchange = event => {
    const factor = Number(event.target.value);
    event.target.value = "1";
    const width = Math.round(canvas.width * factor),
      height = Math.round(canvas.height * factor);
    if (width < 1 || height < 1 || width * height > 40000000)
      return status("Choose a different size.");
    commit({ type: "resize", width, height });
  };
  function encode(type) {
    let output = canvas;
    if (type === "image/jpeg") {
      output = engine.temporary(canvas.width, canvas.height);
      const c = output.getContext("2d");
      c.fillStyle = "white";
      c.fillRect(0, 0, canvas.width, canvas.height);
      c.drawImage(canvas, 0, 0);
    }
    return new Promise((resolve, reject) =>
      output.toBlob(
        blob => (blob ? resolve(blob) : reject(Error("Could not encode image."))),
        type,
        0.95,
      ),
    );
  }
  get("savePhoto").onclick = () =>
    work(async () => {
      const data = await encode(get("imageFormat").value === "PNG" ? "image/png" : "image/jpeg");
      const path = await invoke("save_image", await data.arrayBuffer());
      dirty = false;
      get("closePhoto").textContent = "Close";
      status("Saved to " + path);
    });
  get("copyPhoto").onclick = () =>
    work(async () => {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": encode("image/png") })]);
      status("Copied.");
    });
  get("printPhoto").onclick = () => window.print();
  get("closePhoto").onclick = () => {
    if (dirty && get("closePhoto").textContent !== "Discard") {
      get("closePhoto").textContent = "Discard";
      status("Save a copy or choose Discard to close.");
      return;
    }
    dialog.close();
  };
  dialog.oncancel = e => {
    if (cancelTimer) {
      e.preventDefault();
      cancelTimer();
      return;
    }
    if (busy || dirty) {
      e.preventDefault();
      status("Save a copy or use Close to discard.");
    }
  };
  get("inspectPhoto").onclick = () =>
    work(async () => {
      const { inspect } = await import("./vision.js");
      await inspect(canvas);
    });
  get("readText").onclick = () =>
    work(async () => {
      clearText();
      status("Recognizing this image locally with Tesseract…");
      const bytes = await (await encode("image/png")).arrayBuffer();
      get("cancelOcr").hidden = false;
      try {
        const text = await invoke("ocr", bytes, {
          headers: { language: get("ocrLanguage").value },
        });
        get("imageText").value = text;
        get("recognized").hidden = !text;
        status(text ? "Review the recognized text." : "No text found.");
      } finally {
        get("cancelOcr").hidden = true;
      }
    });
  get("cancelOcr").onclick = () => invoke("cancel_ocr").catch(error => status(String(error)));
  get("copyText").onclick = () =>
    work(async () => {
      await navigator.clipboard.writeText(get("imageText").value);
      status("Copied.");
    });
  get("saveText").onclick = () =>
    work(async () =>
      status("Saved to " + (await invoke("save_ocr", { text: get("imageText").value }))),
    );
  dialog.onclose = () => {
    clearText();
    image = draft = null;
    past = [];
    future = [];
    dirty = false;
    canvas.width = overlay.width = 1;
    get("closePhoto").textContent = "Close";
    get("caption").value = "";
    textSize.value = "";
  };
})();
