import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { TextLayer, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from 'pdfjs-dist';
import type { Annotation, AnnotationRect } from '../../../shared/contracts';
import { fitScale, normalizeSelectionRects } from './geometry';
import type { TextMatch } from '../search/matching';
import { measureSearchHighlights, type SearchHighlight, type SearchTextLayer } from './search-highlights';

export interface TextSelection { page: number; quote: string; rects: AnnotationRect[] }
export type ZoomMode = 'width' | 'page' | number;
interface PageProps {
  document: PDFDocumentProxy; page: number; zoom: ZoomMode; available: { width: number; height: number };
  annotations: Annotation[]; selectedId: string | null;
  searchMatches: readonly TextMatch[]; activeSearchIndex: number; searchNavigationNonce: number;
  onSelection(selection: TextSelection | null): void; onRendered(scale: number): void;
}

export default function PdfPage({ document: pdf, page: pageNumber, zoom, available, annotations, selectedId, searchMatches, activeSearchIndex, searchNavigationNonce, onSelection, onRendered }: PageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const textHostRef = useRef<HTMLDivElement>(null);
  const barrier = useRef<Promise<void>>(Promise.resolve());
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');
  const [error, setError] = useState('');
  const searchableLayer = useRef<SearchTextLayer | null>(null);
  const [searchHighlights, setSearchHighlights] = useState<SearchHighlight[]>([]);

  useEffect(() => {
    let cancelled = false;
    let pdfPage: PDFPageProxy | undefined;
    let canvasTask: RenderTask | undefined;
    let textTask: TextLayer | undefined;
    let textPromise: Promise<unknown> | undefined;
    const previous = barrier.current;
    setStatus('loading'); setError(''); searchableLayer.current = null; setSearchHighlights([]);
    const work = (async () => {
      try {
        // Serialize release/repaint so PDF.js never reuses a still-rendering canvas or page.
        await previous;
        if (cancelled) return;
        pdfPage = await pdf.getPage(pageNumber);
        if (cancelled) return;
        const base = pdfPage.getViewport({ scale: 1, rotation: 0 });
        const scale = typeof zoom === 'number' ? zoom : fitScale(base, available, zoom);
        const viewport = pdfPage.getViewport({ scale, rotation: 0 });
        const stage = stageRef.current;
        const canvasHost = canvasHostRef.current;
        const textHost = textHostRef.current;
        if (!stage || !canvasHost || !textHost) return;
        const canvas = window.document.createElement('canvas');
        const textContainer = window.document.createElement('div');
        textContainer.className = 'textLayer';
        textLayerRef.current = textContainer;
        stage.style.width = viewport.width + 'px';
        stage.style.height = viewport.height + 'px';
        stage.style.setProperty('--total-scale-factor', String(scale * viewport.userUnit));
        stage.style.setProperty('--scale-round-x', '1px');
        stage.style.setProperty('--scale-round-y', '1px');
        // Limit backing-store pixels on very large pages while keeping CSS/text coordinates exact.
        const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(16000000 / (viewport.width * viewport.height)), 16384 / viewport.width, 16384 / viewport.height);
        canvas.width = Math.ceil(viewport.width * ratio);
        canvas.height = Math.ceil(viewport.height * ratio);
        canvas.style.width = viewport.width + 'px'; canvas.style.height = viewport.height + 'px';
        canvas.setAttribute('aria-hidden', 'true');
        canvasHost.replaceChildren(canvas); textHost.replaceChildren(textContainer);
        canvasTask = pdfPage.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
        // Attach a rejection handler immediately; text extraction may still be awaiting the worker.
        const canvasPromise = canvasTask.promise;
        void canvasPromise.catch(() => {});
        const content = await pdfPage.getTextContent();
        if (cancelled) return;
        const hasText = content.items.some(item => 'str' in item && item.str.trim().length > 0);
        textTask = new TextLayer({ textContentSource: content, container: textContainer, viewport });
        textPromise = textTask.render();
        await Promise.all([canvasPromise, textPromise]);
        if (cancelled) return;
        searchableLayer.current = { layer: textTask, items: content.items.filter(item => 'str' in item) };
        setStatus(hasText ? 'ready' : 'empty'); onRendered(scale);
      } catch (cause) {
        if (!cancelled) { setError(cause instanceof Error ? cause.message : String(cause)); setStatus('error'); }
      }
    })();
    barrier.current = work;
    return () => {
      cancelled = true;
      canvasTask?.cancel(); textTask?.cancel(); textLayerRef.current = null; searchableLayer.current = null;
      barrier.current = (async () => {
        await work;
        await Promise.allSettled([canvasTask?.promise, textPromise]);
        try { pdfPage?.cleanup(); } catch { /* Document destruction may have already released its page cache. */ }
      })();
    };
  }, [pdf, pageNumber, zoom, available.width, available.height, onRendered]);

  useEffect(() => {
    if (status !== 'ready' && status !== 'empty') return;
    if (!selectedId) return;
    const target = Array.from(stageRef.current?.querySelectorAll<HTMLElement>('[data-annotation-id]') ?? []).find(element => element.dataset.annotationId === selectedId);
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    stageRef.current?.focus({ preventScroll: true });
  }, [selectedId, status]);

  useEffect(() => {
    const stage = stageRef.current; const source = searchableLayer.current;
    if (status !== 'ready' || !stage || !source || !searchMatches.length) { setSearchHighlights([]); return; }
    // Measured after canvas + TextLayer completion; resize/zoom rerenders update the same normalized geometry.
    try { setSearchHighlights(measureSearchHighlights(source, searchMatches, stage)); }
    catch { setSearchHighlights([]); }
  }, [status, searchMatches, pageNumber]);
  useEffect(() => {
    if (!searchNavigationNonce || !searchHighlights.length) return;
    const marker = stageRef.current?.querySelector<HTMLElement>('[data-search-match="' + activeSearchIndex + '"]');
    marker?.scrollIntoView({ block: 'center', inline: 'nearest' });
    // Keep keyboard focus in searchbox/buttons; no focus move and no change to annotation selection.
  }, [searchNavigationNonce, activeSearchIndex, searchHighlights]);

  function captureSelection() {
    if (status !== 'ready') return;
    const selection = window.getSelection(); const textLayer = textLayerRef.current; const stage = stageRef.current;
    if (!selection || !textLayer || !stage || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!textLayer.contains(range.startContainer) || !textLayer.contains(range.endContainer)) return;
    const quote = selection.toString().replace(/\s+/g, ' ').trim();
    if (!quote) return;
    const rects = normalizeSelectionRects(Array.from(range.getClientRects()), stage.getBoundingClientRect());
    if (rects.length) onSelection({ page: pageNumber, quote, rects });
  }

  return <div className="reader-page-wrap">
    <div className="reader-page" ref={stageRef} role="region" aria-label={'PDF 第 ' + pageNumber + ' 页'} aria-busy={status === 'loading'} tabIndex={0}
      onPointerUp={captureSelection} onKeyUp={captureSelection}>
      <div className="reader-canvas-host" ref={canvasHostRef} />
      <div className="reader-text-host" ref={textHostRef} />
      {status === 'ready' && <div className="reader-search-layer" aria-hidden="true">
        {searchHighlights.map((highlight, index) => <span key={highlight.match + ':' + index} data-search-match={highlight.match} className={'reader-search-mark' + (highlight.match === activeSearchIndex ? ' is-active' : '')}
          style={{ left: highlight.rect.x * 100 + '%', top: highlight.rect.y * 100 + '%', width: highlight.rect.width * 100 + '%', height: highlight.rect.height * 100 + '%' }} />)}
      </div>}
      {(status === 'ready' || status === 'empty') && <div className="reader-mark-layer" aria-hidden="true">
        {annotations.flatMap(annotation => annotation.rects.map((rect, index) => <span key={annotation.id + ':' + index} data-annotation-id={annotation.id}
          className={'reader-mark reader-mark-' + annotation.color + (selectedId === annotation.id ? ' is-selected' : '')}
          style={{ left: rect.x * 100 + '%', top: rect.y * 100 + '%', width: rect.width * 100 + '%', height: rect.height * 100 + '%' } as CSSProperties} />))}
      </div>}
    </div>
    {status === 'loading' && <p className="reader-page-status" role="status">正在绘制第 {pageNumber} 页…</p>}
    {status === 'empty' && <p className="reader-page-status" role="status">此页没有可选择的文本，可能是扫描页。当前不提供 OCR。</p>}
    {status === 'error' && <p className="reader-page-status reader-error" role="alert">此页无法显示：{error}。可尝试切换页码或重新打开文献。</p>}
  </div>;
}
