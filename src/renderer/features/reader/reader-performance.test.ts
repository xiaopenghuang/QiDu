import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getCanvasBackingSize, MAX_CANVAS_DIMENSION, MAX_CANVAS_PIXELS } from './reader-performance';

test('ordinary A4 respects device DPR while the backing transform fills unchanged CSS size', () => {
  const backing = getCanvasBackingSize({ width: 595, height: 842 }, 2);
  assert.deepEqual(backing, { width: 1190, height: 1684, scaleX: 2, scaleY: 2, pixels: 2_003_960 });
  assert.deepEqual(getCanvasBackingSize({ width: 595, height: 842 }, 4), backing);
  for (const dpr of [0, -1, NaN, Infinity]) assert.equal(getCanvasBackingSize({ width: 595, height: 842 }, dpr).scaleX, 1);
});

test('post-rounding pixel area stays below the limit for the previous ceil overflow case', () => {
  const viewport = { width: 10000, height: 14142 };
  const oldRatio = Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height));
  const oldPixels = Math.ceil(viewport.width * oldRatio) * Math.ceil(viewport.height * oldRatio);
  assert.ok(oldPixels > MAX_CANVAS_PIXELS);
  const backing = getCanvasBackingSize(viewport, 2);
  assert.ok(backing.pixels <= MAX_CANVAS_PIXELS);
  assert.ok(Math.abs(backing.scaleX * viewport.width - backing.width) < 1e-8);
  assert.ok(Math.abs(backing.scaleY * viewport.height - backing.height) < 1e-8);
});

test('wide tall fractional tiny and enormous finite UserUnit pages have bounded integer backing stores', () => {
  for (const viewport of [
    { width: 100000, height: 1 }, { width: 1, height: 100000 },
    { width: 1234.567, height: 9876.543 }, { width: .02, height: .01 },
    { width: 1e308, height: 1e308 }, { width: 1e-200, height: 1e200 },
  ]) {
    const backing = getCanvasBackingSize(viewport, 2);
    assert.ok(Number.isSafeInteger(backing.width) && backing.width >= 1 && backing.width <= MAX_CANVAS_DIMENSION);
    assert.ok(Number.isSafeInteger(backing.height) && backing.height >= 1 && backing.height <= MAX_CANVAS_DIMENSION);
    assert.ok(backing.pixels <= MAX_CANVAS_PIXELS);
    assert.ok(Number.isFinite(backing.scaleX) && backing.scaleX > 0);
    assert.ok(Number.isFinite(backing.scaleY) && backing.scaleY > 0);
  }
});

test('deterministic size and DPR sweep never rounds beyond the strict per-canvas budget', () => {
  let seed = 17;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x1_0000_0000; };
  for (let index = 0; index < 5000; index++) {
    const viewport = { width: 10 ** (random() * 12 - 4), height: 10 ** (random() * 12 - 4) };
    const backing = getCanvasBackingSize(viewport, .5 + random() * 5);
    assert.ok(backing.width <= MAX_CANVAS_DIMENSION && backing.height <= MAX_CANVAS_DIMENSION);
    assert.ok(backing.pixels >= 1 && backing.pixels <= MAX_CANVAS_PIXELS);
  }
});

test('invalid PDF viewport dimensions are rejected before allocating a backing store', () => {
  for (const dimension of [0, -1, NaN, Infinity]) {
    assert.throws(() => getCanvasBackingSize({ width: dimension, height: 800 }, 2), RangeError);
    assert.throws(() => getCanvasBackingSize({ width: 600, height: dimension }, 2), RangeError);
  }
  assert.throws(() => getCanvasBackingSize({ width: Number.MIN_VALUE, height: Number.MIN_VALUE }, 2), RangeError);
});
