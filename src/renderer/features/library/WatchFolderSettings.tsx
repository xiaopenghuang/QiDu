import { useEffect, useState } from 'react';
import type { Collection, QiduAPI, WatchFolderSettings as WatchFolderSettingsData } from '../../../shared/contracts';

interface WatchFolderSettingsProps {
  api: QiduAPI;
  collections: readonly Collection[];
  disabled: boolean;
  embedded?: boolean;
  onBusyChange?(busy: boolean): void;
}

function cleanError(cause: unknown, fallback: string): string {
  const raw = cause instanceof Error ? cause.message : String(cause ?? '');
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim() || fallback;
}

export function WatchFolderSettings({ api, collections, disabled, embedded = false, onBusyChange }: WatchFolderSettingsProps) {
  const [settings, setSettings] = useState<WatchFolderSettingsData | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [isError, setIsError] = useState(false);

  useEffect(() => {
    let ignore = false;
    void api.watchFolderSettings()
      .then(data => { if (!ignore) setSettings(data); })
      .catch(() => undefined);
    return () => { ignore = true; };
  }, [api]);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    onBusyChange?.(true);
    setFeedback('');
    setIsError(false);
    try {
      await fn();
    } catch (cause) {
      setIsError(true);
      setFeedback(cleanError(cause, '更新监听文件夹设置失败'));
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  };

  const pickFolder = () => void runAction(async () => {
    const picked = await api.selectWatchFolder();
    if (!picked) return;
    const next = await api.updateWatchFolderSettings({ folderPath: picked, enabled: true });
    setSettings(next);
    setFeedback('已开启监听：下载或放入该目录的新 PDF 将自动去重入库并建全文索引。');
  });

  const clearFolder = () => void runAction(async () => {
    const next = await api.updateWatchFolderSettings({ folderPath: '', enabled: false });
    setSettings(next);
    setFeedback('已清除监听文件夹。');
  });

  const toggleEnabled = (enabled: boolean) => void runAction(async () => {
    const next = await api.updateWatchFolderSettings({ enabled });
    setSettings(next);
    setFeedback(enabled ? '已恢复监听文件夹自动入库。' : '已暂停监听文件夹自动入库。');
  });

  const changeCollection = (collectionId: string | null) => void runAction(async () => {
    const next = await api.updateWatchFolderSettings({ collectionId });
    setSettings(next);
  });

  const locked = disabled || busy;
  const statusLabel = settings?.enabled ? '监听中' : settings?.folderPath ? '已暂停' : '未启用';
  const statusTone = settings?.enabled ? 'is-ok' : settings?.folderPath ? 'is-warn' : 'is-muted';

  const body = (
    <div className="watch-folder-body">
      <p className="watch-folder-hint">
        指定一个本地下载或收件文件夹后，放入其中的新 PDF 会在写入稳定后自动去重入库、补全元数据并排队建立全文索引（不删除原文件）。
      </p>
      <div className="watch-folder-row">
        <input
          type="text"
          readOnly
          value={settings?.folderPath || ''}
          placeholder="尚未选择监听文件夹…"
          aria-label="监听文件夹路径"
        />
        <button type="button" disabled={locked} onClick={pickFolder}>选择目录…</button>
        {settings?.folderPath && (
          <button type="button" disabled={locked} onClick={clearFolder}>清除</button>
        )}
      </div>
      <div className="watch-folder-controls">
        <label className="watch-folder-toggle">
          <input
            type="checkbox"
            checked={Boolean(settings?.enabled)}
            disabled={locked || !settings?.folderPath}
            onChange={event => toggleEnabled(event.target.checked)}
          />
          <span>启用自动监听导入</span>
        </label>
        <label className="watch-folder-col-picker">
          <span>默认归入专题</span>
          <select
            aria-label="监听导入默认专题"
            disabled={locked}
            value={settings?.collectionId ?? ''}
            onChange={event => changeCollection(event.target.value || null)}
          >
            <option value="">不归入专题</option>
            {collections.map(col => (
              <option key={col.id} value={col.id}>{col.name}</option>
            ))}
          </select>
        </label>
      </div>
      {settings && (settings.autoImportedCount > 0 || settings.lastError) && (
        <p className="watch-folder-status">
          {settings.autoImportedCount > 0 && <span>本次会话已自动导入 {settings.autoImportedCount} 篇</span>}
          {settings.lastError && <span className="watch-folder-err"> · {settings.lastError}</span>}
        </p>
      )}
      {feedback && (
        <p className={isError ? 'settings-feedback error' : 'settings-feedback'} role={isError ? 'alert' : 'status'}>
          {feedback}
        </p>
      )}
    </div>
  );

  if (embedded) {
    return (
      <section className="qidu-settings-card watch-folder-card" aria-label="自动监听文件夹导入">
        <div className="qidu-settings-card-head">
          <div>
            <h4>自动监听文件夹导入</h4>
            <p>下载器保存到指定目录的 PDF 将自动去重入库并建全文索引</p>
          </div>
          <span className={'qidu-settings-pill ' + statusTone}>{statusLabel}</span>
        </div>
        {body}
      </section>
    );
  }

  return (
    <details className="settings-section watch-folder-settings">
      <summary>
        <span>自动监听文件夹导入</span>
        <small>{statusLabel}</small>
      </summary>
      {body}
    </details>
  );
}
