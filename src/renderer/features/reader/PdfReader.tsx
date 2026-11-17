import { useConfirm } from '../library/ConfirmDialog';
import { ResizeHandle, usePanelWidth, useWindowWidth } from '../library/ResizablePanel';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist';
import { loadPdfDocument } from '../search/pdf-text';
import { usePdfSearch } from '../search/use-pdf-search';
import { MAX_SEARCH_MATCHES, type PdfSearchMatch } from '../search/matching';
import viewerCss from 'pdfjs-dist/web/pdf_viewer.css?inline';
import type { Annotation, Note, PdfReaderProps } from '../../../shared/contracts';
import ReaderNotes from './ReaderNotes';
import { shouldProtectReaderExit, unsavedReaderContent } from './reader-guards';
import { canSaveNoteDraft, createNoteDraft, hasNoteDraftChanges, type NoteDraft } from './note-draft';
import PdfPage, { type TextSelection, type ZoomMode } from './PdfPage';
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

/** A keyed session ensures every async completion remains bound to the original paper/hash. */
export default function PdfReader(props: PdfReaderProps) {
  return <ReaderSession key={props.paper.id + ':' + props.paper.sha256} {...props} />;
}

function ReaderSession({ paper, annotations, notes, api, onChanged, onClose, jumpToPage, initialSearch }: PdfReaderProps) {
  const confirmAction = useConfirm();
  const windowWidth = useWindowWidth();
  const outlineWidth = usePanelWidth('reader-outline', 240, 180, Math.min(380, windowWidth - 360));
  const notesWidth = usePanelWidth('reader-notes', 340, 280, Math.min(560, windowWidth - 360));
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const search = usePdfSearch(pdf, initialSearch);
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
  const [renderedScale, setRenderedScale] = useState(1);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [outlineState, setOutlineState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [showOutline, setShowOutline] = useState(false);
  const [rightPanel, setRightPanel] = useState<'annotations' | 'notes' | null>(null);
  const [localNotes, setLocalNotes] = useState(notes);
  const [noteDraft, setNoteDraft] = useState<NoteDraft>(() => createNoteDraft());
  const noteDraftRef = useRef(noteDraft);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteMessage, setNoteMessage] = useState('');
  const [noteError, setNoteError] = useState('');
  const [available, setAvailable] = useState({ width: 800, height: 800 });
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const [comment, setComment] = useState('');
  const [color, setColor] = useState<Annotation['color']>('yellow');
  const [localAnnotations, setLocalAnnotations] = useState(annotations);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mutationBusy, setMutationBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [positionState, setPositionState] = useState<'saving' | 'saved' | 'error'>('saved');
  const viewportRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const mutationLock = useRef(false);
  const commentRef = useRef('');
  const canDiscardDraft = useCallback(async () => {
    if (mutationLock.current) return false;
    return !commentRef.current.trim() || await confirmAction({ title: '放弃未保存的评论？', message: '这条评论还没有保存。', confirmLabel: '放弃评论', danger: true });
  }, [confirmAction]);
  function clearDraft() { setSelection(null); setComment(''); commentRef.current = ''; }
  const apiRef = useRef(api);
  const changedRef = useRef(onChanged);
  const positionQueue = useRef<Promise<void>>(Promise.resolve());
  apiRef.current = api; changedRef.current = onChanged;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const protectReaderDraft = (event: BeforeUnloadEvent) => {
      // Live refs cover edits/saves immediately, before React commits their visual state.
      if (!shouldProtectReaderExit(commentRef.current, noteDraftRef.current, mutationLock.current)) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protectReaderDraft);
    return () => window.removeEventListener('beforeunload', protectReaderDraft);
  }, []);
  useEffect(() => { setLocalAnnotations(annotations); }, [annotations]);
  useEffect(() => { setLocalNotes(notes); }, [notes]);
  useEffect(() => {
    if (initialSearch?.trim()) setShowSearch(true);
  }, [initialSearch]);
  useEffect(() => {
    if (showSearch && pdf) { searchInputRef.current?.focus(); searchInputRef.current?.select(); }
  }, [showSearch, pdf]);
  useEffect(() => {
    const openSearch = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault(); setShowSearch(true);
        searchInputRef.current?.focus(); searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', openSearch);
    return () => window.removeEventListener('keydown', openSearch);
  }, []);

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
    if (!pdf || !jumpToPage) return;
    let cancelled = false;
    void canDiscardDraft().then(allowed => {
      if (!allowed || cancelled) return;
      setPage(clampPage(jumpToPage.page, pdf.numPages)); setSelectedId(null); clearDraft();
      viewportRef.current?.scrollTo({ top: 0, left: 0 });
      viewportRef.current?.focus({ preventScroll: true });
    });
    return () => { cancelled = true; };
  }, [pdf, jumpToPage?.page, jumpToPage?.nonce]);
  useEffect(() => {
    if (!pdf) return;
    const savedPage = page; const count = pdf.numPages;
    setPositionState('saving');
    // Preserve IPC ordering even during rapid keyboard navigation. No debounce to lose on close.
    positionQueue.current = positionQueue.current.then(async () => {
      try {
        await apiRef.current.savePosition(paper.id, savedPage, count);
        if (mounted.current) setPositionState('saved');
      } catch (error) {
        if (mounted.current) { setPositionState('error'); setActionError('阅读位置未保存：' + errorText(error)); }
      }
    });
  }, [page, pdf, paper.id]);

  const captureSelection = useCallback(async (value: TextSelection | null) => {
    if (!await canDiscardDraft()) return;
    setSelection(value); setComment(''); commentRef.current = '';
    if (value) { setRightPanel('annotations'); setActionError(''); }
  }, [canDiscardDraft]);
  const onRendered = useCallback((scale: number) => { setRenderedScale(scale); }, []);
  const count = pdf?.numPages ?? Math.max(1, paper.pageCount);
  const paperAnnotations = localAnnotations.filter(annotation => annotation.paperId === paper.id && annotation.sha256 === paper.sha256);
  const pageAnnotations = paperAnnotations.filter(annotation => annotation.page === page);

  async function goToPage(value: number, annotationId: string | null = null) {
    if (!pdf || mutationLock.current) return;
    const nextPage = clampPage(value, pdf.numPages);
    if (nextPage === page && annotationId === null) return;
    if (!await canDiscardDraft()) { setPageInput(String(page)); return; }
    setPage(nextPage); setSelectedId(annotationId); clearDraft();
    if (!annotationId) viewportRef.current?.scrollTo({ top: 0, left: 0 });
  }
  // Default marker highlights the first result on the visible page without navigating or discarding drafts.
  const currentSearchMatches = search.matches.filter(match => match.page === page);
  const visibleSearchMatch = searchTarget?.term === search.term && searchTarget.match.page === page ? searchTarget.match : currentSearchMatches[0];
  const activeSearchIndex = visibleSearchMatch ? search.matches.findIndex(match => match.page === visibleSearchMatch.page && match.start === visibleSearchMatch.start && match.end === visibleSearchMatch.end) : -1;
  const activePageSearchIndex = visibleSearchMatch ? currentSearchMatches.findIndex(match => match.start === visibleSearchMatch.start && match.end === visibleSearchMatch.end) : -1;
  async function navigateSearch(direction: 1 | -1) {
    if (!pdf || !search.matches.length || mutationLock.current) return;
    let index: number;
    if (activeSearchIndex >= 0) index = (activeSearchIndex + direction + search.matches.length) % search.matches.length;
    else if (direction === 1) { index = search.matches.findIndex(match => match.page >= page); if (index < 0) index = 0; }
    else { index = search.matches.findLastIndex(match => match.page <= page); if (index < 0) index = search.matches.length - 1; }
    const match = search.matches[index];
    if (match.page !== page) {
      if (!await canDiscardDraft()) return;
      setPage(match.page); setPageInput(String(match.page)); setSelectedId(null); clearDraft();
      viewportRef.current?.scrollTo({ top: 0, left: 0 });
    }
    setSearchTarget(current => ({ match, term: search.term, nonce: (current?.nonce ?? 0) + 1 }));
  }
  async function jumpToOutline(item: OutlineItem) {
    if (!pdf || !item.dest || mutationLock.current) return;
    const document = pdf;
    try {
      const dest: unknown = typeof item.dest === 'string' ? await document.getDestination(item.dest) : item.dest;
      if (!Array.isArray(dest) || !dest.length) throw new Error('目录目标不可用');
      const ref: unknown = dest[0]; let index: number;
      if (typeof ref === 'number' && Number.isInteger(ref)) index = ref;
      else if (ref && typeof ref === 'object' && 'num' in ref && 'gen' in ref && typeof ref.num === 'number' && typeof ref.gen === 'number') index = await document.getPageIndex({ num: ref.num, gen: ref.gen });
      else throw new Error('目录目标不是有效页码');
      if (mounted.current) goToPage(index + 1);
    } catch (error) { if (mounted.current) setActionError('无法跳转目录：' + errorText(error)); }
  }
  function renderOutline(items: OutlineItem[], prefix = 'outline') {
    return <ul className="reader-outline-list">{items.map((item, index) => <li key={prefix + ':' + index}>
      <button type="button" disabled={!item.dest || mutationBusy} onClick={() => void jumpToOutline(item)} title={item.dest ? item.title : '此目录项没有页内目标'}>{item.title || '未命名章节'}</button>
      {item.items.length > 0 && renderOutline(item.items, prefix + ':' + index)}
    </li>)}</ul>;
  }

  async function saveAnnotation(kind: Annotation['kind']) {
    if (!selection || mutationLock.current || selection.page !== page) return;
    if (selection.rects.length > 500 || selection.quote.length > 100000) { setActionError('选区过长，请分段标注（最多 500 个文本片段）。'); return; }
    if (kind === 'comment' && !comment.trim()) { setActionError('请先填写评论，再保存。'); return; }
    if (kind === 'highlight' && !await canDiscardDraft()) return;
    mutationLock.current = true; setMutationBusy(true); setActionError('');
    const input = { paperId: paper.id, page: selection.page, kind, quote: selection.quote, comment: kind === 'comment' ? comment.trim() : '', color, rects: selection.rects };
    try {
      const saved = await apiRef.current.addAnnotation(input);
      if (mounted.current) {
        setLocalAnnotations(current => [...current.filter(item => item.id !== saved.id), saved]);
        clearDraft(); setSelectedId(saved.id); setMessage(kind === 'comment' ? '评论已保存到本地文献库。' : '高亮已保存到本地文献库。');
        window.getSelection()?.removeAllRanges();
      }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setActionError('标注已保存，列表刷新失败：' + errorText(error)); }
    } catch (error) { if (mounted.current) setActionError('标注未保存：' + errorText(error)); }
    finally { mutationLock.current = false; if (mounted.current) setMutationBusy(false); }
  }
  async function deleteAnnotation(annotation: Annotation) {
    if (mutationLock.current) return;
    mutationLock.current = true; setMutationBusy(true); setActionError('');
    try {
      await apiRef.current.deleteAnnotation(annotation.id);
      if (mounted.current) { setLocalAnnotations(current => current.filter(item => item.id !== annotation.id)); setSelectedId(current => current === annotation.id ? null : current); setMessage('标注已删除。'); }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setActionError('标注已删除，列表刷新失败：' + errorText(error)); }
    } catch (error) { if (mounted.current) setActionError('删除失败：' + errorText(error)); }
    finally { mutationLock.current = false; if (mounted.current) setMutationBusy(false); }
  }
  async function handleKeyboard(event: KeyboardEvent<HTMLElement>) {
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, button, a, [role="separator"], [contenteditable="true"]')) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowRight' || event.key === 'PageDown') { event.preventDefault(); goToPage(page + 1); }
    else if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); goToPage(page - 1); }
    else if (event.key === 'Home') { event.preventDefault(); goToPage(1); }
    else if (event.key === 'End') { event.preventDefault(); goToPage(count); }
    else if (event.key === 'Escape' && await canDiscardDraft()) { clearDraft(); window.getSelection()?.removeAllRanges(); }
  }
  function updateNoteDraft(draft: NoteDraft) { noteDraftRef.current = draft; setNoteDraft(draft); }
  async function canReplaceNoteDraft() {
    if (mutationLock.current) return false;
    return !hasNoteDraftChanges(noteDraftRef.current) || await confirmAction({ title: '放弃未保存的笔记？', message: '当前笔记的修改还没有保存。', confirmLabel: '放弃修改', danger: true });
  }
  async function editNote(note?: Note) {
    if (!await canReplaceNoteDraft()) return;
    updateNoteDraft(createNoteDraft(note)); setNoteError(''); setNoteMessage('');
  }
  async function saveNote() {
    if (mutationLock.current || !canSaveNoteDraft(noteDraftRef.current)) return;
    const draft = noteDraftRef.current;
    mutationLock.current = true; setMutationBusy(true); setNoteBusy(true); setNoteError(''); setNoteMessage('');
    try {
      const saved = await apiRef.current.saveNote(paper.id, draft.text.trim(), draft.noteId ?? undefined);
      if (mounted.current) {
        setLocalNotes(current => [...current.filter(note => note.id !== saved.id), saved]);
        updateNoteDraft(createNoteDraft(saved)); setNoteMessage('笔记已保存到本地文献库。');
      }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setNoteError('笔记已保存，列表刷新失败：' + errorText(error)); }
    } catch (error) { if (mounted.current) setNoteError('笔记未保存：' + errorText(error)); }
    finally { mutationLock.current = false; if (mounted.current) { setMutationBusy(false); setNoteBusy(false); } }
  }
  async function deleteNote(note: Note) {
    if (mutationLock.current) return;
    if (noteDraftRef.current.noteId === note.id && !await canReplaceNoteDraft()) return;
    if (!await confirmAction({ title: '删除笔记？', message: '这条笔记将被删除，无法恢复。', confirmLabel: '删除笔记', danger: true })) return;
    mutationLock.current = true; setMutationBusy(true); setNoteBusy(true); setNoteError(''); setNoteMessage('');
    try {
      await apiRef.current.deleteNote(note.id);
      if (mounted.current) {
        setLocalNotes(current => current.filter(item => item.id !== note.id));
        if (noteDraftRef.current.noteId === note.id) updateNoteDraft(createNoteDraft());
        setNoteMessage('笔记已删除。');
      }
      try { await changedRef.current(); } catch (error) { if (mounted.current) setNoteError('笔记已删除，列表刷新失败：' + errorText(error)); }
    } catch (error) { if (mounted.current) setNoteError('删除笔记失败：' + errorText(error)); }
    finally { mutationLock.current = false; if (mounted.current) { setMutationBusy(false); setNoteBusy(false); } }
  }
  function closeRightPanel() {
    if (mutationLock.current) return;
    setRightPanel(null);
    (rightPanel === 'notes' ? notesToggleRef : annotationToggleRef).current?.focus();
  }
  function toggleRightPanel(panel: 'annotations' | 'notes') {
    if (mutationLock.current) return;
    if (rightPanel === panel) closeRightPanel(); else setRightPanel(panel);
  }
  async function closeReader() {
    if (mutationLock.current) return;
    const unsaved = unsavedReaderContent(commentRef.current, noteDraftRef.current);
    if (unsaved.length && !await confirmAction({ title: '返回文献库？', message: '未保存的' + unsaved.join('和') + '将被放弃。', confirmLabel: '放弃并返回', danger: true })) return;
    mutationLock.current = true; setMutationBusy(true);
    try {
      await positionQueue.current;
      try { await changedRef.current(); } catch { /* Closing remains available if snapshot refresh fails. */ }
      if (mounted.current) onClose();
    } finally { mutationLock.current = false; if (mounted.current) setMutationBusy(false); }
  }

  return <section className="qidu-reader" aria-label={'阅读文献：' + paper.title} onKeyDown={handleKeyboard}>
    <style>{scopedViewerCss}</style>
    <header className="reader-header">
      <button type="button" disabled={mutationBusy} aria-label="返回文献库" onClick={() => void closeReader()} className="reader-back">返回文献库</button>
      <div className="reader-heading"><h2 title={paper.title}>{paper.title}</h2><p className="reader-sr-only">{paper.authors || paper.filename}</p></div>
    <div className="reader-toolbar" role="toolbar" aria-label="阅读工具">
      <div className="reader-navigation"><button type="button" disabled={mutationBusy || !pdf || page <= 1} aria-label="上一页" onClick={() => goToPage(page - 1)}>上一页</button>
        <form onSubmit={event => { event.preventDefault(); const next = Number(pageInput); if (Number.isInteger(next) && next >= 1 && next <= count) goToPage(next); else { setPageInput(String(page)); setActionError('请输入 1 到 ' + count + ' 之间的整数页码。'); } }}>
          <label htmlFor="reader-page-number">页码</label><input id="reader-page-number" type="number" min={1} max={count} value={pageInput} disabled={mutationBusy || !pdf} onChange={event => setPageInput(event.target.value)} aria-label="页码，输入后按回车跳转" /><span> / {count}</span>
        </form><button type="button" disabled={mutationBusy || !pdf || page >= count} aria-label="下一页" onClick={() => goToPage(page + 1)}>下一页</button></div>
      <div className="reader-zoom"><button type="button" disabled={mutationBusy || !pdf || renderedScale <= 0.1} aria-label="缩小" onClick={() => { if (mutationLock.current) return; setZoom(Math.max(0.1, renderedScale / 1.2)); }}>−</button>
        <label htmlFor="reader-zoom-select" className="reader-sr-only">缩放模式</label><select id="reader-zoom-select" disabled={mutationBusy || !pdf} value={typeof zoom === 'number' ? 'custom' : zoom} onChange={event => { if (mutationLock.current) return; const value = event.target.value; setZoom(value === 'width' || value === 'page' ? value : Number(value)); }}>
          <option value="width">适合宽度</option><option value="page">适合整页</option>{typeof zoom === 'number' && <option value="custom">{Math.round(zoom * 100)}%</option>}
          {[0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map(value => <option key={value} value={value}>{value * 100}%</option>)}</select>
        <button type="button" disabled={mutationBusy || !pdf || renderedScale >= 4} aria-label="放大" onClick={() => { if (mutationLock.current) return; setZoom(Math.min(4, renderedScale * 1.2)); }}>＋</button></div>
      <div className="reader-view-toggles">
        <button ref={searchToggleRef} type="button" aria-label="文内搜索" title="文内搜索（Ctrl+F）" aria-expanded={showSearch} aria-controls="reader-search" onClick={() => { setShowSearch(value => !value); if (showSearch) searchToggleRef.current?.focus(); }}>搜索</button>
        <button ref={outlineToggleRef} type="button" aria-label="文献目录" aria-expanded={showOutline} aria-controls="reader-outline" onClick={() => setShowOutline(value => !value)}>目录</button>
        <button ref={annotationToggleRef} type="button" disabled={mutationBusy} aria-label="阅读批注" aria-expanded={rightPanel === 'annotations'} aria-controls="reader-annotations" onClick={() => toggleRightPanel('annotations')}>批注 <span className="reader-count">{paperAnnotations.length}</span></button>
        <button ref={notesToggleRef} type="button" disabled={mutationBusy} aria-label="阅读笔记" aria-expanded={rightPanel === 'notes'} aria-controls="reader-notes" onClick={() => toggleRightPanel('notes')}>笔记{hasNoteDraftChanges(noteDraft) && <span className="reader-draft-dot" title="笔记有未保存修改" aria-label="有未保存修改" />}</button>
      </div>
    </div>
    </header>
    {showSearch && <form id="reader-search" className="reader-search" role="search" aria-label="PDF 内搜索" onSubmit={event => { event.preventDefault(); navigateSearch(1); }}>
      <label htmlFor="reader-search-query">PDF 内搜索</label>
      <input ref={searchInputRef} id="reader-search-query" type="search" aria-label="PDF内搜索" aria-describedby="reader-search-status" value={search.query} maxLength={1000} disabled={!pdf} placeholder="搜索中文或英文 · Ctrl+F" onChange={event => { search.setQuery(event.target.value); setSearchTarget(null); }} onKeyDown={event => {
        if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); navigateSearch(-1); }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setShowSearch(false); searchToggleRef.current?.focus(); }
      }} />
      <button type="button" aria-label="搜索上一处" disabled={mutationBusy || !search.matches.length} onClick={() => navigateSearch(-1)}>上一处</button>
      <button type="submit" aria-label="搜索下一处" disabled={mutationBusy || !search.matches.length}>下一处</button>
      <button type="button" aria-label="清除PDF搜索" disabled={!search.query} onClick={() => { search.setQuery(''); setSearchTarget(null); searchInputRef.current?.focus(); }}>清除</button>
      <span id="reader-search-status" role="status" aria-live="polite" aria-atomic="true">
        {search.state === 'error' ? '文本搜索不可用：' + search.error : search.state === 'loading' ? '正在读取文本 ' + search.progress + ' / ' + count + ' 页…' : !search.term ? '仅搜索可提取文本；扫描页不提供 OCR。' : search.matches.length ? (activeSearchIndex >= 0 ? '第 ' + (activeSearchIndex + 1) + ' / ' : '共 ') + search.matches.length + (search.matches.length >= MAX_SEARCH_MATCHES ? ' 处（仅显示前 5,000 处，请缩小查询）' : ' 处') : search.state === 'ready' && !search.hasText ? '没有匹配结果：此 PDF 无可提取文本，扫描页不提供 OCR。' : '没有匹配结果；尝试更短的词句。'}
      </span>
      <button type="button" aria-label="关闭文内搜索" onClick={() => { setShowSearch(false); searchToggleRef.current?.focus(); }}>关闭</button>
    </form>}
    {actionError && <div className="reader-alert" role="alert">{actionError}<button type="button" aria-label="关闭错误提示" onClick={() => setActionError('')}>关闭</button></div>}
    <div className="reader-body">
      {showOutline && <div className="reader-outline-shell" style={{ width: outlineWidth.width }}><aside id="reader-outline" className="reader-outline" aria-label="PDF 目录"><div className="reader-panel-heading"><h3>文献目录</h3><button type="button" aria-label="切换阅读目录宽度" onClick={() => outlineWidth.save(outlineWidth.width < 300 ? outlineWidth.max : 220)}>宽度</button><button type="button" aria-label="关闭文献目录" onClick={() => { setShowOutline(false); outlineToggleRef.current?.focus(); }}>关闭</button></div>
        {outlineState === 'loading' && <p className="reader-muted">正在读取目录…</p>}{outlineState === 'error' && <p className="reader-muted">目录无法读取，可通过页码浏览。</p>}
        {outlineState === 'ready' && (outline.length ? renderOutline(outline) : <p className="reader-muted">此文献没有内嵌目录。使用页码或方向键浏览。</p>)}
      </aside><ResizeHandle label="调整阅读目录宽度" controls="reader-outline" side="left" width={outlineWidth.width} min={outlineWidth.min} max={outlineWidth.max} threshold={100} onResize={outlineWidth.save} onCollapse={() => { setShowOutline(false); outlineToggleRef.current?.focus(); }} disabled={mutationBusy} /></div>}
      <div className="reader-viewport" ref={viewportRef} tabIndex={0} aria-label="PDF 阅读区域；左右方向键翻页，Home 和 End 跳转首尾页">
        {loadState === 'loading' && <div className="reader-placeholder" role="status"><h3>正在打开文献…</h3><p>原始 PDF 保持不变，标注保存在本地文献库。</p></div>}
        {loadState === 'error' && <div className="reader-placeholder reader-error" role="alert"><h3>无法打开这份 PDF</h3><p>{loadError}</p><p>请检查原文是否完整；加密文献需先提供未加密的阅读副本。</p></div>}
        {pdf && <PdfPage document={pdf} page={page} zoom={zoom} available={available} annotations={pageAnnotations} selectedId={selectedId} searchMatches={currentSearchMatches} activeSearchIndex={activePageSearchIndex} searchNavigationNonce={searchTarget?.term === search.term && searchTarget.match.page === page ? searchTarget.nonce : 0} onSelection={captureSelection} onRendered={onRendered} />}
      </div>
      <div className="reader-notes-shell" hidden={rightPanel === null} style={{ width: notesWidth.width }}><ResizeHandle label="调整阅读面板宽度" controls="reader-right-panel" side="right" width={notesWidth.width} min={notesWidth.min} max={notesWidth.max} threshold={140} onResize={notesWidth.save} onCollapse={closeRightPanel} disabled={mutationBusy} />
      <aside id="reader-right-panel" className="reader-side-panel" aria-label="阅读面板">
        <div className="reader-panel-tabs" role="group" aria-label="阅读面板视图"><button type="button" disabled={mutationBusy} aria-pressed={rightPanel === 'annotations'} onClick={() => setRightPanel('annotations')}>批注</button><button type="button" disabled={mutationBusy} aria-pressed={rightPanel === 'notes'} onClick={() => setRightPanel('notes')}>论文笔记</button><button type="button" aria-label="切换阅读面板宽度" onClick={() => notesWidth.save(notesWidth.width < 420 ? notesWidth.max : 320)}>宽度</button><button type="button" disabled={mutationBusy} className="reader-panel-close" aria-label="关闭阅读面板" onClick={closeRightPanel}>关闭</button></div>
        <div id="reader-annotations" className="reader-annotations" hidden={rightPanel !== 'annotations'} aria-label="文献标注"><h3>阅读批注</h3>
        <p className="reader-muted">选中正文后高亮，或留下评论。标注随文献保存，按页码和坐标定位。</p>
        {selection && <form className="reader-selection" onSubmit={event => { event.preventDefault(); void saveAnnotation('comment'); }}>
          <h4>第 {selection.page} 页的选区</h4><blockquote>{selection.quote}</blockquote>
          <label htmlFor="reader-color">标注颜色</label><select id="reader-color" disabled={mutationBusy} value={color} onChange={event => { if (!mutationLock.current) setColor(event.target.value as Annotation['color']); }}>{Object.entries(colorLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <label htmlFor="reader-comment">评论</label><textarea id="reader-comment" disabled={mutationBusy} value={comment} maxLength={1000000} onChange={event => { if (mutationLock.current) return; commentRef.current = event.target.value; setComment(event.target.value); }} placeholder="记录你的理解、疑问或待验证之处" rows={4} />
          <div className="reader-selection-actions"><button type="button" disabled={mutationBusy} onClick={() => void saveAnnotation('highlight')}>保存高亮</button><button type="submit" disabled={mutationBusy || !comment.trim()}>保存评论</button><button type="button" disabled={mutationBusy} onClick={async () => { if (await canDiscardDraft()) { clearDraft(); window.getSelection()?.removeAllRanges(); } }}>取消</button></div>
        </form>}
        <p className="reader-feedback" role="status">{mutationBusy ? '正在保存…' : message}</p>
        {paperAnnotations.length === 0 ? <p className="reader-muted">尚无标注。把值得回看的句子留在这里。</p> : <ol className="reader-annotation-list">
          {[...paperAnnotations].sort((a, b) => a.page - b.page || a.createdAt.localeCompare(b.createdAt)).map(annotation => <li key={annotation.id} className={selectedId === annotation.id ? 'is-selected' : ''}>
            <div className="reader-annotation-meta"><span className={'reader-color-dot reader-mark-' + annotation.color} aria-hidden="true" /><span>第 {annotation.page} 页 · {annotation.kind === 'comment' ? '评论' : '高亮'}</span></div>
            <blockquote>{annotation.quote}</blockquote>{annotation.comment && <p className="reader-comment-text">{annotation.comment}</p>}
            <div className="reader-annotation-actions"><button type="button" disabled={mutationBusy || !pdf || annotation.page > count} onClick={() => goToPage(annotation.page, annotation.id)} aria-label={'跳转第 ' + annotation.page + ' 页标注：' + annotation.quote.slice(0, 30)}>跳转原文</button><button type="button" disabled={mutationBusy} onClick={() => void deleteAnnotation(annotation)} aria-label={'删除第 ' + annotation.page + ' 页标注：' + annotation.quote.slice(0, 30)}>删除</button></div>
          </li>)}
        </ol>}
        </div>
        <div id="reader-notes" className="reader-notes" hidden={rightPanel !== 'notes'}>
          <ReaderNotes notes={localNotes.filter(note => note.paperId === paper.id)} draft={noteDraft} busy={noteBusy} blocked={mutationBusy} message={noteMessage} error={noteError}
            onText={text => { if (mutationLock.current) return; updateNoteDraft({ ...noteDraftRef.current, text }); setNoteMessage(''); }} onSave={() => void saveNote()} onEdit={editNote} onDelete={note => void deleteNote(note)} onNew={() => editNote()} onCancel={() => editNote()} />
        </div>
      </aside></div>
    </div>
    <footer className="reader-footer"><span>第 {page} / {count} 页</span><span>左右方向键翻页 · 选中文字做标注</span><span className="reader-position" role="status">{positionState === 'saving' ? '正在保存位置…' : positionState === 'error' ? '位置未保存' : '位置已保存'}</span><span>{Math.round(renderedScale * 100)}%</span></footer>
  </section>;
}
