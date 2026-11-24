import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AgentCitation, AgentScope, AgentSessionSummary, AgentSettings, Collection, Paper, QiduAPI } from '../../../shared/contracts';
import { AgentChatView } from './AgentChatView';
import { AgentSettingsDialog } from './AgentSettingsDialog';
import './agent.css';

interface ResearchAgentSceneProps {
  api: QiduAPI;
  active: boolean;
  disabled: boolean;
  papers: Paper[];
  collections: Collection[];
  onRefreshLibrary(): Promise<void>;
  onOpenPaperPage(paperId: string, page: number): void;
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
  const [scope, setScope] = useState<AgentScope>({ kind: 'library' });
  const [sessionsOpen, setSessionsOpen] = useState<boolean>(() => loadSessionsOpen());
  const [showSettings, setShowSettings] = useState(false);
  const [agentSettings, setAgentSettings] = useState<AgentSettings | null>(null);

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

  useEffect(() => {
    if (active) {
      void loadSessions();
      void loadSettings();
    }
  }, [active, loadSessions, loadSettings]);

  const scopeValue = scope.kind === 'library'
    ? 'library'
    : scope.kind === 'collection'
      ? `collection:${scope.collectionId}`
      : `paper:${scope.paperId}`;

  const scopeLabel = useMemo(() => {
    if (scope.kind === 'collection') {
      const col = collections.find(c => c.id === scope.collectionId);
      return col ? `专题「${col.name}」` : '研究专题';
    }
    if (scope.kind === 'paper') {
      const p = papers.find(item => item.id === scope.paperId);
      return p ? `《${(p.bibliographicTitle || p.title).slice(0, 26)}》` : '单篇论文';
    }
    return `全部本地文献（${papers.length} 篇）`;
  }, [collections, papers, scope]);

  const handleSelectSession = (item: AgentSessionSummary) => {
    setActiveSessionId(item.id);
    setScope(item.scope);
  };

  const handleNewSession = () => {
    setActiveSessionId(null);
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      await api.agentDeleteSession(sessionId);
      if (activeSessionId === sessionId) setActiveSessionId(null);
      await loadSessions();
    } catch { /* ignore */ }
  };

  const handleOpenCitation = (cite: AgentCitation) => {
    onOpenPaperPage(cite.paperId, cite.page);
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
          <span className="agent-topbar-sep" aria-hidden="true" />
          <div className="agent-scope-controls">
            <select
              aria-label="科研助手文献范围"
              value={scopeValue}
              disabled={disabled}
              onChange={event => {
                const val = event.target.value;
                if (val === 'library') setScope({ kind: 'library' });
                else if (val.startsWith('collection:')) setScope({ kind: 'collection', collectionId: val.slice(11) });
                else if (val.startsWith('paper:')) setScope({ kind: 'paper', paperId: val.slice(6) });
              }}
            >
              <option value="library">范围：全部本地文献（{papers.length} 篇）</option>
              {collections.length > 0 && (
                <optgroup label="按研究专题">
                  {collections.map(c => (
                    <option key={c.id} value={'collection:' + c.id}>专题：{c.name}</option>
                  ))}
                </optgroup>
              )}
              {papers.length > 0 && (
                <optgroup label="聚焦单篇文献">
                  {papers.slice(0, 40).map(p => (
                    <option key={p.id} value={'paper:' + p.id}>{(p.bibliographicTitle || p.title).slice(0, 40)}</option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
        </div>

        <div className="agent-scene-topbar-right">
          <button
            type="button"
            className={'agent-model-pill' + (agentSettings?.configured ? ' is-ready' : ' is-unconfigured')}
            title="点击配置科研 Agent 模型、接口与参数"
            onClick={() => setShowSettings(true)}
          >
            <span className="agent-model-dot" aria-hidden="true" />
            <span className="agent-model-pill-text">
              {agentSettings?.configured ? agentSettings.model : '未配置模型'}
            </span>
          </button>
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

      <div className="agent-scene-body">
        {sessionsOpen && (
          <aside className="agent-sessions-rail" aria-label="智能体会话历史">
            <div className="agent-sessions-head">
              <span>历史研究会话</span>
              <button type="button" className="agent-rail-close" aria-label="收起历史会话" onClick={() => toggleSessions(false)}>‹</button>
            </div>
            <div className="agent-sessions-list">
              {sessions.length === 0 ? (
                <p className="agent-sessions-empty">暂无历史会话，直接发起提问后会自动保存于本地。</p>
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
          </aside>
        )}

        <AgentChatView
          api={api}
          scope={scope}
          sessionId={activeSessionId}
          disabled={disabled}
          scopeLabel={scopeLabel}
          libraryStats={{ papers: papers.length, collections: collections.length }}
          currentModel={agentSettings?.configured ? agentSettings.model : undefined}
          onSessionResolved={id => {
            setActiveSessionId(id);
            void loadSessions();
          }}
          onLibraryMutated={() => {
            void onRefreshLibrary();
          }}
          onOpenCitation={handleOpenCitation}
          onOpenSettings={() => setShowSettings(true)}
        />
      </div>

      <AgentSettingsDialog
        api={api}
        open={showSettings}
        onClose={() => setShowSettings(false)}
        onSaved={updated => setAgentSettings(updated)}
      />
    </section>
  );
}
