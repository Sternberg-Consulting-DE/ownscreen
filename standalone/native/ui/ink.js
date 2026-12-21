import { imageDrawing } from "./shared/image-drawing.js";
const canvas = document.querySelector("canvas"),
  ring = document.getElementById("ring");
const ctx = canvas.getContext("2d"),
  engine = imageDrawing(canvas);
const invoke = window.__TAURI__.core.invoke;
const strokes = [];
// Bound undo history independently of recording length. Older marks remain
// visible on a single backing canvas until Clear is pressed.
let backing;
function boundHistory() {
  if (points < 64000 && strokes.length < 512) return;
  if (!backing) {
    backing = document.createElement("canvas");
    backing.width = canvas.width;
    backing.height = canvas.height;
  }
  const base = backing.getContext("2d");
  base.setTransform(backing.width / innerWidth, 0, 0, backing.height / innerHeight, 0, 0);
  while (strokes.length > 1 && (points > 32000 || strokes.length > 256)) {
    const old = strokes.shift();
    engine.drawShape(base, old);
    points -= old.points.length;
  }
}
let drawing = false,
  halo = false,
  stroke,
  pointer,
  clock,
  requesting = false,
  points = 0;
function repaint() {
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  if (backing) ctx.drawImage(backing, 0, 0, innerWidth, innerHeight);
  for (const item of strokes) engine.drawShape(ctx, item);
}
function resize() {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(innerWidth * ratio);
  canvas.height = Math.round(innerHeight * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  repaint();
}
function position(x, y) {
  ring.hidden = !halo || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight;
  if (!ring.hidden) ring.style.transform = "translate(" + x + "px," + y + "px)";
}
async function tick() {
  if (!halo || drawing || requesting) return;
  requesting = true;
  try {
    const point = await invoke("ink_cursor");
    if (halo && !drawing) position(...point);
  } catch {
    ring.hidden = true;
  } finally {
    requesting = false;
    if (halo && !drawing) clock = setTimeout(tick, 33);
  }
}
function finish() {
  if (pointer !== undefined && canvas.hasPointerCapture(pointer))
    canvas.releasePointerCapture(pointer);
  pointer = stroke = undefined;
}
function edit(action) {
  if (action !== "undo" && action !== "clear") return;
  finish();
  if (action === "clear") {
    backing = undefined;
    strokes.length = points = 0;
  } else points -= strokes.pop()?.points.length || 0;
  repaint();
}
window.applyInk = (draw, highlight, action) => {
  finish();
  drawing = draw;
  halo = highlight;
  document.body.classList.toggle("drawing", draw);
  edit(action);
  clearTimeout(clock);
  ring.hidden = true;
  if (halo && !drawing) tick();
};
canvas.onpointerdown = e => {
  if (!drawing || e.button !== 0 || !e.isPrimary || stroke) return;
  canvas.setPointerCapture(e.pointerId);
  pointer = e.pointerId;
  stroke = {
    type: "pen",
    x: e.clientX,
    y: e.clientY,
    points: [{ x: e.clientX, y: e.clientY }],
    color: "#ec3459",
    lineWidth: 5,
  };
  strokes.push(stroke);
  points++;
  boundHistory();
  engine.drawShape(ctx, stroke);
};
function move(e) {
  if (halo) position(e.clientX, e.clientY);
  if (!stroke || e.pointerId !== pointer) return;
  const last = stroke.points.at(-1);
  if (Math.hypot(e.clientX - last.x, e.clientY - last.y) < 1) return;
  const next = { x: e.clientX, y: e.clientY };
  if (stroke.points.length >= 8192) {
    stroke = { ...stroke, points: [last] };
    strokes.push(stroke);
    points++;
    boundHistory();
  }
  stroke.points.push(next);
  points++;
  // Paint only the new segment. Full replay is reserved for undo or resize.
  engine.drawShape(ctx, { ...stroke, points: [last, next] });
}
canvas.onpointermove = move;
canvas.onpointerleave = () => {
  ring.hidden = true;
};
canvas.onpointerup = e => {
  if (e.pointerId === pointer) {
    move(e);
    finish();
  }
};
canvas.onlostpointercapture = e => {
  if (e.pointerId === pointer) finish();
};
window.onresize = resize;
function pass() {
  finish();
  invoke("ink_control", { action: "pass" }).catch(() => invoke("ink_control", { action: "close" }));
}
window.onkeydown = e => {
  if (!drawing) return;
  if (e.key === "Escape") pass();
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") edit("undo");
  else if (e.key === "Delete" || e.key === "Backspace") edit("clear");
  else return;
  e.preventDefault();
};
window.oncontextmenu = e => {
  e.preventDefault();
  pass();
};
resize();
invoke("ink_control", { action: "ready" })
  .then(mode => window.applyInk(mode.draw, mode.halo))
  .catch(() => invoke("ink_control", { action: "close" }));
