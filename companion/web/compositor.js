/* No animation timer: render only when a source video frame arrives. */
let config,
  latestCamera,
  canvas,
  context,
  running = true;
onmessage = async ({ data }) => {
  if (data.config) config = data.config;
  if (!data.readable) return;
  canvas = new OffscreenCanvas(config.width, config.height);
  context = canvas.getContext("2d", { alpha: false });
  const reader = data.readable.getReader(),
    writer = data.writable.getWriter();
  if (data.cameraReadable) {
    const cameraReader = data.cameraReadable.getReader();
    (async () => {
      while (running) {
        const { value, done } = await cameraReader.read();
        if (done) break;
        latestCamera?.close();
        latestCamera = value;
      }
    })().catch(() => {});
  }
  postMessage({ ready: true });
  let next = -Infinity,
    frames = 0;
  try {
    while (running) {
      const { value: frame, done } = await reader.read();
      if (done) break;
      try {
        if (frame.timestamp + 500 < next) continue;
        const period = 1e6 / config.fps;
        next = next === -Infinity ? frame.timestamp + period : next + period;
        if (next < frame.timestamp - period * 2)
          next = frame.timestamp + period;
        const c = config.crop || { x: 0, y: 0, w: 1, h: 1 };
        const sw = frame.displayWidth,
          sh = frame.displayHeight;
        context.drawImage(
          frame,
          c.x * sw,
          c.y * sh,
          c.w * sw,
          c.h * sh,
          0,
          0,
          canvas.width,
          canvas.height,
        );
        if (latestCamera && config.camera) {
          const p = config.camera,
            w = Math.round(canvas.width * p.size),
            h = Math.round(
              (w * latestCamera.displayHeight) / latestCamera.displayWidth,
            ),
            margin = Math.max(18, canvas.width * 0.018);
          const x = p.placement
            ? p.placement.x * (canvas.width - w)
            : p.position.includes("right")
              ? canvas.width - w - margin
              : margin;
          const y = p.placement
            ? p.placement.y * (canvas.height - h)
            : p.position.includes("bottom")
              ? canvas.height - h - margin
              : margin;
          const radius =
            p.roundness >= 50 ? Math.min(w, h) / 2 : (p.roundness * w) / 180;
          context.save();
          context.beginPath();
          context.roundRect(x, y, w, h, radius);
          context.clip();
          if (p.mirror) {
            context.translate(x + w, y);
            context.scale(-1, 1);
            context.drawImage(latestCamera, 0, 0, w, h);
          } else context.drawImage(latestCamera, x, y, w, h);
          context.restore();
        }
        const result = new VideoFrame(canvas, { timestamp: frame.timestamp });
        try {
          await writer.write(result);
          postMessage({ frames: ++frames });
        } finally {
          result.close();
        }
      } finally {
        frame.close();
      }
    }
  } catch (e) {
    postMessage({ error: "Compositor stopped" });
  } finally {
    running = false;
    latestCamera?.close();
    await writer.close().catch(() => {});
    reader.releaseLock();
  }
};
