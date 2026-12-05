import { transcriptSrt, transcriptVtt } from './transcript-core.js';

export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const number = (value, fallback = 0) => value !== '' && Number.isFinite(Number(value)) ? Number(value) : fallback;
export const fonts = [['system-ui', 'System'], ['Arial', 'Arial'], ['Georgia', 'Georgia'], ['Verdana', 'Verdana'], ['monospace', 'Monospace']];
export const effects = [['none', 'Kein Effekt'], ['fade', 'Überblenden'], ['slide', 'Hereinschieben'], ['zoom', 'Zoom'], ['type', 'Schreibmaschine']];
// Text sizes are pixels on a 1080p video and grow or shrink with the video,
// so a subtitle looks the same on a Retina recording as on a 720p copy.
export const DEFAULT_TEXT_SIZE = 44;
const REFERENCE_LINES = 1080;
const color = (value, fallback) => /^#[\da-f]{6}$/i.test(value || '') ? value : fallback;

export function textStyle(value = {}) {
  const width = clamp(number(value.width, 90), 15, 100);
  return {
    fontSize: clamp(number(value.fontSize, DEFAULT_TEXT_SIZE), 12, 160),
    font: fonts.find(([id]) => id === value.font)?.[0] || 'system-ui',
    weight: value.weight === '400' ? 400 : 700,
    color: color(value.color, '#ffffff'), box: color(value.box, '#000000'),
    highlightColor: color(value.highlightColor, '#ffe45c'),
    highlight: ['color', 'box', 'build'].includes(value.highlight) ? value.highlight : 'none',
    opacity: clamp(number(value.opacity, 78), 0, 100) / 100,
    radius: clamp(number(value.radius, 0), 0, 32), outline: Boolean(value.outline),
    width, x: clamp(number(value.x, 5), 0, 100 - width), y: clamp(number(value.y, 96), 0, 100),
    enter: effects.some(([key]) => key === value.enter) ? value.enter : 'none',
    exit: effects.some(([key]) => key === value.exit) ? value.exit : 'none',
    effectDuration: clamp(number(value.effectDuration, .5), .1, 5),
    keywords: String(value.keywords || '').toLocaleLowerCase().split(',').map(word => word.trim()).filter(Boolean)
  };
}

// Convert source transcript segments to timed caption pages on the edited copy.
export function captionCues(segments, kept, wordsPerLine = 7, lines = 2) {
  const count = wordsPerLine * lines;
  let offset = 0, first = 0;
  const result = [];
  for (const part of kept) {
    const rate = part.rate || 1;
    while (first < segments.length && segments[first].end <= part.start) first++;
    for (let index = first; index < segments.length && segments[index].start < part.end; index++) {
      const cue = segments[index], words = cue.text.trim().split(/\s+/).filter(Boolean);
      if (!words.length || cue.end <= part.start || cue.end <= cue.start) continue;
      const timed = words.map((word, position) => {
        const step = (cue.end - cue.start) / words.length;
        return { word, start: cue.start + step * position, end: cue.start + step * (position + 1) };
      }).filter(word => word.start < part.end && word.end > part.start);
      for (let page = 0; page < timed.length; page += count) {
        const chunk = timed.slice(page, page + count).map(word => ({
          word: word.word,
          start: offset + (Math.max(word.start, part.start) - part.start) / rate,
          end: offset + (Math.min(word.end, part.end) - part.start) / rate
        }));
        result.push({ start: chunk[0].start, end: chunk.at(-1).end, text: chunk.map(item => item.word).join(' '), words: chunk, wordsPerLine });
      }
    }
    offset += (part.end - part.start) / rate;
  }
  return result.sort((a, b) => a.start - b.start);
}

export function subtitleFile(cues, format) {
  return (format === 'srt' ? transcriptSrt : transcriptVtt)({ segments: cues });
}

export function drawText(context, item, time) {
  const { width, height } = context.canvas;
  if (!item.text || time < item.start || time >= item.end) return;
  const style = item.style;
  const limit = width * style.width / 100;
  const size = Math.min(style.fontSize * Math.min(width, height) / REFERENCE_LINES, height / 4), padding = Math.min(size * .35, limit / 5), lineHeight = size * 1.25;
  const progressIn = clamp((time - item.start) / style.effectDuration, 0, 1);
  const progressOut = clamp((item.end - time) / style.effectDuration, 0, 1);
  const applied = [[style.enter, progressIn], [style.exit, progressOut]];
  context.save();
  context.font = ` ${style.weight} ${size}px ${style.font},sans-serif`.trim();
  context.textBaseline = 'middle';
  const rows = [];
  const source = item.words ? [item.words] : item.text.split('\n').map(line => line.split(/\s+/).map(word => ({ word })));
  for (const paragraph of source) {
    let row = [], used = 0;
    for (const word of paragraph) {
      const measured = Math.min(limit - padding * 2, context.measureText(word.word).width);
      if (row.length && (used + measured > limit - padding * 2 || row.length >= (item.wordsPerLine || Infinity))) {
        rows.push(row); row = []; used = 0;
      }
      row.push({ ...word, measured }); used += measured + size * .25;
    }
    rows.push(row);
  }
  const shown = rows.slice(0, Math.max(1, Math.floor((height - padding * 2) / lineHeight)));
  const rowWidth = row => row.reduce((sum, word) => sum + word.measured, 0) + Math.max(0, row.length - 1) * size * .25;
  // The box hugs the longest line and stays centred in the subtitle area.
  const boxWidth = Math.min(limit, Math.max(...shown.map(rowWidth)) + padding * 2);
  const boxHeight = shown.length * lineHeight + padding * 2, x = width * style.x / 100;
  const y = clamp(height * style.y / 100 - boxHeight / 2, 0, Math.max(0, height - boxHeight));
  for (const [effect, fraction] of applied) {
    if (effect === 'fade') context.globalAlpha *= fraction;
    if (effect === 'slide') context.translate(0, (1 - fraction) * size * 2);
    if (effect === 'zoom') {
      const scale = .75 + .25 * fraction;
      context.translate(x + limit / 2, y + boxHeight / 2); context.scale(scale, scale);
      context.translate(-x - limit / 2, -y - boxHeight / 2);
    }
  }
  let characters = Math.ceil(item.text.length * Math.min(...applied.map(([effect, fraction]) => effect === 'type' ? fraction : 1)));
  context.fillStyle = style.box + Math.round(style.opacity * 255).toString(16).padStart(2, '0');
  context.beginPath(); context.roundRect(x + (limit - boxWidth) / 2, y, boxWidth, boxHeight, style.radius); context.fill();
  for (const [index, row] of shown.entries()) {
    const gap = size * .25, baseline = y + padding + (index + .5) * lineHeight;
    let left = x + (limit - rowWidth(row)) / 2;
    for (const word of row) {
      const active = time >= word.start && time < word.end;
      const keyword = style.keywords.includes(word.word.toLocaleLowerCase().replace(/^\p{P}+|\p{P}+$/gu, ''));
      const rendered = word.word.slice(0, Math.max(0, characters));
      characters -= word.word.length + 1;
      if (rendered && !(style.highlight === 'build' && time < word.start)) {
        if (active && style.highlight === 'box') {
          context.fillStyle = style.highlightColor;
          context.fillRect(left - gap / 4, baseline - size * .55, word.measured + gap / 2, size * 1.1);
        }
        if (style.outline) {
          context.strokeStyle = '#000'; context.lineWidth = Math.max(2, size / 12); context.lineJoin = 'round';
          context.strokeText(rendered, left, baseline, word.measured || 1);
        }
        context.fillStyle = active && style.highlight === 'box' ? '#101010' : keyword || (active && style.highlight === 'color') ? style.highlightColor : style.color;
        context.fillText(rendered, left, baseline, word.measured || 1);
      }
      left += word.measured + gap;
    }
  }
  context.restore();
}
