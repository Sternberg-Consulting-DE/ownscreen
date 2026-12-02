import { clamp } from './video-text.js';
import { sourceTime } from './video-audio.js';

export function trackedPosition(points, time) {
  if (!points?.length) return null;
  const index = points.findIndex(item => item.time >= time);
  if (index <= 0) return index < 0 ? points.at(-1) : points[0];
  const before = points[index - 1], after = points[index];
  const fraction = (time - before.time) / (after.time - before.time);
  return { x: before.x + (after.x - before.x) * fraction, y: before.y + (after.y - before.y) * fraction };
}

function awaitMedia(video, event, signal) {
  return new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer);
      video.removeEventListener(event, done); video.removeEventListener('error', fail);
      signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve();
    };
    const done = () => finish(), fail = () => finish(new Error('Videobild konnte nicht gelesen werden.'));
    const abort = () => finish(signal.reason);
    const timer = setTimeout(fail, 5000);
    video.addEventListener(event, done, { once: true }); video.addEventListener('error', fail, { once: true });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

// Match a small luminance template around the previous position. Reject weak
// matches and flat regions so the user can choose a better starting patch.
export function findPatch(frame, width, height, patch, x, y, search) {
  const candidates = [];
  for (let top = Math.max(0, y - search); top <= Math.min(height - patch.height, y + search); top++) {
    for (let left = Math.max(0, x - search); left <= Math.min(width - patch.width, x + search); left++) {
      let error = 0;
      for (const point of patch.samples) error += Math.abs(frame[(top + point.y) * width + left + point.x] - point.value);
      candidates.push({ x: left, y: top, error: error / patch.samples.length });
    }
  }
  candidates.sort((a, b) => a.error - b.error || (Math.abs(a.x - x) + Math.abs(a.y - y)) - (Math.abs(b.x - x) + Math.abs(b.y - y)));
  const best = candidates[0];
  if (!best || best.error > 28) return null;
  const alternate = candidates.find(candidate => Math.abs(candidate.x - best.x) + Math.abs(candidate.y - best.y) > 5);
  return alternate && alternate.error - best.error < 2 ? null : best;
}

export async function trackBlur({ url, area, shape, plan, signal, progress }) {
  if (shape.end - shape.start > 20) throw new Error('Wähle für die Bewegungsverfolgung höchstens 20 Sekunden.');
  const video = document.createElement('video');
  video.src = url; video.preload = 'auto'; video.muted = true;
  try {
    if (video.readyState < 2) await awaitMedia(video, 'loadeddata', signal);
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d', { willReadFrequently: true });
    const scale = 192 / Math.max(area.width, area.height);
    const width = canvas.width = Math.max(1, Math.round(area.width * scale));
    const height = canvas.height = Math.max(1, Math.round(area.height * scale));
    let x = Math.round(shape.x * width / 100), y = Math.round(shape.y * height / 100), patch;
    const patchWidth = Math.min(width - x, Math.round(shape.width * width / 100));
    const patchHeight = Math.min(height - y, Math.round(shape.height * height / 100));
    if (Math.min(patchWidth, patchHeight) < 8) throw new Error('Wähle einen größeren Bereich zum Verfolgen.');
    const points = [], steps = Math.max(1, Math.ceil((shape.end - shape.start) * 8));
    for (let index = 0; index <= steps; index++) {
      signal.throwIfAborted();
      const time = Math.min(shape.end - .001, shape.start + (shape.end - shape.start) * index / steps);
      const at = sourceTime(time, plan);
      if (Math.abs(video.currentTime - at) > .001) { const seek = awaitMedia(video, 'seeked', signal); video.currentTime = at; await seek; }
      context.drawImage(video, area.x, area.y, area.width, area.height, 0, 0, width, height);
      const pixels = context.getImageData(0, 0, width, height).data;
      const frame = new Uint8Array(width * height);
      for (let pixel = 0; pixel < frame.length; pixel++) {
        const p = pixel * 4;
        frame[pixel] = (77 * pixels[p] + 150 * pixels[p + 1] + 29 * pixels[p + 2]) >> 8;
      }
      if (!patch) {
        const samples = [], stride = Math.max(2, Math.floor(Math.min(patchWidth, patchHeight) / 8));
        for (let row = 1; row < patchHeight; row += stride)
          for (let col = 1; col < patchWidth; col += stride) samples.push({ x: col, y: row, value: frame[(y + row) * width + x + col] });
        const values = samples.map(point => point.value);
        if (Math.max(...values) - Math.min(...values) < 24) throw new Error('Wähle einen Bereich mit gut sichtbaren Konturen.');
        patch = { width: patchWidth, height: patchHeight, samples };
      } else {
        const match = findPatch(frame, width, height, patch, x, y, 10);
        if (!match) throw new Error(`Bereich bei ${time.toFixed(1)} s verloren. Wähle einen kürzeren Abschnitt oder einen deutlicheren Bereich.`);
        ({ x, y } = match);
      }
      points.push({ time, x: clamp(x / width * 100, 0, 100 - shape.width), y: clamp(y / height * 100, 0, 100 - shape.height) });
      progress(index / steps);
    }
    return points;
  } finally {
    video.removeAttribute('src'); video.load();
  }
}
