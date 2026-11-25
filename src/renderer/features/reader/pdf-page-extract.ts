import type { PDFDocumentProxy } from 'pdfjs-dist';
import { analyzePdfPageLayout, type PageLayoutAnalysis, type PdfTextRunInput } from '../../../shared/pdf-layout';

/** Extract normalized top-left text runs from a pdfjs page and run academic layout + formula analysis. */
export async function analyzePdfPageProxy(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  inReferencesAlready = false,
): Promise<PageLayoutAnalysis> {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const styles = (content.styles ?? {}) as Record<string, { fontFamily?: string }>;
  const vw = Math.max(1, viewport.width);
  const vh = Math.max(1, viewport.height);

  const runs: PdfTextRunInput[] = [];
  for (const raw of content.items) {
    if (!('str' in raw) || typeof raw.str !== 'string') continue;
    if (!raw.str.trim()) continue;
    const tr = Array.isArray(raw.transform) ? raw.transform : [10, 0, 0, 10, 0, 0];
    const tx = Number(tr[4]) || 0;
    const ty = Number(tr[5]) || 0;
    const fontSize = Math.hypot(Number(tr[0]) || 0, Number(tr[1]) || 0) || Math.abs(Number(raw.height) || 0) || 10;
    const glyphH = Math.max(fontSize, Math.abs(Number(raw.height) || 0));
    const [vx, vy] = viewport.convertToViewportPoint(tx, ty);
    const widthPt = Math.max(1, Number(raw.width) || raw.str.length * fontSize * 0.45);

    // PDF text baseline sits ~84% down from the top of the glyph box in viewport coordinates
    const topPt = vy - glyphH * 0.84;
    const fontName = typeof raw.fontName === 'string' ? raw.fontName : undefined;
    const fontFamily = fontName ? styles[fontName]?.fontFamily : undefined;

    runs.push({
      str: raw.str,
      x: vx / vw,
      y: topPt / vh,
      width: widthPt / vw,
      height: (glyphH * 1.08) / vh,
      fontSize,
      fontName,
      fontFamily,
    });
  }

  return analyzePdfPageLayout(pageNumber, vw, vh, runs, inReferencesAlready);
}

/** Render a PDF page offscreen to a high-DPI PNG data URL for lossless figure/equation PDF export. */
export async function renderPdfPageForExport(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  targetScale = 1.75,
): Promise<{ widthPt: number; heightPt: number; imageDataUrl: string }> {
  const page = await pdf.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const renderViewport = page.getViewport({ scale: targetScale });
  const canvas = window.document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(renderViewport.width));
  canvas.height = Math.max(1, Math.round(renderViewport.height));
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  const task = page.render({ canvas, viewport: renderViewport });
  await task.promise;
  // JPEG 0.92 keeps multi-page exports lightweight while keeping formulas/charts razor sharp
  const imageDataUrl = canvas.toDataURL('image/jpeg', 0.92);
  canvas.width = 0;
  canvas.height = 0;
  return {
    widthPt: baseViewport.width,
    heightPt: baseViewport.height,
    imageDataUrl,
  };
}
