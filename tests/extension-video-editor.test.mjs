import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeVideoEdit, outputSize } from '../chrome-extension/video-editor.js';
import { containBox, contentBox, fitRatio, normalizeCrop } from '../chrome-extension/video-crop.js';
import { outputTime, nextKeptTime } from '../chrome-extension/video-timeline.js';

test('video edits reject reversed or empty trims before recording an export', () => {
  assert.throws(() => normalizeVideoEdit({ start: 3, end: 2 }, 4), /Ausschnitt/);
  assert.throws(() => normalizeVideoEdit({ start: 1, end: 1.01 }, 4), /Ausschnitt/);
  assert.throws(() => normalizeVideoEdit({ start: 0, end: 2 }, Infinity), /Videodauer/);
});
test('caption and privacy intervals stay inside the trimmed output timeline', () => {
  const edit = normalizeVideoEdit({ start: .5, end: 2.5, caption: { text: 'Caption', start: -.5, end: 10 }, shapes: [{ type: 'redact', start: .3, end: 10, x: -2, y: 105, width: 130, height: 20 }] }, 4);
  assert.equal(edit.duration, 2); assert.equal(edit.caption.start, 0); assert.equal(edit.caption.end, 2);
  assert.equal(edit.shapes[0].start, .3); assert.equal(edit.shapes[0].end, 2); assert.equal(edit.shapes[0].x, 0); assert.equal(edit.shapes[0].y, 99); assert.equal(edit.shapes[0].width, 100);
  assert.throws(() => normalizeVideoEdit({ start: 0, end: 2, shapes: [{ type: 'redact', start: 1.9, end: .2 }] }, 4), /Endzeit/);
});
test('cuts in the middle leave the kept parts in order and shorten the copy', () => {
  const edit = normalizeVideoEdit({ start: .5, end: 3.5, cuts: [{ start: 2, end: 2.5 }, { start: 1, end: 1.5 }] }, 4);
  assert.deepEqual(edit.segments, [{ start: .5, end: 1 }, { start: 1.5, end: 2 }, { start: 2.5, end: 3.5 }]);
  assert.equal(edit.duration, 2);
});
test('overlapping cuts merge, and cuts outside the trimmed part are ignored', () => {
  const edit = normalizeVideoEdit({ start: 1, end: 3, cuts: [{ start: 0, end: 1.2 }, { start: 1.8, end: 2.2 }, { start: 2.1, end: 2.4 }, { start: 3.5, end: 4 }] }, 4);
  assert.deepEqual(edit.segments, [{ start: 1.2, end: 1.8 }, { start: 2.4, end: 3 }]);
  assert.ok(Math.abs(edit.duration - 1.2) < 1e-9);
});
test('cutting away the whole clip is rejected', () => {
  assert.throws(() => normalizeVideoEdit({ start: 1, end: 2, cuts: [{ start: .5, end: 2.5 }] }, 4), /Ausschnitt/);
});
test('muted parts stay inside the trimmed source and merge', () => {
  const edit = normalizeVideoEdit({ start: 1, end: 3, mutes: [{ start: .5, end: 1.5 }, { start: 1.4, end: 1.9 }, { start: 2.5, end: 9 }] }, 4);
  assert.deepEqual(edit.mutes, [{ start: 1, end: 1.9 }, { start: 2.5, end: 3 }]);
});
test('source times map onto the shortened output timeline', () => {
  const segments = [{ start: .5, end: 1 }, { start: 1.5, end: 2 }];
  assert.equal(outputTime(.75, segments), .25);
  assert.equal(outputTime(1.75, segments), .75);
  assert.equal(outputTime(1.25, segments), null);
  assert.equal(nextKeptTime(1.25, segments), 1.5);
  assert.equal(nextKeptTime(2.5, segments), null);
});
test('a crop stays inside the video and uses even pixel sizes', () => {
  const size = { width: 1920, height: 1080 };
  assert.deepEqual(normalizeCrop({ x: -10, y: 1000, width: 3000, height: 301 }, size), { x: 0, y: 778, width: 1920, height: 302 });
  assert.deepEqual(normalizeCrop({ x: 100.6, y: 51, width: 10, height: 10 }, size), { x: 100, y: 50, width: 10, height: 10 });
  assert.equal(normalizeCrop(null, size), null);
  assert.equal(normalizeCrop({ x: 0, y: 0, width: 1920, height: 1080 }, size), null);
});
test('the crop goes into the edit, and the output size follows the crop and the chosen resolution', () => {
  const edit = normalizeVideoEdit({ start: 0, end: 2, crop: { x: 320, y: 0, width: 320, height: 180 }, scale: '720' }, 4, { width: 640, height: 360 });
  assert.deepEqual(edit.crop, { x: 320, y: 0, width: 320, height: 180 });
  assert.deepEqual(outputSize(edit, { width: 640, height: 360 }), { width: 320, height: 180 });
  assert.deepEqual(outputSize({ crop: { x: 0, y: 0, width: 1600, height: 900 }, scale: '720' }, { width: 1920, height: 1080 }), { width: 1280, height: 720 });
  assert.deepEqual(outputSize({ crop: null, scale: '1080' }, { width: 3840, height: 2160 }), { width: 1920, height: 1080 });
  assert.deepEqual(outputSize({ crop: null, scale: 'source' }, { width: 641, height: 361 }), { width: 641, height: 361 });
});
test('fitting an aspect ratio picks the largest centred frame', () => {
  assert.deepEqual(fitRatio(1, { width: 1920, height: 1080 }), { x: 420, y: 0, width: 1080, height: 1080 });
  assert.deepEqual(fitRatio(9 / 16, { width: 1920, height: 1080 }), { x: 656, y: 0, width: 608, height: 1080 });
  assert.deepEqual(fitRatio(16 / 9, { width: 1000, height: 1000 }), { x: 0, y: 218, width: 1000, height: 562 });
});
test('black bars are found from the frame edges', () => {
  // 10×6 grey frame with black columns 0–1 and 8–9 and a black top row.
  const width = 10, height = 6, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const dark = x < 2 || x > 7 || y === 0, i = (y * width + x) * 4; data[i] = data[i + 1] = data[i + 2] = dark ? 4 : 120; data[i + 3] = 255; }
  assert.deepEqual(contentBox({ data, width, height }), { x: 2, y: 1, width: 6, height: 5 });
});
test('the picture inside a player box is found like object-fit: contain', () => {
  assert.deepEqual(containBox(800, 450, 720, 1280), { left: 273.4375, top: 0, width: 253.125, height: 450 });
  assert.deepEqual(containBox(800, 450, 1920, 1080), { left: 0, top: 0, width: 800, height: 450 });
});
test('a frame that is black everywhere has no picture to crop to', () => {
  const width = 8, height = 4, data = new Uint8ClampedArray(width * height * 4).fill(0);
  assert.equal(contentBox({ data, width, height }), null);
});
test('a video smaller than the minimum crop can still be cropped to a ratio', () => {
  assert.deepEqual(normalizeCrop(fitRatio(9 / 16, { width: 16, height: 12 }), { width: 16, height: 12 }), { x: 4, y: 0, width: 6, height: 12 });
});

test('subtitle words avoid cut parts and follow the speed of each kept part', async () => {
  const { captionCues } = await import('../chrome-extension/video-text.js');
  const edit = normalizeVideoEdit({ cuts: [{ start: 1, end: 2 }], audio: { speed: 2, pausesOnly: true, speech: [{ start: 0, end: 1 }] } }, 3);
  const cues = captionCues([{ start: 0, end: 3, text: 'First removed last' }], edit.plan);
  assert.deepEqual(cues.map(({ start, end, text }) => ({ start, end, text })), [
    { start: 0, end: 1, text: 'First' }, { start: 1, end: 1.5, text: 'last' }
  ]);
  assert.equal(edit.duration, 1.5);
});

// A canvas context that records the font size and the box drawn behind the text.
function textCanvas(width, height) {
  const calls = { boxes: [], sizes: [] };
  const context = {
    canvas: { width, height }, calls, save() {}, restore() {}, beginPath() {}, fill() {}, fillRect() {},
    fillText() {}, strokeText() {}, translate() {}, scale() {},
    set font(value) { calls.sizes.push(Number(/(\d+(?:\.\d+)?)px/.exec(value)[1])); },
    measureText: word => ({ width: word.length * calls.sizes.at(-1) / 2 }),
    roundRect: (x, y, w, h) => calls.boxes.push({ x, y, w, h })
  };
  return context;
}

test('subtitle text keeps its size relative to the video height, and the box fits the words', async () => {
  const { drawText, textStyle } = await import('../chrome-extension/video-text.js');
  const item = { text: 'Hello there', start: 0, end: 2, style: textStyle({ fontSize: 44 }) };
  const full = textCanvas(1920, 1080), retina = textCanvas(3840, 2160);
  drawText(full, item, 1); drawText(retina, item, 1);
  assert.equal(full.calls.sizes[0], 44);
  assert.equal(retina.calls.sizes[0], 88);
  const [box] = retina.calls.boxes, limit = 3840 * .9;
  assert.ok(box.w < limit / 2, 'a short line gets a short box');
  assert.ok(Math.abs(box.x + box.w / 2 - (3840 * .05 + limit / 2)) < 1, 'the box stays centred');
});

test('the default subtitle size reads well on a 1080p video', async () => {
  const { textStyle } = await import('../chrome-extension/video-text.js');
  assert.ok(textStyle().fontSize >= 44);
});

test('a blur drawn from the source can never paint over a privacy cover', async () => {
  const { drawVideoOverlays } = await import('../chrome-extension/video-editor.js');
  const regions = [{ type: 'redact', x: 1.2, y: 1.2, width: 10.4, height: 10.4 },
    { type: 'blur', x: 1, y: 1, width: 15, height: 15 }];
  const edit = normalizeVideoEdit({ shapes: regions }, 3);
  const painted = [];
  const context = { canvas: { width: 100, height: 100 }, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
    drawImage() { painted.push('source'); }, fillRect(...bounds) { painted.push([this.fillStyle, ...bounds]); } };
  drawVideoOverlays(context, edit, 1, {}, { x: 0, y: 0, width: 100, height: 100 });
  assert.deepEqual(painted, ['source', ['#000', 1, 1, 11, 11]]);
});

test('video edit suggestions require explicit opt-in and valid transcript references', async () => {
  const { normalizeAIResult } = await import('../chrome-extension/ai-providers.js');
  const source = { kind: 'video', segments: [{ id: 0, start: 1, end: 1.5, text: 'Um.' }] };
  const raw = { answer: 'Ein Vorschlag', citations: [{ segmentId: 0 }], edits: [
    { kind: 'cut', segmentId: 0, reason: 'Füllwort' },
    { kind: 'cut', segmentId: 0, reason: 'Duplikat' },
    { kind: 'redact', segmentId: 2, reason: 'Unbekannter Abschnitt' },
    { kind: 'upload', segmentId: 0, reason: 'Unzulässige Aktion' }
  ] };
  const req = { action: 'ask', language: 'de' }, provider = { provider: 'ollama', model: 'test' };
  assert.equal(normalizeAIResult(raw, source, req, provider).edits, undefined);
  assert.deepEqual(normalizeAIResult(raw, source, { ...req, allowVideoEdits: true }, provider).edits,
    [{ kind: 'cut', start: 1, end: 1.5, text: 'Um.', reason: 'Füllwort' }]);
});
