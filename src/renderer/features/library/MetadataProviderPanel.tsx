import { useEffect, useId, useRef, useState } from 'react';
import type { PaperPatch, QiduAPI } from '../../../shared/contracts';
import { METADATA_PROVIDERS, type MetadataProviderId, type MetadataProviderResult } from '../../../shared/metadata-provider';
import { MetadataCandidates } from './MetadataCandidates';
import { adoptMetadata } from './metadata-editor';
import { createFocusHandoff } from './library-a11y';
import { initialProviderQuery, providerQueryDirty } from './metadata-provider-query';

/** Network lookup is an explicit action; candidates only become a formal-metadata draft. */
export function MetadataProviderPanel({ paperId, current, api, disabled, onAdopt, onDirtyChange, onBusyChange }: {
  paperId: string; current: PaperPatch; api: QiduAPI; disabled: boolean;
  onAdopt(patch: PaperPatch): void; onDirtyChange(dirty: boolean): void; onBusyChange(busy: boolean): void;
}) {
  const id = useId(); const [provider, setProvider] = useState<MetadataProviderId>('auto'); const [online, setOnline] = useState(false);
  const canonical = initialProviderQuery(current);
  const baseline = useRef(canonical); const query = useRef(canonical); const lookupButton = useRef<HTMLButtonElement>(null);
  const [doi, setDoi] = useState(canonical.doi); const [title, setTitle] = useState(canonical.title);
  const [confirmed, setConfirmed] = useState(false); const [result, setResult] = useState<MetadataProviderResult | null>(null);
  const [acknowledged, setAcknowledged] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const mounted = useRef(false); const lock = useRef(false); const generation = useRef(0); const dirty = useRef(false);
  const callbacks = useRef({ onDirtyChange, onBusyChange }); callbacks.current = { onDirtyChange, onBusyChange };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; callbacks.current.onDirtyChange(false); callbacks.current.onBusyChange(false); }; }, []);
  function invalidate() { generation.current++; setResult(null); setAcknowledged(false); setError(''); }
  useEffect(() => {
    if (dirty.current || lock.current || !providerQueryDirty(canonical, baseline.current)) return;
    baseline.current = canonical; query.current = canonical; setDoi(canonical.doi); setTitle(canonical.title); setConfirmed(false);
    generation.current++; setResult(null); setAcknowledged(false); setError('');
  }, [canonical.doi, canonical.title, busy, doi, title]);
  function closeCandidates() {
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focus = createFocusHandoff(origin); setResult(null); setAcknowledged(false); focus.complete(() => lookupButton.current);
  }
  function changeQuery(field: 'doi' | 'title', value: string) {
    if (lock.current || disabled) return;
    if (field === 'doi') setDoi(value); else { setTitle(value); setConfirmed(false); }
    query.current = { ...query.current, [field]: value };
    dirty.current = providerQueryDirty(query.current, baseline.current); callbacks.current.onDirtyChange(dirty.current); invalidate();
  }
  async function lookup(refresh: boolean) {
    if (lock.current || disabled) return;
    const needsTitle = provider === 'openalex' || !doi.trim();
    if (needsTitle && (!title.trim() || !confirmed)) { setError('请填写并确认论文正式题名，文件名和个人昵称不会用于检索。'); return; }
    lock.current = true; setBusy(true); callbacks.current.onBusyChange(true); setError(''); setResult(null); setAcknowledged(false);
    const request = ++generation.current;
    try {
      const found = await api.lookupMetadataWithProvider(paperId, { doi: doi.trim(), title: title.trim(), titleConfirmed: confirmed }, { provider, online, refresh });
      if (mounted.current && request === generation.current) setResult(found);
    } catch (cause) { if (mounted.current && request === generation.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { lock.current = false; if (mounted.current) { setBusy(false); callbacks.current.onBusyChange(false); } }
  }
  const queryDisabled = disabled || busy;
  return <section className="metadata-provider-panel" aria-label="元数据提供器与离线缓存" aria-busy={busy}>
    <h4>按来源核验书目信息</h4>
    <label>元数据提供器<select value={provider} disabled={queryDisabled} onChange={event => { const selected = METADATA_PROVIDERS.find(item => item.id === event.target.value); if (selected) { setProvider(selected.id); invalidate(); } }}>{METADATA_PROVIDERS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
    <p>{METADATA_PROVIDERS.find(item => item.id === provider)?.description}</p>
    <label>查询 DOI<input value={doi} maxLength={300} disabled={queryDisabled} onChange={event => changeQuery('doi', event.target.value)} /></label>
    <label>查询正式题名<input value={title} maxLength={500} disabled={queryDisabled} aria-invalid={!!error && (provider === 'openalex' || !doi.trim()) && !confirmed || undefined} aria-describedby={error ? id + '-error' : id + '-privacy'} onChange={event => changeQuery('title', event.target.value)} /></label>
    <label><input type="checkbox" checked={confirmed} disabled={queryDisabled || !title.trim()} onChange={event => { setConfirmed(event.target.checked); invalidate(); }} />我已核对这是论文正式题名，不是文件名或个人昵称</label>
    <label><input type="checkbox" checked={online} disabled={queryDisabled} onChange={event => { setOnline(event.target.checked); invalidate(); }} />允许本次查询联网</label>
    <p id={id + '-privacy'}>默认仅读取本地缓存。联网只发送 DOI 或已核对的题名，不上传 PDF；有效结果缓存 5 分钟，过期记录只供离线人工核对。</p>
    <div className="metadata-provider-actions"><button ref={lookupButton} type="button" disabled={queryDisabled} onClick={() => void lookup(false)}>{busy ? '查询中…' : online ? '联网查询（优先有效缓存）' : '读取本地缓存'}</button><button type="button" disabled={queryDisabled || !online} onClick={() => void lookup(true)}>跳过缓存重新联网查询</button></div>
    {error && <p id={id + '-error'} role="alert">{error}</p>}
    {result && <>
      <p role="status">来源：{METADATA_PROVIDERS.find(item => item.id === result.provider)?.label}；{({ network: '本次联网结果', fresh: '有效本地缓存', stale: '过期缓存，仅供人工核对', miss: '没有可用缓存或候选' })[result.cache]}{result.cachedAt ? '；缓存时间 ' + result.cachedAt : ''}{result.expiresAt ? '；有效至 ' + result.expiresAt : ''}</p>
      {!!result.warnings?.length && <label><input type="checkbox" checked={acknowledged} disabled={queryDisabled} onChange={event => setAcknowledged(event.target.checked)} />我已核对警告和来源时间，仍将候选填入草稿</label>}
      <MetadataCandidates result={result} current={current} disabled={queryDisabled || !!result.warnings?.length && !acknowledged} onClose={closeCandidates} onSelect={candidate => {
        if (lock.current || disabled) return;
        const patch = adoptMetadata(current, candidate, result.source); onAdopt(patch);
        const adopted = initialProviderQuery({ ...current, ...patch }); baseline.current = adopted; query.current = adopted; setDoi(adopted.doi); setTitle(adopted.title); setConfirmed(false);
        dirty.current = false; callbacks.current.onDirtyChange(false); setResult(null); setAcknowledged(false); }} />
    </>}
  </section>;
}
