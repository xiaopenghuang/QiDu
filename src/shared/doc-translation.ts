import type { TranslationProviderId, TranslationTargetLang } from './translation';

export type DocTranslationEngineId = 'agent' | TranslationProviderId;

export type TranslatedPdfExportMode = 'translated-only' | 'bilingual-side-by-side' | 'bilingual-interleaved';

export type PdfBlockKind = 'heading' | 'paragraph' | 'caption';

export type PdfBlockColumn = 'full' | 'left' | 'right';

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DocTranslatedBlock {
  blockId: string;
  page: number;
  kind: PdfBlockKind;
  column: PdfBlockColumn;
  rect: NormalizedRect;
  /** Average font size divided by page height, for proportional typography at any zoom level. */
  fontSizeRatio: number;
  lineCount: number;
  sourceText: string;
  translatedText: string;
  isReference?: boolean;
}

export interface DocTranslationRecord {
  sha256: string;
  provider: DocTranslationEngineId;
  targetLang: TranslationTargetLang;
  pages: Record<number, DocTranslatedBlock[]>;
  updatedAt: string;
}

export interface SaveDocTranslationPageInput {
  sha256: string;
  provider: DocTranslationEngineId;
  targetLang: TranslationTargetLang;
  page: number;
  blocks: DocTranslatedBlock[];
}

export interface AgentTranslatePageBlockInput {
  blockId: string;
  kind: PdfBlockKind;
  column: PdfBlockColumn;
  rect: NormalizedRect;
  fontSizeRatio: number;
  lineCount: number;
  text: string;
  isReference?: boolean;
}

export interface AgentTranslatePageInput {
  paperTitle: string;
  page: number;
  targetLang?: 'zh' | 'en';
  blocks: AgentTranslatePageBlockInput[];
}

export interface ExportTranslatedPdfPage {
  page: number;
  widthPt: number;
  heightPt: number;
  imageDataUrl: string;
  blocks: DocTranslatedBlock[];
}

export interface ExportTranslatedPdfRequest {
  paperTitle: string;
  mode: TranslatedPdfExportMode;
  pages: ExportTranslatedPdfPage[];
}

export interface ExportTranslatedPdfResult {
  exported: boolean;
  pageCount: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function estimateBlockFontPt(block: DocTranslatedBlock, pageWidthPt: number, pageHeightPt: number): number {
  const basePt = Math.max(6.5, Math.min(22, block.fontSizeRatio * pageHeightPt)) * (block.kind === 'heading' ? 0.96 : 0.94);
  const boxW = Math.max(20, block.rect.width * pageWidthPt - 2);
  const boxH = Math.max(10, block.rect.height * pageHeightPt);
  const lineH = block.kind === 'heading' ? 1.24 : 1.32;
  let visChars = 0;
  for (const ch of block.translatedText) visChars += ch.charCodeAt(0) > 127 ? 1.0 : 0.54;
  const areaCapPt = Math.sqrt((boxW * boxH) / (Math.max(1, visChars) * lineH * 1.08));
  const adjusted = Math.min(basePt, Math.max(basePt * 0.62, areaCapPt));
  return Math.round(Math.max(5.8, Math.min(20, adjusted)) * 10) / 10;
}

function renderTranslatedOverlayHtml(blocks: readonly DocTranslatedBlock[], pageWidthPt: number, pageHeightPt: number): string {
  return blocks
    .filter(b => b.translatedText.trim().length > 0)
    .map(block => {
      const fontPt = estimateBlockFontPt(block, pageWidthPt, pageHeightPt);
      const lineHeight = block.kind === 'heading' ? 1.24 : 1.32;
      const weight = block.kind === 'heading' ? '700' : '400';
      const style = [
        `left:${(block.rect.x * 100).toFixed(3)}%`,
        `top:${(block.rect.y * 100).toFixed(3)}%`,
        `width:${(block.rect.width * 100).toFixed(3)}%`,
        `min-height:${(block.rect.height * 100).toFixed(3)}%`,
        `font-size:${fontPt}pt`,
        `line-height:${lineHeight}`,
        `font-weight:${weight}`,
      ].join(';');
      return `<div class="blk blk-${block.kind}" style="${style}">${escapeHtml(block.translatedText)}</div>`;
    })
    .join('\n');
}

/** Pure deterministic HTML builder for Chromium printToPDF layout-preserving translated/bilingual PDFs. */
export function buildTranslatedPdfHtml(request: ExportTranslatedPdfRequest): string {
  const mode: TranslatedPdfExportMode = request.mode;
  const first = request.pages[0];
  const baseW = Math.max(200, Math.min(1800, Math.round(first?.widthPt || 595)));
  const baseH = Math.max(200, Math.min(2400, Math.round(first?.heightPt || 842)));
  const sheetW = mode === 'bilingual-side-by-side' ? baseW * 2 : baseW;
  const sheetH = baseH;

  const sheets: string[] = [];
  for (const page of request.pages) {
    const w = Math.max(200, Math.min(1800, Math.round(page.widthPt || baseW)));
    const h = Math.max(200, Math.min(2400, Math.round(page.heightPt || baseH)));
    const safeImg = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(page.imageDataUrl)
      ? page.imageDataUrl
      : '';
    if (!safeImg) continue;
    const overlayHtml = renderTranslatedOverlayHtml(page.blocks, w, h);

    if (mode === 'translated-only') {
      sheets.push(`
        <section class="sheet" style="width:${w}pt;height:${h}pt;">
          <div class="pdf-frame" style="width:${w}pt;height:${h}pt;">
            <img class="pdf-bg" src="${safeImg}" alt="" />
            <div class="overlay-layer">${overlayHtml}</div>
          </div>
        </section>`);
    } else if (mode === 'bilingual-side-by-side') {
      sheets.push(`
        <section class="sheet is-dual" style="width:${w * 2}pt;height:${h}pt;">
          <div class="pdf-frame is-left" style="width:${w}pt;height:${h}pt;">
            <img class="pdf-bg" src="${safeImg}" alt="" />
          </div>
          <div class="pdf-frame is-right" style="width:${w}pt;height:${h}pt;">
            <img class="pdf-bg" src="${safeImg}" alt="" />
            <div class="overlay-layer">${overlayHtml}</div>
          </div>
        </section>`);
    } else {
      sheets.push(`
        <section class="sheet" style="width:${w}pt;height:${h}pt;">
          <div class="pdf-frame" style="width:${w}pt;height:${h}pt;">
            <img class="pdf-bg" src="${safeImg}" alt="" />
          </div>
        </section>
        <section class="sheet" style="width:${w}pt;height:${h}pt;">
          <div class="pdf-frame" style="width:${w}pt;height:${h}pt;">
            <img class="pdf-bg" src="${safeImg}" alt="" />
            <div class="overlay-layer">${overlayHtml}</div>
          </div>
        </section>`);
    }
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(request.paperTitle || '栖读译文稿')}</title>
  <style>
    @page {
      size: ${sheetW}pt ${sheetH}pt;
      margin: 0;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
      font-family: "Noto Sans SC", "Microsoft YaHei", "PingFang SC", "SimSun", sans-serif;
    }
    .sheet {
      position: relative;
      display: flex;
      overflow: hidden;
      background: #ffffff;
      page-break-after: always;
      break-after: page;
    }
    .sheet:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .pdf-frame {
      position: relative;
      flex: none;
      overflow: hidden;
      background: #ffffff;
    }
    .pdf-frame.is-left {
      border-right: 0.75pt solid #d8d5cc;
    }
    .pdf-bg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: fill;
      display: block;
    }
    .overlay-layer {
      position: absolute;
      inset: 0;
    }
    .blk {
      position: absolute;
      background: #ffffff;
      color: #161614;
      padding: 0.6pt 1pt;
      text-align: justify;
      word-break: break-word;
      overflow-wrap: anywhere;
      overflow: visible;
    }
    .blk-heading {
      text-align: left;
      color: #111110;
    }
    .blk-caption {
      color: #262522;
    }
  </style>
</head>
<body>
${sheets.join('\n')}
</body>
</html>`;
}
