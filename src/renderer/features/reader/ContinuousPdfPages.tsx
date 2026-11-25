import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { annotationSelectionPage, captureAnnotationSelection, extendRetainedAnnotationRange } from './annotation-selection';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Annotation, AnnotationRect, DocTranslatedBlock } from '../../../shared/contracts';
import type { PdfSearchMatch } from '../search/matching';
import PdfPage, { type TextSelection, type ZoomMode } from './PdfPage';
import type { PdfPageLink } from './pdf-links';
import type { ReaderRotation, ReaderTool } from './reader-preferences';
import { clampPage } from './geometry';
import {
  createContinuousLayout, DEFAULT_PAGE_SIZE, getAnchorOffset, getContinuousHeight, getPageAnchor, getPageAtOffset,
  getPageOffset, getContinuousPageRanges, pageScale, type ContinuousLayout, type ContinuousPageRanges, type PageAnchor, type PdfPageSize,
} from './continuous-pages';
import './continuous-pages.css';

interface Navigation { page: number; progress?: number; nonce: number }
interface SearchTarget { match: PdfSearchMatch; term: string; nonce: number }
export interface ContinuousPdfPagesProps {
  document: PDFDocumentProxy;
  viewportRef: RefObject<HTMLDivElement | null>;
  readingAnchor: RefObject<PageAnchor | null>;
  page: number;
  navigation: Navigation | null;
  scrollBlocked: boolean;
  zoom: ZoomMode;
  rotation?: ReaderRotation;
  tool?: ReaderTool;
  available: { width: number; height: number };
  annotations: readonly Annotation[];
  selectedId: string | null;
  searchMatches: readonly PdfSearchMatch[];
  searchTerm: string;
  searchTarget: SearchTarget | null;
  onPageChange(page: number): void;
  onSelection(selection: TextSelection | null): void;
  onSelectionError?(error: string): void;
  onRendered(scale: number): void;
  onAnnotationClick?(annotation: Annotation, point: { x: number; y: number }): void;
  onAnnotationContextMenu?(annotation: Annotation, point: { x: number; y: number }): void;
  onPageContextMenu?(page: number, point: { x: number; y: number }): void;
  onAreaSelection?(page: number, rect: AnnotationRect, point: { x: number; y: number }): void;
  onPdfLinkClick?(link: PdfPageLink): void;
  onPdfLinkHover?(info: { link: PdfPageLink; point: { x: number; y: number } } | null): void;
  linkTargetFlash?: { page: number; y: number; nonce: number } | null;
  translationViewMode?: 'off' | 'bilingual' | 'translated';
  translationPages?: Record<number, DocTranslatedBlock[]>;
  hoveredTranslationBlockId?: string | null;
  onHoverTranslationBlock?(blockId: string | null): void;
}

type MarkerKind = 'annotation' | 'search';
interface PageSizeCache { sizes: Map<number, PdfPageSize>; estimate: PdfPageSize | null }
const pageSizeCaches = new WeakMap<PDFDocumentProxy, Map<ReaderRotation, PageSizeCache>>();
const noAnnotations: readonly Annotation[] = [];
const noMatches: readonly PdfSearchMatch[] = [];
const noTranslatedBlocks: readonly DocTranslatedBlock[] = [];

interface ScrollState {
  document: PDFDocumentProxy;
  layout: ContinuousLayout;
  navigation: Navigation | null;
  search: SearchTarget | null;
  currentPage: number;
  pendingMarker: { page: number; kind: MarkerKind; target: string | number; offset: number } | null;
}
interface VisiblePages extends ContinuousPageRanges { page: number }

function byPage<T extends { page: number }>(items: readonly T[]): Map<number, T[]> {
  const index = new Map<number, T[]>();
  for (const item of items) {
    const existing = index.get(item.page);
    if (existing) existing.push(item);
    else index.set(item.page, [item]);
  }
  return index;
}

function newSearchTarget(target: SearchTarget | null, previous: SearchTarget | null): SearchTarget | null {
  if (!target || !previous) return target;
  const sameMatch = target.match.page === previous.match.page && target.match.start === previous.match.start && target.match.end === previous.match.end;
  return sameMatch && target.nonce === previous.nonce && target.term === previous.term ? null : target;
}

interface ContinuousPageProps extends Omit<Parameters<typeof PdfPage>[0], 'onPageSize' | 'onRendered' | 'onNavigateToMarker'> {
  top: number;
  height: number;
  width: number;
  bilingualSpread?: boolean;
  onPageSize(page: number, size: PdfPageSize): void;
  onRendered(page: number, scale: number): void;
  onNavigateToMarker(page: number, marker: HTMLElement, kind: MarkerKind): void;
}

const noopSelection = () => {};
const noopRendered = () => {};

function ContinuousPage({ top, height, width, bilingualSpread = false, onPageSize, onRendered, onNavigateToMarker, ...props }: ContinuousPageProps) {
  const { page } = props;
  // PdfPage's drawing effect depends on these callbacks. Keep them stable while scrolling.
  const measure = useCallback((size: PdfPageSize) => onPageSize(page, size), [onPageSize, page]);
  const rendered = useCallback((scale: number) => onRendered(page, scale), [onRendered, page]);
  const navigate = useCallback((marker: HTMLElement, kind: MarkerKind) => onNavigateToMarker(page, marker, kind), [onNavigateToMarker, page]);
  return <div className={'reader-continuous-page' + (bilingualSpread ? ' is-bilingual-row' : '')} data-pdf-page="" data-page-number={page} style={{ top, height }}>
    <div className="reader-continuous-placeholder" aria-hidden="true" data-pdf-page-placeholder="">
      <div style={{ width: bilingualSpread ? width * 2 + 16 : width }} />
    </div>
    <span className="reader-continuous-page-label">第 {page} 页{bilingualSpread ? ' · 原文 / 译文对照' : ''}</span>
    {bilingualSpread ? (
      <div className="reader-bilingual-spread-row">
        <PdfPage
          {...props}
          translationOverlayMode="source-sync"
          onPageSize={measure}
          onRendered={rendered}
          onNavigateToMarker={navigate}
        />
        <PdfPage
          {...props}
          annotations={noAnnotations}
          selectedId={null}
          searchMatches={noMatches}
          activeSearchIndex={-1}
          searchNavigationNonce={0}
          retainText={false}
          linkTargetFlash={null}
          translationOverlayMode="translated"
          onSelection={noopSelection}
          onRendered={noopRendered}
        />
      </div>
    ) : (
      <PdfPage {...props} onPageSize={measure} onRendered={rendered} onNavigateToMarker={navigate} />
    )}
  </div>;
}

export default function ContinuousPdfPages({
  document: pdf, viewportRef, readingAnchor, scrollBlocked, page, navigation, zoom, rotation = 0, tool = 'select', available, annotations, selectedId,
  searchMatches, searchTerm, searchTarget, onPageChange, onSelection, onSelectionError, onRendered,
  onAnnotationClick, onAnnotationContextMenu, onPageContextMenu, onAreaSelection, onPdfLinkClick, onPdfLinkHover, linkTargetFlash = null,
  translationViewMode = 'off', translationPages, hoveredTranslationBlockId = null, onHoverTranslationBlock,
}: ContinuousPdfPagesProps) {
  const cache = useMemo(() => {
    let byRotation = pageSizeCaches.get(pdf);
    if (!byRotation) { byRotation = new Map(); pageSizeCaches.set(pdf, byRotation); }
    let previous = byRotation.get(rotation);
    if (!previous) { previous = { sizes: new Map(), estimate: null }; byRotation.set(rotation, previous); }
    return previous;
  }, [pdf, rotation]);
  const [sizeVersion, setSizeVersion] = useState(0);
  const bilingualSpread = translationViewMode === 'bilingual';
  const effectiveAvailable = useMemo(
    () => (bilingualSpread ? { width: Math.max(260, Math.floor((available.width - 28) / 2)), height: available.height } : available),
    [available, bilingualSpread],
  );
  const { width, height } = effectiveAvailable;
  const fallbackSize = rotation === 90 || rotation === 270 ? { width: DEFAULT_PAGE_SIZE.height, height: DEFAULT_PAGE_SIZE.width } : DEFAULT_PAGE_SIZE;
  const layout = useMemo(() => createContinuousLayout(pdf.numPages, cache.sizes, cache.estimate ?? fallbackSize, { width, height }, zoom),
    [pdf, cache, sizeVersion, width, height, zoom, fallbackSize]);
  const annotationsByPage = useMemo(() => byPage(annotations), [annotations]);
  const matchesByPage = useMemo(() => byPage(searchMatches), [searchMatches]);
  const selectedPage = selectedId ? annotations.find(annotation => annotation.id === selectedId)?.page : undefined;
  const search = searchTarget?.term === searchTerm ? searchTarget : null;
  const [visible, setVisible] = useState<VisiblePages>(() => {
    const offset = getAnchorOffset(layout, readingAnchor.current ?? { page, progress: 0, gapOffset: 0 });
    return { page: getPageAtOffset(layout, offset), ...getContinuousPageRanges(layout, offset, height) };
  });
  const flowRef = useRef<HTMLDivElement>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<number | null>(null);
  const selectionEnvelope = useRef<{ anchor: number; range: { first: number; last: number } } | null>(null);
  const gesture = useRef<{ anchor: number | null; pointer: boolean; shift: boolean }>({ anchor: null, pointer: false, shift: false });
  const toolRef = useRef(tool); toolRef.current = tool;
  const selectionObserver = useRef({ onSelection, onSelectionError }); selectionObserver.current = { onSelection, onSelectionError };
  // Keep the origin and intervening pages mounted during native drag/Shift selection, not the whole document.
  useEffect(() => {
    const root = flowRef.current;
    if (!root) return;
    const begin = (anchor: number | null) => {
      if (gesture.current.anchor !== anchor) selectionEnvelope.current = null;
      gesture.current.anchor = anchor; setSelectionAnchor(anchor);
    };
    const capture = () => {
      if (toolRef.current !== 'select') return;
      const result = captureAnnotationSelection(root, window.getSelection());
      if (result.error) selectionObserver.current.onSelectionError?.(result.error);
      else if (result.selection) selectionObserver.current.onSelection(result.selection);
    };
    const pointerDown = (event: PointerEvent) => {
      if (toolRef.current !== 'select' || event.button !== 0 || scrollBlockedRef.current) return;
      const target = event.target;
      const anchor = target instanceof Node ? annotationSelectionPage(root, target) : null;
      if (anchor === null) return;
      selectionEnvelope.current = null; gesture.current.pointer = true; begin(anchor);
    };
    const pointerUp = () => {
      if (!gesture.current.pointer) return;
      gesture.current.pointer = false;
      if (!scrollBlockedRef.current) capture();
      if (window.getSelection()?.isCollapsed) begin(null);
    };
    const keyDown = (event: globalThis.KeyboardEvent) => {
      if (!event.shiftKey || scrollBlockedRef.current) return;
      const anchor = annotationSelectionPage(root, window.getSelection()?.anchorNode ?? null);
      if (anchor === null) return;
      gesture.current.shift = true; begin(anchor);
    };
    const keyUp = (event: globalThis.KeyboardEvent) => {
      if (!gesture.current.shift || !['Shift', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
      if (!scrollBlockedRef.current) capture();
      if (!event.shiftKey) gesture.current.shift = false;
    };
    const selectionChange = () => {
      if (gesture.current.pointer || gesture.current.shift) return;
      const native = window.getSelection();
      if (!native || native.isCollapsed || annotationSelectionPage(root, native.anchorNode) === null) begin(null);
    };
    const cancel = () => { gesture.current.pointer = false; gesture.current.shift = false; selectionChange(); };
    root.addEventListener('pointerdown', pointerDown);
    window.addEventListener('pointerup', pointerUp);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    document.addEventListener('selectionchange', selectionChange);
    return () => {
      root.removeEventListener('pointerdown', pointerDown); window.removeEventListener('pointerup', pointerUp);
      window.removeEventListener('pointercancel', cancel); window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', keyDown); window.removeEventListener('keyup', keyUp);
      document.removeEventListener('selectionchange', selectionChange);
    };
  }, [pdf]);
  const visibleRef = useRef(visible);
  const savedOffset = useRef(0);
  const scrollBlockedRef = useRef(scrollBlocked); scrollBlockedRef.current = scrollBlocked;
  const state = useRef<ScrollState | null>(null);
  const observers = useRef({ onPageChange, onRendered });
  const publishedScale = useRef<number | undefined>(undefined);
  const publishScale = useCallback((scale: number) => {
    if (publishedScale.current === scale) return;
    publishedScale.current = scale;
    observers.current.onRendered(scale);
  }, []);

  const recordSize = useCallback((pageNumber: number, size: PdfPageSize) => {
    if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) return;
    if (cache.sizes.has(pageNumber)) return;
    cache.sizes.set(pageNumber, size);
    // Seed the estimated document shape from an ordinary page. A tiny insert or foldout
    // must not skew the estimate for thousands of yet-unmeasured pages.
    const aspect = size.width / size.height;
    if (!cache.estimate && size.height >= 250 && size.height <= 1400 && aspect >= 0.5 && aspect <= 2) cache.estimate = size;
    setSizeVersion(version => version + 1);
  }, [cache]);

  const reportRendered = useCallback((pageNumber: number, scale: number) => {
    if (state.current?.currentPage === pageNumber) publishScale(scale);
  }, [publishScale]);

  const syncViewport = useCallback((element: HTMLDivElement) => {
    const current = state.current;
    if (!current || scrollBlockedRef.current) return;
    const offset = element.scrollTop;
    readingAnchor.current = getPageAnchor(current.layout, offset);
    if (current.pendingMarker && Math.abs(current.pendingMarker.offset - offset) > 1) current.pendingMarker = null;
    const currentPage = getPageAtOffset(current.layout, offset);
    const ranges = getContinuousPageRanges(current.layout, offset, element.clientHeight);
    const previous = visibleRef.current;
    if (previous.page !== currentPage || previous.renderRange.first !== ranges.renderRange.first || previous.renderRange.last !== ranges.renderRange.last || previous.visibleRange.first !== ranges.visibleRange.first || previous.visibleRange.last !== ranges.visibleRange.last) {
      visibleRef.current = { page: currentPage, ...ranges };
      setVisible(visibleRef.current);
    }
    if (current.currentPage !== currentPage) {
      current.currentPage = currentPage;
      observers.current.onPageChange(currentPage);
    }
  }, [readingAnchor]);

  useLayoutEffect(() => {
    observers.current = { onPageChange, onRendered };
    const element = viewportRef.current;
    if (!element) return;
    let current = state.current;
    if (scrollBlocked && current) {
      // Freeze the page-relative anchor through flush + snapshot, even if page sizes settle.
      element.scrollTop = getAnchorOffset(layout, readingAnchor.current ?? getPageAnchor(current.layout, savedOffset.current));
      current.layout = layout;
      savedOffset.current = element.scrollTop;
      return;
    }
    const fresh = current?.document !== pdf;
    if (fresh || !current) {
      const offset = getAnchorOffset(layout, readingAnchor.current ?? { page, progress: 0, gapOffset: 0 });
      const initialPage = getPageAtOffset(layout, offset);
      state.current = current = { document: pdf, layout, navigation, search, currentPage: clampPage(page, pdf.numPages), pendingMarker: null };
      element.scrollTop = offset;
      if (search?.match.page === initialPage) {
        current.pendingMarker = { page: initialPage, kind: 'search', target: search.nonce, offset: element.scrollTop };
      }
      publishedScale.current = undefined;
    } else {
      const previousNavigation = current.navigation;
      const nextNavigation = navigation && (!previousNavigation || navigation.nonce !== previousNavigation.nonce || navigation.page !== previousNavigation.page)
        ? navigation : null;
      const nextSearch = newSearchTarget(search, current.search);
      current.navigation = navigation;
      current.search = search;
      if (nextNavigation || nextSearch) {
        const targetPage = clampPage(nextNavigation?.page ?? nextSearch?.match.page ?? page, pdf.numPages);
        const progress = nextNavigation?.progress ?? 0;
        element.scrollTop = progress > 0
          ? getAnchorOffset(layout, { page: targetPage, progress, gapOffset: 0 })
          : getPageOffset(layout, targetPage);
        if (nextNavigation) element.scrollLeft = 0;
        if (nextSearch && nextSearch.match.page === targetPage) {
          current.pendingMarker = { page: targetPage, kind: 'search', target: nextSearch.nonce, offset: element.scrollTop };
        } else if (nextNavigation && selectedPage === targetPage && selectedId) {
          current.pendingMarker = { page: targetPage, kind: 'annotation', target: selectedId, offset: element.scrollTop };
        } else current.pendingMarker = null;
      } else if (current.layout !== layout) {
        const position = element.scrollTop;
        // A shrinking flow can clamp the DOM offset before effects run. In that case,
        // restore the page anchor from the last known position instead of the new limit.
        const atScrollLimit = Math.abs(position - (element.scrollHeight - element.clientHeight)) <= 1;
        const offset = atScrollLimit ? Math.max(position, savedOffset.current) : position;
        if (current.pendingMarker && Math.abs(current.pendingMarker.offset - offset) > 1) current.pendingMarker = null;
        element.scrollTop = getAnchorOffset(layout, getPageAnchor(current.layout, offset));
        if (current.pendingMarker) current.pendingMarker.offset = element.scrollTop;
      }
      if (current.pendingMarker?.kind === 'search' && current.pendingMarker.target !== search?.nonce) current.pendingMarker = null;
      if (current.pendingMarker?.kind === 'annotation' && current.pendingMarker.target !== selectedId) current.pendingMarker = null;
      current.layout = layout;
    }
    savedOffset.current = element.scrollTop;
    syncViewport(element);
    // A page already drawn in overscan does not call PdfPage.onRendered again when it becomes current.
    const size = cache.sizes.get(current.currentPage);
    if (size) publishScale(pageScale(size, effectiveAvailable, zoom));
  });

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    let frame = 0;
    const onScroll = () => {
      if (scrollBlockedRef.current) {
        element.scrollTop = savedOffset.current;
        return;
      }
      // Capture raw position immediately, including native scrollIntoView, before a resize commit can clamp it.
      savedOffset.current = element.scrollTop;
      // Capture before the scheduled frame: switching tabs can unmount canvases immediately.
      if (state.current) readingAnchor.current = getPageAnchor(state.current.layout, element.scrollTop);
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        syncViewport(element);
      });
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => { element.removeEventListener('scroll', onScroll); cancelAnimationFrame(frame); };
  }, [pdf, readingAnchor, syncViewport, viewportRef]);

  const navigateToMarker = useCallback((pageNumber: number, marker: HTMLElement, kind: MarkerKind) => {
    if (scrollBlockedRef.current) return;
    const current = state.current;
    const pending = current?.pendingMarker;
    const element = viewportRef.current;
    if (!current || !pending || pending.page !== pageNumber || pending.kind !== kind || !element) return;
    // A wheel/trackpad scroll can precede the scheduled scroll frame.
    if (Math.abs(element.scrollTop - pending.offset) > 1) { current.pendingMarker = null; return; }
    current.pendingMarker = null;
    const target = marker.getBoundingClientRect();
    const viewport = element.getBoundingClientRect();
    const top = element.scrollTop + (target.top + target.height / 2) - (viewport.top + element.clientTop + element.clientHeight / 2);
    // Keep the destination page current, even for matches near the beginning of a short page.
    element.scrollTop = Math.max(getPageOffset(current.layout, pageNumber), top);
    const left = viewport.left + element.clientLeft;
    const right = left + element.clientWidth;
    if (target.left < left) element.scrollLeft += target.left - left;
    else if (target.right > right) element.scrollLeft += target.right - right;
    if (kind === 'annotation') marker.closest<HTMLElement>('.reader-page')?.focus({ preventScroll: true });
    savedOffset.current = element.scrollTop;
    syncViewport(element);
  }, [syncViewport, viewportRef]);

  const retained = selectionAnchor === null ? null : extendRetainedAnnotationRange(selectionAnchor, visible.visibleRange, selectionEnvelope.current?.anchor === selectionAnchor ? selectionEnvelope.current.range : null);
  // Commit only after rendering: abandoned concurrent renders must not extend the retained DOM window.
  useLayoutEffect(() => { selectionEnvelope.current = retained && selectionAnchor !== null ? { anchor: selectionAnchor, range: retained } : null; });
  const mountedPages = new Set<number>();
  const textPages = new Set<number>();
  if (retained) for (let number = retained.first; number <= retained.last; number++) textPages.add(number);
  // At most 20 true TextLayers. A long gesture keeps its origin/intervening pages; canvases still use only renderRange.
  for (let number = visible.renderRange.first; number <= visible.renderRange.last && textPages.size < 20; number++) textPages.add(number);
  for (const range of [visible.placeholderRange, ...(retained ? [retained] : [])]) {
    for (let number = Math.max(1, range.first); number <= Math.min(range.last, layout.count); number++) mountedPages.add(number);
  }
  const pages = [];
  for (const pageNumber of [...mountedPages].sort((a, b) => a - b)) {
    const size = cache.sizes.get(pageNumber) ?? cache.estimate ?? DEFAULT_PAGE_SIZE;
    const matches = matchesByPage.get(pageNumber) ?? noMatches;
    const target = search?.match.page === pageNumber ? search.match : null;
    const targetIndex = target ? matches.findIndex(match => match.start === target.start && match.end === target.end) : -1;
    const activeSearchIndex = targetIndex >= 0 ? targetIndex : (pageNumber === visible.page && matches.length ? 0 : -1);
    const renderCanvas = pageNumber >= visible.renderRange.first && pageNumber <= visible.renderRange.last;
    const retainText = textPages.has(pageNumber);
    if (!renderCanvas && !retainText) {
      const scaledWidth = size.width * pageScale(size, effectiveAvailable, zoom);
      pages.push(<div key={pageNumber} className="reader-continuous-page reader-continuous-page-deferred" data-pdf-page="" data-page-number={pageNumber} data-pdf-page-deferred="" style={{ top: getPageOffset(layout, pageNumber), height: layout.heights[pageNumber - 1] }} role="region" aria-label={'PDF 第 ' + pageNumber + ' 页（暂未绘制）'}>
        <div className="reader-continuous-placeholder" aria-hidden="true" data-pdf-page-placeholder=""><div style={{ width: bilingualSpread ? scaledWidth * 2 + 16 : scaledWidth }} /></div>
        <span className="reader-continuous-page-label">第 {pageNumber} 页 · 暂未绘制，滚动到此页后绘制</span>
      </div>);
      continue;
    }
    const pageBlocks = translationPages?.[pageNumber] ?? noTranslatedBlocks;
    pages.push(<ContinuousPage key={pageNumber} document={pdf} page={pageNumber} zoom={zoom} rotation={rotation} tool={tool} available={effectiveAvailable} renderCanvas={renderCanvas} retainText={retainText}
      bilingualSpread={bilingualSpread}
      translationOverlayMode={translationViewMode === 'translated' ? 'translated' : 'off'}
      translationBlocks={pageBlocks}
      hoveredTranslationBlockId={hoveredTranslationBlockId}
      onHoverTranslationBlock={onHoverTranslationBlock}
      top={getPageOffset(layout, pageNumber)} height={layout.heights[pageNumber - 1]} width={size.width * pageScale(size, effectiveAvailable, zoom)}
      annotations={annotationsByPage.get(pageNumber) ?? noAnnotations} selectedId={selectedPage === pageNumber ? selectedId : null}
      annotationNavigationNonce={navigation?.nonce} searchMatches={matches} activeSearchIndex={activeSearchIndex}
      searchNavigationNonce={targetIndex >= 0 ? search?.nonce ?? 0 : 0}
      onPageSize={recordSize} onRendered={reportRendered} onNavigateToMarker={navigateToMarker} onSelection={onSelection}
      onAnnotationClick={onAnnotationClick} onAnnotationContextMenu={onAnnotationContextMenu} onPageContextMenu={onPageContextMenu} onAreaSelection={onAreaSelection}
      onPdfLinkClick={onPdfLinkClick} onPdfLinkHover={onPdfLinkHover} linkTargetFlash={linkTargetFlash?.page === pageNumber ? { y: linkTargetFlash.y, nonce: linkTargetFlash.nonce } : null} aggregateSelection />);
  }
  const lastOffset = getPageOffset(layout, layout.count);
  // Use the same 24px top and bottom inset as .reader-viewport and fitScale.
  const flowHeight = getContinuousHeight(layout, Math.max(0, height - 48));
  return <div ref={flowRef} className="reader-continuous-pages" data-continuous-pages=""
    style={{ height: flowHeight, minHeight: 'calc(100% + ' + lastOffset + 'px)' }}>
    {pages}
  </div>;
}
