import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AGENT_API_PROTOCOLS, AGENT_PERMISSION_MODES } from '../../../shared/agent';
import type { AgentSettings, AgentWritePolicy, Collection, QiduAPI, QiduStorageInfo } from '../../../shared/contracts';
import { HelpTip } from '../../components/HelpTip';
import type { AppThemeMode } from '../reader/reader-preferences';
import { ResearchSettings } from '../research/ResearchSettings';
import { AgentSettingsDialog } from '../agent/AgentSettingsDialog';
import { TranslationSettings } from './TranslationSettings';
import { WatchFolderSettings } from './WatchFolderSettings';
import './library-settings.css';

interface LibrarySettingsProps {
  api: QiduAPI;
  collections?: readonly Collection[];
  open: boolean;
  busy: boolean;
  appTheme?: AppThemeMode;
  onChangeAppTheme?(next: AppThemeMode): void;
  message?: string;
  isError?: boolean;
  onClose(): void;
  onBackup(): void;
  onRestore(): void;
  onImportLegacy(): void;
}

type SettingsCategoryId = 'general' | 'storage' | 'translation' | 'research' | 'agent';

const SETTINGS_CATEGORIES: readonly {
  id: SettingsCategoryId;
  label: string;
  title: string;
  icon: ReactNode;
}[] = [
  {
    id: 'general',
    label: '外观与常规',
    title: '外观与常规',
    icon: (
      <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
      </svg>
    ),
  },
  {
    id: 'storage',
    label: '存储与备份',
    title: '存储与备份',
    icon: (
      <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <ellipse cx="12" cy="5" rx="9" ry="3" />
        <path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5" />
        <path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3" />
      </svg>
    ),
  },
  {
    id: 'translation',
    label: '翻译引擎',
    title: '翻译引擎',
    icon: (
      <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1" />
        <path d="m22 22-5-10-5 10M14 18h6" />
      </svg>
    ),
  },
  {
    id: 'research',
    label: '学术与分区',
    title: '学术与分区',
    icon: (
      <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M22 10v6M2 10l10-5 10 5-10 5z" />
        <path d="M6 12v5c3 3 9 3 12 0v-5" />
      </svg>
    ),
  },
  {
    id: 'agent',
    label: '科研 Agent',
    title: '科研 Agent',
    icon: (
      <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.4l-1.9-5.3L5 10.2l5.1-1.9L12 3z" />
      </svg>
    ),
  },
];

function cleanError(cause: unknown, fallback: string): string {
  const raw = cause instanceof Error ? cause.message : String(cause ?? '');
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim() || fallback;
}

function restoreFocus(target: HTMLElement | null) {
  if (target?.isConnected) target.focus({ preventScroll: true });
}

export function LibrarySettings({
  api,
  collections = [],
  open,
  busy: externalBusy,
  appTheme = 'light',
  onChangeAppTheme,
  message = '',
  isError = false,
  onClose,
  onBackup,
  onRestore,
  onImportLegacy,
}: LibrarySettingsProps) {
  const [category, setCategory] = useState<SettingsCategoryId>('general');
  const [researchBusy, setResearchBusy] = useState(false);
  const [translationBusy, setTranslationBusy] = useState(false);
  const [watchBusy, setWatchBusy] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const [storageInfo, setStorageInfo] = useState<QiduStorageInfo | null>(null);
  const [agentSettings, setAgentSettings] = useState<AgentSettings | null>(null);
  const [showFullAgentDialog, setShowFullAgentDialog] = useState(false);
  const [localFeedback, setLocalFeedback] = useState('');
  const [localError, setLocalError] = useState(false);

  const busy = externalBusy || researchBusy || translationBusy || watchBusy || localBusy;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const controlledCloseEvents = useRef(0);
  const notifiedClose = useRef(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;

    const focused = dialog.ownerDocument.activeElement;
    returnFocusRef.current = focused instanceof HTMLElement && !dialog.contains(focused) ? focused : null;
    notifiedClose.current = false;
    if (!dialog.open) dialog.showModal();

    return () => {
      if (dialog.open) {
        controlledCloseEvents.current += 1;
        dialog.close();
      }
      restoreFocus(returnFocusRef.current);
      returnFocusRef.current = null;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLocalFeedback('');
    setLocalError(false);
    void Promise.all([
      api.storageInfo().catch(() => null),
      api.agentSettings().catch(() => null),
    ]).then(([store, agent]) => {
      if (cancelled) return;
      if (store) setStorageInfo(store);
      if (agent) setAgentSettings(agent);
    });
    return () => { cancelled = true; };
  }, [api, open]);

  const requestClose = () => {
    if (!busy && dialogRef.current?.open) dialogRef.current.close();
  };

  const handleChangeStorage = async () => {
    if (busy) return;
    setLocalBusy(true);
    setLocalFeedback('');
    setLocalError(false);
    try {
      const res = await api.selectDataStorageDir();
      if (!res) return;
      setStorageInfo(res.info);
      setLocalFeedback(
        res.copiedEntries > 0
          ? `已复制 ${res.copiedEntries} 项数据至 ${res.info.configuredDataDir}，重启栖读后生效。`
          : `已指向 ${res.info.configuredDataDir}，重启栖读后生效。`,
      );
    } catch (cause) {
      setLocalError(true);
      setLocalFeedback(cleanError(cause, '更换存储位置失败'));
    } finally {
      setLocalBusy(false);
    }
  };

  const handleUpdateAgentPatch = async (patch: { writePolicy?: AgentWritePolicy; protectLibrary?: boolean; workspaceDir?: string }) => {
    if (busy) return;
    setLocalBusy(true);
    setLocalFeedback('');
    setLocalError(false);
    try {
      const updated = await api.updateAgentSettings(patch);
      setAgentSettings(updated);
      window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
      setLocalFeedback('已保存配置。');
    } catch (cause) {
      setLocalError(true);
      setLocalFeedback(cleanError(cause, '更新配置失败'));
    } finally {
      setLocalBusy(false);
    }
  };

  const handlePickAgentWorkspace = async () => {
    if (busy) return;
    setLocalBusy(true);
    setLocalFeedback('');
    setLocalError(false);
    try {
      const updated = await api.agentSelectWorkspaceDir();
      if (!updated) return;
      setAgentSettings(updated);
      window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
      setLocalFeedback(`已选择工作区：${updated.workspaceDir}`);
    } catch (cause) {
      setLocalError(true);
      setLocalFeedback(cleanError(cause, '选择工作区失败'));
    } finally {
      setLocalBusy(false);
    }
  };

  const activeCategory = SETTINGS_CATEGORIES.find(item => item.id === category) ?? SETTINGS_CATEGORIES[0];

  return (
    <>
      <dialog
        ref={dialogRef}
        className="library-settings qidu-settings-dialog"
        aria-label="设置"
        aria-busy={busy}
        onCancel={event => {
          event.preventDefault();
          requestClose();
        }}
        onClose={event => {
          if (controlledCloseEvents.current > 0) {
            controlledCloseEvents.current -= 1;
            return;
          }
          const dialog = event.currentTarget;
          if (!open || dialog.open || notifiedClose.current) return;
          if (busy) {
            dialog.showModal();
            return;
          }
          notifiedClose.current = true;
          restoreFocus(returnFocusRef.current);
          returnFocusRef.current = null;
          onClose();
        }}
      >
        <aside className="qidu-settings-nav" aria-label="设置分类">
          <div>
            <div className="qidu-settings-brand">
              <h2>设置</h2>
            </div>
            <div className="qidu-settings-nav-list" role="tablist" aria-orientation="vertical">
              {SETTINGS_CATEGORIES.map(item => {
                const selected = category === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className={'qidu-settings-nav-item' + (selected ? ' is-active' : '')}
                    disabled={busy}
                    onClick={() => {
                      setCategory(item.id);
                      setLocalFeedback('');
                      setLocalError(false);
                    }}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        <div className="qidu-settings-main">
          <header className="qidu-settings-main-head">
            <h3>{activeCategory.title}</h3>
            <button
              type="button"
              className="qidu-settings-close-btn"
              aria-label="关闭设置"
              title="关闭设置 (Esc)"
              disabled={busy}
              onClick={requestClose}
            >
              ×
            </button>
          </header>

          <div className="qidu-settings-scroll" role="tabpanel" aria-label={activeCategory.title}>
            {message && (
              <p className={isError ? 'settings-feedback error' : 'settings-feedback'} role={isError ? 'alert' : 'status'}>
                {message}
              </p>
            )}
            {localFeedback && (
              <p className={localError ? 'settings-feedback error' : 'settings-feedback'} role={localError ? 'alert' : 'status'}>
                {localFeedback}
              </p>
            )}

            {category === 'general' && (
              <>
                {onChangeAppTheme && (
                  <section className="qidu-settings-card" aria-label="界面外观主题">
                    <div className="qidu-settings-card-head">
                      <h4>
                        界面外观
                        <HelpTip text="切换文献库、阅读器外框与科研助手的全局主题；阅读器纸张底色可在阅读器内单独设置。" align="left" />
                      </h4>
                    </div>
                    <div className="qidu-theme-grid" role="group" aria-label="选择外观主题">
                      {([
                        { id: 'light', label: '浅色' },
                        { id: 'dark', label: '深色' },
                        { id: 'system', label: '跟随系统' },
                      ] as const).map(theme => {
                        const active = appTheme === theme.id;
                        return (
                          <button
                            key={theme.id}
                            type="button"
                            className={'qidu-theme-card' + (active ? ' is-active' : '')}
                            aria-pressed={active}
                            disabled={busy}
                            onClick={() => onChangeAppTheme(theme.id)}
                          >
                            {theme.id === 'system' ? (
                              <div className="qidu-theme-preview is-system" aria-hidden="true">
                                <div className="qidu-tp-half-light">
                                  <span className="qidu-tp-bar" />
                                  <span className="qidu-tp-line" />
                                  <span className="qidu-tp-line" />
                                </div>
                                <div className="qidu-tp-half-dark">
                                  <span className="qidu-tp-bar" />
                                  <span className="qidu-tp-line" />
                                  <span className="qidu-tp-line" />
                                </div>
                              </div>
                            ) : (
                              <div className={'qidu-theme-preview is-' + theme.id} aria-hidden="true">
                                <div className="qidu-tp-rail">
                                  <span />
                                  <span />
                                  <span />
                                </div>
                                <div className="qidu-tp-body">
                                  <span className="qidu-tp-bar" />
                                  <span className="qidu-tp-line" />
                                  <span className="qidu-tp-line short" />
                                </div>
                              </div>
                            )}
                            <div className="qidu-theme-meta">
                              <strong>{theme.label}</strong>
                              {active && <span className="qidu-theme-check" aria-hidden="true">✓</span>}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}

                <section className="qidu-settings-card" aria-label="常用快捷键">
                  <div className="qidu-settings-card-head">
                    <h4>快捷键</h4>
                  </div>
                  <div className="qidu-shortcut-grid">
                    <div className="qidu-shortcut-item"><span>划词翻译</span><kbd>T</kbd></div>
                    <div className="qidu-shortcut-item"><span>库内搜索</span><kbd>Ctrl + K</kbd></div>
                    <div className="qidu-shortcut-item"><span>页内搜索</span><kbd>Ctrl + F</kbd></div>
                    <div className="qidu-shortcut-item"><span>画布拖拽</span><kbd>Space</kbd></div>
                    <div className="qidu-shortcut-item"><span>引用论文</span><kbd>@</kbd></div>
                    <div className="qidu-shortcut-item"><span>科研技能</span><kbd>/</kbd></div>
                  </div>
                </section>
              </>
            )}

            {category === 'storage' && open && (
              <>
                {storageInfo && (
                  <section className="qidu-settings-card" aria-label="存储位置">
                    <div className="qidu-settings-card-head">
                      <h4>
                        存储位置
                        <HelpTip text="存放文献库 PDF、笔记、批注与翻译数据库。更换位置时会安全复制现有数据，不删除原文件，重启栖读后生效。" align="left" />
                      </h4>
                      <button type="button" disabled={busy} onClick={() => void handleChangeStorage()}>
                        {localBusy ? '处理中…' : '更换存储位置…'}
                      </button>
                    </div>

                    <div className="qidu-storage-paths">
                      <div className="qidu-storage-row">
                        <span>当前路径</span>
                        <code>{storageInfo.activeDataDir}</code>
                      </div>
                      {storageInfo.restartRequired && storageInfo.configuredDataDir && (
                        <div className="qidu-storage-row">
                          <span>待生效路径</span>
                          <code>{storageInfo.configuredDataDir}（重启生效）</code>
                        </div>
                      )}
                    </div>
                  </section>
                )}

                <WatchFolderSettings api={api} collections={collections} disabled={busy} embedded onBusyChange={setWatchBusy} />

                <section className="qidu-settings-card" aria-label="备份与迁移">
                  <div className="qidu-settings-card-head">
                    <h4>
                      备份与导入
                      <HelpTip text="备份包含全部 PDF、批注坐标、笔记与题录，不含本机加密保存的 API 密钥。" align="left" />
                    </h4>
                  </div>
                  <div className="qidu-action-rows">
                    <div className="qidu-action-row">
                      <div className="qidu-action-row-info">
                        <span className="qidu-action-icon" aria-hidden="true">
                          <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                          </svg>
                        </span>
                        <strong>
                          导出备份
                          <HelpTip text="将当前文献库打包为本地离线备份文件，便于留档或跨设备迁移。" />
                        </strong>
                      </div>
                      <button type="button" disabled={busy} onClick={() => { if (!busy) onBackup(); }}>备份</button>
                    </div>

                    <div className="qidu-action-row">
                      <div className="qidu-action-row-info">
                        <span className="qidu-action-icon" aria-hidden="true">
                          <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="17 8 12 3 7 8" />
                            <line x1="12" y1="3" x2="12" y2="15" />
                          </svg>
                        </span>
                        <strong>
                          恢复备份
                          <HelpTip text="校验并还原历史备份中的文献、专题、批注和笔记记录。" />
                        </strong>
                      </div>
                      <button type="button" disabled={busy} onClick={() => { if (!busy) onRestore(); }}>恢复</button>
                    </div>

                    <div className="qidu-action-row">
                      <div className="qidu-action-row-info">
                        <span className="qidu-action-icon" aria-hidden="true">
                          <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                            <polyline points="14 2 14 8 20 8" />
                            <line x1="12" y1="18" x2="12" y2="12" />
                            <line x1="9" y1="15" x2="15" y2="15" />
                          </svg>
                        </span>
                        <strong>
                          导入旧版 JSON
                          <HelpTip text="导入早期原型版本导出的 JSON 题录与文字笔记（PDF 原文需另行导入）。" />
                        </strong>
                      </div>
                      <button type="button" disabled={busy} onClick={() => { if (!busy) onImportLegacy(); }}>导入旧版 JSON</button>
                    </div>
                  </div>
                </section>
              </>
            )}

            {category === 'translation' && open && (
              <TranslationSettings api={api} disabled={busy} embedded onBusyChange={setTranslationBusy} />
            )}

            {category === 'research' && open && (
              <>
                <ResearchSettings api={api} disabled={busy} embedded onBusyChange={setResearchBusy} />
                <section className="qidu-settings-card" aria-label="内置免密钥学术数据源">
                  <div className="qidu-settings-card-head">
                    <h4>
                      免密钥数据源
                      <HelpTip text="以下数据源开箱即用，仅在触发检索或补全时请求书目接口，不上传本地 PDF。" align="left" />
                    </h4>
                    <span className="qidu-settings-pill is-ok">已就绪</span>
                  </div>
                  <div className="qidu-settings-kv-row">
                    <span className="qidu-settings-pill is-muted">OpenAlex</span>
                    <span className="qidu-settings-pill is-muted">Crossref</span>
                    <span className="qidu-settings-pill is-muted">arXiv</span>
                    <span className="qidu-settings-pill is-muted">PMLR</span>
                    <span className="qidu-settings-pill is-muted">PubMed</span>
                  </div>
                </section>
              </>
            )}

            {category === 'agent' && open && (
              <>
                <section className="qidu-settings-card" aria-label="科研 Agent 概览">
                  <div className="qidu-settings-card-head">
                    <h4>模型与连接</h4>
                    <button type="button" className="primary" disabled={busy} onClick={() => setShowFullAgentDialog(true)}>
                      详细配置…
                    </button>
                  </div>
                  <div className="qidu-agent-summary-grid">
                    <div className="qidu-agent-stat-tile">
                      <span>默认模型</span>
                      <strong title={agentSettings?.model || '未配置'}>{agentSettings?.configured ? agentSettings.model : '未配置'}</strong>
                    </div>
                    <div className="qidu-agent-stat-tile">
                      <span>接口协议</span>
                      <strong>
                        {AGENT_API_PROTOCOLS.find(p => p.id === agentSettings?.protocol)?.label ?? 'OpenAI Chat'}
                      </strong>
                    </div>
                  </div>
                </section>

                <section className="qidu-settings-card" aria-label="执行权限模式">
                  <div className="qidu-settings-card-head">
                    <h4>
                      权限模式
                      <HelpTip text="控制写入笔记、修改实验代码与执行本地命令时的审批方式。鼠标悬停具体模式可看说明。" align="left" />
                    </h4>
                  </div>
                  <div className="qidu-agent-perm-row" role="radiogroup" aria-label="选择 Agent 权限模式">
                    {AGENT_PERMISSION_MODES.map(mode => {
                      const active = (agentSettings?.writePolicy ?? 'ask') === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          title={mode.hint}
                          className={'qidu-agent-perm-btn is-' + mode.tone + (active ? ' is-active' : '')}
                          disabled={busy}
                          onClick={() => void handleUpdateAgentPatch({ writePolicy: mode.id })}
                        >
                          <span className="qidu-perm-btn-head">
                            <strong>{mode.shortLabel}</strong>
                            <HelpTip text={mode.hint} align="right" />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <label className="watch-folder-toggle">
                    <input
                      type="checkbox"
                      checked={agentSettings?.protectLibrary !== false}
                      disabled={busy}
                      onChange={event => void handleUpdateAgentPatch({ protectLibrary: event.target.checked })}
                    />
                    <span>保护原始 PDF 文献库不被命令改删</span>
                  </label>
                </section>

                <section className="qidu-settings-card" aria-label="实验工作区目录">
                  <div className="qidu-settings-card-head">
                    <h4>
                      实验工作区目录
                      <HelpTip text="存放 Agent 复现的 Python 代码、生成图表与 LaTeX 编译文件。" align="left" />
                    </h4>
                  </div>
                  <div className="qidu-settings-inline-row">
                    <input
                      type="text"
                      readOnly
                      value={agentSettings?.workspaceDir || ''}
                      placeholder="尚未选择工作区目录"
                      aria-label="实验工作区目录"
                    />
                    <button type="button" disabled={busy} onClick={() => void handlePickAgentWorkspace()}>选择目录…</button>
                    {agentSettings?.workspaceDir && (
                      <button type="button" disabled={busy} onClick={() => void handleUpdateAgentPatch({ workspaceDir: '' })}>清除</button>
                    )}
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      </dialog>

      <AgentSettingsDialog
        api={api}
        open={showFullAgentDialog}
        onClose={() => setShowFullAgentDialog(false)}
        onSaved={updated => {
          setAgentSettings(updated);
        }}
      />
    </>
  );
}
