import { useConfirm } from './ConfirmDialog';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createFocusHandoff, nextCardTarget } from './library-a11y';
import type { BibliographicAuthor, BibliographicDetails, LibrarySnapshot, MetadataStatus, Note, Paper, PaperPatch, QiduAPI, TopicNote } from '../../../shared/contracts';
import { PublicationInfo } from '../research/PublicationInfo';
import { CitationCorrection } from './CitationCorrection';
import { MetadataProviderPanel } from './MetadataProviderPanel';
import { bibliographyTypeNames, bibliographyVersionNames, editBibliography, emptyBibliography, formalFields, formalPaperTitle, formalTitlePatch, formatBibliographicAuthors, initialMetadataDraft, managementFields, mergeMetadataDraft, metadataSavePatch, metadataSourceNames, metadataValuesEqual, personalNamePatch, plainAuthorsPatch, structuredAuthorsPatch } from './metadata-editor';
import './metadata-candidates.css';
const statusNames = { unread: '未读', reading: '在读', read: '已读' };
const metadataStatusNames: Record<MetadataStatus['state'], string> = { queued: '等待识别', processing: '正在识别…', ready: '已识别', partial: '信息不完整', error: '识别失败' };
type SaveKind = 'name' | 'management' | 'formal';
interface EditorProps { api: QiduAPI; onChanged(): Promise<void>; reportError(message: string): void; disabled: boolean; onDirtyChange(value: boolean): void; onSavingChange(value: boolean): void }
export function MetadataEditor({ paper, collections, api, onChanged, reportError, disabled, onDirtyChange, onSavingChange }: EditorProps & { paper: Paper; collections: LibrarySnapshot['collections'] }) {
  const [draft, setDraft] = useState<PaperPatch>(() => initialMetadataDraft(paper));
  const touched = useRef(new Set<keyof PaperPatch>());
  // Successful writes stay protected until a snapshot acknowledges them, even if another poll was already in flight.
  const pendingSaved = useRef<PaperPatch>({});
  const [tagText, setTagText] = useState(paper.tags.join(', '));
  const [saving, setSaving] = useState<SaveKind | null>(null);
  const [saved, setSaved] = useState<SaveKind | null>(null);
  const [saveError, setSaveError] = useState<{ kind: SaveKind; message: string; field?: 'name' | 'authors' } | null>(null);
  const lock = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const refreshLock = useRef(false);
  const [refreshMessage, setRefreshMessage] = useState('');
  const [refreshError, setRefreshError] = useState(false);
  const feedbackId = useId(); const authorEditor = useRef<HTMLDivElement>(null); const addAuthor = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const referenceDetails = useRef<HTMLDetailsElement>(null);
  const manualDetails = useRef<HTMLDetailsElement>(null);
  const citationDirty = useRef(false);
  const [citationSaving, setCitationSaving] = useState(false);
  const providerDirty = useRef(false);
  const providerBusy = useRef(false);
  const [providerLoading, setProviderLoading] = useState(false);
  const reportDraftDirty = (value: boolean) => { if (mounted.current) onDirtyChange(value || citationDirty.current || providerDirty.current); };
  const busy = saving !== null || citationSaving || providerLoading || disabled;
  const details = draft.bibliography ?? emptyBibliography();
  const formalTitle = formalPaperTitle(paper);
  const published = paper.bibliography ?? emptyBibliography();
  const source = published.source ? metadataSourceNames[published.source] : formalTitle && paper.titleSource && paper.titleSource in metadataSourceNames ? metadataSourceNames[paper.titleSource as keyof typeof metadataSourceNames] : formalTitle && paper.titleSource === 'manual' ? '手动修正' : '未确定';
  const processing = paper.metadataStatus?.state === 'queued' || paper.metadataStatus?.state === 'processing';
  const retryAvailable = paper.metadataStatus?.state === 'partial' || paper.metadataStatus?.state === 'error';
  // Layout cleanup precedes child passive cleanup; an old editor cannot revive parent dirty/busy after an epoch reset.
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    for (const key of Object.keys(pendingSaved.current) as (keyof PaperPatch)[]) {
      if (metadataValuesEqual(pendingSaved.current[key], paper[key])) delete pendingSaved.current[key];
    }
    const protectedFields = new Set([...touched.current, ...Object.keys(pendingSaved.current) as (keyof PaperPatch)[]]);
    setDraft(current => mergeMetadataDraft(current, paper, protectedFields));
    if (!protectedFields.has('tags')) setTagText(paper.tags.join(', '));
  }, [paper]);
  const change = (patch: PaperPatch) => {
    if (lock.current || disabled) return;
    for (const key of Object.keys(patch) as (keyof PaperPatch)[]) touched.current.add(key);
    setDraft(current => ({ ...current, ...patch })); setSaved(null); setSaveError(null); reportDraftDirty(true);
  };
  const changeDetails = (patch: Partial<BibliographicDetails>) => change({ bibliography: editBibliography(draft.bibliography, patch) });
  const changeAuthors = (authors: BibliographicAuthor[]) => change(structuredAuthorsPatch(draft, authors));
  const save = async (kind: SaveKind) => {
    if (lock.current || disabled) return;
    const fields = kind === 'name' ? ['title'] as const : kind === 'management' ? managementFields : formalFields;
    const patch = metadataSavePatch(draft, touched.current, fields);
    if (!Object.keys(patch).length) return;
    if (kind === 'name') Object.assign(patch, personalNamePatch(draft.title ?? ''));
    const validation = kind === 'name' && !patch.title ? '名称不能为空。' : kind === 'formal' && details.authors.some(author => !author.literal?.trim() && !author.given?.trim() && !author.family?.trim()) ? '请填写作者姓名，或移除空作者。' : '';
    if (validation) { setSaveError({ kind, message: validation, field: kind === 'name' ? 'name' : 'authors' }); return; }
    lock.current = true; setSaving(kind); onSavingChange(true); setSaveError(null); setSaved(null);
    try {
      await api.updatePaper(paper.id, patch);
      Object.assign(pendingSaved.current, patch);
      setDraft(current => ({ ...current, ...patch }));
      for (const key of fields) touched.current.delete(key);
      reportDraftDirty(touched.current.size > 0); setSaved(kind);
      try { await onChanged(); } catch (error) { reportError('已保存，但列表刷新失败：' + (error instanceof Error ? error.message : String(error))); }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSaveError({ kind, message }); reportError(message);
    } finally { lock.current = false; setSaving(null); onSavingChange(false); }
  };
  const refresh = async () => {
    if (refreshLock.current || disabled || processing) return;
    refreshLock.current = true; setRefreshing(true); setRefreshMessage(''); setRefreshError(false);
    try {
      await api.refreshMetadata(paper.id, false);
      if (mounted.current) { setRefreshMessage('已加入识别队列'); await onChanged(); }
    } catch (error) {
      if (mounted.current) { setRefreshMessage(error instanceof Error ? error.message : String(error)); setRefreshError(true); }
    } finally { refreshLock.current = false; if (mounted.current) setRefreshing(false); }
  };
  const feedback = (kind: SaveKind) => <span id={feedbackId + '-' + kind} className="save-state" role={saveError?.kind === kind ? 'alert' : 'status'}>{saveError?.kind === kind ? saveError.message : saving === kind ? '正在保存…' : saved === kind ? '已保存' : ''}</span>;
  return <div className="metadata-form metadata-editor">
    <form className="metadata-name" onSubmit={event => { event.preventDefault(); void save('name'); }}>
      <label>名称<input aria-label="名称" aria-invalid={saveError?.field === 'name' || undefined} aria-describedby={saveError?.kind === 'name' ? feedbackId + '-name' : undefined} value={draft.title ?? ''} maxLength={10000} disabled={busy} onChange={event => change({ title: event.target.value })} onBlur={() => void save('name')} onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); if (!event.nativeEvent.isComposing) void save('name'); }
        if (event.key === 'Escape' && !lock.current) { setDraft(current => ({ ...current, title: pendingSaved.current.title ?? paper.title })); touched.current.delete('title'); setSaveError(null); setSaved(null); reportDraftDirty(touched.current.size > 0); }
      }} /></label>
      {feedback('name')}
    </form>
    <section className="paper-information" aria-label="论文信息">
      <div className="paper-information-heading"><h3>论文信息</h3><span className="metadata-status" data-state={paper.metadataStatus?.state} role="status">{paper.metadataStatus ? metadataStatusNames[paper.metadataStatus.state] : formalTitle ? '已有论文信息' : '未识别'}</span></div>
      <dl className="paper-information-fields">
        <div className="paper-information-title"><dt>正式题名</dt><dd>{formalTitle || '未识别'}</dd></div>
        <div><dt>作者</dt><dd>{formatBibliographicAuthors(published.authors) || paper.authors || '未识别'}</dd></div>
        <div><dt>年份</dt><dd>{paper.year ?? '未识别'}</dd></div>
        <div><dt>期刊 / 会议</dt><dd>{paper.venue || '未识别'}</dd></div>
        <div><dt>类型 / 版本</dt><dd>{bibliographyTypeNames[published.type]} · {bibliographyVersionNames[published.version]}</dd></div>
        <div><dt>卷 / 期</dt><dd>{[published.volume, published.issue].filter(Boolean).join(' / ') || '未识别'}</dd></div>
        <div><dt>页码 / 文章号</dt><dd>{published.pages || '未识别'}</dd></div>
        <div><dt>DOI</dt><dd>{paper.doi || '未识别'}</dd></div>
        <div><dt>来源</dt><dd>{source}</dd></div>
      </dl>
      {paper.metadataStatus?.message && <p className="metadata-status-message" role={paper.metadataStatus.state === 'error' ? 'alert' : 'status'}>{paper.metadataStatus.message}</p>}
      {retryAvailable && <button type="button" disabled={disabled || refreshing} onClick={() => void refresh()}>{refreshing ? '正在加入队列…' : '重试识别'}</button>}
      {refreshMessage && <p className="metadata-status-message" role={refreshError ? 'alert' : 'status'}>{refreshMessage}</p>}
    </section>
    <PublicationInfo paper={paper} api={api} disabled={busy} />
    <details className="metadata-management metadata-reference-details"><summary>管理文献</summary>
      <form onSubmit={event => { event.preventDefault(); void save('management'); }}><fieldset disabled={busy} className="metadata-reference-fields" aria-describedby={saveError?.kind === 'management' ? feedbackId + '-management' : undefined}>
        <label>阅读状态<select aria-label="阅读状态" value={draft.status} onChange={event => change({ status: event.target.value as Paper['status'] })}>{Object.entries(statusNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        <label>研究专题<select aria-label="研究专题" value={draft.collectionId ?? ''} onChange={event => change({ collectionId: event.target.value || null })}><option value="">未分配专题</option>{collections.map(collection => <option key={collection.id} value={collection.id}>{collection.name}</option>)}</select></label>
        <label>标签（逗号分隔）<input aria-label="标签（逗号分隔）" value={tagText} onChange={event => { setTagText(event.target.value); change({ tags: event.target.value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean) }); }} /></label>
        <label className="check-label"><input type="checkbox" checked={draft.starred} onChange={event => change({ starred: event.target.checked })} />加入我的收藏</label>
        <button className="primary" disabled={busy || !managementFields.some(key => touched.current.has(key))}>保存管理信息</button>
        {feedback('management')}
      </fieldset></form>
    </details>
    <details ref={referenceDetails} className="metadata-correction metadata-reference-details"><summary>修正论文信息</summary>
      <CitationCorrection paperId={paper.id} api={api} disabled={busy} onChanged={onChanged}
        onDirtyChange={value => { citationDirty.current = value; reportDraftDirty(touched.current.size > 0); }}
        onSavingChange={value => { if (!mounted.current) return; lock.current = value || providerBusy.current; setCitationSaving(value); onSavingChange(value || providerBusy.current); }}
        onSaved={patch => {
          Object.assign(pendingSaved.current, patch); setDraft(current => ({ ...current, ...patch }));
          for (const key of formalFields) touched.current.delete(key);
          setSaved(null); setSaveError(null);
        }} />
      <MetadataProviderPanel paperId={paper.id} current={draft} api={api} disabled={saving !== null || citationSaving || disabled}
        onDirtyChange={value => { providerDirty.current = value; reportDraftDirty(touched.current.size > 0); }}
        onBusyChange={value => { if (!mounted.current) return; providerBusy.current = value; lock.current = value || saving !== null || citationSaving; setProviderLoading(value); onSavingChange(value || saving !== null || citationSaving); }}
        onAdopt={patch => {
          if (!mounted.current || lock.current || disabled) return;
          const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          const focus = createFocusHandoff(origin); change(patch); if (manualDetails.current) manualDetails.current.open = true;
          focus.complete(() => manualDetails.current?.querySelector<HTMLTextAreaElement>('textarea[aria-label="正式题名"]') ?? null);
        }} />
      <details ref={manualDetails} className="metadata-manual"><summary>手动编辑</summary>
      <button type="button" disabled={disabled || refreshing || processing} onClick={() => void refresh()}>{refreshing ? '正在加入队列…' : '重新识别论文信息'}</button>
      <form onSubmit={event => { event.preventDefault(); void save('formal'); }}><fieldset disabled={busy} className="metadata-reference-fields" aria-describedby={saveError?.kind === 'formal' ? feedbackId + '-formal' : undefined}>
        <label>正式题名<textarea aria-label="正式题名" value={draft.bibliographicTitle ?? ''} rows={3} onChange={event => change(formalTitlePatch(event.target.value))} /></label>
        <label>作者（用分号分隔）<input aria-label="作者（用分号分隔）" value={draft.authors ?? ''} onChange={event => change(plainAuthorsPatch(draft, event.target.value))} /></label>
        <label>期刊 / 会议<input aria-label="期刊 / 会议" value={draft.venue ?? ''} onChange={event => change({ venue: event.target.value })} /></label>
        <label>年份<input aria-label="年份" type="number" min="1" max="9999" value={draft.year ?? ''} onChange={event => change({ year: event.target.value ? Number(event.target.value) : null })} /></label>
        <label>DOI<input aria-label="DOI" value={draft.doi ?? ''} onChange={event => change({ doi: event.target.value })} /></label>
        <label>文献类型<select aria-label="文献类型" value={details.type} onChange={event => changeDetails({ type: event.target.value as BibliographicDetails['type'] })}>{Object.entries(bibliographyTypeNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        <label>出版版本<select aria-label="出版版本" value={details.version} onChange={event => changeDetails({ version: event.target.value as BibliographicDetails['version'] })}>{Object.entries(bibliographyVersionNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        <div className="field-pair"><label>卷<input aria-label="卷" value={details.volume} onChange={event => changeDetails({ volume: event.target.value })} /></label><label>期<input aria-label="期" value={details.issue} onChange={event => changeDetails({ issue: event.target.value })} /></label></div>
        <label>页码 / 文章号<input aria-label="页码 / 文章号" value={details.pages} onChange={event => changeDetails({ pages: event.target.value })} /></label>
        <label>出版社<input aria-label="出版社" value={details.publisher} onChange={event => changeDetails({ publisher: event.target.value })} /></label>
        <label>文献链接<input aria-label="文献链接" type="url" onInvalid={() => { if (referenceDetails.current) referenceDetails.current.open = true; if (manualDetails.current) manualDetails.current.open = true; }} value={details.url} onChange={event => changeDetails({ url: event.target.value })} /></label>
      <div ref={authorEditor} className="metadata-structured-authors" aria-label="有序作者编辑"><strong>有序作者</strong>
        {!details.authors.length && <p className="metadata-author-empty">尚无结构化作者；保留上方原文，不按逗号猜分姓名。</p>}
        {details.authors.map((author, index) => <div className="metadata-author-row" key={index}>
          <label>作者 {index + 1}<select aria-label={'作者 ' + (index + 1) + ' 类型'} value={author.literal === undefined ? 'person' : 'literal'} onChange={e => changeAuthors(details.authors.map((item, at) => at === index ? e.target.value === 'literal' ? { literal: formatBibliographicAuthors([item]) } : { family: item.literal ?? '', given: '' } : item))}><option value="person">个人姓名</option><option value="literal">机构 / 完整姓名</option></select></label>
          {author.literal !== undefined ? <label>完整姓名<input aria-label={'作者 ' + (index + 1) + ' 完整姓名'} aria-invalid={(saveError?.field === 'authors' && !author.literal?.trim() && !author.given?.trim() && !author.family?.trim()) || undefined} aria-describedby={saveError?.field === 'authors' ? feedbackId + '-formal' : undefined} value={author.literal} onChange={e => changeAuthors(details.authors.map((item, at) => at === index ? { literal: e.target.value } : item))} /></label> : <div className="field-pair"><label>姓<input aria-label={'作者 ' + (index + 1) + ' 姓'} aria-invalid={(saveError?.field === 'authors' && !author.given?.trim() && !author.family?.trim()) || undefined} aria-describedby={saveError?.field === 'authors' ? feedbackId + '-formal' : undefined} value={author.family ?? ''} onChange={e => changeAuthors(details.authors.map((item, at) => at === index ? { ...item, family: e.target.value } : item))} /></label><label>名<input aria-label={'作者 ' + (index + 1) + ' 名'} aria-invalid={(saveError?.field === 'authors' && !author.given?.trim() && !author.family?.trim()) || undefined} aria-describedby={saveError?.field === 'authors' ? feedbackId + '-formal' : undefined} value={author.given ?? ''} onChange={e => changeAuthors(details.authors.map((item, at) => at === index ? { ...item, given: e.target.value } : item))} /></label></div>}
          <div className="metadata-author-controls">
            <button type="button" aria-label={'上移作者 ' + (index + 1)} disabled={busy || index === 0} onClick={() => { const authors = [...details.authors]; [authors[index - 1], authors[index]] = [authors[index], authors[index - 1]]; changeAuthors(authors); }}>上移</button>
            <button type="button" aria-label={'下移作者 ' + (index + 1)} disabled={busy || index === details.authors.length - 1} onClick={() => { const authors = [...details.authors]; [authors[index], authors[index + 1]] = [authors[index + 1], authors[index]]; changeAuthors(authors); }}>下移</button>
            <button type="button" aria-label={'移除作者 ' + (index + 1)} onClick={event => {
              const focus = createFocusHandoff(event.currentTarget); changeAuthors(details.authors.filter((_item, at) => at !== index));
              focus.complete(() => { const rows = authorEditor.current?.querySelectorAll<HTMLElement>('.metadata-author-row'); return rows?.[Math.min(index, rows.length - 1)]?.querySelector<HTMLInputElement>('input') ?? addAuthor.current; });
            }}>移除</button>
          </div>
        </div>)}
        <button ref={addAuthor} type="button" onClick={() => changeAuthors([...details.authors, { literal: '' }])}>添加作者</button>
      </div>

        <button className="primary" disabled={busy || !formalFields.some(key => touched.current.has(key))}>保存论文信息</button>
        {feedback('formal')}
      </fieldset></form>
      </details>
    </details>
  </div>;
}
export function NotesEditor({ paperId, notes, api, onChanged, reportError, disabled, onDirtyChange, onSavingChange }: EditorProps & { paperId: string; notes: Note[] }) {
  const confirmAction = useConfirm();
  const [text, setText] = useState(''); const [noteId, setNoteId] = useState<string | undefined>(); const [saving, setSaving] = useState(false); const lock = useRef(false);
  const textarea = useRef<HTMLTextAreaElement>(null); const editTrigger = useRef<HTMLElement | null>(null);
  const [invalid, setInvalid] = useState(false);
  const feedbackId = useId(); const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const originalText = notes.find(n => n.id === noteId)?.text ?? '';
  const dirty = text !== originalText;
  const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
  const fail = (message: string) => { setFeedback({ text: message, error: true }); reportError(message); };
  const changeText = (value: string) => { if (lock.current) return; setText(value); setFeedback(null); setInvalid(false); onDirtyChange(value !== originalText); };
  const clear = () => { setText(''); setNoteId(undefined); setInvalid(false); onDirtyChange(false); };
  return <div className="notes-editor"><form onSubmit={async event => {
    event.preventDefault(); if (lock.current || disabled || !text.trim()) return;
    const focus = createFocusHandoff(document.activeElement instanceof HTMLElement && event.currentTarget.contains(document.activeElement) ? document.activeElement : event.currentTarget); let saved = false;
    lock.current = true; setSaving(true); onSavingChange(true); setFeedback(null);
    try {
      await api.saveNote(paperId, text, noteId); // Clear before refresh; refresh failure must not retry the insert.
      clear(); saved = true; setFeedback({ text: '笔记已保存', error: false });
      try { await onChanged(); } catch (cause) { fail('笔记已保存，但列表刷新失败：' + errorMessage(cause)); }
    } catch (cause) { fail(errorMessage(cause)); }
    finally {
      lock.current = false; setSaving(false); onSavingChange(false);
      if (saved) focus.complete(() => textarea.current); else focus.cancel();
    }
  }}><fieldset disabled={saving || disabled}><label htmlFor="paper-note">{noteId ? '编辑论文笔记' : '记录你的理解'}<textarea ref={textarea} aria-invalid={invalid || undefined} onInvalid={() => { setInvalid(true); setFeedback({ text: '请填写笔记内容。', error: true }); }} aria-label={noteId ? '编辑论文笔记' : '记录你的理解'} aria-describedby={feedback ? feedbackId : undefined} id="paper-note" rows={6} placeholder="写下笔记…" value={text} onChange={event => changeText(event.target.value)} required /></label><div><button className="primary" disabled={!text.trim()}>{saving ? '保存中…' : '保存笔记'}</button>{noteId && <button type="button" onClick={async event => {
    const focus = createFocusHandoff(event.currentTarget);
    if (dirty && !await confirmAction({ title: '放弃笔记修改？', message: '当前修改还没有保存。', confirmLabel: '放弃修改', danger: true })) { focus.cancel(); return; }
    clear(); setFeedback(null); focus.complete(() => editTrigger.current?.isConnected ? editTrigger.current : textarea.current);
  }}>取消编辑</button>}</div></fieldset></form>
    {feedback && <p id={feedbackId} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {notes.map(note => <article className="note-card" key={note.id}><time>{new Date(note.updatedAt).toLocaleDateString('zh-CN')}</time><p>{note.text}</p><div><button type="button" disabled={saving || disabled} onClick={async event => {
      if (lock.current || disabled) return;
      const origin = event.currentTarget; const focus = createFocusHandoff(origin);
      if (dirty && !await confirmAction({ title: '切换笔记？', message: '当前未保存的草稿将被放弃。', confirmLabel: '放弃并切换', danger: true })) { focus.cancel(); return; }
      editTrigger.current = origin; setNoteId(note.id); setText(note.text); setFeedback(null); setInvalid(false); onDirtyChange(false); focus.complete(() => textarea.current);
    }}>编辑</button><button type="button" disabled={saving || disabled} onClick={async event => {
      if (lock.current || disabled) return;
      const origin = event.currentTarget; const focus = createFocusHandoff(origin);
      const target = nextCardTarget(origin, '.note-card', () => textarea.current);
      if (!await confirmAction({ title: '删除笔记？', message: '这篇笔记将被删除，无法恢复。', confirmLabel: '删除笔记', danger: true })) { focus.cancel(); return; }
      lock.current = true; setSaving(true); onSavingChange(true); setFeedback(null); let removed = false;
      try {
        await api.deleteNote(note.id); removed = true; if (noteId === note.id) clear(); setFeedback({ text: '笔记已删除', error: false });
        try { await onChanged(); } catch (cause) { fail('笔记已删除，但列表刷新失败：' + errorMessage(cause)); }
      } catch (cause) { fail(errorMessage(cause)); }
      finally {
        lock.current = false; setSaving(false); onSavingChange(false);
        if (removed) focus.complete(() => origin.isConnected ? origin : target()); else focus.cancel();
      }
    }}>删除</button></div></article>)}{!notes.length && <p className="quiet">无笔记</p>}</div>;
}
export function TopicNotesEditor({ collectionId, collectionName, notes, query, api, onChanged, reportError, disabled, onDirtyChange, onSavingChange }: EditorProps & { collectionId: string; collectionName: string; notes: TopicNote[]; query: string }) {
  const confirmAction = useConfirm();
  const [title, setTitle] = useState(''); const [text, setText] = useState(''); const [noteId, setNoteId] = useState<string | undefined>();
  const [saving, setSaving] = useState(false); const [message, setMessage] = useState(''); const [error, setError] = useState(false); const lock = useRef(false); const dirty = useRef(false);
  const [titleInvalid, setTitleInvalid] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null); const editTrigger = useRef<HTMLElement | null>(null); const messageId = useId();
  const original = useRef({ title: '', text: '' });
  const clear = () => { setTitle(''); setText(''); setNoteId(undefined); setTitleInvalid(false); original.current = { title: '', text: '' }; dirty.current = false; onDirtyChange(false); };
  const fail = (message: string) => { setMessage(message); setError(true); reportError(message); };
  const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
  const change = (nextTitle: string, nextText: string) => {
    if (lock.current) return;
    setTitle(nextTitle); setText(nextText); setTitleInvalid(false); setMessage(''); setError(false); dirty.current = nextTitle !== original.current.title || nextText !== original.current.text; onDirtyChange(dirty.current);
  };
  const visibleNotes = notes.filter(note => query.trim().toLocaleLowerCase().split(/\s+/).every(term => (note.title + ' ' + note.text).toLocaleLowerCase().includes(term)));
  return <section className="topic-notes" aria-label="专题笔记"><div className="topic-heading"><div><h2>专题笔记</h2></div><span>{notes.length} 条笔记</span></div>
    <form onSubmit={async event => {
      event.preventDefault(); if (lock.current || disabled || !title.trim()) return;
      const focus = createFocusHandoff(document.activeElement instanceof HTMLElement && event.currentTarget.contains(document.activeElement) ? document.activeElement : event.currentTarget); let saved = false;
      lock.current = true; setSaving(true); onSavingChange(true); setMessage(''); setError(false);
      try {
        await api.saveTopicNote(collectionId, title, text, noteId); clear(); saved = true; setMessage('已保存');
        try { await onChanged(); } catch (cause) { fail('专题笔记已保存，但列表刷新失败：' + errorMessage(cause)); }
      } catch (cause) { fail(errorMessage(cause)); }
      finally { lock.current = false; setSaving(false); onSavingChange(false); if (saved) focus.complete(() => titleInput.current); else focus.cancel(); }
    }}><fieldset disabled={saving || disabled}><label htmlFor={'topic-title-' + collectionId}>专题笔记标题<input ref={titleInput} aria-invalid={titleInvalid || undefined} onInvalid={() => { setTitleInvalid(true); setMessage('请填写专题笔记标题。'); setError(true); }} id={'topic-title-' + collectionId} aria-label="专题笔记标题" aria-describedby={message ? messageId : undefined} value={title} maxLength={10000} placeholder="笔记标题" required onChange={event => change(event.target.value, text)} /></label><label htmlFor={'topic-text-' + collectionId}>专题笔记正文<textarea id={'topic-text-' + collectionId} aria-label="专题笔记正文" aria-describedby={message ? messageId : undefined} rows={4} value={text} maxLength={1000000} placeholder="写下专题笔记…" onChange={event => change(title, event.target.value)} /></label><div className="topic-actions"><button className="primary" disabled={!title.trim()}>{saving ? '专题笔记保存中…' : '保存专题笔记'}</button>{(noteId || title || text) && <button type="button" onClick={async event => {
      const focus = createFocusHandoff(event.currentTarget);
      if (dirty.current && !await confirmAction({ title: '放弃专题笔记？', message: '当前草稿还没有保存。', confirmLabel: '放弃草稿', danger: true })) { focus.cancel(); return; }
      clear(); setMessage(''); setError(false); focus.complete(() => editTrigger.current?.isConnected ? editTrigger.current : titleInput.current);
    }}>取消专题笔记编辑</button>}</div></fieldset></form><p id={messageId} className="topic-save-state" role={error ? 'alert' : 'status'}>{message}</p>
    <div className="topic-note-list">{visibleNotes.map(note => <article key={note.id}><div className="topic-note-heading"><h3>{note.title}</h3><time dateTime={note.updatedAt}>{new Date(note.updatedAt).toLocaleDateString('zh-CN')}</time></div><p>{note.text}</p><div><button type="button" disabled={saving || disabled} onClick={async event => {
      if (lock.current || disabled) return;
      const origin = event.currentTarget; const focus = createFocusHandoff(origin);
      if (dirty.current && !await confirmAction({ title: '切换专题笔记？', message: '当前未保存的草稿将被放弃。', confirmLabel: '放弃并切换', danger: true })) { focus.cancel(); return; }
      editTrigger.current = origin; setNoteId(note.id); setTitle(note.title); setText(note.text); setTitleInvalid(false); original.current = { title: note.title, text: note.text }; dirty.current = false; onDirtyChange(false); setMessage(''); setError(false); focus.complete(() => titleInput.current);
    }}>编辑专题笔记</button><button type="button" className="danger" disabled={saving || disabled} onClick={async event => {
      if (lock.current || disabled) return;
      const origin = event.currentTarget; const focus = createFocusHandoff(origin); const target = nextCardTarget(origin, 'article', () => titleInput.current);
      if (!await confirmAction({ title: '删除专题笔记？', message: noteId === note.id && dirty.current ? '这条笔记及未保存的修改将被删除，无法恢复。' : '这条笔记将被删除，无法恢复。', confirmLabel: '删除笔记', danger: true })) { focus.cancel(); return; }
      lock.current = true; setSaving(true); onSavingChange(true); setMessage(''); setError(false); let removed = false;
      try {
        await api.deleteTopicNote(note.id); removed = true; if (noteId === note.id) clear(); setMessage('已删除');
        try { await onChanged(); } catch (cause) { fail('专题笔记已删除，但列表刷新失败：' + errorMessage(cause)); }
      } catch (cause) { fail(errorMessage(cause)); }
      finally { lock.current = false; setSaving(false); onSavingChange(false); if (removed) focus.complete(() => origin.isConnected ? origin : target()); else focus.cancel(); }
    }}>删除专题笔记</button></div></article>)}</div>{!visibleNotes.length && <p className="quiet">{notes.length ? '无匹配笔记' : '无笔记'}</p>}
  </section>;
}


