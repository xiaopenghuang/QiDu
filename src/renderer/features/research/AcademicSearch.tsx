import { useEffect, useId, useRef, useState } from 'react';
import type { AcademicEngine, QiduAPI } from '../../../shared/contracts';
import { academicEngines, academicSearchUrl } from '../../../shared/research';
import './research.css';

export function AcademicSearch({ api, disabled = false }: { api: QiduAPI; disabled?: boolean }) {
  const [query, setQuery] = useState('');
  const [engine, setEngine] = useState<AcademicEngine>('google-scholar');
  const [opening, setOpening] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(true);
  const noteId = useId();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const submit = async () => {
    if (disabled || lock.current) return;
    const request = { engine, query };
    try { academicSearchUrl(request); } catch (cause) { setError(true); setMessage(cause instanceof Error ? cause.message : '请检查检索词'); return; }
    lock.current = true; setOpening(true); setError(false); setMessage('');
    try {
      await api.openAcademicSearch(request);
      if (mounted.current) setMessage('已交给系统浏览器，请在浏览器查看检索结果。');
    } catch {
      if (mounted.current) { setError(true); setMessage('未能打开浏览器，请稍后重试。'); }
    } finally { lock.current = false; if (mounted.current) setOpening(false); }
  };
  return <details className="academic-search">
    <summary>学术搜索</summary>
    <form onSubmit={event => { event.preventDefault(); void submit(); }} aria-label="学术搜索">
      <label className="academic-query">检索词<input aria-label="学术检索词" value={query} maxLength={500} disabled={disabled || opening} aria-describedby={noteId} placeholder="题名、作者或关键词" onChange={event => { setQuery(event.target.value); setMessage(''); setError(false); }} /></label>
      <label>搜索来源<select aria-label="学术搜索来源" value={engine} disabled={disabled || opening} onChange={event => { setEngine(event.target.value as AcademicEngine); setMessage(''); setError(false); }}>{academicEngines.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <button type="submit" disabled={disabled || opening || !query.trim()}>{opening ? '正在打开…' : '在浏览器搜索'}</button>
    </form>
    <p className="research-note" id={noteId}>点击后将检索词发送到所选网站，在系统浏览器中打开；不会上传 PDF 或笔记。</p>
    {message && <p className={error ? 'research-note research-error' : 'research-note'} role={error ? 'alert' : 'status'}>{message}</p>}
  </details>;
}
