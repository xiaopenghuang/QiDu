import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AGENT_SKILLS } from '../../../shared/agent';
import type {
  AgentChatMessage,
  AgentCitation,
  AgentPendingApproval,
  AgentScope,
  AgentSkillId,
  AgentStreamEvent,
  AgentToolStep,
  QiduAPI,
} from '../../../shared/contracts';
import qiduAgentIconUrl from '../../assets/qidu-agent-icon.png';
import './agent.css';

function cleanError(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error)) return fallback;
  return cause.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim() || fallback;
}

const TOOL_STATUS_LABELS: Record<AgentToolStep['status'], string> = {
  running: '执行中…',
  awaiting_approval: '等待批准',
  approved: '已批准',
  rejected: '已拒绝',
  done: '已完成',
  error: '失败',
};

const SKILL_ICONS: Record<AgentSkillId, ReactNode> = {
  'deep-read': <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H12v18H6.5A2.5 2.5 0 0 1 4 18.5zM20 5.5A2.5 2.5 0 0 0 17.5 3H12v18h5.5a2.5 2.5 0 0 0 2.5-2.5z" />,
  'compare-matrix': <><rect x="3.5" y="4" width="17" height="16" rx="2" /><path d="M3.5 9.5h17M10.5 9.5V20" /></>,
  critique: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5M11 8v3M11 14h.01" /></>,
  'literature-review': <><path d="M6 3.5h9l4 4V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z" /><path d="M15 3.5V8h4M8.5 12h7M8.5 16h5" /></>,
};

export interface AgentChatViewProps {
  api: QiduAPI;
  scope: AgentScope;
  sessionId: string | null;
  compact?: boolean;
  disabled?: boolean;
  scopeLabel: string;
  libraryStats?: { papers: number; collections: number };
  currentModel?: string;
  onSessionResolved?(sessionId: string): void;
  onLibraryMutated?(): void;
  onOpenCitation(citation: AgentCitation): void;
  onCopyText?(text: string): void;
  onSaveToNote?(heading: string, content: string): void;
  onOpenSettings?(): void;
}

export function AgentChatView({
  api, scope, sessionId, compact = false, disabled = false, scopeLabel, libraryStats, currentModel,
  onSessionResolved, onLibraryMutated, onOpenCitation, onCopyText, onSaveToNote, onOpenSettings,
}: AgentChatViewProps) {
  const [messages, setMessages] = useState<AgentChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [activeSkill, setActiveSkill] = useState<AgentSkillId | undefined>(undefined);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [streamingModel, setStreamingModel] = useState('');
  const [liveTools, setLiveTools] = useState<AgentToolStep[]>([]);
  const [pendingApproval, setPendingApproval] = useState<AgentPendingApproval | null>(null);
  const [error, setError] = useState('');
  const activeRunIdRef = useRef<string | null>(null);
  const sessionIdRef = useRef<string | null>(sessionId);
  const bottomRef = useRef<HTMLDivElement>(null);

  activeRunIdRef.current = activeRunId;
  sessionIdRef.current = sessionId;

  useEffect(() => {
    let cancelled = false;
    setError('');
    if (!sessionId) {
      setMessages([]);
      return;
    }
    void api.agentGetSession(sessionId).then(detail => {
      if (cancelled) return;
      setMessages(detail?.messages ?? []);
    }).catch(() => {
      if (!cancelled) setMessages([]);
    });
    return () => { cancelled = true; };
  }, [api, sessionId]);

  useEffect(() => {
    return api.onAgentEvent((event: AgentStreamEvent) => {
      const currentRun = activeRunIdRef.current;
      const currentSession = sessionIdRef.current;
      if (currentRun && event.runId !== currentRun) return;
      if (!currentRun && currentSession && event.sessionId !== currentSession) return;

      switch (event.type) {
        case 'run_started':
          setActiveRunId(event.runId);
          setStreamingModel(event.model);
          setStreamingText('');
          setLiveTools([]);
          setPendingApproval(null);
          setError('');
          setMessages(prev => (prev.some(m => m.id === event.userMessage.id) ? prev : [...prev, event.userMessage]));
          if (event.sessionId !== sessionIdRef.current) onSessionResolved?.(event.sessionId);
          break;
        case 'text_delta':
          setStreamingText(prev => prev + event.delta);
          break;
        case 'tool_start':
          setLiveTools(prev => {
            const exists = prev.some(t => t.id === event.step.id);
            return exists ? prev.map(t => (t.id === event.step.id ? event.step : t)) : [...prev, event.step];
          });
          break;
        case 'tool_approval_required':
          setPendingApproval(event.approval);
          break;
        case 'tool_result':
          setPendingApproval(prev => (prev?.toolCallId === event.step.id ? null : prev));
          setLiveTools(prev => prev.map(t => (t.id === event.step.id ? event.step : t)));
          break;
        case 'run_finished':
          setActiveRunId(null);
          setStreamingText('');
          setLiveTools([]);
          setPendingApproval(null);
          setMessages(prev => (prev.some(m => m.id === event.message.id) ? prev : [...prev, event.message]));
          if (event.mutatedLibrary) onLibraryMutated?.();
          break;
        case 'run_error':
          setActiveRunId(null);
          setStreamingText('');
          setLiveTools([]);
          setPendingApproval(null);
          if (!event.aborted) setError(event.error);
          break;
      }
    });
  }, [api, onLibraryMutated, onSessionResolved]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, streamingText, liveTools.length, pendingApproval]);

  const send = useCallback(async (overrideText?: string, overrideSkill?: AgentSkillId) => {
    const text = (overrideText ?? input).trim();
    if (!text || activeRunIdRef.current || disabled) return;
    const skillToUse = overrideSkill ?? activeSkill;
    setError('');
    setInput('');
    setStreamingText('');
    setLiveTools([]);
    setPendingApproval(null);
    try {
      const started = await api.agentSendMessage({
        sessionId: sessionIdRef.current ?? undefined,
        scope,
        message: text,
        ...(skillToUse ? { skillId: skillToUse } : {}),
      });
      setActiveRunId(started.runId);
      if (started.sessionId !== sessionIdRef.current) onSessionResolved?.(started.sessionId);
    } catch (cause) {
      setActiveRunId(null);
      setInput(text);
      setError(cleanError(cause, '启动科研智能体失败，请检查 Agent 模型配置'));
    }
  }, [activeSkill, api, disabled, input, onSessionResolved, scope]);

  const resolveApproval = async (approved: boolean) => {
    if (!pendingApproval) return;
    const current = pendingApproval;
    setPendingApproval(null);
    try {
      await api.agentResolveApproval({ runId: current.runId, approvalId: current.approvalId, approved });
    } catch (cause) {
      setError(cleanError(cause, '提交审批结果失败'));
    }
  };

  const stopRun = async () => {
    if (!activeRunId) return;
    try { await api.agentAbortRun(activeRunId); } catch { /* ignore */ }
  };

  const busy = activeRunId !== null || disabled;
  const isEmpty = messages.length === 0 && !activeRunId;

  return (
    <div className={'agent-chat' + (compact ? ' is-compact' : '') + (isEmpty ? ' is-home' : '')} aria-label="专属科研智能体对话">
      <div className="agent-chat-messages" role="log" aria-live="polite">
        {isEmpty && (
          <div className={'agent-hero' + (compact ? ' is-compact' : '')}>
            <div className="agent-hero-head">
              <img
                className="agent-hero-logo"
                src={qiduAgentIconUrl}
                alt=""
                width={compact ? 36 : 48}
                height={compact ? 36 : 48}
              />
              <div>
                <h2>{compact ? '本篇论文科研 Agent' : '栖读科研助手'}</h2>
                <p className="agent-hero-sub">
                  {compact
                    ? `围绕《${scopeLabel}》自主翻阅原文页码与已有批注，给出可跳转溯源的学术分析。`
                    : '面向本地 PDF 文献库的专属研究智能体——先查证原文，再落笔结论，每步工具调用清晰可审计。'}
                </p>
              </div>
            </div>

            {!compact && (
              <div className="agent-hero-meta-strip">
                <span className="agent-meta-chip">当前范围：{scopeLabel}</span>
                {libraryStats && (
                  <span className="agent-meta-chip">本地库：{libraryStats.papers} 篇文献 · {libraryStats.collections} 个专题</span>
                )}
                <button type="button" className="agent-meta-chip is-action" onClick={onOpenSettings}>
                  {currentModel ? `模型：${currentModel}` : '尚未配置模型 · 去设置'}
                </button>
              </div>
            )}

            <div className="agent-skill-grid">
              {AGENT_SKILLS.map(skill => (
                <button
                  key={skill.id}
                  type="button"
                  className="agent-skill-card"
                  disabled={busy}
                  onClick={() => {
                    setActiveSkill(skill.id);
                    void send(skill.shortPrompt, skill.id);
                  }}
                >
                  <div className="agent-skill-card-top">
                    <span className="agent-skill-icon" aria-hidden="true">
                      <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                        {SKILL_ICONS[skill.id]}
                      </svg>
                    </span>
                    <strong>{skill.label}</strong>
                    <span className="agent-skill-arrow" aria-hidden="true">→</span>
                  </div>
                  <small>{skill.description}</small>
                </button>
              ))}
            </div>

            {!compact && (
              <div className="agent-trust-strip" aria-label="安全与学术边界说明">
                <span><strong>原文页码溯源</strong> · 结论附 [p.X] 点击直跳</span>
                <span><strong>本地直读</strong> · 绝不篡改原始 PDF</span>
                <span><strong>写入审批</strong> · 笔记与整理先预览后落库</span>
              </div>
            )}
          </div>
        )}

        {messages.map(msg => (
          <div key={msg.id} className={'agent-msg ' + (msg.role === 'user' ? 'agent-msg-user' : 'agent-msg-assistant')}>
            {msg.role === 'assistant' && (
              <div className="agent-msg-head">
                <span className="agent-msg-role">
                  <img className="agent-msg-avatar" src={qiduAgentIconUrl} alt="" width={16} height={16} />
                  <span>科研 Agent{msg.model ? ' · ' + msg.model : ''}</span>
                </span>
              </div>
            )}
            {msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0 && (
              <div className="agent-tools-trace" aria-label="工具执行轨迹">
                {msg.toolCalls.map(step => (
                  <div key={step.id} className="agent-tool-pill">
                    <div className="agent-tool-pill-head">
                      <span className="agent-tool-name">{step.label}</span>
                      <span className={'agent-tool-status is-' + step.status}>{TOOL_STATUS_LABELS[step.status]}</span>
                    </div>
                    {step.argsSummary && <span className="agent-tool-args">{step.argsSummary}</span>}
                    {step.resultSummary && <span className="agent-tool-result">{step.resultSummary}</span>}
                  </div>
                ))}
              </div>
            )}
            <div className="agent-msg-body">{msg.content}</div>
            {msg.role === 'assistant' && msg.citations && msg.citations.length > 0 && (
              <div className="agent-citations" aria-label="原文溯源页码">
                <span>原文出处：</span>
                {msg.citations.map((cite, idx) => (
                  <button
                    key={`${cite.paperId}:${cite.page}:${idx}`}
                    type="button"
                    className="agent-citation-chip"
                    title={`${cite.paperTitle} · 第 ${cite.page} 页`}
                    onClick={() => onOpenCitation(cite)}
                  >
                    {compact ? `p.${cite.page}` : `${cite.paperTitle.slice(0, 18)} · p.${cite.page}`}
                  </button>
                ))}
              </div>
            )}
            {msg.role === 'assistant' && (onCopyText || onSaveToNote) && (
              <div className="agent-msg-actions">
                {onCopyText && <button type="button" onClick={() => onCopyText(msg.content)}>复制回复</button>}
                {onSaveToNote && <button type="button" disabled={busy} onClick={() => onSaveToNote('科研 Agent 对话摘录', msg.content)}>转存草稿</button>}
              </div>
            )}
          </div>
        ))}

        {activeRunId && (
          <div className="agent-msg agent-msg-assistant" aria-busy="true">
            <div className="agent-msg-head">
              <span className="agent-msg-role">
                <img className="agent-msg-avatar" src={qiduAgentIconUrl} alt="" width={16} height={16} />
                <span>科研 Agent{streamingModel ? ' · ' + streamingModel : ''}</span>
              </span>
              <span>{pendingApproval ? '等待你的审批…' : '正在思考与查证…'}</span>
            </div>
            {liveTools.length > 0 && (
              <div className="agent-tools-trace" aria-label="实时工具调用">
                {liveTools.map(step => (
                  <div key={step.id} className="agent-tool-pill">
                    <div className="agent-tool-pill-head">
                      <span className="agent-tool-name">{step.label}</span>
                      <span className={'agent-tool-status is-' + step.status}>{TOOL_STATUS_LABELS[step.status]}</span>
                    </div>
                    {step.argsSummary && <span className="agent-tool-args">{step.argsSummary}</span>}
                    {step.resultSummary && <span className="agent-tool-result">{step.resultSummary}</span>}
                  </div>
                ))}
              </div>
            )}
            {pendingApproval && (
              <div className="agent-approval-card" role="region" aria-label="写入操作审批">
                <div className="agent-approval-head">
                  <strong>请求批准：{pendingApproval.label}</strong>
                  <span className="agent-approval-badge">需人工确认</span>
                </div>
                <pre className="agent-approval-preview">{pendingApproval.preview}</pre>
                <div className="agent-approval-actions">
                  <button type="button" className="primary" onClick={() => void resolveApproval(true)}>批准写入</button>
                  <button type="button" onClick={() => void resolveApproval(false)}>拒绝</button>
                </div>
              </div>
            )}
            <div className="agent-msg-body">
              {streamingText}
              <span className="agent-streaming-cursor" aria-hidden="true" />
            </div>
          </div>
        )}

        {error && (
          <div className="agent-error-box" role="alert">
            <span>{error}</span>
            {onOpenSettings && <button type="button" onClick={onOpenSettings}>打开 Agent 设置</button>}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        className="agent-composer-wrap"
        onSubmit={event => {
          event.preventDefault();
          void send();
        }}
      >
        <div className="agent-composer-card">
          <div className="agent-skill-bar" role="group" aria-label="科研技能模板">
            {AGENT_SKILLS.map(skill => (
              <button
                key={skill.id}
                type="button"
                className={'agent-skill-pill' + (activeSkill === skill.id ? ' is-active' : '')}
                aria-pressed={activeSkill === skill.id}
                title={skill.description}
                disabled={busy}
                onClick={() => setActiveSkill(current => (current === skill.id ? undefined : skill.id))}
              >
                /{skill.label}
              </button>
            ))}
          </div>
          <textarea
            rows={compact ? 2 : 3}
            value={input}
            maxLength={6000}
            disabled={disabled}
            aria-label="向科研智能体提问或下达研究任务"
            placeholder={
              compact
                ? '追问本篇论文的方法、公式、实验细节，或让 Agent 帮你整理成笔记（Ctrl+Enter）'
                : '输入你的科研问题或整理任务，例如：对比本专题下论文的数据集与核心指标，并起草专题综述（Ctrl+Enter 发送）'
            }
            onChange={event => setInput(event.target.value)}
            onKeyDown={event => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && input.trim() && !busy) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div className="agent-composer-footer">
            <span className="agent-composer-hint">
              {activeSkill ? `已启用技能：/${AGENT_SKILLS.find(s => s.id === activeSkill)?.label}` : '只读工具自动查证 · 写入工具弹窗审批'}
            </span>
            <div className="agent-composer-btns">
              {activeRunId ? (
                <button type="button" className="danger" onClick={() => void stopRun()}>停止生成</button>
              ) : (
                <button type="submit" className="primary" disabled={busy || !input.trim()}>发送</button>
              )}
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
