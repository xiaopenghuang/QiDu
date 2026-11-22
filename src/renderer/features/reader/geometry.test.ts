import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampPage, fitScale, normalizeSelectionRects } from './geometry';

const page = { left: 100, top: 200, width: 600, height: 800 };
test('selection rectangles are clipped to the unrotated viewport and duplicates removed', () => {
  const rect = { left: 160, top: 280, right: 400, bottom: 304 };
  assert.deepEqual(normalizeSelectionRects([rect, rect, { left: 0, top: 0, right: 10, bottom: 10 }], page), [{ x: .1, y: .1, width: .4, height: .03 }]);
  assert.deepEqual(normalizeSelectionRects([{ left: 50, top: 150, right: 800, bottom: 1100 }], page), [{ x: 0, y: 0, width: 1, height: 1 }]);
});
test('zero area and nonfinite DOM rectangles cannot produce saved annotations', () => {
  assert.deepEqual(normalizeSelectionRects([{ left: 160, top: 280, right: 160, bottom: 304 }, { left: NaN, top: 280, right: 400, bottom: 304 }], page), []);
  assert.deepEqual(normalizeSelectionRects([{ left: 160, top: 280, right: 400, bottom: 304 }], { ...page, width: 0 }), []);
});
test('selection coordinates do not change across scale or scroll offsets', () => {
  const first = normalizeSelectionRects([{ left: 160, top: 280, right: 400, bottom: 304 }], page);
  const second = normalizeSelectionRects([{ left: 20, top: -40, right: 500, bottom: 8 }], { left: -100, top: -200, width: 1200, height: 1600 });
  assert.deepEqual(second, first);
});
test('per-word rectangles on the same line merge cleanly while preserving separate lines and column gutters', () => {
  const line1Words = [
    { left: 140, top: 280, right: 190, bottom: 294 },
    { left: 194, top: 280, right: 252, bottom: 294 },
    { left: 256, top: 281, right: 300, bottom: 294 },
  ];
  const line2Words = [
    { left: 140, top: 298, right: 210, bottom: 312 },
    { left: 215, top: 298, right: 280, bottom: 312 },
  ];
  const rightColumnSameY = [{ left: 380, top: 280, right: 460, bottom: 294 }];
  const merged = normalizeSelectionRects([...line1Words, ...rightColumnSameY, ...line2Words], page, { mergeLines: true });
  assert.equal(merged.length, 3, 'two left-column lines + one right-column line remain 3 distinct strips');
  assert.ok(Math.abs(merged[0].x - 40 / 600) < 1e-6);
  assert.ok(Math.abs(merged[0].width - 160 / 600) < 1e-6);
  assert.ok(Math.abs(merged[1].x - 280 / 600) < 1e-6);
  assert.ok(Math.abs(merged[2].y - 98 / 800) < 1e-6);
  assert.ok(Math.abs(merged[2].width - 140 / 600) < 1e-6);
});
test('page navigation restores and clamps valid integer pages', () => {
  assert.equal(clampPage(9.8, 4), 4); assert.equal(clampPage(-5, 4), 1);
  assert.equal(clampPage(NaN, 4), 1); assert.equal(clampPage(3, 4), 3);
});
test('fit width and fit page account for reading gutter and zoom bounds', () => {
  assert.equal(fitScale({ width: 600, height: 800 }, { width: 648, height: 448 }, 'width'), 1);
  assert.equal(fitScale({ width: 600, height: 800 }, { width: 648, height: 448 }, 'page'), .5);
  assert.equal(fitScale({ width: 600, height: 800 }, { width: 10000, height: 10000 }, 'page'), 4);
  assert.equal(fitScale({ width: 10000, height: 10000 }, { width: 648, height: 448 }, 'page'), .1);
  assert.equal(fitScale({ width: 600, height: 800 }, { width: 0, height: 0 }, 'page'), .15);
});

test('fit rejects nonfinite or nonpositive page geometry rather than producing NaN', () => {
  for (const width of [0, -1, NaN, Infinity]) {
    assert.throws(() => fitScale({ width, height: 800 }, { width: 648, height: 448 }, 'width'), RangeError);
  }
  for (const height of [0, -1, NaN, Infinity]) {
    assert.throws(() => fitScale({ width: 600, height }, { width: 648, height: 448 }, 'page'), RangeError);
  }
  for (const width of [-1, NaN, Infinity]) {
    assert.throws(() => fitScale({ width: 600, height: 800 }, { width, height: 448 }, 'width'), RangeError);
  }
});
