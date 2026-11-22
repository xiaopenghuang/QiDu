import type { Annotation, AnnotationBatchInput, AnnotationRect, AnnotationStyle, QiduAPI } from '../../../shared/contracts';
import { normalizeSelectionRects } from './geometry';

export interface PageTextSelection { page: number; quote: string; rects: AnnotationRect[] }
/** Existing single-page callers keep page/quote/rects; pages is present only for a multi-page selection. */
export interface TextSelection extends PageTextSelection { pages?: PageTextSelection[] }
export const MAX_ANNOTATION_PAGES = 20;
export function annotationFragments(selection: TextSelection): readonly PageTextSelection[] { return selection.pages ?? [selection]; }
export function sameAnnotationSelection(left: TextSelection | null, right: TextSelection | null): boolean {
  if (!left || !right) return left === right;
  return JSON.stringify(annotationFragments(left)) === JSON.stringify(annotationFragments(right));
}
export function annotationPageLabel(selection: TextSelection): string {
  const pages = annotationFragments(selection).map(fragment => fragment.page);
  return pages.length === 1 ? '第 ' + pages[0] + ' 页' : '第 ' + Math.min(...pages) + '–' + Math.max(...pages) + ' 页（' + pages.length + ' 页）';
}
export function annotationSelectionError(selection: TextSelection, pageCount: number): string {
  const fragments = annotationFragments(selection);
  if (!fragments.length || fragments.length > MAX_ANNOTATION_PAGES) return '一次最多标注 20 页，请缩小选区；本次没有保存任何批注。';
  if (new Set(fragments.map(fragment => fragment.page)).size !== fragments.length) return '选区包含重复页，请重新选择。';
  if (fragments.some(fragment => !Number.isInteger(fragment.page) || fragment.page < 1 || fragment.page > pageCount || !fragment.quote.trim() || !fragment.rects.length)) return '选区页码或文本无效，请重新选择。';
  if (fragments.some(fragment => fragment.rects.length > 500)) return '每页最多 500 个文本片段，请缩小选区；本次没有保存任何批注。';
  if (fragments.reduce((total, fragment) => total + fragment.quote.length, 0) > 100000) return '选中文字总长最多 100,000 字符，请缩小选区；本次没有保存任何批注。';
  if (fragments.some(fragment => fragment.rects.some(rect => ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 || rect.x + rect.width > 1.000001 || rect.y + rect.height > 1.000001))) return '选区坐标无效，请重新选择。';
  return '';
}
export function annotationBatchInput(paperId: string, sha256: string, selection: TextSelection, kind: Annotation['kind'], color: Annotation['color'], comment: string, style?: AnnotationStyle): AnnotationBatchInput {
  const extraStyle = style && style !== 'highlight' ? { style } : {};
  return { paperId, sha256, selections: annotationFragments(selection).map(fragment => ({ ...fragment, rects: fragment.rects.map(rect => ({ ...rect })), kind, ...extraStyle, color, comment: kind === 'comment' ? comment.trim() : '' })) };
}
/** Never loop individual writes: one fragment retains the legacy call, multiple fragments use one atomic IPC. */
export async function saveAnnotationSelection(api: Pick<QiduAPI, 'addAnnotation' | 'addAnnotationBatch'>, paperId: string, sha256: string, selection: TextSelection, kind: Annotation['kind'], color: Annotation['color'], comment: string, pageCount: number, style?: AnnotationStyle): Promise<Annotation[]> {
  const error = annotationSelectionError(selection, pageCount);
  if (error) throw new Error(error);
  if (kind === 'comment' && !comment.trim()) throw new Error('请先填写评论，再保存。');
  const input = annotationBatchInput(paperId, sha256, selection, kind, color, comment, style);
  if (input.selections.length === 1) return [await api.addAnnotation({ paperId, ...input.selections[0] })];
  return api.addAnnotationBatch(input);
}

export interface AnnotationSelectionCapture { selection: TextSelection | null; error: string }
export function annotationSelectionPage(root: HTMLElement, node: Node | null): number | null {
  const element = node?.nodeType === 1 ? node as Element : node?.parentElement;
  const layer = element?.closest<HTMLElement>('.reader-text-host .textLayer');
  const stage = layer?.closest<HTMLElement>('[data-annotation-page]');
  if (!layer || !stage || !root.contains(stage)) return null;
  const page = Number(stage.dataset.annotationPage);
  return Number.isInteger(page) && page > 0 ? page : null;
}
/** Clip the native DOM Range to each rendered TextLayer; quotes and geometry come from the same selected text nodes. */
export function captureAnnotationSelection(root: HTMLElement, native: Selection | null): AnnotationSelectionCapture {
  const none = { selection: null, error: '' };
  if (!native || native.isCollapsed || native.rangeCount === 0) return none;
  const first = annotationSelectionPage(root, native.anchorNode);
  const last = annotationSelectionPage(root, native.focusNode);
  if (first === null && last === null) return none;
  if (first === null || last === null) return { selection: null, error: '请把选区的起点和终点放在 PDF 正文中；本次没有保存任何批注。' };
  if (native.rangeCount !== 1) return { selection: null, error: '请使用一个连续选区进行标注。' };
  const low = Math.min(first, last), high = Math.max(first, last);
  if (high - low + 1 > MAX_ANNOTATION_PAGES) return { selection: null, error: '一次最多标注 20 页，请缩小选区；本次没有保存任何批注。' };
  const range = native.getRangeAt(0);
  const fragments: PageTextSelection[] = [];
  const stages = Array.from(root.querySelectorAll<HTMLElement>('[data-annotation-page]'));
  if (root.matches('[data-annotation-page]')) stages.unshift(root);
  for (let page = low; page <= high; page++) {
    const stage = stages.find(candidate => Number(candidate.dataset.annotationPage) === page);
    if (!stage || !['ready', 'empty'].includes(stage.dataset.annotationTextState ?? '')) return { selection: null, error: '第 ' + page + ' 页文本尚未就绪，请等待后重新选择；本次没有保存任何批注。' };
    if (stage.dataset.annotationTextState === 'empty') continue;
    const layer = stage.querySelector<HTMLElement>('.reader-text-host .textLayer');
    if (!layer || !range.intersectsNode(layer)) return { selection: null, error: '第 ' + page + ' 页选区不完整，请重新选择；本次没有保存任何批注。' };
    const clipped = range.cloneRange();
    if (!layer.contains(range.startContainer)) clipped.setStart(layer, 0);
    if (!layer.contains(range.endContainer)) clipped.setEnd(layer, layer.childNodes.length);
    const walker = stage.ownerDocument.createTreeWalker(layer, 4 /* SHOW_TEXT */);
    const rectangles: DOMRect[] = [];
    const text: string[] = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!clipped.intersectsNode(node) || !node.textContent) continue;
      const fragment = stage.ownerDocument.createRange(); fragment.selectNodeContents(node);
      if (clipped.compareBoundaryPoints(0 /* START_TO_START */, fragment) > 0) fragment.setStart(clipped.startContainer, clipped.startOffset);
      if (clipped.compareBoundaryPoints(2 /* END_TO_END */, fragment) < 0) fragment.setEnd(clipped.endContainer, clipped.endOffset);
      if (fragment.collapsed || !fragment.toString()) continue;
      text.push(fragment.toString()); rectangles.push(...Array.from(fragment.getClientRects()));
    }
    const quote = text.join(' ').replace(/\s+/g, ' ').trim();
    const rects = normalizeSelectionRects(rectangles, stage.getBoundingClientRect(), { mergeLines: true });
    if (quote && !rects.length) return { selection: null, error: '第 ' + page + ' 页选区坐标不可用，请重新选择；本次没有保存任何批注。' };
    if (quote) fragments.push({ page, quote, rects });
  }
  if (!fragments.length) return none;
  const selection: TextSelection = fragments.length === 1 ? fragments[0] : { ...fragments[0], pages: fragments };
  return { selection, error: annotationSelectionError(selection, high) };
}
/** Retain at most 20 pages around the gesture origin, plus the normal visible overscan separately. */
export function retainedAnnotationRange(anchor: number, visible: { first: number; last: number }): { first: number; last: number } {
  const first = Math.max(1, Math.min(anchor, visible.first));
  const last = Math.max(anchor, visible.last);
  return last - first + 1 <= MAX_ANNOTATION_PAGES ? { first, last } : visible.first < anchor
    ? { first: Math.max(1, anchor - MAX_ANNOTATION_PAGES + 1), last: anchor }
    : { first: anchor, last: anchor + MAX_ANNOTATION_PAGES - 1 };
}
/** Scrolling back must not unmount a captured endpoint; crossing the 20-page cap never silently saves a subset. */
export function extendRetainedAnnotationRange(anchor: number, visible: { first: number; last: number }, previous: { first: number; last: number } | null): { first: number; last: number } {
  const current = retainedAnnotationRange(anchor, visible);
  if (!previous) return current;
  const union = { first: Math.min(previous.first, current.first), last: Math.max(previous.last, current.last) };
  return union.last - union.first + 1 <= MAX_ANNOTATION_PAGES ? union : current;
}
