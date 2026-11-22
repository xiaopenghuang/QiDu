import type { TextPage } from '../../../shared/contracts';
import { assemblePdfText, MAX_DOCUMENT_TEXT, MAX_PAGE_TEXT, MAX_TEXT_PAGES, type PdfTextItem } from './matching';

export interface PdfTextChunk { items: readonly (PdfTextItem | { type: string })[] }
interface TextPageSource {
  /** PDF.js production path. getTextContent exists only for narrow legacy fixtures. */
  streamTextContent?(): ReadableStream<PdfTextChunk>;
  getTextContent(): Promise<PdfTextChunk>;
  cleanup(): unknown;
}
export interface PdfTextSource { numPages: number; getPage(page: number): Promise<TextPageSource> }
interface CollectionOptions { shouldCancel?(): boolean; onProgress?(page: number, count: number): void; cleanupPages?: boolean }
// Character caps do not bound empty text or marked-content objects. 100k items/page
// allows 1,000 normal PDF.js 100-item chunks; count all objects, even empty/marked ones.
export const MAX_PAGE_TEXT_ITEMS = 100_000;
// An item cap alone cannot stop a stream yielding infinite empty chunks.
export const MAX_PAGE_TEXT_CHUNKS = 10_000;
const CANCELLATION_POLL_MS = 16;

async function collectPageText(source: TextPageSource, documentLength: number, options: CollectionOptions): Promise<string> {
  const checkCancelled = () => { if (options.shouldCancel?.()) throw new Error('PDF 文本提取已取消。'); };
  const parts: string[] = []; let length = 0; let itemCount = 0;
  let previous: PdfTextItem | null = null;
  const append = (value: string) => {
    const nextLength = length + value.length;
    if (nextLength > MAX_PAGE_TEXT) throw new Error('PDF 单页文本超过 1,000,000 字符，未建立索引。');
    if (documentLength + nextLength > MAX_DOCUMENT_TEXT) throw new Error('PDF 文本超过 32,000,000 字符，未建立索引。');
    if (value) parts.push(value); length = nextLength;
  };
  const accept = (chunk: PdfTextChunk) => {
    for (const item of chunk.items) {
      checkCancelled();
      if (++itemCount > MAX_PAGE_TEXT_ITEMS) throw new Error('PDF 单页文本项超过 100,000 项，未建立索引。');
      if (!('str' in item)) continue;
      if (previous?.hasEOL) {
        // Ask the existing assembler about only the boundary. Its exact whitespace,
        // CJK and surrogate semantics are preserved across chunk/marked-content gaps.
        const first = item.str.slice(0, 2);
        const pair = assemblePdfText([previous, { str: first }]).text;
        if (pair.length > previous.str.length + first.length) append(' ');
      }
      append(item.str);
      previous = { str: item.str.slice(-2), hasEOL: item.hasEOL };
    }
  };
  checkCancelled();
  if (!source.streamTextContent) {
    const content = await source.getTextContent(); checkCancelled(); accept(content);
    return parts.join('');
  }
  const reader = source.streamTextContent().getReader();
  let completed = false; let chunks = 0; let cancellation: Error | null = null;
  let cancelWork: Promise<void> | null = null;
  const cancel = (reason: unknown): Promise<void> => {
    if (!cancelWork) {
      try { cancelWork = reader.cancel(reason).catch(() => {}); }
      catch { cancelWork = Promise.resolve(); }
    }
    return cancelWork;
  };
  // A pending read may not produce another chunk. Polling only while owning its
  // reader lets a hidden/closed session cancel that read, rather than waiting on it.
  const timer = options.shouldCancel ? setInterval(() => {
    try { checkCancelled(); }
    catch (cause) { cancellation = cause instanceof Error ? cause : new Error(String(cause)); void cancel(cancellation); }
  }, CANCELLATION_POLL_MS) : null;
  try {
    while (true) {
      checkCancelled();
      const { value, done } = await reader.read();
      if (cancellation) throw cancellation;
      checkCancelled();
      if (done) { completed = true; break; }
      if (++chunks > MAX_PAGE_TEXT_CHUNKS) throw new Error('PDF 单页文本流超过 10,000 块，未建立索引。');
      accept(value);
      // Prevent resolved/empty fixture streams from starving cancellation/input.
      if (chunks % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    return parts.join('');
  } catch (cause) {
    await cancel(cause); throw cause;
  } finally {
    if (timer !== null) clearInterval(timer);
    if (!completed && cancelWork) await cancelWork;
    reader.releaseLock();
  }
}

/** Sequential extraction. Production retains bounded text chunks, not a whole
 * getTextContent result. Shared rendering pages are never cleaned up by the reader. */
export async function collectPdfText(pdf: PdfTextSource, options: CollectionOptions = {}): Promise<TextPage[]> {
  if (!Number.isInteger(pdf.numPages) || pdf.numPages < 1 || pdf.numPages > MAX_TEXT_PAGES) throw new Error('PDF 文本索引支持 1 到 10,000 页。');
  const checkCancelled = () => { if (options.shouldCancel?.()) throw new Error('PDF 文本提取已取消。'); };
  const pages: TextPage[] = []; let total = 0;
  for (let page = 1; page <= pdf.numPages; page++) {
    checkCancelled(); const source = await pdf.getPage(page);
    try {
      checkCancelled(); const text = await collectPageText(source, total, options); checkCancelled();
      total += text.length; pages.push({ page, text }); options.onProgress?.(page, pdf.numPages);
    } finally { if (options.cleanupPages) source.cleanup(); }
    if (page % 8 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  checkCancelled(); return pages;
}
