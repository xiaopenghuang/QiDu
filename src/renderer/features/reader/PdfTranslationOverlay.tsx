import type { CSSProperties } from 'react';
import type { DocTranslatedBlock } from '../../../shared/contracts';

interface PdfTranslationOverlayProps {
  mode: 'translated' | 'source-sync';
  blocks: readonly DocTranslatedBlock[];
  stageWidthPx: number;
  stageHeightPx: number;
  hoveredBlockId: string | null;
  onHoverBlock?(blockId: string | null): void;
}

function effectiveVisualChars(text: string): number {
  let score = 0;
  for (const ch of text) {
    score += ch.charCodeAt(0) > 127 ? 1.0 : 0.54;
  }
  return Math.max(1, score);
}

function computeFontPx(block: DocTranslatedBlock, stageWidthPx: number, stageHeightPx: number): number {
  const safeW = Math.max(240, stageWidthPx);
  const safeH = Math.max(300, stageHeightPx);
  const basePx = Math.max(8, Math.min(34, block.fontSizeRatio * safeH)) * (block.kind === 'heading' ? 0.96 : 0.94);
  const boxW = Math.max(24, block.rect.width * safeW - 4);
  const boxH = Math.max(12, block.rect.height * safeH);
  const lineH = block.kind === 'heading' ? 1.24 : 1.30;
  const visChars = effectiveVisualChars(block.translatedText);
  // Area-budget cap ensures translated text stays inside its original column box without colliding with equations/paragraphs below
  const areaCapPx = Math.sqrt((boxW * boxH) / (visChars * lineH * 1.08));
  const finalPx = Math.min(basePx, Math.max(basePx * 0.62, areaCapPx));
  return Math.round(Math.max(7.5, Math.min(32, finalPx)) * 10) / 10;
}

export function PdfTranslationOverlay({
  mode,
  blocks,
  stageWidthPx,
  stageHeightPx,
  hoveredBlockId,
  onHoverBlock,
}: PdfTranslationOverlayProps) {
  if (!blocks.length) return null;

  return (
    <div
      className={'reader-tr-overlay is-' + mode}
      aria-label={mode === 'translated' ? '原版面中文译文层' : '原文段落对照高亮层'}
    >
      {blocks.map(block => {
        const isHovered = hoveredBlockId === block.blockId;
        const style: CSSProperties = {
          left: (block.rect.x * 100).toFixed(3) + '%',
          top: (block.rect.y * 100).toFixed(3) + '%',
          width: (block.rect.width * 100).toFixed(3) + '%',
          minHeight: (block.rect.height * 100).toFixed(3) + '%',
          ...(mode === 'translated' ? { fontSize: computeFontPx(block, stageWidthPx, stageHeightPx) + 'px' } : {}),
        };

        if (mode === 'source-sync') {
          return (
            <div
              key={block.blockId}
              className={'reader-tr-sync-box' + (isHovered ? ' is-hovered' : '')}
              style={style}
              onMouseEnter={() => onHoverBlock?.(block.blockId)}
              onMouseLeave={() => onHoverBlock?.(null)}
            />
          );
        }

        if (!block.translatedText.trim()) return null;

        return (
          <div
            key={block.blockId}
            className={'reader-tr-block is-' + block.kind + (isHovered ? ' is-hovered' : '')}
            style={style}
            title={block.sourceText.slice(0, 260)}
            onMouseEnter={() => onHoverBlock?.(block.blockId)}
            onMouseLeave={() => onHoverBlock?.(null)}
          >
            {block.translatedText}
          </div>
        );
      })}
    </div>
  );
}
