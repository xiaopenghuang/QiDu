import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentCustomSkill, AgentImageAttachment, AgentSessionSummary, AgentSettings, AiAssistantKind, AiAssistantResult, Paper, QiduAPI, TranslationAiMode, TranslationProviderId, TranslationRequest, TranslationResult, TranslationSettings, TranslationTargetLang } from '../../../shared/contracts';
import { TRANSLATION_PROVIDERS } from '../../../shared/translation';
import { AgentChatView } from '../agent/AgentChatView';
import { AgentSettingsDialog } from '../agent/AgentSettingsDialog';
import { ReaderIcon } from './ReaderIcons';

function cleanError(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error)) return fallback;
  return cause.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim() || fallback;
}

interface ReaderTranslationPanelProps {
  selectedQuote: string;
  paperTitle: string;
  currentPage?: number;
  pageCount?: number;
  hasSelection: boolean;
  busy: boolean;
  onExtractPageParagraphs?(page: number): Promise<string[]>;
  onTranslate(request: TranslationRequest): Promise<TranslationResult>;
  onGetSettings(): Promise<TranslationSettings>;
  onCopyText(text: string): void;
  onSaveAsComment(translated: string): void;
  onExcerptBilingual(source: string, translated: string, providerLabel: string): void;
  onOpenSettings?(): void;
}

interface BilingualPair {
  source: string;
  translated: string;
  providerLabel: string;
  cached: boolean;
}

export function ReaderTranslationPanel({
  selectedQuote, paperTitle, currentPage = 1, pageCount = 1, hasSelection, busy,
  onExtractPageParagraphs, onTranslate, onGetSettings, onCopyText, onSaveAsComment, onExcerptBilingual, onOpenSettings,
}: ReaderTranslationPanelProps) {
  const [translateMode, setTranslateMode] = useState<'selection' | 'bilingual'>('selection');
  const [settings, setSettings] = useState<TranslationSettings | null>(null);
  const [provider, setProvider] = useState<TranslationProviderId>('microsoft');
  const [targetLang, setTargetLang] = useState<TranslationTargetLang>('auto');
  const [aiMode, setAiMode] = useState<TranslationAiMode>('translate');
  const [manualText, setManualText] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<TranslationResult | null>(null);
  const [error, setError] = useState('');
  const seqRef = useRef(0);
  const lastAutoQuote = useRef('');

  // Page-synced bilingual reading state
  const [autoSyncPage, setAutoSyncPage] = useState(false);
  const [pagePairs, setPagePairs] = useState<BilingualPair[]>([]);
  const [pageLoading, setPageLoading] = useState(false);
  const [pageProgress, setPageProgress] = useState<{ done: number; total: number } | null>(null);
  const [pageError, setPageError] = useState('');
  const pageRunRef = useRef(0);
  const pageCacheRef = useRef<Map<string, BilingualPair[]>>(new Map());

  useEffect(() => {
    let ignore = false;
    void onGetSettings().then(data => {
      if (ignore) return;
      setSettings(data);
      setProvider(data.defaultProvider);
      setTargetLang(data.targetLang);
      setAiMode(data.aiMode);
    }).catch(() => undefined);
    return () => { ignore = true; };
  }, [onGetSettings]);

  const execute = useCallback(async (text: string, opts?: { provider?: TranslationProviderId; targetLang?: TranslationTargetLang; aiMode?: TranslationAiMode; forceRefresh?: boolean }) => {
    const clean = text.trim();
    if (!clean) return;
    const seq = ++seqRef.current;
    setLoading(true); setError('');
    try {
      const nextProvider = opts?.provider ?? provider;
      const nextTarget = opts?.targetLang ?? targetLang;
      const nextMode = opts?.aiMode ?? aiMode;
      const res = await onTranslate({
        text: clean,
        provider: nextProvider,
        targetLang: nextTarget,
        aiMode: nextMode,
        paperTitle,
        forceRefresh: opts?.forceRefresh,
      });
      if (seq !== seqRef.current) return;
      setResult(res);
    } catch (cause) {
      if (seq !== seqRef.current) return;
      setResult(null);
      setError(cleanError(cause, '翻译失败，请检查网络或配置后重试'));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [aiMode, onTranslate, paperTitle, provider, targetLang]);

  useEffect(() => {
    const trimmed = selectedQuote.trim();
    if (!trimmed || trimmed === lastAutoQuote.current) return;
    lastAutoQuote.current = trimmed;
    setManualText(trimmed);
    if (translateMode === 'selection') void execute(trimmed);
  }, [selectedQuote, execute, translateMode]);

  const translateCurrentPage = useCallback(async (forceRefresh = false) => {
    if (!onExtractPageParagraphs) return;
    const cacheKey = `${currentPage}:${provider}:${targetLang}:${aiMode}`;
    if (!forceRefresh) {
      const cached = pageCacheRef.current.get(cacheKey);
      if (cached && cached.length > 0) {
        setPagePairs(cached);
        setPageError('');
        setPageProgress(null);
        return;
      }
    }
    const runId = ++pageRunRef.current;
    setPageLoading(true);
    setPageError('');
    setPagePairs([]);
    setPageProgress(null);
    try {
      const paragraphs = await onExtractPageParagraphs(currentPage);
      if (runId !== pageRunRef.current) return;
      if (paragraphs.length === 0) {
        setPageError(`第 ${currentPage} 页未提取到可翻译文字层（可能是扫描图片页，可框选后用右侧 AI 多模态解读）。`);
        return;
      }
      setPageProgress({ done: 0, total: paragraphs.length });
      const pairs: BilingualPair[] = [];
      for (let i = 0; i < paragraphs.length; i++) {
        if (runId !== pageRunRef.current) return;
        const para = paragraphs[i];
        const res = await onTranslate({
          text: para,
          provider,
          targetLang: targetLang === 'auto' ? 'zh' : targetLang,
          aiMode,
          paperTitle,
          forceRefresh,
        });
        if (runId !== pageRunRef.current) return;
        pairs.push({
          source: para,
          translated: res.translatedText,
          providerLabel: res.providerLabel,
          cached: res.cached,
        });
        setPagePairs([...pairs]);
        setPageProgress({ done: i + 1, total: paragraphs.length });
      }
      pageCacheRef.current.set(cacheKey, pairs);
    } catch (cause) {
      if (runId !== pageRunRef.current) return;
      setPageError(cleanError(cause, '整页对照翻译失败，请检查引擎配置'));
    } finally {
      if (runId === pageRunRef.current) {
        setPageLoading(false);
        setPageProgress(null);
      }
    }
  }, [aiMode, currentPage, onExtractPageParagraphs, onTranslate, paperTitle, provider, targetLang]);

  useEffect(() => {
    if (translateMode !== 'bilingual') return;
    const cacheKey = `${currentPage}:${provider}:${targetLang}:${aiMode}`;
    const cached = pageCacheRef.current.get(cacheKey);
    if (cached && cached.length > 0) {
      setPagePairs(cached);
      setPageError('');
      return;
    }
    setPagePairs([]);
    setPageError('');
    if (!autoSyncPage) return;
    const timer = window.setTimeout(() => {
      void translateCurrentPage(false);
    }, 420);
    return () => window.clearTimeout(timer);
  }, [aiMode, autoSyncPage, currentPage, provider, targetLang, translateCurrentPage, translateMode]);

  const stopPageTranslation = () => {
    pageRunRef.current += 1;
    setPageLoading(false);
    setPageProgress(null);
  };

  const traditional = TRANSLATION_PROVIDERS.filter(item => item.category === 'traditional');
  const ai = TRANSLATION_PROVIDERS.filter(item => item.category === 'ai');

  return (
    <div className="reader-side-translate" aria-label="侧栏对照翻译">
      <div className="reader-ai-top-row">
        <div className="reader-ai-mode-switch" role="tablist" aria-label="翻译阅读模式">
          <button
            type="button"
            role="tab"
            aria-selected={translateMode === 'selection'}
            className={translateMode === 'selection' ? 'is-active' : ''}
            onClick={() => setTranslateMode('selection')}
          >
            划词翻译
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={translateMode === 'bilingual'}
            className={translateMode === 'bilingual' ? 'is-active' : ''}
            onClick={() => setTranslateMode('bilingual')}
          >
            整页双语对照
          </button>
        </div>
        {onOpenSettings && (
          <button type="button" className="reader-ai-settings-btn" onClick={onOpenSettings}>引擎设置</button>
        )}
      </div>
      <div className="reader-side-translate-controls">
        <select
          aria-label="侧栏翻译引擎"
          value={provider}
          disabled={loading || pageLoading}
          onChange={event => {
            const next = event.target.value as TranslationProviderId;
            setProvider(next);
            if (translateMode === 'selection' && manualText.trim()) void execute(manualText, { provider: next });
          }}
        >
          <optgroup label="传统翻译">
            {traditional.map(item => <option key={item.id} value={item.id}>{item.shortLabel}{settings?.providers[item.id].configured ? '' : '（需配置）'}</option>)}
          </optgroup>
          <optgroup label="AI 学术翻译">
            {ai.map(item => <option key={item.id} value={item.id}>{item.shortLabel}{settings?.providers[item.id].configured ? '' : '（需配置）'}</option>)}
          </optgroup>
        </select>
        <select
          aria-label="侧栏翻译方向"
          value={targetLang}
          disabled={loading || pageLoading}
          onChange={event => {
            const next = event.target.value as TranslationTargetLang;
            setTargetLang(next);
            if (translateMode === 'selection' && manualText.trim()) void execute(manualText, { targetLang: next });
          }}
        >
          <option value="auto">智能互译</option>
          <option value="zh">译为中文</option>
          <option value="en">译为英文</option>
        </select>
        {provider === 'openai-compatible' && (
          <div className="reader-pop-ai-mode" role="group" aria-label="侧栏 AI 翻译风格">
            <button type="button" className={aiMode === 'translate' ? 'is-active' : ''} disabled={loading || pageLoading} onClick={() => { setAiMode('translate'); if (translateMode === 'selection' && manualText.trim()) void execute(manualText, { aiMode: 'translate' }); }}>直译</button>
            <button type="button" className={aiMode === 'explain' ? 'is-active' : ''} disabled={loading || pageLoading} onClick={() => { setAiMode('explain'); if (translateMode === 'selection' && manualText.trim()) void execute(manualText, { aiMode: 'explain' }); }}>解释</button>
          </div>
        )}
      </div>

      {translateMode === 'bilingual' ? (
        <div className="reader-bilingual-pane" aria-label="整页双语对照">
          <div className="reader-bilingual-bar">
            <span className="reader-bilingual-page">第 {currentPage} / {Math.max(1, pageCount)} 页</span>
            <label className="reader-bilingual-sync">
              <input
                type="checkbox"
                checked={autoSyncPage}
                onChange={event => setAutoSyncPage(event.target.checked)}
              />
              <span>随翻页同步</span>
            </label>
          </div>
          <div className="reader-side-translate-btns">
            {pageLoading ? (
              <button type="button" className="danger" onClick={stopPageTranslation}>
                停止{pageProgress ? ` (${pageProgress.done}/${pageProgress.total})` : '…'}
              </button>
            ) : (
              <button
                type="button"
                className="reader-pop-primary"
                disabled={!onExtractPageParagraphs}
                onClick={() => void translateCurrentPage(false)}
              >
                ✦ 翻译第 {currentPage} 页
              </button>
            )}
            <button
              type="button"
              disabled={pageLoading || !onExtractPageParagraphs}
              onClick={() => void translateCurrentPage(true)}
            >
              强制重译
            </button>
          </div>
          {pageError && (
            <div className="reader-side-error" role="alert">
              <p>{pageError}</p>
              {onOpenSettings && <button type="button" onClick={onOpenSettings}>打开翻译设置</button>}
            </div>
          )}
          {pagePairs.length === 0 && !pageLoading && !pageError && (
            <p className="reader-muted">
              点击上方「翻译第 {currentPage} 页」逐段生成双语对照卡片；勾选「随翻页同步」后翻页自动切换对应页译文（已译段落自动命中本地 SQLite 缓存）。
            </p>
          )}
          {pagePairs.length > 0 && (
            <div className="reader-bilingual-list">
              {pagePairs.map((pair, idx) => (
                <article key={`${currentPage}-${idx}`} className="reader-bilingual-card">
                  <div className="reader-bilingual-src">{pair.source}</div>
                  <div className="reader-bilingual-tgt">{pair.translated}</div>
                  <div className="reader-bilingual-card-foot">
                    <span>第 {idx + 1} 段{pair.cached ? ' · 缓存' : ''}</span>
                    <div className="reader-bilingual-card-btns">
                      <button type="button" onClick={() => onCopyText(pair.translated)}>复制</button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onExcerptBilingual(pair.source, pair.translated, pair.providerLabel)}
                      >
                        双语摘录
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
      <p className="reader-muted">保持此面板展开时，在左侧正文划选任意段落都会自动在此处对照翻译，不遮挡 PDF 正文。</p>
      <form className="reader-side-translate-form" onSubmit={event => { event.preventDefault(); void execute(manualText); }}>
        <textarea
          rows={4}
          value={manualText}
          maxLength={4500}
          placeholder="在左侧划选论文文本，或直接粘贴需要翻译的英文/中文段落…"
          aria-label="待翻译文本"
          onChange={event => setManualText(event.target.value)}
        />
        <div className="reader-side-translate-btns">
          <button type="submit" className="reader-pop-primary" disabled={loading || !manualText.trim()}>
            {loading ? '翻译中…' : '立即翻译'}
          </button>
          <button type="button" disabled={loading || !manualText.trim()} onClick={() => void execute(manualText, { forceRefresh: true })}>
            刷新重译
          </button>
          {onOpenSettings && (
            <button type="button" className="reader-pop-link" onClick={onOpenSettings}>引擎设置</button>
          )}
        </div>
      </form>

      {error && (
        <div className="reader-side-error" role="alert">
          <p>{error}</p>
          {onOpenSettings && <button type="button" onClick={onOpenSettings}>打开翻译设置</button>}
        </div>
      )}

      {result && !loading && (
        <div className="reader-side-result" role="region" aria-label="侧栏译文结果">
          <div className="reader-side-result-meta">
            <span>{result.providerLabel}{result.cached ? ' · 本地缓存' : ` · ${result.durationMs}ms`}</span>
          </div>
          <div className="reader-side-result-text">{result.translatedText}</div>
          <div className="reader-side-result-actions">
            <button type="button" onClick={() => onCopyText(result.translatedText)}>复制译文</button>
            {hasSelection && <button type="button" disabled={busy} onClick={() => onSaveAsComment(result.translatedText)}>存为批注</button>}
            <button type="button" disabled={busy} onClick={() => onExcerptBilingual(result.sourceText, result.translatedText, result.providerLabel)}>双语摘录笔记</button>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}

interface ReaderAiPanelProps {
  api: QiduAPI;
  paper: Paper;
  busy: boolean;
  handoffSession?: { sessionId: string; nonce: number };
  pendingVisual?: { prompt: string; image: AgentImageAttachment; nonce: number };
  pendingQuote?: { quote: string; page: number; nonce: number };
  refreshNonce?: number;
  onRunAssistant(kind: AiAssistantKind, question?: string, forceRefresh?: boolean): Promise<AiAssistantResult>;
  onJumpToPage(page: number): void;
  onOpenOtherPaper?(paperId: string, page: number, sessionId: string | null, openBilingual?: boolean): void;
  onOpenBilingualView?(page: number): void;
  onCopyText(text: string): void;
  onSaveToNote(heading: string, content: string): void;
  onLibraryMutated?(): void;
  onOpenSettings?(): void;
}

const QUICK_QUESTIONS = [
  '这篇论文的核心方法与技术路线是什么？',
  '主要实验指标、对比基线和关键结论有哪些？',
  '论文提到了哪些局限性或未来研究方向？',
];

export function ReaderAiPanel({ api, paper, busy, handoffSession, pendingVisual, pendingQuote, refreshNonce = 0, onRunAssistant, onJumpToPage, onOpenOtherPaper, onOpenBilingualView, onCopyText, onSaveToNote, onLibraryMutated, onOpenSettings }: ReaderAiPanelProps) {
  const [mode, setMode] = useState<'agent' | 'quick'>('agent');
  const [agentSessionId, setAgentSessionId] = useState<string | null>(() => handoffSession?.sessionId ?? null);
  const [agentSessions, setAgentSessions] = useState<AgentSessionSummary[]>([]);
  const [showAgentSettings, setShowAgentSettings] = useState(false);
  const [agentSettings, setAgentSettings] = useState<AgentSettings | null>(null);
  const [customSkills, setCustomSkills] = useState<AgentCustomSkill[]>([]);
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState<AiAssistantKind | null>(null);
  const [overview, setOverview] = useState<AiAssistantResult | null>(null);
  const [qaHistory, setQaHistory] = useState<Array<{ question: string; result: AiAssistantResult }>>([]);
  const [error, setError] = useState('');
  const appliedHandoffNonce = useRef<number | undefined>(handoffSession?.nonce);

  const loadAgentSessions = useCallback(async () => {
    try {
      const list = await api.agentListSessions();
      setAgentSessions(list);
      return list;
    } catch {
      return [] as AgentSessionSummary[];
    }
  }, [api]);

  // Switch to agent mode automatically when user triggers area-box Vision analysis or 划词问栖研
  useEffect(() => {
    if (pendingVisual || pendingQuote) setMode('agent');
  }, [pendingVisual, pendingQuote]);

  // Reload sessions when panel becomes active again so live Home sessions appear immediately
  useEffect(() => {
    if (refreshNonce > 0) {
      void loadAgentSessions().then(list => {
        setAgentSessionId(current => {
          if (current && list.some(item => item.id === current)) return current;
          const paperSession = list.find(item => item.scope.kind === 'paper' && item.scope.paperId === paper.id);
          return paperSession?.id ?? current;
        });
      });
    }
  }, [refreshNonce, loadAgentSessions, paper.id]);

  // Apply explicit citation-jump handoff immediately (keeps exact ongoing Agent conversation!)
  useEffect(() => {
    if (!handoffSession || handoffSession.nonce === appliedHandoffNonce.current) return;
    appliedHandoffNonce.current = handoffSession.nonce;
    setMode('agent');
    setAgentSessionId(handoffSession.sessionId);
    void loadAgentSessions();
  }, [handoffSession, loadAgentSessions]);

  const loadCustomSkills = useCallback(async () => {
    try {
      const list = await api.agentListCustomSkills();
      setCustomSkills(list);
    } catch { /* ignore */ }
  }, [api]);

  // Load settings & auto-resume latest paper-scoped session if no handoff was provided
  useEffect(() => {
    let cancelled = false;
    void api.agentSettings().then(data => { if (!cancelled) setAgentSettings(data); }).catch(() => undefined);
    void loadCustomSkills();
    void loadAgentSessions().then(list => {
      if (cancelled) return;
      if (handoffSession?.sessionId) {
        setAgentSessionId(handoffSession.sessionId);
        return;
      }
      const paperSession = list.find(item => item.scope.kind === 'paper' && item.scope.paperId === paper.id);
      setAgentSessionId(current => {
        if (current && list.some(item => item.id === current)) return current;
        return paperSession?.id ?? null;
      });
    });
    return () => { cancelled = true; };
  }, [api, handoffSession?.sessionId, loadAgentSessions, loadCustomSkills, paper.id]);

  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<AgentSettings>).detail;
      if (detail) setAgentSettings(detail);
    };
    window.addEventListener('qidu:agent-settings-changed', onChanged);
    return () => window.removeEventListener('qidu:agent-settings-changed', onChanged);
  }, []);

  const runOverview = async (forceRefresh = false) => {
    if (loading) return;
    setLoading('overview'); setError('');
    try {
      const res = await onRunAssistant('overview', undefined, forceRefresh);
      setOverview(res);
    } catch (cause) {
      setError(cleanError(cause, '生成论文速览失败，请检查 AI 模型配置'));
    } finally {
      setLoading(null);
    }
  };

  const askQuestion = async (rawQ: string) => {
    const clean = rawQ.trim();
    if (!clean || loading) return;
    setLoading('qa'); setError('');
    try {
      const res = await onRunAssistant('qa', clean);
      setQaHistory(current => [{ question: clean, result: res }, ...current].slice(0, 12));
      setQuestion('');
    } catch (cause) {
      setError(cleanError(cause, 'AI 问答失败，请检查 AI 模型配置'));
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="reader-side-ai" aria-label="AI 文献辅助">
      <div className="reader-ai-unified-bar">
        <div className="reader-ai-seg" role="group" aria-label="AI 辅助模式">
          <button type="button" className={mode === 'agent' ? 'is-active' : ''} aria-pressed={mode === 'agent'} onClick={() => setMode('agent')}>栖研</button>
          <button type="button" className={mode === 'quick' ? 'is-active' : ''} aria-pressed={mode === 'quick'} onClick={() => setMode('quick')}>速览</button>
        </div>
        {mode === 'agent' ? (
          <>
            <select
              className="reader-ai-session-select"
              aria-label="切换栖研对话"
              value={agentSessionId ?? ''}
              disabled={busy}
              onChange={event => setAgentSessionId(event.target.value || null)}
            >
              <option value="">新对话</option>
              {agentSessions.map(item => (
                <option key={item.id} value={item.id}>
                  {item.title.slice(0, 22)}{item.title.length > 22 ? '…' : ''} ({item.messageCount})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="reader-ai-icon-btn"
              title="新建对话"
              aria-label="新建对话"
              disabled={busy}
              onClick={() => setAgentSessionId(null)}
            >
              <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          </>
        ) : (
          <div className="reader-ai-bar-spacer" />
        )}
        <button
          type="button"
          className="reader-ai-icon-btn"
          title="栖研设置"
          aria-label="栖研设置"
          onClick={() => setShowAgentSettings(true)}
        >
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z" />
          </svg>
        </button>
      </div>

      {mode === 'agent' ? (
        <AgentChatView
          api={api}
          scope={{ kind: 'paper', paperId: paper.id }}
          sessionId={agentSessionId}
          pendingVisual={pendingVisual}
          pendingQuote={pendingQuote}
          refreshNonce={refreshNonce}
          compact
          disabled={busy}
          scopeLabel={(paper.bibliographicTitle || paper.title).slice(0, 22)}
          customSkills={customSkills}
          currentModel={agentSettings?.configured ? agentSettings.model : undefined}
          availableModels={agentSettings?.availableModels}
          reasoningEffort={agentSettings?.reasoningEffort ?? 'auto'}
          onSelectModel={async modelId => {
            const updated = await api.updateAgentSettings({ model: modelId });
            setAgentSettings(updated);
            window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
          }}
          onSelectReasoning={async effort => {
            const updated = await api.updateAgentSettings({ reasoningEffort: effort });
            setAgentSettings(updated);
            window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
          }}
          onSessionResolved={id => {
            setAgentSessionId(id);
            void loadAgentSessions();
          }}
          onLibraryMutated={onLibraryMutated}
          onOpenCitation={cite => {
            if (cite.paperId === paper.id) onJumpToPage(cite.page);
            else onOpenOtherPaper?.(cite.paperId, cite.page, agentSessionId);
          }}
          onOpenTranslatedPaper={(targetPaperId, targetPage) => {
            if (targetPaperId === paper.id) {
              onOpenBilingualView?.(targetPage);
            } else {
              onOpenOtherPaper?.(targetPaperId, targetPage, agentSessionId, true);
            }
          }}
          onCopyText={onCopyText}
          onSaveToNote={onSaveToNote}
          onOpenSettings={() => setShowAgentSettings(true)}
        />
      ) : (
        <>
          <h3>快速结构化速览</h3>
          <p className="reader-muted">
            一键发送本篇本地提取的正文切片至已配置的 AI 接口，结果按原文哈希缓存在本地 SQLite 中。
          </p>

          <div className="reader-ai-actions-row">
            <button type="button" className="reader-pop-primary" disabled={loading !== null} onClick={() => void runOverview(false)}>
              <ReaderIcon name="sparkles" size={13} />
              <span>{loading === 'overview' ? '正在提炼速览…' : overview ? '查看结构化速览' : '生成论文速览'}</span>
            </button>
            {overview && (
              <button type="button" disabled={loading !== null} onClick={() => void runOverview(true)}>重新生成</button>
            )}
            {onOpenSettings && (
              <button type="button" className="reader-pop-link" onClick={onOpenSettings}>AI 设置</button>
            )}
          </div>

          {error && (
            <div className="reader-side-error" role="alert">
              <p>{error}</p>
              {onOpenSettings && <button type="button" onClick={onOpenSettings}>去配置 AI / Ollama</button>}
            </div>
          )}

          {overview && (
            <article className="reader-ai-card" aria-label="论文结构化速览">
              <div className="reader-side-result-meta">
                <span>结构化速览 · {overview.model} · 参考 {overview.pagesUsed} 页{overview.cached ? ' · 本地缓存' : ''}</span>
              </div>
              <div className="reader-side-result-text">{overview.answer}</div>
              {overview.citedPages.length > 0 && (
                <div className="reader-ai-citations" aria-label="溯源页码">
                  <span>出处页码：</span>
                  {overview.citedPages.map(p => (
                    <button key={p} type="button" className="reader-ai-page-chip" onClick={() => onJumpToPage(p)}>p.{p}</button>
                  ))}
                </div>
              )}
              <div className="reader-side-result-actions">
                <button type="button" onClick={() => onCopyText(overview.answer)}>复制速览</button>
                <button type="button" disabled={busy} onClick={() => onSaveToNote('AI 结构化速览 · ' + paper.title, overview.answer)}>转存为论文笔记</button>
              </div>
            </article>
          )}

          <form className="reader-ai-qa-form" onSubmit={event => { event.preventDefault(); void askQuestion(question); }}>
            <label htmlFor="reader-ai-question">单轮快速提问</label>
            <textarea
              id="reader-ai-question"
              rows={2}
              maxLength={800}
              value={question}
              disabled={loading !== null}
              placeholder="例如：本文使用了什么数据集？与基线相比提升了多少？"
              onChange={event => setQuestion(event.target.value)}
              onKeyDown={event => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && question.trim()) {
                  event.preventDefault();
                  void askQuestion(question);
                }
              }}
            />
            <div className="reader-ai-quick-prompts">
              {QUICK_QUESTIONS.map(prompt => (
                <button key={prompt} type="button" disabled={loading !== null} onClick={() => void askQuestion(prompt)}>{prompt}</button>
              ))}
            </div>
            <button type="submit" className="reader-pop-primary" disabled={loading !== null || !question.trim()}>
              {loading === 'qa' ? '正在检索原文并回答…' : '提问（Ctrl+Enter）'}
            </button>
          </form>

          {qaHistory.length > 0 && (
            <div className="reader-ai-history">
              {qaHistory.map((item, idx) => (
                <article key={idx} className="reader-ai-card">
                  <strong className="reader-ai-q">Q: {item.question}</strong>
                  <div className="reader-side-result-text">{item.result.answer}</div>
                  {item.result.citedPages.length > 0 && (
                    <div className="reader-ai-citations">
                      <span>出处：</span>
                      {item.result.citedPages.map(p => (
                        <button key={p} type="button" className="reader-ai-page-chip" onClick={() => onJumpToPage(p)}>p.{p}</button>
                      ))}
                    </div>
                  )}
                  <div className="reader-side-result-actions">
                    <button type="button" onClick={() => onCopyText(item.result.answer)}>复制</button>
                    <button type="button" disabled={busy} onClick={() => onSaveToNote('AI 问答：' + item.question, item.result.answer)}>转存笔记</button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}
      <AgentSettingsDialog
        api={api}
        open={showAgentSettings}
        onClose={() => setShowAgentSettings(false)}
        onSaved={setAgentSettings}
        onDataChanged={() => { void loadCustomSkills(); }}
      />
    </div>
  );
}
