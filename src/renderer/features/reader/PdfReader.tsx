import { useConfirm } from '../library/ConfirmDialog';
import { canFocus, createFocusHandoff, nextCardTarget, type FocusHandoff } from '../library/library-a11y';
import { ResizeHandle, usePanelWidth, useWindowWidth } from '../library/ResizablePanel';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist';
import { loadPdfDocument } from '../search/pdf-text';
import { usePdfSearch } from '../search/use-pdf-search';
import { MAX_SEARCH_MATCHES, type PdfSearchMatch } from '../search/matching';
import viewerCss from 'pdfjs-dist/web/pdf_viewer.css?inline';
import type { Annotation, Note, PdfReaderProps } from '../../../shared/contracts';
import { annotationFragments, annotationPageLabel, annotationSelectionError, sameAnnotationSelection, saveAnnotationSelection } from './annotation-selection';
import { annotationEditConflict, annotationEditConflictMessage, applyAnnotationEditResult, createAnnotationEditDraft, filterAnnotations, hasAnnotationEditChanges, sameAnnotation, saveAnnotationEdit, type AnnotationEditDraft, type AnnotationFilters } from './annotation-edit';
import ReaderNotes from './ReaderNotes';
import { shouldProtectReaderExit, unsavedReaderContent } from './reader-guards';
import { canSaveNoteDraft, createNoteDraft, hasNoteDraftChanges, type NoteDraft } from './note-draft';
import { readerNoteAsNew, readerNoteConflict, readerNoteConflictMessage, reconcileReaderNoteDraft, saveReaderNoteDraft } from './reader-note-version';
import PdfPage, { type TextSelection, type ZoomMode } from './PdfPage';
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
function errorText(error: unknown) { return error instanceof Error ? error.message : String(error); }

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
  retainOnReturn?: boolean;
  idPrefix?: string;
  sessionRef?: Ref<ReaderSessionHandle>;
  onSessionStateChange?(state: ReaderSessionState): void;
}

/** A keyed session ensures every async completion remains bound to the original paper/hash. */
export default function PdfReader(props: RetainedPdfReaderProps) {
  return <ReaderSession key={props.paper.id + ':' + props.paper.sha256} {...props} />;
}

function ReaderSession({ paper, annotations, notes, api, onChanged, onClose, jumpToPage, initialSearch, active = true, sessionAvailable = true, workspaceBlocked = false, searchNonce, retainOnReturn = false, idPrefix, sessionRef, onSessionStateChange }: RetainedPdfReaderProps) {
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
  const [showSearch, setShowSearch] = useState(Boolean(initialSearch?.trim()));
  const [searchTarget, setSearchTarget] = useState<{ match: PdfSearchMatch; term: string; nonce: number } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [page, setPage] = useState(Math.max(1, paper.lastPage || 1));
  const [pageInput, setPageInput] = useState(String(Math.max(1, paper.lastPage || 1)));
  const [zoom, setZoom] = useState<ZoomMode>('width');
  const [readingMode, setReadingMode] = useState<'continuous' | 'single'>('continuous');
  const [pageNavigation, setPageNavigation] = useState<{ page: number; nonce: number } | null>(null);
  const navigationNonce = useRef(0);
  // This identity-keyed session outlives active page canvases and keeps page-relative progress.
  const readingAnchor = useRef<PageAnchor | null>(null);
  const [renderedScale, setRenderedScale] = useState(1);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [outlineState, setOutlineState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [showOutline, setShowOutline] = useState(false);
  const [rightPanel, setRightPanel] = useState<'annotations' | 'notes' | null>(null);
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
  const selectionRef = useRef<TextSelection | null>(null);
  const selectionCaptureVersion = useRef(0);
  const [annotationDraft, setAnnotationDraft] = useState<AnnotationEditDraft | null>(null);
  const annotationDraftRef = useRef<AnnotationEditDraft | null>(null);
  const annotationEditorRef = useRef<HTMLTextAreaElement>(null);
  const annotationEditTrigger = useRef<{ id: string; element: HTMLButtonElement } | null>(null);
  const [annotationFilters, setAnnotationFilters] = useState<AnnotationFilters>({ color: 'all', kind: 'all', query: '' });
  const [comment, setComment] = useState('');
  const [color, setColor] = useState<Annotation['color']>('yellow');
  const [localAnnotations, setLocalAnnotations] = useState(annotations);
  const latestAnnotationsRef = useRef(annotations);
  const receivedAnnotations = useRef(annotations);
  if (receivedAnnotations.current !== annotations) { receivedAnnotations.current = annotations; latestAnnotationsRef.current = annotations; }
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // PdfPage focuses a selected annotation on mount; reactivation keeps tab keyboard focus.
  useEffect(() => { if (!active) setSelectedId(null); }, [active]);
  const [sessionBusy, setMutationBusy] = useState(false);
  const mutationBusy = sessionBusy || !sessionAvailable || workspaceBlocked;
  const scrollBlocked = sessionBusy || workspaceBlocked;
  const scrollBlockedRef = useRef(scrollBlocked); scrollBlockedRef.current = scrollBlocked;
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
  function clearDraft() { selectionCaptureVersion.current++; selectionRef.current = null; setSelection(null); setComment(''); commentRef.current = ''; updateAnnotationDraft(null); }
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
  useEffect(() => {
    if (activeRef.current && showSearch && pdf) { searchInputRef.current?.focus(); searchInputRef.current?.select(); }
  }, [showSearch, pdf]);
  useEffect(() => {
    if (!active) return;
    const openSearch = (event: globalThis.KeyboardEvent) => {
      if (!activeRef.current) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault(); setShowSearch(true);
        searchInputRef.current?.focus(); searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', openSearch);
    return () => window.removeEventListener('keydown', openSearch);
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

  const captureSelection = useCallback(async (value: TextSelection | null) => {
    if (sameAnnotationSelection(value, selectionRef.current)) return;
    const version = ++selectionCaptureVersion.current;
    const request = navigationGate.current!.begin();
    if (request === null || !await canDiscardDraft() || version !== selectionCaptureVersion.current || !isNavigationCurrent(request)) return;
    clearDraft(); selectionRef.current = value; setSelection(value);
    if (value) { setRightPanel('annotations'); setActionError(''); setMessage(''); }
  }, [canDiscardDraft]);
  const selectionError = useCallback((error: string) => { if (activeRef.current && availableRef.current && !mutationLock.current) setActionError(error); }, []);
  const onRendered = useCallback((scale: number) => { setRenderedScale(scale); }, []);
  const onScrolledPage = useCallback((value: number) => {
    if (scrollBlockedRef.current) return;
    setPage(current => current === value ? current : value);
    setSearchTarget(current => current && current.match.page !== value ? null : current);
  }, []);
  function navigatePage(nextPage: number) {
    navigationGate.current!.invalidate();
    readingAnchor.current = { page: nextPage, progress: 0, gapOffset: 0 };
    setPage(nextPage);
    setPageNavigation({ page: nextPage, nonce: ++navigationNonce.current });
    if (readingMode === 'single') viewportRef.current?.scrollTo({ top: 0, left: 0 });
  }
  useEffect(() => { if (!active) { setPageNavigation(null); setSearchTarget(null); } }, [active]);
  const count = pdf?.numPages ?? Math.max(1, paper.pageCount);
  const paperAnnotations = localAnnotations.filter(annotation => annotation.paperId === paper.id && annotation.sha256 === paper.sha256);
  const pageAnnotations = paperAnnotations.filter(annotation => annotation.page === page);
  const annotationConflict = annotationEditConflict(annotationDraft, latestAnnotationsRef.current);
  const visibleAnnotations = filterAnnotations(paperAnnotations, annotationFilters, annotationDraft?.expected.id);
  // Focus a newly opened editor, not a preserved editor when its document tab reactivates.
  useEffect(() => { if (annotationDraft && rightPanel === 'annotations' && activeRef.current && availableRef.current) annotationEditorRef.current?.focus({ preventScroll: true }); }, [annotationDraft?.expected.id, rightPanel]);

  async function goToPage(value: number, annotationId: string | null = null, pendingRequest?: number) {
    if (!pdf || mutationLock.current || !activeRef.current || !availableRef.current) return;
    const request = pendingRequest ?? navigationGate.current!.begin();
    if (request === null || !isNavigationCurrent(request)) return;
    const nextPage = clampPage(value, pdf.numPages);
    if (readingMode === 'single' && nextPage === page && annotationId === null) return;
    const allowed = await canDiscardDraft();
    if (!isNavigationCurrent(request)) return;
    if (!allowed) { setPageInput(String(page)); return; }
    navigatePage(nextPage); setSelectedId(annotationId); setSearchTarget(null); clearDraft();
  }
  // Default marker highlights the first result on the visible page without navigating or discarding drafts.
  const currentSearchMatches = search.matches.filter(match => match.page === page);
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
  async function jumpToOutline(item: OutlineItem) {
    if (!pdf || !item.dest || mutationLock.current || !activeRef.current || !availableRef.current) return;
    const request = navigationGate.current!.begin();
    if (request === null) return;
    const document = pdf;
    try {
      const dest: unknown = typeof item.dest === 'string' ? await document.getDestination(item.dest) : item.dest;
      if (!isNavigationCurrent(request)) return;
      if (!Array.isArray(dest) || !dest.length) throw new Error('目录目标不可用');
      const ref: unknown = dest[0]; let index: number;
      if (typeof ref === 'number' && Number.isInteger(ref)) index = ref;
      else if (ref && typeof ref === 'object' && 'num' in ref && 'gen' in ref && typeof ref.num === 'number' && typeof ref.gen === 'number') index = await document.getPageIndex({ num: ref.num, gen: ref.gen });
      else throw new Error('目录目标不是有效页码');
      if (isNavigationCurrent(request)) await goToPage(index + 1, null, request);
    } catch (error) { if (isNavigationCurrent(request)) setActionError('无法跳转目录：' + errorText(error)); }
  }
  function renderOutline(items: OutlineItem[], prefix = 'outline') {
    return <ul className="reader-outline-list">{items.map((item, index) => <li key={prefix + ':' + index}>
      <button type="button" disabled={!item.dest || mutationBusy} onClick={() => void jumpToOutline(item)} title={item.dest ? item.title : '此目录项没有页内目标'}>{item.title || '未命名章节'}</button>
      {item.items.length > 0 && renderOutline(item.items, prefix + ':' + index)}
    </li>)}</ul>;
  }

  async function saveAnnotation(kind: Annotation['kind']) {
    const selected = selectionRef.current;
    if (!selected || mutationLock.current || !activeRef.current || !availableRef.current || !pdf) return;
    const invalid = annotationSelectionError(selected, pdf.numPages);
    if (invalid) { setActionError(invalid); return; }
    if (kind === 'comment' && !commentRef.current.trim()) { setActionError('请先填写评论，再保存。'); return; }
    const request = navigationGate.current!.begin();
    if (request === null) return;
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focus = createFocusHandoff(origin); let savedSelection = false;
    if (kind === 'highlight' && (!await canDiscardDraft() || !isNavigationCurrent(request) || selectionRef.current !== selected)) { focus.cancel(); return; }
    setSessionBusy(true); setActionError(''); setMessage('');
    try {
      const saved = await saveAnnotationSelection(apiRef.current, paper.id, paper.sha256, selected, kind, color, commentRef.current, pdf.numPages);
      if (mounted.current) {
        const ids = new Set(saved.map(item => item.id));
        updateAnnotations([...latestAnnotationsRef.current.filter(item => !ids.has(item.id)), ...saved]);
        savedSelection = true; clearDraft(); setSelectedId(saved[0]?.id ?? null);
        setMessage(annotationPageLabel(selected) + (kind === 'comment' ? '评论' : '高亮') + '已一次保存到本地文献库。');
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
    clearDraft(); updateAnnotationDraft(createAnnotationEditDraft(latest)); setRightPanel('annotations'); setSelectedId(latest.id); setActionError(''); setMessage(loadLatest ? '已载入最新已存批注。' : '');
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
    setSessionBusy(true); setActionError('');
    try {
      await apiRef.current.deleteAnnotationChecked(annotation.id, annotation); removed = true;
      if (mounted.current) { updateAnnotations(latestAnnotationsRef.current.filter(item => item.id !== annotation.id)); if (annotationDraftRef.current?.expected.id === annotation.id) updateAnnotationDraft(null); setSelectedId(current => current === annotation.id ? null : current); setMessage('标注已删除。'); }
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
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowRight' || event.key === 'PageDown') { event.preventDefault(); goToPage(page + 1); }
    else if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); goToPage(page - 1); }
    else if (event.key === 'Home') { event.preventDefault(); goToPage(1); }
    else if (event.key === 'End') { event.preventDefault(); goToPage(count); }
    else if (event.key === 'Escape') { await cancelSelection(); }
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
    setRightPanel(null);
    (rightPanel === 'notes' ? notesToggleRef : annotationToggleRef).current?.focus();
  }
  function toggleRightPanel(panel: 'annotations' | 'notes') {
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

  return <section className="qidu-reader" aria-label={'阅读文献：' + paper.title} onKeyDown={handleKeyboard}>
    <style>{scopedViewerCss}</style>
    <header className="reader-header">
      <button type="button" disabled={sessionBusy || workspaceBlocked} aria-label="返回文献库" onClick={() => void closeReader()} className="reader-back">返回文献库</button>
      <div className="reader-heading"><h2 title={paper.title}>{paper.title}</h2><p className="reader-sr-only">{paper.authors || paper.filename}</p></div>
    <div className="reader-toolbar" role="toolbar" aria-label="阅读工具">
      <div className="reader-navigation"><button type="button" disabled={mutationBusy || !pdf || page <= 1} aria-label="上一页" onClick={() => goToPage(page - 1)}>上一页</button>
        <form onSubmit={event => { event.preventDefault(); const next = Number(pageInput); if (Number.isInteger(next) && next >= 1 && next <= count) goToPage(next); else { setPageInput(String(page)); setActionError('请输入 1 到 ' + count + ' 之间的整数页码。'); } }}>
          <label htmlFor={domId('reader-page-number')}>页码</label><input id={domId('reader-page-number')} type="number" min={1} max={count} value={pageInput} disabled={mutationBusy || !pdf} onChange={event => setPageInput(event.target.value)} aria-label="页码，输入后按回车跳转" /><span> / {count}</span>
        </form><button type="button" disabled={mutationBusy || !pdf || page >= count} aria-label="下一页" onClick={() => goToPage(page + 1)}>下一页</button></div>
      <div className="reader-zoom"><button type="button" disabled={mutationBusy || !pdf || renderedScale <= 0.1} aria-label="缩小" onClick={() => { if (mutationLock.current || !availableRef.current) return; setZoom(Math.max(0.1, renderedScale / 1.2)); }}>−</button>
        <label htmlFor={domId('reader-zoom-select')} className="reader-sr-only">缩放模式</label><select id={domId('reader-zoom-select')} disabled={mutationBusy || !pdf} value={typeof zoom === 'number' ? 'custom' : zoom} onChange={event => { if (mutationLock.current || !availableRef.current) return; const value = event.target.value; setZoom(value === 'width' || value === 'page' ? value : Number(value)); }}>
          <option value="width">适合宽度</option><option value="page">适合整页</option>{typeof zoom === 'number' && <option value="custom">{Math.round(zoom * 100)}%</option>}
          {[0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map(value => <option key={value} value={value}>{value * 100}%</option>)}</select>
        <button type="button" disabled={mutationBusy || !pdf || renderedScale >= 4} aria-label="放大" onClick={() => { if (mutationLock.current || !availableRef.current) return; setZoom(Math.min(4, renderedScale * 1.2)); }}>＋</button></div>
      <label className="reader-reading-mode"><span className="reader-sr-only">阅读模式</span><select aria-label="阅读模式" value={readingMode} disabled={mutationBusy || !pdf} onChange={event => {
        if (mutationLock.current || !availableRef.current) return;
        setPageNavigation(null); setSearchTarget(null);
        readingAnchor.current = null;
        setReadingMode(event.target.value === 'single' ? 'single' : 'continuous');
      }}><option value="continuous">连续滚动</option><option value="single">单页</option></select></label>
      <div className="reader-view-toggles">
        <button ref={searchToggleRef} type="button" aria-label="文内搜索" title="文内搜索（Ctrl+F）" aria-expanded={showSearch} aria-controls={domId('reader-search')} onClick={() => { setShowSearch(value => !value); if (showSearch) searchToggleRef.current?.focus(); }}>搜索</button>
        <button ref={outlineToggleRef} type="button" aria-label="文献目录" aria-expanded={showOutline} aria-controls={domId('reader-outline')} onClick={() => setShowOutline(value => !value)}>目录</button>
        <button ref={annotationToggleRef} type="button" disabled={mutationBusy} aria-label="阅读批注" aria-expanded={rightPanel === 'annotations'} aria-controls={domId('reader-annotations')} onClick={() => toggleRightPanel('annotations')}>批注 <span className="reader-count">{paperAnnotations.length}</span></button>
        <button ref={notesToggleRef} type="button" disabled={mutationBusy} aria-label="阅读笔记" aria-expanded={rightPanel === 'notes'} aria-controls={domId('reader-notes')} onClick={() => toggleRightPanel('notes')}>笔记{hasNoteDraftChanges(noteDraft) && <span className="reader-draft-dot" title="笔记有未保存修改" aria-label="有未保存修改" />}</button>
      </div>
    </div>
    </header>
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
      {showOutline && <div className="reader-outline-shell" style={{ width: outlineWidth.width }}><aside id={domId('reader-outline')} className="reader-outline" aria-label="PDF 目录"><div className="reader-panel-heading"><h3>文献目录</h3><button type="button" aria-label="切换阅读目录宽度" onClick={() => outlineWidth.save(outlineWidth.width < 300 ? outlineWidth.max : 220)}>宽度</button><button type="button" aria-label="关闭文献目录" onClick={() => { setShowOutline(false); outlineToggleRef.current?.focus(); }}>关闭</button></div>
        {outlineState === 'loading' && <p className="reader-muted">正在读取目录…</p>}{outlineState === 'error' && <p className="reader-muted">目录无法读取，可通过页码浏览。</p>}
        {outlineState === 'ready' && (outline.length ? renderOutline(outline) : <p className="reader-muted">此文献没有内嵌目录。使用页码或方向键浏览。</p>)}
      </aside><ResizeHandle label="调整阅读目录宽度" controls={domId('reader-outline')} side="left" width={outlineWidth.width} min={outlineWidth.min} max={outlineWidth.max} threshold={100} onResize={outlineWidth.save} onCollapse={() => { setShowOutline(false); outlineToggleRef.current?.focus(); }} disabled={mutationBusy} /></div>}
      <div className="reader-viewport" ref={viewportRef} inert={scrollBlocked} style={scrollBlocked ? { overflow: 'hidden' } : undefined} tabIndex={0} aria-label="PDF 阅读区域；左右方向键翻页，Home 和 End 跳转首尾页">
        {loadState === 'loading' && <div className="reader-placeholder" role="status"><h3>正在打开文献…</h3><p>原始 PDF 保持不变，标注保存在本地文献库。</p></div>}
        {loadState === 'error' && <div className="reader-placeholder reader-error" role="alert"><h3>无法打开这份 PDF</h3><p>{loadError}</p><p>请检查原文是否完整；加密文献需先提供未加密的阅读副本。</p></div>}
        {active && sessionAvailable && pdf && (readingMode === 'continuous'
          ? <ContinuousPdfPages document={pdf} viewportRef={viewportRef} readingAnchor={readingAnchor} scrollBlocked={scrollBlocked} page={page} navigation={pageNavigation} zoom={zoom} available={available}
            annotations={paperAnnotations} selectedId={selectedId} searchMatches={search.matches} searchTerm={search.term} searchTarget={searchTarget}
            onPageChange={onScrolledPage} onSelection={captureSelection} onSelectionError={selectionError} onRendered={onRendered} />
          : <PdfPage document={pdf} page={page} zoom={zoom} available={available} annotations={pageAnnotations} selectedId={selectedId} searchMatches={currentSearchMatches} activeSearchIndex={activePageSearchIndex} searchNavigationNonce={searchTarget?.term === search.term && searchTarget.match.page === page ? searchTarget.nonce : 0} onSelection={captureSelection} onSelectionError={selectionError} onRendered={onRendered} />)}
      </div>
      <div className="reader-notes-shell" hidden={rightPanel === null} style={{ width: notesWidth.width }}><ResizeHandle label="调整阅读面板宽度" controls={domId('reader-right-panel')} side="right" width={notesWidth.width} min={notesWidth.min} max={notesWidth.max} threshold={140} onResize={notesWidth.save} onCollapse={closeRightPanel} disabled={mutationBusy} />
      <aside id={domId('reader-right-panel')} className="reader-side-panel" aria-label="阅读面板">
        <div className="reader-panel-tabs" role="group" aria-label="阅读面板视图"><button type="button" disabled={mutationBusy} aria-pressed={rightPanel === 'annotations'} onClick={() => setRightPanel('annotations')}>批注</button><button type="button" disabled={mutationBusy} aria-pressed={rightPanel === 'notes'} onClick={() => setRightPanel('notes')}>论文笔记</button><button type="button" aria-label="切换阅读面板宽度" onClick={() => notesWidth.save(notesWidth.width < 420 ? notesWidth.max : 320)}>宽度</button><button type="button" disabled={mutationBusy} className="reader-panel-close" aria-label="关闭阅读面板" onClick={closeRightPanel}>关闭</button></div>
        <div id={domId('reader-annotations')} className="reader-annotations" hidden={rightPanel !== 'annotations'} aria-label="文献标注"><h3>阅读批注{hasAnnotationEditChanges(annotationDraft) && <span className="reader-count"> · 编辑未保存</span>}</h3>
        <p className="reader-muted">选中正文后高亮，或留下评论。标注随文献保存，按页码和坐标定位。</p>
        {selection && <form className="reader-selection" onSubmit={event => { event.preventDefault(); void saveAnnotation('comment'); }}>
          <h4>{annotationPageLabel(selection)}的选区</h4>
          <p className="reader-muted" role="status">{annotationFragments(selection).length > 1 ? '跨页批注按页分别定位，一次事务保存全部页面。' : '按当前页文本坐标定位。'}</p>
          {annotationFragments(selection).map(fragment => <div key={fragment.page}><span className="reader-muted">第 {fragment.page} 页</span><blockquote>{fragment.quote}</blockquote></div>)}
          <label htmlFor={domId('reader-color')}>标注颜色</label><select id={domId('reader-color')} disabled={mutationBusy} value={color} onChange={event => { if (!mutationLock.current) setColor(event.target.value as Annotation['color']); }}>{Object.entries(colorLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <label htmlFor={domId('reader-comment')}>评论</label><textarea id={domId('reader-comment')} disabled={mutationBusy} value={comment} maxLength={1000000} onChange={event => { if (mutationLock.current || !availableRef.current) return; commentRef.current = event.target.value; setComment(event.target.value); publishState(); }} placeholder="记录你的理解、疑问或待验证之处" rows={4} />
          <div className="reader-selection-actions"><button type="button" disabled={mutationBusy} onClick={() => void saveAnnotation('highlight')}>保存高亮</button><button type="submit" disabled={mutationBusy || !comment.trim()}>保存评论</button><button type="button" disabled={mutationBusy} onClick={() => void cancelSelection()}>取消</button></div>
        </form>}
        {annotationDraft && <form className="reader-selection reader-annotation-editor" data-annotation-editor="" aria-label="编辑批注" aria-busy={sessionBusy} onSubmit={event => { event.preventDefault(); void saveEditedAnnotation(); }} onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); void cancelAnnotationEdit(); }
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void saveEditedAnnotation(); }
        }}>
          <h4>编辑第 {annotationDraft.expected.page} 页批注{hasAnnotationEditChanges(annotationDraft) ? ' · 未保存' : ''}</h4>
          <p className="reader-muted">仅修改类型、颜色和评论；页码、引文和坐标保持不变。Ctrl+Enter 保存，Esc 取消。</p>
          <blockquote>{annotationDraft.expected.quote}</blockquote>
          {annotationConflict && <div className="reader-annotation-conflict" role="alert" data-annotation-conflict={annotationConflict}>
            <p>{annotationEditConflictMessage(annotationConflict)}</p>
            {annotationConflict === 'changed' && <button type="button" disabled={mutationBusy} onClick={() => void editAnnotation(annotationDraft.expected, true)}>载入已存版本</button>}
          </div>}
          <label htmlFor={domId('reader-annotation-edit-kind')}>批注类型</label><select id={domId('reader-annotation-edit-kind')} disabled={mutationBusy} value={annotationDraft.kind} onChange={event => { if (!mutationLock.current && availableRef.current && annotationDraftRef.current) updateAnnotationDraft({ ...annotationDraftRef.current, kind: event.target.value as Annotation['kind'] }); }}><option value="highlight">高亮</option><option value="comment">评论</option></select>
          <label htmlFor={domId('reader-annotation-edit-color')}>批注颜色</label><select id={domId('reader-annotation-edit-color')} disabled={mutationBusy} value={annotationDraft.color} onChange={event => { if (!mutationLock.current && availableRef.current && annotationDraftRef.current) updateAnnotationDraft({ ...annotationDraftRef.current, color: event.target.value as Annotation['color'] }); }}>{Object.entries(colorLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <label htmlFor={domId('reader-annotation-edit-comment')}>评论内容</label><textarea ref={annotationEditorRef} id={domId('reader-annotation-edit-comment')} disabled={mutationBusy} value={annotationDraft.comment} maxLength={1000000} rows={4} onChange={event => { if (!mutationLock.current && availableRef.current && annotationDraftRef.current) updateAnnotationDraft({ ...annotationDraftRef.current, comment: event.target.value }); }} />
          <div className="reader-selection-actions"><button type="submit" disabled={mutationBusy || !!annotationConflict || !hasAnnotationEditChanges(annotationDraft) || (annotationDraft.kind === 'comment' && !annotationDraft.comment.trim())}>保存修改</button><button type="button" disabled={mutationBusy} onClick={() => void cancelAnnotationEdit()}>取消编辑</button></div>
        </form>}
        <p className="reader-feedback" role="status" aria-live="polite" aria-atomic="true">{sessionBusy ? '正在保存…' : message}</p>
        <div className="reader-annotation-filters" role="search" aria-label="查找阅读批注">
          <label htmlFor={domId('reader-annotation-query')}>查找批注</label><input id={domId('reader-annotation-query')} type="search" placeholder="查找引文或评论" maxLength={1000} value={annotationFilters.query} onChange={event => setAnnotationFilters(current => ({ ...current, query: event.target.value }))} />
          <div className="reader-annotation-filter-row"><label>颜色<select aria-label="按批注颜色筛选" value={annotationFilters.color} onChange={event => setAnnotationFilters(current => ({ ...current, color: event.target.value as AnnotationFilters['color'] }))}><option value="all">全部颜色</option>{Object.entries(colorLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label>类型<select aria-label="按批注类型筛选" value={annotationFilters.kind} onChange={event => setAnnotationFilters(current => ({ ...current, kind: event.target.value as AnnotationFilters['kind'] }))}><option value="all">全部类型</option><option value="highlight">高亮</option><option value="comment">评论</option></select></label></div>
          <p className="reader-muted" role="status" aria-live="polite">显示 {visibleAnnotations.length} / {paperAnnotations.length} 条{annotationDraft ? ' · 当前编辑批注始终保留可见' : ''}</p>
        </div>
        {paperAnnotations.length === 0 ? <p className="reader-muted">尚无标注。把值得回看的句子留在这里。</p> : visibleAnnotations.length === 0 ? <p className="reader-muted">没有符合条件的批注。请调整筛选或查找词。</p> : <ol className="reader-annotation-list">
          {visibleAnnotations.map(annotation => <li key={annotation.id} data-annotation-list-id={annotation.id} className={selectedId === annotation.id ? 'is-selected' : ''}>
            <div className="reader-annotation-meta"><span className={'reader-color-dot reader-mark-' + annotation.color} aria-hidden="true" /><span>第 {annotation.page} 页 · {annotation.kind === 'comment' ? '评论' : '高亮'} · {colorLabels[annotation.color]}{annotationDraft?.expected.id === annotation.id ? ' · 编辑中' : ''}</span></div>
            <blockquote>{annotation.quote}</blockquote>{annotation.comment && <p className="reader-comment-text">{annotation.comment}</p>}
            <div className="reader-annotation-actions"><button type="button" disabled={mutationBusy || !pdf || annotation.page > count} onClick={() => goToPage(annotation.page, annotation.id)} aria-label={'跳转第 ' + annotation.page + ' 页标注：' + annotation.quote.slice(0, 30)}>跳转原文</button><button type="button" disabled={mutationBusy || annotationDraft?.expected.id === annotation.id} onClick={event => void editAnnotation(annotation, false, event.currentTarget)} aria-label={'编辑第 ' + annotation.page + ' 页批注：' + annotation.quote.slice(0, 30)}>编辑</button><button type="button" disabled={mutationBusy} onClick={() => void deleteAnnotation(annotation)} aria-label={'删除第 ' + annotation.page + ' 页标注：' + annotation.quote.slice(0, 30)}>删除</button></div>
          </li>)}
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
      </aside></div>
    </div>
    <footer className="reader-footer"><span>第 {page} / {count} 页</span><span>{readingMode === 'continuous' ? '上下滚动跨页 · 选中文字做标注' : '左右方向键翻页 · 选中文字做标注'}</span><span className="reader-position" role="status">{positionState === 'saving' ? '正在保存位置…' : positionState === 'error' ? '位置未保存' : '位置已保存'}</span><span>{Math.round(renderedScale * 100)}%</span></footer>
  </section>;
}
