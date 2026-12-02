// Time ranges of a video edit, all in seconds of the original video.
// Parts shorter than this are dropped, so a cut never leaves a flicker behind.
const MIN_PART = .05;

// Sorted, overlapping or touching ranges joined, clipped to [from, to].
export function mergeRanges(ranges, from, to) {
  const sorted = (ranges || [])
    .map(range => ({ start: Math.max(from, Number(range.start)), end: Math.min(to, Number(range.end)) }))
    .filter(range => Number.isFinite(range.start) && Number.isFinite(range.end) && range.end - range.start >= MIN_PART)
    .sort((a, b) => a.start - b.start);
  const merged = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

// The parts of [start, end] that stay after the cuts, in playback order.
export function keptSegments(start, end, cuts) {
  const segments = [];
  let from = start;
  for (const cut of mergeRanges(cuts, start, end)) {
    if (cut.start - from >= MIN_PART) segments.push({ start: from, end: cut.start });
    from = cut.end;
  }
  if (end - from >= MIN_PART) segments.push({ start: from, end });
  return segments;
}

export const segmentsLength = segments => segments.reduce((sum, part) => sum + part.end - part.start, 0);

// The time in the edited copy for a time in the original, or null when it is cut.
export function outputTime(time, segments) {
  let before = 0;
  for (const part of segments) {
    if (time >= part.start && time < part.end) return before + time - part.start;
    before += part.end - part.start;
  }
  return null;
}

// The first kept time at or after a time in the original, or null after the last part.
export function nextKeptTime(time, segments) {
  for (const part of segments) {
    if (time < part.end) return Math.max(time, part.start);
  }
  return null;
}

export const inRanges = (time, ranges) => ranges.some(range => time >= range.start && time < range.end);
