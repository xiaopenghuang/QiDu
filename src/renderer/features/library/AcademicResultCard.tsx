import { useId, useRef, useState } from 'react';
import { createFocusHandoff, nextCardTarget } from './library-a11y';
import type { Paper } from '../../../shared/contracts';
import { academicSourceLabels, type AcademicSearchResult, type SavedReference } from '../../../shared/academic-search';
import { keywordEvidence } from '../../../shared/search-keywords';

interface Props {
  result: AcademicSearchResult; reference?: SavedReference; saved: boolean; papers: Paper[];
  disabled: boolean; canApply: boolean; action: string;
  keywords?: string[];
  onSave(): void; onRemove?(): Promise<void>; onOpen(): void; onImport(): void; onApply(paper: Paper): void;
}
const provided = (value: string | number | null | undefined) => value === null || value === undefined || value === '' ? '未提供' : String(value);
const timestamp = (value: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '未提供';

export function AcademicResultCard({ result, reference, saved, papers, disabled, canApply, action, keywords, onSave, onRemove, onOpen, onImport, onApply }: Props) {
  const id = useId();
  const applyTrigger = useRef<HTMLButtonElement>(null);
  const [showApply, setShowApply] = useState(false);
  // Keep the exact preview snapshot: an update elsewhere must fail the expectedUpdatedAt check, never silently change the confirmation.
  const [target, setTarget] = useState<Paper | null>(null);
  const metadata = result.metadata;
  const bibliography = metadata.bibliography;
  const sourceLabel = academicSourceLabels[result.source];
  const evidence = keywords?.length ? keywordEvidence(metadata.title, result.abstract, keywords) : null;
  const currentPaper = target && papers.find(paper => paper.id === target.id);
  const stale = !!target && (!currentPaper || currentPaper.updatedAt !== target.updatedAt);
  const changes: { name: string; before: string | number | null | undefined; after: string | number | null | undefined; note?: string }[] = target ? [
    { name: '显示名称', before: target.title, after: target.title, note: '保留你的显示名称' },
    { name: '正式题名', before: target.bibliographicTitle, after: metadata.title },
    { name: '作者', before: target.authors, after: metadata.authors || target.authors },
    { name: '年份', before: target.year, after: metadata.year ?? target.year },
    { name: '期刊 / 会议', before: target.venue, after: metadata.venue || target.venue },
    { name: 'DOI', before: target.doi, after: metadata.doi || target.doi },
    { name: '元数据来源', before: target.titleSource, after: result.source },
    ...(['volume', 'issue', 'pages', 'publisher'] as const).map((field, index) => ({ name: ['卷', '期', '页码', '出版机构'][index], before: target.bibliography?.[field], after: bibliography?.[field] || target.bibliography?.[field] })),
    { name: '文献类型', before: target.bibliography?.type, after: bibliography && bibliography.type !== 'unknown' ? bibliography.type : target.bibliography?.type },
    { name: '出版版本', before: target.bibliography?.version, after: bibliography && bibliography.version !== 'unknown' ? bibliography.version : target.bibliography?.version },
    { name: '出版链接', before: target.bibliography?.url, after: bibliography?.url || target.bibliography?.url },
    { name: '来源链接', before: target.bibliography?.sourceUrl, after: bibliography ? bibliography.sourceUrl : target.bibliography?.sourceUrl },
    { name: '来源获取时间', before: target.bibliography?.retrievedAt, after: bibliography ? bibliography.retrievedAt : target.bibliography?.retrievedAt },
  ] : [];
  return <article className="academic-result-card" aria-labelledby={id + '-title'}>
    <div className="academic-result-topline"><span className="academic-source-badge">{sourceLabel}</span>{saved && <span className="academic-saved-badge">已保存书目</span>}<span>书目记录 · PDF 需另行关联</span></div>
    <h3 id={id + '-title'}>{metadata.title || '未提供题名'}</h3>
    <p className="academic-result-authors">{provided(metadata.authors)}</p>
    <p className="academic-result-publication"><span>年份：{provided(metadata.year)}</span><span>期刊 / 会议：{provided(metadata.venue)}</span></p>
    <p className="academic-result-doi">DOI：{provided(metadata.doi)}</p>
    {evidence && <p className="academic-match-evidence">{evidence.titleTerms.length > 0 && <span>题名匹配：{evidence.titleTerms.join('、')}</span>}{evidence.abstractTerms.length > 0 && <span>摘要匹配：{evidence.abstractTerms.join('、')}</span>}</p>}
    <details className="academic-result-details"><summary>书目详情与摘要</summary>
      <dl className="academic-bibliography-details"><div><dt>卷</dt><dd>{provided(bibliography?.volume)}</dd></div><div><dt>期</dt><dd>{provided(bibliography?.issue)}</dd></div><div><dt>页码</dt><dd>{provided(bibliography?.pages)}</dd></div><div><dt>出版机构</dt><dd>{provided(bibliography?.publisher)}</dd></div><div><dt>数据来源</dt><dd>{sourceLabel}</dd></div><div><dt>来源获取时间</dt><dd>{timestamp(result.retrievedAt)}</dd></div>{reference && <div><dt>书目保存时间</dt><dd>{timestamp(reference.savedAt)}</dd></div>}</dl>
      <h4>摘要</h4><p className="academic-result-abstract">{result.abstract || '该来源未提供摘要。'}</p>
    </details>
    <div className="academic-result-actions"><button type="button" disabled={disabled || saved} onClick={onSave}>{action === 'save:' + result.id ? '正在保存…' : saved ? '已保存' : '保存书目'}</button><button type="button" disabled={disabled} onClick={onOpen}>查看来源</button><button type="button" disabled={disabled} onClick={onImport}>{action === 'pdf:' + result.id ? '正在关联…' : '关联本地 PDF'}</button><button type="button" ref={applyTrigger} disabled={disabled || !papers.length} aria-expanded={showApply} aria-controls={id + '-apply'} onClick={() => setShowApply(value => !value)}>补全已有文献</button>{onRemove && <button type="button" className="academic-remove-reference" disabled={disabled} onClick={async event => {
      const origin = event.currentTarget; const card = origin.closest('article');
      const focus = createFocusHandoff(origin);
      const target = nextCardTarget(origin, '.academic-result-card', () => document.getElementById('academic-saved-heading'));
      try { await onRemove(); focus.complete(() => card?.isConnected ? null : target()); }
      catch { focus.cancel(); }
    }}>{action === 'remove:' + reference?.id ? '正在移除…' : '移除书目'}</button>}</div>
    {showApply && <section className="academic-apply-panel" id={id + '-apply'} aria-labelledby={id + '-apply-title'}><h4 id={id + '-apply-title'}>确认补全已有文献</h4><label htmlFor={id + '-paper'}>选择文献库中的 PDF 文献</label><select id={id + '-paper'} value={target?.id ?? ''} disabled={disabled} onChange={event => setTarget(papers.find(paper => paper.id === event.target.value) ?? null)}><option value="">请选择文献</option>{papers.map(paper => <option key={paper.id} value={paper.id}>{paper.title}</option>)}</select>
      {!canApply && <p className="academic-apply-warning" role="status">文献库中有未保存的信息或笔记，或正在保存。请先返回文献库保存或取消修改，再确认补全。搜索与保存书目仍可继续。</p>}
      {target && <><p>请核对下方对照。来源中未提供的字段保留现有值；文献显示名称、PDF、笔记与整理状态保持原样。</p><div className="academic-comparison-scroll"><table className="academic-comparison"><caption>现有书目与确认后的书目</caption><thead><tr><th scope="col">字段</th><th scope="col">现有值</th><th scope="col">确认后（{sourceLabel}）</th></tr></thead><tbody>{changes.map(change => <tr key={change.name}><th scope="row">{change.name}</th><td>{provided(change.before)}</td><td>{provided(change.after)}{provided(change.before) === provided(change.after) && <small>{change.note || '无变化'}</small>}</td></tr>)}</tbody></table></div>
      {stale && <p className="academic-apply-warning" role="alert">这篇文献已更新。请重新选择文献并核对最新对照。</p>}
      {(!metadata.title.trim() || !metadata.doi.trim()) && <p className="academic-apply-warning">该结果缺少可靠题名或 DOI，无法用于补全已有文献。</p>}
      <div className="academic-result-actions"><button type="button" className="primary" disabled={disabled || !canApply || stale || !metadata.title.trim() || !metadata.doi.trim()} onClick={() => onApply(target)}>{action === 'apply:' + result.id ? '正在补全…' : '确认采用以上书目信息'}</button>{stale && <button type="button" disabled={disabled} onClick={() => setTarget(currentPaper || null)}>重新核对最新值</button>}<button type="button" disabled={disabled} onClick={event => { const focus = createFocusHandoff(event.currentTarget); setShowApply(false); setTarget(null); focus.complete(() => applyTrigger.current); }}>取消补全</button></div></>}
    </section>}
  </article>;
}
