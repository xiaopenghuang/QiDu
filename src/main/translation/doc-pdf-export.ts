import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserWindow } from 'electron';
import { buildTranslatedPdfHtml, type ExportTranslatedPdfRequest } from '../../shared/doc-translation';

/** Render a layout-preserving translated / bilingual PDF via Chromium's native vector printToPDF engine. */
export async function renderTranslatedPdfBuffer(request: ExportTranslatedPdfRequest): Promise<Buffer> {
  if (!Array.isArray(request.pages) || request.pages.length === 0) {
    throw new Error('没有可导出的已翻译页面');
  }
  const html = buildTranslatedPdfHtml(request);
  const tempHtml = join(tmpdir(), `qidu-translated-pdf-${randomUUID()}.html`);
  writeFileSync(tempHtml, html, 'utf8');
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    webPreferences: {
      sandbox: true,
      javascript: false,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  try {
    await win.loadFile(tempHtml);
    // Give Chromium a brief frame to decode all embedded data-URL PNG page backgrounds
    await new Promise<void>(resolve => setTimeout(resolve, 220));
    const pdfBuffer = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    });
    return Buffer.from(pdfBuffer);
  } finally {
    if (!win.isDestroyed()) win.destroy();
    try { rmSync(tempHtml, { force: true }); } catch { /* ignore */ }
  }
}
