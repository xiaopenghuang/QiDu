import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Annotation, AnnotationPatch } from '../../../shared/contracts';
import { annotationEditConflict, annotationEditPatch, applyAnnotationEditResult, createAnnotationEditDraft, filterAnnotations, hasAnnotationEditChanges, sameAnnotation, saveAnnotationEdit } from './annotation-edit';

const annotation: Annotation = { id: 'a', paperId: 'paper', sha256: 'hash', page: 2, kind: 'highlight', color: 'yellow', quote: 'Original selected text', comment: '', rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }], createdAt: '2026-01-01' };

test('edit draft snapshots whole original annotation and dirty includes type/color/comment', () => {
  const draft = createAnnotationEditDraft(annotation); assert.equal(hasAnnotationEditChanges(draft), false);
  draft.expected.rects[0].x = 0.5; assert.equal(annotation.rects[0].x, 0.1);
  assert.equal(hasAnnotationEditChanges({ ...createAnnotationEditDraft(annotation), color: 'blue' }), true);
  assert.equal(hasAnnotationEditChanges({ ...createAnnotationEditDraft(annotation), kind: 'comment' }), true);
  assert.equal(hasAnnotationEditChanges({ ...createAnnotationEditDraft(annotation), comment: 'draft' }), true);
  assert.equal(hasAnnotationEditChanges(null), false);
});

test('patch can only contain kind/color/comment and never rewrites anchor, even switching type', () => {
  const draft = { ...createAnnotationEditDraft(annotation), kind: 'highlight' as const, color: 'green' as const, comment: '  Keep my text  ' };
  assert.deepEqual(annotationEditPatch(draft), { kind: 'highlight', color: 'green', comment: 'Keep my text' });
  assert.throws(() => annotationEditPatch({ ...draft, kind: 'comment', comment: '  ' }), /填写评论/);
});

test('expected equality checks all fields including rect order/content and external delete', () => {
  const draft = createAnnotationEditDraft(annotation);
  assert.equal(annotationEditConflict(draft, [structuredClone(annotation)]), null);
  for (const newer of [{ ...annotation, comment: 'external' }, { ...annotation, color: 'blue' as const }, { ...annotation, quote: 'changed' }, { ...annotation, createdAt: 'later' }, { ...annotation, rects: [{ ...annotation.rects[0], y: 0.3 }] }]) {
    assert.equal(sameAnnotation(annotation, newer), false); assert.equal(annotationEditConflict(draft, [newer]), 'changed');
  }
  assert.equal(annotationEditConflict(draft, []), 'deleted');
  assert.equal(annotationEditConflict(draft, [{ ...annotation, sha256: 'other' }]), 'deleted');
});

test('edit save sends original expected record, no anchor patch, and returns updated record', async () => {
  const draft = { ...createAnnotationEditDraft(annotation), kind: 'comment' as const, color: 'pink' as const, comment: 'my draft' };
  const calls: { id: string; patch: AnnotationPatch; expected: Annotation }[] = [];
  const result = await saveAnnotationEdit({ updateAnnotation: async (id, patch, expected) => { calls.push({ id, patch, expected }); return { ...expected, ...patch }; } }, draft, [annotation]);
  assert.deepEqual(calls, [{ id: annotation.id, patch: { kind: 'comment', color: 'pink', comment: 'my draft' }, expected: annotation }]);
  assert.deepEqual(result.rects, annotation.rects); assert.equal(result.quote, annotation.quote); assert.equal(result.page, annotation.page);
});

test('known conflict/delete and IPC rejection preserve editor source, without create/update fallbacks', async () => {
  const draft = { ...createAnnotationEditDraft(annotation), comment: 'unsaved draft' }; const original = structuredClone(draft); let calls = 0;
  const api = { updateAnnotation: async () => { calls++; throw new Error('optimistic equality conflict'); } };
  await assert.rejects(saveAnnotationEdit(api, draft, []), /删除/);
  await assert.rejects(saveAnnotationEdit(api, draft, [{ ...annotation, comment: 'external' }]), /不能覆盖/); assert.equal(calls, 0);
  await assert.rejects(saveAnnotationEdit(api, draft, [annotation]), /optimistic equality conflict/); assert.equal(calls, 1); assert.deepEqual(draft, original);
});

test('late local state synchronization cannot resurrect deleted id or overwrite newer external change', () => {
  const draft = createAnnotationEditDraft(annotation); const saved = { ...annotation, comment: 'saved' };
  assert.deepEqual(applyAnnotationEditResult([annotation], draft, saved), [saved]);
  assert.deepEqual(applyAnnotationEditResult([saved], draft, saved), [saved]);
  assert.deepEqual(applyAnnotationEditResult([], draft, saved), []);
  const newer = { ...annotation, comment: 'later external value' };
  assert.deepEqual(applyAnnotationEditResult([newer], draft, saved), [newer]);
  const otherPaper = { ...annotation, paperId: 'other', comment: 'other session' };
  assert.deepEqual(applyAnnotationEditResult([otherPaper], draft, saved), [otherPaper]);
});

test('color/type/text filters intersect; editing id stays visible across every filter', () => {
  const comment = { ...annotation, id: 'b', page: 1, kind: 'comment' as const, color: 'blue' as const, comment: '中文 QUESTION' };
  const entries = [annotation, comment];
  assert.deepEqual(filterAnnotations(entries, { color: 'blue', kind: 'comment', query: 'question' }), [comment]);
  assert.deepEqual(filterAnnotations(entries, { color: 'all', kind: 'all', query: 'selected' }), [comment, annotation]);
  assert.deepEqual(filterAnnotations(entries, { color: 'green', kind: 'comment', query: 'does not match' }, annotation.id), [annotation]);
  assert.deepEqual(filterAnnotations(entries, { color: 'blue', kind: 'highlight', query: '' }), []);
  assert.deepEqual(filterAnnotations(entries, { color: 'all', kind: 'all', query: ' 中文 ' }), [comment]);
});
