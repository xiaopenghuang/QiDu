import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { Collection, ImportProgress, LegacyImportReport, LibrarySnapshot, Paper, PaperBatchAction, PaperPatch, QiduAPI, TextSearchHit } from '../../../shared/contracts';
import ReaderWorkspace from '../reader/ReaderWorkspace';
import type { ReaderWorkspaceHandle } from '../reader/ReaderWorkspace';
import { Button, Icon, type LibraryIconName } from './LibraryControls';
import { MetadataEditor, NotesEditor, TopicNotesEditor } from './LibraryEditors';
import { LibrarySettings } from './LibrarySettings';
import { CitationExportDialog } from './CitationExportDialog';
import { CollectionRenameDialog, LibraryMenu } from './LibraryMenu';
import type { LibraryMenuItem } from './LibraryMenu';
import { contextSelection, decodePaperDrag, EMPTY_SELECTION, encodePaperDrag, isTextInteraction, PAPER_DRAG_TYPE, pruneSelection, selectPaper, visibleSelection } from './library-selection';
import type { LibrarySelection } from './library-selection';
import { loadLibraryDensity, loadLibrarySort, paperReadingProgress, saveLibraryDensity, saveLibrarySort, sortPapers, type LibraryDensity, type LibrarySort } from './library-view';
import { annotationStyle } from '../reader/annotation-edit';
import { ANNOTATION_STYLE_LABELS, formatQuickBibtex, loadAppTheme, loadSavedReaderTabs, resolveEffectiveAppTheme, saveAppTheme, type AppThemeMode } from '../reader/reader-preferences';
import { AcademicSearchScene } from './AcademicSearchScene';
import { ResearchAgentScene } from '../agent/ResearchAgentScene';
import { PublicationBadge } from '../research/PublicationInfo';
import { JournalRankingsProvider, PaperRankingTags } from '../research/JournalRankingTags';
import { CitationGraphPanel } from '../research/CitationGraphPanel';
import { ConfirmProvider, useConfirm } from './ConfirmDialog';
import { ResizeHandle, usePanelWidth, useWindowWidth } from './ResizablePanel';
import { attachExternalDropGuard, finalImportProgress, importCollectionId, importDropBlockReason, importReportSummary, isExternalFileDrag, partitionDroppedPdfs, startImportFeedbackAutoClose, startImportProgressPolling } from './import-ui';
import { canFocus, createFocusHandoff, nextCardTarget, nextTabIndex, selectionCheckState, tabStops, type FocusHandoff } from './library-a11y';
import qiduIconUrl from '../../assets/qidu-icon.png';
import { AgentLogoMark } from '../agent/AgentLogoMark';
import './library-workspace.css';
const EMPTY: LibrarySnapshot = { papers: [], collections: [], notes: [], annotations: [], topicNotes: [], trash: [], textIndexes: [] };
const statusNames = { unread: '未读', reading: '在读', read: '已读' };
const detailTabs = ['metadata', 'notes', 'annotations', 'citations'] as const;
export default function LibraryWorkspace({ api }: { api: QiduAPI }) {
  return <ConfirmProvider><JournalRankingsProvider api={api}><LibraryWorkspaceContent api={api} /></JournalRankingsProvider></ConfirmProvider>;
}
function LibraryWorkspaceContent({ api }: { api: QiduAPI }) {
  const confirmAction = useConfirm();
  const viewportWidth = useWindowWidth();
  const navigation = usePanelWidth('navigation-width', 208, 160, Math.min(340, viewportWidth - 480));
  const [navCollapsed, setNavCollapsed] = useState(() => { try { return localStorage.getItem('qidu.layout.navigation-collapsed') === 'true'; } catch { return false; } });
  const collapseNavigation = (collapsed: boolean) => { setNavCollapsed(collapsed); try { localStorage.setItem('qidu.layout.navigation-collapsed', String(collapsed)); } catch { /* Optional preference. */ } };
  const detailsWidth = usePanelWidth('details-width', 360, 280, Math.max(280, Math.min(680, viewportWidth - (navCollapsed ? 28 : navigation.width) - (viewportWidth > 1100 ? 320 : 32))));
  const [snapshot, setSnapshot] = useState(EMPTY);
  const [selected, setSelected] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const readerWorkspace = useRef<ReaderWorkspaceHandle>(null);
  const readerRequestNonce = useRef(0);
  const [readerRequest, setReaderRequest] = useState<{ paperId: string; nonce: number; page?: number; search?: string; agentSessionId?: string; openBilingual?: boolean }>();
  const [readerEpoch, setReaderEpoch] = useState(0);
  const [readerCount, setReaderCount] = useState(0);
  const [readerBusy, setReaderBusy] = useState(false);
  const readerBusyRef = useRef(false);
  const onReaderBusyChange = useCallback((value: boolean) => { readerBusyRef.current = value; setReaderBusy(value); }, []);
  const [scene, setScene] = useState<'library' | 'academic' | 'agent'>('library');
  const sceneRef = useRef(scene); sceneRef.current = scene;
  const academicQueryNonce = useRef(0);
  const [academicQuery, setAcademicQuery] = useState<{ text: string; nonce: number } | undefined>();
  const [showDetails, setShowDetails] = useState(false);
  const [showFullText, setShowFullText] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [citationExport, setCitationExport] = useState<{ papers: Paper[]; returnFocus: HTMLElement | null } | null>(null);
  const citationBusy = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const fullTextInput = useRef<HTMLInputElement>(null);
  const fullTextTrigger = useRef<HTMLButtonElement>(null);
  const listPanel = useRef<HTMLDivElement>(null);
  const readerReturnTarget = useRef<HTMLElement | null>(null);
  const readerReturnFocus = useRef<FocusHandoff | null>(null);
  useEffect(() => () => { readerReturnFocus.current?.cancel(); }, []);
  const exportMenu = useRef<HTMLDetailsElement>(null);
  const newCollectionArea = useRef<HTMLDivElement>(null);
  const newCollectionTrigger = useRef<HTMLButtonElement>(null);
  const newCollectionInput = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<LibrarySelection>(EMPTY_SELECTION);
  const [menu, setMenu] = useState<{ x: number; y: number; trigger: HTMLElement; paperIds?: string[]; collection?: Collection } | null>(null);
  const [renaming, setRenaming] = useState<Collection | null>(null);
  const renameTrigger = useRef<HTMLElement | null>(null);
  const rowClickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelRowClick = () => { if (rowClickTimer.current !== null) { clearTimeout(rowClickTimer.current); rowClickTimer.current = null; } };
  useEffect(() => cancelRowClick, []);
  const [dropCollection, setDropCollection] = useState<string | null>(null);
  const draggedIds = useRef<string[]>([]);
  const [externalDropHint, setExternalDropHint] = useState('');
  const [dropError, setDropError] = useState('');
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [importing, setImporting] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const activeImport = useRef<{ batchId: string; stopPolling(): void } | null>(null);
  const cancellingImport = useRef<string | null>(null);
  const stopImportFeedbackTimer = useRef<() => void>(() => { });
  const externalDropHandlers = useRef<{ over(event: DragEvent): void; drop(event: DragEvent): void }>({ over: () => { }, drop: () => { } });
  useEffect(() => attachExternalDropGuard(window, {
    over: event => externalDropHandlers.current.over(event),
    drop: event => externalDropHandlers.current.drop(event),
    leave: () => { setExternalDropHint(''); setDropCollection(null); },
  }), []);
  useEffect(() => () => { activeImport.current?.stopPolling(); activeImport.current = null; stopImportFeedbackTimer.current(); }, []);
  useEffect(() => {
    if (typeof api.onWatchFolderEvent !== 'function') return;
    return api.onWatchFolderEvent(event => {
      if (event.imported > 0) {
        setNotice(`已从监听文件夹自动导入 ${event.imported} 篇 PDF 文献`);
        void refresh().catch(() => undefined);
      }
    });
  }, [api]);
  const detailPanel = useRef<HTMLDivElement>(null);
  const detailsTrigger = useRef<HTMLElement | null>(null);
  const readingRef = useRef(reading); readingRef.current = reading;
  const closeDetailsRef = useRef<() => void>(() => { });
  const [narrowWindow, setNarrowWindow] = useState(() => window.matchMedia('(max-width: 1100px)').matches);
  useEffect(() => { const media = window.matchMedia('(max-width: 1100px)'); const update = () => setNarrowWindow(media.matches); media.addEventListener('change', update); return () => media.removeEventListener('change', update); }, []);
  useEffect(() => { if (showFullText) fullTextInput.current?.focus(); }, [showFullText]);
  const [libraryEpoch, setLibraryEpoch] = useState(0);
  const [filter, setFilter] = useState('all');
  const filterRef = useRef(filter); filterRef.current = filter;
  const [tag, setTag] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<LibrarySort>(() => loadLibrarySort());
  const [density, setDensity] = useState<LibraryDensity>(() => loadLibraryDensity());
  const [appTheme, setAppTheme] = useState<AppThemeMode>(() => loadAppTheme());
  const [savedReaderTabs] = useState(() => loadSavedReaderTabs());
  const changeSort = (next: LibrarySort) => { setSort(next); saveLibrarySort(next); };
  const changeDensity = (next: LibraryDensity) => { setDensity(next); saveLibraryDensity(next); };
  const changeAppTheme = (next: AppThemeMode) => { setAppTheme(next); saveAppTheme(next); };
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const apply = () => {
      const effective = resolveEffectiveAppTheme(appTheme, Boolean(media?.matches));
      document.documentElement.dataset.appTheme = effective;
      void api.setWindowTheme?.(effective).catch(() => undefined);
    };
    apply();
    if (appTheme !== 'system' || !media) return;
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [api, appTheme]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // Every snapshot has one order token; old reads cannot undo a completed edit/restore.
  const snapshotRequest = useRef(0);
  const editorState = useRef({ metadataDirty: false, notesDirty: false, topicDirty: false, metadataSaving: false, notesSaving: false, topicSaving: false });
  const [editorBusy, setEditorBusy] = useState(false);
  const [, setEditorDirtyRevision] = useState(0);
  const onEditorDirty = (kind: 'metadata' | 'notes' | 'topic', value: boolean) => {
    const key = kind === 'metadata' ? 'metadataDirty' : kind === 'notes' ? 'notesDirty' : 'topicDirty';
    if (editorState.current[key] === value) return;
    editorState.current[key] = value; setEditorDirtyRevision(revision => revision + 1);
  };
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [collectionName, setCollectionName] = useState('');
  const [showNewCollection, setShowNewCollection] = useState(false);
  const [detailTab, setDetailTab] = useState<'metadata' | 'notes' | 'annotations' | 'citations'>('metadata');
  const [legacyReport, setLegacyReport] = useState<LegacyImportReport | null>(null);
  const [fullTextQuery, setFullTextQuery] = useState('');
  const [searchedQuery, setSearchedQuery] = useState('');
  const [searchHits, setSearchHits] = useState<TextSearchHit[]>([]);
  const [searchState, setSearchState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [searchError, setSearchError] = useState('');
  const searchRequest = useRef(0);
  const [indexProgress, setIndexProgress] = useState<{ total: number; completed: number; indexed: number; noText: number; errors: string[]; current: string; cancelled: boolean } | null>(null);
  const [indexing, setIndexing] = useState(false);
  const cancelIndex = useRef(false);
  const onEditorSaving = (kind: 'metadata' | 'notes' | 'topic', value: boolean) => {
    const key = kind === 'metadata' ? 'metadataSaving' : kind === 'notes' ? 'notesSaving' : 'topicSaving';
    editorState.current[key] = value;
    if (value) snapshotRequest.current++;
    const state = editorState.current; setEditorBusy(state.metadataSaving || state.notesSaving || state.topicSaving);
  };
  const canDiscard = async () => {
    const state = editorState.current;
    if (readerBusyRef.current || state.metadataSaving || state.notesSaving || state.topicSaving) { setError('正在保存，请稍后再切换。'); return false; }
    return (!state.metadataDirty && !state.notesDirty && !state.topicDirty) || await confirmAction({ title: '放弃未保存的修改？', message: '当前文献信息或笔记尚未保存。', confirmLabel: '放弃修改', danger: true });
  };
  const resetEditors = () => {
    editorState.current = { metadataDirty: false, notesDirty: false, topicDirty: false, metadataSaving: false, notesSaving: false, topicSaving: false };
    setEditorBusy(false); setLibraryEpoch(value => value + 1);
  };
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      const state = editorState.current;
      if (busyRef.current || citationBusy.current || state.metadataSaving || state.notesSaving || state.topicSaving || ((state.metadataDirty || state.notesDirty || state.topicDirty) && !confirm('有未保存的信息或笔记，仍要退出？'))) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', guard);
    return () => { window.removeEventListener('beforeunload', guard); searchRequest.current += 1; cancelIndex.current = true; };
  }, []);
  const refresh = useCallback(async () => {
    if (!api) return;
    const request = ++snapshotRequest.current;
    const data = await api.snapshot(); if (request !== snapshotRequest.current) return;
    setSnapshot(data);
    const context = filterRef.current;
    const candidates = readingRef.current ? data.papers : context === 'trash' ? data.trash.map(entry => entry.paper) : data.papers.filter(p => context === 'all' || (context === 'starred' ? p.starred : context.startsWith('collection:') ? p.collectionId === context.slice(11) : p.status === context));
    const existing = context === 'trash' ? data.trash.map(entry => entry.paper) : data.papers;
    // A saved metadata edit may leave the filter; keep its mounted editors and hidden drafts.
    setSelected(previous => existing.some(p => p.id === previous) ? previous : candidates[0]?.id ?? null);
  }, [api]);
  useEffect(() => {
    let alive = true; const request = ++snapshotRequest.current;
    void api.snapshot().then(data => { if (alive && request === snapshotRequest.current) { setSnapshot(data); setSelected(data.papers[0]?.id ?? null); } }).catch(e => { if (alive && request === snapshotRequest.current) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; snapshotRequest.current++; };
  }, [api]);
  const run = async (work: () => Promise<void>, message = '') => {
    const state = editorState.current;
    if (busyRef.current || readerBusyRef.current || state.metadataSaving || state.notesSaving || state.topicSaving) return;
    busyRef.current = true; snapshotRequest.current++; setBusy(true); setError(''); setNotice('');
    try { await work(); await refresh(); if (message) setNotice(message); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const canApplySearchResult = () => {
    const state = editorState.current;
    return !state.metadataDirty && !state.notesDirty && !state.topicDirty && !state.metadataSaving && !state.notesSaving && !state.topicSaving;
  };
  const mutateFromSearch = async <T,>(work: () => Promise<T>): Promise<T> => {
    const state = editorState.current;
    if (busyRef.current || readerBusyRef.current || state.metadataSaving || state.notesSaving || state.topicSaving) throw new Error('文献库正在保存或处理其他操作，请稍后重试。');
    busyRef.current = true; snapshotRequest.current++; setBusy(true);
    try {
      const result = await work();
      await refresh();
      return result;
    } catch (cause) {
      // A rejected optimistic lock needs fresh data before the next preview. Preserve the original operation error.
      await refresh().catch(() => undefined);
      throw cause;
    } finally { busyRef.current = false; setBusy(false); }
  };
  const inTrash = filter === 'trash';
  const paper = inTrash ? undefined : snapshot.papers.find(p => p.id === selected);
  const trashEntry = inTrash ? snapshot.trash.find(entry => entry.paper.id === selected) : undefined;
  const collection = filter.startsWith('collection:') ? snapshot.collections.find(c => c.id === filter.slice(11)) : undefined;
  // Existing records are identified on first selection, not by silently uploading the whole library.
  useEffect(() => {
    if (!paper || paper.metadataStatus || busy || editorBusy || readerBusy) return;
    let ignore = false;
    void api.refreshMetadata(paper.id).then(async () => {
      if (ignore || readerBusyRef.current) return;
      const request = ++snapshotRequest.current; const data = await api.snapshot();
      if (!ignore && request === snapshotRequest.current) setSnapshot(data);
    }).catch(() => undefined);
    return () => { ignore = true; };
  }, [api, paper?.id, paper?.metadataStatus, busy, editorBusy, readerBusy]);
  const identifying = snapshot.papers.some(item => item.metadataStatus?.state === 'queued' || item.metadataStatus?.state === 'processing');
  useEffect(() => {
    if (!identifying) return;
    let ignore = false; let inFlight = false;
    const timer = setInterval(() => {
      const state = editorState.current;
      if (inFlight || busyRef.current || readerBusyRef.current || state.metadataSaving || state.notesSaving || state.topicSaving) return;
      inFlight = true; const request = ++snapshotRequest.current;
      void api.snapshot().then(data => { if (!ignore && !busyRef.current && request === snapshotRequest.current) setSnapshot(data); }).catch(() => undefined).finally(() => { inFlight = false; });
    }, 750);
    return () => { ignore = true; clearInterval(timer); };
  }, [api, identifying]);
  const tags = [...new Set(snapshot.papers.flatMap(p => p.tags))].sort();
  const annotationCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of snapshot.annotations) map.set(item.paperId, (map.get(item.paperId) ?? 0) + 1);
    return map;
  }, [snapshot.annotations]);
  const noteCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of snapshot.notes) map.set(item.paperId, (map.get(item.paperId) ?? 0) + 1);
    return map;
  }, [snapshot.notes]);
  const matches = (text: string) => query.trim().toLocaleLowerCase().split(/\s+/).every(term => text.toLocaleLowerCase().includes(term));
  const filtered = useMemo(() => sortPapers(snapshot.papers.filter(p => {
    if (filter === 'starred' && !p.starred) return false;
    if (['unread', 'reading', 'read'].includes(filter) && p.status !== filter) return false;
    if (filter.startsWith('collection:') && p.collectionId !== filter.slice(11)) return false;
    if (tag && !p.tags.includes(tag)) return false;
    const haystack = [p.title, p.bibliographicTitle, p.authors, p.doi, p.venue, p.year, ...p.tags, ...snapshot.notes.filter(n => n.paperId === p.id).map(n => n.text), ...snapshot.annotations.filter(a => a.paperId === p.id).flatMap(a => [a.quote, a.comment])].join(' ').toLocaleLowerCase();
    return query.trim().toLocaleLowerCase().split(/\s+/).every(term => haystack.includes(term));
  }), sort, annotationCounts), [snapshot, filter, query, tag, sort, annotationCounts]);
  const filteredTrash = snapshot.trash.filter(entry => matches([entry.paper.title, entry.paper.authors, entry.paper.filename, ...snapshot.notes.filter(n => n.paperId === entry.paper.id).map(n => n.text)].join(' ')));
  const visibleIds = (inTrash ? filteredTrash.map(entry => entry.paper) : filtered).map(item => item.id);
  const visibleKey = JSON.stringify(visibleIds);
  const selectedIds = visibleSelection(selection.ids, visibleIds);
  useEffect(() => { setSelection(current => pruneSelection(current, JSON.parse(visibleKey) as string[])); setMenu(null); }, [filter, query, tag, visibleKey]);
  const topicMatches = snapshot.topicNotes.filter(note => (!collection || note.collectionId === collection.id) && matches(note.title + ' ' + note.text));
  const title = inTrash ? '回收站' : filter === 'all' ? '全部文献' : filter === 'starred' ? '我的收藏' : collection ? collection.name : statusNames[filter as keyof typeof statusNames] ?? '研究专题';
  const changeScene = (next: 'library' | 'academic' | 'agent') => {
    const state = editorState.current;
    if (next === scene || busyRef.current || readingRef.current || state.metadataSaving || state.notesSaving || state.topicSaving) return;
    cancelRowClick(); setMenu(null); setShowNewCollection(false); setExternalDropHint(''); setDropError(''); setDropCollection(null);
    // Keep library editors mounted so scene navigation never discards an unfinished draft.
    sceneRef.current = next; setScene(next);
    if (next === 'library') requestAnimationFrame(() => { if (sceneRef.current === 'library' && !(narrowWindow && showDetails)) focusLibrary(); });
  };
  const changeFilter = async (next: string) => {
    if (next === filter) { changeScene('library'); return; }
    if (busyRef.current || reading || !await canDiscard()) return;
    sceneRef.current = 'library'; setScene('library');
    resetEditors(); setSelection(EMPTY_SELECTION); setMenu(null); setShowNewCollection(false); setCollectionName(''); setFilter(next); setReading(false); setShowDetails(false);
    setShowFullText(false); searchRequest.current += 1; setSearchState('idle'); setSearchHits([]); setSearchError('');
    if (next === 'trash') setSelected(snapshot.trash[0]?.paper.id ?? null);
    else { const candidates = snapshot.papers.filter(p => next === 'all' || (next === 'starred' ? p.starred : next.startsWith('collection:') ? p.collectionId === next.slice(11) : p.status === next)); setSelected(candidates.some(p => p.id === selected) ? selected : candidates[0]?.id ?? null); }
  };
  const choose = async (id: string, open = false, trigger?: HTMLElement, target?: { page?: number; search?: string; agentSessionId?: string; openBilingual?: boolean }) => {
    const origin = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (busyRef.current || readerBusyRef.current || editorBusy || ((id !== selected || open) && !await canDiscard())) return false;
    if (id !== selected || open) resetEditors();
    setSelected(id);
    if (open) { readerReturnTarget.current = origin; setReaderRequest({ paperId: id, nonce: ++readerRequestNonce.current, ...target }); }
    setReading(open); if (!open) openDetails(trigger); return true;
  };
  const autoCloseImportFeedback = (batchId: string, message: string, state: ImportProgress['state'] | 'failed', hasIssues = false) => {
    stopImportFeedbackTimer.current();
    stopImportFeedbackTimer.current = startImportFeedbackAutoClose({
      state, hasIssues, onClose: () => {
        if (activeImport.current) return;
        setImportProgress(current => current?.batchId === batchId && current.state !== 'running' ? null : current);
        setNotice(current => current === message ? '' : current);
        // Keep errors/warnings in the existing alert so problems remain readable after the report closes.
      }
    });
  };
  const beginImport = (files?: File[], targetCollectionId: string | null = collection?.id ?? null, rejectedFiles: string[] = []) => {
    if (sceneRef.current !== 'library' || readingRef.current || showSettings || renaming || citationExport || (narrowWindow && showDetails && !!(paper || trashEntry))) return;
    void run(async () => {
      stopImportFeedbackTimer.current();
      const batchId = crypto.randomUUID();
      const session = { batchId, stopPolling: () => { } };
      activeImport.current = session; cancellingImport.current = null;
      setImporting(true); setCancelRequested(false); setExternalDropHint(''); setDropCollection(null);
      // The native picker owns cancellation until this UUID has a real running batch.
      setImportProgress(null);
      const options = { batchId, collectionId: targetCollectionId, online: true };
      let feedback: { message: string; state: ImportProgress['state'] | 'failed'; hasIssues: boolean } | null = null;
      try {
        // Invoke first so the progress read follows this batch's import request.
        const result = files ? api.importDroppedPdfs(files, options) : api.importPdfs(options);
        session.stopPolling = startImportProgressPolling({
          batchId, read: () => api.importProgress(),
          onProgress: progress => { if (activeImport.current === session) setImportProgress(progress); },
          onError: message => { if (activeImport.current === session) setError(message); },
        });
        const report = await result; session.stopPolling();
        if (activeImport.current !== session) return;
        if (!report) { setImportProgress(null); return; }
        const progress = finalImportProgress(batchId, report);
        const message = importReportSummary(report);
        const issues = [...rejectedFiles, ...report.errors, ...(report.warnings ?? [])];
        setImportProgress(progress); setNotice(message); setError(issues.join('；'));
        feedback = { message, state: progress.state, hasIssues: issues.length > 0 };
      } catch (cause) {
        if (activeImport.current === session) {
          const message = '导入未能正常结束；已成功导入的文献不会撤销。';
          setImportProgress(null); setNotice(message);
          feedback = { message, state: 'failed', hasIssues: true };
        }
        try { await refresh(); } catch { /* Preserve the original import error. */ }
        throw cause;
      } finally {
        session.stopPolling();
        if (activeImport.current === session) {
          activeImport.current = null; cancellingImport.current = null; setImporting(false); setCancelRequested(false);
          if (feedback) autoCloseImportFeedback(batchId, feedback.message, feedback.state, feedback.hasIssues);
        }
      }
    });
  };
  const importFiles = () => beginImport();
  const cancelImport = async () => {
    const session = activeImport.current;
    if (!session || importProgress?.batchId !== session.batchId || importProgress.state !== 'running' || cancellingImport.current === session.batchId) return;
    cancellingImport.current = session.batchId; setCancelRequested(true);
    try { await api.cancelImport(session.batchId); }
    catch (cause) {
      if (activeImport.current !== session) return;
      cancellingImport.current = null; setCancelRequested(false);
      setError('取消导入失败，可重试：' + (cause instanceof Error ? cause.message : String(cause)));
    }
  };
  const searchFullText = async () => {
    if (!api || indexing || !fullTextQuery.trim()) return;
    const request = ++searchRequest.current; const text = fullTextQuery.trim();
    setSearchState('loading'); setSearchError(''); setSearchHits([]); setSearchedQuery(text);
    try { const hits = await api.searchFullText(text); if (request === searchRequest.current) { setSearchHits(hits); setSearchState('ready'); } }
    catch (e) { if (request === searchRequest.current) { setSearchError(e instanceof Error ? e.message : String(e)); setSearchState('error'); } }
  };
  const indexLibrary = async () => {
    if (!api || busyRef.current || editorBusy || reading || !snapshot.papers.length) return;
    busyRef.current = true; setBusy(true); setIndexing(true); cancelIndex.current = false; setError(''); setNotice(''); searchRequest.current += 1; setSearchState('idle'); setSearchHits([]); setSearchError('');
    const papers = [...snapshot.papers];
    const progress = { total: papers.length, completed: 0, indexed: 0, noText: 0, errors: [] as string[], current: '', cancelled: false };
    setIndexProgress({ ...progress });
    try {
      const { extractPdfText } = await import('../search/pdf-text');
      for (const item of papers) {
        if (cancelIndex.current) break;
        progress.current = item.title; setIndexProgress({ ...progress, errors: [...progress.errors] });
        try {
          const bytes = await api.readPdf(item.id); const pages = await extractPdfText(bytes);
          await api.replaceTextIndex(item.id, item.sha256, pages);
          if (pages.some(page => page.text.trim())) progress.indexed += 1; else progress.noText += 1;
        } catch (e) { progress.errors.push(item.title + '：' + (e instanceof Error ? e.message : String(e))); }
        progress.completed += 1; setIndexProgress({ ...progress, errors: [...progress.errors] });
      }
    } catch (e) { progress.errors.push(e instanceof Error ? e.message : String(e)); }
    finally {
      progress.cancelled = cancelIndex.current && progress.completed < progress.total; progress.current = '';
      setIndexProgress({ ...progress, errors: [...progress.errors] });
      try { await refresh(); } catch (e) { setError('索引任务已结束，但列表刷新失败：' + (e instanceof Error ? e.message : String(e))); }
      busyRef.current = false; setBusy(false); setIndexing(false);
    }
  };
  const locked = busy || editorBusy || readerBusy || citationExport !== null;
  useEffect(() => {
    const focus = readerReturnFocus.current;
    if (!focus || reading || locked) return;
    readerReturnFocus.current = null;
    focus.complete(() => {
      if (readingRef.current || sceneRef.current !== 'library' || readerBusyRef.current) return null;
      return readerReturnTarget.current !== document.body && canFocus(readerReturnTarget.current) ? readerReturnTarget.current : listPanel.current;
    });
  }, [reading, locked]);
  const openDetails = (trigger?: HTMLElement) => { detailsTrigger.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null); setShowDetails(true); };
  useEffect(() => { cancelRowClick(); if (exportMenu.current) exportMenu.current.open = false; }, [filter, query, tag, locked, reading, scene]);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (exportMenu.current?.open && event.target instanceof Node && !exportMenu.current.contains(event.target)) exportMenu.current.open = false; };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && exportMenu.current?.open) { event.preventDefault(); event.stopPropagation(); exportMenu.current.open = false; exportMenu.current.querySelector('summary')?.focus(); } };
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true); };
  }, []);
  const focusLibrary = () => { if (readingRef.current || sceneRef.current !== 'library') return; const previous = detailsTrigger.current; const target = previous?.isConnected && !previous.closest('[hidden], [inert]') && previous.getClientRects().length ? previous : listPanel.current ?? fullTextTrigger.current; target?.focus(); };
  const closeDetails = () => { if (locked) return; setShowDetails(false); if (!narrowWindow) requestAnimationFrame(focusLibrary); };
  closeDetailsRef.current = closeDetails;
  const overlayDetails = scene === 'library' && narrowWindow && showDetails && !!(paper || trashEntry) && !reading;
  useEffect(() => {
    if (!overlayDetails || !detailPanel.current) return;
    const panel = detailPanel.current;
    const previous = detailsTrigger.current;
    const focusable = () => tabStops(panel);
    (focusable()[0] ?? panel).focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeDetailsRef.current(); }
      if (event.key !== 'Tab') return;
      const items = focusable(); const first = items[0]; const last = items.at(-1);
      if (!first || !last) { event.preventDefault(); panel.focus(); }
      else if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    panel.addEventListener('keydown', keys);
    return () => { panel.removeEventListener('keydown', keys); createFocusHandoff(panel).complete(() => !readingRef.current && sceneRef.current === 'library' ? canFocus(previous) && previous !== document.body ? previous : listPanel.current : null); };
  }, [overlayDetails]);
  const closeFullText = () => { if (indexing) return; const returnFocus = fullTextInput.current?.closest('section')?.contains(document.activeElement); setShowFullText(false); searchRequest.current += 1; setSearchState('idle'); setSearchHits([]); setSearchError(''); if (returnFocus) requestAnimationFrame(() => { if (!readingRef.current) fullTextTrigger.current?.focus(); }); };
  const backup = () => void run(async () => { if (await api.backup()) setNotice('备份已创建'); });
  const restore = async () => { if (!await canDiscard() || (readerWorkspace.current && !await readerWorkspace.current.requestReset())) return; void run(async () => { if (await api.restore()) { resetEditors(); setReaderEpoch(value => value + 1); setReaderRequest(undefined); setReading(false); searchRequest.current += 1; setSearchState('idle'); setSearchHits([]); setIndexProgress(null); setLegacyReport(null); setNotice('已恢复'); } }); };
  const importLegacy = async () => { if (!await confirmAction({ title: '导入旧版笔记？', message: '导入专题和文字笔记，PDF 原文需另行导入。', confirmLabel: '选择文件' })) return; void run(async () => { const report = await api.importLegacy(); if (!report) return; setLegacyReport(report); setNotice('新增 ' + report.imported + ' 项，重复 ' + report.duplicates + ' 项'); }); };
  const cancelNewCollection = (restoreFocus = false) => {
    if (busyRef.current || editorBusy) return;
    setShowNewCollection(false); setCollectionName('');
    if (restoreFocus) newCollectionTrigger.current?.focus();
  };
  useEffect(() => {
    if (!showNewCollection) return;
    newCollectionInput.current?.focus();
    const outside = (event: PointerEvent) => {
      const state = editorState.current;
      if (!busyRef.current && !state.metadataSaving && !state.notesSaving && !state.topicSaving && event.target instanceof Node && !newCollectionArea.current?.contains(event.target)) { setShowNewCollection(false); setCollectionName(''); }
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [showNewCollection]);
  const selectRow = (id: string, event: ReactMouseEvent<HTMLElement>, checkbox = false) => {
    if (locked || reading) return;
    cancelRowClick();
    // Modifier selection does not replace the focused paper or its hidden drafts.
    if (checkbox || event.ctrlKey || event.metaKey || event.shiftKey) {
      setSelection(current => selectPaper(current, visibleIds, id, { toggle: checkbox || event.ctrlKey || event.metaKey, range: event.shiftKey })); return;
    }
    const trigger = event.currentTarget.closest<HTMLElement>('.paper-row') ?? event.currentTarget;
    const activate = async () => { rowClickTimer.current = null; if (await choose(id, false, trigger)) setSelection(current => selectPaper(current, visibleIds, id)); };
    // Delay only the narrow overlay: otherwise it intercepts the second click of a double-click. Keyboard activation stays immediate.
    if (narrowWindow && event.detail > 0) rowClickTimer.current = setTimeout(activate, 400); else activate();
  };
  const readRow = (id: string, event: ReactMouseEvent<HTMLElement>) => { cancelRowClick(); if (!locked && !event.ctrlKey && !event.metaKey && !event.shiftKey) choose(id, true, event.currentTarget); };
  const rowKeys = async (id: string, event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); openPaperMenu(id, event.currentTarget, rect.left + 30, rect.bottom); }
    else if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget && !locked) { event.preventDefault(); cancelRowClick(); if (await choose(id, false, event.currentTarget)) setSelection(current => selectPaper(current, visibleIds, id)); }
  };
  const updateBatch = async (ids: string[], patch: PaperPatch) => {
    const targets = visibleSelection(ids, visibleIds);
    if (!targets.length || locked || reading || !await canDiscard()) return;
    void run(async () => { await api.updatePapers(targets, patch); resetEditors(); }, '已更新 ' + targets.length + ' 篇文献');
  };
  const actBatch = async (ids: string[], action: PaperBatchAction, clearTrash = false) => {
    const targets = clearTrash ? snapshot.trash.map(entry => entry.paper.id) : visibleSelection(ids, visibleIds);
    if (!targets.length || locked || reading || !await canDiscard()) return;
    if (action === 'delete' && !inTrash) return;
    if (action !== 'restore' && !await confirmAction({
      title: action === 'trash' ? '移入回收站？' : clearTrash ? '清空回收站？' : '永久删除文献？',
      message: action === 'trash' ? `${targets.length} 篇文献将移入回收站，可随时恢复。` : `将删除 ${targets.length} 篇文献及其笔记、批注，无法恢复。\nPDF 文件保留。`,
      confirmLabel: action === 'trash' ? '移入回收站' : clearTrash ? '清空回收站' : '永久删除', danger: action === 'delete',
    })) return;
    if (action !== 'restore' && readerWorkspace.current && !await readerWorkspace.current.requestClose(targets)) return;
    void run(async () => {
      await api.actOnPapers(targets, action); resetEditors(); setSelection(EMPTY_SELECTION);
      if (targets.includes(selected ?? '')) setShowDetails(false);
      closeFullText();
    }, action === 'trash' ? '已移入回收站' : action === 'restore' ? '文献已恢复' : '已永久删除记录，PDF 文件仍保留');
  };
  const exportBatch = (format: 'bibtex' | 'ris' | 'markdown', ids?: string[]) => {
    const targets = ids ? visibleSelection(ids, visibleIds) : undefined;
    if (locked || reading || (targets && !targets.length)) return;
    if (exportMenu.current) { exportMenu.current.open = false; exportMenu.current.querySelector('summary')?.focus(); }
    void run(async () => { if (await api.exportLibrary(format, targets)) setNotice('已导出' + (targets ? ' ' + targets.length + ' 篇文献' : '文献库')); });
  };
  const openCitations = (ids?: string[]) => {
    if (locked || reading || showSettings || renaming) return;
    const targets = ids ? visibleSelection(ids, visibleIds) : snapshot.papers.map(item => item.id);
    const papers = targets.flatMap(id => { const item = snapshot.papers.find(paper => paper.id === id); return item ? [item] : []; });
    if (!papers.length || papers.length > 1000) { setError('CSL 每次可导出 1 至 1000 篇活动文献，请先选择文献。'); return; }
    const returnFocus = menu?.trigger ?? (exportMenu.current?.open ? exportMenu.current.querySelector<HTMLElement>('summary') ?? null : document.activeElement instanceof HTMLElement ? document.activeElement : null);
    cancelRowClick(); setMenu(null); if (exportMenu.current) exportMenu.current.open = false;
    setCitationExport({ papers, returnFocus });
  };
  const copyTextNow = async (text: string) => {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return; }
    const area = document.createElement('textarea'); area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.appendChild(area); area.select();
    try { document.execCommand('copy'); } finally { area.remove(); }
  };
  const copySingleCitation = async (targetPaper: Paper, format: 'gb' | 'apa' | 'bibtex') => {
    if (locked || reading) return;
    setError(''); setNotice('');
    try {
      let text = '';
      if (format === 'bibtex') {
        text = formatQuickBibtex(targetPaper);
      } else {
        const preview = await api.previewCitations([targetPaper.id], format === 'gb' ? { style: 'gb-t-7714-2015-numeric', locale: 'zh-CN' } : { style: 'apa', locale: 'en-US' });
        text = preview.text.trim();
      }
      if (!text) throw new Error('未能生成引用文本，请先补全文献题名或作者信息');
      await copyTextNow(text);
      setNotice(format === 'gb' ? '已复制 GB/T 7714 引用' : format === 'apa' ? '已复制 APA 7 引用' : '已复制 BibTeX 引用');
    } catch (cause) {
      setError('复制引用失败：' + (cause instanceof Error ? cause.message : String(cause)));
    }
  };
  const revealPaperPdfFile = async (paperId: string) => {
    if (locked || reading) return;
    setError(''); setNotice('');
    try {
      await api.revealPaperPdf(paperId);
    } catch (cause) {
      setError('无法定位原 PDF：' + (cause instanceof Error ? cause.message : String(cause)));
    }
  };
  const restorableTabIds = useMemo(
    () => savedReaderTabs.paperIds.filter(id => snapshot.papers.some(p => p.id === id)),
    [savedReaderTabs.paperIds, snapshot.papers],
  );
  const restoreLastSession = async (origin: HTMLElement) => {
    if (locked || reading || !restorableTabIds.length || !readerWorkspace.current) return;
    if (!await canDiscard()) return;
    readerReturnTarget.current = origin;
    resetEditors();
    const ok = await readerWorkspace.current.restoreTabs(restorableTabIds, savedReaderTabs.activeId);
    if (ok) setReading(true);
  };
  const openPaperMenu = (id: string, trigger: HTMLElement, x: number, y: number) => {
    if (locked || reading) return;
    cancelRowClick();
    const next = contextSelection(selection, visibleIds, id); setSelection(next);
    setMenu({ x, y, trigger, paperIds: next.ids });
  };
  const openCollectionMenu = (item: Collection, trigger: HTMLElement, x: number, y: number) => {
    if (scene === 'library' && !locked && !reading) { cancelRowClick(); setMenu({ x, y, trigger, collection: item }); }
  };
  const deleteCollection = async (item: Collection) => {
    if (locked || reading || !await canDiscard() || !await confirmAction({ title: '删除专题？', message: `“${item.name}”及其专题笔记将被删除，文献保留。`, confirmLabel: '删除专题', danger: true })) return;
    void run(async () => {
      await api.deleteCollection(item.id); resetEditors();
      if (filter === 'collection:' + item.id) { filterRef.current = 'all'; setFilter('all'); setShowDetails(false); setSelection(EMPTY_SELECTION); }
    }, '专题已删除，文献保留');
  };
  const menuItems: LibraryMenuItem[] = menu?.collection ? [
    { id: 'rename', label: '重命名专题', onSelect: () => { if (menu.collection) { renameTrigger.current = menu.trigger; setRenaming(menu.collection); } } },
    { id: 'delete-topic', label: '删除专题', danger: true, onSelect: () => { if (menu.collection) deleteCollection(menu.collection); } },
  ] : menu?.paperIds ? (() => {
    const ids = visibleSelection(menu.paperIds, visibleIds);
    if (inTrash) return [
      { id: 'restore', label: '恢复文献', onSelect: () => actBatch(ids, 'restore') },
      { id: 'delete', label: '永久删除', danger: true, onSelect: () => actBatch(ids, 'delete') },
      { id: 'clear-trash', label: '清空回收站', danger: true, onSelect: () => actBatch([], 'delete', true) },
    ];
    const allStarred = ids.every(id => snapshot.papers.find(item => item.id === id)?.starred);
    const singlePaper = ids.length === 1 ? snapshot.papers.find(item => item.id === ids[0]) : undefined;
    return [
      { id: 'open', label: '阅读文献', disabled: ids.length !== 1, onSelect: () => { if (ids[0]) choose(ids[0], true); } },
      { id: 'star', label: allStarred ? '取消收藏' : '收藏文献', onSelect: () => updateBatch(ids, { starred: !allStarred }) },
      ...(singlePaper ? [
        { id: 'cite-gb', label: '复制 GB/T 7714 引用', group: '快速复制引用', onSelect: () => void copySingleCitation(singlePaper, 'gb') },
        { id: 'cite-apa', label: '复制 APA 7 引用', group: '快速复制引用', onSelect: () => void copySingleCitation(singlePaper, 'apa') },
        { id: 'cite-bibtex', label: '复制 BibTeX', group: '快速复制引用', onSelect: () => void copySingleCitation(singlePaper, 'bibtex') },
      ] : []),
      ...(['unread', 'reading', 'read'] as const).map(status => ({ id: status, label: statusNames[status], group: '阅读状态', onSelect: () => updateBatch(ids, { status }) })),
      { id: 'no-topic', label: '不归入专题', group: '归入专题', onSelect: () => updateBatch(ids, { collectionId: null }) },
      ...snapshot.collections.map(item => ({ id: 'topic-' + item.id, label: item.name, group: '归入专题', onSelect: () => updateBatch(ids, { collectionId: item.id }) })),
      ...(['bibtex', 'ris', 'markdown'] as const).map(format => ({ id: format, label: format === 'markdown' ? 'Markdown · 笔记与批注' : format.toUpperCase(), group: '导出选中文献', onSelect: () => exportBatch(format, ids) })),
      { id: 'csl', label: 'CSL · APA / IEEE / GB/T 7714', group: '导出选中文献', onSelect: () => openCitations(ids) },
      ...(singlePaper ? [{ id: 'reveal-pdf', label: '在资源管理器中显示 PDF', group: '文献操作', onSelect: () => void revealPaperPdfFile(singlePaper.id) }] : []),
      { id: 'trash', label: '移入回收站', group: '文献操作', danger: true, onSelect: () => actBatch(ids, 'trash') },
    ];
  })() : [];
  const dropContext = (event: DragEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const targetId = target?.closest<HTMLElement>('[data-import-collection]')?.dataset.importCollection;
    const state = editorState.current;
    const reason = sceneRef.current !== 'library' ? '学术搜索中不会导入文件，请返回文献库后再拖入 PDF。' : importDropBlockReason({
      reading: readingRef.current, busy: busyRef.current,
      saving: state.metadataSaving || state.notesSaving || state.topicSaving,
      modal: showSettings || !!renaming || !!citationExport || overlayDetails || !!document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]:not([hidden])'),
      targetBlocked: !!target?.closest(':disabled, [aria-disabled="true"], [inert], [hidden], input, textarea, select, [contenteditable="true"], [role="textbox"], [role="dialog"], [role="menu"]'),
      inDropZone: !!targetId || !!target?.closest('[data-import-dropzone]'),
    });
    return { targetId, reason, collectionId: importCollectionId(filterRef.current, targetId, snapshot.collections) };
  };
  externalDropHandlers.current = {
    over: event => {
      const context = dropContext(event);
      const reason = context.reason ?? (!isExternalFileDrag(event.dataTransfer) ? '仅支持从文件管理器拖入本地 PDF，不支持网页链接。' : null);
      if (event.dataTransfer) event.dataTransfer.dropEffect = reason ? 'none' : 'copy';
      setDropCollection(reason ? null : context.targetId ?? null);
      setExternalDropHint(reason ?? ('松开以导入到' + (context.collectionId ? '“' + snapshot.collections.find(item => item.id === context.collectionId)?.name + '”' : '文献库')));
    },
    drop: event => {
      const context = dropContext(event);
      if (context.reason) { setDropError(context.reason); setError(context.reason); return; }
      if (!isExternalFileDrag(event.dataTransfer)) { setDropError('仅支持从文件管理器拖入本地 PDF，不支持网页链接。'); return; }
      const dropped = partitionDroppedPdfs(Array.from(event.dataTransfer?.files ?? []));
      setDropError(dropped.errors.join('；'));
      if (dropped.files.length) beginImport(dropped.files, context.collectionId, dropped.errors);
    },
  };
  useEffect(() => {
    const onGlobalSearchKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'k') return;
      if (sceneRef.current !== 'library' || readingRef.current || busyRef.current || readerBusyRef.current) return;
      if (showSettings || renaming || menu || overlayDetails || citationExport) return;
      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener('keydown', onGlobalSearchKey);
    return () => window.removeEventListener('keydown', onGlobalSearchKey);
  }, [showSettings, renaming, menu, overlayDetails, citationExport]);

  const shortcut = (event: React.KeyboardEvent<HTMLElement>) => {
    if (scene !== 'library' || locked || reading || overlayDetails || showSettings || renaming || menu || isTextInteraction(event.target instanceof HTMLElement ? event.target : null)) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') { event.preventDefault(); setSelection({ ids: visibleIds, anchor: visibleIds[0] ?? null }); }
    if (event.key === 'Delete' && selectedIds.length) { event.preventDefault(); actBatch(selectedIds, inTrash ? 'delete' : 'trash'); }
  };
  const batchToolbar = selectedIds.length > 0 && <div className="batch-toolbar" role="region" aria-label="选中文献操作">
    <span role="status">已选 {selectedIds.length} 篇</span><button type="button" disabled={locked} onClick={() => setSelection(EMPTY_SELECTION)}>取消选择</button>
    {inTrash ? <><button type="button" disabled={locked} onClick={() => actBatch(selectedIds, 'restore')}>恢复选中</button><button type="button" className="danger" disabled={locked} onClick={() => actBatch(selectedIds, 'delete')}>永久删除选中</button></> : <>
      <button type="button" disabled={locked} onClick={() => updateBatch(selectedIds, { starred: !selectedIds.every(id => snapshot.papers.find(item => item.id === id)?.starred) })}>{selectedIds.every(id => snapshot.papers.find(item => item.id === id)?.starred) ? '取消收藏' : '收藏选中'}</button>
      <select disabled={locked} aria-label="设置选中文献阅读状态" value="" onChange={event => { const status = event.target.value; if (status === 'unread' || status === 'reading' || status === 'read') updateBatch(selectedIds, { status }); }}><option value="" disabled>阅读状态</option>{(['unread', 'reading', 'read'] as const).map(status => <option key={status} value={status}>{statusNames[status]}</option>)}</select>
      <select disabled={locked} aria-label="归类选中文献" value="" onChange={event => updateBatch(selectedIds, { collectionId: event.target.value === 'none' ? null : event.target.value })}><option value="" disabled>归入专题</option><option value="none">不归入专题</option>{snapshot.collections.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
      <select disabled={locked} aria-label="导出选中文献" value="" onChange={event => { const format = event.target.value; if (format === 'csl') openCitations(selectedIds); else if (format === 'bibtex' || format === 'ris' || format === 'markdown') exportBatch(format, selectedIds); }}><option value="" disabled>导出选中</option><option value="bibtex">BibTeX</option><option value="ris">RIS</option><option value="markdown">Markdown</option><option value="csl">CSL 引用</option></select>
      <button type="button" className="danger" disabled={locked} onClick={() => actBatch(selectedIds, 'trash')}>移入回收站</button>
    </>}
  </div>;
  return <>
    <div className="library-scene" hidden={reading} onKeyDown={shortcut}>
      <div className="app-titlebar" aria-hidden="true">
        <span className="app-titlebar-brand"><img className="app-titlebar-icon" src={qiduIconUrl} alt="" width={18} height={18} /><span>栖读</span></span>
        <span className="app-titlebar-sep">/</span>
        <span className="app-titlebar-context">{scene === 'academic' ? '学术搜索' : scene === 'agent' ? '科研助手' : title}</span>
      </div>
      <div className="workbench">
      <div className={'navigation-shell' + (navCollapsed ? ' is-collapsed' : '')} style={{ width: navCollapsed ? 40 : navigation.width }} inert={overlayDetails}>
        {navCollapsed && <button type="button" className="panel-toggle collapsed-nav-toggle" aria-label="展开侧边栏" title="展开侧边栏" onClick={() => collapseNavigation(false)}><Icon name="panelLeft" size={16} /></button>}
        <aside id="library-navigation" className="sidebar" hidden={navCollapsed} aria-label="主导航">
          <div className="import-area sidebar-top-actions"><Button className="primary import-button" onClick={importFiles} disabled={locked || reading || scene !== 'library'}><Icon name="plus" />导入 PDF</Button><button type="button" className="panel-toggle" aria-label="收起侧边栏" title="收起侧边栏" onClick={() => collapseNavigation(true)}><Icon name="panelLeft" size={15} /></button></div>
          <nav className="primary-nav" aria-label="研究工作区">
            <button type="button" className={'nav-item academic-search-entry' + (scene === 'academic' ? ' active' : '')} aria-current={scene === 'academic' ? 'page' : undefined} aria-controls="academic-search-scene" disabled={reading || locked} onClick={() => changeScene('academic')}><Icon name="search" /><span>学术搜索</span></button>
            <button type="button" className={'nav-item academic-search-entry' + (scene === 'agent' ? ' active' : '')} aria-current={scene === 'agent' ? 'page' : undefined} aria-controls="research-agent-scene" disabled={reading || locked} onClick={() => changeScene('agent')}><AgentLogoMark className="agent-nav-logo" size={18} motion={scene === 'agent' ? 'idle' : 'none'} /><span>科研助手</span></button>
          </nav>
          <nav className="library-nav" aria-label="文献库">
            {([['all', '全部文献', 'library'], ['starred', '我的收藏', 'star'], ['unread', '未读', 'unread'], ['reading', '在读', 'reading'], ['read', '已读', 'read'], ['trash', '回收站', 'trash']] as const satisfies readonly [string, string, LibraryIconName][]).map(([key, label, icon]) => <button type="button" key={key} disabled={reading || locked} aria-current={scene === 'library' && filter === key ? 'page' : undefined} className={'nav-item ' + (scene === 'library' && filter === key ? 'active' : '')} onClick={() => changeFilter(key)}><Icon name={icon} /><span>{label}</span><small>{key === 'trash' ? snapshot.trash.length : snapshot.papers.filter(p => key === 'all' || (key === 'starred' ? p.starred : p.status === key)).length}</small></button>)}
          </nav>
          <div ref={newCollectionArea} className="new-collection-area" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); cancelNewCollection(true); } }}><div className="section-label">研究专题<button ref={newCollectionTrigger} type="button" className="icon-button" aria-label="新建专题" aria-expanded={showNewCollection} disabled={reading || locked || scene !== 'library'} onClick={() => showNewCollection ? cancelNewCollection() : setShowNewCollection(true)}><Icon name="plus" /></button></div>
            {showNewCollection && <form className="collection-form" onSubmit={async e => { e.preventDefault(); const focus = createFocusHandoff(document.activeElement instanceof HTMLElement && e.currentTarget.contains(document.activeElement) ? document.activeElement : e.currentTarget); if (!await canDiscard()) { focus.cancel(); return; } let created = false; await run(async () => { const c = await api.createCollection(collectionName); created = true; resetEditors(); setCollectionName(''); setShowNewCollection(false); setSelection(EMPTY_SELECTION); filterRef.current = 'collection:' + c.id; setFilter('collection:' + c.id); setSelected(null); setShowDetails(false); setShowFullText(false); searchRequest.current += 1; setSearchState('idle'); setSearchHits([]); }, '专题已创建'); if (created) focus.complete(() => newCollectionTrigger.current); else focus.cancel(); }}><label className="sr-only" htmlFor="collection-name">专题名称</label><input ref={newCollectionInput} id="collection-name" value={collectionName} onChange={e => setCollectionName(e.target.value)} placeholder="输入专题名称" required maxLength={120} disabled={locked} /><div className="collection-form-actions"><button disabled={locked || !collectionName.trim()}>创建</button><button type="button" disabled={locked} onClick={() => cancelNewCollection(true)}>取消</button></div></form>}</div>
          <nav className="collection-nav">{snapshot.collections.map(c => <button type="button" disabled={reading || locked} data-import-collection={c.id} aria-current={scene === 'library' && filter === 'collection:' + c.id ? 'page' : undefined} className={'nav-item ' + (scene === 'library' && filter === 'collection:' + c.id ? 'active' : '') + (dropCollection === c.id ? ' drag-over' : '')} key={c.id} onClick={() => changeFilter('collection:' + c.id)} onContextMenu={event => { event.preventDefault(); openCollectionMenu(c, event.currentTarget, event.clientX, event.clientY); }} onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); openCollectionMenu(c, event.currentTarget, rect.left, rect.bottom); } }} onDragOver={event => { if (scene === 'library' && !locked && !reading && draggedIds.current.length && event.dataTransfer.types.includes(PAPER_DRAG_TYPE)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropCollection(c.id); } }} onDragLeave={() => setDropCollection(null)} onDrop={event => {
            event.preventDefault(); setDropCollection(null);
            if (scene !== 'library' || locked || reading || !event.dataTransfer.types.includes(PAPER_DRAG_TYPE)) return;
            const ids = decodePaperDrag(event.dataTransfer.getData(PAPER_DRAG_TYPE));
            if (!ids.length || !ids.every(id => draggedIds.current.includes(id) && snapshot.papers.some(item => item.id === id))) return;
            updateBatch(ids, { collectionId: c.id });
          }}><Icon name="folder" /><span className="collection-label" title={c.name}>{c.name}</span><small>{snapshot.papers.filter(p => p.collectionId === c.id).length}</small></button>)}</nav>
          <div className="sidebar-bottom"><button type="button" className="settings-entry" aria-label="切换侧边栏宽度" onClick={() => navigation.save(navigation.width < 260 ? 300 : 208)}><Icon name="resize" size={14} /><span>调整宽度</span></button><Button className="settings-entry" disabled={locked || reading} onClick={() => { setError(''); setNotice(''); setShowSettings(true); }}><Icon name="settings" size={14} /><span>设置</span></Button></div>
        </aside>
        {!navCollapsed && <ResizeHandle label="调整侧边栏宽度" controls="library-navigation" side="left" width={navigation.width} min={160} max={navigation.max} threshold={90} disabled={locked}
          onResize={value => { navigation.save(value); if (value >= 160) collapseNavigation(false); }} onCollapse={() => collapseNavigation(true)} />}
      </div>
      <div className="workspace">
        <AcademicSearchScene api={api} active={scene === 'academic' && !reading} disabled={locked || reading} browserVisible={!showSettings && !renaming && !menu && !citationExport} papers={snapshot.papers} libraryEpoch={libraryEpoch} externalQuery={academicQuery} canApply={canApplySearchResult} onMutation={mutateFromSearch} onReturn={() => changeScene('library')} />
        <ResearchAgentScene
          api={api}
          active={scene === 'agent' && !reading}
          disabled={locked || reading}
          papers={snapshot.papers}
          collections={snapshot.collections}
          onRefreshLibrary={refresh}
          onOpenPaperPage={(paperId, page, agentSessionId, openBilingual) => {
            void choose(paperId, true, undefined, { page, ...(agentSessionId ? { agentSessionId } : {}), ...(openBilingual ? { openBilingual: true } : {}) });
          }}
        />
        <div className="library-workspace-view" hidden={scene !== 'library'} inert={scene !== 'library'}>
          <header className="workspace-header" inert={overlayDetails} aria-label="文献库工具栏"><label className="search-box"><Icon name="search" size={15} /><input ref={searchInputRef} disabled={locked || reading} type="search" aria-label="检索文献、笔记和批注" placeholder="搜索文献、作者、标签或批注" value={query} onChange={e => setQuery(e.target.value)} />{!query && <kbd className="search-shortcut" aria-hidden="true">Ctrl+K</kbd>}</label><div className="workspace-tools">{readerCount > 0 ? <button type="button" className="reader-resume" disabled={locked} onClick={async event => { const origin = event.currentTarget; if (busyRef.current || readerBusyRef.current || !await canDiscard()) return; readerReturnTarget.current = origin; resetEditors(); setReading(true); }}>继续阅读 · {readerCount}</button> : restorableTabIds.length > 0 && <button type="button" className="reader-restore-tabs" disabled={locked} title="恢复上次关闭前打开的阅读标签" onClick={event => void restoreLastSession(event.currentTarget)}>恢复上次阅读 ({restorableTabIds.length})</button>}{!inTrash && <button ref={fullTextTrigger} type="button" className="workspace-tool-btn" aria-expanded={showFullText} aria-controls="library-fulltext" disabled={locked} onClick={() => showFullText ? closeFullText() : setShowFullText(true)}><Icon name="searchText" size={14} /><span>全文检索</span></button>}{(paper || trashEntry) && <button type="button" className={'workspace-tool-btn detail-reopen' + (showDetails ? ' is-active' : '')} aria-label={showDetails ? '收起文献信息面板' : '展开文献信息面板'} aria-pressed={showDetails} title={showDetails ? '收起右侧信息面板' : '展开右侧信息面板'} disabled={locked} onClick={() => showDetails ? closeDetails() : openDetails()}><Icon name="panelRight" size={14} /><span>详情</span></button>}</div></header>
          {(error || notice || (busy && !indexing && !importing)) && <div inert={overlayDetails} className={'feedback ' + (error ? 'error' : '')} role={error ? 'alert' : 'status'}>{error || notice || '正在处理…'}<Button className="text-button" onClick={() => { const focus = createFocusHandoff(document.activeElement instanceof HTMLElement ? document.activeElement : null); setError(''); setNotice(''); focus.complete(() => listPanel.current ?? fullTextTrigger.current ?? newCollectionTrigger.current); }}>关闭提示</Button></div>}
          {importProgress && <section inert={overlayDetails} className="import-progress" aria-label="PDF 导入进度">
            <div className="import-progress-heading"><strong>{importing ? (cancelRequested ? '正在完成当前项后停止…' : '正在导入 PDF') : importProgress.state === 'cancelled' ? '导入已取消' : '导入完成'}</strong>
              {importing && importProgress.state === 'running' ? <button type="button" disabled={cancelRequested} onClick={() => void cancelImport()}>{cancelRequested ? '正在停止…' : '取消导入'}</button> : !importing && <button type="button" onClick={() => { const focus = createFocusHandoff(document.activeElement instanceof HTMLElement ? document.activeElement : null); setImportProgress(null); focus.complete(() => listPanel.current ?? fullTextTrigger.current ?? newCollectionTrigger.current); }}>关闭导入报告</button>}
            </div>
            <div role="status" aria-live="polite"><span>已处理 {importProgress.processed} / {importProgress.total} 项 · 已导入 {importProgress.report.imported} 篇 · 重复 {importProgress.report.duplicates} 篇 · 失败 {importProgress.report.errors.length} 项</span>{importProgress.current && <span className="import-current">当前：{importProgress.current}</span>}</div>
            <progress aria-label="PDF 导入进度" value={importProgress.total ? importProgress.processed : undefined} max={importProgress.total || 1} />
            {(cancelRequested || importProgress.state === 'cancelled') && <p>已成功导入的文献保留，论文信息继续在后台获取。</p>}
            {!!(importProgress.report.errors.length || importProgress.report.warnings?.length) && <details><summary>查看导入问题</summary><ul>{[...importProgress.report.errors, ...(importProgress.report.warnings ?? [])].map((message, index) => <li key={index}>{message}</li>)}</ul></details>}
          </section>}
          {legacyReport && <section inert={overlayDetails} className="legacy-report" aria-label="旧版迁移报告"><div><strong>旧版迁移报告</strong><Button className="text-button" onClick={() => { const focus = createFocusHandoff(document.activeElement instanceof HTMLElement ? document.activeElement : null); setLegacyReport(null); focus.complete(() => listPanel.current ?? fullTextTrigger.current ?? newCollectionTrigger.current); }}>关闭迁移报告</Button></div><p>新增 {legacyReport.imported} 项，重复 {legacyReport.duplicates} 项。旧版文字保存在专题笔记中；PDF 需另行导入。</p>{legacyReport.warnings.length > 0 && <ul>{legacyReport.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}</section>}
          <div className="content-columns">
            <main className="library-content" data-import-dropzone={!inTrash ? '' : undefined} inert={overlayDetails} aria-label={title}>
              {collection && <div hidden={reading}><TopicNotesEditor key={collection.id + ':' + libraryEpoch} collectionId={collection.id} collectionName={collection.name} notes={snapshot.topicNotes.filter(n => n.collectionId === collection.id)} query={query} api={api} onChanged={refresh} reportError={setError} disabled={busy || !!citationExport} onDirtyChange={value => onEditorDirty('topic', value)} onSavingChange={value => onEditorSaving('topic', value)} /></div>}
              {inTrash ? <>
                <div className="library-toolbar"><label className="select-all"><input type="checkbox" aria-label="全选回收站文献" disabled={locked || !visibleIds.length} ref={element => { if (element) element.indeterminate = selectionCheckState(selectedIds.length, visibleIds.length).mixed; }} aria-checked={selectionCheckState(selectedIds.length, visibleIds.length).mixed ? 'mixed' : selectionCheckState(selectedIds.length, visibleIds.length).checked} checked={selectionCheckState(selectedIds.length, visibleIds.length).checked} onChange={event => setSelection(event.target.checked ? { ids: visibleIds, anchor: visibleIds[0] ?? null } : EMPTY_SELECTION)} />{filteredTrash.length} 篇文献</label><Button className="danger" disabled={locked || !snapshot.trash.length} onClick={() => actBatch([], 'delete', true)}>清空回收站</Button></div>{batchToolbar}
                {filteredTrash.length ? <div ref={listPanel} tabIndex={-1} className="paper-list" role="list" aria-label="回收站文献列表">{filteredTrash.map(entry => <article role="listitem" tabIndex={0} data-paper-id={entry.paper.id} onClick={event => { if (!(event.target instanceof Element) || !event.target.closest("button, input")) selectRow(entry.paper.id, event); }} key={entry.paper.id} className={'paper-row ' + (selected === entry.paper.id ? 'selected ' : '') + (selectedIds.includes(entry.paper.id) ? 'multi-selected' : '')} onContextMenu={event => { event.preventDefault(); openPaperMenu(entry.paper.id, event.currentTarget, event.clientX, event.clientY); }} onKeyDown={event => rowKeys(entry.paper.id, event)}><input className="paper-checkbox" type="checkbox" aria-label={'选择文献：' + entry.paper.title} disabled={locked} checked={selectedIds.includes(entry.paper.id)} onChange={() => { }} onClick={event => selectRow(entry.paper.id, event, true)} /><button type="button" className="paper-select" disabled={locked} onClick={event => selectRow(entry.paper.id, event)}><span className="paper-glyph">PDF</span><span className="paper-description"><span className="paper-title">{entry.paper.title}</span><span className="paper-authors">{entry.paper.authors || '作者待完善'}</span><span className="paper-venue">移出时间：{new Date(entry.deletedAt).toLocaleString('zh-CN')}</span></span></button><Button disabled={locked} onClick={() => actBatch([entry.paper.id], 'restore')}>恢复文献</Button></article>)}</div> : <div className="empty-library"><h2>{snapshot.trash.length ? '没有匹配的已移出文献' : '回收站为空'}</h2></div>}
              </> : <>
                <section id="library-fulltext" hidden={!showFullText} className="fulltext-panel" aria-label="文献库全文检索"><div className="fulltext-heading"><span className="index-count">已索引 {snapshot.textIndexes.filter(index => snapshot.papers.some(p => p.id === index.paperId && p.sha256 === index.sha256)).length} / {snapshot.papers.length}</span><div><Button disabled={locked || !snapshot.papers.length} onClick={() => void indexLibrary()}>{indexing ? '建立索引中…' : '建立全文索引'}</Button><Button disabled={indexing} onClick={closeFullText}>关闭全文检索</Button></div></div><form className="fulltext-form" onSubmit={e => { e.preventDefault(); void searchFullText(); }}><label className="sr-only" htmlFor="fulltext-query">全文检索</label><input ref={fullTextInput} id="fulltext-query" disabled={indexing} type="search" aria-label="全文检索" maxLength={200} placeholder="输入中文或英文原文词句…" value={fullTextQuery} onChange={e => { searchRequest.current += 1; setFullTextQuery(e.target.value); setSearchState('idle'); setSearchHits([]); setSearchError(''); }} /><button disabled={indexing || !fullTextQuery.trim() || searchState === 'loading'}>全文搜索</button>{(fullTextQuery || searchState !== 'idle') && <Button disabled={indexing} onClick={() => { searchRequest.current += 1; setFullTextQuery(''); setSearchedQuery(''); setSearchHits([]); setSearchState('idle'); setSearchError(''); }}>清除全文检索</Button>}</form>
                  {indexProgress && <div className="index-progress"><div role="status"><strong>{indexing ? '正在建立全文索引' : indexProgress.cancelled ? '索引已取消' : '索引任务已结束'}</strong><span>处理 {indexProgress.completed} / {indexProgress.total} 篇；可检索 {indexProgress.indexed} 篇，无文字层 {indexProgress.noText} 篇，失败 {indexProgress.errors.length} 项。</span>{indexProgress.current && <span>当前：{indexProgress.current}</span>}</div><progress aria-label="全文索引进度" value={indexProgress.completed} max={indexProgress.total || 1} />{indexing && <Button onClick={() => { cancelIndex.current = true; setNotice('将在当前文献处理完成后停止索引。'); }}>取消索引</Button>}{indexProgress.errors.length > 0 && <details><summary>查看索引错误</summary><ul>{indexProgress.errors.map((message, index) => <li key={index}>{message}</li>)}</ul></details>}</div>}
                  {searchState === 'loading' && <p role="status">正在检索已索引的原文…</p>}{searchState === 'error' && <p role="alert" className="search-error">{searchError}</p>}{searchState === 'ready' && <div className="fulltext-results"><p role="status">“{searchedQuery}”找到 {searchHits.length} 条页内匹配。</p>{!searchHits.length && <p className="quiet">没有匹配结果</p>}{searchHits.map((hit, index) => { const item = snapshot.papers.find(p => p.id === hit.paperId); return item ? <article key={hit.paperId + ':' + hit.page + ':' + index}><div><strong>{item.title}</strong><span>第 {hit.page} 页</span></div><p>{hit.snippet}</p><Button disabled={locked} onClick={async () => { await choose(item.id, true, undefined, { page: hit.page, search: searchedQuery }); }}>阅读匹配页</Button></article> : null; })}</div>}
                </section>
                {query.trim() && !collection && <section className="topic-search-results" aria-label="专题笔记检索结果"><h2>专题笔记匹配 · {topicMatches.length}</h2>{topicMatches.map(note => <article key={note.id}><strong>{note.title}</strong><p>{note.text.slice(0, 300)}{note.text.length > 300 ? '…' : ''}</p><Button disabled={locked} onClick={() => changeFilter('collection:' + note.collectionId)}>打开所属专题</Button></article>)}{!topicMatches.length && <p className="quiet">没有匹配的专题笔记。</p>}</section>}
                <div className="library-toolbar"><label className="select-all"><input type="checkbox" aria-label="全选当前文献" disabled={locked || !visibleIds.length} ref={element => { if (element) element.indeterminate = selectionCheckState(selectedIds.length, visibleIds.length).mixed; }} aria-checked={selectionCheckState(selectedIds.length, visibleIds.length).mixed ? 'mixed' : selectionCheckState(selectedIds.length, visibleIds.length).checked} checked={selectionCheckState(selectedIds.length, visibleIds.length).checked} onChange={event => setSelection(event.target.checked ? { ids: visibleIds, anchor: visibleIds[0] ?? null } : EMPTY_SELECTION)} />{filtered.length} 篇文献{query && ' · 含笔记与批注匹配'}</label><div className="library-toolbar-controls"><select disabled={locked} aria-label="按标签筛选" value={tag} onChange={e => setTag(e.target.value)}><option value="">全部标签</option>{tags.map(t => <option key={t}>{t}</option>)}</select><select disabled={locked} aria-label="排序文献" value={sort} onChange={e => changeSort(e.target.value as LibrarySort)}><option value="recent">默认排序</option><option value="year-desc">年份：新到旧</option><option value="year-asc">年份：旧到新</option><option value="title-asc">题名 A–Z</option><option value="annotations-desc">批注数最多</option><option value="progress-desc">阅读进度最高</option></select><div className="density-switcher" role="group" aria-label="列表密度"><button type="button" className={density === 'comfortable' ? 'is-active' : ''} aria-label="舒适视图" title="舒适视图" aria-pressed={density === 'comfortable'} onClick={() => changeDensity('comfortable')}><Icon name="comfortable" size={14} /></button><button type="button" className={density === 'compact' ? 'is-active' : ''} aria-label="紧凑视图" title="紧凑视图" aria-pressed={density === 'compact'} onClick={() => changeDensity('compact')}><Icon name="compact" size={14} /></button></div><details ref={exportMenu} className="export-menu"><summary aria-disabled={locked} onClick={event => { if (locked) event.preventDefault(); else cancelRowClick(); }}>导出文献库</summary><div>{(['bibtex', 'ris', 'markdown'] as const).map(format => <Button key={format} disabled={locked} onClick={() => exportBatch(format)}>{format === 'markdown' ? 'Markdown · 笔记与批注' : format.toUpperCase()}</Button>)}<Button disabled={locked || !snapshot.papers.length} onClick={() => openCitations()}>CSL · APA / IEEE / GB/T 7714</Button></div></details></div></div>
                {batchToolbar}
                {filtered.length ? <>
                  <div className="paper-table-header" aria-hidden="true">
                    <span className="col-check" />
                    <button type="button" className={'col-sort' + (sort === 'title-asc' ? ' is-sorted' : '')} tabIndex={-1} onClick={() => changeSort(sort === 'title-asc' ? 'recent' : 'title-asc')}>题名{sort === 'title-asc' ? ' ↑' : ''}</button>
                    <span className="col-authors">作者</span>
                    <span className="col-venue">来源 / 期刊</span>
                    <button type="button" className={'col-sort col-year' + (sort === 'year-desc' || sort === 'year-asc' ? ' is-sorted' : '')} tabIndex={-1} onClick={() => changeSort(sort === 'year-desc' ? 'year-asc' : 'year-desc')}>年份{sort === 'year-desc' ? ' ↓' : sort === 'year-asc' ? ' ↑' : ''}</button>
                    <button type="button" className={'col-sort col-status' + (sort === 'progress-desc' ? ' is-sorted' : '')} tabIndex={-1} onClick={() => changeSort(sort === 'progress-desc' ? 'recent' : 'progress-desc')}>状态{sort === 'progress-desc' ? ' ↓' : ''}</button>
                    <span className="col-actions">操作</span>
                  </div>
                  <div ref={listPanel} tabIndex={-1} className={'paper-list' + (density === 'compact' ? ' is-compact' : '')} role="list" aria-label="文献列表">{filtered.map(p => {
                    const progress = paperReadingProgress(p);
                    const annCount = annotationCounts.get(p.id) ?? 0;
                    const nCount = noteCounts.get(p.id) ?? 0;
                    return <article role="listitem" tabIndex={0} data-paper-id={p.id} onClick={event => { if (!(event.target instanceof Element) || !event.target.closest("button, input")) selectRow(p.id, event); }} onDoubleClick={event => { if (!(event.target instanceof Element) || !event.target.closest("button, input")) readRow(p.id, event); }} key={p.id} className={'paper-row ' + (p.id === selected ? 'selected ' : '') + (selectedIds.includes(p.id) ? 'multi-selected' : '')} draggable={!locked} onDragStart={event => {
                      if (locked || reading) { event.preventDefault(); return; }
                      const ids = contextSelection(selection, visibleIds, p.id).ids; draggedIds.current = ids; setSelection(current => contextSelection(current, visibleIds, p.id));
                      event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData(PAPER_DRAG_TYPE, encodePaperDrag(ids));
                    }} onDragEnd={() => { draggedIds.current = []; setDropCollection(null); }} onContextMenu={event => { event.preventDefault(); openPaperMenu(p.id, event.currentTarget, event.clientX, event.clientY); }} onKeyDown={event => rowKeys(p.id, event)}><input className="paper-checkbox" type="checkbox" aria-label={'选择文献：' + p.title} disabled={locked} checked={selectedIds.includes(p.id)} onChange={() => { }} onClick={event => selectRow(p.id, event, true)} /><button type="button" className="paper-select" disabled={locked} onClick={event => selectRow(p.id, event)} onDoubleClick={event => readRow(p.id, event)}><span className="paper-col-title"><span className={'paper-glyph paper-status-' + p.status} aria-hidden="true">PDF</span><span className="paper-description"><span className="paper-title" title={p.title}>{p.title}</span><span className="paper-submeta"><span className="paper-publication-tags"><PublicationBadge paper={p} /><PaperRankingTags paper={p} /></span><span className="tag-line">{p.tags.slice(0, 3).map(t => <span key={t}>{t}</span>)}{p.tags.length > 3 && <span className="tag-overflow" title={p.tags.slice(3).join("、")} aria-label={"更多标签：" + p.tags.slice(3).join("、")}>+{p.tags.length - 3}</span>}{annCount > 0 && <span className="paper-metric-chip" title={'批注 ' + annCount + ' 条'}><Icon name="comment" size={11} />{annCount}</span>}{nCount > 0 && <span className="paper-metric-chip" title={'笔记 ' + nCount + ' 条'}><Icon name="note" size={11} />{nCount}</span>}</span></span></span></span><span className="paper-authors" title={p.authors || '作者待完善'}>{p.authors || '—'}</span><span className="paper-venue" title={p.venue || p.filename}>{p.venue || p.filename}</span><span className="paper-year">{p.year ?? '—'}</span><span className="paper-col-status"><em className={'status-pill status-' + p.status}><i className="status-dot" aria-hidden="true" />{statusNames[p.status]}</em>{progress && <span className="paper-progress-chip" title={progress.label}><span className="paper-progress-bar"><span style={{ width: progress.percent + '%' }} /></span>{p.lastPage}/{p.pageCount}</span>}</span></button><div className="paper-row-actions"><button type="button" className={'paper-star-btn' + (p.starred ? ' is-starred' : '')} disabled={locked} aria-label={(p.starred ? '取消收藏：' : '收藏文献：') + p.title} aria-pressed={p.starred} title={p.starred ? '取消收藏' : '加入收藏'} onClick={event => { event.stopPropagation(); void updateBatch([p.id], { starred: !p.starred }); }}><Icon name={p.starred ? 'starFilled' : 'star'} size={13} /></button><Button className="open-paper" disabled={locked} onClick={() => choose(p.id, true)}>阅读</Button></div></article>;
                  })}</div>
                </> : <div className="empty-library"><span className="empty-rule" /><Icon name="library" size={28} /><h2>{snapshot.papers.length ? '没有匹配的文献' : '从第一篇论文开始'}</h2><p className="empty-hint">{snapshot.papers.length ? '试试调整搜索词、标签或左侧筛选条件。' : '点击下方按钮或直接把本地 PDF 拖进窗口，原文绝不修改，批注与笔记全部保存在本地。'}</p>{snapshot.papers.length ? <Button disabled={locked} onClick={() => { if (filter !== 'all') changeFilter('all'); setQuery(''); setTag(''); }}>清除筛选</Button> : <Button className="primary" onClick={importFiles} disabled={locked}>导入 PDF 文献</Button>}</div>}
              </>}
            </main>

            <div ref={detailPanel} tabIndex={-1} role={overlayDetails ? 'dialog' : undefined} aria-modal={overlayDetails || undefined} id="library-details" className="detail-shell" style={{ width: detailsWidth.width }} hidden={!showDetails || !(paper || trashEntry)} aria-label={inTrash ? '回收站文献详情' : '文献详情与研究笔记'}><ResizeHandle label="调整论文信息宽度" controls="library-details" side="right" width={detailsWidth.width} min={detailsWidth.min} max={detailsWidth.max} threshold={140} onResize={detailsWidth.save} onCollapse={closeDetails} disabled={locked} />
              <aside className="detail-panel"><div className="detail-panel-controls"><button type="button" className="panel-width-button" aria-label="切换信息面板宽度" title="循环切换窄、适中、宽面板" onClick={() => detailsWidth.save(detailsWidth.width < 380 ? 460 : detailsWidth.width < 520 ? detailsWidth.max : 320)}>调整宽度</button><button type="button" aria-label="关闭详情" disabled={locked} onClick={closeDetails}><span aria-hidden="true">×</span></button></div>
                {overlayDetails && (error || notice) && <p className={error ? 'detail-feedback error' : 'detail-feedback'} role={error ? 'alert' : 'status'}>{error || notice}</p>}
                {inTrash ? <div className="detail-placeholder trash-details"><h2>{trashEntry?.paper.title ?? '文献原文安全保留'}</h2>{trashEntry && <Button className="primary" disabled={locked} onClick={() => actBatch([trashEntry.paper.id], 'restore')}>恢复文献</Button>}</div> : paper ? <><div className="detail-title"><h2>{paper.title}</h2><div className="detail-quick-actions"><Button className="read-action" disabled={locked} onClick={() => void choose(paper.id, true)}>打开文献<Icon name="arrow" /></Button><button type="button" className="detail-mini-btn" disabled={locked} title="复制 GB/T 7714 格式引用" onClick={() => void copySingleCitation(paper, 'gb')}>复制引用</button><button type="button" className="detail-mini-btn" disabled={locked} title="复制 BibTeX" onClick={() => void copySingleCitation(paper, 'bibtex')}>BibTeX</button><button type="button" className="detail-mini-btn" disabled={locked} title="在系统资源管理器中定位原 PDF 文件" onClick={() => void revealPaperPdfFile(paper.id)}>原文件</button></div></div><div className="detail-tabs" role="tablist" aria-label="文献侧栏">{detailTabs.map((t, index) => <button type="button" id={'library-detail-tab-' + t} role="tab" aria-selected={detailTab === t} aria-controls={'library-detail-panel-' + t} tabIndex={detailTab === t ? 0 : -1} key={t} onClick={() => setDetailTab(t)} onKeyDown={event => {
                  const next = nextTabIndex(index, event.key, detailTabs.length);
                  if (next >= 0) { event.preventDefault(); setDetailTab(detailTabs[next]); document.getElementById('library-detail-tab-' + detailTabs[next])?.focus(); }
                }}>{t === 'metadata' ? '信息' : t === 'notes' ? '笔记' : t === 'annotations' ? '批注' : '引文'}</button>)}</div>
                  <div id="library-detail-panel-metadata" role="tabpanel" aria-labelledby="library-detail-tab-metadata" tabIndex={0} hidden={detailTab !== 'metadata'}><MetadataEditor key={paper.id + ':' + libraryEpoch} paper={paper} collections={snapshot.collections} api={api} onChanged={refresh} reportError={setError} disabled={busy || !!citationExport} onDirtyChange={value => onEditorDirty('metadata', value)} onSavingChange={value => onEditorSaving('metadata', value)} /></div>
                  <div id="library-detail-panel-notes" role="tabpanel" aria-labelledby="library-detail-tab-notes" tabIndex={0} hidden={detailTab !== 'notes'}><NotesEditor key={paper.id + ':' + libraryEpoch} paperId={paper.id} notes={snapshot.notes.filter(n => n.paperId === paper.id)} api={api} onChanged={refresh} reportError={setError} disabled={busy || !!citationExport} onDirtyChange={value => onEditorDirty('notes', value)} onSavingChange={value => onEditorSaving('notes', value)} /></div>
                  <div id="library-detail-panel-annotations" role="tabpanel" aria-labelledby="library-detail-tab-annotations" tabIndex={0} hidden={detailTab !== 'annotations'} className="annotation-review">{snapshot.annotations.filter(a => a.paperId === paper.id).map(a => <article key={a.id}><span className="eyebrow detail-ann-meta"><span className={'detail-ann-dot detail-ann-' + a.color} aria-hidden="true" />第 {a.page} 页 · {ANNOTATION_STYLE_LABELS[annotationStyle(a)]}{a.kind === 'comment' ? ' · 评论' : ''}</span><blockquote>{a.quote}</blockquote>{a.comment && <p>{a.comment}</p>}<div><Button disabled={locked} onClick={async () => { await choose(paper.id, true, undefined, { page: a.page }); }}>定位到该页</Button><Button disabled={locked} onClick={async () => {
                    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                    const focus = createFocusHandoff(origin);
                    const target = origin ? nextCardTarget(origin, 'article', () => document.getElementById('library-detail-panel-annotations')) : () => null;
                    if (!await confirmAction({ title: '删除批注？', message: '这条批注将被删除，无法恢复。', confirmLabel: '删除批注', danger: true })) { focus.cancel(); return; }
                    let removed = false; await run(async () => { await api.deleteAnnotation(a.id); removed = true; });
                    if (removed) focus.complete(() => origin?.isConnected ? origin : target()); else focus.cancel();
                  }}>删除</Button></div></article>)}{!snapshot.annotations.some(a => a.paperId === paper.id) && <p className="quiet">暂无批注</p>}</div>
                  <div id="library-detail-panel-citations" role="tabpanel" aria-labelledby="library-detail-tab-citations" tabIndex={0} hidden={detailTab !== 'citations'}><CitationGraphPanel paper={paper} api={api} disabled={busy || !!citationExport} onOpenLocalPaper={targetId => void choose(targetId, true)} onSavedReference={() => void refresh()} /></div>
                  <footer className="detail-footer"><Button className="danger text-button" disabled={locked || reading} onClick={() => { actBatch([paper.id], 'trash'); }}>移出文献库</Button></footer>
                </> : null}
              </aside></div>
          </div>
        </div>
      </div>
    </div></div>
    {externalDropHint && <div className="external-drop-hint" role="status">{externalDropHint}</div>}
    {dropError && <div className="external-drop-error" role="alert"><span>{dropError}</span><button type="button" onClick={() => { const focus = createFocusHandoff(document.activeElement instanceof HTMLElement ? document.activeElement : null); setDropError(''); focus.complete(() => listPanel.current ?? fullTextTrigger.current ?? newCollectionTrigger.current); }}>关闭拖入提示</button></div>}
    {menu && !locked && !reading && <LibraryMenu key={menu.collection?.id ?? menu.paperIds?.join(':')} x={menu.x} y={menu.y} label={menu.collection ? '专题操作' : inTrash ? '回收站文献操作' : '文献操作'} items={menuItems} returnFocus={menu.trigger} onClose={() => setMenu(null)} />}
    {renaming && <CollectionRenameDialog key={renaming.id} name={renaming.name} returnFocus={renameTrigger.current} busy={locked} onCancel={() => setRenaming(null)} onRename={async name => {
      if (busyRef.current || !await canDiscard()) return;
      busyRef.current = true; snapshotRequest.current++; setBusy(true); setError(''); setNotice('');
      try {
        await api.renameCollection(renaming.id, name); resetEditors(); setNotice('专题已重命名');
        try { await refresh(); } catch (cause) { setError('专题已重命名，但列表刷新失败：' + (cause instanceof Error ? cause.message : String(cause))); }
        // Close only after refresh: the trigger must no longer be disabled when the modal returns focus.
        setRenaming(null);
      } finally { busyRef.current = false; setBusy(false); }
    }} />}
    {citationExport && <CitationExportDialog api={api} papers={citationExport.papers} returnFocus={citationExport.returnFocus} onBusyChange={value => { citationBusy.current = value; }} onClose={() => { if (!citationBusy.current) setCitationExport(null); }} />}
    <LibrarySettings api={api} collections={snapshot.collections} open={showSettings} busy={locked} appTheme={appTheme} onChangeAppTheme={changeAppTheme} message={error || notice || (busy ? '正在处理…' : '')} isError={!!error} onClose={() => setShowSettings(false)} onBackup={backup} onRestore={restore} onImportLegacy={importLegacy} />
    <ReaderWorkspace ref={readerWorkspace} papers={snapshot.papers} collections={snapshot.collections} annotations={snapshot.annotations} notes={snapshot.notes} api={api} onChanged={refresh} visible={reading} request={readerRequest} epoch={readerEpoch} onBusyChange={onReaderBusyChange} onTabsChange={setReaderCount} onOpenSettings={() => { setError(''); setNotice(''); setShowSettings(true); }} onSearchAcademic={term => { setAcademicQuery({ text: term, nonce: ++academicQueryNonce.current }); sceneRef.current = 'academic'; setScene('academic'); setReading(false); void refresh().catch(e => setError(e instanceof Error ? e.message : String(e))); }} onReturn={focus => { readerReturnFocus.current?.cancel(); readerReturnFocus.current = focus ?? null; setReading(false); void refresh().catch(e => setError(e instanceof Error ? e.message : String(e))); }} />
  </>;
}
