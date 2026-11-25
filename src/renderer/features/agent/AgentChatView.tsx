import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { AGENT_REASONING_LEVELS, AGENT_SKILLS } from '../../../shared/agent';
import type {
  AgentChatMessage,
  AgentCitation,
  AgentPendingApproval,
  AgentReasoningEffort,
  AgentScope,
  AgentSkillId,
  AgentStreamEvent,
  AgentToolStep,
  Collection,
  Paper,
  QiduAPI,
} from '../../../shared/contracts';
import qiduAgentIconUrl from '../../assets/qidu-agent-icon.png';
import {
  buildAgentSuggestions,
  buildCyclingPlaceholders,
  buildKineticHeadlines,
  type DynamicAgentSuggestion,
} from './agent-suggestions';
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

function handleCardSpotlight(event: ReactPointerEvent<HTMLElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  event.currentTarget.style.setProperty('--mx', `${Math.round(event.clientX - rect.left)}px`);
  event.currentTarget.style.setProperty('--my', `${Math.round(event.clientY - rect.top)}px`);
}

function useTypewriter(phrases: readonly string[], enabled: boolean): string {
  const [phraseIdx, setPhraseIdx] = useState(0);
  const [charCount, setCharCount] = useState(0);
  const [deleting, setDeleting] = useState(false);

  const reducedMotion = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const current = phrases[phraseIdx % Math.max(1, phrases.length)] ?? '';

  useEffect(() => {
    if (!enabled || reducedMotion || phrases.length === 0) return;
    let delay = deleting ? 30 : 62;
    if (!deleting && charCount >= current.length) {
      delay = 2500;
    } else if (deleting && charCount === 0) {
      delay = 320;
    }

    const timer = window.setTimeout(() => {
      if (!deleting) {
        if (charCount < current.length) {
          setCharCount(c => c + 1);
        } else if (phrases.length > 1) {
          setDeleting(true);
        }
      } else if (charCount > 0) {
        setCharCount(c => c - 1);
      } else {
        setDeleting(false);
        setPhraseIdx(i => (i + 1) % phrases.length);
      }
    }, delay);

    return () => window.clearTimeout(timer);
  }, [charCount, current.length, deleting, enabled, phrases.length, reducedMotion]);

  if (!enabled || reducedMotion) return phrases[0] ?? '';
  return current.slice(0, charCount);
}

export interface AgentChatViewProps {
  api: QiduAPI;
  scope: AgentScope;
  sessionId: string | null;
  resetNonce?: number;
  refreshNonce?: number;
  compact?: boolean;
  disabled?: boolean;
  scopeLabel: string;
  papers?: readonly Paper[];
  collections?: readonly Collection[];
  currentModel?: string;
  availableModels?: readonly string[];
  reasoningEffort?: AgentReasoningEffort;
  onSelectModel?(modelId: string): Promise<void> | void;
  onSelectReasoning?(effort: AgentReasoningEffort): Promise<void> | void;
  onScopeChange?(scope: AgentScope): void;
  onSessionResolved?(sessionId: string): void;
  onLibraryMutated?(): void;
  onOpenCitation(citation: AgentCitation): void;
  onCopyText?(text: string): void;
  onSaveToNote?(heading: string, content: string): void;
  onOpenSettings?(): void;
}

export function AgentChatView({
  api, scope, sessionId, resetNonce = 0, refreshNonce = 0, compact = false, disabled = false, scopeLabel,
  papers = [], collections = [], currentModel, availableModels = [], reasoningEffort = 'auto',
  onSelectModel, onSelectReasoning, onScopeChange, onSessionResolved, onLibraryMutated,
  onOpenCitation, onCopyText, onSaveToNote, onOpenSettings,
}: AgentChatViewProps) {
  const [messages, setMessages] = useState<AgentChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [activeSkill, setActiveSkill] = useState<AgentSkillId | undefined>(undefined);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState('');
  const [streamingModel, setStreamingModel] = useState('');
  const [liveTools, setLiveTools] = useState<AgentToolStep[]>([]);
  const [pendingApproval, setPendingApproval] = useState<AgentPendingApproval | null>(null);
  const [error, setError] = useState('');

  // Dynamic UI states
  const [suggestionPage, setSuggestionPage] = useState(0);
  const [shuffling, setShuffling] = useState(false);
  const [composerPulse, setComposerPulse] = useState(false);
  const [placeholderIndex, setPlaceholderIndex] = useState(0);
  const [inputFocused, setInputFocused] = useState(false);
  const [slashHighlight, setSlashHighlight] = useState(0);
  const [manualSlashOpen, setManualSlashOpen] = useState(false);
  const [scopePickerOpen, setScopePickerOpen] = useState(false);
  const [scopeFilter, setScopeFilter] = useState('');
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelPickerFilter, setModelPickerFilter] = useState('');
  const [reasoningPickerOpen, setReasoningPickerOpen] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);

  const activeRunIdRef = useRef<string | null>(null);
  const sessionIdRef = useRef<string | null>(sessionId);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  activeRunIdRef.current = activeRunId;
  sessionIdRef.current = sessionId;

  const busy = activeRunId !== null || disabled;
  const isEmpty = messages.length === 0 && !activeRunId;

  const kineticHeadlines = useMemo(
    () => buildKineticHeadlines(papers, collections, scope),
    [papers, collections, scope],
  );
  const typedHeadline = useTypewriter(kineticHeadlines, !compact && isEmpty);

  const allSuggestions = useMemo(
    () => buildAgentSuggestions(papers, collections, scope),
    [papers, collections, scope],
  );
  const visibleSuggestions = useMemo(() => {
    const pageSize = 2;
    if (allSuggestions.length <= pageSize) return allSuggestions;
    const start = (suggestionPage * pageSize) % allSuggestions.length;
    const picked: DynamicAgentSuggestion[] = [];
    for (let i = 0; i < pageSize; i++) {
      picked.push(allSuggestions[(start + i) % allSuggestions.length]);
    }
    return picked;
  }, [allSuggestions, suggestionPage]);

  const placeholders = useMemo(
    () => buildCyclingPlaceholders(papers, collections),
    [papers, collections],
  );

  useEffect(() => {
    if (compact || !isEmpty || input.length > 0 || inputFocused || placeholders.length <= 1) return;
    const timer = window.setInterval(() => {
      setPlaceholderIndex(prev => (prev + 1) % placeholders.length);
    }, 4600);
    return () => window.clearInterval(timer);
  }, [compact, isEmpty, input.length, inputFocused, placeholders.length]);

  const slashQuery = input.startsWith('/') ? input.slice(1).trim().toLowerCase() : null;
  const slashOpen = !busy && (manualSlashOpen || (slashQuery !== null && !input.includes('\n') && input.length <= 18));
  const filteredSkills = useMemo(() => {
    if (!slashQuery) return AGENT_SKILLS;
    return AGENT_SKILLS.filter(skill =>
      skill.label.toLowerCase().includes(slashQuery)
      || skill.id.toLowerCase().includes(slashQuery)
      || skill.description.toLowerCase().includes(slashQuery),
    );
  }, [slashQuery]);

  useEffect(() => {
    setSlashHighlight(0);
  }, [slashQuery, manualSlashOpen]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = compact ? 120 : 180;
    const minHeight = compact ? 40 : 46;
    el.style.height = `${Math.max(minHeight, Math.min(el.scrollHeight, maxHeight))}px`;
  }, [input, compact, isEmpty]);

  useEffect(() => {
    if (!scopePickerOpen && !manualSlashOpen && !modelPickerOpen && !reasoningPickerOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (composerRef.current && !composerRef.current.contains(event.target as Node)) {
        setScopePickerOpen(false);
        setManualSlashOpen(false);
        setModelPickerOpen(false);
        setReasoningPickerOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [scopePickerOpen, manualSlashOpen, modelPickerOpen, reasoningPickerOpen]);

  const pulseAndFocusComposer = useCallback(() => {
    setComposerPulse(false);
    window.requestAnimationFrame(() => {
      setComposerPulse(true);
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
    window.setTimeout(() => setComposerPulse(false), 620);
  }, []);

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
  }, [api, sessionId, refreshNonce]);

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
          setStreamingReasoning('');
          setLiveTools([]);
          setPendingApproval(null);
          setError('');
          setMessages(prev => (prev.some(m => m.id === event.userMessage.id) ? prev : [...prev, event.userMessage]));
          if (event.sessionId !== sessionIdRef.current) onSessionResolved?.(event.sessionId);
          break;
        case 'reasoning_delta':
          setStreamingReasoning(prev => prev + event.delta);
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
          setStreamingReasoning('');
          setLiveTools([]);
          setPendingApproval(null);
          setMessages(prev => (prev.some(m => m.id === event.message.id) ? prev : [...prev, event.message]));
          if (event.mutatedLibrary) onLibraryMutated?.();
          break;
        case 'run_error':
          setActiveRunId(null);
          setStreamingText('');
          setStreamingReasoning('');
          setLiveTools([]);
          setPendingApproval(null);
          if (!event.aborted) setError(event.error);
          break;
      }
    });
  }, [api, onLibraryMutated, onSessionResolved]);

  useEffect(() => {
    if (!isEmpty) {
      bottomRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [isEmpty, messages.length, streamingText, streamingReasoning, liveTools.length, pendingApproval]);

  const send = useCallback(async (overrideText?: string, overrideSkill?: AgentSkillId) => {
    const text = (overrideText ?? input).trim();
    if (!text || activeRunIdRef.current || disabled) return;
    const skillToUse = overrideSkill ?? activeSkill;
    setError('');
    setInput('');
    setManualSlashOpen(false);
    setScopePickerOpen(false);
    setModelPickerOpen(false);
    setReasoningPickerOpen(false);
    setStreamingText('');
    setStreamingReasoning('');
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

  const applySlashSkill = (skillId: AgentSkillId) => {
    setActiveSkill(skillId);
    if (input.startsWith('/')) setInput('');
    setManualSlashOpen(false);
    pulseAndFocusComposer();
  };

  const applySkillToComposer = (skillId: AgentSkillId, promptText: string) => {
    setActiveSkill(skillId);
    setInput(current => (current.trim().length > 0 && current !== promptText ? current : promptText));
    setManualSlashOpen(false);
    pulseAndFocusComposer();
  };

  const applySuggestion = (suggestion: DynamicAgentSuggestion) => {
    if (suggestion.scope && onScopeChange) onScopeChange(suggestion.scope);
    if (suggestion.skillId) setActiveSkill(suggestion.skillId);
    setInput(suggestion.prompt);
    setManualSlashOpen(false);
    pulseAndFocusComposer();
  };

  const shuffleSuggestions = () => {
    setShuffling(true);
    setSuggestionPage(prev => prev + 1);
    window.setTimeout(() => setShuffling(false), 380);
  };

  const activeSkillMeta = activeSkill ? AGENT_SKILLS.find(s => s.id === activeSkill) : undefined;
  const activeReasoningMeta = AGENT_REASONING_LEVELS.find(r => r.id === reasoningEffort) ?? AGENT_REASONING_LEVELS[0];
  const activePapers = papers;
  const scopeFilterLower = scopeFilter.trim().toLowerCase();
  const filteredCollections = useMemo(
    () => collections.filter(c => !scopeFilterLower || c.name.toLowerCase().includes(scopeFilterLower)),
    [collections, scopeFilterLower],
  );
  const filteredPapers = useMemo(
    () => activePapers
      .filter(p => !scopeFilterLower || (p.bibliographicTitle || p.title).toLowerCase().includes(scopeFilterLower))
      .slice(0, 24),
    [activePapers, scopeFilterLower],
  );

  const selectScope = (next: AgentScope) => {
    onScopeChange?.(next);
    setScopePickerOpen(false);
    setScopeFilter('');
    pulseAndFocusComposer();
  };

  const switchableModels = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of availableModels) {
      const clean = id.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    if (currentModel && !seen.has(currentModel)) out.unshift(currentModel);
    return out;
  }, [availableModels, currentModel]);

  const filteredSwitchModels = useMemo(() => {
    const q = modelPickerFilter.trim().toLowerCase();
    if (!q) return switchableModels;
    return switchableModels.filter(id => id.toLowerCase().includes(q));
  }, [modelPickerFilter, switchableModels]);

  const pickModel = async (modelId: string) => {
    if (switchingModel || busy) return;
    setSwitchingModel(true);
    try {
      if (onSelectModel) await onSelectModel(modelId);
      else await api.updateAgentSettings({ model: modelId });
      setModelPickerOpen(false);
      setModelPickerFilter('');
    } catch (cause) {
      setError(cleanError(cause, '切换模型失败'));
    } finally {
      setSwitchingModel(false);
    }
  };

  const pickReasoning = async (effort: AgentReasoningEffort) => {
    if (switchingModel || busy) return;
    setSwitchingModel(true);
    try {
      if (onSelectReasoning) await onSelectReasoning(effort);
      else await api.updateAgentSettings({ reasoningEffort: effort });
      setReasoningPickerOpen(false);
    } catch (cause) {
      setError(cleanError(cause, '切换思考强度失败'));
    } finally {
      setSwitchingModel(false);
    }
  };

  const closeAllPopovers = () => {
    setScopePickerOpen(false);
    setManualSlashOpen(false);
    setModelPickerOpen(false);
    setReasoningPickerOpen(false);
  };

  const renderComposer = (inHero: boolean) => (
    <form
      className={'agent-composer-wrap' + (inHero ? ' is-hero-dock' : '')}
      onSubmit={event => {
        event.preventDefault();
        void send();
      }}
    >
      <div
        ref={composerRef}
        className={'agent-composer-card' + (composerPulse ? ' is-pulsing' : '') + (busy ? ' is-busy' : '')}
      >
        {/* Floating Slash Command Menu */}
        {slashOpen && filteredSkills.length > 0 && (
          <div className="agent-popover agent-slash-popover" role="listbox" aria-label="选择科研技能模板">
            <div className="agent-popover-head">
              <span>科研技能</span>
              <span className="agent-popover-kbd">↑↓ · Enter</span>
            </div>
            {filteredSkills.map((skill, idx) => (
              <button
                key={skill.id}
                type="button"
                role="option"
                aria-selected={idx === slashHighlight}
                className={'agent-slash-option' + (idx === slashHighlight ? ' is-highlighted' : '') + (activeSkill === skill.id ? ' is-active' : '')}
                onMouseEnter={() => setSlashHighlight(idx)}
                onClick={() => applySlashSkill(skill.id)}
              >
                <span className="agent-skill-icon is-mini" aria-hidden="true">
                  <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    {SKILL_ICONS[skill.id]}
                  </svg>
                </span>
                <span className="agent-slash-copy">
                  <strong>/{skill.label}</strong>
                  <small>{skill.description}</small>
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Floating Scope Switcher Popover */}
        {scopePickerOpen && onScopeChange && (
          <div className="agent-popover agent-scope-popover" role="dialog" aria-label="切换研究文献范围">
            <div className="agent-popover-head">
              <span>文献范围</span>
              <button type="button" className="agent-popover-close" aria-label="关闭范围菜单" onClick={() => setScopePickerOpen(false)}>×</button>
            </div>
            <input
              type="search"
              className="agent-popover-search"
              value={scopeFilter}
              placeholder="筛选专题或论文…"
              aria-label="筛选专题或论文"
              autoFocus
              onChange={e => setScopeFilter(e.target.value)}
            />
            <div className="agent-scope-popover-list">
              <button
                type="button"
                className={'agent-scope-option' + (scope.kind === 'library' ? ' is-selected' : '')}
                onClick={() => selectScope({ kind: 'library' })}
              >
                <span>全部本地文献</span>
                <small>{activePapers.length} 篇</small>
              </button>
              {filteredCollections.length > 0 && (
                <>
                  <div className="agent-scope-group-label">研究专题</div>
                  {filteredCollections.map(col => (
                    <button
                      key={col.id}
                      type="button"
                      className={'agent-scope-option' + (scope.kind === 'collection' && scope.collectionId === col.id ? ' is-selected' : '')}
                      onClick={() => selectScope({ kind: 'collection', collectionId: col.id })}
                    >
                      <span>专题：{col.name}</span>
                      <small>{activePapers.filter(p => p.collectionId === col.id).length} 篇</small>
                    </button>
                  ))}
                </>
              )}
              {filteredPapers.length > 0 && (
                <>
                  <div className="agent-scope-group-label">单篇论文</div>
                  {filteredPapers.map(paper => (
                    <button
                      key={paper.id}
                      type="button"
                      className={'agent-scope-option' + (scope.kind === 'paper' && scope.paperId === paper.id ? ' is-selected' : '')}
                      onClick={() => selectScope({ kind: 'paper', paperId: paper.id })}
                    >
                      <span className="agent-scope-option-title">{paper.bibliographicTitle || paper.title}</span>
                      {paper.year && <small>{paper.year}</small>}
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>
        )}

        {/* Floating Reasoning Effort Popover */}
        {reasoningPickerOpen && (
          <div className="agent-popover agent-reasoning-popover" role="dialog" aria-label="选择思考强度">
            <div className="agent-popover-head">
              <span>思考强度</span>
              <span className="agent-popover-kbd">Reasoning Effort</span>
            </div>
            <div className="agent-reasoning-list" role="listbox" aria-label="思考强度选项">
              {AGENT_REASONING_LEVELS.map(level => {
                const selected = reasoningEffort === level.id;
                return (
                  <button
                    key={level.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={'agent-reasoning-option' + (selected ? ' is-selected' : '')}
                    disabled={switchingModel}
                    onClick={() => void pickReasoning(level.id)}
                  >
                    <span className="agent-reasoning-copy">
                      <strong>{level.label}</strong>
                      <small>{level.hint}</small>
                    </span>
                    {selected && <span className="agent-model-check-mark">✓</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Floating Model Switcher Popover */}
        {modelPickerOpen && (
          <div className="agent-popover agent-model-popover" role="dialog" aria-label="切换推理模型">
            <div className="agent-popover-head">
              <span>切换模型 ({switchableModels.length})</span>
              {onOpenSettings ? (
                <button
                  type="button"
                  className="agent-popover-link"
                  onClick={() => {
                    setModelPickerOpen(false);
                    onOpenSettings();
                  }}
                >
                  管理模型
                </button>
              ) : (
                <button type="button" className="agent-popover-close" aria-label="关闭模型菜单" onClick={() => setModelPickerOpen(false)}>×</button>
              )}
            </div>
            {switchableModels.length > 6 && (
              <input
                type="search"
                className="agent-popover-search"
                value={modelPickerFilter}
                placeholder="筛选模型…"
                aria-label="筛选已启用模型"
                autoFocus
                onChange={event => setModelPickerFilter(event.target.value)}
              />
            )}
            <div className="agent-model-switcher-list" role="listbox" aria-label="选择推理模型">
              {filteredSwitchModels.map(id => {
                const selected = currentModel === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={'agent-scope-option' + (selected ? ' is-selected' : '')}
                    disabled={switchingModel}
                    onClick={() => void pickModel(id)}
                  >
                    <span className="agent-scope-option-title agent-model-id">{id}</span>
                    {selected && <small className="agent-model-check-mark">✓</small>}
                  </button>
                );
              })}
              {filteredSwitchModels.length === 0 && (
                <p className="agent-models-empty">暂无可切换模型，请先在设置中拉取勾选</p>
              )}
            </div>
          </div>
        )}

        {/* Armed Skill Tag */}
        {(compact || activeSkillMeta) && (
          <div className="agent-skill-bar" role="group" aria-label="科研技能模板">
            {compact ? (
              AGENT_SKILLS.map(skill => (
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
              ))
            ) : activeSkillMeta ? (
              <span className="agent-armed-skill-tag">
                <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {SKILL_ICONS[activeSkillMeta.id]}
                </svg>
                <span>/{activeSkillMeta.label}</span>
                <button
                  type="button"
                  className="agent-armed-skill-clear"
                  aria-label={'取消技能 ' + activeSkillMeta.label}
                  onClick={() => setActiveSkill(undefined)}
                >
                  ×
                </button>
              </span>
            ) : null}
          </div>
        )}

        <textarea
          ref={textareaRef}
          rows={2}
          value={input}
          maxLength={6000}
          disabled={disabled}
          aria-label="向科研智能体提问或下达研究任务"
          placeholder={
            compact
              ? '追问本篇方法、实验细节，或整理笔记（Enter 发送）'
              : (placeholders[placeholderIndex % placeholders.length] ?? '问文献、对指标、写综述，或键入 / 唤出技能…')
          }
          onFocus={() => setInputFocused(true)}
          onBlur={() => setInputFocused(false)}
          onChange={event => {
            setInput(event.target.value);
            if (!event.target.value.startsWith('/')) setManualSlashOpen(false);
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (slashOpen && filteredSkills.length > 0) {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setSlashHighlight(prev => (prev + 1) % filteredSkills.length);
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setSlashHighlight(prev => (prev - 1 + filteredSkills.length) % filteredSkills.length);
                return;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault();
                applySlashSkill(filteredSkills[slashHighlight].id);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setManualSlashOpen(false);
                if (input.startsWith('/')) setInput('');
                return;
              }
            }
            if (event.key === 'Escape' && (scopePickerOpen || modelPickerOpen || reasoningPickerOpen)) {
              event.preventDefault();
              closeAllPopovers();
              return;
            }
            if (((event.ctrlKey || event.metaKey) && event.key === 'Enter')
              || (!event.shiftKey && !event.altKey && event.key === 'Enter')) {
              if (input.trim() && !busy) {
                event.preventDefault();
                void send();
              }
            }
          }}
        />

        <div className="agent-composer-footer">
          <div className="agent-composer-tools">
            {!compact && onScopeChange && (
              <button
                type="button"
                className={'agent-composer-chip' + (scopePickerOpen ? ' is-open' : '')}
                aria-expanded={scopePickerOpen}
                title="切换文献范围"
                disabled={busy}
                onClick={() => {
                  const next = !scopePickerOpen;
                  closeAllPopovers();
                  setScopePickerOpen(next);
                }}
              >
                <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
                </svg>
                <span className="agent-composer-chip-text">{scopeLabel}</span>
                <span className="agent-composer-caret" aria-hidden="true">▾</span>
              </button>
            )}
            {!compact && (
              <button
                type="button"
                className={'agent-composer-chip' + (manualSlashOpen || activeSkill ? ' is-open' : '')}
                aria-expanded={manualSlashOpen}
                title="技能模板（或键入 /）"
                disabled={busy}
                onClick={() => {
                  const next = !manualSlashOpen;
                  closeAllPopovers();
                  setManualSlashOpen(next);
                }}
              >
                <span className="agent-slash-glyph" aria-hidden="true">/</span>
                <span>{activeSkillMeta ? activeSkillMeta.label : '技能'}</span>
              </button>
            )}
          </div>

          <div className="agent-composer-btns">
            {/* Thinking / Reasoning Effort Pill — Antigravity-style! */}
            <button
              type="button"
              className={'agent-composer-chip agent-reasoning-chip' + (reasoningPickerOpen || reasoningEffort !== 'auto' ? ' is-open' : '')}
              aria-expanded={reasoningPickerOpen}
              title={`思考强度：${activeReasoningMeta.label}`}
              disabled={busy || switchingModel}
              onClick={() => {
                const next = !reasoningPickerOpen;
                closeAllPopovers();
                setReasoningPickerOpen(next);
              }}
            >
              <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.4l-1.9-5.3L5 10.2l5.1-1.9L12 3z" />
              </svg>
              <span>{reasoningEffort === 'auto' ? '思考' : `思考·${activeReasoningMeta.shortLabel}`}</span>
              <span className="agent-composer-caret" aria-hidden="true">▾</span>
            </button>

            {/* Model Switcher Pill */}
            <button
              type="button"
              className={'agent-composer-chip agent-composer-model-chip' + (modelPickerOpen ? ' is-open' : '') + (!currentModel ? ' is-warn' : '')}
              aria-expanded={modelPickerOpen}
              title={currentModel ? `当前模型：${currentModel}（点击切换）` : '点击配置模型'}
              disabled={busy || switchingModel}
              onClick={() => {
                if (!currentModel && switchableModels.length === 0 && onOpenSettings) {
                  onOpenSettings();
                  return;
                }
                const next = !modelPickerOpen;
                closeAllPopovers();
                setModelPickerOpen(next);
                setModelPickerFilter('');
              }}
            >
              <span className={'agent-composer-model-dot' + (!currentModel ? ' is-warn' : '')} aria-hidden="true" />
              <span className="agent-composer-chip-text agent-model-id">{currentModel || '配置模型'}</span>
              <span className="agent-composer-caret" aria-hidden="true">▾</span>
            </button>

            {activeRunId ? (
              <button type="button" className="danger agent-send-circle is-stop" aria-label="停止生成" title="停止生成" onClick={() => void stopRun()}>
                <span className="agent-stop-square" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="submit"
                className="primary agent-send-circle"
                aria-label="发送给科研智能体"
                title="发送 (Enter)"
                disabled={busy || !input.trim()}
              >
                <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 19V5M6 11l6-6 6 6" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </form>
  );

  return (
    <div
      className={'agent-chat' + (compact ? ' is-compact' : '') + (isEmpty ? ' is-home' : ' is-conversing')}
      aria-label="专属科研智能体对话"
    >
      {!compact && isEmpty && <div className="agent-ambient-bg" aria-hidden="true" />}

      <div className="agent-chat-messages" role="log" aria-live="polite">
        {isEmpty && (
          <div key={resetNonce} className={'agent-hero' + (compact ? ' is-compact' : '')}>
            {compact ? (
              <div className="agent-hero-head is-compact">
                <img className="agent-hero-logo" src={qiduAgentIconUrl} alt="" width={30} height={30} />
                <div>
                  <h2>本篇论文科研 Agent</h2>
                  <p className="agent-hero-sub">翻阅《{scopeLabel}》原文与批注</p>
                </div>
              </div>
            ) : (
              <div className="agent-kinetic-hero">
                <div className={'agent-hero-logo-wrap' + (currentModel ? ' is-ready' : '')}>
                  <img
                    className="agent-hero-logo"
                    src={qiduAgentIconUrl}
                    alt=""
                    width={46}
                    height={46}
                  />
                </div>
                <h2 className="agent-kinetic-title" aria-label={kineticHeadlines[0]}>
                  <span className="agent-kinetic-text">{typedHeadline}</span>
                  <span className="agent-kinetic-caret" aria-hidden="true" />
                </h2>
              </div>
            )}

            {/* Centered omnibox composer */}
            {!compact && renderComposer(true)}

            {/* Ultra-clean single-row spotlight skill pills (compact keeps 2x2) */}
            <div className={compact ? 'agent-skill-grid' : 'agent-skill-dock'}>
              {AGENT_SKILLS.map((skill, idx) => {
                const armed = activeSkill === skill.id;
                return (
                  <div
                    key={skill.id}
                    className={(compact ? 'agent-skill-card' : 'agent-skill-dock-item') + (armed ? ' is-armed' : '')}
                    style={{ '--stagger': idx } as React.CSSProperties}
                    title={skill.description}
                    onPointerMove={handleCardSpotlight}
                    role="button"
                    tabIndex={busy ? -1 : 0}
                    aria-disabled={busy}
                    onClick={() => {
                      if (busy) return;
                      if (compact) {
                        setActiveSkill(skill.id);
                        void send(skill.shortPrompt, skill.id);
                      } else {
                        applySkillToComposer(skill.id, skill.shortPrompt);
                      }
                    }}
                    onKeyDown={event => {
                      if (busy) return;
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        if (compact) {
                          setActiveSkill(skill.id);
                          void send(skill.shortPrompt, skill.id);
                        } else {
                          applySkillToComposer(skill.id, skill.shortPrompt);
                        }
                      }
                    }}
                  >
                    <span className="agent-skill-icon is-mini" aria-hidden="true">
                      <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                        {SKILL_ICONS[skill.id]}
                      </svg>
                    </span>
                    <strong>{skill.label}</strong>
                    {!compact && (
                      <button
                        type="button"
                        className="agent-skill-micro-run"
                        title={`直接运行「${skill.label}」`}
                        aria-label={`直接运行${skill.label}`}
                        disabled={busy}
                        onClick={event => {
                          event.stopPropagation();
                          setActiveSkill(skill.id);
                          void send(skill.shortPrompt, skill.id);
                        }}
                      >
                        ↗
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Whisper-quiet 1-row dynamic library suggestions + shuffle */}
            {!compact && visibleSuggestions.length > 0 && (
              <div key={suggestionPage} className="agent-quick-prompts" aria-label="动态科研灵感推荐">
                {visibleSuggestions.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    className="agent-quick-prompt-pill"
                    style={{ '--stagger': idx } as React.CSSProperties}
                    title={item.prompt}
                    disabled={busy}
                    onClick={() => applySuggestion(item)}
                  >
                    <span className="agent-quick-spark" aria-hidden="true">✦</span>
                    <span className="agent-quick-label">{item.label}</span>
                  </button>
                ))}
                {allSuggestions.length > 2 && (
                  <button
                    type="button"
                    className={'agent-shuffle-icon-btn' + (shuffling ? ' is-spinning' : '')}
                    aria-label="换一批灵感"
                    title="换一批"
                    onClick={shuffleSuggestions}
                  >
                    <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                      <path d="M3 3v5h5" />
                      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                      <path d="M16 16h5v5" />
                    </svg>
                  </button>
                )}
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
            {msg.role === 'assistant' && msg.reasoning && (
              <details className="agent-thought-box">
                <summary>
                  <span className="agent-thought-spark" aria-hidden="true">✦</span>
                  <span>思考过程（{msg.reasoning.length} 字）</span>
                </summary>
                <div className="agent-thought-body">{msg.reasoning}</div>
              </details>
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
            {msg.role === 'assistant' && msg.citations && msg.citations.length > 0 && (() => {
              const groups = new Map<string, { paperId: string; paperTitle: string; pages: number[] }>();
              for (const cite of msg.citations) {
                const entry = groups.get(cite.paperId) ?? { paperId: cite.paperId, paperTitle: cite.paperTitle, pages: [] };
                if (!entry.pages.includes(cite.page)) entry.pages.push(cite.page);
                groups.set(cite.paperId, entry);
              }
              const grouped = [...groups.values()].map(g => ({ ...g, pages: g.pages.sort((a, b) => a - b) }));
              return (
                <div className="agent-citations" aria-label="原文溯源页码">
                  {grouped.map(group => (
                    <div key={group.paperId} className="agent-citation-group">
                      {!compact && (
                        <span className="agent-citation-paper" title={group.paperTitle}>
                          原文出处：《{group.paperTitle.slice(0, 22)}{group.paperTitle.length > 22 ? '…' : ''}》
                        </span>
                      )}
                      {compact && grouped.length > 1 && (
                        <span className="agent-citation-paper" title={group.paperTitle}>
                          《{group.paperTitle.slice(0, 14)}{group.paperTitle.length > 14 ? '…' : ''}》
                        </span>
                      )}
                      {compact && grouped.length === 1 && <span className="agent-citation-paper">原文页码：</span>}
                      <div className="agent-citation-pages">
                        {group.pages.map(pageNum => (
                          <button
                            key={`${group.paperId}:${pageNum}`}
                            type="button"
                            className="agent-citation-chip"
                            title={`跳转到《${group.paperTitle}》第 ${pageNum} 页`}
                            onClick={() => onOpenCitation({ paperId: group.paperId, paperTitle: group.paperTitle, page: pageNum })}
                          >
                            p.{pageNum}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              );
            })()}
            {msg.role === 'assistant' && (onCopyText || onSaveToNote) && (
              <div className="agent-msg-actions">
                {onCopyText && <button type="button" onClick={() => onCopyText(msg.content)}>复制回复</button>}
                {onSaveToNote && <button type="button" disabled={busy} onClick={() => onSaveToNote('科研 Agent 对话摘录', msg.content)}>转存草稿</button>}
              </div>
            )}
          </div>
        ))}

        {activeRunId && (
          <div className="agent-msg agent-msg-assistant is-streaming" aria-busy="true">
            <div className="agent-msg-head">
              <span className="agent-msg-role">
                <span className="agent-avatar-pulse">
                  <img className="agent-msg-avatar" src={qiduAgentIconUrl} alt="" width={16} height={16} />
                </span>
                <span>科研 Agent{streamingModel ? ' · ' + streamingModel : ''}</span>
              </span>
              <span className="agent-thinking-shimmer">
                {pendingApproval ? '等待你的审批…' : streamingReasoning && !streamingText ? '深度思考中…' : '正在查证原文…'}
              </span>
            </div>
            {streamingReasoning && (
              <details className="agent-thought-box is-live" open={!streamingText}>
                <summary>
                  <span className="agent-thought-spark" aria-hidden="true">✦</span>
                  <span>{streamingText ? `思考过程（${streamingReasoning.length} 字）` : '正在深度思考…'}</span>
                </summary>
                <div className="agent-thought-body">{streamingReasoning}</div>
              </details>
            )}
            {liveTools.length > 0 && (
              <div className="agent-tools-trace" aria-label="实时工具调用">
                {liveTools.map(step => (
                  <div key={step.id} className={'agent-tool-pill' + (step.status === 'running' ? ' is-running' : '')}>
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

      {/* Bottom-docked composer when conversing or in compact reader sidebar */}
      {(compact || !isEmpty) && renderComposer(false)}
    </div>
  );
}
