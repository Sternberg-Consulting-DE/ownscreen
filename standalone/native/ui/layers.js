import { drawText, textStyle } from "./shared/video-text.js";
import { imageDrawing } from "./shared/image-drawing.js";

function draw(canvas, item, time) {
  if (item.path && time !== undefined) item = { ...item, ...item.position(item.path, time) };
  const ctx = canvas.getContext("2d");
  if (item.type === "text") {
    drawText(ctx, { ...item, style: textStyle(item) }, item.start);
    return;
  }
  const sx = canvas.width / 100,
    sy = canvas.height / 100;
  if (item.type === "cover") {
    ctx.fillStyle = item.color;
    ctx.fillRect(item.x * sx, item.y * sy, item.width * sx, item.height * sy);
    return;
  }
  imageDrawing(canvas).drawShape(ctx, {
    type: item.type,
    color: item.color,
    lineWidth: Math.max(2, canvas.height / 220),
    x: item.x * sx,
    y: item.y * sy,
    endX: (item.x + item.width) * sx,
    endY: (item.y + item.height) * sy,
  });
}

function png(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob || blob.size > 3000000) return reject(Error("Overlay too large to encode."));
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.readAsDataURL(blob);
    }, "image/png");
  });
}

export function createLayers(player) {
  const get = id => document.getElementById(id);
  const fields = get("layerFields").elements,
    list = get("layerList"),
    overlay = get("videoOverlay");
  const follow = get("followMotion"),
    abort = get("stopMotion"),
    panel = get("layerFields");
  let job;
  abort.onclick = () => job?.abort();
  const items = [],
    message = get("layerMessage"),
    apply = get("layerApply"),
    cancel = get("layerCancel");
  const { videoWidth: width, videoHeight: height, duration } = player;
  const limit = Math.min(12, Math.floor(36000000 / (width * height)));
  let editing = null,
    visible = "",
    frame;
  function paint(time) {
    let mask = 0;
    for (let i = 0; i < items.length; i++) {
      if (time >= items[i].start && time < items[i].end) mask |= 1 << i;
    }
    if (mask === visible && !items.some((item, i) => item.path && mask & (1 << i))) return;
    visible = mask;
    overlay.hidden = !mask;
    if (!mask) return;
    if (overlay.width !== width || overlay.height !== height) {
      overlay.width = width;
      overlay.height = height;
    }
    overlay.getContext("2d").clearRect(0, 0, width, height);
    items.forEach((item, i) => {
      if (mask & (1 << i)) draw(overlay, item, time);
    });
  }
  const refresh = () => paint(player.currentTime);
  function watch() {
    if (!items.length || player.paused || frame !== undefined || !player.requestVideoFrameCallback)
      return;
    frame = player.requestVideoFrameCallback((_, data) => {
      frame = undefined;
      paint(data.mediaTime);
      watch();
    });
  }
  function stop() {
    if (frame !== undefined) player.cancelVideoFrameCallback(frame);
    frame = undefined;
    refresh();
  }
  const events = {
    play: watch,
    pause: stop,
    seeked: refresh,
    timeupdate: () => {
      if (frame === undefined) refresh();
    },
  };
  for (const [event, fn] of Object.entries(events)) player.addEventListener(event, fn);
  function typeChanged() {
    const text = fields.type.value === "text";
    for (const key of ["fontSize", "text", "height"]) {
      const field = fields[key];
      field.parentElement.hidden = field.disabled = key === "height" ? text : !text;
    }
    get("motionOptions").hidden = text;
    if (text) follow.checked = false;
    fields.width.min = text ? 15 : 1;
  }
  function startHere() {
    const start = Math.min(Math.floor(player.currentTime * 100) / 100, Math.max(0, duration - 0.1));
    fields.start.value = start;
    fields.end.value = Math.min(duration, Number((start + 3).toFixed(2)));
  }
  function reset() {
    editing = null;
    follow.checked = false;
    for (const field of fields) {
      if (field.tagName === "SELECT") field.selectedIndex = 0;
      else if (field.defaultValue !== undefined) field.value = field.defaultValue;
    }
    cancel.hidden = true;
    apply.textContent = "Add overlay";
    message.textContent = "";
    startHere();
    typeChanged();
  }
  function render() {
    list.replaceChildren();
    for (const item of items) {
      const row = document.createElement("div"),
        title = document.createElement("span");
      row.className = "row";
      title.textContent =
        item.start.toFixed(2) +
        "–" +
        item.end.toFixed(2) +
        " s · " +
        (item.type === "text" ? item.text.slice(0, 55) : item.type) +
        (item.path ? " · tracked" : "");
      row.append(title);
      function button(label, action) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.onclick = action;
        row.append(button);
      }
      button("Edit", () => {
        editing = item;
        for (const [key, value] of Object.entries(item)) if (fields[key]) fields[key].value = value;
        follow.checked = !!item.path;
        typeChanged();
        message.textContent = "";
        cancel.hidden = false;
        apply.textContent = "Update overlay";
        player.pause();
        player.currentTime = item.start;
      });
      button("Remove", () => {
        items.splice(items.indexOf(item), 1);
        if (editing === item) reset();
        render();
      });
      list.append(row);
    }
    visible = null;
    refresh();
    if (items.length) watch();
    else stop();
  }
  fields.type.onchange = typeChanged;
  get("layerNow").onclick = startHere;
  cancel.onclick = reset;
  apply.onclick = async () => {
    for (const field of fields) if (!field.reportValidity()) return;
    const item = {};
    for (const field of fields)
      if (field.name)
        item[field.name] = field.type === "number" ? field.valueAsNumber : field.value;
    const fail = text => {
      message.textContent = text;
    };
    if (!editing && (items.length >= limit || width > 8192 || height > 8192))
      return fail("Overlay limit reached for this resolution.");
    if (item.type === "text" && !item.text.trim()) return fail("Enter some text.");
    if (item.start + 0.01 > item.end || item.end > duration)
      return fail("Choose a time range inside the recording.");
    if (item.x + item.width > 100 || (item.type !== "text" && item.y + item.height > 100))
      return fail("Keep the overlay inside the picture.");
    if (follow.checked && item.type !== "text") {
      if (item.end - item.start > 20) return fail("Choose at most 20 seconds to track.");
      const controller = new AbortController();
      job = controller;
      player.pause();
      panel.disabled = true;
      abort.hidden = false;
      fail("Tracking…");
      try {
        const { trackBlur, trackedPosition } = await import("./shared/video-motion.js");
        const { signal } = controller;
        signal.throwIfAborted();
        item.path = await trackBlur({
          url: player.currentSrc || player.src,
          area: { x: 0, y: 0, width, height },
          shape: item,
          plan: [{ start: 0, end: duration, offset: 0, rate: 1 }],
          signal,
          progress: value => {
            if (job === controller) fail("Tracking " + Math.round(value * 100) + "%");
          },
        });
        signal.throwIfAborted();
        item.path.at(-1).time = item.end;
        item.position = trackedPosition;
      } catch (error) {
        if (job === controller)
          fail(
            controller.signal.aborted
              ? "Tracking cancelled."
              : "Tracking failed. Try a larger area with distinct edges or a shorter clip.",
          );
        return;
      } finally {
        if (job === controller) {
          job = null;
          panel.disabled = false;
          abort.hidden = true;
        }
      }
    }
    if (editing) items[items.indexOf(editing)] = item;
    else items.push(item);
    player.pause();
    player.currentTime = item.start;
    reset();
    render();
  };
  reset();
  return {
    tracking: () => !!job,
    count: () => items.length,
    async encode() {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const layers = [];
      try {
        for (const item of items) {
          canvas.getContext("2d").clearRect(0, 0, width, height);
          draw(canvas, item);
          const motion = item.path?.map(({ time, x, y }) => ({
            time,
            x: x - item.x,
            y: y - item.y,
          }));
          layers.push({ start: item.start, end: item.end, png: await png(canvas), motion });
        }
        return layers;
      } finally {
        canvas.width = canvas.height = 0;
      }
    },
    dispose() {
      if (job) {
        job.abort();
        job = null;
        panel.disabled = false;
      }
      abort.hidden = true;
      abort.onclick = null;
      for (const [event, fn] of Object.entries(events)) player.removeEventListener(event, fn);
      items.length = 0;
      stop();
      list.replaceChildren();
      overlay.hidden = true;
      overlay.width = overlay.height = 0;
      apply.onclick = cancel.onclick = get("layerNow").onclick = fields.type.onchange = null;
      reset();
    },
  };
}
