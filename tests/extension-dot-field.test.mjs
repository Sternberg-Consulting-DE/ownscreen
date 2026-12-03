import test from "node:test";
import assert from "node:assert/strict";
import { pullDot, RADIUS } from "../chrome-extension/dot-field.js";

test("dots far from the mouse stay round and in place", () => {
  assert.deepEqual(pullDot(100, 100, 100 + RADIUS, 100), { x: 100, y: 100, t: 0, angle: 0, length: 0 });
  assert.equal(pullDot(100, 100, 120, 100, 0).t, 0);
});

test("dots near the mouse move towards it and stretch into a dash pointing at it", () => {
  const near = pullDot(100, 100, 140, 100), far = pullDot(100, 100, 220, 100);
  assert.ok(near.x > 100 && near.x < 140 && near.y === 100);
  assert.ok(near.t > far.t && far.t > 0);
  assert.ok(near.length > far.length && far.length > 0);
  assert.equal(near.angle, 0);
  assert.equal(pullDot(100, 100, 100, 160).angle, Math.PI / 2);
});

test("a dot never jumps past the mouse", () => {
  const dot = pullDot(100, 100, 103, 100);
  assert.ok(dot.x < 103);
});

test("the mouse reaches dots a good way off", () => {
  assert.ok(RADIUS >= 240);
  assert.ok(pullDot(100, 100, 320, 100).t > 0);
});
