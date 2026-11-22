import { useId, useRef, useState } from 'react';
import type { PaperPatch, QiduAPI } from '../../../shared/contracts';
import { citationInputPatch, parseCitationInput, type CitationInput } from '../../../shared/citation-input';

export function CitationCorrection({ paperId, api, disabled, onDirtyChange, onSavingChange, onSaved, onChanged }: {
  paperId: string; api: QiduAPI; disabled: boolean;
  onDirtyChange(dirty: boolean): void; onSavingChange(saving: boolean): void;
  onSaved(patch: PaperPatch): void; onChanged(): Promise<void>;
}) {
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<CitationInput | null>(null);
  const [message, setMessage] = useState(''); const [error, setError] = useState(false);
  const [invalid, setInvalid] = useState<'text' | 'title' | 'doi' | null>(null); const messageId = useId();
  const [saving, setSaving] = useState(false); const lock = useRef(false);
  const parse = () => {
    if (disabled || lock.current) return;
    try {
      const result = parseCitationInput(text); setParsed(result);
      setMessage(result.title ? '' : '未识别出题名，请在下方填写。'); setError(!result.title); setInvalid(result.title ? null : 'title'); onDirtyChange(true);
    } catch (error) { setParsed(null); setMessage(error instanceof Error ? error.message : '引用格式无法识别。'); setError(true); setInvalid('text'); }
  };
  const save = async () => {
    if (!parsed || disabled || lock.current) return;
    let patch: PaperPatch;
    try { patch = citationInputPatch({ ...parsed, doi: parsed.doi.trim() }); }
    catch (error) { setMessage(error instanceof Error ? error.message : '请核对题名。'); setError(true); setInvalid(!parsed.title.trim() || parsed.title.trim().length > 1000 ? 'title' : 'doi'); return; }
    lock.current = true; setSaving(true); onSavingChange(true); setMessage(''); setError(false); setInvalid(null);
    try {
      await api.updatePaper(paperId, patch);
      onSaved(patch); onDirtyChange(false);
      try { await api.refreshMetadata(paperId, true); setMessage('已保存，正在更新论文信息。'); }
      catch { setMessage('已保存，在线更新未启动，可再次点击更新。'); setError(true); }
      try { await onChanged(); } catch { setMessage('已保存，列表刷新失败。'); setError(true); }
    } catch (error) { setMessage(error instanceof Error ? error.message : '保存失败，请重试。'); setError(true); }
    finally { lock.current = false; setSaving(false); onSavingChange(false); }
  };
  return <section className="citation-correction" aria-label="通过引用修正">
    <label>粘贴文献引用<textarea aria-label="文献引用" aria-invalid={invalid === 'text' || undefined} aria-describedby={invalid === 'text' ? messageId : undefined} rows={4} maxLength={20000} disabled={disabled || saving} value={text}
      placeholder="粘贴 GB/T、APA、BibTeX 或 RIS 引用，也可直接填写论文题名。"
      onChange={event => { if (lock.current) return; setText(event.target.value); setParsed(null); setMessage(''); setError(false); setInvalid(null); onDirtyChange(Boolean(event.target.value)); }} /></label>
    <button type="button" disabled={disabled || saving || !text.trim()} onClick={parse}>识别引用</button>
    {parsed && <div className="citation-preview">
      <label>核对题名<textarea aria-label="引用题名" aria-invalid={invalid === 'title' || undefined} aria-describedby={invalid === 'title' ? messageId : undefined} rows={3} maxLength={1000} value={parsed.title} disabled={disabled || saving}
        onChange={event => { setParsed({ ...parsed, title: event.target.value }); if (invalid === 'title') { setInvalid(null); setMessage(''); setError(false); } onDirtyChange(true); }} /></label>
      <label>DOI<input aria-label="引用 DOI" aria-invalid={invalid === 'doi' || undefined} aria-describedby={invalid === 'doi' ? messageId : undefined} value={parsed.doi} maxLength={300} disabled={disabled || saving}
        onChange={event => { setParsed({ ...parsed, doi: event.target.value }); if (invalid === 'doi') { setInvalid(null); setMessage(''); setError(false); } onDirtyChange(true); }} /></label>
      <dl>{parsed.authors && <div><dt>作者</dt><dd>{parsed.authors}</dd></div>}{parsed.venue && <div><dt>期刊 / 会议</dt><dd>{parsed.venue}</dd></div>}{parsed.year && <div><dt>年份</dt><dd>{parsed.year}</dd></div>}{parsed.pages && <div><dt>页码</dt><dd>{parsed.pages}</dd></div>}</dl>
      <button type="button" className="primary" disabled={disabled || saving || !parsed.title.trim()} onClick={() => void save()}>{saving ? '保存中…' : '保存并更新'}</button>
    </div>}
    {message && <p id={messageId} className="citation-feedback" role={error ? 'alert' : 'status'}>{message}</p>}
  </section>;
}
