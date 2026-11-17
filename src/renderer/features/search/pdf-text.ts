import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { TextPage } from '../../../shared/contracts';
import { collectPdfText } from './collect-text';

GlobalWorkerOptions.workerSrc = workerUrl;
/** All PDF resources are bundled locally; neither search nor indexing calls a remote service. */
export function loadPdfDocument(bytes: Uint8Array) {
  return getDocument({ data: bytes, cMapUrl: './pdf-assets/cmaps/', cMapPacked: true,
    standardFontDataUrl: './pdf-assets/standard_fonts/', wasmUrl: './pdf-assets/wasm/' });
}
/** Explicit batch indexing only. Returns consecutive pages, including scan/no-text pages.
 * Copy input because PDF.js may transfer its buffer; always destroy document/worker on failure. */
export async function extractPdfText(bytes: Uint8Array): Promise<TextPage[]> {
  const task = loadPdfDocument(bytes.slice());
  // No onPassword callback: PDF.js rejects encrypted input instead of prompting or hanging.
  try {
    const document = await task.promise;
    return await collectPdfText(document, { cleanupPages: true });
  } finally { await task.destroy(); }
}
