import { clampPage, fitScale } from './geometry';
import type { ZoomMode } from './PdfPage';

export const CONTINUOUS_PAGE_GAP = 16;
export const MAX_CONTINUOUS_PAGES = 7;
export const DEFAULT_PAGE_SIZE = { width: 595, height: 842 };

export interface PdfPageSize { width: number; height: number }
export interface ContinuousLayout {
  readonly count: number;
  readonly offsets: Float64Array;
  readonly heights: Float64Array;
  readonly totalHeight: number;
}
export interface PageRange { first: number; last: number }
export interface ContinuousPageRanges {
  /** Every page whose rectangle intersects the viewport, without a canvas limit. */
  visibleRange: PageRange;
  /** The fixed canvas/PdfPage budget, including optional one-page overscan. */
  renderRange: PageRange;
  /** Slots for visible pages plus render overscan. Non-rendered slots remain lightweight. */
  placeholderRange: PageRange;
}
export interface PageAnchor { page: number; progress: number; gapOffset: number }

export function pageScale(size: PdfPageSize, available: PdfPageSize, zoom: ZoomMode): number {
  if (typeof zoom !== 'number') return fitScale(size, available, zoom);
  if (!Number.isFinite(zoom) || zoom <= 0) throw new RangeError('Page zoom must be finite and positive.');
  return zoom;
}

/** Build a numeric layout without fetching any PDF pages. The scroll work uses binary search. */
export function createContinuousLayout(
  count: number,
  sizes: ReadonlyMap<number, PdfPageSize>,
  estimate: PdfPageSize,
  available: PdfPageSize,
  zoom: ZoomMode,
): ContinuousLayout {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Page count must be a nonnegative safe integer.');
  const scaledHeight = (size: PdfPageSize) => {
    if (![size.width, size.height].every(value => Number.isFinite(value) && value > 0)) {
      throw new RangeError('Page dimensions must be finite and positive.');
    }
    const height = size.height * pageScale(size, available, zoom);
    if (!Number.isFinite(height)) throw new RangeError('Scaled page height must be finite.');
    return Math.max(1, height);
  };
  const estimateHeight = scaledHeight(estimate);
  const offsets = new Float64Array(count);
  const heights = new Float64Array(count);
  let top = 0;
  for (let index = 0; index < count; index++) {
    const size = sizes.get(index + 1);
    const height = size ? scaledHeight(size) : estimateHeight;
    offsets[index] = top;
    heights[index] = height;
    top += height + CONTINUOUS_PAGE_GAP;
  }
  if (!Number.isFinite(top)) throw new RangeError('Document layout height must be finite.');
  return { count, offsets, heights, totalHeight: count > 0 ? top - CONTINUOUS_PAGE_GAP : 0 };
}

/** Leave just enough trailing space to bring the last page to the top at any zoom. */
export function getContinuousHeight(layout: ContinuousLayout, contentViewportHeight: number): number {
  if (layout.count === 0) return 0;
  return Math.max(layout.totalHeight, layout.offsets[layout.count - 1] + contentViewportHeight);
}

export function getPageOffset(layout: ContinuousLayout, page: number): number {
  return layout.offsets[clampPage(page, layout.count) - 1] ?? 0;
}

/** A position in a gap belongs to the next page. Lookup always clamps to the document. */
export function getPageAtOffset(layout: ContinuousLayout, offset: number): number {
  let low = 0;
  let high = layout.count - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (layout.offsets[mid] + layout.heights[mid] <= offset) low = mid + 1;
    else high = mid;
  }
  return low + 1;
}

export function getPageAnchor(layout: ContinuousLayout, offset: number): PageAnchor {
  const page = getPageAtOffset(layout, offset);
  const local = offset - getPageOffset(layout, page);
  const height = layout.heights[page - 1] ?? 1;
  return { page, progress: Math.min(1, Math.max(0, local / height)), gapOffset: Math.min(0, local) };
}

export function getAnchorOffset(layout: ContinuousLayout, { page, progress, gapOffset }: PageAnchor): number {
  const index = clampPage(page, layout.count) - 1;
  return Math.max(0, (layout.offsets[index] ?? 0) + (layout.heights[index] ?? 0) * progress + gapOffset);
}

/** Exact half-open viewport intersection, excluding a page beginning at the bottom edge. */
export function getVisiblePageRange(layout: ContinuousLayout, offset: number, viewportHeight: number): PageRange {
  if (!Number.isFinite(offset) || !Number.isFinite(viewportHeight)) {
    throw new RangeError('Viewport offset and height must be finite.');
  }
  const empty = { first: 1, last: 0 };
  const end = offset + Math.max(0, viewportHeight);
  if (layout.count === 0 || viewportHeight <= 0 || end <= 0 || offset >= layout.totalHeight) return empty;
  const first = getPageAtOffset(layout, offset);
  if (layout.offsets[first - 1] >= end) return empty;
  // Find the final page starting before end. Unlike end - 1, this covers fractional CSS pixels.
  let low = first - 1;
  let high = layout.count - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (layout.offsets[mid] < end) low = mid;
    else high = mid - 1;
  }
  return { first, last: low + 1 };
}

function renderPageRange(layout: ContinuousLayout, visible: PageRange, offset: number): PageRange {
  if (layout.count === 0) return { first: 1, last: 0 };
  const visibleFirst = visible.last >= visible.first ? visible.first : getPageAtOffset(layout, offset);
  const visibleLast = Math.max(visibleFirst, visible.last);
  const capacity = Math.min(layout.count, MAX_CONTINUOUS_PAGES);
  const lastRequired = Math.min(visibleLast, visibleFirst + capacity - 1);
  const first = Math.max(1, visibleFirst - Math.min(1, capacity - (lastRequired - visibleFirst + 1)));
  return { first, last: Math.min(layout.count, lastRequired + 1, first + capacity - 1) };
}

/** Canvas range only: never use this range alone to decide which visible slots exist. */
export function getPageRange(layout: ContinuousLayout, offset: number, viewportHeight: number): PageRange {
  return renderPageRange(layout, getVisiblePageRange(layout, offset, viewportHeight), offset);
}

/** Separate complete visible slots from the hard canvas budget; never change the requested zoom. */
export function getContinuousPageRanges(layout: ContinuousLayout, offset: number, viewportHeight: number): ContinuousPageRanges {
  const visibleRange = getVisiblePageRange(layout, offset, viewportHeight);
  const renderRange = renderPageRange(layout, visibleRange, offset);
  const placeholderRange = visibleRange.last < visibleRange.first ? { ...renderRange } : {
    first: Math.min(visibleRange.first, renderRange.first),
    last: Math.max(visibleRange.last, renderRange.last),
  };
  return { visibleRange, renderRange, placeholderRange };
}
