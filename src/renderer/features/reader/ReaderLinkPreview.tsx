import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { resolvePdfDestination, type PdfPageLink } from './pdf-links';
import type { ReaderRotation } from './reader-preferences';

interface ReaderLinkPreviewProps {
  document: PDFDocumentProxy;
  link: PdfPageLink;
  anchor: { x: number; y: number };
  rotation: ReaderRotation;
  onJump(): void;
  onMouseEnter(): void;
  onMouseLeave(): void;
}

const PREVIEW_WIDTH = 420;
const PREVIEW_HEIGHT = 186;

export function ReaderLinkPreview({ document: pdf, link, anchor, rotation, onJump, onMouseEnter, onMouseLeave }: ReaderLinkPreviewProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pos, setPos] = useState({ left: anchor.x, top: anchor.y });
  const [meta, setMeta] = useState<{ page: number; markerTop: number | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 12;
    const left = Math.max(margin, Math.min(window.innerWidth - rect.width - margin, anchor.x - rect.width / 2));
    let top = anchor.y - rect.height - 14;
    if (top < 46) top = anchor.y + 18;
    top = Math.max(margin, Math.min(window.innerHeight - rect.height - margin, top));
    setPos({ left, top });
  }, [anchor.x, anchor.y, meta?.page, loading]);

  useEffect(() => {
    if (link.kind !== 'internal' || !link.dest) { setFailed(true); setLoading(false); return; }
    let cancelled = false;
    let renderTask: RenderTask | undefined;
    setLoading(true); setFailed(false); setMeta(null);

    void (async () => {
      try {
        const resolved = await resolvePdfDestination(pdf, link.dest!, rotation);
        if (cancelled || !resolved) { if (!cancelled) { setFailed(true); setLoading(false); } return; }
        const targetPage = await pdf.getPage(resolved.page);
        if (cancelled) return;
        const base = targetPage.getViewport({ scale: 1, rotation });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const scale = (PREVIEW_WIDTH / base.width) * dpr;
        const viewport = targetPage.getViewport({ scale, rotation });

        const offscreen = window.document.createElement('canvas');
        offscreen.width = Math.max(1, Math.round(viewport.width));
        offscreen.height = Math.max(1, Math.round(viewport.height));
        renderTask = targetPage.render({ canvas: offscreen, viewport });
        await renderTask.promise;
        if (cancelled) return;

        const outCanvas = canvasRef.current;
        if (!outCanvas) return;
        const targetPxH = Math.round(PREVIEW_HEIGHT * dpr);
        const targetPxW = Math.round(PREVIEW_WIDTH * dpr);
        outCanvas.width = targetPxW;
        outCanvas.height = targetPxH;
        const ctx = outCanvas.getContext('2d');
        if (!ctx) return;

        const focusY = resolved.targetY !== undefined ? resolved.targetY * offscreen.height : 0;
        const desiredTop = Math.max(0, Math.min(Math.max(0, offscreen.height - targetPxH), focusY - targetPxH * 0.22));
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetPxW, targetPxH);
        ctx.drawImage(offscreen, 0, desiredTop, targetPxW, Math.min(targetPxH, offscreen.height - desiredTop), 0, 0, targetPxW, Math.min(targetPxH, offscreen.height - desiredTop));

        const markerCssY = resolved.targetY !== undefined ? Math.max(4, Math.min(PREVIEW_HEIGHT - 16, (focusY - desiredTop) / dpr)) : null;
        setMeta({ page: resolved.page, markerTop: markerCssY });
        setLoading(false);
        offscreen.width = 0; offscreen.height = 0;
      } catch {
        if (!cancelled) { setFailed(true); setLoading(false); }
      }
    })();

    return () => {
      cancelled = true;
      try { renderTask?.cancel(); } catch { /* ignore */ }
    };
  }, [pdf, link, rotation]);

  if (failed) return null;

  return (
    <div
      ref={cardRef}
      className="reader-link-preview"
      role="tooltip"
      aria-label={meta ? `第 ${meta.page} 页引用预览` : '正在加载引用预览'}
      style={{ left: pos.left, top: pos.top }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onClick={event => { event.stopPropagation(); onJump(); }}
    >
      <div className="reader-link-preview-head">
        <span>{meta ? `第 ${meta.page} 页 · 引用预览` : '正在预览目标位置…'}</span>
        <span className="reader-link-preview-hint">点击跳转</span>
      </div>
      <div className="reader-link-preview-body" style={{ width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT }}>
        <canvas ref={canvasRef} style={{ width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT, opacity: loading ? 0 : 1 }} />
        {loading && <div className="reader-link-preview-loading">载入预览中…</div>}
        {!loading && meta?.markerTop !== null && meta?.markerTop !== undefined && (
          <span className="reader-link-preview-line" style={{ top: meta.markerTop }} aria-hidden="true" />
        )}
      </div>
    </div>
  );
}
