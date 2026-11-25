import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { TextLayer, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from 'pdfjs-dist';
import type { Annotation, AnnotationRect, DocTranslatedBlock } from '../../../shared/contracts';
import { annotationStyle } from './annotation-edit';
import { PdfTranslationOverlay } from './PdfTranslationOverlay';
import { fitScale } from './geometry';
import { getCanvasBackingSize } from './reader-performance';
import { captureAnnotationSelection, type TextSelection } from './annotation-selection';
import { hitTestPageAnnotation, normalizeAreaRect, type ReaderRotation, type ReaderTool } from './reader-preferences';
import { extractPageLinks, hitTestPageLink, pdfLinkTooltip, type PdfPageLink } from './pdf-links';
import { registerTextLayerSelection } from './text-layer-selection';
export type { TextSelection } from './annotation-selection';
import type { TextMatch } from '../search/matching';
import { measureSearchHighlights, type SearchHighlight, type SearchTextLayer } from './search-highlights';

export type ZoomMode = 'width' | 'page' | number;
interface PageProps {
  document: PDFDocumentProxy; page: number; zoom: ZoomMode; available: { width: number; height: number };
  rotation?: ReaderRotation;
  tool?: ReaderTool;
  annotations: readonly Annotation[]; selectedId: string | null;
  annotationNavigationNonce?: number;
  aggregateSelection?: boolean;
  renderCanvas?: boolean;
  retainText?: boolean;
  onSelectionError?(error: string): void;
  searchMatches: readonly TextMatch[]; activeSearchIndex: number; searchNavigationNonce: number;
  onSelection(selection: TextSelection | null): void; onRendered(scale: number): void;
  onPageSize?(size: { width: number; height: number }): void;
  onNavigateToMarker?(marker: HTMLElement, kind: 'annotation' | 'search'): void;
  onAnnotationClick?(annotation: Annotation, point: { x: number; y: number }): void;
  onAnnotationContextMenu?(annotation: Annotation, point: { x: number; y: number }): void;
  onPageContextMenu?(page: number, point: { x: number; y: number }): void;
  onAreaSelection?(page: number, rect: AnnotationRect, point: { x: number; y: number }): void;
  onPdfLinkClick?(link: PdfPageLink): void;
  onPdfLinkHover?(info: { link: PdfPageLink; point: { x: number; y: number } } | null): void;
  linkTargetFlash?: { y: number; nonce: number } | null;
  translationOverlayMode?: 'off' | 'translated' | 'source-sync';
  translationBlocks?: readonly DocTranslatedBlock[];
  hoveredTranslationBlockId?: string | null;
  onHoverTranslationBlock?(blockId: string | null): void;
}

export default function PdfPage({ document: pdf, page: pageNumber, zoom, available, rotation = 0, tool = 'select', annotations, selectedId, annotationNavigationNonce, searchMatches, activeSearchIndex, searchNavigationNonce, onSelection, onRendered, onPageSize, onNavigateToMarker, onAnnotationClick, onAnnotationContextMenu, onPageContextMenu, onAreaSelection, onPdfLinkClick, onPdfLinkHover, linkTargetFlash = null, aggregateSelection = false, onSelectionError, renderCanvas = true, retainText = true, translationOverlayMode = 'off', translationBlocks = [], hoveredTranslationBlockId = null, onHoverTranslationBlock }: PageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const textHostRef = useRef<HTMLDivElement>(null);
  const canvasBarrier = useRef<Promise<void>>(Promise.resolve());
  const textBarrier = useRef<Promise<void>>(Promise.resolve());
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [source, setSource] = useState<{ page: PDFPageProxy; viewport: ReturnType<PDFPageProxy['getViewport']>; scale: number } | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');
  const [error, setError] = useState('');
  const [canvasStatus, setCanvasStatus] = useState<'loading' | 'ready' | 'deferred' | 'error'>('loading');
  const [canvasError, setCanvasError] = useState('');
  const searchableLayer = useRef<SearchTextLayer | null>(null);
  const [searchHighlights, setSearchHighlights] = useState<SearchHighlight[]>([]);
  const areaDrag = useRef<{ pointerId: number; start: { x: number; y: number } } | null>(null);
  const [areaPreview, setAreaPreview] = useState<AnnotationRect | null>(null);
  const [pageLinks, setPageLinks] = useState<PdfPageLink[]>([]);
  const [hoveredLink, setHoveredLink] = useState<PdfPageLink | null>(null);
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);
  // Numeric zoom and fit-width do not rebuild a live selection when only viewport height changes.
  const fitWidth = typeof zoom === 'number' ? 0 : available.width;
  const fitHeight = zoom === 'page' ? available.height : 0;
  useEffect(() => {
    let cancelled = false;
    let proxy: PDFPageProxy | undefined;
    setSource(null); setStatus('loading'); setError('');
    const work = (async () => {
      try {
        proxy = await pdf.getPage(pageNumber);
        if (cancelled) return;
        const base = proxy.getViewport({ scale: 1, rotation });
        onPageSize?.({ width: base.width, height: base.height });
        const scale = typeof zoom === 'number' ? zoom : fitScale(base, { width: fitWidth, height: fitHeight }, zoom);
        const viewport = proxy.getViewport({ scale, rotation });
        const stage = stageRef.current;
        if (!stage) return;
        stage.style.width = viewport.width + 'px'; stage.style.height = viewport.height + 'px';
        stage.style.setProperty('--total-scale-factor', String(scale * viewport.userUnit));
        stage.style.setProperty('--scale-round-x', '1px'); stage.style.setProperty('--scale-round-y', '1px');
        setSource({ page: proxy, viewport, scale }); onRendered(scale);
      } catch (cause) {
        if (!cancelled) { setError(cause instanceof Error ? cause.message : String(cause)); setStatus('error'); }
      }
    })();
    return () => {
      cancelled = true;
      // Cleanup waits for both independently cancellable jobs; no other page's TextLayer is cleared.
      void (async () => { await work; await Promise.allSettled([canvasBarrier.current, textBarrier.current]);
        try { proxy?.cleanup(); } catch { /* The document can already have been released. */ }
      })();
    };
  }, [pdf, pageNumber, zoom, rotation, fitWidth, fitHeight, onRendered, onPageSize]);

  useEffect(() => {
    let cancelled = false;
    let task: TextLayer | undefined;
    let container: HTMLDivElement | undefined;
    let unregisterSelection: (() => void) | undefined;
    const previous = textBarrier.current;
    textLayerRef.current = null; searchableLayer.current = null; setSearchHighlights([]);
    if (!source || !retainText) return;
    setStatus('loading'); setError('');
    const work = (async () => {
      try {
        await previous;
        if (cancelled || !textHostRef.current) return;
        container = window.document.createElement('div'); container.className = 'textLayer';
        textLayerRef.current = container; textHostRef.current.replaceChildren(container);
        const content = await source.page.getTextContent();
        if (cancelled) return;
        const hasText = content.items.some(item => 'str' in item && item.str.trim().length > 0);
        task = new TextLayer({ textContentSource: content, container, viewport: source.viewport });
        await task.render();
        if (cancelled) return;
        const endOfContent = window.document.createElement('div');
        endOfContent.className = 'endOfContent';
        container.append(endOfContent);
        unregisterSelection = registerTextLayerSelection(container, endOfContent);
        searchableLayer.current = { layer: task, items: content.items.filter(item => 'str' in item) };
        setStatus(hasText ? 'ready' : 'empty');
      } catch (cause) {
        if (!cancelled) { setError(cause instanceof Error ? cause.message : String(cause)); setStatus('error'); }
      }
    })();
    textBarrier.current = work;
    return () => {
      cancelled = true; unregisterSelection?.(); task?.cancel(); container?.remove(); textLayerRef.current = null; searchableLayer.current = null;
      textBarrier.current = work.then(() => undefined, () => undefined);
    };
  }, [source, retainText]);

  useEffect(() => {
    let cancelled = false;
    let task: RenderTask | undefined;
    let canvas: HTMLCanvasElement | undefined;
    const previous = canvasBarrier.current;
    if (!source || !renderCanvas) { setCanvasStatus(renderCanvas ? 'loading' : 'deferred'); return; }
    setCanvasStatus('loading'); setCanvasError('');
    const work = (async () => {
      try {
        await previous;
        if (cancelled || !canvasHostRef.current) return;
        const { viewport } = source;
        const backing = getCanvasBackingSize(viewport, window.devicePixelRatio || 1);
        canvas = window.document.createElement('canvas');
        canvas.width = backing.width; canvas.height = backing.height;
        canvas.style.width = viewport.width + 'px'; canvas.style.height = viewport.height + 'px';
        canvas.setAttribute('aria-hidden', 'true'); canvasHostRef.current.replaceChildren(canvas);
        task = source.page.render({ canvas, viewport, transform: [backing.scaleX, 0, 0, backing.scaleY, 0, 0] });
        await task.promise;
        if (!cancelled) setCanvasStatus('ready');
      } catch (cause) {
        if (!cancelled) { setCanvasError(cause instanceof Error ? cause.message : String(cause)); setCanvasStatus('error'); }
      }
    })();
    canvasBarrier.current = work;
    return () => {
      cancelled = true; task?.cancel();
      // Release before any replacement effects allocate, without touching retained text or its selection.
      if (canvas) { canvas.width = 0; canvas.height = 0; canvas.remove(); }
      canvasBarrier.current = work.then(() => undefined, () => undefined);
    };
  }, [source, renderCanvas]);

  useEffect(() => {
    let cancelled = false;
    setPageLinks([]); setHoveredLink(null);
    if (!source || (!retainText && !renderCanvas)) return;
    void source.page.getAnnotations({ intent: 'display' }).then(raw => {
      if (!cancelled && Array.isArray(raw)) setPageLinks(extractPageLinks(raw, source.viewport));
    }).catch(() => { if (!cancelled) setPageLinks([]); });
    return () => { cancelled = true; };
  }, [source, retainText, renderCanvas]);

  useEffect(() => {
    if (status !== 'ready' && status !== 'empty') return;
    if (!selectedId) return;
    const target = Array.from(stageRef.current?.querySelectorAll<HTMLElement>('[data-annotation-id]') ?? []).find(element => element.dataset.annotationId === selectedId);
    if (onNavigateToMarker) {
      if (target) onNavigateToMarker(target, 'annotation');
      return;
    }
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    stageRef.current?.focus({ preventScroll: true });
  }, [selectedId, status, annotationNavigationNonce, onNavigateToMarker]);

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
    if (marker && onNavigateToMarker) onNavigateToMarker(marker, 'search');
    else marker?.scrollIntoView({ block: 'center', inline: 'nearest' });
    // Keep keyboard focus in searchbox/buttons; no focus move and no change to annotation selection.
  }, [searchNavigationNonce, activeSearchIndex, searchHighlights, onNavigateToMarker]);

  function captureSelection() {
    if (aggregateSelection || tool !== 'select' || status !== 'ready' || !stageRef.current) return;
    const captured = captureAnnotationSelection(stageRef.current, window.getSelection());
    if (captured.error) onSelectionError?.(captured.error);
    else if (captured.selection) onSelection(captured.selection);
  }

  function handlePagePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button === 0) pointerDownPos.current = { x: event.clientX, y: event.clientY };
  }

  function handlePageMouseMove(event: ReactMouseEvent<HTMLDivElement>) {
    if (tool !== 'select' || !pageLinks.length || !stageRef.current || event.buttons !== 0) {
      if (hoveredLink) { setHoveredLink(null); onPdfLinkHover?.(null); }
      return;
    }
    const hit = hitTestPageLink(pageLinks, event.clientX, event.clientY, stageRef.current.getBoundingClientRect());
    if (hit?.id !== hoveredLink?.id) {
      setHoveredLink(hit);
      onPdfLinkHover?.(hit && hit.kind === 'internal' ? { link: hit, point: { x: event.clientX, y: event.clientY } } : null);
    }
  }

  function handlePageClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (tool !== 'select' || !stageRef.current) return;
    const down = pointerDownPos.current;
    pointerDownPos.current = null;
    if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
    const native = window.getSelection();
    if (native && !native.isCollapsed && native.toString().trim()) return;
    const stageRect = stageRef.current.getBoundingClientRect();
    const hitAnnotation = onAnnotationClick ? hitTestPageAnnotation(annotations, event.clientX, event.clientY, stageRect) : null;
    if (hitAnnotation && onAnnotationClick) {
      onAnnotationClick(hitAnnotation, { x: event.clientX, y: event.clientY });
      return;
    }
    if (onPdfLinkClick && pageLinks.length) {
      const hitLink = hitTestPageLink(pageLinks, event.clientX, event.clientY, stageRect);
      if (hitLink) {
        event.preventDefault();
        onPdfLinkClick(hitLink);
      }
    }
  }

  function handleContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
    if (!stageRef.current) return;
    const native = window.getSelection();
    if (native && !native.isCollapsed && native.toString().trim()) return;
    event.preventDefault();
    event.stopPropagation();
    const hit = hitTestPageAnnotation(annotations, event.clientX, event.clientY, stageRef.current.getBoundingClientRect());
    if (hit && onAnnotationContextMenu) onAnnotationContextMenu(hit, { x: event.clientX, y: event.clientY });
    else onPageContextMenu?.(pageNumber, { x: event.clientX, y: event.clientY });
  }

  function handleAreaPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (tool !== 'area' || event.button !== 0 || !stageRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    areaDrag.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY } };
    setAreaPreview(null);
  }
  function handleAreaPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = areaDrag.current;
    if (!drag || drag.pointerId !== event.pointerId || !stageRef.current) return;
    setAreaPreview(normalizeAreaRect(drag.start, { x: event.clientX, y: event.clientY }, stageRef.current.getBoundingClientRect()));
  }
  function handleAreaPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = areaDrag.current;
    if (!drag || drag.pointerId !== event.pointerId || !stageRef.current) return;
    areaDrag.current = null;
    const rect = normalizeAreaRect(drag.start, { x: event.clientX, y: event.clientY }, stageRef.current.getBoundingClientRect());
    setAreaPreview(null);
    if (rect) onAreaSelection?.(pageNumber, rect, { x: event.clientX, y: event.clientY });
  }

  return <div className="reader-page-wrap">
    <div className={'reader-page' + (hoveredLink ? ' is-link-hover' : '')} ref={stageRef} role="region" aria-label={'PDF 第 ' + pageNumber + ' 页'} aria-busy={(retainText && status === 'loading') || (renderCanvas && canvasStatus === 'loading')} tabIndex={0}
      title={hoveredLink ? pdfLinkTooltip(hoveredLink) : undefined}
      data-pdf-page-rendered={canvasStatus === 'ready' ? '' : undefined} data-pdf-canvas-state={canvasStatus} data-annotation-page={pageNumber} data-annotation-text-state={retainText ? status : 'unloaded'} data-pdf-link-count={pageLinks.length || undefined}
      onPointerDown={handlePagePointerDown} onPointerUp={captureSelection} onKeyUp={captureSelection} onMouseMove={handlePageMouseMove} onMouseLeave={() => { setHoveredLink(null); onPdfLinkHover?.(null); }} onClick={handlePageClick} onContextMenu={handleContextMenu}>
      <div className="reader-canvas-host" ref={canvasHostRef} />
      <div className="reader-text-host" ref={textHostRef} />
      {translationOverlayMode !== 'off' && translationBlocks.length > 0 && source && (
        <PdfTranslationOverlay
          mode={translationOverlayMode}
          blocks={translationBlocks}
          stageWidthPx={source.viewport.width}
          stageHeightPx={source.viewport.height}
          hoveredBlockId={hoveredTranslationBlockId}
          onHoverBlock={onHoverTranslationBlock}
        />
      )}
      {hoveredLink && <div className="reader-link-layer" aria-hidden="true">
        {hoveredLink.rects.map((rect, index) => (
          <span key={hoveredLink.id + ':' + index} className={'reader-link-hover-rect' + (hoveredLink.kind === 'external' ? ' is-external' : '')}
            style={{ left: rect.x * 100 + '%', top: rect.y * 100 + '%', width: rect.width * 100 + '%', height: rect.height * 100 + '%' }} />
        ))}
      </div>}
      {linkTargetFlash && <div key={'flash:' + linkTargetFlash.nonce} className="reader-link-target-flash" aria-hidden="true" style={{ top: Math.max(0, Math.min(96, linkTargetFlash.y * 100 - 1)) + '%' }} />}
      {status === 'ready' && <div className="reader-search-layer" aria-hidden="true">
        {searchHighlights.map((highlight, index) => <span key={highlight.match + ':' + index} data-search-match={highlight.match} className={'reader-search-mark' + (highlight.match === activeSearchIndex ? ' is-active' : '')}
          style={{ left: highlight.rect.x * 100 + '%', top: highlight.rect.y * 100 + '%', width: highlight.rect.width * 100 + '%', height: highlight.rect.height * 100 + '%' }} />)}
      </div>}
      {(status === 'ready' || status === 'empty') && <div className="reader-mark-layer" aria-hidden="true">
        {annotations.flatMap(annotation => {
          const style = annotationStyle(annotation);
          return annotation.rects.map((rect, index) => <span key={annotation.id + ':' + index} data-annotation-id={annotation.id} data-annotation-style={style}
            className={'reader-mark reader-mark-' + annotation.color + ' reader-style-' + style + (selectedId === annotation.id ? ' is-selected' : '')}
            style={{ left: rect.x * 100 + '%', top: rect.y * 100 + '%', width: rect.width * 100 + '%', height: rect.height * 100 + '%' } as CSSProperties} />);
        })}
      </div>}
      {(status === 'ready' || status === 'empty') && annotations.some(item => item.comment.trim().length > 0 && item.rects.length > 0) && (
        <div className="reader-pin-layer">
          {annotations.filter(item => item.comment.trim().length > 0 && item.rects.length > 0).map(annotation => {
            const anchor = annotation.rects[0];
            const leftPct = Math.min(98, (anchor.x + anchor.width) * 100);
            const topPct = Math.max(0.5, anchor.y * 100);
            return (
              <button
                key={'pin:' + annotation.id}
                type="button"
                className={'reader-comment-pin reader-pin-' + annotation.color + (selectedId === annotation.id ? ' is-selected' : '')}
                data-annotation-comment-pin={annotation.id}
                style={{ left: leftPct + '%', top: topPct + '%' }}
                title={'批注评论：' + annotation.comment.slice(0, 180)}
                aria-label={'查看第 ' + annotation.page + ' 页批注评论'}
                onClick={event => {
                  event.stopPropagation();
                  onAnnotationClick?.(annotation, { x: event.clientX, y: event.clientY });
                }}
              />
            );
          })}
        </div>
      )}
      {tool === 'area' && <div className="reader-area-overlay" aria-label={'在第 ' + pageNumber + ' 页拖动框选区域批注'}
        onPointerDown={handleAreaPointerDown} onPointerMove={handleAreaPointerMove} onPointerUp={handleAreaPointerUp} onPointerCancel={() => { areaDrag.current = null; setAreaPreview(null); }}>
        {areaPreview && <div className="reader-area-preview" style={{ left: areaPreview.x * 100 + '%', top: areaPreview.y * 100 + '%', width: areaPreview.width * 100 + '%', height: areaPreview.height * 100 + '%' }} />}
      </div>}
    </div>
    {((retainText && status === 'loading') || (renderCanvas && canvasStatus === 'loading')) && <p className="reader-page-status" role="status">正在载入第 {pageNumber} 页…</p>}
    {!renderCanvas && <p className="reader-page-status reader-page-deferred" role="status">第 {pageNumber} 页暂未绘制；滚动到此页后绘制。{retainText && status === 'ready' ? '正文选区仍保留。' : ''}</p>}
    {canvasStatus === 'error' && <p className="reader-page-status reader-error" role="alert">第 {pageNumber} 页绘制失败：{canvasError}。可尝试切换页码。</p>}
    {status === 'empty' && <p className="reader-page-status" role="status">此页没有可选择的文本，可能是扫描页。当前不提供 OCR。</p>}
    {status === 'error' && <p className="reader-page-status reader-error" role="alert">此页无法显示：{error}。可尝试切换页码或重新打开文献。</p>}
  </div>;
}
