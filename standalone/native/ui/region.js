(() => {
  const get = id => document.getElementById(id);
  const source = get("source");
  const preview = get("previewSource");
  const dialog = get("sourcePreview");
  const canvas = get("previewCanvas");
  const context = canvas.getContext("2d");
  const help = get("previewHelp");
  const apply = get("applyRegion");
  const full = get("fullSource");
  const fields = [...get("regionFields").querySelectorAll("input")];
  let region,
    selected,
    image,
    anchor,
    generation = 0;
  window.updatePreview = () => {
    if (source.value !== selected) {
      selected = source.value;
      region = null;
    }
    preview.disabled = !selected || selected === "portal";
    preview.textContent = region
      ? "Area · " + region.width + " × " + region.height
      : (selected || "").startsWith("display-")
        ? "Select area"
        : "Enlarge";
    window.stageChanged?.();
  };
  window.clearRegion = () => {
    region = null;
    window.updatePreview();
  };
  // One still of a source, decoded and ready to draw.
  window.sourceStill = async id => {
    const bytes = await window.__TAURI__.core.invoke("screenshot", { id, cursor: false });
    const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    const picture = new Image();
    try {
      picture.src = url;
      await picture.decode();
    } finally {
      URL.revokeObjectURL(url);
    }
    return picture;
  };
  window.captureRegion = () => (region && source.value === selected ? { region } : {});
  function read() {
    const [x, y, width, height] = fields.map(f => f.valueAsNumber);
    return { x, y, width, height, sourceWidth: canvas.width, sourceHeight: canvas.height };
  }
  function draw() {
    if (!image) return;
    const { x, y, width, height } = read();
    const w = canvas.width,
      h = canvas.height;
    context.drawImage(image, 0, 0);
    apply.disabled =
      !fields.every(f => f.validity.valid && Number.isInteger(f.valueAsNumber)) ||
      x + width > w ||
      y + height > h;
    if (apply.disabled) return;
    context.fillStyle = "rgba(0,0,0,.55)";
    context.fillRect(0, 0, w, h);
    context.drawImage(image, x, y, width, height, x, y, width, height);
    context.lineWidth = Math.max(1, (2 * w) / canvas.clientWidth);
    context.strokeStyle = "#5de4ce";
    context.strokeRect(x, y, width, height);
  }
  function set({ x, y, width, height }) {
    [x, y, width, height].forEach((value, i) => {
      fields[i].value = value;
    });
    draw();
  }
  for (const field of fields) field.oninput = draw;
  function point(e) {
    const box = canvas.getBoundingClientRect();
    const axis = (v, size, max) => Math.min(max, Math.max(0, Math.round((v * max) / size)));
    return [
      axis(e.clientX - box.left, box.width, canvas.width),
      axis(e.clientY - box.top, box.height, canvas.height),
    ];
  }
  canvas.onpointerdown = e => {
    if (apply.hidden || !e.isPrimary || e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    anchor = point(e);
  };
  canvas.onpointermove = e => {
    if (!anchor || !canvas.hasPointerCapture(e.pointerId)) return;
    const [x, y] = point(e),
      [a, b] = anchor;
    set({ x: Math.min(x, a), y: Math.min(y, b), width: Math.abs(x - a), height: Math.abs(y - b) });
  };
  canvas.onlostpointercapture = () => {
    anchor = null;
  };
  function choose(value) {
    region = value;
    window.updatePreview();
    dialog.close();
  }
  apply.onclick = () => {
    if (!apply.disabled && !apply.hidden) choose(read());
  };
  full.onclick = () => choose(null);
  get("cancelPreview").onclick = () => dialog.close();
  dialog.onclose = () => {
    generation++;
    image = null;
    anchor = null;
    canvas.width = canvas.height = 1;
  };
  preview.onclick = async () => {
    const id = source.value;
    const version = ++generation;
    canvas.hidden = apply.hidden = get("regionFields").hidden = true;
    full.disabled = true;
    help.textContent = "Capturing one preview frame…";
    dialog.showModal();
    try {
      const picture = await window.sourceStill(id);
      if (version !== generation || !dialog.open || id !== source.value) return;
      const width = picture.naturalWidth,
        height = picture.naturalHeight;
      canvas.width = width;
      canvas.height = height;
      image = picture;
      canvas.hidden = false;
      full.disabled = false;
      if (id.startsWith("display-")) {
        apply.hidden = get("regionFields").hidden = false;
        help.textContent = "Drag to select the recording area or enter exact coordinates.";
        set(
          region && region.sourceWidth === width && region.sourceHeight === height
            ? region
            : { x: 0, y: 0, width, height },
        );
      } else {
        help.textContent = "This window will be recorded in full.";
        context.drawImage(image, 0, 0);
      }
    } catch (error) {
      if (version === generation) help.textContent = String(error);
    }
  };
})();
