import type { AnnotationRect } from '../../../shared/contracts';

export interface ClientRectLike { left: number; top: number; right: number; bottom: number }
export interface PageBounds { left: number; top: number; width: number; height: number }
const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** The rendered viewport is always rotation: 0; no text matching is used. */
export function normalizeSelectionRects(rectangles: readonly ClientRectLike[], page: PageBounds): AnnotationRect[] {
  if (page.width <= 0 || page.height <= 0) return [];
  const result: AnnotationRect[] = [];
  for (const rect of rectangles) {
    if (![rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)) continue;
    const x = clamp((rect.left - page.left) / page.width);
    const y = clamp((rect.top - page.top) / page.height);
    const right = clamp((rect.right - page.left) / page.width);
    const bottom = clamp((rect.bottom - page.top) / page.height);
    if (right <= x || bottom <= y) continue;
    const candidate = { x, y, width: right - x, height: bottom - y };
    // DOM Range may include the same span and its child text rectangle.
    if (!result.some(existing => Math.abs(existing.x - x) < 0.0001 && Math.abs(existing.y - y) < 0.0001 && Math.abs(existing.width - candidate.width) < 0.0001 && Math.abs(existing.height - candidate.height) < 0.0001)) result.push(candidate);
  }
  return result;
}

export function clampPage(page: number, count: number): number {
  return Math.max(1, Math.min(Math.max(1, count), Number.isFinite(page) ? Math.trunc(page) : 1));
}

export function fitScale(page: { width: number; height: number }, available: { width: number; height: number }, mode: 'width' | 'page'): number {
  if (![page.width, page.height].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError('Page dimensions must be finite and positive.');
  }
  if (![available.width, available.height].every(value => Number.isFinite(value) && value >= 0)) {
    throw new RangeError('Available dimensions must be finite and nonnegative.');
  }
  const widthScale = Math.max(120, available.width - 48) / page.width;
  const scale = mode === 'page' ? Math.min(widthScale, Math.max(120, available.height - 48) / page.height) : widthScale;
  return Math.min(4, Math.max(0.1, scale));
}
