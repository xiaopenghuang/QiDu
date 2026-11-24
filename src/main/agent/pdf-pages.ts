import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TextPage } from '../../shared/contracts';

const MAX_PDF_BYTES = 200 * 1024 * 1024;
const EXTRACT_TIMEOUT_MS = 15000;
const MAX_PAGE_CHARS = 12000;

/**
 * Extract plain text for a bounded 1-based page range directly in the main process
 * when a paper has not yet been indexed in SQLite text_pages.
 */
export async function extractPdfPagesRange(
  bytes: Uint8Array,
  startPage: number,
  endPage: number,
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
        timer = setTimeout(() => reject(new Error('PDF 正文提取超时')), EXTRACT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    await loading.destroy().catch(() => undefined);
  }
}
