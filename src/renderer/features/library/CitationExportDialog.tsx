import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Paper, QiduAPI } from '../../../shared/contracts';
import { CITATION_STYLES, type CitationExportOptions, type CitationExportResult, type CitationLocale, type CitationStyleId } from '../../../shared/citation-styles';
import { canFocus } from './library-a11y';
import './citation-export.css';

export function CitationExportDialog({ api, papers, returnFocus, onBusyChange, onClose }: { api: QiduAPI; papers: readonly Paper[]; returnFocus: HTMLElement | null; onBusyChange(value: boolean): void; onClose(): void }) {
  const id = useId(); const dialogRef = useRef<HTMLDialogElement>(null); const firstField = useRef<HTMLSelectElement>(null);
  const mounted = useRef(false); const busyRef = useRef(false);
  const busyCallback = useRef(onBusyChange); busyCallback.current = onBusyChange;
  const [style, setStyle] = useState<CitationStyleId>('apa'); const [locale, setLocale] = useState<CitationLocale>('en-US');
  const [preview, setPreview] = useState<CitationExportResult | null>(null); const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''); const [message, setMessage] = useState(''); const [warningsAccepted, setWarningsAccepted] = useState(false);
  const paperIds = useRef(papers.map(paper => paper.id)).current;
  const paperTitles = useRef(new Map(papers.map(paper => [paper.id, paper.bibliographicTitle || paper.title]))).current;
  const validCount = paperIds.length > 0 && paperIds.length <= 1000;
  useLayoutEffect(() => {
    const dialog = dialogRef.current; if (!dialog) return;
    const focused = document.activeElement; const restore = returnFocus ?? (focused instanceof HTMLElement ? focused : null);
    mounted.current = true; dialog.showModal(); firstField.current?.focus();
    return () => { mounted.current = false; busyCallback.current(false); if (dialog.open) dialog.close(); requestAnimationFrame(() => { if (canFocus(restore) && !document.querySelector('dialog[open]') && (document.activeElement === document.body || document.activeElement === restore)) restore.focus({ preventScroll: true }); }); };
  }, []);
  function resetPreview() { setPreview(null); setError(''); setMessage(''); setWarningsAccepted(false); }
  async function run(action: 'preview' | 'export') {
    if (busyRef.current || !validCount || (action === 'export' && (!preview || preview.warnings.length > 0 && !warningsAccepted))) return;
    busyRef.current = true; busyCallback.current(true); setBusy(true); setError(''); setMessage('');
    const options: CitationExportOptions = { style, locale };
    try {
      if (action === 'preview') { const result = await api.previewCitations(paperIds, options); if (mounted.current) { setPreview(result); setWarningsAccepted(false); } }
      else if (preview) { const saved = await api.exportCitations(paperIds, options, preview); if (mounted.current) setMessage(saved ? '已导出 UTF-8 引用文本。' : '已取消保存，引用预览仍保留。'); }
    } catch (cause) { if (mounted.current) { setError(cause instanceof Error ? cause.message : String(cause)); if (action === 'export') { setPreview(null); setWarningsAccepted(false); } } }
    finally { busyRef.current = false; if (mounted.current) { busyCallback.current(false); setBusy(false); } }
  }
  return <dialog ref={dialogRef} className="citation-export-dialog" aria-labelledby={id + '-title'} aria-describedby={id + '-description'} aria-busy={busy} onCancel={event => { event.preventDefault(); if (!busyRef.current) onClose(); }}>
    <header><h2 id={id + '-title'}>CSL 引用导出</h2><button type="button" disabled={busy} onClick={onClose} aria-label="关闭 CSL 引用导出">关闭</button></header>
    <p id={id + '-description'}>已选 {paperIds.length} 篇文献。样式、语言和格式化均在本地运行；按预览顺序导出，不修改文献资料。每次最多 1000 篇。</p>
    <div className="citation-export-options">
      <label>引用样式<select ref={firstField} value={style} disabled={busy} onChange={event => { const selected = CITATION_STYLES.find(item => item.id === event.target.value); if (selected) { setStyle(selected.id); setLocale(selected.defaultLocale); resetPreview(); } }}>{CITATION_STYLES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <label>引用语言<select value={locale} disabled={busy} onChange={event => { if (event.target.value === 'en-US' || event.target.value === 'zh-CN') { setLocale(event.target.value); resetPreview(); } }}><option value="en-US">English (en-US)</option><option value="zh-CN">中文（zh-CN）</option></select></label>
      <button type="button" disabled={busy || !validCount} onClick={() => void run('preview')}>{busy ? '处理中…' : '预览引用'}</button>
    </div>
    {style === 'gb-t-7714-2015-numeric' && <p>此内置样式为 GB/T 7714—2015，未标为 2025 版；请按投稿或院校要求选择。</p>}
    {!validCount && <p role="alert">请选择 1 至 1000 篇活动文献后导出。</p>}
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {preview && <section aria-label="CSL 引用预览">
      {preview.warnings.length > 0 && <div className="citation-export-warnings"><h3>需要核对的书目信息</h3><ul>{preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul><label><input type="checkbox" checked={warningsAccepted} disabled={busy} onChange={event => setWarningsAccepted(event.target.checked)} />我已核对上述提示，仍按当前预览导出</label></div>}
      <label>格式化引用文本<textarea readOnly value={preview.text} rows={12} spellCheck={false} /></label>
      <details><summary>查看 CSL 输出顺序（{preview.entryIds.length} 条）</summary><ol>{preview.entryIds.map((row, index) => <li key={index}>{row.map(key => paperTitles.get(key) || key).join('；')}</li>)}</ol></details>
    </section>}
    <footer><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="button" disabled={busy || !preview || preview.warnings.length > 0 && !warningsAccepted} onClick={() => void run('export')}>导出预览为 TXT</button></footer>
  </dialog>;
}
