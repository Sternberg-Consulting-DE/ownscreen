// Dotted backdrop of the welcome, permission and feedback pages. Near the mouse the
// dots are pulled towards it and stretch into short dashes that point at it.
export const GAP = 22;
export const RADIUS = 240;
const DOT = 1.45, PULL = 20, STRETCH = 10;

// Where a grid dot at (x, y) is drawn while the pointer is at (px, py):
// `t` is 0 outside the radius and grows to 1 at the pointer.
export function pullDot(x, y, px, py, strength = 1) {
  const dx = px - x, dy = py - y, distance = Math.hypot(dx, dy);
  if (!strength || distance >= RADIUS || !distance) return { x, y, t: 0, angle: 0, length: 0 };
  const t = (1 - distance / RADIUS) ** 2 * strength;
  const shift = Math.min(PULL * t, distance * 0.6);
  return { x: x + dx / distance * shift, y: y + dy / distance * shift, t, angle: Math.atan2(dy, dx), length: STRETCH * t };
}

// Returns `follow(x, y, source)` and `release(source)` for pointer positions
// a frame on the page reports, since its mouse events never reach the page.
// A release only counts while the last position came from that source.
export function startDotField(doc = document) {
  const view = doc.defaultView;
  if (view.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const canvas = doc.createElement("canvas");
  canvas.className = "dot-field";
  canvas.setAttribute("aria-hidden", "true");
  doc.body.prepend(canvas);
  doc.documentElement.classList.add("dot-field-on");
  const context = canvas.getContext("2d");
  let width = 0, height = 0, colors, frame = 0;
  // `strength` eases in when the pointer arrives and out when it leaves.
  const pointer = { x: -1e4, y: -1e4, targetX: -1e4, targetY: -1e4, strength: 0, target: 0 };

  const readColors = () => {
    const style = view.getComputedStyle(doc.documentElement);
    colors = { dot: style.getPropertyValue("--dot").trim(), pulled: style.getPropertyValue("--accent").trim() };
  };
  const resize = () => {
    const ratio = view.devicePixelRatio || 1;
    width = view.innerWidth; height = view.innerHeight;
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw();
  };

  function draw() {
    context.clearRect(0, 0, width, height);
    const pulled = [];
    context.fillStyle = colors.dot;
    context.beginPath();
    for (let y = GAP / 2; y < height + GAP; y += GAP) {
      for (let x = GAP / 2; x < width + GAP; x += GAP) {
        const dot = pullDot(x, y, pointer.x, pointer.y, pointer.strength);
        if (dot.t > 0.02) { pulled.push(dot); continue; }
        context.moveTo(x + DOT, y);
        context.arc(x, y, DOT, 0, Math.PI * 2);
      }
    }
    context.fill();
    context.lineCap = "round";
    context.strokeStyle = colors.pulled;
    for (const dot of pulled) {
      const half = dot.length / 2, cos = Math.cos(dot.angle) * half, sin = Math.sin(dot.angle) * half;
      context.globalAlpha = 0.35 + 0.65 * Math.min(1, dot.t * 1.6);
      context.lineWidth = DOT * 2 * (1 + dot.t * 0.4);
      context.beginPath();
      context.moveTo(dot.x - cos, dot.y - sin);
      context.lineTo(dot.x + cos + 0.01, dot.y + sin);
      context.stroke();
    }
    context.globalAlpha = 1;
  }

  function step() {
    const ease = 0.2;
    pointer.x += (pointer.targetX - pointer.x) * ease;
    pointer.y += (pointer.targetY - pointer.y) * ease;
    pointer.strength += (pointer.target - pointer.strength) * 0.12;
    const settled = Math.abs(pointer.targetX - pointer.x) < 0.3 && Math.abs(pointer.targetY - pointer.y) < 0.3 && Math.abs(pointer.target - pointer.strength) < 0.005;
    if (settled) { pointer.x = pointer.targetX; pointer.y = pointer.targetY; pointer.strength = pointer.target; }
    draw();
    frame = settled ? 0 : view.requestAnimationFrame(step);
  }
  const animate = () => { if (!frame) frame = view.requestAnimationFrame(step); };

  let owner = view;
  const follow = (x, y, source = view) => {
    owner = source;
    if (!pointer.strength) { pointer.x = x; pointer.y = y; }
    pointer.targetX = x; pointer.targetY = y; pointer.target = 1;
    animate();
  };
  const release = (source = view) => { if (source !== owner) return; pointer.target = 0; animate(); };
  view.addEventListener("pointermove", event => { if (event.pointerType === "mouse") follow(event.clientX, event.clientY); }, { passive: true });
  doc.documentElement.addEventListener("pointerleave", () => release());
  // Focus moving into a frame on the page is no reason to let go.
  view.addEventListener("blur", () => { if (!doc.hasFocus()) release(owner); });
  view.addEventListener("resize", resize);
  new view.MutationObserver(() => { readColors(); draw(); }).observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  view.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { readColors(); draw(); });
  readColors();
  resize();
  return { follow, release };
}

// Inside a frame: reports the mouse to the page around it, which draws the dots.
export function relayPointer(send, doc = document) {
  doc.defaultView.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse") send({ pointer: { x: event.clientX, y: event.clientY } });
  }, { passive: true });
  doc.documentElement.addEventListener("pointerleave", () => send({ pointer: null }));
}
