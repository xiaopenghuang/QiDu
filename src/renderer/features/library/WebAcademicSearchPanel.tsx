import { useEffect, useId, useRef, useState } from 'react';
import type { AcademicEngine, EmbeddedBrowserDownload, EmbeddedBrowserState, QiduAPI } from '../../../shared/contracts';
import { academicEngines, academicSearchUrl } from '../../../shared/research';
import { Icon } from './LibraryControls';
import { useEmbeddedBrowserViewport } from './useEmbeddedBrowserViewport';
import './embedded-browser.css';
import { browserNavigationAddress } from './browser-input-state';

const sourceNotes: Record<AcademicEngine, string> = {
  'google-scholar': '跨学科学术文献', 'semantic-scholar': '论文与引用发现',
  pubmed: '生物医学与生命科学', arxiv: '开放获取预印本', cnki: '中文学术文献',
};
const sourceHome: Record<AcademicEngine, string> = {
  'google-scholar': 'https://scholar.google.com/', 'semantic-scholar': 'https://www.semanticscholar.org/',
  pubmed: 'https://pubmed.ncbi.nlm.nih.gov/', arxiv: 'https://arxiv.org/', cnki: 'https://kns.cnki.net/',
};
const emptyBrowser: EmbeddedBrowserState = { open: false, engine: null, url: '', title: '', loading: false, canGoBack: false, canGoForward: false, error: null, downloads: [] };
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : '操作未完成，请稍后重试。';
const downloadLabels: Record<EmbeddedBrowserDownload['state'], string> = { downloading: '正在下载', completed: '可导入', cancelled: '已取消', error: '下载失败', imported: '已导入' };
const sizeText = (bytes: number) => bytes >= 1024 * 1024 ? (bytes / (1024 * 1024)).toFixed(1) + ' MB' : Math.round(bytes / 1024) + ' KB';
interface Props {
  api: QiduAPI; active: boolean; disabled: boolean; browserVisible?: boolean; onReturn(): void;
  searchHandoff?: { text: string; revision: number };
  onMutation<T>(work: () => Promise<T>): Promise<T>;
}

export function WebAcademicSearchPanel({ api, active, disabled, browserVisible = true, searchHandoff, onReturn, onMutation }: Props) {
  const [query, setQuery] = useState('');
  const [address, setAddress] = useState('');
  const [engine, setEngine] = useState<AcademicEngine>('google-scholar');
  const [browser, setBrowser] = useState<EmbeddedBrowserState>(emptyBrowser);
  const [pending, setPending] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const [showDownloads, setShowDownloads] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(true);
  const addressEdited = useRef(false);
  const eventRevision = useRef(0);
  const queryInput = useRef<HTMLInputElement>(null);
  const noteId = useId();
  const messageId = useId();
  const source = academicEngines.find(item => item.id === engine)!;
  const viewport = useEmbeddedBrowserViewport(api, active && browserVisible && !disabled && browser.open, text => { setError(true); setMessage(text); });
  const updateBrowser = (next: EmbeddedBrowserState) => {
    if (!mounted.current) return;
    setBrowser(next);
    if (!addressEdited.current) setAddress(next.url);
    // The chosen search source is a user draft, independent of page/download events.
  };
  const receiveBrowser = useRef(updateBrowser); receiveBrowser.current = updateBrowser;
  useEffect(() => {
    mounted.current = true;
    const version = eventRevision.current;
    const unsubscribe = api.onEmbeddedBrowserState(next => { eventRevision.current++; receiveBrowser.current(next); });
    void api.embeddedBrowserState().then(next => { if (version === eventRevision.current) receiveBrowser.current(next); })
      .catch((cause: unknown) => { if (mounted.current) { setError(true); setMessage(errorText(cause)); } });
    return () => { mounted.current = false; eventRevision.current++; unsubscribe(); };
  }, [api]);
  // Activating the web tab leaves focus in the tablist; Tab enters this query field.
  // Explicit source/search handoffs are focused by the scene, not this passive effect.
  useEffect(() => { if (searchHandoff) setQuery(searchHandoff.text); }, [searchHandoff]);
  const perform = async (key: string, work: () => Promise<EmbeddedBrowserState | void>) => {
    if (!active || disabled || lock.current) return;
    lock.current = true; setPending(key); setMessage(''); setError(false);
    const version = eventRevision.current;
    try { const next = await work(); if (next && version === eventRevision.current) receiveBrowser.current(next); }
    catch (cause) { if (mounted.current) { setError(true); setMessage(errorText(cause)); } }
    finally { lock.current = false; if (mounted.current) setPending(''); }
  };
  const submitSearch = () => {
    const value = query.trim();
    if (!value) return;
    try { academicSearchUrl({ engine, query: value }); }
    catch (cause) { setError(true); setMessage(errorText(cause)); return; }
    addressEdited.current = false;
    void perform('search', () => api.embeddedBrowserOpen({ engine, query: value }));
  };
  const submitAddress = () => {
    const value = address.trim();
    if (!value) return;
    addressEdited.current = false;
    void perform('open', () => api.embeddedBrowserNavigate(browserNavigationAddress(value)));
  };
  const importDownload = (download: EmbeddedBrowserDownload) => void perform('import:' + download.id, async () => {
    const report = await onMutation(() => api.embeddedBrowserImportDownload(download.id, { online: false }));
    if (!mounted.current) return;
    setMessage('已导入 ' + report.imported + ' 篇，重复 ' + report.duplicates + ' 篇。' + (report.errors.length ? ' ' + report.errors.join('；') : ' 可返回文献库阅读。'));
    setError(report.errors.length > 0);
    receiveBrowser.current(await api.embeddedBrowserState());
  });
  const downloadCount = browser.downloads.filter(item => item.state === 'completed').length;
  const disabledControls = disabled || !!pending;
  const currentPdf = browser.open && /\/pdf(?:\/|$)|\.pdf(?:[?#]|$)/i.test(browser.url);
  return <section id="academic-web-panel" className="academic-web-panel embedded-browser" hidden={!active} aria-labelledby="academic-web-title">
    <h2 id="academic-web-title" className="sr-only">内置浏览器</h2>
    <div className="embedded-browser-controls">
    <form className="embedded-browser-search" aria-label="学术网页检索" onSubmit={event => { event.preventDefault(); submitSearch(); }}>
      <select aria-label="搜索来源" title={sourceNotes[engine]} value={engine} disabled={disabledControls} onChange={event => { const selected = academicEngines.find(item => item.id === event.target.value); if (selected) setEngine(selected.id); setMessage(''); setError(false); }}>
        {academicEngines.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <input id="academic-browser-query" ref={queryInput} type="search" aria-label="学术检索词" value={query} maxLength={500} disabled={disabledControls} placeholder={'在 ' + source.label + ' 搜索题名、作者或关键词'} onChange={event => { setQuery(event.target.value); setMessage(''); setError(false); }} />
      <button className="primary" type="submit" disabled={disabledControls || !query.trim()}>搜索</button>
      <button type="button" className="embedded-browser-home" aria-label="打开首页" title={'打开 ' + source.label + ' 首页'} disabled={disabledControls} onClick={() => { addressEdited.current = false; void perform('home', () => api.embeddedBrowserNavigate(sourceHome[engine])); }}><BrowserIcon name="home" /></button>
    </form>
    <form className="embedded-browser-toolbar" aria-label="学术网页导航" onSubmit={event => { event.preventDefault(); submitAddress(); }}>
      <nav className="embedded-browser-navigation" aria-label="网页历史">
        <button type="button" title="返回上一页" aria-label="返回上一页" disabled={disabledControls || !browser.canGoBack} onClick={() => { addressEdited.current = false; void perform('back', () => api.embeddedBrowserBack()); }}><BrowserIcon name="back" /></button>
        <button type="button" title="前进下一页" aria-label="前进下一页" disabled={disabledControls || !browser.canGoForward} onClick={() => { addressEdited.current = false; void perform('forward', () => api.embeddedBrowserForward()); }}><BrowserIcon name="forward" /></button>
        <button type="button" title="刷新网页" aria-label="刷新网页" disabled={disabledControls || !browser.open} onClick={() => void perform('reload', () => api.embeddedBrowserReload())}><BrowserIcon name="reload" /></button>
      </nav>
      <label className="embedded-browser-address" htmlFor="academic-browser-address"><input id="academic-browser-address" type="text" aria-label="网页地址" value={address} maxLength={8192} disabled={disabledControls} placeholder="输入网址" onChange={event => { addressEdited.current = true; setAddress(event.target.value); setMessage(''); setError(false); }} /></label>
      <button type="submit" title="前往网址" aria-label="前往" disabled={disabledControls || !address.trim()}><BrowserIcon name="forward" /></button>
      <button type="button" className="embedded-browser-close" title="关闭网页" aria-label="关闭网页" disabled={disabledControls || !browser.open} onClick={() => void perform('close', () => api.embeddedBrowserClose())}><BrowserIcon name="close" /></button>
    </form>
    </div>
    {(message || browser.error) && <p id={messageId} className={'academic-search-feedback' + (error || browser.error ? ' error' : '')} role={error || browser.error ? 'alert' : 'status'}>{message || browser.error}</p>}
    {browser.engine === 'cnki' && browser.url.includes('/verify/') && <div className="embedded-browser-verification" role="status"><span>请在网页中完成知网安全验证。若关闭验证框后只剩背景，可重新显示验证。</span><button type="button" disabled={disabledControls} onClick={() => void perform('reload', () => api.embeddedBrowserReload())}>重新显示验证</button></div>}
    <div ref={viewport} className="embedded-browser-viewport" data-browser-viewport="true" role="region" aria-label="学术网页内容" aria-busy={browser.loading}>
      {!browser.open && <div className="embedded-browser-empty"><Icon name="book" /><h3>直接打开网页，找到论文后导入</h3><p>输入网址访问出版社、DOI 或学校图书馆，也可以选择上方来源搜索或打开首页。</p><p className="academic-search-note">网站登录状态保存在本机 · PDF 下载后可加入文献库</p></div>}
      {browser.open && <p className="embedded-browser-placeholder">{browser.loading ? '正在打开网页…' : '网页工作区'}</p>}
    </div>
    <section id="academic-browser-downloads" className="embedded-browser-downloads" hidden={!showDownloads} aria-label="网页下载">
      {browser.downloads.length ? <ul>{browser.downloads.map(download => <li key={download.id}>
        <div><strong>{download.filename}</strong><span>{downloadLabels[download.state]}{download.state === 'downloading' ? ' · ' + sizeText(download.receivedBytes) + (download.totalBytes ? ' / ' + sizeText(download.totalBytes) : '') : ''}</span>{download.error && <p role="alert">{download.error}</p>}</div>
        {download.state === 'downloading' && <progress aria-label={download.filename + ' 下载进度'} value={download.totalBytes ? download.receivedBytes : undefined} max={download.totalBytes || 1} />}
        {download.state === 'completed' && <button type="button" disabled={disabledControls} onClick={() => importDownload(download)}>{pending === 'import:' + download.id ? '正在导入…' : '导入文献库'}</button>}
      </li>)}</ul> : <p>暂无下载。在网页中点击 PDF 下载链接，完成后可在这里导入。</p>}
    </section>
    <footer className="embedded-browser-footer"><p id={noteId} role="status" title="检索词发送到所选网站；PDF 与笔记保留在本地。下载完成后需确认导入。">{browser.open ? (browser.loading ? '正在加载…' : browser.title || '网页已打开') : '输入网址或选择来源搜索'}</p><div><button type="button" aria-expanded={showDownloads} aria-controls="academic-browser-downloads" onClick={() => setShowDownloads(value => !value)}>下载{downloadCount ? '（' + downloadCount + ' 待导入）' : browser.downloads.length ? '（' + browser.downloads.length + '）' : ''}</button>{currentPdf && <button type="button" disabled={disabledControls} onClick={() => void perform('download', async () => { await api.embeddedBrowserDownloadPdf(browser.url); setShowDownloads(true); })}>下载当前 PDF</button>}<button type="button" disabled={disabledControls} onClick={onReturn}>返回文献库<Icon name="arrow" /></button></div></footer>
  </section>;
}

function BrowserIcon({ name }: { name: 'back' | 'forward' | 'reload' | 'close' | 'home' }) {
  const paths = { back: 'M19 12H5 M11 6l-6 6 6 6', forward: 'M5 12h14 M13 6l6 6-6 6', reload: 'M20 7v5h-5 M20 12a8 8 0 1 0-2 5 M20 7l-3-3', close: 'M6 6l12 12 M18 6 6 18', home: 'M3 10l9-7 9 7 M5 9v12h14V9 M9 21v-8h6v8' };
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
