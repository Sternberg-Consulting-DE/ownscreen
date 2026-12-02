import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeVideoEdit } from '../chrome-extension/video-editor.js';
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
