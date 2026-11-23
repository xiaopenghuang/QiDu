import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Annotation, AnnotationStyle } from '../../../shared/contracts';
import { annotationStyle } from './annotation-edit';
import { ANNOTATION_COLORS, ANNOTATION_STYLE_LABELS, READER_THEMES, type ReaderTheme, type ReaderTool, type ReaderViewMode } from './reader-preferences';
import { ReaderIcon } from './ReaderIcons';

export type ReaderContextTarget =
  | { kind: 'annotation'; annotation: Annotation; x: number; y: number }
  | { kind: 'selection'; quote: string; x: number; y: number }
  | { kind: 'page'; page: number; x: number; y: number };

interface ReaderContextMenuProps {
  target: ReaderContextTarget;
  busy: boolean;
  tool: ReaderTool;
  viewMode: ReaderViewMode;
  theme: ReaderTheme;
  onClose(): void;
  onCopyText(text: string): void;
  onCopyCitation(): void;
  onQuickSaveSelection(style: AnnotationStyle, color?: Annotation['color']): void;
  onOpenSelectionComment(): void;
  onExcerptToNote(page: number, quote: string): void;
  onTranslateSelection(): void;
  onSearchInPdf(query: string): void;
  onSearchAcademic?(query: string): void;
  onUpdateAnnotationColor(annotation: Annotation, color: Annotation['color']): void;
  onUpdateAnnotationStyle(annotation: Annotation, style: AnnotationStyle): void;
  onEditAnnotation(annotation: Annotation): void;
  onDeleteAnnotation(annotation: Annotation): void;
  onChangeTool(tool: ReaderTool): void;
  onChangeViewMode(mode: ReaderViewMode): void;
  onChangeTheme(theme: ReaderTheme): void;
  onRotate(delta: 90 | -90): void;
  onFitZoom(mode: 'width' | 'page'): void;
  onOpenLeftPanel(tab: 'outline' | 'thumbnails'): void;
  onOpenRightPanel(tab: 'annotations' | 'notes'): void;
}

export function ReaderContextMenu({
  target, busy, tool, viewMode, theme, onClose,
  onCopyText, onCopyCitation, onQuickSaveSelection, onOpenSelectionComment,
  onExcerptToNote, onTranslateSelection, onSearchInPdf, onSearchAcademic,
  onUpdateAnnotationColor, onUpdateAnnotationStyle, onEditAnnotation, onDeleteAnnotation,
  onChangeTool, onChangeViewMode, onChangeTheme, onRotate, onFitZoom, onOpenLeftPanel, onOpenRightPanel,
}: ReaderContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: target.x, top: target.y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(margin, Math.min(window.innerWidth - rect.width - margin, target.x));
    const top = Math.max(margin, Math.min(window.innerHeight - rect.height - margin, target.y));
    setPos({ left, top });
  }, [target.x, target.y, target.kind]);

  useEffect(() => {
    const closeOnPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) onClose();
    };
    const closeOnKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('pointerdown', closeOnPointer, true);
    window.addEventListener('keydown', closeOnKey);
    return () => {
      window.removeEventListener('pointerdown', closeOnPointer, true);
      window.removeEventListener('keydown', closeOnKey);
    };
  }, [onClose]);

  const act = (fn: () => void) => () => { fn(); onClose(); };

  return (
    <div ref={ref} className="reader-context-menu" role="menu" aria-label="阅读器右键菜单" style={{ left: pos.left, top: pos.top }}>
      {target.kind === 'annotation' && (() => {
        const currentStyle = annotationStyle(target.annotation);
        return (
          <>
            <div className="reader-ctx-header">第 {target.annotation.page} 页 · {ANNOTATION_STYLE_LABELS[currentStyle]}</div>
            <div className="reader-ctx-swatches" role="group" aria-label="切换标注颜色">
              {ANNOTATION_COLORS.map(item => (
                <button key={item.id} type="button" disabled={busy} className={'reader-pop-swatch' + (item.id === target.annotation.color ? ' is-current' : '')} title={'改为' + item.label} onClick={act(() => onUpdateAnnotationColor(target.annotation, item.id))}>
                  <span style={{ background: item.swatch }} />
                </button>
              ))}
            </div>
            {currentStyle !== 'area' && (
              <div className="reader-ctx-styles" role="group" aria-label="切换标注样式">
                {(['highlight', 'underline', 'squiggly', 'strikethrough'] as const).map(style => (
                  <button key={style} type="button" disabled={busy} className={currentStyle === style ? 'is-active' : ''} title={ANNOTATION_STYLE_LABELS[style]} onClick={act(() => onUpdateAnnotationStyle(target.annotation, style))}>
                    <ReaderIcon name={style} size={14} />
                  </button>
                ))}
              </div>
            )}
            <hr />
            <button type="button" role="menuitem" disabled={busy} onClick={act(() => onEditAnnotation(target.annotation))}><ReaderIcon name="edit" size={14} />编辑批注与评论</button>
            <button type="button" role="menuitem" onClick={act(() => onCopyText(target.annotation.quote))}><ReaderIcon name="copy" size={14} />复制原文引文</button>
            <button type="button" role="menuitem" disabled={busy} onClick={act(() => onExcerptToNote(target.annotation.page, target.annotation.quote))}><ReaderIcon name="note" size={14} />摘录到论文笔记</button>
            <hr />
            <button type="button" role="menuitem" className="is-danger" disabled={busy} onClick={act(() => onDeleteAnnotation(target.annotation))}><ReaderIcon name="trash" size={14} />删除这条批注</button>
          </>
        );
      })()}

      {target.kind === 'selection' && (
        <>
          <div className="reader-ctx-swatches" role="group" aria-label="选区一键高亮">
            {ANNOTATION_COLORS.map(item => (
              <button key={item.id} type="button" disabled={busy} className="reader-pop-swatch" title={item.label + '高亮'} onClick={act(() => onQuickSaveSelection('highlight', item.id))}>
                <span style={{ background: item.swatch }} />
              </button>
            ))}
          </div>
          <button type="button" role="menuitem" disabled={busy} onClick={act(() => onQuickSaveSelection('underline'))}><ReaderIcon name="underline" size={14} />添加下划线</button>
          <button type="button" role="menuitem" disabled={busy} onClick={act(() => onQuickSaveSelection('squiggly'))}><ReaderIcon name="squiggly" size={14} />添加波浪线</button>
          <button type="button" role="menuitem" disabled={busy} onClick={act(() => onQuickSaveSelection('strikethrough'))}><ReaderIcon name="strikethrough" size={14} />添加删除线</button>
          <button type="button" role="menuitem" disabled={busy} onClick={act(onOpenSelectionComment)}><ReaderIcon name="comment" size={14} />添加批注评论…</button>
          <hr />
          <button type="button" role="menuitem" onClick={act(onTranslateSelection)}><ReaderIcon name="translate" size={14} />翻译选中文本</button>
          <button type="button" role="menuitem" onClick={act(() => onCopyText(target.quote))}><ReaderIcon name="copy" size={14} />复制选中文本</button>
          <button type="button" role="menuitem" onClick={act(onCopyCitation)}><ReaderIcon name="quote" size={14} />复制带出处引文</button>
          <button type="button" role="menuitem" disabled={busy} onClick={act(() => onExcerptToNote(0, target.quote))}><ReaderIcon name="note" size={14} />摘录到论文笔记</button>
          <hr />
          <button type="button" role="menuitem" onClick={act(() => onSearchInPdf(target.quote))}><ReaderIcon name="search" size={14} />在本文献中搜索</button>
          {onSearchAcademic && (
            <button type="button" role="menuitem" onClick={act(() => onSearchAcademic(target.quote))}><ReaderIcon name="academic" size={14} />去学术搜索查找</button>
          )}
        </>
      )}

      {target.kind === 'page' && (
        <>
          <div className="reader-ctx-header">第 {target.page} 页 · 阅读操作</div>
          <button type="button" role="menuitem" className={tool === 'select' ? 'is-checked' : ''} onClick={act(() => onChangeTool('select'))}><ReaderIcon name="select" size={14} />文本选择工具</button>
          <button type="button" role="menuitem" className={tool === 'hand' ? 'is-checked' : ''} onClick={act(() => onChangeTool('hand'))}><ReaderIcon name="hand" size={14} />抓手拖拽工具</button>
          <button type="button" role="menuitem" className={tool === 'area' ? 'is-checked' : ''} onClick={act(() => onChangeTool('area'))}><ReaderIcon name="area" size={14} />区域框选批注</button>
          <hr />
          <button type="button" role="menuitem" className={viewMode === 'continuous' ? 'is-checked' : ''} onClick={act(() => onChangeViewMode('continuous'))}><ReaderIcon name="continuous" size={14} />连续滚动视图</button>
          <button type="button" role="menuitem" className={viewMode === 'single' ? 'is-checked' : ''} onClick={act(() => onChangeViewMode('single'))}><ReaderIcon name="singlePage" size={14} />单页视图</button>
          <button type="button" role="menuitem" className={viewMode === 'two-page' ? 'is-checked' : ''} onClick={act(() => onChangeViewMode('two-page'))}><ReaderIcon name="twoPage" size={14} />双页对开视图</button>
          <hr />
          <button type="button" role="menuitem" onClick={act(() => onFitZoom('width'))}><ReaderIcon name="fitWidth" size={14} />适合页面宽度</button>
          <button type="button" role="menuitem" onClick={act(() => onFitZoom('page'))}><ReaderIcon name="fitPage" size={14} />适合整页高度</button>
          <button type="button" role="menuitem" onClick={act(() => onRotate(90))}><ReaderIcon name="rotateRight" size={14} />顺时针旋转 90°</button>
          <button type="button" role="menuitem" onClick={act(() => onRotate(-90))}><ReaderIcon name="rotateLeft" size={14} />逆时针旋转 90°</button>
          <hr />
          <div className="reader-ctx-themes" role="group" aria-label="阅读背景主题">
            {READER_THEMES.map(item => (
              <button key={item.id} type="button" className={theme === item.id ? 'is-active' : ''} title={item.label} onClick={act(() => onChangeTheme(item.id))}>
                <span className="reader-theme-dot" style={{ background: item.swatch }} />
                <span>{item.label.slice(0, 2)}</span>
              </button>
            ))}
          </div>
          <hr />
          <button type="button" role="menuitem" onClick={act(() => onOpenLeftPanel('thumbnails'))}><ReaderIcon name="thumbnails" size={14} />打开页面缩略图</button>
          <button type="button" role="menuitem" onClick={act(() => onOpenLeftPanel('outline'))}><ReaderIcon name="outline" size={14} />打开文献目录</button>
          <button type="button" role="menuitem" onClick={act(() => onOpenRightPanel('notes'))}><ReaderIcon name="note" size={14} />打开论文笔记</button>
        </>
      )}
    </div>
  );
}
