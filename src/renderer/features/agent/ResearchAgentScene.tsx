import { useCallback, useEffect, useMemo, useState } from 'react';
import { AGENT_PERMISSION_MODES } from '../../../shared/agent';
import type { AgentCitation, AgentCustomSkill, AgentReasoningEffort, AgentScope, AgentSessionSummary, AgentSettings, AgentWritePolicy, Collection, Paper, QiduAPI } from '../../../shared/contracts';
import { AgentChatView } from './AgentChatView';
import { AgentMatrixView } from './AgentMatrixView';
import { AgentSettingsDialog } from './AgentSettingsDialog';
import './agent.css';

function compactFolderLabel(dirPath: string): string {
  const clean = dirPath.trim().replace(/[\\/]+$/, '');
  if (!clean) return '';
  const parts = clean.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return clean;
  return `${parts[0]}\\…\\${parts[parts.length - 1]}`;
}

interface ResearchAgentSceneProps {
  api: QiduAPI;
  active: boolean;
  disabled: boolean;
  papers: Paper[];
  collections: Collection[];
  onRefreshLibrary(): Promise<void>;
  onOpenPaperPage(paperId: string, page: number, sessionId?: string | null, openBilingual?: boolean): void;
}

const SESSIONS_OPEN_KEY = 'qidu.agent.sessions-open';

function loadSessionsOpen(): boolean {
  try {
    return localStorage.getItem(SESSIONS_OPEN_KEY) === 'true';
  } catch {
    return false;
  }
}

export function ResearchAgentScene({
  api, active, disabled, papers, collections, onRefreshLibrary, onOpenPaperPage,
}: ResearchAgentSceneProps) {
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'chat' | 'matrix'>('chat');
  const [scope, setScope] = useState<AgentScope>({ kind: 'library' });
  const [matrixScopeKey, setMatrixScopeKey] = useState<string>('library');
  const [sessionsOpen, setSessionsOpen] = useState<boolean>(() => loadSessionsOpen());
  const [showSettings, setShowSettings] = useState(false);
  const [agentSettings, setAgentSettings] = useState<AgentSettings | null>(null);
  const [customSkills, setCustomSkills] = useState<AgentCustomSkill[]>([]);
  const [sessionResetNonce, setSessionResetNonce] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const toggleSessions = (next?: boolean) => {
    setSessionsOpen(current => {
      const value = next ?? !current;
      try { localStorage.setItem(SESSIONS_OPEN_KEY, String(value)); } catch { /* ignore */ }
      return value;
    });
  };

  const loadSessions = useCallback(async () => {
    try {
      const list = await api.agentListSessions();
      setSessions(list);
    } catch { /* ignore */ }
  }, [api]);

  const loadSettings = useCallback(async () => {
    try {
      const data = await api.agentSettings();
      setAgentSettings(data);
    } catch { /* ignore */ }
  }, [api]);

  const loadCustomSkills = useCallback(async () => {
    try {
      const list = await api.agentListCustomSkills();
      setCustomSkills(list);
    } catch { /* ignore */ }
  }, [api]);

  useEffect(() => {
    if (active) {
      void loadSessions();
      void loadSettings();
      void loadCustomSkills();
      setRefreshNonce(n => n + 1);
    }
  }, [active, loadCustomSkills, loadSessions, loadSettings]);

  const handleSelectModel = useCallback(async (modelId: string) => {
    const clean = modelId.trim();
    if (!clean) return;
    const updated = await api.updateAgentSettings({ model: clean });
    setAgentSettings(updated);
    window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
  }, [api]);

  const handleSelectReasoning = useCallback(async (effort: AgentReasoningEffort) => {
    const updated = await api.updateAgentSettings({ reasoningEffort: effort });
    setAgentSettings(updated);
    window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
  }, [api]);

  const handleSelectWritePolicy = useCallback(async (policy: AgentWritePolicy) => {
    try {
      const updated = await api.updateAgentSettings({ writePolicy: policy });
      setAgentSettings(updated);
      window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
    } catch { /* ignore */ }
  }, [api]);

  const handlePickWorkspaceDir = useCallback(async () => {
    try {
      const updated = await api.agentSelectWorkspaceDir();
      if (updated) {
        setAgentSettings(updated);
        window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
      }
    } catch { /* ignore */ }
  }, [api]);

  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<AgentSettings>).detail;
      if (detail) setAgentSettings(detail);
    };
    window.addEventListener('qidu:agent-settings-changed', onChanged);
    return () => window.removeEventListener('qidu:agent-settings-changed', onChanged);
  }, []);

  const activePermissionMeta = useMemo(
    () => AGENT_PERMISSION_MODES.find(m => m.id === (agentSettings?.writePolicy ?? 'ask')) ?? AGENT_PERMISSION_MODES[1],
    [agentSettings?.writePolicy],
  );

  const scopeLabel = useMemo(() => {
    if (scope.kind === 'collection') {
      const col = collections.find(c => c.id === scope.collectionId);
      return col ? `专题「${col.name}」` : '研究专题';
    }
    if (scope.kind === 'paper') {
      const p = papers.find(item => item.id === scope.paperId);
      const raw = p ? (p.bibliographicTitle || p.title) : '单篇论文';
      return raw.length > 18 ? `《${raw.slice(0, 18)}…》` : `《${raw}》`;
    }
    return `全库 (${papers.length})`;
  }, [collections, papers, scope]);

  const availableModels = useMemo(() => {
    if (!agentSettings) return [];
    const list = agentSettings.availableModels ?? [];
    if (list.length > 0) return list;
    return agentSettings.model ? [agentSettings.model] : [];
  }, [agentSettings]);

  const handleSelectSession = (item: AgentSessionSummary) => {
    setActiveSessionId(item.id);
    setScope(item.scope);
  };

  const handleNewSession = () => {
    setActiveSessionId(null);
    setSessionResetNonce(n => n + 1);
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      await api.agentDeleteSession(sessionId);
      if (activeSessionId === sessionId) setActiveSessionId(null);
      await loadSessions();
    } catch { /* ignore */ }
  };

  const handleOpenCitation = (cite: AgentCitation) => {
    onOpenPaperPage(cite.paperId, cite.page, activeSessionId);
  };

  return (
    <section
      id="research-agent-scene"
      className="agent-scene"
      hidden={!active}
      inert={!active}
      aria-label="专属科研智能体工作区"
    >
      <header className="agent-scene-topbar">
        <div className="agent-scene-topbar-left">
          <div className="agent-mode-switch" role="tablist" aria-label="科研助手工作模式">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'chat'}
              className={'agent-mode-tab' + (viewMode === 'chat' ? ' is-active' : '')}
              onClick={() => setViewMode('chat')}
            >
              科研对话
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'matrix'}
              className={'agent-mode-tab' + (viewMode === 'matrix' ? ' is-active' : '')}
              onClick={() => {
                if (scope.kind === 'collection') setMatrixScopeKey(`collection:${scope.collectionId}`);
                setViewMode('matrix');
              }}
            >
              对比矩阵
            </button>
          </div>
          {viewMode === 'chat' && (
            <>
              <span className="agent-topbar-sep" aria-hidden="true" />
              <button
                type="button"
                className={'agent-topbar-icon-btn' + (sessionsOpen ? ' is-active' : '')}
                aria-label={sessionsOpen ? '收起历史会话' : '展开历史会话'}
                aria-expanded={sessionsOpen}
                title={sessionsOpen ? '收起历史会话侧栏' : '展开历史会话侧栏'}
                onClick={() => toggleSessions()}
              >
                <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <path d="M9 4v16" />
                </svg>
                <span>会话{sessions.length > 0 ? ` (${sessions.length})` : ''}</span>
              </button>
              <button
                type="button"
                className="agent-topbar-icon-btn"
                disabled={disabled}
                title="开启新研究对话"
                onClick={handleNewSession}
              >
                <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
                <span>新对话</span>
              </button>
            </>
          )}
        </div>

        <div className="agent-scene-topbar-right">
          {viewMode === 'chat' && (
            <>
              <button
                type="button"
                className={'agent-topbar-ws-pill' + (agentSettings?.workspaceDir ? ' is-set' : '')}
                title={agentSettings?.workspaceDir ? `科研实验工作区：${agentSettings.workspaceDir}（点击更换）` : '选择科研实验工作区（建议 D/E/I 等非 C 盘目录，用于复现代码、画图与编译 LaTeX）'}
                disabled={disabled}
                onClick={() => void handlePickWorkspaceDir()}
              >
                <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                </svg>
                <span>{agentSettings?.workspaceDir ? compactFolderLabel(agentSettings.workspaceDir) : '选择工作区'}</span>
              </button>

              <label className={'agent-topbar-perm-wrap is-' + activePermissionMeta.tone} title={activePermissionMeta.hint}>
                <span className="agent-perm-dot" aria-hidden="true" />
                <select
                  aria-label="切换 Agent 执行权限模式"
                  className="agent-topbar-perm-select"
                  value={agentSettings?.writePolicy ?? 'ask'}
                  disabled={disabled}
                  onChange={event => void handleSelectWritePolicy(event.target.value as AgentWritePolicy)}
                >
                  {AGENT_PERMISSION_MODES.map(mode => (
                    <option key={mode.id} value={mode.id}>{mode.shortLabel}</option>
                  ))}
                </select>
              </label>
            </>
          )}
          {!agentSettings?.configured && (
            <button
              type="button"
              className="agent-model-pill is-unconfigured"
              title="点击配置科研 Agent 模型与中转接口"
              onClick={() => setShowSettings(true)}
            >
              <span className="agent-model-dot" aria-hidden="true" />
              <span className="agent-model-pill-text">配置模型</span>
            </button>
          )}
          <button
            type="button"
            className="agent-settings-trigger"
            aria-label="打开科研 Agent 设置"
            onClick={() => setShowSettings(true)}
          >
            <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>Agent 设置</span>
          </button>
        </div>
      </header>

      {viewMode === 'chat' && agentSettings?.writePolicy === 'full' && (
        <div className="agent-full-access-banner" role="status">
          <span>
            ⚡ <strong>完全开放模式</strong>：Agent 将免审批直接读写文件与执行本机命令（文献库防误改保护：{agentSettings.protectLibrary ? '已开启' : '已关闭'}）
          </span>
          <button type="button" onClick={() => void handleSelectWritePolicy('ask')}>切回审批模式</button>
        </div>
      )}

      <div className="agent-scene-body">
        {viewMode === 'matrix' ? (
          <AgentMatrixView
            api={api}
            scopeKey={matrixScopeKey}
            papers={papers}
            collections={collections}
            configured={Boolean(agentSettings?.configured)}
            onChangeScopeKey={setMatrixScopeKey}
            onOpenPaperPage={(paperId, page) => onOpenPaperPage(paperId, page, activeSessionId)}
            onOpenSettings={() => setShowSettings(true)}
          />
        ) : (
          <>
            <aside
              className={'agent-sessions-rail' + (sessionsOpen ? ' is-open' : '')}
              aria-label="智能体会话历史"
              aria-hidden={!sessionsOpen}
              inert={!sessionsOpen}
            >
              <div className="agent-sessions-rail-inner">
                <div className="agent-sessions-head">
                  <span>历史会话</span>
                  <button type="button" className="agent-rail-close" aria-label="收起历史会话" onClick={() => toggleSessions(false)}>‹</button>
                </div>
                <div className="agent-sessions-list">
                  {sessions.length === 0 ? (
                    <p className="agent-sessions-empty">暂无历史会话，提问后会自动保存在本地。</p>
                  ) : sessions.map(item => (
                    <div key={item.id} className={'agent-session-item' + (activeSessionId === item.id ? ' is-active' : '')}>
                      <button
                        type="button"
                        className="agent-session-select"
                        title={item.title}
                        onClick={() => handleSelectSession(item)}
                      >
                        <span className="agent-session-title">{item.title}</span>
                        <span className="agent-session-meta">{item.messageCount} 条消息</span>
                      </button>
                      <button
                        type="button"
                        className="agent-session-del"
                        aria-label={'删除会话：' + item.title}
                        title="删除会话"
                        onClick={() => void handleDeleteSession(item.id)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </aside>

            <AgentChatView
              api={api}
              scope={scope}
              sessionId={activeSessionId}
              resetNonce={sessionResetNonce}
              refreshNonce={refreshNonce}
              disabled={disabled}
              scopeLabel={scopeLabel}
              papers={papers}
              collections={collections}
              customSkills={customSkills}
              currentModel={agentSettings?.configured ? agentSettings.model : undefined}
              availableModels={availableModels}
              reasoningEffort={agentSettings?.reasoningEffort ?? 'auto'}
              onSelectModel={handleSelectModel}
              onSelectReasoning={handleSelectReasoning}
              onScopeChange={setScope}
              onSessionResolved={id => {
                setActiveSessionId(id);
                void loadSessions();
              }}
              onLibraryMutated={() => {
                void onRefreshLibrary();
              }}
              onOpenCitation={handleOpenCitation}
              onOpenTranslatedPaper={(paperId, page) => onOpenPaperPage(paperId, page, activeSessionId, true)}
              onOpenSettings={() => setShowSettings(true)}
            />
          </>
        )}
      </div>

      <AgentSettingsDialog
        api={api}
        open={showSettings}
        onClose={() => setShowSettings(false)}
        onSaved={updated => {
          setAgentSettings(updated);
          setRefreshNonce(n => n + 1);
        }}
        onDataChanged={() => {
          void loadCustomSkills();
          setRefreshNonce(n => n + 1);
        }}
      />
    </section>
  );
}
