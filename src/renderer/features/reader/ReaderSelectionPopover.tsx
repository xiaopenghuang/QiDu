import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Annotation, AnnotationStyle } from '../../../shared/contracts';
import { annotationStyle } from './annotation-edit';
import { ANNOTATION_COLORS, ANNOTATION_STYLE_LABELS } from './reader-preferences';
import { ReaderIcon } from './ReaderIcons';

export interface FloatingPoint { x: number; y: number; bottom?: number }

interface SelectionPopoverProps {
  anchor: FloatingPoint;
  activeColor: Annotation['color'];
  busy: boolean;
  onCopy(): void;
  onCopyCitation(): void;
  onQuickSave(style: AnnotationStyle, color?: Annotation['color']): void;
  onSaveComment(text: string, style: AnnotationStyle, color: Annotation['color']): void;
  onExcerptToNote(): void;
  onSearchInPdf(): void;
  onSearchAcademic?(): void;
  onOpenPanelComment(): void;
  onDismiss(keepSelection?: boolean): void;
}

export function ReaderSelectionPopover({
  anchor, activeColor, busy, onCopy, onCopyCitation, onQuickSave, onSaveComment,
  onExcerptToNote, onSearchInPdf, onSearchAcademic, onOpenPanelComment, onDismiss,
}: SelectionPopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [pos, setPos] = useState({ left: anchor.x, top: anchor.y });
  const [commentOpen, setCommentOpen] = useState(false);
  const [draftComment, setDraftComment] = useState('');
  const [commentColor, setCommentColor] = useState<Annotation['color']>(activeColor);
  const [commentStyle, setCommentStyle] = useState<AnnotationStyle>('highlight');

  useEffect(() => { setCommentColor(activeColor); }, [activeColor]);
  useEffect(() => { if (commentOpen) inputRef.current?.focus(); }, [commentOpen]);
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
  }, [anchor.x, anchor.y, anchor.bottom, commentOpen]);

  return (
    <div
      ref={ref}
      className="reader-floating-popover"
      role="toolbar"
      aria-label="选区快捷工具栏"
      style={{ left: pos.left, top: pos.top }}
      onPointerDown={event => {
        // Keep the native text selection alive while clicking toolbar buttons.
        if (!(event.target instanceof HTMLElement && event.target.closest('textarea, input'))) event.preventDefault();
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
        <button type="button" className={'reader-pop-btn reader-pop-text' + (commentOpen ? ' is-active' : '')} disabled={busy} title="就地添加评论" aria-label="快捷评论" onClick={() => setCommentOpen(value => !value)}>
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

interface AnnotationBubbleProps {
  annotation: Annotation;
  anchor: FloatingPoint;
  busy: boolean;
  onChangeColor(color: Annotation['color']): void;
  onChangeStyle(style: AnnotationStyle): void;
  onEdit(): void;
  onCopyQuote(): void;
  onExcerptToNote(): void;
  onDelete(): void;
  onClose(): void;
}

export function ReaderAnnotationBubble({
  annotation, anchor, busy, onChangeColor, onChangeStyle, onEdit, onCopyQuote, onExcerptToNote, onDelete, onClose,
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
      {annotation.comment && <p className="reader-bubble-comment">{annotation.comment}</p>}
    </div>
  );
}
