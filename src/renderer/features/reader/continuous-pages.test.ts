import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CONTINUOUS_PAGE_GAP, DEFAULT_PAGE_SIZE, MAX_CONTINUOUS_PAGES, createContinuousLayout,
  getAnchorOffset, getContinuousHeight, getContinuousPageRanges, getPageAnchor, getPageAtOffset, getPageOffset, getPageRange, getVisiblePageRange, pageScale,
} from './continuous-pages';

const available = { width: 648, height: 848 };

function makeLayout(count: number, width = 600, height = 800) {
  return createContinuousLayout(count, new Map(), { width, height }, available, 1);
}

test('the mounted range clamps at both document boundaries and handles a single page', () => {
  const layout = makeLayout(30);
  assert.deepEqual(getPageRange(layout, 0, 620), { first: 1, last: 2 });
  assert.deepEqual(getPageRange(layout, layout.totalHeight + 80, 620), { first: 29, last: 30 });
  assert.deepEqual(getPageRange(makeLayout(1), 0, 900), { first: 1, last: 1 });
  assert.deepEqual(getPageRange(makeLayout(0), 0, 900), { first: 1, last: 0 });
});

test('a far jump mounts its destination directly and supports a top-aligned short last page', () => {
  const layout = makeLayout(6000, 100, 200);
  assert.equal(getPageOffset(layout, 4700), 4699 * (200 + CONTINUOUS_PAGE_GAP));
  const offset = getPageOffset(layout, 4700);
  assert.equal(getPageAtOffset(layout, offset), 4700);
  assert.deepEqual(getPageRange(layout, offset, 800), { first: 4699, last: 4704 });
  const lastOffset = getPageOffset(layout, layout.count);
  assert.equal(getContinuousHeight(layout, 800) - 800, lastOffset);
  assert.equal(getPageAtOffset(layout, getContinuousHeight(layout, 800) - 800), 6000);
  assert.equal(getContinuousHeight(layout, 100), layout.totalHeight);
});

test('mixed page widths and heights use per-page fit while offsets own the gaps', () => {
  const sizes = new Map([[1, { width: 600, height: 800 }], [2, { width: 1200, height: 600 }]]);
  const layout = createContinuousLayout(3, sizes, { width: 600, height: 400 }, available, 'width');
  assert.deepEqual(Array.from(layout.heights), [800, 300, 400]);
  assert.deepEqual(Array.from(layout.offsets), [0, 816, 1132]);
  assert.equal(layout.totalHeight, 1532);
  assert.equal(getPageAtOffset(layout, -50), 1);
  assert.equal(getPageAtOffset(layout, 799.99), 1);
  assert.equal(getPageAtOffset(layout, 800), 2);
  assert.equal(getPageAtOffset(layout, 816), 2);
  assert.equal(getPageAtOffset(layout, 1120), 3);
  assert.equal(getPageOffset(layout, 100), 1132);
  assert.equal(getPageOffset(layout, -10), 0);
});

test('late measurements and zoom/resize preserve page-relative position', () => {
  const guessed = createContinuousLayout(900, new Map(), DEFAULT_PAGE_SIZE, available, 'width');
  const jump = 721;
  const anchor = getPageAnchor(guessed, getPageOffset(guessed, jump) + guessed.heights[jump - 1] * .45);
  const measurements = new Map([[700, { width: 792, height: 612 }], [jump, { width: 500, height: 600 }]]);
  const measured = createContinuousLayout(900, measurements, DEFAULT_PAGE_SIZE, { width: 898, height: 548 }, 'page');
  const restored = getAnchorOffset(measured, anchor);
  assert.equal(getPageAtOffset(measured, restored), jump);
  assert.ok(Math.abs(restored - getPageOffset(measured, jump) - 500 * .45) < 1e-8);
  const gap = getPageAnchor(guessed, getPageOffset(guessed, jump) - 5);
  assert.equal(getAnchorOffset(measured, gap), getPageOffset(measured, jump) - 5);
});

test('tiny pages prioritize the top visible page without exceeding the mount budget', () => {
  const layout = makeLayout(2000, 1, .02);
  for (const page of [1, 2, 97, 1000, 1998, 2000]) {
    const range = getPageRange(layout, getPageOffset(layout, page), 4000);
    assert.ok(range.first <= page && range.last >= page);
    assert.ok(range.last - range.first + 1 <= MAX_CONTINUOUS_PAGES);
  }
  const range = getPageRange(layout, getPageOffset(layout, 1000), 4000);
  assert.deepEqual(range, { first: 1000, last: 1000 + MAX_CONTINUOUS_PAGES - 1 });
});

test('A4 at 10 percent keeps every visible slot in ordinary and tall viewports, with seven canvases', () => {
  const layout = createContinuousLayout(2000, new Map(), DEFAULT_PAGE_SIZE, available, .1);
  assert.equal(layout.heights[0], 84.2);
  for (const [height, last] of [[848, 9], [4000, 40]]) {
    const ranges = getContinuousPageRanges(layout, 0, height);
    assert.deepEqual(ranges.visibleRange, { first: 1, last });
    assert.deepEqual(ranges.placeholderRange, ranges.visibleRange);
    assert.deepEqual(ranges.renderRange, { first: 1, last: 7 });
  }
});

test('tiny pages keep all 236 visible placeholders instead of suppressing visible pages', () => {
  const layout = makeLayout(2000, 1, .02);
  const ranges = getContinuousPageRanges(layout, getPageOffset(layout, 1000), 4000);
  assert.deepEqual(ranges.visibleRange, { first: 1000, last: 1235 });
  assert.deepEqual(ranges.placeholderRange, ranges.visibleRange);
  assert.deepEqual(ranges.renderRange, { first: 1000, last: 1006 });
});

test('visible intersection is half-open and covers fractional CSS pixels and gap-only viewports', () => {
  const layout = makeLayout(3, 1, .02);
  assert.deepEqual(getVisiblePageRange(layout, 0, 17), { first: 1, last: 1 });
  assert.deepEqual(getVisiblePageRange(layout, 0, 17.001), { first: 1, last: 2 });
  assert.deepEqual(getVisiblePageRange(layout, 1, 16), { first: 1, last: 0 });
  assert.deepEqual(getVisiblePageRange(layout, 1, 16.001), { first: 2, last: 2 });
  assert.deepEqual(getVisiblePageRange(layout, -1, 1), { first: 1, last: 0 });
  assert.deepEqual(getVisiblePageRange(layout, -1, 1.001), { first: 1, last: 1 });
  assert.deepEqual(getVisiblePageRange(layout, layout.totalHeight, 200), { first: 1, last: 0 });
  assert.deepEqual(getVisiblePageRange(layout, 0, 0), { first: 1, last: 0 });
  assert.deepEqual(getContinuousPageRanges(makeLayout(0), 0, 800), {
    visibleRange: { first: 1, last: 0 }, renderRange: { first: 1, last: 0 }, placeholderRange: { first: 1, last: 0 },
  });
});

test('slot policy matches a direct rectangle intersection across mixed pages without fetching PDFs', () => {
  const sizes = new Map(Array.from({ length: 100 }, (_, index) => [index + 1, { width: 600, height: (index * 137 % 2000) + .01 }]));
  const layout = createContinuousLayout(100, sizes, DEFAULT_PAGE_SIZE, available, .1);
  for (const offset of [-10, 0, .01, 12, 17, 111, 1000, layout.totalHeight - 1, layout.totalHeight + 1]) {
    for (const height of [.001, 17, 848, 4000]) {
      const ranges = getContinuousPageRanges(layout, offset, height);
      const intersecting = Array.from(layout.offsets, (top, index) => ({ top, index }))
        .filter(({ top, index }) => top < offset + height && top + layout.heights[index] > offset)
        .map(({ index }) => index + 1);
      assert.deepEqual(ranges.visibleRange, intersecting.length
        ? { first: intersecting[0], last: intersecting[intersecting.length - 1] } : { first: 1, last: 0 });
      for (const page of intersecting) assert.ok(ranges.placeholderRange.first <= page && page <= ranges.placeholderRange.last);
      assert.ok(ranges.renderRange.last - ranges.renderRange.first + 1 <= MAX_CONTINUOUS_PAGES);
    }
  }
});

test('numeric zoom and fit choices are not increased to hide a canvas budget boundary', () => {
  assert.equal(pageScale(DEFAULT_PAGE_SIZE, available, .1), .1);
  assert.equal(pageScale(DEFAULT_PAGE_SIZE, available, .02), .02);
  assert.equal(pageScale(DEFAULT_PAGE_SIZE, { width: 648, height: 448 }, 'page'), 400 / 842);
  const layout = createContinuousLayout(100, new Map(), { width: 10000, height: 10000 }, available, 'page');
  assert.equal(layout.heights[0], 1000);
});

test('invalid layout inputs cannot create NaN offsets or unusable typed array counts', () => {
  for (const count of [-1, .5, NaN, Infinity]) assert.throws(() => makeLayout(count), RangeError);
  for (const zoom of [0, -1, NaN, Infinity]) assert.throws(() => pageScale(DEFAULT_PAGE_SIZE, available, zoom), RangeError);
  assert.throws(() => createContinuousLayout(2, new Map([[1, { width: 0, height: 1 }]]), DEFAULT_PAGE_SIZE, available, 1), RangeError);
  assert.throws(() => getPageRange(makeLayout(3), NaN, 800), RangeError);
  assert.throws(() => getVisiblePageRange(makeLayout(3), 0, Infinity), RangeError);
});
