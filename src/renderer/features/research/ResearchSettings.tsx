import { useEffect, useId, useRef, useState } from 'react';
import type { QiduAPI, ResearchSettings as Settings } from '../../../shared/contracts';
import { HelpTip } from '../../components/HelpTip';
import { easyScholarKeyError } from './publication-model';
import './research.css';

export function ResearchSettings({ api, disabled, embedded = false, onBusyChange }: { api: QiduAPI; disabled: boolean; embedded?: boolean; onBusyChange(value: boolean): void }) {
  const [expanded, setExpanded] = useState(embedded);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [key, setKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<'save' | 'clear' | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const [keyInvalid, setKeyInvalid] = useState(false);
  const messageId = useId();
  const [reload, setReload] = useState(0);
  const mounted = useRef(true);
  const lock = useRef(false);
  const noteId = useId();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!expanded) return;
    let ignore = false;
    setLoading(true); setMessage(''); setError(false); setKeyInvalid(false);
    void api.researchSettings().then(value => { if (!ignore) setSettings(value); }).catch(() => {
      if (!ignore) { setSettings(null); setError(true); setMessage('无法读取密钥配置状态，请重试。'); }
    }).finally(() => { if (!ignore) setLoading(false); });
    return () => { ignore = true; };
  }, [api, expanded, reload]);
  const save = async (clear: boolean) => {
    if (disabled || loading || lock.current || !settings || (!clear && !settings.secureStorageAvailable)) return;
    const problem = clear ? '' : easyScholarKeyError(key);
    if (problem) { setError(true); setKeyInvalid(true); setMessage(problem); return; }
    setKeyInvalid(false);
    lock.current = true; setSaving(clear ? 'clear' : 'save'); onBusyChange(true); setError(false); setMessage('');
    const value = clear ? '' : key;
    // Never prefill a stored secret, persist it in browser storage, or print an IPC failure that could echo it.
    setKey('');
    try {
      const updated = await api.setEasyScholarKey(value);
      if (mounted.current) { setSettings(updated); setMessage(clear ? '已清除 easyScholar 密钥。' : '已保存，将自动补全期刊级别。'); }
    } catch {
      if (mounted.current) { setError(true); setMessage(clear ? '清除密钥失败，请重试。' : '保存密钥失败，请检查系统安全存储后重新输入。'); }
    } finally { lock.current = false; if (mounted.current) setSaving(null); onBusyChange(false); }
  };
  const openProvider = async () => {
    if (disabled || lock.current) return;
    lock.current = true; onBusyChange(true); setError(false); setMessage(''); setKeyInvalid(false);
    try { await api.openResearchResource('easyscholar'); }
    catch { if (mounted.current) { setError(true); setMessage('未能打开 easyScholar 官网，请稍后重试。'); } }
    finally { lock.current = false; onBusyChange(false); }
  };
  const blocked = disabled || loading || saving !== null;
  const securityHint = '学术搜索无需密钥。期刊分区使用 easyScholar；密钥仅存于本机系统安全存储，不随文献备份导出，不回显已保存的密钥；同刊自动复用缓存。';
  const content = (
    <>
      {!embedded && <p className="research-note" id={noteId}>{securityHint}</p>}
      {loading && <p className="research-note" role="status">正在读取配置状态…</p>}
      {!loading && settings && <>
        {!embedded && (
          <div className="qidu-settings-kv-row">
            <span className={'qidu-settings-pill ' + (settings.easyScholarConfigured ? 'is-ok' : 'is-muted')}>
              easyScholar：{settings.easyScholarConfigured ? '已配置密钥' : '未配置密钥'}
            </span>
            <span className={'qidu-settings-pill ' + (settings.secureStorageAvailable ? 'is-ok' : 'is-warn')}>
              系统安全存储：{settings.secureStorageAvailable ? '可用' : '不可用'}
            </span>
          </div>
        )}
        {settings.message && <p className="research-note">{settings.message}</p>}
        {!settings.secureStorageAvailable && <p className="research-note research-error" role="alert">当前系统无法安全保存密钥，已停用输入与保存；不会改用明文存储。</p>}
      </>}
      <form onSubmit={event => { event.preventDefault(); void save(false); }} aria-label="easyScholar 密钥配置">
        <label>easyScholar 密钥<input type="password" aria-label="easyScholar 密钥" aria-invalid={keyInvalid || undefined} aria-describedby={keyInvalid ? noteId + ' ' + messageId : noteId} value={key} maxLength={256} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={blocked || !settings?.secureStorageAvailable} placeholder={settings?.easyScholarConfigured ? '输入新密钥以替换（已存密钥不回显）' : '输入 easyScholar 密钥'} onChange={event => { setKey(event.target.value); setKeyInvalid(false); setMessage(''); setError(false); }} /></label>
        <div className="research-actions">
          <button type="submit" className="primary" disabled={blocked || !settings?.secureStorageAvailable || !key}>{saving === 'save' ? '正在保存…' : '保存密钥'}</button>
          <button type="button" disabled={blocked || !settings?.easyScholarConfigured} onClick={() => void save(true)}>{saving === 'clear' ? '正在清除…' : '清除已保存密钥'}</button>
          <button type="button" disabled={blocked} onClick={() => void openProvider()}>easyScholar 官网</button>
          {!settings && !loading && <button type="button" disabled={disabled} onClick={() => setReload(value => value + 1)}>重新读取配置</button>}
        </div>
      </form>
      {message && <p id={messageId} className={error ? 'research-note research-error' : 'research-note'} role={error ? 'alert' : 'status'}>{message}</p>}
    </>
  );

  if (embedded) {
    return (
      <section className="qidu-settings-card research-settings is-embedded" aria-label="学术服务与期刊分区">
        <div className="qidu-settings-card-head">
          <h4>
            easyScholar 期刊分区
            <HelpTip id={noteId} text={securityHint} align="left" />
          </h4>
          {settings && (
            <span className={'qidu-settings-pill ' + (settings.easyScholarConfigured ? 'is-ok' : 'is-muted')}>
              {settings.easyScholarConfigured ? '已启用' : '未配置'}
            </span>
          )}
        </div>
        {content}
      </section>
    );
  }

  return <details className="research-settings" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>学术服务与密钥</summary>
    {content}
  </details>;
}
