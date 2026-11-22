import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type { ReaderRotation } from './reader-preferences';

interface ThumbProps {
  document: PDFDocumentProxy;
  pageNumber: number;
  active: boolean;
  annotationCount: number;
  rotation: ReaderRotation;
  disabled: boolean;
  onSelect(page: number): void;
}

function ThumbnailItem({ document: pdf, pageNumber, active, annotationCount, rotation, disabled, onSelect }: ThumbProps) {
  const hostRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: '160px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    void (async () => {
      try {
        const proxy = await pdf.getPage(pageNumber);
        if (cancelled) return;
        const base = proxy.getViewport({ scale: 1, rotation });
        const targetWidth = 136;
        const scale = targetWidth / Math.max(1, base.width);
        const viewport = proxy.getViewport({ scale, rotation });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.max(1, Math.round(viewport.width * dpr));
        canvas.height = Math.max(1, Math.round(viewport.height * dpr));
        canvas.style.width = Math.round(viewport.width) + 'px';
        canvas.style.height = Math.round(viewport.height) + 'px';
        task = proxy.render({ canvas, viewport, transform: [dpr, 0, 0, dpr, 0, 0] });
        await task.promise;
      } catch { /* ignore cancelled render */ }
    })();
    return () => { cancelled = true; task?.cancel(); };
  }, [pdf, pageNumber, visible, rotation]);

  return (
    <button
      ref={hostRef}
      type="button"
      className={'reader-thumb-item' + (active ? ' is-active' : '')}
      disabled={disabled}
      aria-current={active ? 'page' : undefined}
      onClick={() => onSelect(pageNumber)}
    >
      <span className="reader-thumb-frame">
        <canvas ref={canvasRef} aria-hidden="true" />
      </span>
      <span className="reader-thumb-meta">
        <span>第 {pageNumber} 页</span>
        {annotationCount > 0 && <span className="reader-thumb-badge" title={annotationCount + ' 条批注'}>{annotationCount}</span>}
      </span>
    </button>
  );
}

interface ReaderThumbnailsProps {
  document: PDFDocumentProxy | null;
  currentPage: number;
  annotationCounts: ReadonlyMap<number, number>;
  rotation: ReaderRotation;
  disabled: boolean;
  onSelectPage(page: number): void;
}

export function ReaderThumbnails({ document: pdf, currentPage, annotationCounts, rotation, disabled, onSelectPage }: ReaderThumbnailsProps) {
  if (!pdf) return <p className="reader-muted">正在准备缩略图…</p>;
  return (
    <div className="reader-thumb-list" role="list" aria-label="页面缩略图">
      {Array.from({ length: pdf.numPages }, (_, index) => {
        const number = index + 1;
        return (
          <div key={number} role="listitem">
            <ThumbnailItem
              document={pdf}
              pageNumber={number}
              active={number === currentPage}
              annotationCount={annotationCounts.get(number) ?? 0}
              rotation={rotation}
              disabled={disabled}
              onSelect={onSelectPage}
            />
          </div>
        );
      })}
    </div>
  );
}
