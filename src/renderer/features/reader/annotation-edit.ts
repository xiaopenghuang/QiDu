import type { Annotation, AnnotationPatch, AnnotationStyle, QiduAPI } from '../../../shared/contracts';

export function annotationStyle(annotation: Pick<Annotation, 'style'>): AnnotationStyle {
  return annotation.style ?? 'highlight';
}
export interface AnnotationEditDraft extends AnnotationPatch { style: AnnotationStyle; expected: Annotation }
export type AnnotationEditConflict = 'changed' | 'deleted';
export function createAnnotationEditDraft(annotation: Annotation): AnnotationEditDraft {
  return { expected: { ...annotation, rects: annotation.rects.map(rect => ({ ...rect })) }, kind: annotation.kind, style: annotationStyle(annotation), color: annotation.color, comment: annotation.comment };
}
export function hasAnnotationEditChanges(draft: AnnotationEditDraft | null): boolean {
  return !!draft && (draft.kind !== draft.expected.kind || draft.style !== annotationStyle(draft.expected) || draft.color !== draft.expected.color || draft.comment !== draft.expected.comment);
}
export function sameAnnotation(left: Annotation, right: Annotation): boolean {
  return left.id === right.id && left.paperId === right.paperId && left.sha256 === right.sha256 && left.page === right.page && left.kind === right.kind && annotationStyle(left) === annotationStyle(right) && left.color === right.color && left.quote === right.quote && left.comment === right.comment && left.createdAt === right.createdAt && left.rects.length === right.rects.length && left.rects.every((rect, index) => {
    const other = right.rects[index]; return rect.x === other.x && rect.y === other.y && rect.width === other.width && rect.height === other.height;
  });
}
export function annotationEditConflict(draft: AnnotationEditDraft | null, annotations: readonly Annotation[]): AnnotationEditConflict | null {
  if (!draft) return null;
  const current = annotations.find(item => item.id === draft.expected.id && item.paperId === draft.expected.paperId && item.sha256 === draft.expected.sha256);
  return !current ? 'deleted' : sameAnnotation(current, draft.expected) ? null : 'changed';
}
export function annotationEditConflictMessage(conflict: AnnotationEditConflict): string {
  return conflict === 'deleted' ? '原批注已被删除，不能保存回原记录。编辑草稿仍保留，可复制内容或取消编辑。' : '原批注已有新的已存版本，不能覆盖。编辑草稿仍保留，可复制内容，或确认后载入已存版本。';
}
export function annotationEditPatch(draft: AnnotationEditDraft): AnnotationPatch {
  if (draft.kind === 'comment' && !draft.comment.trim()) throw new Error('评论类型必须填写评论内容。');
  // Preserve comment text even when switching to highlight; changing type never silently discards a draft.
  const includeStyle = draft.style !== annotationStyle(draft.expected) || draft.style !== 'highlight';
  return { kind: draft.kind, color: draft.color, comment: draft.comment.trim(), ...(includeStyle ? { style: draft.style } : {}) };
}
export async function saveAnnotationEdit(api: Pick<QiduAPI, 'updateAnnotation'>, draft: AnnotationEditDraft, annotations: readonly Annotation[]): Promise<Annotation> {
  const conflict = annotationEditConflict(draft, annotations);
  if (conflict) throw new Error(annotationEditConflictMessage(conflict));
  return api.updateAnnotation(draft.expected.id, annotationEditPatch(draft), draft.expected);
}
/** A late update result cannot resurrect an id missing from a refreshed local list, or overwrite a newer version. */
export function applyAnnotationEditResult(annotations: readonly Annotation[], draft: AnnotationEditDraft, saved: Annotation): Annotation[] {
  return annotations.map(item => item.id === saved.id && (sameAnnotation(item, draft.expected) || sameAnnotation(item, saved)) ? saved : item);
}
export interface AnnotationFilters { color: Annotation['color'] | 'all'; kind: Annotation['kind'] | 'all'; style?: AnnotationStyle | 'all'; query: string }
export function filterAnnotations(annotations: readonly Annotation[], filters: AnnotationFilters, editingId: string | null = null): Annotation[] {
  const query = filters.query.trim().toLocaleLowerCase();
  const styleFilter = filters.style ?? 'all';
  return annotations.filter(item => item.id === editingId || ((filters.color === 'all' || item.color === filters.color) && (filters.kind === 'all' || item.kind === filters.kind) && (styleFilter === 'all' || annotationStyle(item) === styleFilter) && (!query || (item.quote + '\n' + item.comment).toLocaleLowerCase().includes(query))))
    .sort((left, right) => left.page - right.page || left.createdAt.localeCompare(right.createdAt));
}
