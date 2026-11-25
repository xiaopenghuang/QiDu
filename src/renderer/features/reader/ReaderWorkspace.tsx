import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent } from 'react';
import type { Annotation, Collection, Note, Paper, QiduAPI } from '../../../shared/contracts';
import ReaderLibraryPanel from './ReaderLibraryPanel';
import { ReaderIcon } from './ReaderIcons';
import { useConfirm } from '../library/ConfirmDialog';
import { createFocusHandoff, type FocusHandoff } from '../library/library-a11y';
import PdfReader, { type ReaderSessionHandle, type ReaderSessionState } from './PdfReader';
import { closeReaderTab, MAX_READER_TABS, openReaderTab, readerSessionKey, readerTabKeyTarget, type ReaderTabsState } from './reader-tabs';
import { saveSavedReaderTabs } from './reader-preferences';
import './reader-tabs.css';

export interface ReaderWorkspaceHandle {
  requestReset(): Promise<boolean>;
  requestClose(paperIds: string[]): Promise<boolean>;
  restoreTabs(paperIds: string[], activeId?: string | null): Promise<boolean>;
}
export interface ReaderWorkspaceProps {
  papers: Paper[]; collections?: Collection[]; annotations: Annotation[]; notes: Note[]; api: QiduAPI;
  onChanged(): Promise<void>; visible: boolean;
  request?: { paperId: string; nonce: number; page?: number; search?: string; agentSessionId?: string; openBilingual?: boolean };
  epoch: number; onReturn(focus?: FocusHandoff): void; onSearchAcademic?(query: string): void; onOpenSettings?(): void; onBusyChange?(busy: boolean): void; onTabsChange?(count: number): void;
}
interface ReaderTab {
  paperId: string; sha256: string; paper: Paper;
  navigation?: { page: number; nonce: number }; search?: string; searchNonce?: number;
  agentSession?: { sessionId: string; nonce: number };
  bilingualHandoff?: { nonce: number };
}

/** Keep this component mounted: hiding the workspace is a non-destructive return. */
const ReaderWorkspace = forwardRef<ReaderWorkspaceHandle, ReaderWorkspaceProps>(function ReaderWorkspace(
  { papers, collections = [], annotations, notes, api, onChanged, visible, request, epoch, onReturn, onSearchAcademic, onOpenSettings, onBusyChange, onTabsChange }, ref,
) {
  const confirmAction = useConfirm();
  const [state, setState] = useState<ReaderTabsState<ReaderTab>>({ tabs: [], activeId: null });
  const stateRef = useRef(state); stateRef.current = state;
  const handles = useRef(new Map<string, ReaderSessionHandle>());
  const sessionStates = useRef(new Map<string, ReaderSessionState>());
  const [, refreshStatus] = useState(0);
  const [operationBusy, setOperationBusy] = useState(false);
  const operationLock = useRef(false);
  const busyListener = useRef(onBusyChange); busyListener.current = onBusyChange;
  const [notice, setNotice] = useState('');
  const [limitReached, setLimitReached] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const libraryToggle = useRef<HTMLButtonElement>(null);
  const libraryArea = useRef<HTMLDivElement>(null);
  const papersRef = useRef(papers); papersRef.current = papers;
  const closeLibrary = (focus = true) => { setLibraryOpen(false); if (focus) libraryToggle.current?.focus(); };
  useEffect(() => { if (!visible) setLibraryOpen(false); }, [visible]);
  const lastRequest = useRef<number | undefined>(undefined);
  const lastEpoch = useRef(epoch);
  const tabsListener = useRef(onTabsChange); tabsListener.current = onTabsChange;
  const tabButtons = useRef(new Map<string, HTMLButtonElement>());
  const visibleRef = useRef(visible); visibleRef.current = visible;
  const isBusy = () => operationLock.current || [...handles.current.values()].some(handle => handle.isBusy());
  const announceBusy = () => busyListener.current?.(isBusy());
  const setOperation = (busy: boolean) => { operationLock.current = busy; setOperationBusy(busy); announceBusy(); };
  const commit = (next: ReaderTabsState<ReaderTab>) => { stateRef.current = next; setState(next); };
  const forget = (tabs: ReaderTab[]) => {
    for (const tab of tabs) { const key = readerSessionKey(tab); handles.current.delete(key); sessionStates.current.delete(key); }
  };
  const reportState = (key: string, next: ReaderSessionState) => {
    sessionStates.current.set(key, next); refreshStatus(value => value + 1); announceBusy();
  };
  const focusTab = (id: string | null) => {
    if (!id) return;
    requestAnimationFrame(() => {
      if (!visibleRef.current) return;
      const button = tabButtons.current.get(id);
      button?.focus({ preventScroll: true }); button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  };

  async function closeTargets(paperIds: string[], reset = false): Promise<boolean> {
    if (isBusy()) return false;
    const targets = stateRef.current.tabs.filter(tab => paperIds.includes(tab.paperId));
    if (!targets.length) return true;
    setOperation(true);
    try {
      const dirty = targets.filter(tab => (handles.current.get(readerSessionKey(tab))?.unsavedContent().length ?? 0) > 0);
      if (dirty.length && !await confirmAction({
        title: reset ? '关闭全部阅读标签？' : '关闭阅读标签？',
        message: dirty.map(tab => '「' + tab.paper.title + '」的' + (handles.current.get(readerSessionKey(tab))?.unsavedContent().join('和') ?? '草稿')).join('、') + '尚未保存，关闭后将被放弃。',
        confirmLabel: '放弃并关闭', danger: true,
      })) return false;
      try { await Promise.all(targets.map(tab => handles.current.get(readerSessionKey(tab))?.flushPosition())); } catch {
        setNotice('阅读位置保存失败，阅读标签与草稿已保留。请重试关闭。');
        return false;
      }
      try { await onChanged(); } catch {
        setNotice('阅读位置已保存，但文献库刷新失败。标签与草稿已保留，请重试关闭。');
        return false;
      }
      let next = stateRef.current;
      for (const tab of targets) next = closeReaderTab(next, tab.paperId);
      forget(targets); commit(next); setLimitReached(false); setNotice('');
      return true;
    } finally { setOperation(false); }
  }
  useImperativeHandle(ref, () => ({
    requestReset: () => closeTargets(stateRef.current.tabs.map(tab => tab.paperId), true),
    requestClose: paperIds => closeTargets(paperIds),
    restoreTabs: async (paperIds, activeId) => {
      if (isBusy()) return false;
      const validIds = paperIds.filter(id => papersRef.current.some(p => p.id === id)).slice(0, MAX_READER_TABS);
      if (!validIds.length) return false;
      let openedAny = false;
      for (const id of validIds) {
        const ok = await openDocument(id);
        if (ok) openedAny = true;
      }
      if (openedAny && activeId && stateRef.current.tabs.some(t => t.paperId === activeId)) {
        commit({ ...stateRef.current, activeId });
      }
      return openedAny;
    },
  }));

  useEffect(() => { announceBusy(); return () => busyListener.current?.(false); }, []);
  useEffect(() => {
    tabsListener.current?.(state.tabs.length);
    if (state.tabs.length > 0) {
      saveSavedReaderTabs(state.tabs.map(tab => tab.paperId), state.activeId);
    }
  }, [state.tabs, state.activeId]);
  useEffect(() => {
    if (epoch === lastEpoch.current || isBusy()) return;
    lastEpoch.current = epoch;
    // A caller should guard first. This fallback also protects accidental epoch changes.
    void closeTargets(stateRef.current.tabs.map(tab => tab.paperId), true);
  }, [epoch, operationBusy]);

  const sessionBusy = [...sessionStates.current.values()].some(status => status.busy);
  const busy = operationBusy || sessionBusy;
  async function openDocument(paperId: string, target?: ReaderWorkspaceProps['request']): Promise<boolean> {
    if (isBusy()) return false;
    const paper = papersRef.current.find(item => item.id === paperId);
    if (!paper) { setNotice('这份文献已不在文献库中。'); return false; }
    const existing = stateRef.current.tabs.find(tab => tab.paperId === paper.id);
    if (existing && existing.sha256 !== paper.sha256) {
      try { if (!await closeTargets([paper.id])) return false; } catch {
        setNotice('暂时无法切换原文，阅读标签与草稿已保留。请重试。'); return false;
      }
      if (!papersRef.current.some(item => item.id === paper.id && item.sha256 === paper.sha256) || isBusy()) return false;
    }
    const tab: ReaderTab = { paperId: paper.id, sha256: paper.sha256, paper,
      navigation: target?.page === undefined ? undefined : { page: target.page, nonce: target.nonce }, search: target?.search,
      agentSession: target?.agentSessionId ? { sessionId: target.agentSessionId, nonce: target.nonce } : undefined,
      bilingualHandoff: target?.openBilingual ? { nonce: target.nonce } : undefined };
    const result = openReaderTab(stateRef.current, tab);
    if (result.limitReached) { setLimitReached(true); setNotice('最多同时打开 ' + MAX_READER_TABS + ' 份文献。请先关闭一个标签。'); return false; }
    // Opening from the drawer must retain existing page, search and draft state.
    const next = { ...result.state, tabs: result.state.tabs.map(item => item.paperId !== paper.id ? item : {
      ...item, navigation: tab.navigation ?? item.navigation, search: target?.search ?? item.search,
      searchNonce: target?.search === undefined ? item.searchNonce : target.nonce,
      agentSession: tab.agentSession ?? item.agentSession,
      bilingualHandoff: tab.bilingualHandoff ?? item.bilingualHandoff,
    }) };
    commit(next); setLimitReached(false); setNotice(''); return true;
  }
  useEffect(() => {
    if (!request || request.nonce === lastRequest.current || isBusy()) return;
    lastRequest.current = request.nonce;
    setLibraryOpen(false); void openDocument(request.paperId, request);
  }, [request?.nonce, papers, busy]);

  useEffect(() => {
    if (isBusy()) return;
    // Never bind an old draft to a replacement PDF with the same paper id.
    const invalid = stateRef.current.tabs.filter(tab => !papers.some(paper => paper.id === tab.paperId && paper.sha256 === tab.sha256));
    const clean = invalid.filter(tab => !(handles.current.get(readerSessionKey(tab))?.unsavedContent().length));
    if (clean.length) {
      let next = stateRef.current;
      for (const tab of clean) next = closeReaderTab(next, tab.paperId);
      forget(clean); commit(next);
    }
    if (invalid.length > clean.length) setNotice('原文已更新或文献已移除；旧草稿已保留。请复制草稿，或关闭此标签后打开新原文。');
  }, [papers, busy]);

  async function returnToLibrary() {
    if (isBusy()) return;
    const focus = createFocusHandoff(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    let returned = false;
    setOperation(true);
    try {
      try { await Promise.all([...handles.current.values()].map(handle => handle.flushPosition())); } catch {
        setNotice('阅读位置保存失败，阅读标签与草稿已保留。请重试返回。');
        return;
      }
      try { await onChanged(); } catch {
        setNotice('文献库刷新失败，阅读标签与草稿已保留。请重试返回。');
        return;
      }
      setNotice(''); onReturn(focus); returned = true;
    } finally { setOperation(false); if (!returned) focus.cancel(); }
  }
  function activate(paperId: string, focus = false) {
    if (isBusy()) return;
    commit({ ...stateRef.current, activeId: paperId });
    if (focus) focusTab(paperId);
  }
  function tabKeyboard(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = readerTabKeyTarget(event.key, index, state.tabs.length);
    if (target === null) return;
    event.preventDefault(); activate(state.tabs[target].paperId, true);
  }
  async function closeTab(paperId: string) {
    const focus = createFocusHandoff(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    let returned = false;
    try {
      if (!await closeTargets([paperId])) return;
      if (!stateRef.current.tabs.length) { saveSavedReaderTabs([], null); onReturn(focus); returned = true; } else focusTab(stateRef.current.activeId);
    } finally { if (!returned) focus.cancel(); }
  }

  async function searchAcademicFromReader(query: string) {
    const trimmed = query.trim();
    if (!trimmed || !onSearchAcademic || isBusy()) return;
    setOperation(true);
    try {
      try { await Promise.all([...handles.current.values()].map(handle => handle.flushPosition())); } catch {
        setNotice('阅读位置保存失败，阅读标签与草稿已保留。');
        return;
      }
      try { await onChanged(); } catch { /* allow navigation even if snapshot refresh fails */ }
      setNotice('');
      onSearchAcademic(trimmed);
    } finally { setOperation(false); }
  }

  return <section className="reader-workspace" data-reader-workspace hidden={!visible} inert={!visible} aria-label="文献阅读工作区" aria-busy={busy}>
    <div className="reader-workspace-bar">
      <button type="button" className="reader-home-tab" aria-label="首页（文献库）" title="返回文献库首页（保留已打开标签）" disabled={busy} onClick={() => void returnToLibrary()}>
        <ReaderIcon name="home" size={14} /><span>首页</span>
      </button>
      <div className="reader-document-tabs" role="tablist" aria-label="已打开的文献" aria-orientation="horizontal">
        {state.tabs.map((tab, index) => {
          const selected = state.activeId === tab.paperId; const key = readerSessionKey(tab);
          const paper = papers.find(item => item.id === tab.paperId && item.sha256 === tab.sha256) ?? tab.paper;
          const dirty = sessionStates.current.get(key)?.dirty;
          const tabId = 'reader-document-tab-' + encodeURIComponent(tab.paperId);
          return <div className={'reader-document-tab-shell' + (selected ? ' is-active' : '')} key={key} role="presentation">
            <button type="button" role="tab" id={tabId} data-reader-tab data-paper-id={tab.paperId}
              ref={element => { if (element) tabButtons.current.set(tab.paperId, element); else tabButtons.current.delete(tab.paperId); }}
              aria-selected={selected} aria-controls={tabId + '-panel'} tabIndex={selected ? 0 : -1} disabled={busy}
              title={paper.title + (dirty ? ' · 有未保存草稿' : '')} onClick={() => activate(tab.paperId)} onKeyDown={event => tabKeyboard(event, index)}>
              <span className="reader-document-title">{paper.title}</span>{dirty && <span className="reader-document-dirty" aria-label="有未保存草稿">●</span>}
            </button>
            <button type="button" className="reader-document-close" data-reader-tab-close data-paper-id={tab.paperId} disabled={busy}
              title={'关闭：' + paper.title} aria-label={'关闭：' + paper.title} onClick={() => void closeTab(tab.paperId)}>×</button>
          </div>;
        })}
        <button type="button" ref={libraryToggle} className="reader-library-toggle" data-reader-library-toggle
          title={libraryOpen ? '关闭文献列表' : '打开更多文献'} aria-label={libraryOpen ? '关闭文献列表' : '打开文献'} aria-expanded={libraryOpen} aria-controls="reader-library-panel" disabled={busy}
          onClick={() => setLibraryOpen(value => !value)} onBlur={event => {
            if (event.relatedTarget instanceof Node && !libraryArea.current?.contains(event.relatedTarget)) closeLibrary(false);
          }}><ReaderIcon name="plus" size={14} /></button>
      </div>
      <span className={'reader-document-count' + (state.tabs.length <= 1 ? ' is-single' : '')} aria-label={'已打开 ' + state.tabs.length + ' 份文献，上限 ' + MAX_READER_TABS}>{state.tabs.length} / {MAX_READER_TABS}</span>
    </div>
    <p className={'reader-workspace-notice' + (!notice ? ' is-empty' : '')} data-reader-tab-limit={limitReached || undefined} role="status" aria-live="polite">{notice}</p>
    <div className="reader-workspace-body">
      {libraryOpen && <button type="button" className="reader-library-backdrop" tabIndex={-1} aria-label="关闭文献列表背景" onClick={() => closeLibrary()} />}
      <div ref={libraryArea} className="reader-library-container" hidden={!libraryOpen} onBlurCapture={event => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && !libraryToggle.current?.contains(event.relatedTarget)) closeLibrary(false);
      }}>
        <ReaderLibraryPanel open={libraryOpen} papers={papers} collections={collections} currentId={state.activeId}
          openIds={state.tabs.map(tab => tab.paperId)} busy={busy} message={notice}
          onClose={() => closeLibrary()} onOpen={paperId => { void openDocument(paperId).then(opened => { if (opened) { closeLibrary(false); focusTab(paperId); } }); }} />
      </div>
      <div className="reader-workspace-panels" inert={libraryOpen}>
      {state.tabs.map(tab => {
        const key = readerSessionKey(tab); const selected = state.activeId === tab.paperId;
        const active = visible && selected;
        const currentPaper = papers.find(paper => paper.id === tab.paperId && paper.sha256 === tab.sha256);
        const panelId = 'reader-document-tab-' + encodeURIComponent(tab.paperId);
        return <div key={key} id={panelId + '-panel'} className="reader-document-panel" role="tabpanel" aria-labelledby={panelId}
          data-reader-panel data-paper-id={tab.paperId} data-reader-active={active ? 'true' : 'false'} hidden={!selected} inert={!active}>
          {!currentPaper && <p className="reader-workspace-stale" role="alert">此阅读会话的原文已更新或移除。草稿保留供复制，保存已停用。</p>}
          <PdfReader paper={currentPaper ?? tab.paper} annotations={annotations} notes={notes} api={api} onChanged={onChanged}
            onClose={() => void returnToLibrary()} onSearchAcademic={onSearchAcademic ? query => void searchAcademicFromReader(query) : undefined}
            onOpenSettings={onOpenSettings ? () => { void returnToLibrary().then(() => onOpenSettings()); } : undefined}
            active={active} sessionAvailable={Boolean(currentPaper)} retainOnReturn idPrefix={panelId}
            workspaceBlocked={operationBusy} jumpToPage={tab.navigation} initialSearch={tab.search} searchNonce={tab.searchNonce}
            handoffAgentSession={tab.agentSession}
            handoffBilingual={tab.bilingualHandoff}
            onOpenOtherPaper={(otherPaperId, targetPage, sessionId, openBilingual) => {
              void openDocument(otherPaperId, { paperId: otherPaperId, page: targetPage, nonce: Date.now(), ...(sessionId ? { agentSessionId: sessionId } : {}), ...(openBilingual ? { openBilingual: true } : {}) });
            }}
            sessionRef={handle => { if (handle) handles.current.set(key, handle); else handles.current.delete(key); }}
            onSessionStateChange={next => reportState(key, next)} />
        </div>;
      })}
      {!state.tabs.length && <div className="reader-workspace-empty"><h2>开始阅读</h2><p>点击左上角“打开文献”，选择下一篇 PDF。</p><button type="button" disabled={busy} onClick={() => setLibraryOpen(true)}>选择文献</button></div>}
      </div>
    </div>
  </section>;
});
export default ReaderWorkspace;
