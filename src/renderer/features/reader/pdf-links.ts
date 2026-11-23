import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { ReaderRotation } from './reader-preferences';

export interface PdfLinkRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PdfNamedAction = 'NextPage' | 'PrevPage' | 'FirstPage' | 'LastPage' | 'GoBack' | 'GoForward';

export interface PdfPageLink {
  id: string;
  rects: PdfLinkRect[];
  kind: 'internal' | 'action' | 'external';
  dest?: string | unknown[];
  action?: PdfNamedAction;
  url?: string;
}

export interface ResolvedPdfDestination {
  /** 1-based page number. */
  page: number;
  /** Exact normalized vertical coordinate (0..1) on the target page when specified. */
  targetY?: number;
  /** Scroll progress (0..1) positioning the target comfortably below the top edge. */
  progress: number;
}

export interface PdfViewportLike {
  width: number;
  height: number;
  convertToViewportPoint(x: number, y: number): number[];
}

const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const NAMED_ACTIONS = new Set<PdfNamedAction>(['NextPage', 'PrevPage', 'FirstPage', 'LastPage', 'GoBack', 'GoForward']);

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** Validate an external PDF link URI; strictly allow http(s) and mailto only. */
export function parseSafeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (!SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function toNormalizedRect(pdfRect: readonly number[], viewport: PdfViewportLike): PdfLinkRect | null {
  if (pdfRect.length < 4 || viewport.width <= 0 || viewport.height <= 0) return null;
  if (!pdfRect.slice(0, 4).every(n => typeof n === 'number' && Number.isFinite(n))) return null;
  const p1 = viewport.convertToViewportPoint(pdfRect[0], pdfRect[1]);
  const p2 = viewport.convertToViewportPoint(pdfRect[2], pdfRect[3]);
  if (!Array.isArray(p1) || !Array.isArray(p2) || p1.length < 2 || p2.length < 2) return null;
  const x1 = clamp01(Math.min(p1[0], p2[0]) / viewport.width);
  const x2 = clamp01(Math.max(p1[0], p2[0]) / viewport.width);
  const y1 = clamp01(Math.min(p1[1], p2[1]) / viewport.height);
  const y2 = clamp01(Math.max(p1[1], p2[1]) / viewport.height);
  const width = x2 - x1;
  const height = y2 - y1;
  if (width < 0.001 || height < 0.001) return null;
  return { x: x1, y: y1, width, height };
}

function extractLinkRects(raw: Record<string, unknown>, viewport: PdfViewportLike): PdfLinkRect[] {
  const rects: PdfLinkRect[] = [];
  const quadPoints = raw.quadPoints;
  if (Array.isArray(quadPoints) && quadPoints.length > 0) {
    // PDF.js may return flat Float32Array/number[] of 8*k coords or nested arrays of 4 {x,y} points.
    if (typeof quadPoints[0] === 'number' && quadPoints.length >= 8) {
      for (let i = 0; i + 7 < quadPoints.length; i += 8) {
        const xs = [quadPoints[i], quadPoints[i + 2], quadPoints[i + 4], quadPoints[i + 6]] as number[];
        const ys = [quadPoints[i + 1], quadPoints[i + 3], quadPoints[i + 5], quadPoints[i + 7]] as number[];
        const normalized = toNormalizedRect([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], viewport);
        if (normalized) rects.push(normalized);
      }
    } else if (Array.isArray(quadPoints[0])) {
      for (const quad of quadPoints) {
        if (!Array.isArray(quad) || quad.length < 4) continue;
        const xs: number[] = [];
        const ys: number[] = [];
        for (const pt of quad) {
          if (pt && typeof pt === 'object' && 'x' in pt && 'y' in pt && typeof pt.x === 'number' && typeof pt.y === 'number') {
            xs.push(pt.x);
            ys.push(pt.y);
          }
        }
        if (xs.length === 4 && ys.length === 4) {
          const normalized = toNormalizedRect([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], viewport);
          if (normalized) rects.push(normalized);
        }
      }
    }
  }
  if (rects.length > 0) return rects;
  const rect = raw.rect;
  if (Array.isArray(rect) && rect.length >= 4) {
    const normalized = toNormalizedRect(rect as number[], viewport);
    if (normalized) return [normalized];
  }
  return [];
}

/** Extract clickable PDF native Link annotations into normalized viewport coordinates. */
export function extractPageLinks(rawAnnotations: readonly unknown[], viewport: PdfViewportLike): PdfPageLink[] {
  const links: PdfPageLink[] = [];
  for (let index = 0; index < rawAnnotations.length; index++) {
    const item = rawAnnotations[index];
    if (!item || typeof item !== 'object') continue;
    const annot = item as Record<string, unknown>;
    if (annot.subtype !== 'Link') continue;
    const rects = extractLinkRects(annot, viewport);
    if (!rects.length) continue;
    const id = typeof annot.id === 'string' && annot.id ? annot.id : 'pdf-link-' + index;
    const dest = annot.dest;
    if ((typeof dest === 'string' && dest.length > 0) || (Array.isArray(dest) && dest.length > 0)) {
      links.push({ id, rects, kind: 'internal', dest });
      continue;
    }
    const action = annot.action;
    if (typeof action === 'string' && NAMED_ACTIONS.has(action as PdfNamedAction)) {
      links.push({ id, rects, kind: 'action', action: action as PdfNamedAction });
      continue;
    }
    const url = parseSafeExternalUrl(annot.url) ?? parseSafeExternalUrl(annot.unsafeUrl);
    if (url) {
      links.push({ id, rects, kind: 'external', url });
    }
  }
  return links;
}

/** Hit-test normalized PDF link rects at a viewport pointer coordinate without blocking text selection. */
export function hitTestPageLink(
  links: readonly PdfPageLink[],
  clientX: number,
  clientY: number,
  stageRect: { left: number; top: number; width: number; height: number },
): PdfPageLink | null {
  if (!links.length || stageRect.width <= 0 || stageRect.height <= 0) return null;
  const x = (clientX - stageRect.left) / stageRect.width;
  const y = (clientY - stageRect.top) / stageRect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  const pad = 0.002;
  for (const link of links) {
    for (const rect of link.rects) {
      if (x >= rect.x - pad && x <= rect.x + rect.width + pad && y >= rect.y - pad && y <= rect.y + rect.height + pad) {
        return link;
      }
    }
  }
  return null;
}

function destinationCoords(explicitDest: readonly unknown[]): { x: number | null; y: number | null } {
  const mode = explicitDest[1];
  const name = mode && typeof mode === 'object' && 'name' in mode && typeof mode.name === 'string' ? mode.name : '';
  const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  if (name === 'XYZ') return { x: num(explicitDest[2]), y: num(explicitDest[3]) };
  if (name === 'FitH' || name === 'FitBH') return { x: null, y: num(explicitDest[2]) };
  if (name === 'FitR') return { x: num(explicitDest[2]), y: num(explicitDest[5]) };
  return { x: null, y: null };
}

export interface PdfDestinationDocument {
  numPages: number;
  getDestination(id: string): Promise<unknown[] | null>;
  getPageIndex(ref: { num: number; gen: number }): Promise<number>;
  getPage(pageNumber: number): Promise<{
    getViewport(params: { scale: number; rotation?: number }): {
      width: number;
      height: number;
      convertToViewportPoint(x: number, y: number): number[];
    };
  }>;
}

/** Resolve a PDF named or explicit destination into 1-based page + exact vertical scroll progress. */
export async function resolvePdfDestination(
  pdf: Pick<PDFDocumentProxy, 'numPages' | 'getDestination' | 'getPageIndex' | 'getPage'> | PdfDestinationDocument,
  dest: string | unknown[],
  rotation: ReaderRotation = 0,
): Promise<ResolvedPdfDestination | null> {
  const explicit: unknown = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
  if (!Array.isArray(explicit) || explicit.length === 0) return null;
  const ref: unknown = explicit[0];
  let pageIndex: number;
  if (typeof ref === 'number' && Number.isInteger(ref)) {
    pageIndex = ref;
  } else if (ref && typeof ref === 'object' && 'num' in ref && 'gen' in ref && typeof ref.num === 'number' && typeof ref.gen === 'number') {
    pageIndex = await pdf.getPageIndex({ num: ref.num, gen: ref.gen });
  } else {
    return null;
  }
  const page = Math.max(1, Math.min(pdf.numPages, pageIndex + 1));
  const coords = destinationCoords(explicit);
  if (coords.y === null) {
    return { page, progress: 0 };
  }
  try {
    const targetPage = await pdf.getPage(page);
    const viewport = targetPage.getViewport({ scale: 1, rotation });
    if (viewport.height <= 0) return { page, progress: 0 };
    const point = viewport.convertToViewportPoint(coords.x ?? 0, coords.y);
    const vy = Array.isArray(point) && typeof point[1] === 'number' && Number.isFinite(point[1]) ? point[1] : 0;
    const targetY = clamp01(vy / viewport.height);
    const progress = clamp01(Math.max(0, targetY - 0.08));
    return { page, targetY, progress: Math.min(0.92, progress) };
  } catch {
    return { page, progress: 0 };
  }
}

export function pdfLinkTooltip(link: PdfPageLink): string {
  if (link.kind === 'external' && link.url) return '打开外部链接：' + link.url;
  if (link.kind === 'action') {
    switch (link.action) {
      case 'NextPage': return '跳转至下一页';
      case 'PrevPage': return '跳转至上一页';
      case 'FirstPage': return '跳转至首页';
      case 'LastPage': return '跳转至末页';
      case 'GoBack': return '返回上一阅读位置';
      case 'GoForward': return '前进至下一阅读位置';
    }
  }
  return '点击跳转至对应引用或章节（Alt+← 可返回）';
}
