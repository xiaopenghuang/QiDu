import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AGENT_API_PROTOCOLS, AGENT_PERMISSION_MODES } from '../../../shared/agent';
import type { AgentSettings, AgentWritePolicy, Collection, QiduAPI, QiduStorageInfo } from '../../../shared/contracts';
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
  subtitle: string;
  icon: ReactNode;
}[] = [
  {
    id: 'general',
    label: '外观与常规',
    title: '外观与常规',
    subtitle: '切换全局静墨浅/深色主题，查看本地优先数据保障与常用快捷键',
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
    title: '存储、自动入库与备份',
    subtitle: '将文献库与数据库迁出 C 盘、配置监听文件夹自动导入与离线全量备份',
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
    title: '划词与全文翻译引擎',
    subtitle: '管理传统快速翻译与 AI 学术翻译接口，所有密钥均经本机系统加密存储',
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
    title: '学术检索与期刊分区服务',
    subtitle: '配置 easyScholar 期刊等级查询，OpenAlex / Crossref / arXiv 均免密钥可用',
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
    title: '科研 Agent 权限与实验工作区',
    subtitle: '快速切换 4 档执行权限、绑定非 C 盘科研工作区或打开完整模型/记忆设置',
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

  const handleMigrateStorage = async () => {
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
          ? `已将文献库与数据库（${res.copiedEntries} 项）安全复制至 ${res.info.configuredDataDir}，重启栖读后即生效（C 盘仅保留几 KB 指针）。`
          : `已将数据目录指向 ${res.info.configuredDataDir}，重启栖读后生效。`,
      );
    } catch (cause) {
      setLocalError(true);
      setLocalFeedback(cleanError(cause, '更改数据存储目录失败'));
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
      setLocalFeedback('已保存科研 Agent 运行配置。');
    } catch (cause) {
      setLocalError(true);
      setLocalFeedback(cleanError(cause, '更新科研 Agent 配置失败'));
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
      setLocalFeedback(`已绑定科研实验工作区：${updated.workspaceDir}`);
    } catch (cause) {
      setLocalError(true);
      setLocalFeedback(cleanError(cause, '选择科研实验工作区失败'));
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
              <h2>栖读设置</h2>
              <p>本地优先 · 静墨文献阅读器</p>
            </div>
            <div className="qidu-settings-nav-list" role="tablist" aria-orientation="vertical">
              {SETTINGS_CATEGORIES.map(item => {
                const selected = category === item.id;
                const showWarnDot = item.id === 'storage' && Boolean(storageInfo?.isSystemDrive);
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
                    {showWarnDot && <span className="qidu-settings-nav-dot" title="当前数据位于系统盘，可迁至非 C 盘" />}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="qidu-settings-nav-foot">
            原始 PDF 永不被篡改<br />
            密钥仅存于本机系统安全存储
          </div>
        </aside>

        <div className="qidu-settings-main">
          <header className="qidu-settings-main-head">
            <div>
              <h3>{activeCategory.title}</h3>
              <p>{activeCategory.subtitle}</p>
            </div>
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
                      <div>
                        <h4>界面外观主题</h4>
                        <p>覆盖文献库、阅读器外框与科研智能体全界面（阅读器纸张底色可单独调整）</p>
                      </div>
                    </div>
                    <div className="qidu-theme-grid" role="group" aria-label="选择外观主题">
                      {([
                        { id: 'light', label: '静墨纸白', sub: '温暖浅色纸面' },
                        { id: 'dark', label: '静墨深岩', sub: '夜间低眩光' },
                        { id: 'system', label: '跟随系统', sub: '自动适配 Windows' },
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
                              <div>
                                <strong>{theme.label}</strong>
                                <small> · {theme.sub}</small>
                              </div>
                              {active && <span className="qidu-theme-check" aria-hidden="true">✓</span>}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}

                <section className="qidu-settings-card" aria-label="常用阅读与检索快捷键">
                  <div className="qidu-settings-card-head">
                    <div>
                      <h4>高频快捷键速查</h4>
                      <p>在文献库与 PDF 阅读器中均可直接使用键盘流操作</p>
                    </div>
                  </div>
                  <div className="qidu-shortcut-grid">
                    <div className="qidu-shortcut-item"><span>划词后立即翻译</span><kbd>T</kbd></div>
                    <div className="qidu-shortcut-item"><span>PDF 页内搜索</span><kbd>Ctrl + F</kbd></div>
                    <div className="qidu-shortcut-item"><span>阅读器缩放页面</span><kbd>Ctrl + +/-</kbd></div>
                    <div className="qidu-shortcut-item"><span>按住拖拽平移画布</span><kbd>Space</kbd></div>
                    <div className="qidu-shortcut-item"><span>Agent 内引用论文/专题</span><kbd>@</kbd></div>
                    <div className="qidu-shortcut-item"><span>Agent 唤出科研技能</span><kbd>/</kbd></div>
                  </div>
                </section>
              </>
            )}

            {category === 'storage' && open && (
              <>
                {storageInfo && (
                  <section className="qidu-settings-card" aria-label="软件数据存储位置">
                    <div className="qidu-settings-card-head">
                      <div>
                        <h4>文献库与数据库存储位置</h4>
                        <p>把 PDF 附件、SQLite 笔记/批注/译文库放到非系统盘，C 盘仅保留几 KB 路径指针</p>
                      </div>
                      <span className={'qidu-settings-pill ' + (storageInfo.isSystemDrive ? 'is-warn' : 'is-ok')}>
                        {storageInfo.isSystemDrive ? '当前位于系统盘' : '已位于非系统盘'}
                      </span>
                    </div>

                    <div className="qidu-storage-paths">
                      <div className="qidu-storage-row">
                        <span>当前数据根目录</span>
                        <code>{storageInfo.activeDataDir}</code>
                      </div>
                      <div className="qidu-storage-row is-subtle">
                        <span>系统引导指针目录</span>
                        <code>{storageInfo.pointerDir}</code>
                      </div>
                      {storageInfo.restartRequired && storageInfo.configuredDataDir && (
                        <div className="qidu-storage-row">
                          <span>待生效新目录</span>
                          <code>{storageInfo.configuredDataDir}（重启栖读生效）</code>
                        </div>
                      )}
                    </div>

                    <div>
                      <button type="button" className="primary" disabled={busy} onClick={() => void handleMigrateStorage()}>
                        {localBusy ? '正在安全拷贝迁移…' : '迁移文献库与数据至非 C 盘目录…'}
                      </button>
                    </div>
                  </section>
                )}

                <WatchFolderSettings api={api} collections={collections} disabled={busy} embedded onBusyChange={setWatchBusy} />

                <section className="qidu-settings-card" aria-label="备份与迁移">
                  <div className="qidu-settings-card-head">
                    <div>
                      <h4>文献库备份、恢复与导入</h4>
                      <p>完整备份包含所有 PDF 原文、批注坐标、笔记与题录（不含加密 API 密钥）</p>
                    </div>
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
                        <div>
                          <strong>导出离线完整备份</strong>
                          <small>将当前文献库打包为本地备份文件，方便跨设备迁移或异地留档</small>
                        </div>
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
                        <div>
                          <strong>从备份文件恢复</strong>
                          <small>校验并还原历史备份中的文献、专题、批注和笔记记录</small>
                        </div>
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
                        <div>
                          <strong>导入旧版 JSON 题录</strong>
                          <small>兼容导入早期原型版本导出的 JSON 书目与笔记数据</small>
                        </div>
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
                    <div>
                      <h4>内置免密钥学术检索源</h4>
                      <p>无需申请 API Key，均在需要时通过主进程显式请求，绝不上传你的 PDF 文件</p>
                    </div>
                    <span className="qidu-settings-pill is-ok">默认就绪</span>
                  </div>
                  <div className="qidu-settings-kv-row">
                    <span className="qidu-settings-pill is-muted">OpenAlex（书目 + 双向引文脉络）</span>
                    <span className="qidu-settings-pill is-muted">Crossref（DOI 权威元数据）</span>
                    <span className="qidu-settings-pill is-muted">arXiv / PMLR / PubMed</span>
                  </div>
                </section>
              </>
            )}

            {category === 'agent' && open && (
              <>
                <section className="qidu-settings-card" aria-label="科研 Agent 当前概览">
                  <div className="qidu-settings-card-head">
                    <div>
                      <h4>推理模型与连接状态</h4>
                      <p>支持 OpenAI Chat、OpenAI Responses 与 Anthropic Messages 三种中转协议</p>
                    </div>
                    <button type="button" className="primary" disabled={busy} onClick={() => setShowFullAgentDialog(true)}>
                      配置模型、密钥与记忆库…
                    </button>
                  </div>
                  <div className="qidu-agent-summary-grid">
                    <div className="qidu-agent-stat-tile">
                      <span>当前默认模型</span>
                      <strong title={agentSettings?.model || '未配置'}>{agentSettings?.configured ? agentSettings.model : '尚未配置'}</strong>
                    </div>
                    <div className="qidu-agent-stat-tile">
                      <span>接口协议</span>
                      <strong>
                        {AGENT_API_PROTOCOLS.find(p => p.id === agentSettings?.protocol)?.label ?? 'OpenAI Chat'}
                      </strong>
                    </div>
                  </div>
                </section>

                <section className="qidu-settings-card" aria-label="Agent 权限与工作区">
                  <div className="qidu-settings-card-head">
                    <div>
                      <h4>执行权限模式</h4>
                      <p>控制写入笔记、读写实验代码文件、运行 Python / LaTeX / Shell 的审批方式</p>
                    </div>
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
                          className={'qidu-agent-perm-btn is-' + mode.tone + (active ? ' is-active' : '')}
                          disabled={busy}
                          onClick={() => void handleUpdateAgentPatch({ writePolicy: mode.id })}
                        >
                          <strong>{mode.label}</strong>
                          <small>{mode.hint}</small>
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
                    <span>保护栖读原始 PDF 文献库与内部数据库不被工作区命令直接改删</span>
                  </label>
                </section>

                <section className="qidu-settings-card" aria-label="科研实验工作区目录">
                  <div className="qidu-settings-card-head">
                    <div>
                      <h4>科研实验工作区目录（建议非 C 盘）</h4>
                      <p>存放 Agent 复现的 Python 代码、图表产物与 LaTeX 编译文件</p>
                    </div>
                  </div>
                  <div className="qidu-settings-inline-row">
                    <input
                      type="text"
                      readOnly
                      value={agentSettings?.workspaceDir || ''}
                      placeholder="尚未选择（建议选 D/E/I 盘目录）"
                      aria-label="科研实验工作区目录"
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
