import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Annotation, AnnotationStyle, TranslationAiMode, TranslationProviderId, TranslationRequest, TranslationResult, TranslationSettings, TranslationTargetLang } from '../../../shared/contracts';
import { TRANSLATION_PROVIDERS } from '../../../shared/translation';
import { annotationStyle } from './annotation-edit';
import { ANNOTATION_COLORS, ANNOTATION_STYLE_LABELS } from './reader-preferences';
import { ReaderIcon } from './ReaderIcons';

export interface FloatingPoint { x: number; y: number; bottom?: number }

function cleanIpcError(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error)) return fallback;
  return cause.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim() || fallback;
}

interface SelectionPopoverProps {
  anchor: FloatingPoint;
  activeColor: Annotation['color'];
  busy: boolean;
  selectedQuote: string;
  paperTitle?: string;
  translateTriggerNonce?: number;
  onCopy(): void;
  onCopyText(text: string): void;
  onCopyCitation(): void;
  onQuickSave(style: AnnotationStyle, color?: Annotation['color']): void;
  onSaveComment(text: string, style: AnnotationStyle, color: Annotation['color']): void;
  onExcerptToNote(): void;
  onExcerptBilingualToNote(source: string, translated: string, providerLabel: string): void;
  onSearchInPdf(): void;
  onSearchAcademic?(): void;
  onAskAgent?(): void;
  onOpenPanelComment(): void;
  onTranslate(request: TranslationRequest): Promise<TranslationResult>;
  onGetTranslationSettings(): Promise<TranslationSettings>;
  onOpenSettings?(): void;
  onDismiss(keepSelection?: boolean): void;
}

export function ReaderSelectionPopover({
  anchor, activeColor, busy, selectedQuote, paperTitle, translateTriggerNonce = 0,
  onCopy, onCopyText, onCopyCitation, onQuickSave, onSaveComment,
  onExcerptToNote, onExcerptBilingualToNote, onSearchInPdf, onSearchAcademic, onAskAgent, onOpenPanelComment,
  onTranslate, onGetTranslationSettings, onOpenSettings, onDismiss,
}: SelectionPopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [pos, setPos] = useState({ left: anchor.x, top: anchor.y });
  const [commentOpen, setCommentOpen] = useState(false);
  const [draftComment, setDraftComment] = useState('');
  const [commentColor, setCommentColor] = useState<Annotation['color']>(activeColor);
  const [commentStyle, setCommentStyle] = useState<AnnotationStyle>('highlight');
  const [translateOpen, setTranslateOpen] = useState(false);
  const [translationSettings, setTranslationSettings] = useState<TranslationSettings | null>(null);
  const [provider, setProvider] = useState<TranslationProviderId>('google');
  const [targetLang, setTargetLang] = useState<TranslationTargetLang>('auto');
  const [aiMode, setAiMode] = useState<TranslationAiMode>('translate');
  const [translating, setTranslating] = useState(false);
  const [translationResult, setTranslationResult] = useState<TranslationResult | null>(null);
  const [translationError, setTranslationError] = useState('');
  const translateSeq = useRef(0);
  const lastTriggerNonce = useRef(0);

  const runTranslate = useCallback(async (opts?: { provider?: TranslationProviderId; targetLang?: TranslationTargetLang; aiMode?: TranslationAiMode; forceRefresh?: boolean }) => {
    const seq = ++translateSeq.current;
    setTranslating(true);
    setTranslationError('');
    try {
      let currentSettings = translationSettings;
      if (!currentSettings) {
        currentSettings = await onGetTranslationSettings().catch(() => null);
        if (seq !== translateSeq.current) return;
        if (currentSettings) {
          setTranslationSettings(currentSettings);
          if (!opts?.provider) setProvider(currentSettings.defaultProvider);
          if (!opts?.targetLang) setTargetLang(currentSettings.targetLang);
          if (!opts?.aiMode) setAiMode(currentSettings.aiMode);
        }
      }
      const effectiveProvider = opts?.provider ?? currentSettings?.defaultProvider ?? provider;
      const effectiveTarget = opts?.targetLang ?? currentSettings?.targetLang ?? targetLang;
      const effectiveAiMode = opts?.aiMode ?? currentSettings?.aiMode ?? aiMode;
      const result = await onTranslate({
        text: selectedQuote,
        provider: effectiveProvider,
        targetLang: effectiveTarget,
        aiMode: effectiveAiMode,
        paperTitle,
        forceRefresh: opts?.forceRefresh,
      });
      if (seq !== translateSeq.current) return;
      setTranslationResult(result);
    } catch (cause) {
      if (seq !== translateSeq.current) return;
      setTranslationResult(null);
      setTranslationError(cleanIpcError(cause, '翻译失败，请稍后重试'));
    } finally {
      if (seq === translateSeq.current) setTranslating(false);
    }
  }, [aiMode, onGetTranslationSettings, onTranslate, paperTitle, provider, selectedQuote, targetLang, translationSettings]);

  const openTranslate = useCallback(() => {
    setCommentOpen(false);
    setTranslateOpen(true);
    void runTranslate();
  }, [runTranslate]);

  useEffect(() => { setCommentColor(activeColor); }, [activeColor]);
  useEffect(() => { if (commentOpen) inputRef.current?.focus(); }, [commentOpen]);
  useEffect(() => {
    if (translateTriggerNonce > 0 && translateTriggerNonce !== lastTriggerNonce.current) {
      lastTriggerNonce.current = translateTriggerNonce;
      openTranslate();
    }
  }, [translateTriggerNonce, openTranslate]);
  useEffect(() => () => { translateSeq.current++; }, []);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (ref.current?.contains(target)) return;
      if (target instanceof HTMLElement) {
        if (target.closest('.reader-context-menu')) return;
        if (target.closest('.reader-side-panel') || target.closest('[aria-label="阅读批注"]')) {
          onDismiss(true);
          return;
        }
      }
      onDismiss(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onDismiss(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onDismiss]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 10;
    const left = Math.max(margin, Math.min(window.innerWidth - rect.width - margin, anchor.x - rect.width / 2));
    let top = anchor.y - rect.height - 10;
    if (top < 54) top = (anchor.bottom ?? anchor.y + 20) + 10;
    top = Math.max(margin, Math.min(window.innerHeight - rect.height - margin, top));
    setPos({ left, top });
  }, [anchor.x, anchor.y, anchor.bottom, commentOpen, translateOpen, translating, translationResult?.translatedText, translationError]);

  const traditionalProviders = TRANSLATION_PROVIDERS.filter(item => item.category === 'traditional');
  const aiProviders = TRANSLATION_PROVIDERS.filter(item => item.category === 'ai');

  return (
    <div
      ref={ref}
      className="reader-floating-popover"
      role="toolbar"
      aria-label="选区快捷工具栏"
      style={{ left: pos.left, top: pos.top }}
      onPointerDown={event => {
        // Keep the native text selection alive while clicking toolbar buttons.
        if (!(event.target instanceof HTMLElement && event.target.closest('textarea, input, select, .reader-pop-translate-text'))) event.preventDefault();
      }}
    >
      <div className="reader-popover-row">
        <button type="button" className="reader-pop-btn" disabled={busy} title="复制选中文本" aria-label="复制选中文本" onClick={onCopy}>
          <ReaderIcon name="copy" size={14} />
        </button>
        <span className="reader-pop-sep" aria-hidden="true" />
        <div className="reader-pop-swatches" role="group" aria-label="一键高亮颜色">
          {ANNOTATION_COLORS.map(item => (
            <button
              key={item.id}
              type="button"
              className={'reader-pop-swatch' + (item.id === activeColor ? ' is-current' : '')}
              disabled={busy}
              title={'一键' + item.label + '高亮'}
              aria-label={'一键' + item.label + '高亮'}
              onClick={() => onQuickSave('highlight', item.id)}
            >
              <span style={{ background: item.swatch }} />
            </button>
          ))}
        </div>
        <span className="reader-pop-sep" aria-hidden="true" />
        <button type="button" className="reader-pop-btn" disabled={busy} title="下划线标注" aria-label="下划线标注" onClick={() => onQuickSave('underline')}>
          <ReaderIcon name="underline" size={14} />
        </button>
        <button type="button" className="reader-pop-btn" disabled={busy} title="波浪线标注" aria-label="波浪线标注" onClick={() => onQuickSave('squiggly')}>
          <ReaderIcon name="squiggly" size={14} />
        </button>
        <button type="button" className="reader-pop-btn" disabled={busy} title="删除线标注" aria-label="删除线标注" onClick={() => onQuickSave('strikethrough')}>
          <ReaderIcon name="strikethrough" size={14} />
        </button>
        <span className="reader-pop-sep" aria-hidden="true" />
        <button
          type="button"
          className={'reader-pop-btn reader-pop-text reader-pop-translate-trigger' + (translateOpen ? ' is-active' : '')}
          disabled={busy}
          title="划词翻译（T）"
          aria-label="翻译选中文本"
          aria-expanded={translateOpen}
          onClick={() => { if (translateOpen) setTranslateOpen(false); else openTranslate(); }}
        >
          <ReaderIcon name="translate" size={14} /><span>翻译</span>
        </button>
        {onAskAgent && (
          <button
            type="button"
            className="reader-pop-btn reader-pop-text reader-pop-accent"
            disabled={busy}
            title="带当前选段向栖研提问"
            aria-label="问栖研"
            onClick={onAskAgent}
          >
            <ReaderIcon name="sparkles" size={14} /><span>问栖研</span>
          </button>
        )}
        <button type="button" className={'reader-pop-btn reader-pop-text' + (commentOpen ? ' is-active' : '')} disabled={busy} title="就地添加评论" aria-label="快捷评论" onClick={() => { setTranslateOpen(false); setCommentOpen(value => !value); }}>
          <ReaderIcon name="comment" size={14} /><span>评论</span>
        </button>
        <button type="button" className="reader-pop-btn reader-pop-text" disabled={busy} title="摘录到论文笔记" aria-label="摘录到论文笔记" onClick={onExcerptToNote}>
          <ReaderIcon name="note" size={14} /><span>笔记</span>
        </button>
        <button type="button" className="reader-pop-btn reader-pop-text" disabled={busy} title="复制带出处引文" aria-label="复制带出处引文" onClick={onCopyCitation}>
          <ReaderIcon name="quote" size={14} /><span>引文</span>
        </button>
        <button type="button" className="reader-pop-btn reader-pop-text" disabled={busy} title="在当前文献中搜索选中词" aria-label="文内搜索选中词" onClick={onSearchInPdf}>
          <ReaderIcon name="search" size={14} /><span>搜索</span>
        </button>
        {onSearchAcademic && (
          <button type="button" className="reader-pop-btn reader-pop-text reader-pop-accent" disabled={busy} title="在学术搜索中检索选中词" aria-label="学术搜索选中词" onClick={onSearchAcademic}>
            <ReaderIcon name="academic" size={14} /><span>学术</span>
          </button>
        )}
      </div>
      {translateOpen && (
        <div className="reader-pop-translate" role="region" aria-label="划词翻译结果">
          <div className="reader-pop-translate-bar">
            <select
              aria-label="切换翻译引擎"
              value={provider}
              disabled={translating}
              onChange={event => {
                const next = event.target.value as TranslationProviderId;
                setProvider(next);
                void runTranslate({ provider: next });
              }}
            >
              <optgroup label="传统翻译">
                {traditionalProviders.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.shortLabel}{translationSettings?.providers[item.id].configured ? '' : '（未配置）'}
                  </option>
                ))}
              </optgroup>
              <optgroup label="AI 翻译">
                {aiProviders.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.shortLabel}{translationSettings?.providers[item.id].configured ? '' : '（未配置）'}
                  </option>
                ))}
              </optgroup>
            </select>
            <select
              aria-label="翻译目标语言"
              value={targetLang}
              disabled={translating}
              onChange={event => {
                const next = event.target.value as TranslationTargetLang;
                setTargetLang(next);
                void runTranslate({ targetLang: next });
              }}
            >
              <option value="auto">智能互译</option>
              <option value="zh">译为中文</option>
              <option value="en">译为英文</option>
            </select>
            {provider === 'openai-compatible' && (
              <div className="reader-pop-ai-mode" role="group" aria-label="AI 翻译风格">
                <button type="button" className={aiMode === 'translate' ? 'is-active' : ''} disabled={translating} onClick={() => { setAiMode('translate'); void runTranslate({ provider, aiMode: 'translate' }); }}>直译</button>
                <button type="button" className={aiMode === 'explain' ? 'is-active' : ''} disabled={translating} onClick={() => { setAiMode('explain'); void runTranslate({ provider, aiMode: 'explain' }); }}>解释</button>
              </div>
            )}
            <button type="button" className="reader-pop-btn" disabled={translating} title="重新翻译（忽略本地缓存）" aria-label="重新翻译" onClick={() => void runTranslate({ provider, targetLang, aiMode, forceRefresh: true })}>
              <ReaderIcon name="refresh" size={13} />
            </button>
            <button type="button" className="reader-pop-btn" title="收起翻译" aria-label="收起翻译面板" onClick={() => setTranslateOpen(false)}>
              <ReaderIcon name="close" size={13} />
            </button>
          </div>
          <div className="reader-pop-translate-body">
            {translating && <p className="reader-pop-translate-loading" role="status">正在翻译…</p>}
            {!translating && translationError && (
              <div className="reader-pop-translate-error" role="alert">
                <span>{translationError}</span>
                {onOpenSettings && <button type="button" className="reader-pop-error-link" onClick={onOpenSettings}>打开翻译设置</button>}
              </div>
            )}
            {!translating && translationResult && (
              <>
                <div className="reader-pop-translate-text">{translationResult.translatedText}</div>
                <div className="reader-pop-translate-footer">
                  <span className="reader-pop-translate-meta">
                    {translationResult.providerLabel}{translationResult.cached ? ' · 本地缓存' : ` · ${translationResult.durationMs}ms`}
                  </span>
                  <div className="reader-pop-translate-actions">
                    <button type="button" onClick={() => onCopyText(translationResult.translatedText)}>复制译文</button>
                    <button type="button" disabled={busy} onClick={() => onSaveComment(translationResult.translatedText, 'highlight', activeColor)}>存为批注</button>
                    <button type="button" disabled={busy} onClick={() => onExcerptBilingualToNote(translationResult.sourceText, translationResult.translatedText, translationResult.providerLabel)}>双语摘录</button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {commentOpen && (
        <form
          className="reader-pop-comment-form"
          onSubmit={event => {
            event.preventDefault();
            if (!draftComment.trim()) return;
            onSaveComment(draftComment, commentStyle, commentColor);
            setDraftComment('');
            setCommentOpen(false);
          }}
        >
          <textarea
            ref={inputRef}
            rows={2}
            value={draftComment}
            disabled={busy}
            placeholder="输入评论（Ctrl+Enter 快速保存）"
            aria-label="快捷评论输入"
            onChange={event => setDraftComment(event.target.value)}
            onKeyDown={event => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && draftComment.trim()) {
                event.preventDefault();
                onSaveComment(draftComment, commentStyle, commentColor);
                setDraftComment('');
                setCommentOpen(false);
              }
            }}
          />
          <div className="reader-pop-comment-bar">
            <div className="reader-pop-swatches">
              {ANNOTATION_COLORS.map(item => (
                <button key={item.id} type="button" className={'reader-pop-swatch' + (item.id === commentColor ? ' is-current' : '')} title={item.label} onClick={() => setCommentColor(item.id)}>
                  <span style={{ background: item.swatch }} />
                </button>
              ))}
            </div>
            <select aria-label="快捷评论样式" value={commentStyle} onChange={event => setCommentStyle(event.target.value as AnnotationStyle)}>
              <option value="highlight">高亮</option>
              <option value="underline">下划线</option>
              <option value="squiggly">波浪线</option>
              <option value="strikethrough">删除线</option>
            </select>
            <button type="button" className="reader-pop-link" onClick={onOpenPanelComment}>侧栏编辑</button>
            <button type="submit" className="reader-pop-primary" disabled={busy || !draftComment.trim()}>保存</button>
          </div>
        </form>
      )}
    </div>
  );
}

export type AreaVisionAction = 'explain' | 'formula' | 'table';

interface AnnotationBubbleProps {
  annotation: Annotation;
  anchor: FloatingPoint;
  busy: boolean;
  onChangeColor(color: Annotation['color']): void;
  onChangeStyle(style: AnnotationStyle): void;
  onEdit(): void;
  onCopyQuote(): void;
  onCopyAreaImage?(): void;
  onAskAreaVision?(mode: AreaVisionAction): void;
  onExcerptToNote(): void;
  onDelete(): void;
  onClose(): void;
}

export function ReaderAnnotationBubble({
  annotation, anchor, busy, onChangeColor, onChangeStyle, onEdit, onCopyQuote, onCopyAreaImage, onAskAreaVision, onExcerptToNote, onDelete, onClose,
}: AnnotationBubbleProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: anchor.x, top: anchor.y });
  const currentStyle = annotationStyle(annotation);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 10;
    const left = Math.max(margin, Math.min(window.innerWidth - rect.width - margin, anchor.x - rect.width / 2));
    let top = anchor.y - rect.height - 10;
    if (top < 54) top = anchor.y + 14;
    top = Math.max(margin, Math.min(window.innerHeight - rect.height - margin, top));
    setPos({ left, top });
  }, [anchor.x, anchor.y, annotation.id]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) onClose();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  return (
    <div ref={ref} className="reader-floating-popover reader-annotation-bubble" role="dialog" aria-label="批注快捷操作" style={{ left: pos.left, top: pos.top }}>
      <div className="reader-popover-row">
        <div className="reader-pop-swatches" role="group" aria-label="切换标注颜色">
          {ANNOTATION_COLORS.map(item => (
            <button
              key={item.id}
              type="button"
              className={'reader-pop-swatch' + (item.id === annotation.color ? ' is-current' : '')}
              disabled={busy}
              title={'改为' + item.label}
              aria-label={'改为' + item.label}
              onClick={() => onChangeColor(item.id)}
            >
              <span style={{ background: item.swatch }} />
            </button>
          ))}
        </div>
        {currentStyle !== 'area' && (
          <>
            <span className="reader-pop-sep" aria-hidden="true" />
            {(['highlight', 'underline', 'squiggly', 'strikethrough'] as const).map(style => (
              <button
                key={style}
                type="button"
                className={'reader-pop-btn' + (currentStyle === style ? ' is-active' : '')}
                disabled={busy}
                title={'改为' + ANNOTATION_STYLE_LABELS[style]}
                aria-label={'改为' + ANNOTATION_STYLE_LABELS[style]}
                onClick={() => onChangeStyle(style)}
              >
                <ReaderIcon name={style} size={14} />
              </button>
            ))}
          </>
        )}
        <span className="reader-pop-sep" aria-hidden="true" />
        <button type="button" className="reader-pop-btn reader-pop-text" disabled={busy} title="编辑批注与评论" onClick={onEdit}>
          <ReaderIcon name="edit" size={14} /><span>编辑</span>
        </button>
        {currentStyle === 'area' && onCopyAreaImage && (
          <button type="button" className="reader-pop-btn reader-pop-text" disabled={busy} title="将框选区域高清截图复制到剪贴板" aria-label="复制区域截图" onClick={onCopyAreaImage}>
            <ReaderIcon name="camera" size={14} /><span>截图</span>
          </button>
        )}
        <button type="button" className="reader-pop-btn" disabled={busy} title="复制引文" aria-label="复制批注引文" onClick={onCopyQuote}>
          <ReaderIcon name="copy" size={14} />
        </button>
        <button type="button" className="reader-pop-btn" disabled={busy} title="摘录到论文笔记" aria-label="摘录批注到笔记" onClick={onExcerptToNote}>
          <ReaderIcon name="note" size={14} />
        </button>
        <button type="button" className="reader-pop-btn reader-pop-danger" disabled={busy} title="删除批注" aria-label="快捷删除批注" onClick={onDelete}>
          <ReaderIcon name="trash" size={14} />
        </button>
      </div>
      {currentStyle === 'area' && onAskAreaVision && (
        <div className="reader-bubble-vision-row" role="group" aria-label="多模态 AI 解读框选区域">
          <button type="button" className="reader-bubble-vision-btn" disabled={busy} title="发送给多模态栖研解读该图表或示意图" onClick={() => onAskAreaVision('explain')}>
            <span>✦ AI 解读图表</span>
          </button>
          <button type="button" className="reader-bubble-vision-btn" disabled={busy} title="识别框选公式为 LaTeX 并拆解符号含义" onClick={() => onAskAreaVision('formula')}>
            <span>∑ 转 LaTeX</span>
          </button>
          <button type="button" className="reader-bubble-vision-btn" disabled={busy} title="识别框选表格为结构化 Markdown 表格" onClick={() => onAskAreaVision('table')}>
            <span>▦ 转表格</span>
          </button>
        </div>
      )}
      {annotation.comment && <p className="reader-bubble-comment">{annotation.comment}</p>}
    </div>
  );
}
