import { useConfirm } from '../library/ConfirmDialog';
import { canFocus, createFocusHandoff, nextCardTarget, type FocusHandoff } from '../library/library-a11y';
import { ResizeHandle, usePanelWidth, useWindowWidth } from '../library/ResizablePanel';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type Ref } from 'react';
import { type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist';
import { loadPdfDocument } from '../search/pdf-text';
import { usePdfSearch } from '../search/use-pdf-search';
import { MAX_SEARCH_MATCHES, type PdfSearchMatch } from '../search/matching';
import viewerCss from 'pdfjs-dist/web/pdf_viewer.css?inline';
import type { AgentImageAttachment, AiAssistantKind, AiAssistantResult, Annotation, AnnotationRect, AnnotationStyle, DocTranslatedBlock, DocTranslationEngineId, ExportTranslatedPdfPage, Note, PdfReaderProps, TranslatedPdfExportMode, TranslationSettings, TranslationTargetLang } from '../../../shared/contracts';
import { TRANSLATION_PROVIDERS } from '../../../shared/translation';
import { analyzePdfPageProxy, renderPdfPageForExport } from './pdf-page-extract';
import { annotationFragments, annotationPageLabel, annotationSelectionError, sameAnnotationSelection, saveAnnotationSelection } from './annotation-selection';
import { annotationEditConflict, annotationEditConflictMessage, annotationStyle, applyAnnotationEditResult, createAnnotationEditDraft, filterAnnotations, hasAnnotationEditChanges, sameAnnotation, saveAnnotationEdit, type AnnotationEditDraft, type AnnotationFilters } from './annotation-edit';
import ReaderNotes from './ReaderNotes';
import { ReaderIcon } from './ReaderIcons';
import { ReaderAnnotationBubble, ReaderSelectionPopover, type AreaVisionAction, type FloatingPoint } from './ReaderSelectionPopover';
import { ReaderContextMenu, type ReaderContextTarget } from './ReaderContextMenu';
import { ReaderThumbnails } from './ReaderThumbnails';
import { ReaderLinkPreview } from './ReaderLinkPreview';
import { ReaderAiPanel, ReaderTranslationPanel } from './ReaderSideTools';
import { ANNOTATION_COLORS, ANNOTATION_STYLE_LABELS, createPageHistory, formatNoteExcerpt, formatPaperMarkdownSummary, formatSelectionCitation, loadAnnotationRibbonOpen, loadReaderTheme, nextRotation, pushPageHistory, READER_THEMES, saveAnnotationRibbonOpen, saveReaderTheme, stepPageHistory, zoomByWheelDelta, type PageHistoryState, type ReaderRotation, type ReaderTheme, type ReaderTool, type ReaderViewMode } from './reader-preferences';
import { shouldProtectReaderExit, unsavedReaderContent } from './reader-guards';
import { canSaveNoteDraft, createNoteDraft, hasNoteDraftChanges, type NoteDraft } from './note-draft';
import { readerNoteAsNew, readerNoteConflict, readerNoteConflictMessage, reconcileReaderNoteDraft, saveReaderNoteDraft } from './reader-note-version';
import PdfPage, { type TextSelection, type ZoomMode } from './PdfPage';
import { resolvePdfDestination, type PdfPageLink } from './pdf-links';
import ContinuousPdfPages from './ContinuousPdfPages';
import type { PageAnchor } from './continuous-pages';
import { createReaderPositionQueue } from './reader-position';
import { createReaderNavigationGate } from './reader-navigation';
import { clampPage } from './geometry';
import './reader.css';

const scopedViewerCss = '@scope (.qidu-reader) {\n' + viewerCss + '\n}';
const colorLabels: Record<Annotation['color'], string> = { yellow: '浅黄', green: '松绿', blue: '淡蓝', pink: '粉红' };
interface OutlineItem { title: string; dest: string | unknown[] | null; items: OutlineItem[] }
function parseOutline(input: unknown, depth = 0): OutlineItem[] {
  if (!Array.isArray(input) || depth > 30) return [];
  return input.flatMap((value: unknown) => {
    if (!value || typeof value !== 'object' || !('title' in value) || typeof value.title !== 'string') return [];
    const dest = 'dest' in value && (typeof value.dest === 'string' || Array.isArray(value.dest)) ? value.dest : null;
    return [{ title: value.title, dest, items: parseOutline('items' in value ? value.items : [], depth + 1) }];
  });
}
function errorText(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim() || raw;
}
function selectionBoundingPoint(): FloatingPoint | null {
  const native = window.getSelection();
  if (!native || native.isCollapsed || native.rangeCount === 0) return null;
  const rect = native.getRangeAt(0).getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return { x: rect.left + rect.width / 2, y: rect.top, bottom: rect.bottom };
}
function copyTextToClipboard(value: string): void {
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(value).catch(() => {});
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try { document.execCommand('copy'); } finally { textarea.remove(); }
}

export interface ReaderSessionState { busy: boolean; dirty: boolean }
export interface ReaderSessionHandle {
  isBusy(): boolean;
  unsavedContent(): string[];
  flushPosition(): Promise<void>;
}
/** Local extensions keep the public single-document contract unchanged. */
export interface RetainedPdfReaderProps extends PdfReaderProps {
  active?: boolean;
  sessionAvailable?: boolean;
  workspaceBlocked?: boolean;
  searchNonce?: number;
  handoffAgentSession?: { sessionId: string; nonce: number };
  handoffBilingual?: { nonce: number };
  retainOnReturn?: boolean;
  idPrefix?: string;
  sessionRef?: Ref<ReaderSessionHandle>;
  onSessionStateChange?(state: ReaderSessionState): void;
  onSearchAcademic?(query: string): void;
  onOpenSettings?(): void;
  onOpenOtherPaper?(paperId: string, page: number, sessionId: string | null, openBilingual?: boolean): void;
}

/** A keyed session ensures every async completion remains bound to the original paper/hash. */
export default function PdfReader(props: RetainedPdfReaderProps) {
  return <ReaderSession key={props.paper.id + ':' + props.paper.sha256} {...props} />;
}

function ReaderSession({ paper, annotations, notes, api, onChanged, onClose, onSearchAcademic, onOpenSettings, onOpenOtherPaper, jumpToPage, initialSearch, active = true, sessionAvailable = true, workspaceBlocked = false, searchNonce, handoffAgentSession, handoffBilingual, retainOnReturn = false, idPrefix, sessionRef, onSessionStateChange }: RetainedPdfReaderProps) {
  const confirmAction = useConfirm();
  const activeRef = useRef(active); activeRef.current = active;
  const availableRef = useRef(sessionAvailable); availableRef.current = sessionAvailable && !workspaceBlocked;
  const writableRef = useRef(sessionAvailable); writableRef.current = sessionAvailable;
  const navigationGate = useRef<ReturnType<typeof createReaderNavigationGate> | null>(null);
  if (!navigationGate.current) navigationGate.current = createReaderNavigationGate();
  // Synchronous eligibility changes invalidate pending work even across A → B → A.
  navigationGate.current.setAvailable(active && sessionAvailable && !workspaceBlocked);
  const stateListener = useRef(onSessionStateChange); stateListener.current = onSessionStateChange;
  const domId = (name: string) => idPrefix ? idPrefix + '-' + name : name;
  const windowWidth = useWindowWidth();
  const outlineWidth = usePanelWidth('reader-outline', 240, 180, Math.min(380, windowWidth - 360));
  const notesWidth = usePanelWidth('reader-notes', 340, 280, Math.min(560, windowWidth - 360));
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const search = usePdfSearch(pdf, initialSearch, { active: active && sessionAvailable, blocked: workspaceBlocked });
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const outlineToggleRef = useRef<HTMLButtonElement>(null);
  const annotationToggleRef = useRef<HTMLButtonElement>(null);
  const notesToggleRef = useRef<HTMLButtonElement>(null);
  const translateToggleRef = useRef<HTMLButtonElement>(null);
  const aiToggleRef = useRef<HTMLButtonElement>(null);
  const [showSearch, setShowSearch] = useState(Boolean(initialSearch?.trim()));
  const [searchTarget, setSearchTarget] = useState<{ match: PdfSearchMatch; term: string; nonce: number } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [page, setPage] = useState(Math.max(1, paper.lastPage || 1));
  const [pageInput, setPageInput] = useState(String(Math.max(1, paper.lastPage || 1)));
  const [zoom, setZoom] = useState<ZoomMode>('width');
  const [readingMode, setReadingMode] = useState<ReaderViewMode>('continuous');
  const [rotation, setRotation] = useState<ReaderRotation>(0);
  const [tool, setTool] = useState<ReaderTool>('select');
  const [spacePanning, setSpacePanning] = useState(false);
  const effectiveTool: ReaderTool = spacePanning ? 'hand' : tool;
  const [theme, setTheme] = useState<ReaderTheme>(() => loadReaderTheme());
  const [showAnnotationRibbon, setShowAnnotationRibbon] = useState<boolean>(() => loadAnnotationRibbonOpen());
  const [showDocTranslateRibbon, setShowDocTranslateRibbon] = useState(false);
  const [docTranslateView, setDocTranslateView] = useState<'off' | 'bilingual' | 'translated'>('off');
  const [docTranslateProvider, setDocTranslateProvider] = useState<DocTranslationEngineId>('agent');
  const [docAgentConfigured, setDocAgentConfigured] = useState(false);
  const [docAgentModelName, setDocAgentModelName] = useState('');
  const [docTranslateTarget, setDocTranslateTarget] = useState<TranslationTargetLang>('zh');
  const [docTranslateSettings, setDocTranslateSettings] = useState<TranslationSettings | null>(null);
  const [docSkipReferences, setDocSkipReferences] = useState(true);
  const [docTranslatedPages, setDocTranslatedPages] = useState<Record<number, DocTranslatedBlock[]>>({});
  const [docTranslateProgress, setDocTranslateProgress] = useState<{ currentPage: number; totalPages: number; doneBlocks: number; totalBlocks: number; skippedFormulas: number } | null>(null);
  const [docTranslateExporting, setDocTranslateExporting] = useState(false);
  const [hoveredTrBlockId, setHoveredTrBlockId] = useState<string | null>(null);
  const docTranslateAbortRef = useRef(false);
  const appliedBilingualNonce = useRef<number | undefined>(undefined);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [pageHistory, setPageHistory] = useState<PageHistoryState>(() => createPageHistory(Math.max(1, paper.lastPage || 1)));
  const pageHistoryRef = useRef(pageHistory); pageHistoryRef.current = pageHistory;
  const [activeStyle, setActiveStyle] = useState<AnnotationStyle>('highlight');
  const [pageNavigation, setPageNavigation] = useState<{ page: number; progress?: number; nonce: number } | null>(null);
  const [linkTargetFlash, setLinkTargetFlash] = useState<{ page: number; y: number; nonce: number } | null>(null);
  const linkFlashNonce = useRef(0);
  const linkFlashTimer = useRef<number | null>(null);
  const [hoveredLink, setHoveredLink] = useState<{ link: PdfPageLink; anchor: { x: number; y: number } } | null>(null);
  const linkHoverOpenTimer = useRef<number | null>(null);
  const linkHoverCloseTimer = useRef<number | null>(null);
  const pdfTextPagesRef = useRef<{ pdf: PDFDocumentProxy; pages: Array<{ page: number; text: string }> } | null>(null);
  const [markedRead, setMarkedRead] = useState(false);
  const navigationNonce = useRef(0);
  // This identity-keyed session outlives active page canvases and keeps page-relative progress.
  const readingAnchor = useRef<PageAnchor | null>(null);
  const [renderedScale, setRenderedScale] = useState(1);
  const renderedScaleRef = useRef(1); renderedScaleRef.current = renderedScale;
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [outlineState, setOutlineState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [showOutline, setShowOutline] = useState(false);
  const [leftPanelTab, setLeftPanelTab] = useState<'outline' | 'thumbnails'>('outline');
  const [rightPanel, setRightPanel] = useState<'annotations' | 'notes' | 'translate' | 'ai' | null>(null);
  const [localNotes, setLocalNotes] = useState(notes);
  const latestNotesRef = useRef(notes);
  const receivedNotes = useRef(notes);
  // Event handlers must see refreshed parent props even before passive effects run.
  if (receivedNotes.current !== notes) { receivedNotes.current = notes; latestNotesRef.current = notes; }
  const [noteDraft, setNoteDraft] = useState<NoteDraft>(() => createNoteDraft());
  const noteDraftRef = useRef(noteDraft);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteMessage, setNoteMessage] = useState('');
  const [noteError, setNoteError] = useState('');
  const [available, setAvailable] = useState({ width: 800, height: 800 });
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<FloatingPoint | null>(null);
  const [translateTriggerNonce, setTranslateTriggerNonce] = useState(0);
  const selectionRef = useRef<TextSelection | null>(null);
  const selectionCaptureVersion = useRef(0);
  const [activeBubble, setActiveBubble] = useState<{ annotationId: string; anchor: FloatingPoint } | null>(null);
  const [contextMenu, setContextMenu] = useState<ReaderContextTarget | null>(null);
  const [toast, setToast] = useState('');
  const toastTimer = useRef<number | null>(null);
  const showToast = useCallback((value: string) => {
    setToast(value);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => { setToast(''); toastTimer.current = null; }, 2200);
  }, []);
  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    if (linkFlashTimer.current !== null) window.clearTimeout(linkFlashTimer.current);
    if (linkHoverOpenTimer.current !== null) window.clearTimeout(linkHoverOpenTimer.current);
    if (linkHoverCloseTimer.current !== null) window.clearTimeout(linkHoverCloseTimer.current);
  }, []);
  const [annotationDraft, setAnnotationDraft] = useState<AnnotationEditDraft | null>(null);
  const annotationDraftRef = useRef<AnnotationEditDraft | null>(null);
  const annotationEditorRef = useRef<HTMLTextAreaElement>(null);
  const annotationEditTrigger = useRef<{ id: string; element: HTMLButtonElement } | null>(null);
  const [annotationFilters, setAnnotationFilters] = useState<AnnotationFilters>({ color: 'all', kind: 'all', style: 'all', query: '' });
  const [comment, setComment] = useState('');
  const [color, setColor] = useState<Annotation['color']>('yellow');
  const [localAnnotations, setLocalAnnotations] = useState(annotations);
  const latestAnnotationsRef = useRef(annotations);
  const receivedAnnotations = useRef(annotations);
  if (receivedAnnotations.current !== annotations) { receivedAnnotations.current = annotations; latestAnnotationsRef.current = annotations; }
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // PdfPage focuses a selected annotation on mount; reactivation keeps tab keyboard focus.
  useEffect(() => { if (!active) { setSelectedId(null); setActiveBubble(null); setContextMenu(null); setSelectionAnchor(null); setSpacePanning(false); setShowShortcuts(false); setHoveredLink(null); } }, [active]);
  const [sessionBusy, setMutationBusy] = useState(false);
  const mutationBusy = sessionBusy || !sessionAvailable || workspaceBlocked;
  const scrollBlocked = sessionBusy || workspaceBlocked;
  const scrollBlockedRef = useRef(scrollBlocked); scrollBlockedRef.current = scrollBlocked;
  const panDrag = useRef<{ pointerId: number; x: number; y: number; scrollLeft: number; scrollTop: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const annotationFocus = useRef<{ focus: FocusHandoff; target: () => HTMLElement | null; started: boolean } | null>(null);
  function completeAnnotationFocus(focus: FocusHandoff, target: () => HTMLElement | null) {
    annotationFocus.current?.focus.cancel();
    annotationFocus.current = { focus, target, started: false };
  }
  // Both the session and workspace must commit their unlock before controls can receive focus.
  useLayoutEffect(() => {
    const pending = annotationFocus.current;
    if (!pending || pending.started || sessionBusy || workspaceBlocked) return;
    pending.started = true;
    if (!active || !sessionAvailable) { pending.focus.cancel(); return; }
    pending.focus.complete(pending.target);
  });
  useEffect(() => () => { annotationFocus.current?.focus.cancel(); }, []);
  const currentPosition = useRef({ page, pageCount: pdf?.numPages ?? 0 });
  currentPosition.current = { page, pageCount: pdf?.numPages ?? 0 };
  const [message, setMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [positionState, setPositionState] = useState<'saving' | 'saved' | 'error'>('saved');
  const [positionError, setPositionError] = useState('');
  const viewportRef = useRef<HTMLDivElement>(null);
  const appliedJump = useRef<number | undefined>(undefined);
  const mounted = useRef(false);
  const mutationLock = useRef(false);
  const commentRef = useRef('');
  const canDiscardDraft = useCallback(async () => {
    if (mutationLock.current || !activeRef.current || !availableRef.current) return false;
    const dirty = [commentRef.current.trim() ? '评论' : '', hasAnnotationEditChanges(annotationDraftRef.current) ? '批注编辑' : ''].filter(Boolean);
    const allowed = !dirty.length || await confirmAction({ title: '放弃未保存的' + dirty.join('和') + '？', message: '当前草稿的修改还没有保存。', confirmLabel: '放弃修改', danger: true });
    return allowed && mounted.current && activeRef.current && availableRef.current && !mutationLock.current;
  }, [confirmAction]);
  function readerUnsavedContent() { return [...unsavedReaderContent(commentRef.current, noteDraftRef.current), ...(hasAnnotationEditChanges(annotationDraftRef.current) ? ['批注编辑'] : [])]; }
  function publishState() { stateListener.current?.({ busy: mutationLock.current, dirty: readerUnsavedContent().length > 0 }); }
  function updateAnnotationDraft(draft: AnnotationEditDraft | null) { annotationDraftRef.current = draft; setAnnotationDraft(draft); publishState(); }
  function updateAnnotations(next: Annotation[]) { latestAnnotationsRef.current = next; setLocalAnnotations(next); }
  function setSessionBusy(busy: boolean) { if (busy) navigationGate.current!.invalidate(); mutationLock.current = busy; setMutationBusy(busy); publishState(); }
  function isNavigationCurrent(request: number) {
    return mounted.current && activeRef.current && availableRef.current && !mutationLock.current && navigationGate.current!.isCurrent(request);
  }
  function clearDraft() { selectionCaptureVersion.current++; selectionRef.current = null; setSelection(null); setSelectionAnchor(null); setComment(''); commentRef.current = ''; updateAnnotationDraft(null); }
  const apiRef = useRef(api);
  const changedRef = useRef(onChanged);
  const positionQueue = useRef<ReturnType<typeof createReaderPositionQueue> | null>(null);
  if (!positionQueue.current) positionQueue.current = createReaderPositionQueue(async request => {
    if (!writableRef.current) return 'skipped';
    await apiRef.current.savePosition(request.paperId, request.page, request.pageCount);
  }, state => {
    if (!mounted.current || state.status === 'skipped') return;
    setPositionState(state.status);
    if (state.status === 'error') setPositionError('阅读位置未保存：' + errorText(state.error));
    else if (state.status === 'saved') setPositionError('');
  });
  apiRef.current = api; changedRef.current = onChanged;

  const submittedPosition = useRef<{ page: number; pageCount: number } | null>(null);
  function submitReaderPosition(nextPage: number, pageCount: number) {
    const submitted = submittedPosition.current;
    if (submitted?.page === nextPage && submitted.pageCount === pageCount) return;
    submittedPosition.current = { page: nextPage, pageCount };
    void positionQueue.current!.submit({ paperId: paper.id, page: nextPage, pageCount });
  }
  function flushReaderPosition() {
    // Include a live scroll anchor even before its rAF/state effect, without a duplicate late write.
    const position = currentPosition.current;
    if (position.pageCount) {
      const nextPage = clampPage(readingAnchor.current?.page ?? position.page, position.pageCount);
      if (nextPage !== position.page) { currentPosition.current = { ...position, page: nextPage }; setPage(nextPage); }
      submitReaderPosition(nextPage, position.pageCount);
    }
    return positionQueue.current!.flush();
  }
  useImperativeHandle(sessionRef, () => ({
    isBusy: () => mutationLock.current,
    unsavedContent: readerUnsavedContent,
    flushPosition: flushReaderPosition,
  }), []);
  useEffect(() => { mounted.current = true; publishState(); return () => { mounted.current = false; navigationGate.current!.invalidate(); }; }, []);
  useEffect(() => {
    const protectReaderDraft = (event: BeforeUnloadEvent) => {
      // Live refs cover edits/saves immediately, before React commits their visual state.
      if (!shouldProtectReaderExit(commentRef.current, noteDraftRef.current, mutationLock.current) && !hasAnnotationEditChanges(annotationDraftRef.current)) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protectReaderDraft);
    return () => window.removeEventListener('beforeunload', protectReaderDraft);
  }, []);
  useEffect(() => { setLocalAnnotations(annotations); }, [annotations]);
  useEffect(() => {
    setLocalNotes(notes);
    const current = noteDraftRef.current;
    const next = reconcileReaderNoteDraft(current, notes, paper.id);
    if (next !== current) { updateNoteDraft(next); setNoteError(''); setNoteMessage(next.noteId ? '编辑器已同步最新已存版本。' : '原笔记已删除，编辑器已结束编辑。'); }
  }, [notes, paper.id]);
  useEffect(() => {
    if (initialSearch?.trim()) setShowSearch(true);
    if (searchNonce !== undefined && initialSearch !== undefined) search.setQuery(initialSearch);
  }, [initialSearch, searchNonce]);
  const lastHandoffNonce = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!handoffAgentSession || handoffAgentSession.nonce === lastHandoffNonce.current) return;
    lastHandoffNonce.current = handoffAgentSession.nonce;
    setRightPanel('ai');
  }, [handoffAgentSession]);
  useEffect(() => {
    if (activeRef.current && showSearch && pdf) { searchInputRef.current?.focus(); searchInputRef.current?.select(); }
  }, [showSearch, pdf]);
  useEffect(() => {
    if (!active) return;
    const viewport = viewportRef.current;
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      if (mutationLock.current || !availableRef.current || !activeRef.current) return;
      event.preventDefault();
      setZoom(zoomByWheelDelta(renderedScaleRef.current, event.deltaY));
    };
    const onGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!activeRef.current) return;
      const target = event.target;
      const inEditable = target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]');
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault(); setShowSearch(true);
        searchInputRef.current?.focus(); searchInputRef.current?.select();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        if (event.key === '=' || event.key === '+') {
          if (mutationLock.current || !availableRef.current) return;
          event.preventDefault(); setZoom(Math.min(4, Math.round(renderedScaleRef.current * 1.15 * 100) / 100)); return;
        }
        if (event.key === '-') {
          if (mutationLock.current || !availableRef.current) return;
          event.preventDefault(); setZoom(Math.max(0.1, Math.round((renderedScaleRef.current / 1.15) * 100) / 100)); return;
        }
        if (event.key === '0' && !inEditable) {
          if (mutationLock.current || !availableRef.current) return;
          event.preventDefault(); setZoom('width'); return;
        }
      }
      if (event.code === 'Space' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (target instanceof HTMLElement && target.closest('input, textarea, select, button, a, [contenteditable="true"]')) return;
        event.preventDefault();
        setSpacePanning(true);
      }
    };
    const onGlobalKeyUp = (event: globalThis.KeyboardEvent) => {
      if (event.code === 'Space') setSpacePanning(false);
    };
    const onBlur = () => setSpacePanning(false);
    viewport?.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onGlobalKeyDown);
    window.addEventListener('keyup', onGlobalKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      viewport?.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onGlobalKeyDown);
      window.removeEventListener('keyup', onGlobalKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [active]);

  useEffect(() => {
    let cancelled = false; let loadingTask: PDFDocumentLoadingTask | undefined;
    setLoadState('loading'); setLoadError('');
    void (async () => {
      try {
        const data = await apiRef.current.readPdf(paper.id);
        if (cancelled) return;
        loadingTask = loadPdfDocument(data);
        const document = await loadingTask.promise;
        if (cancelled) return;
        setPage(current => clampPage(current, document.numPages));
        setPdf(document); setLoadState('ready');
        try {
          const tree: unknown = await document.getOutline();
          if (!cancelled) { setOutline(parseOutline(tree)); setOutlineState('ready'); }
        } catch { if (!cancelled) setOutlineState('error'); }
      } catch (error) {
        if (!cancelled) { setLoadError(errorText(error)); setLoadState('error'); }
      }
    })();
    return () => {
      cancelled = true;
      // The loading task owns its PDFDocumentProxy and worker; destroy releases both.
      if (loadingTask) void loadingTask.destroy().catch(() => {});
    };
  }, [paper.id]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth; const height = element.clientHeight;
      if (width > 0 && height > 0) setAvailable(current => current.width === width && current.height === height ? current : { width, height });
    });
    observer.observe(element); return () => observer.disconnect();
  }, []);

  useEffect(() => { setPageInput(String(page)); }, [page]);
  useEffect(() => {
    if (!pdf || !jumpToPage || !active || appliedJump.current === jumpToPage.nonce) return;
    const request = navigationGate.current!.begin();
    if (request === null) return;
    let cancelled = false;
    void canDiscardDraft().then(allowed => {
      if (!allowed || cancelled || !isNavigationCurrent(request)) return;
      appliedJump.current = jumpToPage.nonce;
      navigatePage(clampPage(jumpToPage.page, pdf.numPages)); setSelectedId(null); setSearchTarget(null); clearDraft();
      if (activeRef.current) viewportRef.current?.focus({ preventScroll: true });
    });
    return () => { cancelled = true; };
  }, [pdf, jumpToPage?.page, jumpToPage?.nonce, active]);
  useEffect(() => {
    if (!pdf) return;
    // Preserve IPC ordering, and keep the latest failure retryable before any session is removed.
    submitReaderPosition(page, pdf.numPages);
  }, [page, pdf, paper.id]);

  const dismissPopover = useCallback((keepSelection = false) => {
    setSelectionAnchor(null);
    if (!keepSelection && !commentRef.current.trim() && !mutationLock.current) {
      selectionCaptureVersion.current++;
      selectionRef.current = null;
      setSelection(null);
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    const viewport = viewportRef.current;
    const onScroll = () => {
      setSelectionAnchor(null);
      setActiveBubble(null);
      setContextMenu(null);
      setHoveredLink(null);
    };
    const onSelectionChange = () => {
      if (!selectionRef.current || commentRef.current.trim() || mutationLock.current) return;
      const native = window.getSelection();
      if (native && !native.isCollapsed) return;
      const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (activeEl?.closest('.reader-floating-popover, .reader-side-panel, .reader-context-menu')) return;
      selectionCaptureVersion.current++;
      selectionRef.current = null;
      setSelection(null);
      setSelectionAnchor(null);
    };
    viewport?.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      viewport?.removeEventListener('scroll', onScroll);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [active]);

  const captureSelection = useCallback(async (value: TextSelection | null) => {
    if (sameAnnotationSelection(value, selectionRef.current)) {
      if (value) setSelectionAnchor(selectionBoundingPoint());
      return;
    }
    const anchorPoint = value ? selectionBoundingPoint() : null;
    const version = ++selectionCaptureVersion.current;
    const request = navigationGate.current!.begin();
    if (request === null || !await canDiscardDraft() || version !== selectionCaptureVersion.current || !isNavigationCurrent(request)) return;
    clearDraft(); selectionRef.current = value; setSelection(value); setSelectionAnchor(anchorPoint); setActiveBubble(null); setContextMenu(null);
    if (value) { setActionError(''); setMessage(''); }
  }, [canDiscardDraft]);
  const selectionError = useCallback((error: string) => { if (activeRef.current && availableRef.current && !mutationLock.current) setActionError(error); }, []);
  const onRendered = useCallback((scale: number) => { setRenderedScale(scale); }, []);
  const onScrolledPage = useCallback((value: number) => {
    if (scrollBlockedRef.current) return;
    setPage(current => current === value ? current : value);
    setSearchTarget(current => current && current.match.page !== value ? null : current);
    setActiveBubble(null); setContextMenu(null);
  }, []);
  function navigatePage(nextPage: number, progress = 0) {
    navigationGate.current!.invalidate();
    readingAnchor.current = { page: nextPage, progress, gapOffset: 0 };
    setPage(nextPage);
    setPageNavigation({ page: nextPage, progress, nonce: ++navigationNonce.current });
    setActiveBubble(null); setContextMenu(null);
    if (readingMode !== 'continuous') {
      const viewport = viewportRef.current;
      if (viewport) {
        if (progress > 0) {
          requestAnimationFrame(() => {
            const targetEl = viewport.querySelector<HTMLElement>('[data-annotation-page="' + nextPage + '"]');
            if (targetEl) {
              const targetTop = targetEl.offsetTop + targetEl.offsetHeight * progress;
              viewport.scrollTo({ top: Math.max(0, targetTop), left: 0 });
            } else {
              viewport.scrollTo({ top: Math.max(0, viewport.scrollHeight * progress), left: 0 });
            }
          });
        } else {
          viewport.scrollTo({ top: 0, left: 0 });
        }
      }
    }
  }
  useEffect(() => { if (!active) { setPageNavigation(null); setSearchTarget(null); } }, [active]);
  const count = pdf?.numPages ?? Math.max(1, paper.pageCount);
  const paperAnnotations = useMemo(() => localAnnotations.filter(annotation => annotation.paperId === paper.id && annotation.sha256 === paper.sha256), [localAnnotations, paper.id, paper.sha256]);
  const annotationCountsByPage = useMemo(() => {
    const counts = new Map<number, number>();
    for (const item of paperAnnotations) counts.set(item.page, (counts.get(item.page) ?? 0) + 1);
    return counts;
  }, [paperAnnotations]);
  const pageAnnotations = paperAnnotations.filter(annotation => annotation.page === page);
  const spreadSecondPage = readingMode === 'two-page' && page + 1 <= count ? page + 1 : null;
  const secondPageAnnotations = spreadSecondPage ? paperAnnotations.filter(annotation => annotation.page === spreadSecondPage) : [];
  const annotationConflict = annotationEditConflict(annotationDraft, latestAnnotationsRef.current);
  const visibleAnnotations = filterAnnotations(paperAnnotations, annotationFilters, annotationDraft?.expected.id);
  const bubbleAnnotation = activeBubble ? paperAnnotations.find(item => item.id === activeBubble.annotationId) ?? null : null;
  // Focus a newly opened editor, not a preserved editor when its document tab reactivates.
  useEffect(() => { if (annotationDraft && rightPanel === 'annotations' && activeRef.current && availableRef.current) annotationEditorRef.current?.focus({ preventScroll: true }); }, [annotationDraft?.expected.id, rightPanel]);

  async function goToPage(value: number, annotationId: string | null = null, pendingRequest?: number, recordHistory = true, progress = 0) {
    if (!pdf || mutationLock.current || !activeRef.current || !availableRef.current) return;
    const request = pendingRequest ?? navigationGate.current!.begin();
    if (request === null || !isNavigationCurrent(request)) return;
    const nextPage = clampPage(value, pdf.numPages);
    if (readingMode !== 'continuous' && nextPage === page && annotationId === null && progress === 0) return;
    const allowed = await canDiscardDraft();
    if (!isNavigationCurrent(request)) return;
    if (!allowed) { setPageInput(String(page)); return; }
    if (recordHistory) {
      setPageHistory(current => pushPageHistory(pushPageHistory(current, page), nextPage));
    }
    navigatePage(nextPage, progress); setSelectedId(annotationId); setSearchTarget(null); clearDraft();
  }
  async function stepHistory(delta: -1 | 1) {
    const stepped = stepPageHistory(pageHistoryRef.current, delta);
    if (stepped.page === null) return;
    setPageHistory(stepped.state);
    await goToPage(stepped.page, null, undefined, false);
  }
  const pageStep = readingMode === 'two-page' ? 2 : 1;
  // Default marker highlights the first result on the visible page without navigating or discarding drafts.
  const currentSearchMatches = search.matches.filter(match => match.page === page);
  const secondSearchMatches = spreadSecondPage ? search.matches.filter(match => match.page === spreadSecondPage) : [];
  const visibleSearchMatch = searchTarget?.term === search.term && searchTarget.match.page === page ? searchTarget.match : currentSearchMatches[0];
  const activeSearchIndex = visibleSearchMatch ? search.matches.findIndex(match => match.page === visibleSearchMatch.page && match.start === visibleSearchMatch.start && match.end === visibleSearchMatch.end) : -1;
  const activePageSearchIndex = visibleSearchMatch ? currentSearchMatches.findIndex(match => match.start === visibleSearchMatch.start && match.end === visibleSearchMatch.end) : -1;
  async function navigateSearch(direction: 1 | -1) {
    if (!pdf || !search.matches.length || mutationLock.current || !activeRef.current || !availableRef.current) return;
    const request = navigationGate.current!.begin();
    if (request === null) return;
    let index: number;
    if (activeSearchIndex >= 0) index = (activeSearchIndex + direction + search.matches.length) % search.matches.length;
    else if (direction === 1) { index = search.matches.findIndex(match => match.page >= page); if (index < 0) index = 0; }
    else { index = search.matches.findLastIndex(match => match.page <= page); if (index < 0) index = search.matches.length - 1; }
    const match = search.matches[index];
    if (match.page !== page) {
      if (!await canDiscardDraft() || !isNavigationCurrent(request)) return;
      navigatePage(match.page); setPageInput(String(match.page)); setSelectedId(null); clearDraft();
    }
    setSearchTarget(current => ({ match, term: search.term, nonce: (current?.nonce ?? 0) + 1 }));
  }
  function triggerLinkTargetFlash(targetPage: number, targetY: number) {
    const nonce = ++linkFlashNonce.current;
    setLinkTargetFlash({ page: targetPage, y: targetY, nonce });
    if (linkFlashTimer.current !== null) window.clearTimeout(linkFlashTimer.current);
    linkFlashTimer.current = window.setTimeout(() => {
      setLinkTargetFlash(current => current?.nonce === nonce ? null : current);
      linkFlashTimer.current = null;
    }, 1800);
  }
  async function jumpToOutline(item: OutlineItem) {
    if (!pdf || !item.dest || mutationLock.current || !activeRef.current || !availableRef.current) return;
    const request = navigationGate.current!.begin();
    if (request === null) return;
    const document = pdf;
    try {
      const resolved = await resolvePdfDestination(document, item.dest, rotation);
      if (!isNavigationCurrent(request)) return;
      if (!resolved) throw new Error('目录目标不可用');
      await goToPage(resolved.page, null, request, true, resolved.progress);
      if (resolved.targetY !== undefined) triggerLinkTargetFlash(resolved.page, resolved.targetY);
    } catch (error) { if (isNavigationCurrent(request)) setActionError('无法跳转目录：' + errorText(error)); }
  }
  async function handlePdfLinkClick(link: PdfPageLink) {
    setHoveredLink(null);
    if (!pdf || mutationLock.current || !activeRef.current || !availableRef.current) return;
    if (link.kind === 'external' && link.url) {
      try {
        await apiRef.current.openExternalUrl(link.url);
        showToast('已在浏览器打开外部链接');
      } catch (error) {
        setActionError('无法打开外部链接：' + errorText(error));
      }
      return;
    }
    if (link.kind === 'action') {
      if (link.action === 'NextPage') await goToPage(page + pageStep);
      else if (link.action === 'PrevPage') await goToPage(page - pageStep);
      else if (link.action === 'FirstPage') await goToPage(1);
      else if (link.action === 'LastPage') await goToPage(count);
      else if (link.action === 'GoBack') await stepHistory(-1);
      else if (link.action === 'GoForward') await stepHistory(1);
      return;
    }
    if (link.kind !== 'internal' || !link.dest) return;
    const request = navigationGate.current!.begin();
    if (request === null) return;
    const originPage = page;
    const document = pdf;
    try {
      const resolved = await resolvePdfDestination(document, link.dest, rotation);
      if (!isNavigationCurrent(request)) return;
      if (!resolved) {
        showToast('该引用未包含可用的页内跳转目标');
        return;
      }
      await goToPage(resolved.page, null, request, true, resolved.progress);
      if (resolved.targetY !== undefined) triggerLinkTargetFlash(resolved.page, resolved.targetY);
      if (resolved.page !== originPage) {
        showToast('已跳转至第 ' + resolved.page + ' 页（Alt+← 返回第 ' + originPage + ' 页）');
      }
    } catch (error) {
      if (isNavigationCurrent(request)) setActionError('无法跳转文内链接：' + errorText(error));
    }
  }
  const clearLinkHoverTimers = useCallback(() => {
    if (linkHoverOpenTimer.current !== null) { window.clearTimeout(linkHoverOpenTimer.current); linkHoverOpenTimer.current = null; }
    if (linkHoverCloseTimer.current !== null) { window.clearTimeout(linkHoverCloseTimer.current); linkHoverCloseTimer.current = null; }
  }, []);
  const handlePdfLinkHover = useCallback((info: { link: PdfPageLink; point: { x: number; y: number } } | null) => {
    clearLinkHoverTimers();
    if (!info || info.link.kind !== 'internal' || !info.link.dest) {
      linkHoverCloseTimer.current = window.setTimeout(() => { setHoveredLink(null); linkHoverCloseTimer.current = null; }, 220);
      return;
    }
    linkHoverOpenTimer.current = window.setTimeout(() => {
      setHoveredLink({ link: info.link, anchor: info.point });
      linkHoverOpenTimer.current = null;
    }, 340);
  }, [clearLinkHoverTimers]);

  const [pendingAgentVisual, setPendingAgentVisual] = useState<{ prompt: string; image: AgentImageAttachment; nonce: number } | undefined>(undefined);
  const [pendingAgentQuote, setPendingAgentQuote] = useState<{ quote: string; page: number; nonce: number } | undefined>(undefined);
  const [aiPanelRefreshNonce, setAiPanelRefreshNonce] = useState(0);

  useEffect(() => {
    if (active && rightPanel === 'ai') {
      setAiPanelRefreshNonce(n => n + 1);
    }
  }, [active, rightPanel]);

  async function renderAreaAnnotationCrop(annotation: Annotation, maxDim = 1600): Promise<{ blob: Blob; dataUrl: string }> {
    const rect = annotation.rects[0];
    if (!rect || !pdf) throw new Error('无法定位框选区域');
    let sourceCanvas: HTMLCanvasElement | null = null;
    let disposeOffscreen = false;
    const liveCanvas = viewportRef.current?.querySelector<HTMLCanvasElement>('[data-annotation-page="' + annotation.page + '"] canvas');
    if (liveCanvas && liveCanvas.width > 0 && liveCanvas.height > 0) {
      sourceCanvas = liveCanvas;
    } else {
      const pdfPage = await pdf.getPage(annotation.page);
      const vp = pdfPage.getViewport({ scale: 2, rotation });
      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(vp.width));
      off.height = Math.max(1, Math.round(vp.height));
      await pdfPage.render({ canvas: off, viewport: vp }).promise;
      sourceCanvas = off;
      disposeOffscreen = true;
    }
    const sx = Math.max(0, Math.round(rect.x * sourceCanvas.width));
    const sy = Math.max(0, Math.round(rect.y * sourceCanvas.height));
    const sw = Math.max(4, Math.min(sourceCanvas.width - sx, Math.round(rect.width * sourceCanvas.width)));
    const sh = Math.max(4, Math.min(sourceCanvas.height - sy, Math.round(rect.height * sourceCanvas.height)));
    const ratio = Math.min(1, maxDim / Math.max(sw, sh));
    const out = document.createElement('canvas');
    out.width = Math.max(4, Math.round(sw * ratio));
    out.height = Math.max(4, Math.round(sh * ratio));
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('无法创建截图画布');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
    if (disposeOffscreen) { sourceCanvas.width = 0; sourceCanvas.height = 0; }
    const dataUrl = out.toDataURL('image/png');
    const blob = await new Promise<Blob | null>(resolve => out.toBlob(resolve, 'image/png'));
    out.width = 0; out.height = 0;
    if (!blob) throw new Error('无法导出 PNG 截图');
    return { blob, dataUrl };
  }

  async function copyAreaAnnotationScreenshot(annotation: Annotation) {
    try {
      const { blob } = await renderAreaAnnotationCrop(annotation, 2400);
      if (navigator.clipboard && 'write' in navigator.clipboard && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        showToast('已复制框选区域高清截图到剪贴板');
      } else {
        throw new Error('当前环境不支持图像剪贴板');
      }
    } catch (error) {
      setActionError('复制截图失败：' + errorText(error));
    }
  }

  async function askAgentAboutAreaAnnotation(annotation: Annotation, mode: AreaVisionAction) {
    try {
      const { dataUrl } = await renderAreaAnnotationCrop(annotation, 1500);
      const pageTag = `[p.${annotation.page}]`;
      const modeSpec: Record<AreaVisionAction, { label: string; prompt: string }> = {
        explain: {
          label: `第 ${annotation.page} 页图表`,
          prompt: `请仔细解读这张来自本篇论文第 ${annotation.page} 页 ${pageTag} 的框选图表/示意图：说明坐标轴或模块含义、关键定量趋势、核心实验结论以及潜在局限。`,
        },
        formula: {
          label: `第 ${annotation.page} 页公式`,
          prompt: `请将这张来自本篇论文第 ${annotation.page} 页 ${pageTag} 的公式截图准确转写为标准 LaTeX 源码（放在 \`\`\`latex 代码块中），并逐项解释核心符号定义、物理/数学假设与推导要点。`,
        },
        table: {
          label: `第 ${annotation.page} 页表格`,
          prompt: `请将这张来自本篇论文第 ${annotation.page} 页 ${pageTag} 的表格截图精确还原为规范的 Markdown 表格，严禁篡改数值，并在表后用 2–3 条要点提炼最优指标与关键对比结论。`,
        },
      };
      const spec = modeSpec[mode];
      setActiveBubble(null);
      setRightPanel('ai');
      setPendingAgentVisual({
        prompt: spec.prompt,
        image: {
          id: `area-${annotation.id}-${Date.now()}`,
          dataUrl,
          mimeType: 'image/png',
          label: spec.label,
          paperId: paper.id,
          page: annotation.page,
        },
        nonce: Date.now(),
      });
    } catch (error) {
      setActionError('发送框选区域给 AI 失败：' + errorText(error));
    }
  }

  async function extractPageParagraphs(targetPage: number): Promise<string[]> {
    if (!pdf || targetPage < 1 || targetPage > pdf.numPages) return [];
    const p = await pdf.getPage(targetPage);
    const content = await p.getTextContent();
    const lines: Array<{ y: number; text: string }> = [];
    for (const raw of content.items) {
      if (!('str' in raw) || typeof raw.str !== 'string') continue;
      const str = raw.str;
      if (!str.trim()) continue;
      const transform = 'transform' in raw && Array.isArray(raw.transform) ? raw.transform : null;
      const y = transform && typeof transform[5] === 'number' ? Math.round(transform[5]) : (lines[lines.length - 1]?.y ?? 0);
      const prev = lines[lines.length - 1];
      if (prev && Math.abs(prev.y - y) <= 3) {
        prev.text += (prev.text.endsWith('-') || str.startsWith(' ') ? '' : ' ') + str;
      } else {
        lines.push({ y, text: str.trim() });
      }
    }
    const paragraphs: string[] = [];
    let buf = '';
    let prevY: number | null = null;
    for (const line of lines) {
      const cleaned = line.text.replace(/\s+/g, ' ').trim();
      if (!cleaned) continue;
      const gap = prevY === null ? 0 : Math.abs(prevY - line.y);
      const isParagraphBreak = prevY !== null && (gap > 17 || buf.length > 680);
      if (isParagraphBreak && buf.trim()) {
        paragraphs.push(buf.trim());
        buf = cleaned;
      } else if (buf.endsWith('-') && /^[a-z]/.test(cleaned)) {
        buf = buf.slice(0, -1) + cleaned;
      } else {
        buf = buf ? `${buf} ${cleaned}` : cleaned;
      }
      prevY = line.y;
    }
    if (buf.trim()) paragraphs.push(buf.trim());
    return paragraphs.filter(item => item.length >= 12).slice(0, 16);
  }

  const reloadCachedDocTranslation = useCallback(async (openBilingualMode = false) => {
    try {
      const record = await apiRef.current.getDocTranslation(paper.sha256);
      if (record) {
        setDocTranslatedPages(record.pages);
        setDocTranslateProvider(record.provider);
        setDocTranslateTarget(record.targetLang === 'en' ? 'en' : 'zh');
      }
      if (openBilingualMode) {
        setShowDocTranslateRibbon(true);
        setDocTranslateView('bilingual');
      }
    } catch { /* ignore */ }
  }, [paper.sha256]);

  // Load cached full-document layout translation and default engine (prefers configured Research Agent!)
  useEffect(() => {
    let cancelled = false;
    docTranslateAbortRef.current = true;
    setDocTranslateProgress(null);
    setDocTranslatedPages({});
    setDocTranslateView('off');
    void Promise.all([
      apiRef.current.translationSettings().catch(() => null),
      apiRef.current.agentSettings().catch(() => null),
      apiRef.current.getDocTranslation(paper.sha256).catch(() => null),
    ]).then(([trSettings, agSettings, record]) => {
      if (cancelled) return;
      if (trSettings) setDocTranslateSettings(trSettings);
      if (agSettings) {
        setDocAgentConfigured(agSettings.configured);
        setDocAgentModelName(agSettings.model || '');
      }
      if (record) {
        setDocTranslatedPages(record.pages);
        setDocTranslateProvider(record.provider);
        setDocTranslateTarget(record.targetLang === 'en' ? 'en' : 'zh');
      } else if (agSettings?.configured) {
        setDocTranslateProvider('agent');
        setDocTranslateTarget(trSettings?.targetLang === 'en' ? 'en' : 'zh');
      } else if (trSettings) {
        setDocTranslateProvider(trSettings.defaultProvider);
        setDocTranslateTarget(trSettings.targetLang === 'en' ? 'en' : 'zh');
      }
    });
    return () => {
      cancelled = true;
      docTranslateAbortRef.current = true;
    };
  }, [paper.sha256]);

  // Keep doc-translation engine labels in sync whenever Agent/Translation settings change or this retained tab reactivates
  useEffect(() => {
    const onAgentSettingsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ configured?: boolean; model?: string }>).detail;
      if (detail && typeof detail.model === 'string') {
        setDocAgentConfigured(Boolean(detail.configured));
        setDocAgentModelName(detail.model);
      }
    };
    window.addEventListener('qidu:agent-settings-changed', onAgentSettingsChanged);
    return () => window.removeEventListener('qidu:agent-settings-changed', onAgentSettingsChanged);
  }, []);

  useEffect(() => {
    if (!active && !showDocTranslateRibbon) return;
    let cancelled = false;
    void Promise.all([
      apiRef.current.agentSettings().catch(() => null),
      apiRef.current.translationSettings().catch(() => null),
    ]).then(([agSettings, trSettings]) => {
      if (cancelled) return;
      if (agSettings) {
        setDocAgentConfigured(agSettings.configured);
        setDocAgentModelName(agSettings.model || '');
      }
      if (trSettings) setDocTranslateSettings(trSettings);
    });
    return () => { cancelled = true; };
  }, [active, showDocTranslateRibbon]);

  // Honor explicit "open bilingual view" handoff from Research Agent's `translate_paper_layout` tool
  useEffect(() => {
    if (!handoffBilingual || handoffBilingual.nonce === appliedBilingualNonce.current) return;
    appliedBilingualNonce.current = handoffBilingual.nonce;
    void reloadCachedDocTranslation(true);
  }, [handoffBilingual, reloadCachedDocTranslation]);

  async function translateDocumentPages(targetPages: number[], forceRefresh = false) {
    if (!pdf || docTranslateProgress) return;
    docTranslateAbortRef.current = false;
    setActionError('');
    if (docTranslateView === 'off') setDocTranslateView('bilingual');
    setShowDocTranslateRibbon(true);

    let inReferences = false;
    let skippedFormulas = 0;
    let failedCount = 0;
    let translatedCount = 0;
    const targetLang: 'zh' | 'en' = docTranslateTarget === 'en' ? 'en' : 'zh';
    const existingPages = { ...docTranslatedPages };

    for (let idx = 0; idx < targetPages.length; idx++) {
      if (docTranslateAbortRef.current) break;
      const pNum = targetPages[idx];
      if (!forceRefresh && existingPages[pNum] && existingPages[pNum].length > 0) {
        continue;
      }

      setDocTranslateProgress({
        currentPage: pNum,
        totalPages: targetPages.length,
        doneBlocks: 0,
        totalBlocks: 1,
        skippedFormulas,
      });

      const analysis = await analyzePdfPageProxy(pdf, pNum, inReferences);
      if (analysis.startsReferences) inReferences = true;
      skippedFormulas += analysis.skippedFormulaLines;

      const candidateBlocks = docSkipReferences
        ? analysis.blocks.filter(b => !b.isReference)
        : analysis.blocks;

      if (candidateBlocks.length === 0) {
        continue;
      }

      let translatedBlocks: DocTranslatedBlock[] = [];
      setDocTranslateProgress({
        currentPage: pNum,
        totalPages: targetPages.length,
        doneBlocks: 0,
        totalBlocks: candidateBlocks.length,
        skippedFormulas,
      });

      if (docTranslateProvider === 'agent') {
        // Whole-page batch academic translation via Research Agent's 3-protocol LLM + terminology memory!
        try {
          translatedBlocks = await apiRef.current.agentTranslateDocPage({
            paperTitle: paper.bibliographicTitle || paper.title,
            page: pNum,
            targetLang,
            blocks: candidateBlocks.map(b => ({
              blockId: b.blockId,
              kind: b.kind,
              column: b.column,
              rect: b.rect,
              fontSizeRatio: b.fontSizeRatio,
              lineCount: b.lineCount,
              text: b.text,
              ...(b.isReference ? { isReference: true } : {}),
            })),
          });
          setDocTranslateProgress({
            currentPage: pNum,
            totalPages: targetPages.length,
            doneBlocks: candidateBlocks.length,
            totalBlocks: candidateBlocks.length,
            skippedFormulas,
          });
          if (translatedBlocks.length > 0) {
            setDocTranslatedPages(prev => ({ ...prev, [pNum]: translatedBlocks }));
          }
        } catch (cause) {
          failedCount++;
          setActionError('栖研整页精译失败：' + errorText(cause));
          docTranslateAbortRef.current = true;
          break;
        }
      } else {
        for (let bIdx = 0; bIdx < candidateBlocks.length; bIdx++) {
          if (docTranslateAbortRef.current) break;
          const blk = candidateBlocks[bIdx];
          try {
            const res = await apiRef.current.translateText({
              text: blk.text,
              provider: docTranslateProvider,
              targetLang,
              aiMode: 'translate',
              paperTitle: paper.bibliographicTitle || paper.title,
              forceRefresh,
            });
            translatedBlocks.push({
              blockId: blk.blockId,
              page: pNum,
              kind: blk.kind,
              column: blk.column,
              rect: blk.rect,
              fontSizeRatio: blk.fontSizeRatio,
              lineCount: blk.lineCount,
              sourceText: blk.text,
              translatedText: res.translatedText,
              ...(blk.isReference ? { isReference: true } : {}),
            });
          } catch (cause) {
            failedCount++;
            if (failedCount >= 3 && translatedBlocks.length === 0) {
              setActionError('全文翻译中断：' + errorText(cause));
              docTranslateAbortRef.current = true;
              break;
            }
          }
          setDocTranslateProgress({
            currentPage: pNum,
            totalPages: targetPages.length,
            doneBlocks: bIdx + 1,
            totalBlocks: candidateBlocks.length,
            skippedFormulas,
          });
          if (translatedBlocks.length > 0) {
            const snapshotBlocks = [...translatedBlocks];
            setDocTranslatedPages(prev => ({ ...prev, [pNum]: snapshotBlocks }));
          }
        }
      }

      if (translatedBlocks.length > 0) {
        translatedCount++;
        existingPages[pNum] = translatedBlocks;
        void apiRef.current.saveDocTranslationPage({
          sha256: paper.sha256,
          provider: docTranslateProvider,
          targetLang,
          page: pNum,
          blocks: translatedBlocks,
        }).catch(() => undefined);
      }
    }

    setDocTranslateProgress(null);
    if (docTranslateAbortRef.current) {
      showToast(`已暂停全文翻译（已保存 ${Object.keys(existingPages).length} 页）`);
    } else if (translatedCount > 0) {
      showToast(`翻译完成：新增 ${translatedCount} 页（自动保护 ${skippedFormulas} 处公式/图元）`);
    } else if (!failedCount) {
      showToast('所选页面均已翻译完成（可点「重译」重新翻译）');
    }
  }

  async function handleExportTranslatedPdf(mode: TranslatedPdfExportMode) {
    if (!pdf || docTranslateExporting) return;
    const translatedPageNums = Object.keys(docTranslatedPages)
      .map(Number)
      .filter(n => Number.isInteger(n) && n >= 1 && n <= pdf.numPages && (docTranslatedPages[n]?.length ?? 0) > 0)
      .sort((a, b) => a - b);
    if (translatedPageNums.length === 0) {
      setActionError('请先翻译至少 1 页，再导出排版译文 PDF');
      return;
    }
    setDocTranslateExporting(true);
    setActionError('');
    try {
      // Export all pages from 1 to highest translated page (untranslated pages keep clean original layout)
      const exportPageNums = Array.from({ length: pdf.numPages }, (_, i) => i + 1)
        .filter(n => translatedPageNums.includes(n));
      const exportPages: ExportTranslatedPdfPage[] = [];
      for (const pNum of exportPageNums) {
        const rendered = await renderPdfPageForExport(pdf, pNum, mode === 'bilingual-side-by-side' ? 1.55 : 1.75);
        exportPages.push({
          page: pNum,
          widthPt: rendered.widthPt,
          heightPt: rendered.heightPt,
          imageDataUrl: rendered.imageDataUrl,
          blocks: docTranslatedPages[pNum] ?? [],
        });
      }
      const res = await apiRef.current.exportTranslatedPdf({
        paperTitle: paper.bibliographicTitle || paper.title,
        mode,
        pages: exportPages,
      });
      if (res.exported) {
        showToast(`已成功导出 ${res.pageCount} 页排版译文 PDF`);
      }
    } catch (cause) {
      setActionError('导出译文 PDF 失败：' + errorText(cause));
    } finally {
      setDocTranslateExporting(false);
    }
  }

  async function clearDocumentTranslation() {
    if (docTranslateProgress) return;
    try {
      await apiRef.current.clearDocTranslation(paper.sha256);
      setDocTranslatedPages({});
      showToast('已清除本篇排版译文缓存');
    } catch (cause) {
      setActionError('清除译文缓存失败：' + errorText(cause));
    }
  }

  async function extractPdfPagesForAi(): Promise<Array<{ page: number; text: string }>> {
    if (!pdf) return [];
    if (pdfTextPagesRef.current?.pdf === pdf) return pdfTextPagesRef.current.pages;
    const total = Math.min(pdf.numPages, 60);
    const pages: Array<{ page: number; text: string }> = [];
    for (let i = 1; i <= total; i++) {
      const p = await pdf.getPage(i);
      const content = await p.getTextContent();
      const text = content.items
        .map(item => ('str' in item && typeof item.str === 'string' ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (text) pages.push({ page: i, text });
    }
    pdfTextPagesRef.current = { pdf, pages };
    return pages;
  }

  async function runPaperAiAssistant(kind: AiAssistantKind, question?: string, forceRefresh?: boolean): Promise<AiAssistantResult> {
    const pages = await extractPdfPagesForAi();
    return apiRef.current.aiAssistantQuery({
      paperId: paper.id,
      sha256: paper.sha256,
      paperTitle: paper.bibliographicTitle || paper.title,
      kind,
      question,
      pages,
      forceRefresh,
    });
  }

  function saveAiContentToNote(heading: string, content: string) {
    const block = '### ' + heading + '\n\n' + content.trim();
    const current = noteDraftRef.current;
    const nextText = current.text.trim() ? current.text.trimEnd() + '\n\n' + block : block;
    updateNoteDraft({ ...current, text: nextText });
    setRightPanel('notes');
    setNoteMessage('已将 AI 内容转存到论文笔记草稿，记得保存。');
    showToast('已转存至论文笔记草稿');
  }

  async function markPaperAsRead() {
    if (mutationLock.current || !availableRef.current) return;
    setSessionBusy(true); setActionError('');
    try {
      await apiRef.current.updatePaper(paper.id, { status: 'read' });
      if (mounted.current) {
        setMarkedRead(true);
        showToast('已将本文标记为“已读”');
      }
      try { await changedRef.current(); } catch { /* ignore */ }
    } catch (error) {
      if (mounted.current) setActionError('更新阅读状态失败：' + errorText(error));
    } finally {
      if (mounted.current) setSessionBusy(false); else mutationLock.current = false;
    }
  }

  function copyPaperSummaryMarkdown() {
    const paperNotes = localNotes.filter(note => note.paperId === paper.id);
    const md = formatPaperMarkdownSummary(paper, paperAnnotations, paperNotes);
    copyTextToClipboard(md);
    showToast('已复制本篇批注与笔记（Markdown）');
  }
  function renderOutline(items: OutlineItem[], prefix = 'outline') {
    return <ul className="reader-outline-list">{items.map((item, index) => <li key={prefix + ':' + index}>
      <button type="button" disabled={!item.dest || mutationBusy} onClick={() => void jumpToOutline(item)} title={item.dest ? item.title : '此目录项没有页内目标'}>{item.title || '未命名章节'}</button>
      {item.items.length > 0 && renderOutline(item.items, prefix + ':' + index)}
    </li>)}</ul>;
  }

  async function saveAnnotation(kind: Annotation['kind'], override?: { style?: AnnotationStyle; color?: Annotation['color']; comment?: string }) {
    const selected = selectionRef.current;
    if (!selected || mutationLock.current || !activeRef.current || !availableRef.current || !pdf) return;
    const invalid = annotationSelectionError(selected, pdf.numPages);
    if (invalid) { setActionError(invalid); return; }
    const effectiveComment = override?.comment !== undefined ? override.comment : commentRef.current;
    const effectiveColor = override?.color ?? color;
    const effectiveStyle = override?.style ?? (activeStyle === 'area' ? 'highlight' : activeStyle);
    if (kind === 'comment' && !effectiveComment.trim()) { setActionError('请先填写评论，再保存。'); return; }
    const request = navigationGate.current!.begin();
    if (request === null) return;
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focus = createFocusHandoff(origin); let savedSelection = false;
    if (kind === 'highlight' && (!await canDiscardDraft() || !isNavigationCurrent(request) || selectionRef.current !== selected)) { focus.cancel(); return; }
    if (override?.color) setColor(override.color);
    if (override?.style && override.style !== 'area') setActiveStyle(override.style);
    setSessionBusy(true); setActionError(''); setMessage('');
    try {
      const saved = await saveAnnotationSelection(apiRef.current, paper.id, paper.sha256, selected, kind, effectiveColor, effectiveComment, pdf.numPages, effectiveStyle);
      if (mounted.current) {
        const ids = new Set(saved.map(item => item.id));
        updateAnnotations([...latestAnnotationsRef.current.filter(item => !ids.has(item.id)), ...saved]);
        savedSelection = true; clearDraft(); setSelectedId(null);
        const styleLabel = kind === 'comment' ? '评论' : ANNOTATION_STYLE_LABELS[effectiveStyle];
        setMessage(annotationPageLabel(selected) + styleLabel + '已一次保存到本地文献库。');
        showToast('已保存' + styleLabel);
        if (activeRef.current && availableRef.current) window.getSelection()?.removeAllRanges();
      }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setActionError('标注已保存，列表刷新失败：' + errorText(error)); }
    } catch (error) { if (mounted.current) setActionError('标注未保存，选区和草稿已保留：' + errorText(error)); }
    finally {
      if (mounted.current) {
        setSessionBusy(false);
        completeAnnotationFocus(focus, () => activeRef.current && availableRef.current ? savedSelection ? viewportRef.current : canFocus(origin) ? origin : document.getElementById(domId('reader-comment')) : null);
      } else { mutationLock.current = false; focus.cancel(); }
    }
  }

  async function saveAreaAnnotation(targetPage: number, rect: AnnotationRect, point: { x: number; y: number }) {
    if (mutationLock.current || !activeRef.current || !availableRef.current || !pdf) return;
    setSessionBusy(true); setActionError(''); setMessage('');
    try {
      const saved = await apiRef.current.addAnnotation({
        paperId: paper.id, page: targetPage, kind: 'highlight', style: 'area',
        quote: '第 ' + targetPage + ' 页区域框选', comment: '', color, rects: [rect],
      });
      if (mounted.current) {
        updateAnnotations([...latestAnnotationsRef.current.filter(item => item.id !== saved.id), saved]);
        setSelectedId(saved.id);
        setActiveBubble({ annotationId: saved.id, anchor: point });
        setMessage('第 ' + targetPage + ' 页区域框选已保存。');
        showToast('已保存区域框选');
      }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setActionError('框选已保存，列表刷新失败：' + errorText(error)); }
    } catch (error) { if (mounted.current) setActionError('区域框选保存失败：' + errorText(error)); }
    finally { if (mounted.current) setSessionBusy(false); else mutationLock.current = false; }
  }

  async function quickUpdateAnnotation(annotation: Annotation, changes: { color?: Annotation['color']; style?: AnnotationStyle }) {
    if (mutationLock.current || !activeRef.current || !availableRef.current) return;
    const latest = latestAnnotationsRef.current.find(item => item.id === annotation.id && item.paperId === paper.id && item.sha256 === paper.sha256);
    if (!latest) { setActionError('原批注已删除。'); setActiveBubble(null); return; }
    const nextColor = changes.color ?? latest.color;
    const nextStyle = changes.style ?? annotationStyle(latest);
    if (nextColor === latest.color && nextStyle === annotationStyle(latest)) return;
    const draft: AnnotationEditDraft = { expected: latest, kind: latest.kind, style: nextStyle, color: nextColor, comment: latest.comment };
    setSessionBusy(true); setActionError(''); setMessage('');
    try {
      const saved = await saveAnnotationEdit(apiRef.current, draft, latestAnnotationsRef.current);
      if (mounted.current) {
        updateAnnotations(applyAnnotationEditResult(latestAnnotationsRef.current, draft, saved));
        showToast('已更新标注');
      }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setActionError('更新已保存，列表刷新失败：' + errorText(error)); }
    } catch (error) {
      if (mounted.current) setActionError('标注更新失败：' + errorText(error));
      try { await changedRef.current(); } catch { /* retain error */ }
    } finally { if (mounted.current) setSessionBusy(false); else mutationLock.current = false; }
  }

  function appendExcerptToNote(targetPage: number, quote: string) {
    const excerpt = formatNoteExcerpt(targetPage, quote);
    const current = noteDraftRef.current;
    const nextText = current.text.trim() ? current.text.trimEnd() + '\n\n' + excerpt : excerpt;
    updateNoteDraft({ ...current, text: nextText });
    setRightPanel('notes');
    setNoteMessage('已摘录到论文笔记草稿，记得保存。');
    showToast('已摘录到笔记草稿');
  }

  function appendBilingualExcerptToNote(targetPage: number, source: string, translated: string, providerLabel: string) {
    const block = formatNoteExcerpt(targetPage, source) + '\n译文（' + providerLabel + '）：' + translated.trim();
    const current = noteDraftRef.current;
    const nextText = current.text.trim() ? current.text.trimEnd() + '\n\n' + block : block;
    updateNoteDraft({ ...current, text: nextText });
    setRightPanel('notes');
    setNoteMessage('已将双语对照摘录到论文笔记草稿，记得保存。');
    showToast('已双语摘录到笔记草稿');
  }

  function searchTermInPdf(term: string) {
    const cleaned = term.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!cleaned) return;
    setShowSearch(true);
    search.setQuery(cleaned);
    setSearchTarget(null);
    requestAnimationFrame(() => { searchInputRef.current?.focus(); searchInputRef.current?.select(); });
  }

  function annotationReturnTarget(id: string): HTMLElement | null {
    if (!mounted.current || !activeRef.current || !availableRef.current) return null;
    const trigger = annotationEditTrigger.current;
    return trigger?.id === id && canFocus(trigger.element) ? trigger.element : viewportRef.current;
  }
  async function editAnnotation(annotation: Annotation, loadLatest = false, trigger?: HTMLButtonElement) {
    if (mutationLock.current || !activeRef.current || !availableRef.current) return;
    const request = navigationGate.current!.begin();
    if (request === null || !await canDiscardDraft() || !isNavigationCurrent(request)) return;
    const latest = latestAnnotationsRef.current.find(item => item.id === annotation.id && item.paperId === paper.id && item.sha256 === paper.sha256);
    if (!latest) { setActionError('原批注已删除，无法开始编辑。'); return; }
    if (trigger && !loadLatest) annotationEditTrigger.current = { id: latest.id, element: trigger };
    clearDraft(); setActiveBubble(null); updateAnnotationDraft(createAnnotationEditDraft(latest)); setRightPanel('annotations'); setSelectedId(latest.id); setActionError(''); setMessage(loadLatest ? '已载入最新已存批注。' : '');
  }
  async function cancelAnnotationEdit() {
    const focus = createFocusHandoff(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const request = navigationGate.current!.begin(); const draft = annotationDraftRef.current;
    if (request === null || !await canDiscardDraft() || !isNavigationCurrent(request) || annotationDraftRef.current !== draft) { focus.cancel(); return; }
    updateAnnotationDraft(null); setActionError(''); setMessage('已取消批注编辑。');
    focus.complete(() => draft ? annotationReturnTarget(draft.expected.id) : null);
  }
  async function cancelSelection() {
    const focus = createFocusHandoff(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const request = navigationGate.current!.begin(); const current = selectionRef.current;
    if (request === null || !await canDiscardDraft() || !isNavigationCurrent(request) || selectionRef.current !== current) { focus.cancel(); return; }
    clearDraft(); window.getSelection()?.removeAllRanges();
    focus.complete(() => mounted.current && activeRef.current && availableRef.current ? viewportRef.current : null);
  }
  async function saveEditedAnnotation() {
    const draft = annotationDraftRef.current;
    if (!draft || mutationLock.current || !activeRef.current || !availableRef.current) return;
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focus = createFocusHandoff(origin); let savedDraft = false;
    setSessionBusy(true); setActionError(''); setMessage('');
    try {
      const saved = await saveAnnotationEdit(apiRef.current, draft, latestAnnotationsRef.current);
      if (mounted.current) {
        const next = applyAnnotationEditResult(latestAnnotationsRef.current, draft, saved);
        updateAnnotations(next);
        if (next.some(item => sameAnnotation(item, saved))) { savedDraft = true; updateAnnotationDraft(null); setMessage('批注修改已保存，原文位置不变。'); }
        else setActionError('修改请求已完成，但原批注随后发生变化或删除；未覆盖最新记录，编辑草稿已保留。');
      }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setActionError('修改已保存，列表刷新失败：' + errorText(error)); }
    } catch (error) {
      if (mounted.current) setActionError('批注修改未保存，编辑草稿已保留：' + errorText(error));
      // Refresh conflicts/deletions without replacing the editor or ever creating a new id.
      try { await changedRef.current(); } catch { /* The original error and draft remain visible. */ }
    } finally {
      if (mounted.current) {
        setSessionBusy(false);
        completeAnnotationFocus(focus, () => {
          if (!activeRef.current || !availableRef.current) return null;
          return savedDraft ? annotationReturnTarget(draft.expected.id) : canFocus(origin) ? origin : annotationEditorRef.current;
        });
      } else { mutationLock.current = false; focus.cancel(); }
    }
  }
  async function deleteAnnotation(annotation: Annotation) {
    if (mutationLock.current || !activeRef.current || !availableRef.current) return;
    const request = navigationGate.current!.begin();
    if (request === null) return;
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focus = createFocusHandoff(origin);
    const target = origin ? nextCardTarget(origin, '[data-annotation-list-id]', () => viewportRef.current) : () => viewportRef.current;
    if (annotationDraftRef.current?.expected.id === annotation.id && !await canDiscardDraft()) { focus.cancel(); return; }
    if (!await confirmAction({ title: '删除批注？', message: '这条批注将被删除，原始 PDF 不变。', confirmLabel: '删除批注', danger: true }) || !isNavigationCurrent(request)) { focus.cancel(); return; }
    let removed = false;
    setSessionBusy(true); setActionError(''); setActiveBubble(null);
    try {
      await apiRef.current.deleteAnnotationChecked(annotation.id, annotation); removed = true;
      if (mounted.current) { updateAnnotations(latestAnnotationsRef.current.filter(item => item.id !== annotation.id)); if (annotationDraftRef.current?.expected.id === annotation.id) updateAnnotationDraft(null); setSelectedId(current => current === annotation.id ? null : current); setMessage('标注已删除。'); showToast('标注已删除'); }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setActionError('标注已删除，列表刷新失败：' + errorText(error)); }
    } catch (error) { if (mounted.current) setActionError('删除失败：' + errorText(error)); }
    finally {
      if (mounted.current) {
        setSessionBusy(false);
        completeAnnotationFocus(focus, () => activeRef.current && availableRef.current ? removed ? target() : canFocus(origin) ? origin : annotationEditorRef.current : null);
      } else { mutationLock.current = false; focus.cancel(); }
    }
  }
  async function handleKeyboard(event: KeyboardEvent<HTMLElement>) {
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, button, a, [role="separator"], [contenteditable="true"]')) return;
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (event.key === 'ArrowLeft') { event.preventDefault(); void stepHistory(-1); return; }
      if (event.key === 'ArrowRight') { event.preventDefault(); void stepHistory(1); return; }
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    if (event.key === '?' || (event.shiftKey && event.key === '/')) { event.preventDefault(); setShowShortcuts(value => !value); return; }
    if (event.key.toLowerCase() === 'r') {
      if (!mutationLock.current && availableRef.current && pdf) {
        event.preventDefault();
        setRotation(r => nextRotation(r, event.shiftKey ? -90 : 90));
      }
      return;
    }
    if (event.shiftKey) return;
    if (selectionRef.current && !mutationLock.current && availableRef.current && pdf) {
      const colorMap: Record<string, Annotation['color']> = { '1': 'yellow', '2': 'green', '3': 'blue', '4': 'pink' };
      if (colorMap[event.key]) { event.preventDefault(); void saveAnnotation('highlight', { style: 'highlight', color: colorMap[event.key] }); return; }
      const lower = event.key.toLowerCase();
      if (lower === 'u') { event.preventDefault(); void saveAnnotation('highlight', { style: 'underline' }); return; }
      if (lower === 'w') { event.preventDefault(); void saveAnnotation('highlight', { style: 'squiggly' }); return; }
      if (lower === 's') { event.preventDefault(); void saveAnnotation('highlight', { style: 'strikethrough' }); return; }
      if (lower === 't') { event.preventDefault(); setSelectionAnchor(current => current ?? selectionBoundingPoint()); setTranslateTriggerNonce(n => n + 1); return; }
    }
    if (event.key === 'ArrowRight' || event.key === 'PageDown') { event.preventDefault(); goToPage(page + pageStep); }
    else if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); goToPage(page - pageStep); }
    else if (event.key === 'Home') { event.preventDefault(); goToPage(1); }
    else if (event.key === 'End') { event.preventDefault(); goToPage(count); }
    else if (event.key === 'Escape') { setShowShortcuts(false); setActiveBubble(null); setContextMenu(null); await cancelSelection(); }
  }
  function handleViewportPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const canPan = (effectiveTool === 'hand' && event.button === 0) || event.button === 1;
    if (!canPan || scrollBlocked) return;
    const el = viewportRef.current;
    if (!el) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    panDrag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop };
    setPanning(true);
  }
  function handleViewportPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = panDrag.current;
    const el = viewportRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !el) return;
    el.scrollLeft = drag.scrollLeft - (event.clientX - drag.x);
    el.scrollTop = drag.scrollTop - (event.clientY - drag.y);
  }
  function handleViewportPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (panDrag.current?.pointerId === event.pointerId) { panDrag.current = null; setPanning(false); }
  }
  function handleViewportContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
    const native = window.getSelection();
    const quote = selectionRef.current ? annotationFragments(selectionRef.current).map(f => f.quote).join('\n') : (native && !native.isCollapsed ? native.toString().trim() : '');
    if (quote) {
      event.preventDefault();
      setActiveBubble(null);
      setContextMenu({ kind: 'selection', quote, x: event.clientX, y: event.clientY });
      return;
    }
    event.preventDefault();
    setActiveBubble(null);
    setContextMenu({ kind: 'page', page, x: event.clientX, y: event.clientY });
  }
  function changeTheme(next: ReaderTheme) { setTheme(next); saveReaderTheme(next); }
  function toggleAnnotationRibbon() {
    setShowAnnotationRibbon(current => { saveAnnotationRibbonOpen(!current); return !current; });
  }
  function openLeftPanel(tab: 'outline' | 'thumbnails') {
    if (showOutline && leftPanelTab === tab) setShowOutline(false);
    else { setLeftPanelTab(tab); setShowOutline(true); }
  }
  function changeReadingMode(next: ReaderViewMode) {
    if (mutationLock.current || !availableRef.current) return;
    setPageNavigation(null); setSearchTarget(null);
    readingAnchor.current = null;
    setReadingMode(next);
  }

  function updateNoteDraft(draft: NoteDraft) { noteDraftRef.current = draft; setNoteDraft(draft); publishState(); }
  async function canReplaceNoteDraft() {
    if (mutationLock.current || !availableRef.current) return false;
    return !hasNoteDraftChanges(noteDraftRef.current) || await confirmAction({ title: '放弃未保存的笔记？', message: '当前笔记的修改还没有保存。', confirmLabel: '放弃修改', danger: true });
  }
  async function editNote(note?: Note) {
    if (!await canReplaceNoteDraft()) return;
    updateNoteDraft(createNoteDraft(note)); setNoteError(''); setNoteMessage('');
  }
  const noteConflict = readerNoteConflict(noteDraft, latestNotesRef.current, paper.id);
  async function loadLatestNoteVersion() {
    if (!await canReplaceNoteDraft()) return;
    const latest = latestNotesRef.current.find(note => note.id === noteDraftRef.current.noteId && note.paperId === paper.id);
    if (!latest) { setNoteError(readerNoteConflictMessage('deleted')); return; }
    updateNoteDraft(createNoteDraft(latest)); setNoteError(''); setNoteMessage('已载入最新已存版本。');
  }
  async function saveNote(asNew = false) {
    if (mutationLock.current || !availableRef.current) return;
    const draft = asNew ? readerNoteAsNew(noteDraftRef.current) : noteDraftRef.current;
    if (!canSaveNoteDraft(draft)) return;
    const conflict = readerNoteConflict(draft, latestNotesRef.current, paper.id);
    if (conflict) { setNoteError(readerNoteConflictMessage(conflict)); return; }
    setSessionBusy(true); setNoteBusy(true); setNoteError(''); setNoteMessage('');
    try {
      const result = await saveReaderNoteDraft(apiRef.current, paper.id, draft);
      if (result.kind === 'conflict') {
        if (mounted.current) { latestNotesRef.current = result.notes; setLocalNotes(result.notes); setNoteError(readerNoteConflictMessage(result.conflict)); }
        return;
      }
      const saved = result.note;
      if (mounted.current) {
        latestNotesRef.current = [...latestNotesRef.current.filter(note => note.id !== saved.id), saved];
        setLocalNotes(latestNotesRef.current);
        updateNoteDraft(createNoteDraft(saved)); setNoteMessage(asNew ? '草稿已另存为新笔记。' : '笔记已保存到本地文献库。');
      }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setNoteError('笔记已保存，列表刷新失败：' + errorText(error)); }
    } catch (error) { if (mounted.current) setNoteError('笔记未保存：' + errorText(error)); }
    finally { if (mounted.current) { setSessionBusy(false); setNoteBusy(false); } else mutationLock.current = false; }
  }
  async function deleteNote(note: Note) {
    if (mutationLock.current || !availableRef.current) return;
    if (noteDraftRef.current.noteId === note.id && !await canReplaceNoteDraft()) return;
    if (!await confirmAction({ title: '删除笔记？', message: '这条笔记将被删除，无法恢复。', confirmLabel: '删除笔记', danger: true })) return;
    setSessionBusy(true); setNoteBusy(true); setNoteError(''); setNoteMessage('');
    try {
      await apiRef.current.deleteNote(note.id);
      if (mounted.current) {
        latestNotesRef.current = latestNotesRef.current.filter(item => item.id !== note.id);
        setLocalNotes(latestNotesRef.current);
        if (noteDraftRef.current.noteId === note.id) updateNoteDraft(createNoteDraft());
        setNoteMessage('笔记已删除。');
      }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setNoteError('笔记已删除，列表刷新失败：' + errorText(error)); }
    } catch (error) { if (mounted.current) setNoteError('删除笔记失败：' + errorText(error)); }
    finally { if (mounted.current) { setSessionBusy(false); setNoteBusy(false); } else mutationLock.current = false; }
  }
  function closeRightPanel() {
    if (mutationLock.current || !availableRef.current) return;
    const prev = rightPanel;
    setRightPanel(null);
    const refMap = { annotations: annotationToggleRef, notes: notesToggleRef, translate: translateToggleRef, ai: aiToggleRef };
    (prev ? refMap[prev] : annotationToggleRef).current?.focus();
  }
  function toggleRightPanel(panel: 'annotations' | 'notes' | 'translate' | 'ai') {
    if (mutationLock.current || !availableRef.current) return;
    if (rightPanel === panel) closeRightPanel(); else setRightPanel(panel);
  }
  async function closeReader() {
    if (mutationLock.current) return;
    if (retainOnReturn) { onClose(); return; }
    const unsaved = readerUnsavedContent();
    if (unsaved.length && !await confirmAction({ title: '返回文献库？', message: '未保存的' + unsaved.join('和') + '将被放弃。', confirmLabel: '放弃并返回', danger: true })) return;
    setSessionBusy(true);
    try {
      try { await flushReaderPosition(); }
      catch (error) {
        if (mounted.current) setPositionError('阅读位置未保存，阅读器与草稿已保留，请重试返回：' + errorText(error));
        return;
      }
      try { await changedRef.current(); } catch { /* Closing remains available if snapshot refresh fails. */ }
      if (mounted.current) onClose();
    } finally { if (mounted.current) setSessionBusy(false); else mutationLock.current = false; }
  }

  const selectionCombinedQuote = selection ? annotationFragments(selection).map(f => f.quote).join('\n') : '';
  const twoPageAvailable = { width: Math.max(240, Math.floor((available.width - 28) / 2)), height: available.height };

  return <section className="qidu-reader" data-reader-theme={theme} data-reader-tool={effectiveTool} aria-label={'阅读文献：' + paper.title} onKeyDown={handleKeyboard}>
    <style>{scopedViewerCss}</style>
    <h2 className="reader-sr-only">{paper.title}</h2>
    <p className="reader-sr-only">{paper.authors || paper.filename}</p>
    <header className="reader-header">
      <div className="reader-toolbar-left">
        <button type="button" disabled={sessionBusy || workspaceBlocked} aria-label="返回文献库" title="返回文献库" onClick={() => void closeReader()} className="reader-icon-btn reader-back">
          <ReaderIcon name="back" size={15} />
        </button>
        <button ref={outlineToggleRef} type="button" className={'reader-icon-btn' + (showOutline && leftPanelTab === 'outline' ? ' is-active' : '')} aria-label="文献目录" title="文献目录" aria-expanded={showOutline} aria-controls={domId('reader-outline')} onClick={() => openLeftPanel('outline')}>
          <ReaderIcon name="outline" size={15} />
        </button>
        <button type="button" className={'reader-icon-btn' + (showOutline && leftPanelTab === 'thumbnails' ? ' is-active' : '')} aria-label="页面缩略图" title="页面缩略图" aria-pressed={showOutline && leftPanelTab === 'thumbnails'} onClick={() => openLeftPanel('thumbnails')}>
          <ReaderIcon name="thumbnails" size={15} />
        </button>
        <span className="reader-tb-sep" aria-hidden="true" />
        <div className="reader-navigation">
          <button type="button" className="reader-icon-btn" disabled={mutationBusy || !pdf || pageHistory.index <= 0} aria-label="后退到上一个阅读位置" title="后退阅读位置（Alt+←）" onClick={() => void stepHistory(-1)}><ReaderIcon name="historyBack" size={14} /></button>
          <button type="button" className="reader-icon-btn" disabled={mutationBusy || !pdf || pageHistory.index >= pageHistory.entries.length - 1} aria-label="前进到下一个阅读位置" title="前进阅读位置（Alt+→）" onClick={() => void stepHistory(1)}><ReaderIcon name="historyForward" size={14} /></button>
          <button type="button" className="reader-icon-btn" disabled={mutationBusy || !pdf || page <= 1} aria-label="上一页" title="上一页" onClick={() => goToPage(page - pageStep)}><ReaderIcon name="prev" size={15} /></button>
          <form onSubmit={event => { event.preventDefault(); const next = Number(pageInput); if (Number.isInteger(next) && next >= 1 && next <= count) goToPage(next); else { setPageInput(String(page)); setActionError('请输入 1 到 ' + count + ' 之间的整数页码。'); } }}>
            <label htmlFor={domId('reader-page-number')}>页码</label>
            <input id={domId('reader-page-number')} type="number" min={1} max={count} value={pageInput} disabled={mutationBusy || !pdf} onChange={event => setPageInput(event.target.value)} aria-label="页码，输入后按回车跳转" />
            <span>/ {count}</span>
          </form>
          <button type="button" className="reader-icon-btn" disabled={mutationBusy || !pdf || page >= count} aria-label="下一页" title="下一页" onClick={() => goToPage(page + pageStep)}><ReaderIcon name="next" size={15} /></button>
        </div>
        <span className="reader-tb-sep" aria-hidden="true" />
        <div className="reader-zoom">
          <button type="button" className="reader-icon-btn" disabled={mutationBusy || !pdf || renderedScale <= 0.1} aria-label="缩小" title="缩小" onClick={() => { if (mutationLock.current || !availableRef.current) return; setZoom(Math.max(0.1, renderedScale / 1.2)); }}><ReaderIcon name="minus" size={14} /></button>
          <label htmlFor={domId('reader-zoom-select')} className="reader-sr-only">缩放模式</label>
          <select id={domId('reader-zoom-select')} disabled={mutationBusy || !pdf} value={typeof zoom === 'number' ? 'custom' : zoom} onChange={event => { if (mutationLock.current || !availableRef.current) return; const value = event.target.value; setZoom(value === 'width' || value === 'page' ? value : Number(value)); }}>
            <option value="width">适合宽度</option>
            <option value="page">适合整页</option>
            {typeof zoom === 'number' && <option value="custom">{Math.round(zoom * 100)}%</option>}
            {[0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map(value => <option key={value} value={value}>{value * 100}%</option>)}
          </select>
          <button type="button" className="reader-icon-btn" disabled={mutationBusy || !pdf || renderedScale >= 4} aria-label="放大" title="放大" onClick={() => { if (mutationLock.current || !availableRef.current) return; setZoom(Math.min(4, renderedScale * 1.2)); }}><ReaderIcon name="zoomIn" size={14} /></button>
        </div>
      </div>

      <div className="reader-toolbar-center" role="toolbar" aria-label="阅读工具">
        <div className="reader-segmented" role="group" aria-label="交互工具">
          <button type="button" className={'reader-seg-btn' + (tool === 'select' ? ' is-active' : '')} aria-label="文本选择工具" title="文本选择与标注" aria-pressed={tool === 'select'} onClick={() => setTool('select')}><ReaderIcon name="select" size={14} /></button>
          <button type="button" className={'reader-seg-btn' + (tool === 'hand' ? ' is-active' : '')} aria-label="抓手拖拽工具" title="抓手拖拽移动页面" aria-pressed={tool === 'hand'} onClick={() => setTool('hand')}><ReaderIcon name="hand" size={14} /></button>
          <button type="button" className={'reader-seg-btn' + (tool === 'area' ? ' is-active' : '')} aria-label="区域框选批注" title="框选公式、图表区域做批注" aria-pressed={tool === 'area'} onClick={() => setTool('area')}><ReaderIcon name="area" size={14} /></button>
        </div>
        <label className="reader-reading-mode">
          <span className="reader-sr-only">阅读模式</span>
          <select aria-label="阅读模式" value={readingMode} disabled={mutationBusy || !pdf} onChange={event => {
            const val = event.target.value;
            changeReadingMode(val === 'single' || val === 'two-page' ? val : 'continuous');
          }}>
            <option value="continuous">连续滚动</option>
            <option value="single">单页</option>
            <option value="two-page">双页对开</option>
          </select>
        </label>
        <div className="reader-icon-group">
          <button type="button" className="reader-icon-btn" disabled={mutationBusy || !pdf} aria-label="逆时针旋转 90 度" title="逆时针旋转 90°" onClick={() => setRotation(r => nextRotation(r, -90))}><ReaderIcon name="rotateLeft" size={14} /></button>
          <button type="button" className="reader-icon-btn" disabled={mutationBusy || !pdf} aria-label="顺时针旋转 90 度" title="顺时针旋转 90°" onClick={() => setRotation(r => nextRotation(r, 90))}><ReaderIcon name="rotateRight" size={14} /></button>
        </div>
        <div className="reader-theme-group" role="group" aria-label="阅读背景主题">
          {READER_THEMES.map(item => (
            <button key={item.id} type="button" className={'reader-theme-swatch' + (theme === item.id ? ' is-active' : '')} title={'背景：' + item.label} aria-label={'切换背景：' + item.label} aria-pressed={theme === item.id} onClick={() => changeTheme(item.id)}>
              <span style={{ background: item.swatch }} />
            </button>
          ))}
        </div>
        <button type="button" className={'reader-ribbon-toggle' + (showAnnotationRibbon ? ' is-active' : '')} aria-label="注释工具栏" aria-expanded={showAnnotationRibbon} title="展开/收起注释样式栏" onClick={toggleAnnotationRibbon}>
          <ReaderIcon name="highlight" size={14} /><span>注释</span>
        </button>
        <button
          type="button"
          className={'reader-ribbon-toggle' + (showDocTranslateRibbon || docTranslateView !== 'off' ? ' is-active' : '')}
          aria-label="全文版面译文对照"
          aria-expanded={showDocTranslateRibbon}
          title="保留图表与公式的全篇双语对照 / 译文 PDF 导出"
          disabled={mutationBusy || !pdf}
          onClick={() => setShowDocTranslateRibbon(v => !v)}
        >
          <ReaderIcon name="translate" size={14} />
          <span>全文译文</span>
          {Object.keys(docTranslatedPages).length > 0 && (
            <span className="reader-count">{Object.keys(docTranslatedPages).length}</span>
          )}
        </button>
      </div>

      <div className="reader-view-toggles">
        <button ref={searchToggleRef} type="button" className="reader-toggle-btn" aria-label="文内搜索" title="文内搜索（Ctrl+F）" aria-expanded={showSearch} aria-controls={domId('reader-search')} onClick={() => { setShowSearch(value => !value); if (showSearch) searchToggleRef.current?.focus(); }}>
          <ReaderIcon name="search" size={14} /><span>搜索</span>
        </button>
        <button ref={annotationToggleRef} type="button" className="reader-toggle-btn" disabled={mutationBusy} aria-label="阅读批注" title="批注列表" aria-expanded={rightPanel === 'annotations'} aria-controls={domId('reader-annotations')} onClick={() => toggleRightPanel('annotations')}>
          <ReaderIcon name="comment" size={14} /><span>批注</span>{paperAnnotations.length > 0 && <span className="reader-count">{paperAnnotations.length}</span>}
        </button>
        <button ref={notesToggleRef} type="button" className="reader-toggle-btn" disabled={mutationBusy} aria-label="阅读笔记" title="论文笔记" aria-expanded={rightPanel === 'notes'} aria-controls={domId('reader-notes')} onClick={() => toggleRightPanel('notes')}>
          <ReaderIcon name="note" size={14} /><span>笔记</span>{hasNoteDraftChanges(noteDraft) && <span className="reader-draft-dot" title="笔记有未保存修改" aria-label="有未保存修改" />}
        </button>
        <button ref={translateToggleRef} type="button" className="reader-toggle-btn" disabled={mutationBusy} aria-label="侧栏翻译" title="常驻侧栏对照翻译" aria-expanded={rightPanel === 'translate'} aria-controls={domId('reader-translate')} onClick={() => toggleRightPanel('translate')}>
          <ReaderIcon name="translate" size={14} /><span>翻译</span>
        </button>
        <button ref={aiToggleRef} type="button" className="reader-toggle-btn" disabled={mutationBusy} aria-label="AI 文献助手" title="AI 结构化速览与原文溯源问答" aria-expanded={rightPanel === 'ai'} aria-controls={domId('reader-ai')} onClick={() => toggleRightPanel('ai')}>
          <ReaderIcon name="sparkles" size={14} /><span>AI</span>
        </button>
        <button type="button" className={'reader-icon-btn' + (showShortcuts ? ' is-active' : '')} aria-label="阅读快捷键说明" title="快捷键速查（?）" aria-expanded={showShortcuts} onClick={() => setShowShortcuts(value => !value)}>
          <ReaderIcon name="help" size={14} />
        </button>
      </div>
    </header>
    <div className="reader-progress-track" aria-hidden="true">
      <div className="reader-progress-fill" style={{ width: Math.min(100, Math.max(2, (page / Math.max(1, count)) * 100)) + '%' }} />
    </div>

    {showAnnotationRibbon && (
      <div className="reader-annotation-ribbon" role="toolbar" aria-label="注释样式快捷栏">
        <div className="reader-ribbon-group" role="group" aria-label="默认标注样式">
          {(['highlight', 'underline', 'squiggly', 'strikethrough'] as const).map(style => (
            <button key={style} type="button" className={'reader-ribbon-btn' + (tool === 'select' && activeStyle === style ? ' is-active' : '')} title={'默认样式：' + ANNOTATION_STYLE_LABELS[style]} aria-pressed={tool === 'select' && activeStyle === style} onClick={() => { setTool('select'); setActiveStyle(style); }}>
              <ReaderIcon name={style} size={14} /><span>{ANNOTATION_STYLE_LABELS[style]}</span>
            </button>
          ))}
          <button type="button" className={'reader-ribbon-btn' + (tool === 'area' ? ' is-active' : '')} title="在页面上拖动框选公式或图表" aria-pressed={tool === 'area'} onClick={() => setTool(current => current === 'area' ? 'select' : 'area')}>
            <ReaderIcon name="area" size={14} /><span>区域框选</span>
          </button>
        </div>
        <span className="reader-tb-sep" aria-hidden="true" />
        <div className="reader-ribbon-colors" role="group" aria-label="默认标注颜色">
          {ANNOTATION_COLORS.map(item => (
            <button key={item.id} type="button" className={'reader-pop-swatch' + (color === item.id ? ' is-current' : '')} title={'颜色：' + item.label} aria-label={'选择颜色：' + item.label} aria-pressed={color === item.id} onClick={() => setColor(item.id)}>
              <span style={{ background: item.swatch }} />
            </button>
          ))}
        </div>
        <span className="reader-ribbon-tip">选中文字即弹浮窗快捷标注 · 点击或右键正文标注可直接改色/换样式</span>
      </div>
    )}

    {showDocTranslateRibbon && (
      <div className="reader-doc-translate-ribbon" role="toolbar" aria-label="全文版面翻译与双语对照工具栏">
        <div className="reader-ribbon-group" role="group" aria-label="译文视图模式">
          {([['off', '原文'], ['bilingual', '双语对照'], ['translated', '原版面译文']] as const).map(([modeId, label]) => (
            <button
              key={modeId}
              type="button"
              className={'reader-ribbon-btn' + (docTranslateView === modeId ? ' is-active' : '')}
              aria-pressed={docTranslateView === modeId}
              onClick={() => setDocTranslateView(modeId)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="reader-tb-sep" aria-hidden="true" />
        <select
          className="reader-doc-tr-select"
          aria-label="全文翻译引擎"
          value={docTranslateProvider}
          disabled={Boolean(docTranslateProgress)}
          onChange={event => {
            const next = event.target.value as DocTranslationEngineId;
            setDocTranslateProvider(next);
            void apiRef.current.getDocTranslation(paper.sha256, next, docTranslateTarget)
              .then(rec => setDocTranslatedPages(rec?.pages ?? {}))
              .catch(() => undefined);
          }}
        >
          <option value="agent">
            ✦ 栖研{docAgentModelName ? ` (${docAgentModelName.length > 24 ? docAgentModelName.slice(0, 23) + '…' : docAgentModelName})` : ''}{docAgentConfigured ? ' · 整页精译' : '（需配置）'}
          </option>
          {TRANSLATION_PROVIDERS.map(item => (
            <option key={item.id} value={item.id}>
              {item.shortLabel}{docTranslateSettings?.providers[item.id].configured ? '' : '（需配置）'}
            </option>
          ))}
        </select>
        <label className="reader-doc-tr-check" title="进入 References / 参考文献 章节后自动跳过，节省翻译额度">
          <input
            type="checkbox"
            checked={docSkipReferences}
            disabled={Boolean(docTranslateProgress)}
            onChange={event => setDocSkipReferences(event.target.checked)}
          />
          <span>跳过参考文献</span>
        </label>
        <div className="reader-doc-tr-actions">
          {docTranslateProgress ? (
            <button
              type="button"
              className="danger"
              onClick={() => { docTranslateAbortRef.current = true; }}
            >
              停止 · 第 {docTranslateProgress.currentPage} 页 ({docTranslateProgress.doneBlocks}/{docTranslateProgress.totalBlocks})
            </button>
          ) : (
            <>
              <button
                type="button"
                className="primary"
                disabled={!pdf}
                title="按双栏与公式保护引擎逐页翻译整篇论文（支持断点续译）"
                onClick={() => pdf && void translateDocumentPages(Array.from({ length: pdf.numPages }, (_, i) => i + 1), false)}
              >
                ✦ 翻译全文 ({count} 页)
              </button>
              <button
                type="button"
                disabled={!pdf}
                title="仅翻译当前所在页并立即呈现原版面译文"
                onClick={() => void translateDocumentPages([page], false)}
              >
                译当前页
              </button>
            </>
          )}
        </div>
        <span className="reader-tb-sep" aria-hidden="true" />
        <div className="reader-doc-tr-export">
          <span className="reader-doc-tr-stat">
            已译 {Object.keys(docTranslatedPages).length}/{count} 页
          </span>
          <button
            type="button"
            disabled={docTranslateExporting || Boolean(docTranslateProgress) || Object.keys(docTranslatedPages).length === 0}
            title="导出左原文、右译文水平齐平的双语对照 PDF 副本（原 PDF 不修改）"
            onClick={() => void handleExportTranslatedPdf('bilingual-side-by-side')}
          >
            {docTranslateExporting ? '生成 PDF…' : '导出双语 PDF'}
          </button>
          <button
            type="button"
            disabled={docTranslateExporting || Boolean(docTranslateProgress) || Object.keys(docTranslatedPages).length === 0}
            title="导出保留图表与公式的纯中文原版面 PDF 副本"
            onClick={() => void handleExportTranslatedPdf('translated-only')}
          >
            导出中文 PDF
          </button>
          <button
            type="button"
            disabled={docTranslateExporting || Boolean(docTranslateProgress) || Object.keys(docTranslatedPages).length === 0}
            title="导出奇数页英文、偶数页中文的 A4 交替打印双语 PDF"
            onClick={() => void handleExportTranslatedPdf('bilingual-interleaved')}
          >
            交替打印 PDF
          </button>
          {Object.keys(docTranslatedPages).length > 0 && !docTranslateProgress && (
            <button
              type="button"
              className="reader-doc-tr-clear"
              title="清除本篇已缓存的排版译文"
              onClick={() => void clearDocumentTranslation()}
            >
              重译
            </button>
          )}
        </div>
      </div>
    )}

    {showSearch && <form id={domId('reader-search')} className="reader-search" role="search" aria-label="PDF 内搜索" onSubmit={event => { event.preventDefault(); navigateSearch(1); }}>
      <label htmlFor={domId('reader-search-query')}>PDF 内搜索</label>
      <input ref={searchInputRef} id={domId('reader-search-query')} type="search" aria-label="PDF内搜索" aria-describedby={domId('reader-search-status')} value={search.query} maxLength={1000} disabled={mutationBusy || !pdf} placeholder="搜索中文或英文 · Ctrl+F" onChange={event => { if (mutationLock.current || !availableRef.current) return; search.setQuery(event.target.value); setSearchTarget(null); }} onKeyDown={event => {
        if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); navigateSearch(-1); }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setShowSearch(false); searchToggleRef.current?.focus(); }
      }} />
      <button type="button" aria-label="搜索上一处" disabled={mutationBusy || !search.matches.length} onClick={() => navigateSearch(-1)}>上一处</button>
      <button type="submit" aria-label="搜索下一处" disabled={mutationBusy || !search.matches.length}>下一处</button>
      <button type="button" aria-label="清除PDF搜索" disabled={mutationBusy || !search.query} onClick={() => { if (mutationLock.current || !availableRef.current) return; search.setQuery(''); setSearchTarget(null); searchInputRef.current?.focus(); }}>清除</button>
      <span id={domId('reader-search-status')} role="status" aria-live="polite" aria-atomic="true">
        {search.state === 'error' ? '文本搜索不可用：' + search.error : search.state === 'loading' ? '正在读取文本 ' + search.progress + ' / ' + count + ' 页…' : !search.term ? '仅搜索可提取文本；扫描页不提供 OCR。' : search.matches.length ? (activeSearchIndex >= 0 ? '第 ' + (activeSearchIndex + 1) + ' / ' : '共 ') + search.matches.length + (search.matches.length >= MAX_SEARCH_MATCHES ? ' 处（仅显示前 5,000 处，请缩小查询）' : ' 处') : search.state === 'ready' && !search.hasText ? '没有匹配结果：此 PDF 无可提取文本，扫描页不提供 OCR。' : '没有匹配结果；尝试更短的词句。'}
      </span>
      <button type="button" aria-label="关闭文内搜索" onClick={() => { setShowSearch(false); searchToggleRef.current?.focus(); }}>关闭</button>
    </form>}
    {(actionError || positionError) && <div className="reader-alert" role="alert">{actionError || positionError}<button type="button" aria-label="关闭错误提示" onClick={() => { if (actionError) setActionError(''); else setPositionError(''); }}>关闭</button></div>}
    <div className="reader-body">
      {showOutline && <div className="reader-outline-shell" style={{ width: outlineWidth.width }}><aside id={domId('reader-outline')} className="reader-outline" aria-label="PDF 目录">
        <div className="reader-panel-heading">
          <div className="reader-left-tabs" role="group" aria-label="左侧导航视图">
            <button type="button" aria-pressed={leftPanelTab === 'outline'} onClick={() => setLeftPanelTab('outline')}>目录</button>
            <button type="button" aria-pressed={leftPanelTab === 'thumbnails'} onClick={() => setLeftPanelTab('thumbnails')}>缩略图</button>
          </div>
          <div className="reader-left-actions">
            <button type="button" aria-label="切换阅读目录宽度" onClick={() => outlineWidth.save(outlineWidth.width < 300 ? outlineWidth.max : 220)}>宽度</button>
            <button type="button" aria-label="关闭文献目录" onClick={() => { setShowOutline(false); outlineToggleRef.current?.focus(); }}>关闭</button>
          </div>
        </div>
        {leftPanelTab === 'outline' ? (
          <>
            {outlineState === 'loading' && <p className="reader-muted">正在读取目录…</p>}
            {outlineState === 'error' && <p className="reader-muted">目录无法读取，可通过缩略图或页码浏览。</p>}
            {outlineState === 'ready' && (outline.length ? renderOutline(outline) : <p className="reader-muted">此文献没有内嵌目录。可切换上方“缩略图”或使用页码浏览。</p>)}
          </>
        ) : (
          <ReaderThumbnails document={pdf} currentPage={page} annotationCounts={annotationCountsByPage} rotation={rotation} disabled={mutationBusy} onSelectPage={target => void goToPage(target)} />
        )}
      </aside><ResizeHandle label="调整阅读目录宽度" controls={domId('reader-outline')} side="left" width={outlineWidth.width} min={outlineWidth.min} max={outlineWidth.max} threshold={100} onResize={outlineWidth.save} onCollapse={() => { setShowOutline(false); outlineToggleRef.current?.focus(); }} disabled={mutationBusy} /></div>}

      <div
        className={'reader-viewport' + (effectiveTool === 'hand' ? (panning ? ' is-panning' : ' is-hand') : '')}
        ref={viewportRef}
        inert={scrollBlocked}
        style={scrollBlocked ? { overflow: 'hidden' } : undefined}
        tabIndex={0}
        aria-label="PDF 阅读区域；左右方向键翻页，Home 和 End 跳转首尾页"
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={handleViewportPointerUp}
        onPointerCancel={handleViewportPointerUp}
        onContextMenu={handleViewportContextMenu}
      >
        {loadState === 'loading' && <div className="reader-placeholder" role="status"><h3>正在打开文献…</h3><p>原始 PDF 保持不变，标注保存在本地文献库。</p></div>}
        {loadState === 'error' && <div className="reader-placeholder reader-error" role="alert"><h3>无法打开这份 PDF</h3><p>{loadError}</p><p>请检查原文是否完整；加密文献需先提供未加密的阅读副本。</p></div>}
        {active && sessionAvailable && pdf && (readingMode === 'continuous'
          ? <ContinuousPdfPages document={pdf} viewportRef={viewportRef} readingAnchor={readingAnchor} scrollBlocked={scrollBlocked} page={page} navigation={pageNavigation} zoom={zoom} rotation={rotation} tool={tool} available={available}
            annotations={paperAnnotations} selectedId={selectedId} searchMatches={search.matches} searchTerm={search.term} searchTarget={searchTarget}
            translationViewMode={docTranslateView}
            translationPages={docTranslatedPages}
            hoveredTranslationBlockId={hoveredTrBlockId}
            onHoverTranslationBlock={setHoveredTrBlockId}
            onPageChange={onScrolledPage} onSelection={captureSelection} onSelectionError={selectionError} onRendered={onRendered}
            onAnnotationClick={(item, pt) => { setSelectedId(item.id); setContextMenu(null); setActiveBubble({ annotationId: item.id, anchor: pt }); }}
            onAnnotationContextMenu={(item, pt) => { setSelectedId(item.id); setActiveBubble(null); setContextMenu({ kind: 'annotation', annotation: item, x: pt.x, y: pt.y }); }}
            onPageContextMenu={(targetPage, pt) => { setActiveBubble(null); setContextMenu({ kind: 'page', page: targetPage, x: pt.x, y: pt.y }); }}
            onAreaSelection={(targetPage, rect, pt) => void saveAreaAnnotation(targetPage, rect, pt)}
            onPdfLinkClick={link => void handlePdfLinkClick(link)}
            onPdfLinkHover={handlePdfLinkHover}
            linkTargetFlash={linkTargetFlash} />
          : docTranslateView === 'bilingual'
            ? <div className="reader-spread reader-bilingual-spread-row">
                <PdfPage document={pdf} page={page} zoom={zoom} rotation={rotation} tool={tool} available={twoPageAvailable} annotations={pageAnnotations} selectedId={selectedId} searchMatches={currentSearchMatches} activeSearchIndex={activePageSearchIndex} searchNavigationNonce={searchTarget?.term === search.term && searchTarget.match.page === page ? searchTarget.nonce : 0} onSelection={captureSelection} onSelectionError={selectionError} onRendered={onRendered}
                  translationOverlayMode="source-sync"
                  translationBlocks={docTranslatedPages[page] ?? []}
                  hoveredTranslationBlockId={hoveredTrBlockId}
                  onHoverTranslationBlock={setHoveredTrBlockId}
                  onAnnotationClick={(item, pt) => { setSelectedId(item.id); setContextMenu(null); setActiveBubble({ annotationId: item.id, anchor: pt }); }}
                  onAnnotationContextMenu={(item, pt) => { setSelectedId(item.id); setActiveBubble(null); setContextMenu({ kind: 'annotation', annotation: item, x: pt.x, y: pt.y }); }}
                  onPageContextMenu={(targetPage, pt) => { setActiveBubble(null); setContextMenu({ kind: 'page', page: targetPage, x: pt.x, y: pt.y }); }}
                  onAreaSelection={(targetPage, rect, pt) => void saveAreaAnnotation(targetPage, rect, pt)}
                  onPdfLinkClick={link => void handlePdfLinkClick(link)}
                  onPdfLinkHover={handlePdfLinkHover}
                  linkTargetFlash={linkTargetFlash?.page === page ? { y: linkTargetFlash.y, nonce: linkTargetFlash.nonce } : null} />
                <PdfPage document={pdf} page={page} zoom={zoom} rotation={rotation} tool={tool} available={twoPageAvailable} annotations={[]} selectedId={null} searchMatches={[]} activeSearchIndex={-1} searchNavigationNonce={0} retainText={false} onSelection={() => {}} onRendered={() => {}}
                  translationOverlayMode="translated"
                  translationBlocks={docTranslatedPages[page] ?? []}
                  hoveredTranslationBlockId={hoveredTrBlockId}
                  onHoverTranslationBlock={setHoveredTrBlockId} />
              </div>
          : readingMode === 'two-page'
            ? <div className="reader-spread">
                <PdfPage document={pdf} page={page} zoom={zoom} rotation={rotation} tool={tool} available={twoPageAvailable} annotations={pageAnnotations} selectedId={selectedId} searchMatches={currentSearchMatches} activeSearchIndex={activePageSearchIndex} searchNavigationNonce={searchTarget?.term === search.term && searchTarget.match.page === page ? searchTarget.nonce : 0} onSelection={captureSelection} onSelectionError={selectionError} onRendered={onRendered}
                  translationOverlayMode={docTranslateView === 'translated' ? 'translated' : 'off'}
                  translationBlocks={docTranslatedPages[page] ?? []}
                  hoveredTranslationBlockId={hoveredTrBlockId}
                  onHoverTranslationBlock={setHoveredTrBlockId}
                  onAnnotationClick={(item, pt) => { setSelectedId(item.id); setContextMenu(null); setActiveBubble({ annotationId: item.id, anchor: pt }); }}
                  onAnnotationContextMenu={(item, pt) => { setSelectedId(item.id); setActiveBubble(null); setContextMenu({ kind: 'annotation', annotation: item, x: pt.x, y: pt.y }); }}
                  onPageContextMenu={(targetPage, pt) => { setActiveBubble(null); setContextMenu({ kind: 'page', page: targetPage, x: pt.x, y: pt.y }); }}
                  onAreaSelection={(targetPage, rect, pt) => void saveAreaAnnotation(targetPage, rect, pt)}
                  onPdfLinkClick={link => void handlePdfLinkClick(link)}
                  onPdfLinkHover={handlePdfLinkHover}
                  linkTargetFlash={linkTargetFlash?.page === page ? { y: linkTargetFlash.y, nonce: linkTargetFlash.nonce } : null} />
                {spreadSecondPage && <PdfPage document={pdf} page={spreadSecondPage} zoom={zoom} rotation={rotation} tool={tool} available={twoPageAvailable} annotations={secondPageAnnotations} selectedId={selectedId} searchMatches={secondSearchMatches} activeSearchIndex={-1} searchNavigationNonce={0} onSelection={captureSelection} onSelectionError={selectionError} onRendered={() => {}}
                  translationOverlayMode={docTranslateView === 'translated' ? 'translated' : 'off'}
                  translationBlocks={docTranslatedPages[spreadSecondPage] ?? []}
                  hoveredTranslationBlockId={hoveredTrBlockId}
                  onHoverTranslationBlock={setHoveredTrBlockId}
                  onAnnotationClick={(item, pt) => { setSelectedId(item.id); setContextMenu(null); setActiveBubble({ annotationId: item.id, anchor: pt }); }}
                  onAnnotationContextMenu={(item, pt) => { setSelectedId(item.id); setActiveBubble(null); setContextMenu({ kind: 'annotation', annotation: item, x: pt.x, y: pt.y }); }}
                  onPageContextMenu={(targetPage, pt) => { setActiveBubble(null); setContextMenu({ kind: 'page', page: targetPage, x: pt.x, y: pt.y }); }}
                  onAreaSelection={(targetPage, rect, pt) => void saveAreaAnnotation(targetPage, rect, pt)}
                  onPdfLinkClick={link => void handlePdfLinkClick(link)}
                  onPdfLinkHover={handlePdfLinkHover}
                  linkTargetFlash={linkTargetFlash?.page === spreadSecondPage ? { y: linkTargetFlash.y, nonce: linkTargetFlash.nonce } : null} />}
              </div>
            : <PdfPage document={pdf} page={page} zoom={zoom} rotation={rotation} tool={tool} available={available} annotations={pageAnnotations} selectedId={selectedId} searchMatches={currentSearchMatches} activeSearchIndex={activePageSearchIndex} searchNavigationNonce={searchTarget?.term === search.term && searchTarget.match.page === page ? searchTarget.nonce : 0} onSelection={captureSelection} onSelectionError={selectionError} onRendered={onRendered}
                translationOverlayMode={docTranslateView === 'translated' ? 'translated' : 'off'}
                translationBlocks={docTranslatedPages[page] ?? []}
                hoveredTranslationBlockId={hoveredTrBlockId}
                onHoverTranslationBlock={setHoveredTrBlockId}
                onAnnotationClick={(item, pt) => { setSelectedId(item.id); setContextMenu(null); setActiveBubble({ annotationId: item.id, anchor: pt }); }}
                onAnnotationContextMenu={(item, pt) => { setSelectedId(item.id); setActiveBubble(null); setContextMenu({ kind: 'annotation', annotation: item, x: pt.x, y: pt.y }); }}
                onPageContextMenu={(targetPage, pt) => { setActiveBubble(null); setContextMenu({ kind: 'page', page: targetPage, x: pt.x, y: pt.y }); }}
                onAreaSelection={(targetPage, rect, pt) => void saveAreaAnnotation(targetPage, rect, pt)}
                onPdfLinkClick={link => void handlePdfLinkClick(link)}
                onPdfLinkHover={handlePdfLinkHover}
                linkTargetFlash={linkTargetFlash?.page === page ? { y: linkTargetFlash.y, nonce: linkTargetFlash.nonce } : null} />)}
      </div>

      <div className="reader-notes-shell" hidden={rightPanel === null} style={{ width: notesWidth.width }}><ResizeHandle label="调整阅读面板宽度" controls={domId('reader-right-panel')} side="right" width={notesWidth.width} min={notesWidth.min} max={notesWidth.max} threshold={140} onResize={notesWidth.save} onCollapse={closeRightPanel} disabled={mutationBusy} />
      <aside id={domId('reader-right-panel')} className="reader-side-panel" aria-label="阅读面板">
        <div className="reader-panel-tabs" role="group" aria-label="阅读面板视图"><button type="button" disabled={mutationBusy} aria-pressed={rightPanel === 'annotations'} onClick={() => setRightPanel('annotations')}>批注</button><button type="button" disabled={mutationBusy} aria-pressed={rightPanel === 'notes'} onClick={() => setRightPanel('notes')}>论文笔记</button><button type="button" disabled={mutationBusy} aria-pressed={rightPanel === 'translate'} onClick={() => setRightPanel('translate')}>翻译</button><button type="button" disabled={mutationBusy} aria-pressed={rightPanel === 'ai'} onClick={() => setRightPanel('ai')}>AI</button><button type="button" aria-label="切换阅读面板宽度" onClick={() => notesWidth.save(notesWidth.width < 420 ? notesWidth.max : 320)}>宽度</button><button type="button" disabled={mutationBusy} className="reader-panel-close" aria-label="关闭阅读面板" onClick={closeRightPanel}>关闭</button></div>
        <div id={domId('reader-annotations')} className="reader-annotations" hidden={rightPanel !== 'annotations'} aria-label="文献标注"><div className="reader-ann-head-row"><h3>阅读批注{hasAnnotationEditChanges(annotationDraft) && <span className="reader-count"> · 编辑未保存</span>}</h3>{(paperAnnotations.length > 0 || localNotes.some(note => note.paperId === paper.id)) && <button type="button" className="reader-ann-export-btn" title="复制本篇全部批注与笔记为 Markdown" onClick={copyPaperSummaryMarkdown}>复制整理 MD</button>}</div>
        <p className="reader-muted">选中正文即可通过浮窗一键高亮/下划线/波浪线/删除线，或在此处记录详细评论。</p>
        {selection && <form className="reader-selection" onSubmit={event => { event.preventDefault(); void saveAnnotation('comment'); }}>
          <h4>{annotationPageLabel(selection)}的选区</h4>
          <p className="reader-muted" role="status">{annotationFragments(selection).length > 1 ? '跨页批注按页分别定位，一次事务保存全部页面。' : '按当前页文本坐标定位。'}</p>
          {annotationFragments(selection).map(fragment => <div key={fragment.page}><span className="reader-muted">第 {fragment.page} 页</span><blockquote>{fragment.quote}</blockquote></div>)}
          <div className="reader-selection-grid">
            <div>
              <label htmlFor={domId('reader-style')}>标注样式</label>
              <select id={domId('reader-style')} disabled={mutationBusy} value={activeStyle === 'area' ? 'highlight' : activeStyle} onChange={event => { if (!mutationLock.current) setActiveStyle(event.target.value as AnnotationStyle); }}>
                <option value="highlight">高亮</option>
                <option value="underline">下划线</option>
                <option value="squiggly">波浪线</option>
                <option value="strikethrough">删除线</option>
              </select>
            </div>
            <div>
              <label htmlFor={domId('reader-color')}>标注颜色</label>
              <select id={domId('reader-color')} disabled={mutationBusy} value={color} onChange={event => { if (!mutationLock.current) setColor(event.target.value as Annotation['color']); }}>{Object.entries(colorLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            </div>
          </div>
          <label htmlFor={domId('reader-comment')}>评论</label><textarea id={domId('reader-comment')} disabled={mutationBusy} value={comment} maxLength={1000000} onChange={event => { if (mutationLock.current || !availableRef.current) return; commentRef.current = event.target.value; setComment(event.target.value); publishState(); }} placeholder="记录你的理解、疑问或待验证之处" rows={4} />
          <div className="reader-selection-actions"><button type="button" disabled={mutationBusy} onClick={() => void saveAnnotation('highlight')}>保存高亮</button><button type="submit" disabled={mutationBusy || !comment.trim()}>保存评论</button><button type="button" disabled={mutationBusy} onClick={() => void cancelSelection()}>取消</button></div>
        </form>}
        {annotationDraft && <form className="reader-selection reader-annotation-editor" data-annotation-editor="" aria-label="编辑批注" aria-busy={sessionBusy} onSubmit={event => { event.preventDefault(); void saveEditedAnnotation(); }} onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); void cancelAnnotationEdit(); }
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void saveEditedAnnotation(); }
        }}>
          <h4>编辑第 {annotationDraft.expected.page} 页批注{hasAnnotationEditChanges(annotationDraft) ? ' · 未保存' : ''}</h4>
          <p className="reader-muted">仅修改样式、类型、颜色和评论；页码、引文和坐标保持不变。Ctrl+Enter 保存，Esc 取消。</p>
          <blockquote>{annotationDraft.expected.quote}</blockquote>
          {annotationConflict && <div className="reader-annotation-conflict" role="alert" data-annotation-conflict={annotationConflict}>
            <p>{annotationEditConflictMessage(annotationConflict)}</p>
            {annotationConflict === 'changed' && <button type="button" disabled={mutationBusy} onClick={() => void editAnnotation(annotationDraft.expected, true)}>载入已存版本</button>}
          </div>}
          <label htmlFor={domId('reader-annotation-edit-kind')}>批注类型</label><select id={domId('reader-annotation-edit-kind')} disabled={mutationBusy} value={annotationDraft.kind} onChange={event => { if (!mutationLock.current && availableRef.current && annotationDraftRef.current) updateAnnotationDraft({ ...annotationDraftRef.current, kind: event.target.value as Annotation['kind'] }); }}><option value="highlight">高亮</option><option value="comment">评论</option></select>
          {annotationDraft.style !== 'area' && (
            <>
              <label htmlFor={domId('reader-annotation-edit-style')}>批注样式</label>
              <select id={domId('reader-annotation-edit-style')} disabled={mutationBusy} value={annotationDraft.style} onChange={event => { if (!mutationLock.current && availableRef.current && annotationDraftRef.current) updateAnnotationDraft({ ...annotationDraftRef.current, style: event.target.value as AnnotationStyle }); }}>
                <option value="highlight">高亮</option>
                <option value="underline">下划线</option>
                <option value="squiggly">波浪线</option>
                <option value="strikethrough">删除线</option>
              </select>
            </>
          )}
          <label htmlFor={domId('reader-annotation-edit-color')}>批注颜色</label><select id={domId('reader-annotation-edit-color')} disabled={mutationBusy} value={annotationDraft.color} onChange={event => { if (!mutationLock.current && availableRef.current && annotationDraftRef.current) updateAnnotationDraft({ ...annotationDraftRef.current, color: event.target.value as Annotation['color'] }); }}>{Object.entries(colorLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <label htmlFor={domId('reader-annotation-edit-comment')}>评论内容</label><textarea ref={annotationEditorRef} id={domId('reader-annotation-edit-comment')} disabled={mutationBusy} value={annotationDraft.comment} maxLength={1000000} rows={4} onChange={event => { if (!mutationLock.current && availableRef.current && annotationDraftRef.current) updateAnnotationDraft({ ...annotationDraftRef.current, comment: event.target.value }); }} />
          <div className="reader-selection-actions"><button type="submit" disabled={mutationBusy || !!annotationConflict || !hasAnnotationEditChanges(annotationDraft) || (annotationDraft.kind === 'comment' && !annotationDraft.comment.trim())}>保存修改</button><button type="button" disabled={mutationBusy} onClick={() => void cancelAnnotationEdit()}>取消编辑</button></div>
        </form>}
        <p className="reader-feedback" role="status" aria-live="polite" aria-atomic="true">{sessionBusy ? '正在保存…' : message}</p>
        <div className="reader-annotation-filters" role="search" aria-label="查找阅读批注">
          <label htmlFor={domId('reader-annotation-query')}>查找批注</label><input id={domId('reader-annotation-query')} type="search" placeholder="查找引文或评论" maxLength={1000} value={annotationFilters.query} onChange={event => setAnnotationFilters(current => ({ ...current, query: event.target.value }))} />
          <div className="reader-annotation-filter-row"><label>颜色<select aria-label="按批注颜色筛选" value={annotationFilters.color} onChange={event => setAnnotationFilters(current => ({ ...current, color: event.target.value as AnnotationFilters['color'] }))}><option value="all">全部颜色</option>{Object.entries(colorLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label>类型<select aria-label="按批注类型筛选" value={annotationFilters.kind} onChange={event => setAnnotationFilters(current => ({ ...current, kind: event.target.value as AnnotationFilters['kind'] }))}><option value="all">全部类型</option><option value="highlight">高亮</option><option value="comment">评论</option></select></label></div>
          <label className="reader-annotation-style-filter">样式<select aria-label="按批注样式筛选" value={annotationFilters.style ?? 'all'} onChange={event => setAnnotationFilters(current => ({ ...current, style: event.target.value as AnnotationFilters['style'] }))}><option value="all">全部样式</option>{Object.entries(ANNOTATION_STYLE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <p className="reader-muted" role="status" aria-live="polite">显示 {visibleAnnotations.length} / {paperAnnotations.length} 条{annotationDraft ? ' · 当前编辑批注始终保留可见' : ''}</p>
        </div>
        {paperAnnotations.length === 0 ? <p className="reader-muted">尚无标注。选中正文或在页面上框选区域即可留下批注。</p> : visibleAnnotations.length === 0 ? <p className="reader-muted">没有符合条件的批注。请调整筛选或查找词。</p> : <ol className="reader-annotation-list">
          {visibleAnnotations.map(annotation => {
            const style = annotationStyle(annotation);
            return <li key={annotation.id} data-annotation-list-id={annotation.id} className={selectedId === annotation.id ? 'is-selected' : ''}>
              <div className="reader-annotation-meta"><span className={'reader-color-dot reader-mark-' + annotation.color} aria-hidden="true" /><span>第 {annotation.page} 页 · {ANNOTATION_STYLE_LABELS[style]}{annotation.kind === 'comment' ? ' · 评论' : ''} · {colorLabels[annotation.color]}{annotationDraft?.expected.id === annotation.id ? ' · 编辑中' : ''}</span></div>
              <blockquote>{annotation.quote}</blockquote>{annotation.comment && <p className="reader-comment-text">{annotation.comment}</p>}
              <div className="reader-annotation-actions"><button type="button" disabled={mutationBusy || !pdf || annotation.page > count} onClick={() => goToPage(annotation.page, annotation.id)} aria-label={'跳转第 ' + annotation.page + ' 页标注：' + annotation.quote.slice(0, 30)}>跳转原文</button><button type="button" disabled={mutationBusy || annotationDraft?.expected.id === annotation.id} onClick={event => void editAnnotation(annotation, false, event.currentTarget)} aria-label={'编辑第 ' + annotation.page + ' 页批注：' + annotation.quote.slice(0, 30)}>编辑</button><button type="button" disabled={mutationBusy} onClick={() => void deleteAnnotation(annotation)} aria-label={'删除第 ' + annotation.page + ' 页标注：' + annotation.quote.slice(0, 30)}>删除</button></div>
            </li>;
          })}
        </ol>}
        </div>
        <div id={domId('reader-notes')} className="reader-notes" hidden={rightPanel !== 'notes'}>
          {active && noteConflict && <div className="reader-note-error" data-reader-note-conflict role="alert" aria-label="笔记版本冲突">
            <p>{readerNoteConflictMessage(noteConflict)}</p><div className="reader-note-actions">
              {noteConflict === 'changed' && <button type="button" disabled={mutationBusy} data-reader-note-load-latest onClick={() => void loadLatestNoteVersion()}>载入已存版本</button>}
              <button type="button" disabled={mutationBusy || !noteDraft.text.trim()} data-reader-note-save-as-new onClick={() => void saveNote(true)}>另存为新笔记</button>
            </div>
          </div>}
          {active && <ReaderNotes notes={localNotes.filter(note => note.paperId === paper.id)} draft={noteDraft} busy={noteBusy} blocked={mutationBusy} message={noteMessage} error={noteError}
            onText={text => { if (mutationLock.current || !availableRef.current) return; updateNoteDraft({ ...noteDraftRef.current, text }); setNoteMessage(''); }} onSave={() => void saveNote()} onEdit={editNote} onDelete={note => void deleteNote(note)} onNew={() => editNote()} onCancel={() => editNote()} />}
        </div>
        <div id={domId('reader-translate')} className="reader-side-scroll" hidden={rightPanel !== 'translate'}>
          {active && rightPanel === 'translate' && (
            <ReaderTranslationPanel
              selectedQuote={selectionCombinedQuote}
              paperTitle={paper.bibliographicTitle || paper.title}
              currentPage={page}
              pageCount={pdf?.numPages || paper.pageCount || 1}
              hasSelection={Boolean(selection)}
              busy={mutationBusy}
              onExtractPageParagraphs={extractPageParagraphs}
              onTranslate={req => apiRef.current.translateText(req)}
              onGetSettings={() => apiRef.current.translationSettings()}
              onCopyText={value => { copyTextToClipboard(value); showToast('已复制译文'); }}
              onSaveAsComment={translated => void saveAnnotation('comment', { comment: translated, style: 'highlight', color })}
              onExcerptBilingual={(source, translated, providerLabel) => appendBilingualExcerptToNote(selection?.page ?? page, source, translated, providerLabel)}
              onOpenSettings={onOpenSettings}
            />
          )}
        </div>
        <div id={domId('reader-ai')} className="reader-side-scroll" hidden={rightPanel !== 'ai'}>
          {active && rightPanel === 'ai' && (
            <ReaderAiPanel
              api={api}
              paper={paper}
              busy={mutationBusy}
              handoffSession={handoffAgentSession}
              pendingVisual={pendingAgentVisual}
              pendingQuote={pendingAgentQuote}
              refreshNonce={aiPanelRefreshNonce}
              onRunAssistant={runPaperAiAssistant}
              onJumpToPage={targetPage => void goToPage(targetPage)}
              onOpenOtherPaper={onOpenOtherPaper}
              onOpenBilingualView={targetPage => {
                void reloadCachedDocTranslation(true);
                void goToPage(targetPage);
              }}
              onCopyText={value => { copyTextToClipboard(value); showToast('已复制 AI 内容'); }}
              onSaveToNote={saveAiContentToNote}
              onLibraryMutated={() => { void changedRef.current(); }}
              onOpenSettings={onOpenSettings}
            />
          )}
        </div>
      </aside></div>
    </div>

    {active && selection && selectionAnchor && !contextMenu && (
      <ReaderSelectionPopover
        anchor={selectionAnchor}
        activeColor={color}
        busy={mutationBusy}
        selectedQuote={selectionCombinedQuote}
        paperTitle={paper.bibliographicTitle || paper.title}
        translateTriggerNonce={translateTriggerNonce}
        onCopy={() => { copyTextToClipboard(selectionCombinedQuote); dismissPopover(false); window.getSelection()?.removeAllRanges(); showToast('已复制选中文本'); }}
        onCopyText={value => { copyTextToClipboard(value); showToast('已复制译文'); }}
        onCopyCitation={() => { copyTextToClipboard(formatSelectionCitation(paper, selection.page, selectionCombinedQuote)); dismissPopover(false); window.getSelection()?.removeAllRanges(); showToast('已复制带出处引文'); }}
        onQuickSave={(style, chosenColor) => void saveAnnotation('highlight', { style, color: chosenColor })}
        onSaveComment={(text, style, chosenColor) => void saveAnnotation('comment', { comment: text, style, color: chosenColor })}
        onExcerptToNote={() => { appendExcerptToNote(selection.page, selectionCombinedQuote); dismissPopover(false); window.getSelection()?.removeAllRanges(); }}
        onExcerptBilingualToNote={(source, translated, providerLabel) => { appendBilingualExcerptToNote(selection.page, source, translated, providerLabel); dismissPopover(false); window.getSelection()?.removeAllRanges(); }}
        onSearchInPdf={() => { searchTermInPdf(selectionCombinedQuote); dismissPopover(false); window.getSelection()?.removeAllRanges(); }}
        onSearchAcademic={onSearchAcademic ? () => { onSearchAcademic(selectionCombinedQuote.slice(0, 200)); dismissPopover(false); window.getSelection()?.removeAllRanges(); } : undefined}
        onAskAgent={() => {
          const quoteText = selectionCombinedQuote.trim();
          if (!quoteText) return;
          setPendingAgentQuote({ quote: quoteText, page: selection.page, nonce: Date.now() });
          setRightPanel('ai');
          dismissPopover(false);
          window.getSelection()?.removeAllRanges();
        }}
        onOpenPanelComment={() => { dismissPopover(true); setRightPanel('annotations'); requestAnimationFrame(() => document.getElementById(domId('reader-comment'))?.focus()); }}
        onTranslate={req => apiRef.current.translateText(req)}
        onGetTranslationSettings={() => apiRef.current.translationSettings()}
        onOpenSettings={onOpenSettings}
        onDismiss={keep => { dismissPopover(keep); if (!keep) window.getSelection()?.removeAllRanges(); }}
      />
    )}

    {active && pdf && hoveredLink && !contextMenu && !selectionAnchor && !activeBubble && (
      <ReaderLinkPreview
        document={pdf}
        link={hoveredLink.link}
        anchor={hoveredLink.anchor}
        rotation={rotation}
        onJump={() => void handlePdfLinkClick(hoveredLink.link)}
        onMouseEnter={clearLinkHoverTimers}
        onMouseLeave={() => handlePdfLinkHover(null)}
      />
    )}

    {active && bubbleAnnotation && activeBubble && !contextMenu && (
      <ReaderAnnotationBubble
        annotation={bubbleAnnotation}
        anchor={activeBubble.anchor}
        busy={mutationBusy}
        onChangeColor={nextColor => void quickUpdateAnnotation(bubbleAnnotation, { color: nextColor })}
        onChangeStyle={nextStyle => void quickUpdateAnnotation(bubbleAnnotation, { style: nextStyle })}
        onEdit={() => void editAnnotation(bubbleAnnotation)}
        onCopyQuote={() => { copyTextToClipboard(bubbleAnnotation.quote); showToast('已复制引文'); }}
        onCopyAreaImage={annotationStyle(bubbleAnnotation) === 'area' ? () => void copyAreaAnnotationScreenshot(bubbleAnnotation) : undefined}
        onAskAreaVision={annotationStyle(bubbleAnnotation) === 'area' ? mode => void askAgentAboutAreaAnnotation(bubbleAnnotation, mode) : undefined}
        onExcerptToNote={() => { appendExcerptToNote(bubbleAnnotation.page, bubbleAnnotation.quote); setActiveBubble(null); }}
        onDelete={() => void deleteAnnotation(bubbleAnnotation)}
        onClose={() => { setActiveBubble(null); if (!annotationDraftRef.current) setSelectedId(null); }}
      />
    )}

    {active && contextMenu && (
      <ReaderContextMenu
        target={contextMenu}
        busy={mutationBusy}
        tool={tool}
        viewMode={readingMode}
        theme={theme}
        onClose={() => setContextMenu(null)}
        onCopyText={value => { copyTextToClipboard(value); showToast('已复制文本'); }}
        onCopyCitation={() => { copyTextToClipboard(formatSelectionCitation(paper, selection?.page ?? page, selectionCombinedQuote || (contextMenu.kind === 'selection' ? contextMenu.quote : ''))); showToast('已复制带出处引文'); }}
        onQuickSaveSelection={(style, chosenColor) => void saveAnnotation('highlight', { style, color: chosenColor })}
        onOpenSelectionComment={() => { setRightPanel('annotations'); requestAnimationFrame(() => document.getElementById(domId('reader-comment'))?.focus()); }}
        onExcerptToNote={(targetPage, quote) => appendExcerptToNote(targetPage || selection?.page || page, quote)}
        onTranslateSelection={() => { setSelectionAnchor(current => current ?? selectionBoundingPoint()); setTranslateTriggerNonce(n => n + 1); }}
        onSearchInPdf={searchTermInPdf}
        onSearchAcademic={onSearchAcademic ? term => onSearchAcademic(term.slice(0, 200)) : undefined}
        onUpdateAnnotationColor={(item, nextColor) => void quickUpdateAnnotation(item, { color: nextColor })}
        onUpdateAnnotationStyle={(item, nextStyle) => void quickUpdateAnnotation(item, { style: nextStyle })}
        onEditAnnotation={item => void editAnnotation(item)}
        onDeleteAnnotation={item => void deleteAnnotation(item)}
        onChangeTool={next => setTool(next)}
        onChangeViewMode={changeReadingMode}
        onChangeTheme={changeTheme}
        onRotate={delta => setRotation(r => nextRotation(r, delta))}
        onFitZoom={mode => setZoom(mode)}
        onOpenLeftPanel={tab => { setLeftPanelTab(tab); setShowOutline(true); }}
        onOpenRightPanel={panel => setRightPanel(panel)}
      />
    )}

    {toast && <div className="reader-toast" role="status" aria-live="polite">{toast}</div>}

    {active && showShortcuts && (
      <div className="reader-shortcuts-popover" role="dialog" aria-label="阅读快捷键说明">
        <div className="reader-shortcuts-head">
          <strong>阅读快捷键</strong>
          <button type="button" className="reader-icon-btn" aria-label="关闭快捷键说明" onClick={() => setShowShortcuts(false)}><ReaderIcon name="close" size={14} /></button>
        </div>
        <dl className="reader-shortcuts-list">
          <div><dt><kbd>Ctrl</kbd> + <kbd>滚轮</kbd></dt><dd>平滑放大 / 缩小页面</dd></div>
          <div><dt><kbd>Ctrl</kbd> + <kbd>+</kbd> / <kbd>-</kbd> / <kbd>0</kbd></dt><dd>放大 / 缩小 / 适合宽度</dd></div>
          <div><dt>按住 <kbd>Space</kbd> 或中键</dt><dd>临时抓手拖拽页面</dd></div>
          <div><dt>点击引用 / 图表链接</dt><dd>跳转参考文献或图表位置</dd></div>
          <div><dt><kbd>Alt</kbd> + <kbd>←</kbd> / <kbd>→</kbd></dt><dd>阅读位置后退 / 前进</dd></div>
          <div><dt><kbd>R</kbd> / <kbd>Shift+R</kbd></dt><dd>顺 / 逆时针旋转 90°</dd></div>
          <div><dt>选中后按 <kbd>1</kbd>–<kbd>4</kbd></dt><dd>一键 4 色高亮</dd></div>
          <div><dt>选中后按 <kbd>U</kbd> / <kbd>W</kbd> / <kbd>S</kbd></dt><dd>下划线 / 波浪线 / 删除线</dd></div>
          <div><dt>选中后按 <kbd>T</kbd></dt><dd>划词翻译（支持传统 / AI 切换）</dd></div>
          <div><dt><kbd>Ctrl</kbd> + <kbd>F</kbd> / <kbd>?</kbd></dt><dd>文内搜索 / 快捷键速查</dd></div>
        </dl>
      </div>
    )}

    <footer className="reader-footer">
      <span>第 {spreadSecondPage ? page + '–' + spreadSecondPage : page} / {count} 页{rotation !== 0 ? ' · ' + rotation + '°' : ''}</span>
      <span>{tool === 'hand' ? '抓手模式：拖动平移页面' : tool === 'area' ? '区域框选：在页面上拖动画框批注' : '选中文字弹浮窗标注 · 悬停引用可预览'}</span>
      {pdf && count > 1 && page >= count && paper.status !== 'read' && !markedRead && (
        <button type="button" className="reader-mark-read-btn" disabled={mutationBusy} onClick={() => void markPaperAsRead()}>已读到末页 · 标为已读</button>
      )}
      <span className="reader-position" role="status">{positionState === 'saving' ? '正在保存位置…' : positionState === 'error' ? '位置未保存' : '位置已保存'}</span>
      <span>{Math.round(renderedScale * 100)}%</span>
    </footer>
  </section>;
}
