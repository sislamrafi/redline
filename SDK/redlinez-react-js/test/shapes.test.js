import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bboxOf, simplify, pathLength, arrowHead, markBounds, transformMark, svgPath, drawMark, badgePoint } from '../src/shapes.js';

test('bboxOf and pathLength', () => {
  assert.deepEqual(bboxOf([{ x: 5, y: 10 }, { x: 1, y: 20 }, { x: 9, y: 2 }]), { x: 1, y: 2, w: 8, h: 18 });
  assert.deepEqual(bboxOf([]), { x: 0, y: 0, w: 0, h: 0 });
  assert.equal(pathLength([{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 3, y: 10 }]), 11);
});

test('simplify drops points that are too close but keeps both ends', () => {
  const pts = [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 1, y: 0 }, { x: 5, y: 0 }, { x: 5.5, y: 0 }];
  assert.deepEqual(simplify(pts, 2), [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5.5, y: 0 }]);
});

test('arrowHead points back from the tip', () => {
  const [a, b] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
  assert.ok(a.x < 100 && b.x < 100);
  assert.ok(Math.abs(a.y + b.y) < 1e-9, 'symmetric around the shaft');
});

test('markBounds for each type', () => {
  assert.deepEqual(markBounds({ type: 'element', rect: { x: 1, y: 2, w: 3, h: 4 } }), { x: 1, y: 2, w: 3, h: 4 });
  assert.deepEqual(markBounds({ type: 'pen', points: [{ x: 10, y: 10 }, { x: 20, y: 30 }] }), { x: 6, y: 6, w: 18, h: 28 });
  const arrow = markBounds({ type: 'arrow', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }] });
  assert.ok(arrow.w > 10 && arrow.h > 0, 'padded for the head');
  const text = markBounds({ type: 'text', points: [{ x: 50, y: 60 }], text: 'Hello\nworld' });
  assert.equal(text.x, 50);
  assert.ok(text.h > text.w / 10 && text.w > 0);
});

test('transformMark moves page coordinates into screenshot pixels', () => {
  const m = transformMark({ type: 'pen', rect: { x: 100, y: 300, w: 10, h: 20 }, points: [{ x: 100, y: 300 }] }, { dx: -100, dy: -200, s: 2 });
  assert.deepEqual(m.rect, { x: 0, y: 200, w: 20, h: 40 });
  assert.deepEqual(m.points, [{ x: 0, y: 200 }]);
});

test('svgPath draws lines and an arrow head', () => {
  assert.equal(svgPath({ type: 'pen', points: [{ x: 0, y: 0 }, { x: 10, y: 5 }] }), 'M0.0 0.0 L10.0 5.0');
  const d = svgPath({ type: 'arrow', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] });
  assert.equal((d.match(/M/g) || []).length, 2, 'shaft plus head');
  assert.equal(svgPath({ type: 'pen', points: [] }), '');
});

test('badges sit at the start of a drawing and the corner of a box', () => {
  assert.deepEqual(badgePoint({ type: 'pen', points: [{ x: 3, y: 4 }, { x: 9, y: 9 }] }), { x: 3, y: 4 });
  // an arrow's badge sits behind its tail, away from the element it starts on
  const b = badgePoint({ type: 'arrow', points: [{ x: 100, y: 100 }, { x: 200, y: 100 }] }, 18);
  assert.deepEqual(b, { x: 82, y: 100 });
  assert.deepEqual(badgePoint({ type: 'box', rect: { x: 7, y: 8, w: 1, h: 1 } }), { x: 7, y: 8 });
});

test('drawMark issues canvas calls for every type', () => {
  const calls = [];
  const ctx = new Proxy({ canvas: { width: 500, height: 500 }, measureText: (t) => ({ width: t.length * 8 }) }, {
    get(target, k) { return k in target ? target[k] : (...a) => calls.push([k, ...a]); },
    set(target, k, v) { target[k] = v; return true; },
  });
  drawMark(ctx, { n: 1, type: 'element', rect: { x: 1, y: 2, w: 30, h: 40 } });
  assert.ok(calls.some(([k, ...a]) => k === 'strokeRect' && a[0] === 1 && a[3] === 40));
  calls.length = 0;
  drawMark(ctx, { n: 2, type: 'arrow', points: [{ x: 0, y: 0 }, { x: 50, y: 0 }] });
  assert.ok(calls.filter(([k]) => k === 'stroke').length >= 2, 'shaft and head');
  calls.length = 0;
  drawMark(ctx, { n: 3, type: 'text', points: [{ x: 10, y: 10 }], text: 'Make this red' });
  assert.ok(calls.some(([k, t]) => k === 'fillText' && t === 'Make this red'));
  assert.ok(calls.some(([k, t]) => k === 'fillText' && t === '3'), 'numbered badge');
});
