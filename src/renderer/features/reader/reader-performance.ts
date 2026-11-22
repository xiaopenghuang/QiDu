export const MAX_CANVAS_PIXELS = 16_000_000;
export const MAX_CANVAS_DIMENSION = 16_384;
export const MAX_CANVAS_DPR = 2;

export interface CanvasBackingSize {
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  pixels: number;
}

/**
 * Bound the integer backing store, not just the pre-rounding scale. CSS size and
 * PDF/TextLayer zoom stay unchanged. Use [scaleX, 0, 0, scaleY, 0, 0] for render.
 */
export function getCanvasBackingSize(viewport: { width: number; height: number }, dpr: number): CanvasBackingSize {
  const { width: cssWidth, height: cssHeight } = viewport;
  if (![cssWidth, cssHeight].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError('Canvas viewport dimensions must be finite and positive.');
  }
  const requestedDpr = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, MAX_CANVAS_DPR) : 1;
  // Dividing square roots avoids cssWidth * cssHeight overflowing on large UserUnit pages.
  const ratio = Math.min(requestedDpr, Math.sqrt(MAX_CANVAS_PIXELS) / Math.sqrt(cssWidth) / Math.sqrt(cssHeight),
    MAX_CANVAS_DIMENSION / cssWidth, MAX_CANVAS_DIMENSION / cssHeight);
  const width = Math.max(1, Math.min(MAX_CANVAS_DIMENSION, Math.floor(cssWidth * ratio)));
  let height = Math.max(1, Math.min(MAX_CANVAS_DIMENSION, Math.floor(cssHeight * ratio)));
  // Integer clamping also handles an extremely narrow viewport whose short side rounds to 1.
  if (width * height > MAX_CANVAS_PIXELS) height = Math.max(1, Math.floor(MAX_CANVAS_PIXELS / width));
  const scaleX = width / cssWidth;
  const scaleY = height / cssHeight;
  if (![scaleX, scaleY].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError('Canvas viewport dimensions cannot produce a finite backing transform.');
  }
  return { width, height, scaleX, scaleY, pixels: width * height };
}
