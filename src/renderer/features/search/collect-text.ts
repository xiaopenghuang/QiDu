import type { TextPage } from '../../../shared/contracts';
import { assemblePdfText, MAX_DOCUMENT_TEXT, MAX_TEXT_PAGES, type PdfTextItem } from './matching';
interface TextPageSource {
  getTextContent(): Promise<{ items: readonly (PdfTextItem | { type: string })[] }>;
  cleanup(): unknown;
}
export interface PdfTextSource { numPages: number; getPage(page: number): Promise<TextPageSource> }
interface CollectionOptions { shouldCancel?(): boolean; onProgress?(page: number, count: number): void; cleanupPages?: boolean }
/** Sequential, bounded extraction shared by reader search and explicit offline library indexing.
 * Cleanup is disabled in the reader because its canvas may be rendering the same cached page. */
export async function collectPdfText(pdf: PdfTextSource, options: CollectionOptions = {}): Promise<TextPage[]> {
  if (!Number.isInteger(pdf.numPages) || pdf.numPages < 1 || pdf.numPages > MAX_TEXT_PAGES) throw new Error('PDF 文本索引支持 1 到 10,000 页。');
  const checkCancelled = () => { if (options.shouldCancel?.()) throw new Error('PDF 文本提取已取消。'); };
  const pages: TextPage[] = []; let total = 0;
  for (let page = 1; page <= pdf.numPages; page++) {
    checkCancelled(); const source = await pdf.getPage(page);
    try {
      checkCancelled(); const content = await source.getTextContent(); checkCancelled();
      const items = content.items.filter((item): item is PdfTextItem => 'str' in item);
      const { text } = assemblePdfText(items); total += text.length;
      if (total > MAX_DOCUMENT_TEXT) throw new Error('PDF 文本超过 32,000,000 字符，未建立索引。');
      pages.push({ page, text }); options.onProgress?.(page, pdf.numPages);
    } finally { if (options.cleanupPages) source.cleanup(); }
    // Let input/paint and session cancellation run between long sequences of resolved promises.
    if (page % 8 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  checkCancelled(); return pages;
}
