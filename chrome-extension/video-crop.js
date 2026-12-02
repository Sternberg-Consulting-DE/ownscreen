// Crop frames for videos, in pixels of the original video.
// Encoders want even sizes. The editor keeps a crop at MIN_CROP pixels or more,
// unless the video itself is smaller.
export const MIN_CROP = 32;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const even = value => Math.round(value / 2) * 2;
const evenDown = value => Math.floor(value / 2) * 2;

// The crop inside the video, or null when it covers the whole video.
export function normalizeCrop(crop, size) {
  if (!crop) return null;
  const maxWidth = evenDown(size.width), maxHeight = evenDown(size.height);
  // The editor keeps crops at MIN_CROP or more; here only encoder limits apply.
  const width = clamp(even(Number(crop.width) || 0), 2, maxWidth), height = clamp(even(Number(crop.height) || 0), 2, maxHeight);
  const x = clamp(evenDown(Number(crop.x) || 0), 0, evenDown(size.width - width)), y = clamp(evenDown(Number(crop.y) || 0), 0, evenDown(size.height - height));
  if (x === 0 && y === 0 && width >= maxWidth && height >= maxHeight) return null;
  return { x, y, width, height };
}

// The largest centred crop with this width-to-height ratio.
export function fitRatio(ratio, size) {
  let width = size.width, height = width / ratio;
  if (height > size.height) { height = size.height; width = height * ratio; }
  width = clamp(even(width), 2, evenDown(size.width)); height = clamp(even(height), 2, evenDown(size.height));
  return { x: evenDown((size.width - width) / 2), y: evenDown((size.height - height) / 2), width, height };
}

// The part of a frame inside black bars: rows and columns at the edges whose
// average brightness is below DARK are left out. A frame that is dark
// everywhere has no picture to find: null.
const DARK = 24;
export function contentBox({ data, width, height }) {
  const brightness = (x, y) => { const i = (y * width + x) * 4; return .2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2]; };
  const row = y => { let sum = 0; for (let x = 0; x < width; x++) sum += brightness(x, y); return sum / width; };
  const column = (x, top, bottom) => { let sum = 0; for (let y = top; y <= bottom; y++) sum += brightness(x, y); return sum / (bottom - top + 1); };
  let top = 0, bottom = height - 1;
  while (top < height && row(top) < DARK) top++;
  if (top === height) return null;
  while (bottom > top && row(bottom) < DARK) bottom--;
  let left = 0, right = width - 1;
  while (left < right && column(left, top, bottom) < DARK) left++;
  while (right > left && column(right, top, bottom) < DARK) right--;
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

// Where a video's picture sits inside its element with object-fit: contain.
export function containBox(boxWidth, boxHeight, videoWidth, videoHeight) {
  const scale = Math.min(boxWidth / videoWidth, boxHeight / videoHeight), width = videoWidth * scale, height = videoHeight * scale;
  return { left: (boxWidth - width) / 2, top: (boxHeight - height) / 2, width, height };
}
