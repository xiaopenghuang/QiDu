import { useCallback, useEffect, useRef, useState } from 'react';
import type { Paper, QiduAPI } from '../../../shared/contracts';
import { academicSourceLabels, type AcademicSearchSource, type AcademicSearchPage, type AcademicSearchResult, type SavedReference } from '../../../shared/academic-search';
import { searchKeywords } from '../../../shared/search-keywords';
import { WebAcademicSearchPanel } from './WebAcademicSearchPanel';
import { AcademicResultCard } from './AcademicResultCard';
import { createFocusHandoff, nextTabIndex } from './library-a11y';

type SearchTab = 'search' | 'saved' | 'web';
type SearchMode = 'title' | 'keyword';
interface Props {
  api: QiduAPI; active: boolean; disabled: boolean; browserVisible?: boolean; papers: Paper[]; libraryEpoch: number;
  externalQuery?: { text: string; nonce: number };
  canApply(): boolean; onReturn(): void;
  onMutation<T>(work: () => Promise<T>): Promise<T>;
}
const tabs: { id: SearchTab; label: string }[] = [{ id: 'search', label: '文献检索' }, { id: 'saved', label: '已保存书目' }, { id: 'web', label: '网页搜索' }];
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : '操作未完成，请稍后重试。';

export function AcademicSearchScene({ api, active, disabled, browserVisible = true, papers, libraryEpoch, externalQuery, canApply, onReturn, onMutation }: Props) {
  const [tab, setTab] = useState<SearchTab>('web');
  const [webQuery, setWebQuery] = useState<{ text: string; revision: number } | undefined>();
  const [query, setQuery] = useState('');
  const lastExternalNonce = useRef<number | undefined>(undefined);
  const [mode, setMode] = useState<SearchMode>('title');
  const [source, setSource] = useState<AcademicSearchSource>('openalex');
  const [page, setPage] = useState<AcademicSearchPage | null>(null);
  const [request, setRequest] = useState<{ query: string; page: number; mode: SearchMode; source: AcademicSearchSource } | null>(null);
  const [searchState, setSearchState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [searchError, setSearchError] = useState('');
  const [saved, setSaved] = useState<SavedReference[]>([]);
  const [savedState, setSavedState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [savedError, setSavedError] = useState('');
  const [action, setAction] = useState('');
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const sequence = useRef(0);
  const savedSequence = useRef(0);
  const mounted = useRef(true);
  const actionLock = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const context = useRef({ active, tab }); context.current = { active, tab };
  const loadSaved = useCallback(async () => {
    const token = ++savedSequence.current;
    setSavedState('loading'); setSavedError('');
    try {
      const references = await api.savedReferences();
      if (mounted.current && token === savedSequence.current) { setSaved(references); setSavedState('ready'); }
    } catch (cause) {
      if (mounted.current && token === savedSequence.current) { setSavedError(errorText(cause)); setSavedState('error'); }
    }
  }, [api]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; sequence.current++; savedSequence.current++; }; }, []);
  // Restore replaces local bibliography even while this scene stays mounted.
  // Invalidate earlier reads on revision changes so only the latest database view wins.
  useEffect(() => { void loadSaved(); return () => { savedSequence.current++; }; }, [active, libraryEpoch, loadSaved]);
  useEffect(() => {
    sequence.current++;
    setSearchState(current => current === 'loading' ? 'idle' : current);
    return () => { sequence.current++; };
  }, [active, tab]);
  useEffect(() => { if (active && context.current.tab === 'search') searchInput.current?.focus(); }, [active]);
  useEffect(() => {
    if (!externalQuery || externalQuery.nonce === lastExternalNonce.current) return;
    const trimmed = externalQuery.text.trim();
    if (!trimmed) return;
    lastExternalNonce.current = externalQuery.nonce;
    setTab('search');
    setMode(trimmed.split(/\s+/).length <= 4 ? 'keyword' : 'title');
    setQuery(trimmed);
    setPage(null); setRequest(null); setSearchError(''); setFeedback(null);
    requestAnimationFrame(() => searchInput.current?.focus());
  }, [externalQuery]);
  const changeMode = (nextMode: SearchMode) => {
    sequence.current++;
    setMode(nextMode); setPage(null); setRequest(null); setSearchState('idle'); setSearchError(''); setFeedback(null);
  };
  const resultMode = page?.mode ?? request?.mode ?? mode;
  const resultSource = page?.source ?? request?.source ?? source;
  const sourceLabel = academicSourceLabels[resultSource];
  const changeSource = (next: AcademicSearchSource) => {
    sequence.current++; setSource(next); setPage(null); setRequest(null); setSearchState('idle'); setSearchError(''); setFeedback(null);
  };
  const search = async (text: string, nextPage = 1, nextMode = mode, nextSource = source) => {
    const trimmed = text.trim();
    if (!active || tab !== 'search' || !trimmed) return;
    const token = ++sequence.current;
    const requestedPage = nextMode === 'title' ? 1 : nextPage;
    setRequest({ query: trimmed, page: requestedPage, mode: nextMode, source: nextSource }); setSearchState('loading'); setSearchError(''); setFeedback(null);
    try {
      const result = await api.searchAcademic({ query: trimmed, page: requestedPage, mode: nextMode, source: nextSource });
      if (mounted.current && token === sequence.current && context.current.active && context.current.tab === 'search') { setPage({ ...result, mode: result.mode ?? nextMode }); setSearchState('ready'); }
    } catch (cause) {
      if (mounted.current && token === sequence.current) { setSearchError(errorText(cause)); setSearchState('error'); }
    }
  };
  const perform = async (key: string, work: () => Promise<string>, mutation = true) => {
    if (disabled || actionLock.current || !active) return;
    actionLock.current = true; setAction(key); setFeedback(null);
    try {
      const text = mutation ? await onMutation(work) : await work();
      if (mounted.current) setFeedback({ text, error: false });
    } catch (cause) { if (mounted.current) setFeedback({ text: errorText(cause), error: true }); }
    finally { actionLock.current = false; if (mounted.current) setAction(''); }
  };
  const save = (result: AcademicSearchResult) => perform('save:' + result.id, async () => {
    const reference = await api.saveSearchResult(result.id, result.retrievedAt);
    savedSequence.current++;
    setSaved(current => [reference, ...current.filter(item => item.id !== reference.id && item.result.id !== reference.result.id)]);
    setSavedState('ready'); setSavedError('');
    return '书目已保存，可在“已保存书目”离线查看。尚未关联 PDF。';
  });
  const remove = (reference: SavedReference) => perform('remove:' + reference.id, async () => {
    await api.removeSavedReference(reference.id); savedSequence.current++;
    setSaved(current => current.filter(item => item.id !== reference.id));
    setSavedState('ready'); return '已移除保存的书目。关联的本地文献不受影响。';
  });
  const importPdf = (result: AcademicSearchResult) => perform('pdf:' + result.id, async () => {
    const imported = await api.importSearchResultPdf(result.id, result.retrievedAt);
    if (!imported) return '已取消选择 PDF，文献库未新增文献。';
    return imported.duplicate ? '该 PDF 已在文献库中；已确认对应的本地文献。' : 'PDF 已验证并导入文献库，可返回文献库阅读。';
  });
  const apply = (result: AcademicSearchResult, paper: Paper) => perform('apply:' + result.id, async () => {
    if (!canApply()) throw new Error('请先返回文献库保存或取消未保存的文献信息、论文笔记或专题笔记，再补全已有文献。');
    await api.applySearchResult(paper.id, result.id, paper.updatedAt, result.retrievedAt);
    return '已按确认的来源补全文献书目信息。';
  });
  const openSource = async (result: AcademicSearchResult) => {
    const focus = createFocusHandoff(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    let opened = false;
    await perform('open:' + result.id, async () => {
      await api.openSearchResult(result.id, result.retrievedAt);
      if (context.current.active) { setTab('web'); opened = true; }
      return '已在内置浏览器打开文献来源。';
    }, false);
    if (opened) focus.complete(() => context.current.active && context.current.tab === 'web' ? document.getElementById('academic-tab-web') : null);
    else focus.cancel();
  };
  const renderResult = (result: AcademicSearchResult, reference?: SavedReference) => <AcademicResultCard key={result.id} result={result} reference={reference}
    keywords={!reference && page?.mode === 'keyword' ? page.keywords : undefined}
    saved={saved.some(item => item.result.id === result.id || (!!result.metadata.doi && item.result.metadata.doi.toLowerCase() === result.metadata.doi.toLowerCase()))}
    papers={papers} disabled={disabled || !!action} canApply={canApply()} action={action}
    onSave={() => void save(result)} onRemove={reference ? () => remove(reference) : undefined}
    onOpen={() => void openSource(result)}
    onImport={() => void importPdf(result)} onApply={paper => void apply(result, paper)} />;
  return <main id="academic-search-scene" className={'academic-search-scene' + (tab === 'web' ? ' academic-search-scene-web' : '')} hidden={!active} aria-labelledby="academic-scene-title">
    <header className="academic-scene-topbar"><h1 id="academic-scene-title">学术搜索</h1>
    <div className="academic-tabs" role="tablist" aria-label="学术搜索方式">{tabs.map((item, index) => <button key={item.id} type="button" id={'academic-tab-' + item.id} role="tab" aria-selected={tab === item.id} aria-controls={'academic-panel-' + item.id} tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)} onKeyDown={event => {
      const next = nextTabIndex(index, event.key, tabs.length);
      if (next >= 0) { event.preventDefault(); setTab(tabs[next].id); document.getElementById('academic-tab-' + tabs[next].id)?.focus(); }
    }}>{item.label}{item.id === 'saved' && <span className="academic-tab-count">{saved.length}</span>}</button>)}</div></header>
    {feedback && <p className={'academic-search-feedback' + (feedback.error ? ' error' : '')} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    <div className="academic-internal-body" hidden={tab === 'web'}>
      <section id="academic-panel-search" role="tabpanel" aria-labelledby="academic-tab-search" hidden={tab !== 'search'}>
        <form className="academic-internal-form" onSubmit={event => { event.preventDefault(); void search(query); }}>
          <div className="academic-search-mode"><label htmlFor="academic-internal-mode">检索方式</label><select id="academic-internal-mode" value={mode} onChange={event => changeMode(event.target.value === 'keyword' ? 'keyword' : 'title')}><option value="title">按完整题名</option><option value="keyword">按关键词</option></select><label htmlFor="academic-internal-source">检索来源</label><select id="academic-internal-source" value={source} onChange={event => changeSource(event.target.value === 'crossref' ? 'crossref' : 'openalex')}><option value="openalex">OpenAlex</option><option value="crossref">Crossref</option></select></div>
          <label htmlFor="academic-internal-query">{mode === 'title' ? '完整题名' : '检索关键词'}</label><div className="academic-internal-query-row"><input id="academic-internal-query" ref={searchInput} type="search" value={query} maxLength={500} placeholder={mode === 'title' ? '输入或粘贴文献完整题名' : '输入研究主题或关键词'} aria-describedby="academic-search-mode-note" onChange={event => { sequence.current++; setQuery(event.target.value); setPage(null); setRequest(null); setSearchState('idle'); setSearchError(''); }} /><button type="submit" className="primary" disabled={!query.trim()}>检索文献</button></div>
          {mode === 'keyword' && query.trim() && <p className="academic-keyword-preview">匹配词：{searchKeywords(query).join(' · ') || '请输入有效关键词'}</p>}
          <details className="academic-search-help"><summary>匹配规则与检索范围</summary>
            <p id="academic-search-mode-note" className="academic-search-note">{mode === 'title' ? '核对来源前 100 条候选，只显示题名一致的书目。' : '只保留题名或摘要中包含全部关键词的书目，优先显示题名匹配。专业术语可用空格分隔，调整自动拆词。字面匹配不等于语义判断，缺少摘要或使用同义词的文献可能被排除。'}</p>
            <p className="academic-search-note">检索词发送至 {academicSourceLabels[source]}，匿名查询有额度限制。本次最多检查 100 条候选，只展示带 DOI 的书目；全文需另行获取。</p>
          </details>
        </form>
        {searchState === 'loading' && <div className="academic-state" role="status" aria-live="polite"><strong>正在检索 {academicSourceLabels[request?.source ?? source]}…</strong><p>“{request?.query}” · {request?.mode === 'title' ? '正在核对完整题名' : '正在核对关键词匹配'}</p></div>}
        {searchState === 'error' && <div className="academic-state error" role="alert"><strong>检索未完成</strong><p>{searchError}</p><button type="button" onClick={() => request && void search(request.query, request.page, request.mode, request.source)}>重试检索</button></div>}
        {!page && searchState === 'idle' && <div className="academic-state"><h2>{mode === 'title' ? '从完整题名查找书目' : '从一个研究问题开始'}</h2><p>{mode === 'title' ? '粘贴文献完整题名，核对本次候选中题名一致的书目。也可切换为“按关键词”探索研究主题。' : '输入研究主题或关键词，浏览相关文献书目。'}</p></div>}
        {page && searchState !== 'loading' && searchState !== 'error' && <>
          <div className="academic-results-heading"><h2>检索结果</h2><p role="status">{resultMode === 'title' ? <>本次找到 {page.total.toLocaleString('zh-CN')} 条题名一致的书目</> : <>本次找到 {page.total.toLocaleString('zh-CN')} 条全部关键词匹配的书目</>}</p></div>
          <p className="academic-search-note">“{page.query}” · 已核对 {sourceLabel} 前 {page.checkedCandidates ?? 0} 条候选。{resultMode === 'keyword' && <>匹配词：{page.keywords?.join(' · ')}。来源候选估算 {page.sourceTotal?.toLocaleString('zh-CN') ?? '未知'} 条，不作为匹配数。</>}结果仅覆盖本次候选。</p>
          {page.items.length ? <div className="academic-results">{page.items.map(item => renderResult(item))}</div> : <div className="academic-state"><h3>{resultMode === 'title' ? '未在本次候选中找到题名一致的书目' : '本次候选没有包含全部关键词的书目'}</h3><p>{resultMode === 'title' ? '请核对完整题名，或前往“网页搜索”使用知网等其他学术来源继续查找。' : '可用空格调整拆词、减少限定词或切换检索来源。未匹配不代表没有相关研究。'}</p><button type="button" onClick={() => { setWebQuery(current => ({ text: page.query, revision: (current?.revision ?? 0) + 1 })); setTab('web'); document.getElementById('academic-tab-web')?.focus(); }}>前往网页搜索</button></div>}
          {resultMode === 'keyword' && page.total > page.pageSize && <nav className="academic-pagination" aria-label="检索结果分页"><button type="button" disabled={page.page <= 1} onClick={() => void search(page.query, page.page - 1, resultMode, resultSource)}>上一页</button><span>第 {page.page} 页 / 共 {Math.ceil(page.total / page.pageSize).toLocaleString('zh-CN')} 页</span><button type="button" disabled={page.page * page.pageSize >= page.total} onClick={() => void search(page.query, page.page + 1, resultMode, resultSource)}>下一页</button></nav>}
        </>}
      </section>
      <section id="academic-panel-saved" role="tabpanel" aria-labelledby="academic-tab-saved" hidden={tab !== 'saved'}>
        <div className="academic-results-heading"><div><h2 id="academic-saved-heading" tabIndex={-1}>已保存书目</h2><p>本地保存 · {saved.length} 条 · 可离线浏览</p></div><button type="button" disabled={savedState === 'loading' || !!action} onClick={() => void loadSaved()}>刷新书目</button></div>
        <p className="academic-saved-note">这里保存的是书目信息，尚不等于本地 PDF 文献。关联并验证 PDF 后，才能在文献库阅读与批注。</p>
        {savedState === 'loading' && <p role="status">正在读取本地书目…</p>}
        {savedState === 'error' && <div className="academic-state error" role="alert"><p>{savedError}</p><button type="button" onClick={() => void loadSaved()}>重试读取书目</button></div>}
        {!!saved.length && <div className="academic-results">{saved.map(reference => renderResult(reference.result, reference))}</div>}
        {savedState === 'ready' && !saved.length && <div className="academic-state"><h3>还没有保存的书目</h3><p>检索文献后，点击“保存书目”，将感兴趣的研究留在这里。</p><button type="button" onClick={() => { setTab('search'); document.getElementById('academic-tab-search')?.focus(); }}>开始检索</button></div>}
      </section>
    </div>
    <section id="academic-panel-web" role="tabpanel" aria-labelledby="academic-tab-web" hidden={tab !== 'web'}><WebAcademicSearchPanel api={api} active={active && tab === 'web'} disabled={disabled || !!action} browserVisible={browserVisible} searchHandoff={webQuery} onMutation={onMutation} onReturn={onReturn} /></section>
  </main>;
}
