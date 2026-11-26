import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AnnotationRect, TextPage } from '../../shared/contracts';
import { analyzePdfPageLayout, type PageLayoutAnalysis, type PdfTextRunInput } from '../../shared/pdf-layout';

const MAX_PDF_BYTES = 200 * 1024 * 1024;
const EXTRACT_TIMEOUT_MS = 15000;
const EXTRACT_ALL_TIMEOUT_MS = 45000;
const MAX_PAGE_CHARS = 12000;
const MAX_INDEX_PAGES = 200;

/**
 * Extract plain text for a bounded 1-based page range directly in the main process
 * when a paper has not yet been indexed in SQLite text_pages.
 */
export async function extractPdfPagesRange(
  bytes: Uint8Array,
  startPage: number,
  endPage: number,
  timeoutMs = EXTRACT_TIMEOUT_MS,
): Promise<{ totalPages: number; pages: TextPage[] }> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 || bytes.byteLength > MAX_PDF_BYTES) {
    throw new Error('PDF 数据无效或超过 200MB');
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const require = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);
  const packageRoot = dirname(require.resolve('pdfjs-dist/package.json'));
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(join(packageRoot, 'legacy/build/pdf.worker.mjs')).href;
  const loading = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    useWorkerFetch: false,
    useSystemFonts: false,
    cMapUrl: join(packageRoot, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(packageRoot, 'standard_fonts') + '/',
    verbosity: 0,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = async (): Promise<{ totalPages: number; pages: TextPage[] }> => {
    const pdf = await loading.promise;
    const totalPages = pdf.numPages;
    const from = Math.max(1, Math.min(totalPages, Math.floor(startPage)));
    const to = Math.max(from, Math.min(totalPages, Math.floor(endPage)));
    const pages: TextPage[] = [];
    for (let pageNo = from; pageNo <= to; pageNo++) {
      const page = await pdf.getPage(pageNo);
      try {
        const content = await page.getTextContent();
        const chunks: string[] = [];
        for (const item of content.items.slice(0, 25000)) {
          if ('str' in item && typeof item.str === 'string' && item.str.length > 0) {
            chunks.push(item.str);
          }
        }
        const text = chunks
          .join(' ')
          .replace(/-\s+/g, '-')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_PAGE_CHARS);
        pages.push({ page: pageNo, text });
      } finally {
        page.cleanup();
      }
    }
    return { totalPages, pages };
  };

  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('PDF 正文提取超时')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    await loading.destroy().catch(() => undefined);
  }
}

/** Extract all pages (bounded to MAX_INDEX_PAGES) for background full-text indexing. */
export async function extractAllPdfTextPages(bytes: Uint8Array): Promise<TextPage[]> {
  const res = await extractPdfPagesRange(bytes, 1, MAX_INDEX_PAGES, EXTRACT_ALL_TIMEOUT_MS);
  return res.pages.filter(p => p.text.length > 0);
}

/**
 * Extract two-column, formula-preserving page layouts directly in the main process
 * so the Research Agent's `translate_paper_layout` tool shares the exact same geometry engine as the Reader.
 */
export async function extractPdfLayoutsRange(
  bytes: Uint8Array,
  startPage: number,
  endPage: number,
  timeoutMs = EXTRACT_ALL_TIMEOUT_MS,
): Promise<{ totalPages: number; pages: PageLayoutAnalysis[] }> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 || bytes.byteLength > MAX_PDF_BYTES) {
    throw new Error('PDF 数据无效或超过 200MB');
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const require = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);
  const packageRoot = dirname(require.resolve('pdfjs-dist/package.json'));
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(join(packageRoot, 'legacy/build/pdf.worker.mjs')).href;
  const loading = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    useWorkerFetch: false,
    useSystemFonts: false,
    cMapUrl: join(packageRoot, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(packageRoot, 'standard_fonts') + '/',
    verbosity: 0,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = async (): Promise<{ totalPages: number; pages: PageLayoutAnalysis[] }> => {
    const pdf = await loading.promise;
    const totalPages = pdf.numPages;
    const from = Math.max(1, Math.min(totalPages, Math.floor(startPage)));
    const to = Math.max(from, Math.min(totalPages, Math.floor(endPage)));
    const pages: PageLayoutAnalysis[] = [];
    let inReferences = false;
    for (let pageNo = from; pageNo <= to; pageNo++) {
      const page = await pdf.getPage(pageNo);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();
        const styles = (content.styles ?? {}) as Record<string, { fontFamily?: string }>;
        const vw = Math.max(1, viewport.width);
        const vh = Math.max(1, viewport.height);
        const runs: PdfTextRunInput[] = [];
        for (const raw of content.items.slice(0, 25000)) {
          if (!('str' in raw) || typeof raw.str !== 'string' || !raw.str.trim()) continue;
          const tr = Array.isArray(raw.transform) ? raw.transform : [10, 0, 0, 10, 0, 0];
          const tx = Number(tr[4]) || 0;
          const ty = Number(tr[5]) || 0;
          const fontSize = Math.hypot(Number(tr[0]) || 0, Number(tr[1]) || 0) || Math.abs(Number(raw.height) || 0) || 10;
          const glyphH = Math.max(fontSize, Math.abs(Number(raw.height) || 0));
          const [vx, vy] = viewport.convertToViewportPoint(tx, ty);
          const widthPt = Math.max(1, Number(raw.width) || raw.str.length * fontSize * 0.45);
          const fontName = typeof raw.fontName === 'string' ? raw.fontName : undefined;
          const fontFamily = fontName ? styles[fontName]?.fontFamily : undefined;
          runs.push({
            str: raw.str,
            x: vx / vw,
            y: (vy - glyphH * 0.84) / vh,
            width: widthPt / vw,
            height: (glyphH * 1.08) / vh,
            fontSize,
            fontName,
            fontFamily,
          });
        }
        const analysis = analyzePdfPageLayout(pageNo, vw, vh, runs, inReferences);
        if (analysis.startsReferences) inReferences = true;
        pages.push(analysis);
      } finally {
        page.cleanup();
      }
    }
    return { totalPages, pages };
  };

  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('PDF 版面解析超时')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    await loading.destroy().catch(() => undefined);
  }
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function normalizeMatchText(raw: string): string {
  return raw
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripNonAlnumCjk(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
}

/**
 * Deterministically locate a verbatim quote on a specific 1-based PDF page and return
 * normalized [0..1] line-merged AnnotationRect[] bound to real PDF viewport geometry.
 */
export async function locatePdfQuoteRects(
  bytes: Uint8Array,
  pageNo: number,
  quote: string,
  timeoutMs = EXTRACT_TIMEOUT_MS,
): Promise<{ rects: AnnotationRect[]; matchedQuote: string } | null> {
  const cleanQuote = normalizeMatchText(quote);
  if (!cleanQuote || cleanQuote.length < 3) return null;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 || bytes.byteLength > MAX_PDF_BYTES) {
    throw new Error('PDF 数据无效或超过 200MB');
  }

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const require = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);
  const packageRoot = dirname(require.resolve('pdfjs-dist/package.json'));
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(join(packageRoot, 'legacy/build/pdf.worker.mjs')).href;
  const loading = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    useWorkerFetch: false,
    useSystemFonts: false,
    cMapUrl: join(packageRoot, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(packageRoot, 'standard_fonts') + '/',
    verbosity: 0,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = async (): Promise<{ rects: AnnotationRect[]; matchedQuote: string } | null> => {
    const pdf = await loading.promise;
    const targetPage = Math.max(1, Math.min(pdf.numPages, Math.floor(pageNo)));
    const page = await pdf.getPage(targetPage);
    try {
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const vw = Math.max(1, viewport.width);
      const vh = Math.max(1, viewport.height);

      interface PositionedToken {
        raw: string;
        norm: string;
        compact: string;
        x: number;
        y: number;
        w: number;
        h: number;
      }

      const tokens: PositionedToken[] = [];
      for (const rawItem of content.items.slice(0, 25000)) {
        if (!('str' in rawItem) || typeof rawItem.str !== 'string' || !rawItem.str.trim()) continue;
        const norm = normalizeMatchText(rawItem.str);
        if (!norm) continue;
        const tr = Array.isArray(rawItem.transform) ? rawItem.transform : [10, 0, 0, 10, 0, 0];
        const tx = Number(tr[4]) || 0;
        const ty = Number(tr[5]) || 0;
        const fontSize = Math.hypot(Number(tr[0]) || 0, Number(tr[1]) || 0) || Math.abs(Number(rawItem.height) || 0) || 10;
        const glyphH = Math.max(fontSize, Math.abs(Number(rawItem.height) || 0));
        const [vx, vy] = viewport.convertToViewportPoint(tx, ty);
        const widthPt = Math.max(1, Number(rawItem.width) || rawItem.str.length * fontSize * 0.45);
        const x = clamp01(vx / vw);
        const y = clamp01((vy - glyphH * 0.86) / vh);
        const w = clamp01(Math.min(1 - x, widthPt / vw));
        const h = clamp01(Math.min(1 - y, (glyphH * 1.12) / vh));
        if (w <= 0.0005 || h <= 0.0005) continue;
        tokens.push({ raw: rawItem.str, norm, compact: stripNonAlnumCjk(norm), x, y, w, h });
      }
      if (!tokens.length) return null;

      // Strategy 1: compact alphanumeric/CJK match (resilient to PDF word-split, hyphenation & spacing)
      const compactPieces: string[] = [];
      const charToToken: number[] = [];
      for (let i = 0; i < tokens.length; i++) {
        const c = tokens[i].compact;
        if (!c) continue;
        compactPieces.push(c);
        for (let k = 0; k < c.length; k++) charToToken.push(i);
      }
      const fullCompact = compactPieces.join('');
      const needleCompact = stripNonAlnumCjk(cleanQuote);
      if (needleCompact.length < 3) return null;

      let startChar = fullCompact.indexOf(needleCompact);
      let endChar = startChar >= 0 ? startChar + needleCompact.length - 1 : -1;

      // Strategy 2: if full quote had minor PDF formula/symbol drift, anchor on start + end fragments
      if (startChar < 0 && needleCompact.length >= 24) {
        const head = needleCompact.slice(0, Math.min(28, Math.floor(needleCompact.length * 0.4)));
        const tail = needleCompact.slice(-Math.min(28, Math.floor(needleCompact.length * 0.4)));
        const hIdx = fullCompact.indexOf(head);
        if (hIdx >= 0) {
          const searchEndFrom = hIdx + head.length;
          const searchEndLimit = Math.min(fullCompact.length, hIdx + Math.round(needleCompact.length * 1.45) + 40);
          const tRel = fullCompact.slice(searchEndFrom, searchEndLimit).indexOf(tail);
          if (tRel >= 0) {
            startChar = hIdx;
            endChar = searchEndFrom + tRel + tail.length - 1;
          } else {
            // Fall back to highlighting the anchored opening phrase
            startChar = hIdx;
            endChar = Math.min(fullCompact.length - 1, hIdx + Math.min(needleCompact.length, 90) - 1);
          }
        }
      }

      if (startChar < 0 || endChar < startChar) return null;

      const startToken = charToToken[startChar];
      const endToken = charToToken[endChar];
      if (startToken === undefined || endToken === undefined || endToken < startToken) return null;

      const matched = tokens.slice(startToken, endToken + 1);
      if (!matched.length) return null;

      // Merge matched tokens into clean line-by-line AnnotationRect[]
      const rects: AnnotationRect[] = [];
      for (const tok of matched) {
        const prev = rects[rects.length - 1];
        const sameLine = prev
          && Math.abs(prev.y - tok.y) <= Math.max(0.014, Math.min(prev.height, tok.h) * 0.7)
          && tok.x >= prev.x - 0.01
          && tok.x <= prev.x + prev.width + 0.065;
        if (sameLine) {
          const left = Math.min(prev.x, tok.x);
          const top = Math.min(prev.y, tok.y);
          const right = Math.min(1, Math.max(prev.x + prev.width, tok.x + tok.w));
          const bottom = Math.min(1, Math.max(prev.y + prev.height, tok.y + tok.h));
          prev.x = left;
          prev.y = top;
          prev.width = Math.max(0.002, right - left);
          prev.height = Math.max(0.002, bottom - top);
        } else {
          rects.push({ x: tok.x, y: tok.y, width: tok.w, height: tok.h });
        }
        if (rects.length >= 60) break;
      }

      const validRects = rects.filter(r => r.width > 0.0005 && r.height > 0.0005 && r.x + r.width <= 1.00001 && r.y + r.height <= 1.00001);
      if (!validRects.length) return null;

      const matchedQuote = matched.map(t => t.norm).join(' ').replace(/\s+/g, ' ').trim().slice(0, 1200);
      return { rects: validRects, matchedQuote: matchedQuote || cleanQuote };
    } finally {
      page.cleanup();
    }
  };

  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('PDF 批注坐标定位超时')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    await loading.destroy().catch(() => undefined);
  }
}
