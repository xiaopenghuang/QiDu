import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { AGENT_REASONING_LEVELS, AGENT_SKILLS, formatTokenCount } from '../../../shared/agent';
import { convertTextToGbt7714Manuscript, convertTextToLatexManuscript } from '../../../shared/manuscript-export';
import type {
  AgentChatMessage,
  AgentCitation,
  AgentContextUsage,
  AgentCustomSkill,
  AgentImageAttachment,
  AgentMentionRef,
  AgentPendingApproval,
  AgentReasoningEffort,
  AgentScope,
  AgentSessionCompaction,
  AgentSkillId,
  AgentStreamEvent,
  AgentToolArtifact,
  AgentToolStep,
  Collection,
  Paper,
  QiduAPI,
} from '../../../shared/contracts';
import { AgentLogoMark } from './AgentLogoMark';
import {
  buildAgentSuggestions,
  buildCyclingPlaceholders,
  buildKineticHeadlines,
  type DynamicAgentSuggestion,
} from './agent-suggestions';
import { AgentMarkdown } from './AgentMarkdown';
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
  'storm-review': <><circle cx="12" cy="12" r="9" /><path d="m16.2 7.8-2.1 6.3-6.3 2.1 2.1-6.3 6.3-2.1z" /></>,
  'sci-polish': <><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" /><path d="m15 5 4 4" /></>,
};

const CUSTOM_SKILL_ICON: ReactNode = (
  <path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.4l-1.9-5.3L5 10.2l5.1-1.9L12 3z" />
);

function getSkillIcon(id: string): ReactNode {
  return (SKILL_ICONS as Partial<Record<string, ReactNode>>)[id] ?? CUSTOM_SKILL_ICON;
}

interface UnifiedSkillOption {
  id: string;
  label: string;
  description: string;
  shortPrompt: string;
  custom?: boolean;
}

interface MentionCandidate {
  kind: 'paper' | 'collection';
  id: string;
  label: string;
  meta: string;
  selected: boolean;
}

function findTrailingAtQuery(text: string): { start: number; query: string } | null {
  const match = /(?:^|[\s，。、；：！？,.;:!?(\[（【])@([^\s@\n]{0,36})$/.exec(text);
  if (!match) return null;
  const atIndex = text.lastIndexOf('@');
  if (atIndex < 0) return null;
  return { start: atIndex, query: match[1] ?? '' };
}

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

async function fileToScaledImageAttachment(file: File): Promise<AgentImageAttachment | null> {
  const mime = file.type;
  if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') return null;
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取剪贴板图片失败'));
    reader.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('解析图片失败'));
    el.src = rawDataUrl;
  });
  const maxDim = 1500;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(4, Math.round((img.naturalWidth || 1) * scale));
  canvas.height = Math.max(4, Math.round((img.naturalHeight || 1) * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const outMime: 'image/png' | 'image/jpeg' = mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const dataUrl = outMime === 'image/jpeg' ? canvas.toDataURL('image/jpeg', 0.9) : canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return {
    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    dataUrl,
    mimeType: outMime,
    label: file.name && file.name !== 'image.png' ? file.name.slice(0, 40) : '粘贴截图',
  };
}

export interface AgentChatViewProps {
  api: QiduAPI;
  scope: AgentScope;
  sessionId: string | null;
  pendingVisual?: { prompt: string; image: AgentImageAttachment; nonce: number };
  pendingQuote?: { quote: string; page: number; nonce: number };
  resetNonce?: number;
  refreshNonce?: number;
  compact?: boolean;
  disabled?: boolean;
  scopeLabel: string;
  papers?: readonly Paper[];
  collections?: readonly Collection[];
  customSkills?: readonly AgentCustomSkill[];
  currentModel?: string;
  availableModels?: readonly string[];
  reasoningEffort?: AgentReasoningEffort;
  onSelectModel?(modelId: string): Promise<void> | void;
  onSelectReasoning?(effort: AgentReasoningEffort): Promise<void> | void;
  onScopeChange?(scope: AgentScope): void;
  onSessionResolved?(sessionId: string): void;
  onLibraryMutated?(): void;
  onOpenCitation(citation: AgentCitation): void;
  onOpenTranslatedPaper?(paperId: string, page: number): void;
  onCopyText?(text: string): void;
  onSaveToNote?(heading: string, content: string): void;
  onOpenSettings?(): void;
}

export function AgentChatView({
  api, scope, sessionId, pendingVisual, pendingQuote, resetNonce = 0, refreshNonce = 0, compact = false, disabled = false, scopeLabel,
  papers = [], collections = [], customSkills = [], currentModel, availableModels = [], reasoningEffort = 'auto',
  onSelectModel, onSelectReasoning, onScopeChange, onSessionResolved, onLibraryMutated,
  onOpenCitation, onOpenTranslatedPaper, onCopyText, onSaveToNote, onOpenSettings,
}: AgentChatViewProps) {
  const [messages, setMessages] = useState<AgentChatMessage[]>([]);
  const [compaction, setCompaction] = useState<AgentSessionCompaction | null>(null);
  const [contextUsage, setContextUsage] = useState<AgentContextUsage | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [compactNotice, setCompactNotice] = useState('');
  const [input, setInput] = useState('');
  const [activeSkill, setActiveSkill] = useState<string | undefined>(undefined);
  const [mentions, setMentions] = useState<AgentMentionRef[]>([]);
  const [attachedImages, setAttachedImages] = useState<AgentImageAttachment[]>([]);
  const [attachedQuote, setAttachedQuote] = useState<{ quote: string; page: number } | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const handledVisualNonceRef = useRef<number | undefined>(undefined);
  const handledQuoteNonceRef = useRef<number | undefined>(undefined);
  const [streamingText, setStreamingText] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState('');
  const [streamingModel, setStreamingModel] = useState('');
  const [liveTools, setLiveTools] = useState<AgentToolStep[]>([]);
  const [pendingApproval, setPendingApproval] = useState<AgentPendingApproval | null>(null);
  const [error, setError] = useState('');
  const [copiedActionKey, setCopiedActionKey] = useState<string | null>(null);
  const copyFeedbackTimerRef = useRef<number | null>(null);
  const [undoingIds, setUndoingIds] = useState<Set<string>>(() => new Set());
  const [undoneIds, setUndoneIds] = useState<Set<string>>(() => new Set());
  const [lightboxArtifact, setLightboxArtifact] = useState<AgentToolArtifact | null>(null);

  const openWorkspaceArtifact = async (relPath: string, mode: 'open' | 'reveal' = 'open') => {
    setError('');
    try {
      await api.agentOpenWorkspaceArtifact(relPath, mode);
    } catch (cause) {
      setError(cleanError(cause, '打开工作区产物失败'));
    }
  };

  const renderStepArtifacts = (artifacts: readonly AgentToolArtifact[] | undefined) => {
    if (!artifacts || artifacts.length === 0) return null;
    const images = artifacts.filter(a => a.kind === 'image' && a.previewDataUrl);
    const others = artifacts.filter(a => !(a.kind === 'image' && a.previewDataUrl));
    const fmtSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
    return (
      <div className="agent-artifact-shelf" aria-label="生成产物预览">
        {images.length > 0 && (
          <div className="agent-artifact-images">
            {images.map(art => (
              <figure key={art.relPath} className="agent-artifact-img-card">
                <button
                  type="button"
                  className="agent-artifact-img-trigger"
                  title={`放大查看 ${art.relPath}`}
                  onClick={() => setLightboxArtifact(art)}
                >
                  <img src={art.previewDataUrl} alt={art.name} />
                </button>
                <figcaption className="agent-artifact-img-foot">
                  <span className="agent-artifact-name" title={art.relPath}>{art.name}</span>
                  <div className="agent-artifact-mini-btns">
                    <button type="button" onClick={() => void openWorkspaceArtifact(art.relPath, 'open')}>打开</button>
                    <button type="button" onClick={() => void openWorkspaceArtifact(art.relPath, 'reveal')}>目录</button>
                  </div>
                </figcaption>
              </figure>
            ))}
          </div>
        )}
        {others.length > 0 && (
          <div className="agent-artifact-files">
            {others.map(art => (
              <div key={art.relPath} className={'agent-artifact-file-chip is-' + art.kind}>
                <span className="agent-artifact-file-badge">{art.kind === 'pdf' ? 'PDF' : 'FILE'}</span>
                <span className="agent-artifact-file-name" title={art.relPath}>
                  {art.name} <small>({fmtSize(art.sizeBytes)})</small>
                </span>
                <button type="button" className="agent-artifact-open-btn" onClick={() => void openWorkspaceArtifact(art.relPath, 'open')}>
                  {art.kind === 'pdf' ? '打开 PDF' : '打开'}
                </button>
                <button type="button" onClick={() => void openWorkspaceArtifact(art.relPath, 'reveal')}>目录</button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const handleUndoWrite = async (undoId: string) => {
    if (undoingIds.has(undoId) || undoneIds.has(undoId)) return;
    setUndoingIds(prev => new Set(prev).add(undoId));
    setError('');
    try {
      const res = await api.agentUndoWrite(undoId);
      setUndoneIds(prev => new Set(prev).add(undoId));
      setMessages(current => current.map(m => (
        m.toolCalls
          ? {
              ...m,
              toolCalls: m.toolCalls.map(s => (s.undoId === undoId ? { ...s, undone: true, resultSummary: res.summary } : s)),
            }
          : m
      )));
      if (res.mutatedLibrary) onLibraryMutated?.();
    } catch (cause) {
      setError(cleanError(cause, '撤销写入失败'));
    } finally {
      setUndoingIds(prev => {
        const next = new Set(prev);
        next.delete(undoId);
        return next;
      });
    }
  };

  const copyManuscriptFormat = (msgId: string, format: 'latex' | 'gbt', content: string) => {
    const defaultPaperId = scope.kind === 'paper' ? scope.paperId : undefined;
    const exported = format === 'latex'
      ? convertTextToLatexManuscript(content, papers, { defaultPaperId })
      : convertTextToGbt7714Manuscript(content, papers, { defaultPaperId });
    if (onCopyText) {
      onCopyText(exported.combined);
    } else {
      void navigator.clipboard.writeText(exported.combined).catch(() => undefined);
    }
    const key = `${msgId}:${format}`;
    setCopiedActionKey(key);
    if (copyFeedbackTimerRef.current !== null) window.clearTimeout(copyFeedbackTimerRef.current);
    copyFeedbackTimerRef.current = window.setTimeout(() => {
      setCopiedActionKey(current => (current === key ? null : current));
    }, 1800);
  };

  // Dynamic UI states
  const [suggestionPage, setSuggestionPage] = useState(0);
  const [shuffling, setShuffling] = useState(false);
  const [composerPulse, setComposerPulse] = useState(false);
  const [placeholderIndex, setPlaceholderIndex] = useState(0);
  const [inputFocused, setInputFocused] = useState(false);
  const [slashHighlight, setSlashHighlight] = useState(0);
  const [mentionHighlight, setMentionHighlight] = useState(0);
  const [scopePickerOpen, setScopePickerOpen] = useState(false);
  const [scopeFilter, setScopeFilter] = useState('');
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelPickerFilter, setModelPickerFilter] = useState('');
  const [reasoningPickerOpen, setReasoningPickerOpen] = useState(false);
  const [contextPopoverOpen, setContextPopoverOpen] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);

  const activeRunIdRef = useRef<string | null>(null);
  const sessionIdRef = useRef<string | null>(sessionId);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  activeRunIdRef.current = activeRunId;
  sessionIdRef.current = sessionId;

  const busy = activeRunId !== null || disabled || compacting;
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

  const unifiedSkills = useMemo<UnifiedSkillOption[]>(() => {
    const builtIn: UnifiedSkillOption[] = AGENT_SKILLS.map(s => ({
      id: s.id,
      label: s.label,
      description: s.description,
      shortPrompt: s.shortPrompt,
    }));
    const enabledCustom: UnifiedSkillOption[] = customSkills
      .filter(s => s.enabled)
      .map(s => ({
        id: s.id,
        label: s.label,
        description: s.description || '自定义科研工作流技能',
        shortPrompt: s.shortPrompt || `请按照「${s.label}」技能要求分析当前范围文献。`,
        custom: true,
      }));
    return [...builtIn, ...enabledCustom];
  }, [customSkills]);

  const slashQuery = input.startsWith('/') ? input.slice(1).trim().toLowerCase() : null;
  const slashOpen = !busy && slashQuery !== null && !input.includes('\n') && input.length <= 18;
  const filteredSkills = useMemo(() => {
    if (!slashQuery) return unifiedSkills;
    return unifiedSkills.filter(skill =>
      skill.label.toLowerCase().includes(slashQuery)
      || skill.id.toLowerCase().includes(slashQuery)
      || skill.description.toLowerCase().includes(slashQuery),
    );
  }, [slashQuery, unifiedSkills]);

  const inlineAtMatch = useMemo(() => (compact ? null : findTrailingAtQuery(input)), [compact, input]);
  const mentionOpen = !busy && !compact && !slashOpen && inlineAtMatch !== null;
  const activeMentionQuery = (inlineAtMatch?.query ?? '').trim().toLowerCase();

  const mentionCandidates = useMemo<MentionCandidate[]>(() => {
    const selectedKeys = new Set(mentions.map(m => `${m.kind}:${m.id}`));
    const out: MentionCandidate[] = [];
    for (const col of collections) {
      if (activeMentionQuery && !col.name.toLowerCase().includes(activeMentionQuery)) continue;
      const count = papers.filter(p => p.collectionId === col.id).length;
      out.push({
        kind: 'collection',
        id: col.id,
        label: col.name,
        meta: `专题 · ${count} 篇`,
        selected: selectedKeys.has(`collection:${col.id}`),
      });
    }
    let paperHits = 0;
    for (const paper of papers) {
      const title = paper.bibliographicTitle || paper.title;
      const haystack = `${title} ${paper.authors || ''} ${paper.venue || ''} ${paper.year ?? ''}`.toLowerCase();
      if (activeMentionQuery && !haystack.includes(activeMentionQuery)) continue;
      const firstAuthor = paper.authors ? paper.authors.split(/[,;，；、]/)[0].trim().slice(0, 14) : '';
      out.push({
        kind: 'paper',
        id: paper.id,
        label: title,
        meta: [paper.year ? String(paper.year) : '', firstAuthor].filter(Boolean).join(' · ') || '本地 PDF',
        selected: selectedKeys.has(`paper:${paper.id}`),
      });
      paperHits++;
      if (paperHits >= 24) break;
    }
    return out;
  }, [activeMentionQuery, collections, mentions, papers]);

  useEffect(() => {
    setSlashHighlight(0);
  }, [slashQuery]);

  useEffect(() => {
    setMentionHighlight(0);
  }, [activeMentionQuery]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = compact ? 120 : 180;
    const minHeight = compact ? 40 : 46;
    el.style.height = `${Math.max(minHeight, Math.min(el.scrollHeight, maxHeight))}px`;
  }, [input, compact, isEmpty]);

  useEffect(() => {
    if (!scopePickerOpen && !modelPickerOpen && !reasoningPickerOpen && !contextPopoverOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (composerRef.current && !composerRef.current.contains(event.target as Node)) {
        setScopePickerOpen(false);
        setModelPickerOpen(false);
        setReasoningPickerOpen(false);
        setContextPopoverOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [scopePickerOpen, modelPickerOpen, reasoningPickerOpen, contextPopoverOpen]);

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
    setCompactNotice('');
    if (!sessionId) {
      setMessages([]);
      setCompaction(null);
      setContextUsage(null);
      setActiveRunId(null);
      setStreamingText('');
      setStreamingReasoning('');
      setStreamingModel('');
      setLiveTools([]);
      setPendingApproval(null);
      return;
    }
    void api.agentGetSession(sessionId).then(detail => {
      if (cancelled) return;
      setMessages(detail?.messages ?? []);
      setCompaction(detail?.compaction ?? null);
      setContextUsage(detail?.contextUsage ?? null);
      if (detail?.activeRun) {
        setActiveRunId(detail.activeRun.runId);
        setStreamingModel(detail.activeRun.model);
        setStreamingText(detail.activeRun.streamingText);
        setStreamingReasoning(detail.activeRun.streamingReasoning);
        setLiveTools(detail.activeRun.toolCalls);
        setPendingApproval(detail.activeRun.pendingApproval);
      } else {
        setActiveRunId(null);
        setStreamingText('');
        setStreamingReasoning('');
        setStreamingModel('');
        setLiveTools([]);
        setPendingApproval(null);
      }
    }).catch(() => {
      if (!cancelled) {
        setMessages([]);
        setCompaction(null);
        setContextUsage(null);
        setActiveRunId(null);
        setStreamingText('');
        setStreamingReasoning('');
        setStreamingModel('');
        setLiveTools([]);
        setPendingApproval(null);
      }
    });
    return () => { cancelled = true; };
  }, [api, sessionId, refreshNonce]);

  useEffect(() => {
    if (!compactNotice) return;
    const timer = window.setTimeout(() => setCompactNotice(''), 5200);
    return () => window.clearTimeout(timer);
  }, [compactNotice]);

  useEffect(() => {
    return api.onAgentEvent((event: AgentStreamEvent) => {
      const currentRun = activeRunIdRef.current;
      const currentSession = sessionIdRef.current;
      if (currentRun && event.runId !== currentRun) return;
      if (!currentRun && currentSession && event.sessionId !== currentSession) return;

      const ensureAttachedRun = () => {
        if (!activeRunIdRef.current && event.sessionId === sessionIdRef.current) {
          setActiveRunId(event.runId);
        }
      };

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
        case 'context_compacted':
          setCompaction(event.compaction);
          setContextUsage(event.contextUsage);
          setCompactNotice(`已自动压缩早期上下文（累计折叠 ${event.compaction.compactedMessageCount} 条消息）`);
          break;
        case 'reasoning_delta':
          ensureAttachedRun();
          setStreamingReasoning(prev => prev + event.delta);
          break;
        case 'text_delta':
          ensureAttachedRun();
          setStreamingText(prev => prev + event.delta);
          break;
        case 'tool_start':
          ensureAttachedRun();
          setLiveTools(prev => {
            const exists = prev.some(t => t.id === event.step.id);
            return exists ? prev.map(t => (t.id === event.step.id ? event.step : t)) : [...prev, event.step];
          });
          break;
        case 'tool_approval_required':
          ensureAttachedRun();
          setPendingApproval(event.approval);
          break;
        case 'tool_result':
          ensureAttachedRun();
          setPendingApproval(prev => (prev?.toolCallId === event.step.id ? null : prev));
          setLiveTools(prev => {
            const exists = prev.some(t => t.id === event.step.id);
            return exists ? prev.map(t => (t.id === event.step.id ? event.step : t)) : [...prev, event.step];
          });
          if (event.step.status === 'done' && event.step.name === 'annotate_paper') {
            onLibraryMutated?.();
          }
          break;
        case 'run_finished':
          setActiveRunId(null);
          setStreamingText('');
          setStreamingReasoning('');
          setLiveTools([]);
          setPendingApproval(null);
          setMessages(prev => (prev.some(m => m.id === event.message.id) ? prev : [...prev, event.message]));
          if (event.contextUsage) setContextUsage(event.contextUsage);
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

  const runCompactSession = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid || activeRunIdRef.current || disabled || compacting) return;
    setCompacting(true);
    setError('');
    setCompactNotice('');
    setContextPopoverOpen(false);
    try {
      const res = await api.agentCompactSession(sid);
      setCompaction(res.compaction);
      setContextUsage(res.contextUsage);
      setCompactNotice(res.message);
    } catch (cause) {
      setError(cleanError(cause, '压缩会话上下文失败'));
    } finally {
      setCompacting(false);
    }
  }, [api, compacting, disabled]);

  const send = useCallback(async (
    overrideText?: string,
    overrideSkill?: string,
    overrideImages?: readonly AgentImageAttachment[],
  ) => {
    const text = (overrideText ?? input).trim();
    const imagesToSend = (overrideImages ?? attachedImages).slice(0, 3);
    const quoteToSend = overrideText !== undefined ? null : attachedQuote;
    if ((!text && imagesToSend.length === 0 && !quoteToSend) || activeRunIdRef.current || disabled || compacting) return;
    if (!imagesToSend.length && !quoteToSend && /^\/(?:compact|压缩|压缩上下文)$/i.test(text)) {
      setInput('');
      if (!sessionIdRef.current) {
        setCompactNotice('当前为全新对话，无需压缩上下文');
        return;
      }
      await runCompactSession();
      return;
    }
    const skillToUse = overrideSkill ?? activeSkill;
    const mentionsToSend = mentions.slice(0, 12);
    const quotePrefix = quoteToSend
      ? `> [p.${quoteToSend.page}] "${quoteToSend.quote.replace(/\s+/g, ' ').trim()}"\n\n`
      : '';
    const messageBody = text || (
      quoteToSend
        ? '请结合论文上下文解读这段内容，并指出关键方法或结论要点。'
        : '请结合附带的图片进行专业科研解读并指出关键信息。'
    );
    const finalMessage = `${quotePrefix}${messageBody}`;
    setError('');
    setCompactNotice('');
    setInput('');
    setMentions([]);
    setAttachedImages([]);
    setAttachedQuote(null);
    setScopePickerOpen(false);
    setModelPickerOpen(false);
    setReasoningPickerOpen(false);
    setContextPopoverOpen(false);
    setStreamingText('');
    setStreamingReasoning('');
    setLiveTools([]);
    setPendingApproval(null);
    try {
      const started = await api.agentSendMessage({
        sessionId: sessionIdRef.current ?? undefined,
        scope,
        message: finalMessage,
        ...(skillToUse ? { skillId: skillToUse } : {}),
        ...(mentionsToSend.length > 0 ? { mentions: mentionsToSend } : {}),
        ...(imagesToSend.length > 0 ? { images: imagesToSend } : {}),
      });
      setActiveRunId(started.runId);
      if (started.sessionId !== sessionIdRef.current) onSessionResolved?.(started.sessionId);
    } catch (cause) {
      setActiveRunId(null);
      setInput(text);
      setMentions(mentionsToSend);
      setAttachedImages(imagesToSend);
      if (quoteToSend) setAttachedQuote(quoteToSend);
      setError(cleanError(cause, '启动栖研失败，请检查模型配置'));
    }
  }, [activeSkill, api, attachedImages, attachedQuote, compacting, disabled, input, mentions, onSessionResolved, runCompactSession, scope]);

  useEffect(() => {
    if (!pendingVisual || pendingVisual.nonce === handledVisualNonceRef.current) return;
    if (activeRunIdRef.current || disabled || compacting) {
      // Stage into composer if currently busy so nothing is lost
      handledVisualNonceRef.current = pendingVisual.nonce;
      setAttachedImages(prev => [...prev, pendingVisual.image].slice(-3));
      setInput(pendingVisual.prompt);
      return;
    }
    handledVisualNonceRef.current = pendingVisual.nonce;
    void send(pendingVisual.prompt, undefined, [pendingVisual.image]);
  }, [compacting, disabled, pendingVisual, send]);

  useEffect(() => {
    if (!pendingQuote || pendingQuote.nonce === handledQuoteNonceRef.current) return;
    handledQuoteNonceRef.current = pendingQuote.nonce;
    setAttachedQuote({ quote: pendingQuote.quote, page: pendingQuote.page });
    pulseAndFocusComposer();
  }, [pendingQuote, pulseAndFocusComposer]);

  const handleComposerPaste = useCallback((event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length === 0) return;
    event.preventDefault();
    void Promise.all(imageFiles.slice(0, 3).map(f => fileToScaledImageAttachment(f).catch(() => null))).then(results => {
      const valid = results.filter((r): r is AgentImageAttachment => r !== null);
      if (valid.length > 0) {
        setAttachedImages(prev => [...prev, ...valid].slice(-3));
        pulseAndFocusComposer();
      }
    });
  }, [pulseAndFocusComposer]);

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

  const applySlashSkill = (skillId: string) => {
    setActiveSkill(skillId);
    if (input.startsWith('/')) setInput('');
    pulseAndFocusComposer();
  };

  const toggleMentionCandidate = (candidate: MentionCandidate) => {
    setMentions(current => {
      const exists = current.some(m => m.kind === candidate.kind && m.id === candidate.id);
      if (exists) return current;
      if (current.length >= 12) return current;
      return [...current, { kind: candidate.kind, id: candidate.id, label: candidate.label }];
    });
    if (inlineAtMatch) {
      setInput(prev => prev.slice(0, inlineAtMatch.start));
      pulseAndFocusComposer();
    }
  };

  const removeMention = (kind: 'paper' | 'collection', id: string) => {
    setMentions(current => current.filter(m => !(m.kind === kind && m.id === id)));
  };

  const applySkillToComposer = (skillId: string, promptText: string) => {
    setActiveSkill(skillId);
    setInput(current => (current.trim().length > 0 && current !== promptText ? current : promptText));
    pulseAndFocusComposer();
  };

  const applySuggestion = (suggestion: DynamicAgentSuggestion) => {
    if (suggestion.scope && onScopeChange) onScopeChange(suggestion.scope);
    if (suggestion.skillId) setActiveSkill(suggestion.skillId);
    setInput(suggestion.prompt);
    pulseAndFocusComposer();
  };

  const shuffleSuggestions = () => {
    setShuffling(true);
    setSuggestionPage(prev => prev + 1);
    window.setTimeout(() => setShuffling(false), 380);
  };

  const activeSkillMeta = activeSkill ? unifiedSkills.find(s => s.id === activeSkill) : undefined;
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
    setModelPickerOpen(false);
    setReasoningPickerOpen(false);
    setContextPopoverOpen(false);
  };

  const contextPct = contextUsage ? Math.min(100, Math.round(contextUsage.ratio * 100)) : 0;
  const contextLevel = !contextUsage ? 'normal' : contextUsage.ratio >= 0.85 ? 'high' : contextUsage.ratio >= 0.65 ? 'warm' : 'normal';
  const canCompactNow = Boolean(sessionId && contextUsage && contextUsage.activeMessagesCount > 5 && !busy);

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
                    {getSkillIcon(skill.id)}
                  </svg>
                </span>
                <span className="agent-slash-copy">
                  <strong className="agent-slash-title-row">
                    <span>/{skill.label}</span>
                    {skill.custom && <span className="agent-skill-custom-badge">自定义</span>}
                  </strong>
                  <small>{skill.description}</small>
                </span>
              </button>
            ))}
            {sessionId && (!slashQuery || 'compact'.includes(slashQuery) || '压缩上下文'.includes(slashQuery)) && (
              <button
                type="button"
                className="agent-slash-option agent-slash-compact-action"
                disabled={!canCompactNow}
                onClick={() => void runCompactSession()}
              >
                <span className="agent-skill-icon is-mini" aria-hidden="true">
                  <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />
                  </svg>
                </span>
                <span className="agent-slash-copy">
                  <strong>/compact 压缩上下文</strong>
                  <small>{canCompactNow ? '将早期对话折叠为带页码出处摘要，释放上下文窗口' : '当前活跃对话较短，满 6 条消息后可压缩'}</small>
                </span>
              </button>
            )}
          </div>
        )}

        {/* Floating @ Mention Popover (Papers & Collections for Multi-Paper Comparison) */}
        {mentionOpen && (
          <div className="agent-popover agent-mention-popover" role="listbox" aria-label="提及本地论文或专题">
            <div className="agent-popover-head">
              <span>@ 指定对比论文或专题{mentions.length > 0 ? `（已选 ${mentions.length}）` : ''}</span>
              <span className="agent-popover-kbd">↑↓ · Enter</span>
            </div>
            <div className="agent-scope-popover-list">
              {mentionCandidates.map((cand, idx) => (
                <button
                  key={`${cand.kind}:${cand.id}`}
                  type="button"
                  role="option"
                  aria-selected={cand.selected}
                  className={
                    'agent-scope-option agent-mention-option'
                    + (idx === mentionHighlight ? ' is-highlighted' : '')
                    + (cand.selected ? ' is-selected' : '')
                  }
                  onMouseEnter={() => setMentionHighlight(idx)}
                  onClick={() => toggleMentionCandidate(cand)}
                >
                  <span className="agent-mention-option-main">
                    <span className={'agent-mention-kind is-' + cand.kind}>{cand.kind === 'collection' ? '专题' : '论文'}</span>
                    <span className="agent-scope-option-title">{cand.label}</span>
                  </span>
                  <small className={cand.selected ? 'agent-model-check-mark' : ''}>
                    {cand.selected ? '✓ 已选' : cand.meta}
                  </small>
                </button>
              ))}
              {mentionCandidates.length === 0 && (
                <p className="agent-models-empty">未找到匹配的本地论文或专题</p>
              )}
            </div>
          </div>
        )}

        {/* Floating Context Window & Compaction Popover */}
        {contextPopoverOpen && contextUsage && (
          <div className="agent-popover agent-context-popover" role="dialog" aria-label="会话上下文窗口与压缩">
            <div className="agent-popover-head">
              <span>上下文窗口</span>
              <span className="agent-popover-kbd">
                {formatTokenCount(contextUsage.estimatedTokens)} / {formatTokenCount(contextUsage.maxTokens)} ({contextPct}%)
              </span>
            </div>
            <div className="agent-context-meter-bar" aria-hidden="true">
              <div
                className={'agent-context-meter-fill is-' + contextLevel}
                style={{ width: `${Math.max(3, Math.min(100, contextPct))}%` }}
              />
            </div>
            <div className="agent-context-breakdown">
              <div className="agent-context-row">
                <span>系统提示与核心记忆</span>
                <code>{formatTokenCount(contextUsage.systemTokens)}</code>
              </div>
              {contextUsage.summaryTokens > 0 && (
                <div className="agent-context-row">
                  <span>早期压缩摘要（{contextUsage.compactedMessagesCount} 条）</span>
                  <code>{formatTokenCount(contextUsage.summaryTokens)}</code>
                </div>
              )}
              <div className="agent-context-row">
                <span>当前活跃对话（{contextUsage.activeMessagesCount} 条）</span>
                <code>{formatTokenCount(contextUsage.historyTokens)}</code>
              </div>
              <div className="agent-context-row is-muted">
                <span>自动压缩策略</span>
                <span>
                  {contextUsage.autoCompactThreshold > 0
                    ? `超过 ${Math.round(contextUsage.autoCompactThreshold * 100)}% 自动触发`
                    : '仅手动压缩'}
                </span>
              </div>
            </div>
            <div className="agent-context-actions">
              <button
                type="button"
                className="primary"
                disabled={!canCompactNow}
                onClick={() => void runCompactSession()}
              >
                {compacting ? '正在压缩…' : '立即压缩上下文 (/compact)'}
              </button>
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={() => {
                    setContextPopoverOpen(false);
                    onOpenSettings();
                  }}
                >
                  窗口设置
                </button>
              )}
            </div>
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

        {/* Armed Skill Tag & Attached @ Mentions */}
        {(activeSkillMeta || mentions.length > 0) && (
          <div className="agent-skill-bar" role="group" aria-label="已选文献与技能">
            {activeSkillMeta && (
              <span className="agent-armed-skill-tag">
                <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {getSkillIcon(activeSkillMeta.id)}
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
            )}
            {mentions.map(item => (
              <span
                key={`${item.kind}:${item.id}`}
                className={'agent-mention-chip is-' + item.kind}
                title={item.kind === 'collection' ? `专题：${item.label}` : `论文：《${item.label}》`}
              >
                <span className="agent-mention-at" aria-hidden="true">@</span>
                <span className="agent-mention-chip-label">
                  {item.kind === 'collection' ? `专题:${item.label}` : item.label}
                </span>
                <button
                  type="button"
                  className="agent-armed-skill-clear"
                  aria-label={`移除提及 ${item.label}`}
                  onClick={() => removeMention(item.kind, item.id)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Attached PDF Selection Quote (from 划词问栖研) */}
        {attachedQuote && (
          <div className="agent-attached-quote" role="group" aria-label="已引用原文选段">
            <span className="agent-attached-quote-badge">p.{attachedQuote.page}</span>
            <span className="agent-attached-quote-text" title={attachedQuote.quote}>
              “{attachedQuote.quote.replace(/\s+/g, ' ').trim()}”
            </span>
            <button
              type="button"
              className="agent-attached-quote-remove"
              aria-label="移除引用选段"
              onClick={() => setAttachedQuote(null)}
            >
              ×
            </button>
          </div>
        )}

        {/* Attached Image Thumbnails (Area Crop / Clipboard Paste) */}
        {attachedImages.length > 0 && (
          <div className="agent-attached-images" aria-label="已附带的论文截图或图表">
            {attachedImages.map(img => (
              <div key={img.id} className="agent-attached-img-card">
                <img src={img.dataUrl} alt={img.label || '附图'} />
                <span className="agent-attached-img-label">{img.label || '截图'}</span>
                <button
                  type="button"
                  className="agent-attached-img-remove"
                  aria-label={'移除附图 ' + (img.label || '')}
                  onClick={() => setAttachedImages(prev => prev.filter(item => item.id !== img.id))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          rows={2}
          value={input}
          maxLength={6000}
          disabled={disabled}
          aria-label="向栖研提问或下达研究任务"
          placeholder={
            compact
              ? (attachedQuote ? '针对所选段落提问，或直接回车解读…' : '提问本篇、输入 / 选技能，或让栖研帮你标重点…')
              : (placeholders[placeholderIndex % placeholders.length] ?? '键入 @ 指定多篇论文对比，粘贴截图（Ctrl+V）解读图表，或 / 唤出技能…')
          }
          onFocus={() => setInputFocused(true)}
          onBlur={() => setInputFocused(false)}
          onPaste={handleComposerPaste}
          onChange={event => {
            setInput(event.target.value);
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (mentionOpen && mentionCandidates.length > 0) {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setMentionHighlight(prev => (prev + 1) % mentionCandidates.length);
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setMentionHighlight(prev => (prev - 1 + mentionCandidates.length) % mentionCandidates.length);
                return;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault();
                const picked = mentionCandidates[mentionHighlight];
                if (picked) toggleMentionCandidate(picked);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                if (inlineAtMatch) setInput(prev => prev.slice(0, inlineAtMatch.start));
                return;
              }
            }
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
                if (input.startsWith('/')) setInput('');
                return;
              }
            }
            if (event.key === 'Escape' && (scopePickerOpen || modelPickerOpen || reasoningPickerOpen || contextPopoverOpen)) {
              event.preventDefault();
              closeAllPopovers();
              return;
            }
            if (((event.ctrlKey || event.metaKey) && event.key === 'Enter')
              || (!event.shiftKey && !event.altKey && event.key === 'Enter')) {
              if ((input.trim() || attachedImages.length > 0 || attachedQuote) && !busy) {
                event.preventDefault();
                void send();
              }
            }
          }}
        />

        <div className="agent-composer-footer">
          <div className="agent-composer-tools">
            {compact && (
              <button
                type="button"
                className={'agent-composer-chip agent-slash-trigger-chip' + (slashOpen ? ' is-open' : '')}
                title="选择科研技能（或输入 /）"
                aria-label="选择科研技能"
                disabled={busy}
                onClick={() => {
                  if (slashOpen) {
                    setInput('');
                  } else {
                    setInput('/');
                    pulseAndFocusComposer();
                  }
                }}
              >
                <span>/</span>
              </button>
            )}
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
          </div>

          <div className="agent-composer-btns">
            {/* Live Context Window Usage & One-Click Compaction Pill */}
            {contextUsage && messages.length > 0 && (
              <button
                type="button"
                className={
                  'agent-composer-chip agent-context-chip is-' + contextLevel
                  + (contextPopoverOpen ? ' is-open' : '')
                }
                aria-expanded={contextPopoverOpen}
                title={`当前上下文约 ${formatTokenCount(contextUsage.estimatedTokens)} / ${formatTokenCount(contextUsage.maxTokens)} tokens（点击查看详情或压缩）`}
                disabled={compacting}
                onClick={() => {
                  const next = !contextPopoverOpen;
                  closeAllPopovers();
                  setContextPopoverOpen(next);
                }}
              >
                <svg className="agent-context-ring" width={13} height={13} viewBox="0 0 18 18" aria-hidden="true">
                  <circle className="agent-context-ring-track" cx="9" cy="9" r="6.5" />
                  <circle
                    className="agent-context-ring-fill"
                    cx="9"
                    cy="9"
                    r="6.5"
                    strokeDasharray={40.84}
                    strokeDashoffset={40.84 * (1 - Math.max(0.04, Math.min(1, contextUsage.ratio)))}
                  />
                </svg>
                <span>
                  {compacting
                    ? '压缩中…'
                    : compact
                      ? `${contextPct}%`
                      : `${formatTokenCount(contextUsage.estimatedTokens)}/${formatTokenCount(contextUsage.maxTokens)}`}
                </span>
              </button>
            )}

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
                aria-label="发送给栖研"
                title="发送 (Enter)"
                disabled={busy || (!input.trim() && attachedImages.length === 0 && !attachedQuote)}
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
      aria-label="栖研对话"
    >
      {!compact && isEmpty && <div className="agent-ambient-bg" aria-hidden="true" />}

      <div className="agent-chat-messages" role="log" aria-live="polite">
        {isEmpty && (
          <div key={resetNonce} className={'agent-hero' + (compact ? ' is-compact' : '')}>
            {compact ? (
              <div className="agent-hero-head is-compact">
                <AgentLogoMark className="agent-hero-logo" size={32} motion="idle" />
                <div>
                  <h2>栖研 · 本篇论文</h2>
                  <p className="agent-hero-sub">翻阅《{scopeLabel}》原文与批注</p>
                </div>
              </div>
            ) : (
              <div className="agent-kinetic-hero">
                <div className={'agent-hero-logo-wrap' + (currentModel ? ' is-ready' : '')}>
                  <AgentLogoMark className="agent-hero-logo" size={56} motion="idle" />
                </div>
                <h2 className="agent-kinetic-title" aria-label={kineticHeadlines[0]}>
                  <span className="agent-kinetic-text">{typedHeadline}</span>
                  <span className="agent-kinetic-caret" aria-hidden="true" />
                </h2>
              </div>
            )}

            {/* Centered omnibox composer */}
            {!compact && renderComposer(true)}

            {/* Ultra-clean spotlight skill pills (built-in + enabled custom skills) */}
            <div className={compact ? 'agent-skill-grid' : 'agent-skill-dock'}>
              {unifiedSkills.map((skill, idx) => {
                const armed = activeSkill === skill.id;
                return (
                  <div
                    key={skill.id}
                    className={(compact ? 'agent-skill-card' : 'agent-skill-dock-item') + (armed ? ' is-armed' : '') + (skill.custom ? ' is-custom' : '')}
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
                        {getSkillIcon(skill.id)}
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

        {messages.map((msg, msgIdx) => {
          const isCompactedBoundary = Boolean(
            compaction
            && compaction.compactedThroughSeq > 0
            && (
              msg.seq === compaction.compactedThroughSeq
              || (msg.seq === undefined && msgIdx === compaction.compactedMessageCount - 1)
            ),
          );
          return (
            <Fragment key={msg.id}>
              <div className={'agent-msg ' + (msg.role === 'user' ? 'agent-msg-user' : 'agent-msg-assistant')}>
                {msg.role === 'assistant' && (
                  <div className="agent-msg-head">
                    <span className="agent-msg-role">
                      <AgentLogoMark className="agent-msg-avatar" size={18} motion="none" />
                      <span>栖研{msg.model ? ' · ' + msg.model : ''}</span>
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
                          <div className="agent-tool-head-right">
                            {step.status === 'done' && step.translatedPaperId && onOpenTranslatedPaper && (
                              <button
                                type="button"
                                className="agent-tool-open-bilingual-btn"
                                title="在阅读器中打开左右双语对照视图（可一键导出双语 PDF）"
                                onClick={() => onOpenTranslatedPaper(step.translatedPaperId!, step.translatedPage ?? 1)}
                              >
                                ✦ 双语对照阅读
                              </button>
                            )}
                            {step.status === 'done' && step.undoId && (
                              step.undone || undoneIds.has(step.undoId) ? (
                                <span className="agent-tool-undone-badge">已撤销</span>
                              ) : (
                                <button
                                  type="button"
                                  className="agent-tool-undo-btn"
                                  disabled={busy || undoingIds.has(step.undoId)}
                                  title="回滚本次 Agent 写入操作"
                                  onClick={() => void handleUndoWrite(step.undoId!)}
                                >
                                  {undoingIds.has(step.undoId) ? '撤销中…' : '撤销写入'}
                                </button>
                              )
                            )}
                            <span className={'agent-tool-status is-' + step.status}>{TOOL_STATUS_LABELS[step.status]}</span>
                          </div>
                        </div>
                        {step.argsSummary && <span className="agent-tool-args">{step.argsSummary}</span>}
                        {step.resultSummary && <span className="agent-tool-result">{step.resultSummary}</span>}
                        {renderStepArtifacts(step.artifacts)}
                      </div>
                    ))}
                  </div>
                )}
                {msg.role === 'assistant' ? (
                  <div className="agent-msg-body agent-msg-markdown">
                    <AgentMarkdown
                      content={msg.content}
                      citations={msg.citations}
                      papers={papers}
                      scope={scope}
                      onOpenCitation={onOpenCitation}
                    />
                  </div>
                ) : (
                  <>
                    {msg.mentions && msg.mentions.length > 0 && (
                      <div className="agent-user-mentions" aria-label="本轮提及的论文或专题">
                        {msg.mentions.map(item => (
                          item.kind === 'paper' ? (
                            <button
                              key={`${item.kind}:${item.id}`}
                              type="button"
                              className="agent-user-mention-pill"
                              title={`打开《${item.label}》`}
                              onClick={() => onOpenCitation({ paperId: item.id, paperTitle: item.label, page: 1 })}
                            >
                              @{item.label}
                            </button>
                          ) : (
                            <span key={`${item.kind}:${item.id}`} className="agent-user-mention-pill is-collection">
                              @专题:{item.label}
                            </span>
                          )
                        ))}
                      </div>
                    )}
                    {msg.images && msg.images.length > 0 && (
                      <div className="agent-user-images" aria-label="随提问发送的图表或公式截图">
                        {msg.images.map(img => (
                          <figure key={img.id} className="agent-user-img-thumb">
                            <img src={img.dataUrl} alt={img.label || '论文截图'} />
                            {(img.label || img.page) && (
                              <figcaption>{img.label || `第 ${img.page} 页截图`}</figcaption>
                            )}
                          </figure>
                        ))}
                      </div>
                    )}
                    <div className="agent-msg-body">{msg.content}</div>
                  </>
                )}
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
                    <button
                      type="button"
                      title="自动将 [p.X] / [paper:id|p.X] 转为 LaTeX \\cite{key} 并附配套 .bib 条目"
                      onClick={() => copyManuscriptFormat(msg.id, 'latex', msg.content)}
                    >
                      {copiedActionKey === `${msg.id}:latex` ? '已复制 LaTeX ✓' : '复制 LaTeX'}
                    </button>
                    <button
                      type="button"
                      title="自动按首次出现顺序转为 [1][2] 编号并在文末附 GB/T 7714 参考文献表"
                      onClick={() => copyManuscriptFormat(msg.id, 'gbt', msg.content)}
                    >
                      {copiedActionKey === `${msg.id}:gbt` ? '已复制 GB/T 7714 ✓' : '复制 GB/T 7714'}
                    </button>
                    {onSaveToNote && <button type="button" disabled={busy} onClick={() => onSaveToNote('栖研对话摘录', msg.content)}>转存草稿</button>}
                  </div>
                )}
              </div>

              {isCompactedBoundary && compaction && (
                <details className="agent-compaction-divider" aria-label="已压缩早期上下文摘要">
                  <summary>
                    <span className="agent-compaction-line" aria-hidden="true" />
                    <span className="agent-compaction-pill">
                      ✦ 以上 {compaction.compactedMessageCount} 条早期对话已压缩为摘要 · 点击展开核对
                    </span>
                    <span className="agent-compaction-line" aria-hidden="true" />
                  </summary>
                  <div className="agent-compaction-body">
                    <AgentMarkdown
                      content={compaction.summary}
                      papers={papers}
                      scope={scope}
                      onOpenCitation={onOpenCitation}
                    />
                  </div>
                </details>
              )}
            </Fragment>
          );
        })}

        {activeRunId && (
          <div className="agent-msg agent-msg-assistant is-streaming" aria-busy="true">
            <div className="agent-msg-head">
              <span className="agent-msg-role">
                <AgentLogoMark className="agent-msg-avatar" size={18} motion="thinking" />
                <span>栖研{streamingModel ? ' · ' + streamingModel : ''}</span>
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
                    {renderStepArtifacts(step.artifacts)}
                  </div>
                ))}
              </div>
            )}
            {pendingApproval && (
              <div className="agent-approval-card" role="region" aria-label="操作审批">
                <div className="agent-approval-head">
                  <strong>请求批准：{pendingApproval.label}</strong>
                  <span className="agent-approval-badge">需人工确认</span>
                </div>
                <pre className="agent-approval-preview">{pendingApproval.preview}</pre>
                <div className="agent-approval-actions">
                  <button type="button" className="primary" onClick={() => void resolveApproval(true)}>
                    {pendingApproval.toolName === 'run_command' ? '批准执行' : '批准写入'}
                  </button>
                  <button type="button" onClick={() => void resolveApproval(false)}>拒绝</button>
                </div>
              </div>
            )}
            <div className="agent-msg-body agent-msg-markdown">
              <AgentMarkdown
                content={streamingText}
                papers={papers}
                scope={scope}
                streaming
                onOpenCitation={onOpenCitation}
              />
            </div>
          </div>
        )}

        {compactNotice && (
          <div className="agent-compact-notice" role="status">
            <span>✦ {compactNotice}</span>
          </div>
        )}

        {error && (
          <div className="agent-error-box" role="alert">
            <span>{error}</span>
            {onOpenSettings && <button type="button" onClick={onOpenSettings}>打开栖研设置</button>}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Bottom-docked composer when conversing or in compact reader sidebar */}
      {(compact || !isEmpty) && renderComposer(false)}

      {lightboxArtifact && lightboxArtifact.previewDataUrl && (
        <div
          className="agent-artifact-lightbox"
          role="dialog"
          aria-label={`预览图片 ${lightboxArtifact.name}`}
          onClick={() => setLightboxArtifact(null)}
        >
          <div className="agent-artifact-lightbox-inner" onClick={e => e.stopPropagation()}>
            <div className="agent-artifact-lightbox-head">
              <strong>{lightboxArtifact.relPath}</strong>
              <div className="agent-artifact-mini-btns">
                <button type="button" onClick={() => void openWorkspaceArtifact(lightboxArtifact.relPath, 'open')}>用系统查看</button>
                <button type="button" onClick={() => void openWorkspaceArtifact(lightboxArtifact.relPath, 'reveal')}>打开所在目录</button>
                <button type="button" className="primary" onClick={() => setLightboxArtifact(null)}>关闭</button>
              </div>
            </div>
            <img src={lightboxArtifact.previewDataUrl} alt={lightboxArtifact.name} />
          </div>
        </div>
      )}
    </div>
  );
}
