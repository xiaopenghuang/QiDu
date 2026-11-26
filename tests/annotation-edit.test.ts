import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { LibraryService } from '../src/main/library/library';
import type { Annotation, AnnotationBatchInput, AnnotationInput, AnnotationPatch, Paper } from '../src/shared/contracts';

type Selection = Omit<AnnotationInput, 'paperId'>;
const annotationKeys = ['id', 'paperId', 'sha256', 'page', 'kind', 'quote', 'comment', 'color', 'rects', 'createdAt'];
function selection(page = 1): Selection {
  return { page, kind: 'highlight', quote: '原文第 ' + page + ' 页', comment: '', color: 'yellow', rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }] };
}
function batch(paper: Paper, selections = [selection()]): AnnotationBatchInput { return { paperId: paper.id, sha256: paper.sha256, selections }; }
function patch(annotation: Annotation, changes: Partial<AnnotationPatch> = {}): AnnotationPatch {
  return { color: annotation.color, comment: annotation.comment, kind: annotation.kind, ...changes };
}
function fixture(t: TestContext, pageCount = 0) {
  const temp = mkdtempSync(join(tmpdir(), 'qidu-annotation-edit-')), root = join(temp, 'library'), source = join(temp, 'source.pdf');
  const original = Buffer.from('%PDF-1.7\nimmutable annotation source\n%%EOF\n'); writeFileSync(source, original);
  let library = new LibraryService(root);
  const connections: DatabaseSync[] = [], services: LibraryService[] = [];
  t.after(() => { for (const db of connections) db.close(); for (const service of services) service.close(); library.close(); rmSync(temp, { recursive: true, force: true }); });
  assert.equal(library.importFiles([source]).imported, 1);
  let paper = library.snapshot().papers[0];
  if (pageCount > 0) { library.savePosition(paper.id, 1, pageCount); paper = library.snapshot().papers[0]; }
  return {
    temp, root, source, original, paper,
    get library() { return library; },
    restart(): LibraryService { library.close(); library = new LibraryService(root); return library; },
    db(): DatabaseSync { const db = new DatabaseSync(join(root, 'library.sqlite')); connections.push(db); return db; },
    restored(path: string): LibraryService { const service = new LibraryService(path); services.push(service); return service; },
  };
}

test('cross-page batch commits independent hash-bound annotations, survives restart and retains original bytes/schema', t => {
  const f = fixture(t, 3), input = batch(f.paper, [selection(2), { ...selection(3), kind: 'comment', comment: '跨页评论', color: 'pink' }]);
  const added = f.library.addAnnotationBatch(input);
  assert.equal(added.length, 2); assert.notEqual(added[0].id, added[1].id);
  assert.equal(added[0].createdAt, added[1].createdAt);
  assert.deepEqual(added.map(a => a.page), [2, 3]);
  for (const a of added) {
    assert.equal(a.paperId, f.paper.id); assert.equal(a.sha256, f.paper.sha256);
    assert.deepEqual(Object.keys(a).sort(), [...annotationKeys].sort());
  }
  input.selections[0].quote = 'caller mutation'; input.selections[0].rects[0].x = 0;
  const before = f.library.snapshot(); assert.equal(before.annotations[0].quote, '原文第 2 页');
  assert.deepEqual(f.restart().snapshot(), before);
  assert.deepEqual(readFileSync(f.source), f.original);
  assert.deepEqual(readFileSync(join(f.root, 'objects', f.paper.sha256 + '.pdf')), f.original);
  assert.equal(createHash('sha256').update(f.library.readPdf(f.paper.id)).digest('hex'), f.paper.sha256);
  const db = f.db(); assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 5);
  assert.deepEqual(db.prepare('PRAGMA table_info(annotations)').all().map(row => row.name), ['id', 'paper_id', 'sha256', 'page', 'payload']);
});

test('batch accepts exact maxima: 20 pages, 500 rectangles each and 100000 total quote characters', t => {
  const f = fixture(t, 20);
  const selections = Array.from({ length: 20 }, (_, i): Selection => ({ ...selection(i + 1), quote: 'q'.repeat(5000), rects: Array.from({ length: 500 }, () => ({ x: 0, y: 0, width: 1, height: 1 })) }));
  const added = f.library.addAnnotationBatch(batch(f.paper, selections));
  assert.equal(added.length, 20); assert.ok(added.every(a => a.rects.length === 500));
  assert.equal(added.reduce((total, a) => total + a.quote.length, 0), 100000);
  assert.deepEqual(f.restart().snapshot().annotations, f.library.snapshot().annotations);
});

const invalidBatches: [string, (paper: Paper) => unknown][] = [
  ['empty pages', p => batch(p, [])],
  ['21 pages', p => batch(p, Array.from({ length: 21 }, (_, i) => selection(i + 1)))],
  ['duplicate page', p => batch(p, [selection(1), selection(1)])],
  ['zero page', p => batch(p, [selection(1), selection(0)])],
  ['fractional page', p => batch(p, [selection(1), selection(1.5)])],
  ['page above known count', p => batch(p, [selection(1), selection(4)])],
  ['empty rectangles', p => batch(p, [selection(1), { ...selection(2), rects: [] }])],
  ['501 rectangles', p => batch(p, [selection(1), { ...selection(2), rects: Array.from({ length: 501 }, () => selection().rects[0]) }])],
  ['sparse rectangles', p => batch(p, [{ ...selection(), rects: new Array<Annotation['rects'][number]>(1) }])],
  ['NaN coordinate', p => batch(p, [selection(1), { ...selection(2), rects: [{ x: Number.NaN, y: 0, width: 0.1, height: 0.1 }] }])],
  ['infinite coordinate', p => batch(p, [{ ...selection(), rects: [{ x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 0.1 }] }])],
  ['zero rectangle size', p => batch(p, [{ ...selection(), rects: [{ x: 0, y: 0, width: 0, height: 0.1 }] }])],
  ['rectangle outside page', p => batch(p, [{ ...selection(), rects: [{ x: 0.9, y: 0, width: 0.2, height: 0.1 }] }])],
  ['total quote above 100000', p => batch(p, [{ ...selection(1), quote: 'a'.repeat(50000) }, { ...selection(2), quote: 'b'.repeat(50001) }])],
  ['single quote above 100000', p => batch(p, [{ ...selection(), quote: 'a'.repeat(100001) }])],
  ['NUL quote', p => batch(p, [{ ...selection(), quote: 'bad\0quote' }])],
  ['blank comment kind', p => batch(p, [selection(1), { ...selection(2), kind: 'comment', comment: ' \n ' }])],
  ['oversized comment', p => batch(p, [{ ...selection(), comment: 'c'.repeat(1000001) }])],
  ['unknown kind', p => ({ ...batch(p), selections: [{ ...selection(), kind: 'underline' }] })],
  ['unknown color', p => ({ ...batch(p), selections: [{ ...selection(), color: 'red' }] })],
  ['wrong current hash', p => ({ ...batch(p), sha256: '0'.repeat(64) })],
  ['malformed hash', p => ({ ...batch(p), sha256: '../outside.pdf' })],
  ['path paper ID', p => ({ ...batch(p), paperId: 'I:/private.pdf' })],
  ['missing paper', p => ({ ...batch(p), paperId: 'missing-paper' })],
  ['unknown top-level path', p => ({ ...batch(p), path: 'I:/private.pdf' })],
  ['unknown selection path', p => ({ ...batch(p), selections: [{ ...selection(), path: '../private.pdf' }] })],
  ['selection paper ID', p => ({ ...batch(p), selections: [{ ...selection(), paperId: p.id }] })],
  ['selection hash', p => ({ ...batch(p), selections: [{ ...selection(), sha256: p.sha256 }] })],
  ['unknown rectangle path', p => ({ ...batch(p), selections: [{ ...selection(), rects: [{ ...selection().rects[0], path: '../private.pdf' }] }] })],
  ['missing field', p => { const { sha256: _sha256, ...input } = batch(p); return input; }],
  ['non-array selections', p => ({ ...batch(p), selections: {} })],
  ['sparse selections', p => batch(p, new Array<Selection>(1))],
  ['nonenumerable unknown field', p => Object.defineProperty(batch(p), 'path', { value: '../private.pdf' })],
  ['symbol unknown field', p => ({ ...batch(p), [Symbol('path')]: '../private.pdf' })],
  ['selection-array path field', p => batch(p, Object.assign([selection()], { path: '../private.pdf' }))],
  ['rectangle-array path field', p => batch(p, [{ ...selection(), rects: Object.assign(selection().rects, { path: '../private.pdf' }) }])],
];
for (const [name, input] of invalidBatches) test('batch rejects ' + name + ' without partial inserts', t => {
  const f = fixture(t, 3); f.library.addAnnotation({ paperId: f.paper.id, ...selection() }); const before = f.library.snapshot();
  assert.throws(() => f.library.addAnnotationBatch(input(f.paper) as AnnotationBatchInput));
  assert.deepEqual(f.library.snapshot(), before);
  assert.deepEqual(readFileSync(join(f.root, 'objects', f.paper.sha256 + '.pdf')), f.original);
});

test('all batch input is validated before INSERT, and second INSERT database failure rolls back first', t => {
  const f = fixture(t, 3), db = f.db();
  db.exec("CREATE TRIGGER annotation_no_early_insert BEFORE INSERT ON annotations BEGIN SELECT RAISE(ABORT, 'unexpected early insert'); END;");
  assert.throws(() => f.library.addAnnotationBatch(batch(f.paper, [selection(1), { ...selection(2), rects: [] }])), /1\.\.500/);
  db.exec('DROP TRIGGER annotation_no_early_insert;');
  db.exec("CREATE TRIGGER annotation_fail_second BEFORE INSERT ON annotations WHEN NEW.page = 2 BEGIN SELECT RAISE(ABORT, 'forced batch failure'); END;");
  const before = f.library.snapshot();
  assert.throws(() => f.library.addAnnotationBatch(batch(f.paper, [selection(1), selection(2), selection(3)])), /forced batch failure/);
  assert.deepEqual(f.library.snapshot(), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM annotations').get()?.count, 0);
  db.exec('DROP TRIGGER annotation_fail_second;');
  assert.equal(f.library.addAnnotationBatch(batch(f.paper, [selection(1), selection(2)])).length, 2);
});

test('unknown page count accepts valid anchors and trashed/deleted papers reject batch', t => {
  const f = fixture(t); const [a] = f.library.addAnnotationBatch(batch(f.paper, [selection(999999)])); assert.equal(a.page, 999999);
  f.library.trashPaper(f.paper.id);
  assert.throws(() => f.library.addAnnotationBatch(batch(f.paper)), /回收站/);
  f.library.actOnPapers([f.paper.id], 'delete');
  assert.throws(() => f.library.addAnnotationBatch(batch(f.paper)), /不存在/);
});

test('checked update changes only kind/color/comment, preserves anchor and createdAt, accepts reordered expected keys', t => {
  const f = fixture(t, 2), [original] = f.library.addAnnotationBatch(batch(f.paper));
  const reordered = Object.fromEntries(Object.entries(original).reverse()) as unknown as Annotation;
  const updated = f.library.updateAnnotation(original.id, { kind: 'comment', color: 'blue', comment: '  修订评论  ' }, reordered);
  assert.deepEqual(updated, { ...original, kind: 'comment', color: 'blue', comment: '  修订评论  ' });
  assert.deepEqual(f.restart().snapshot().annotations, [updated]);
  const highlighted = f.library.updateAnnotation(updated.id, patch(updated, { kind: 'highlight' }), updated);
  assert.equal(highlighted.comment, '  修订评论  ');
  const cleared = f.library.updateAnnotation(highlighted.id, patch(highlighted, { comment: '' }), highlighted);
  assert.equal(cleared.kind, 'highlight'); assert.equal(cleared.comment, ''); assert.equal(cleared.createdAt, original.createdAt);
  assert.deepEqual(readFileSync(f.source), f.original);
  assert.deepEqual(readFileSync(join(f.root, 'objects', f.paper.sha256 + '.pdf')), f.original);
});

test('full-state optimistic concurrency rejects stale edit and delete despite identical createdAt, then checked delete persists', t => {
  const f = fixture(t), [original] = f.library.addAnnotationBatch(batch(f.paper));
  const second = f.restored(f.root);
  const updated = second.updateAnnotation(original.id, patch(original, { color: 'green' }), original);
  assert.equal(updated.createdAt, original.createdAt);
  assert.throws(() => f.library.updateAnnotation(original.id, patch(original, { color: 'pink' }), original), /已发生变化/);
  assert.throws(() => f.library.deleteAnnotationChecked(original.id, original), /已发生变化/);
  assert.deepEqual(f.library.snapshot().annotations, [updated]);
  f.library.deleteAnnotationChecked(updated.id, updated);
  assert.throws(() => f.library.updateAnnotation(updated.id, patch(updated), updated), /已删除/);
  assert.throws(() => f.library.deleteAnnotationChecked(updated.id, updated), /已删除/);
  assert.deepEqual(f.restart().snapshot().annotations, []);
});

const invalidPatches: [string, (a: Annotation) => unknown][] = [
  ['anchor field', a => ({ ...patch(a), page: 2 })], ['quote field', a => ({ ...patch(a), quote: 'replacement' })],
  ['identity field', a => ({ ...patch(a), id: 'other-id' })], ['hash field', a => ({ ...patch(a), sha256: '0'.repeat(64) })],
  ['rectangle field', a => ({ ...patch(a), rects: a.rects })], ['creation field', a => ({ ...patch(a), createdAt: a.createdAt })],
  ['paper field', a => ({ ...patch(a), paperId: a.paperId })], ['path field', a => ({ ...patch(a), path: '../private.pdf' })],
  ['blank comment kind', a => patch(a, { kind: 'comment', comment: ' \n ' })],
  ['NUL comment', a => patch(a, { comment: 'bad\0comment' })], ['oversized comment', a => patch(a, { comment: 'c'.repeat(1000001) })],
  ['invalid kind', a => ({ ...patch(a), kind: 'underline' })], ['invalid color', a => ({ ...patch(a), color: 'red' })],
  ['missing kind', a => { const { kind: _kind, ...input } = patch(a); return input; }],
  ['non-object', () => null], ['symbol field', a => ({ ...patch(a), [Symbol('unknown')]: true })],
];
for (const [name, input] of invalidPatches) test('update rejects ' + name + ' and keeps stored record unchanged', t => {
  const f = fixture(t), [a] = f.library.addAnnotationBatch(batch(f.paper));
  assert.throws(() => f.library.updateAnnotation(a.id, input(a) as AnnotationPatch, a));
  assert.deepEqual(f.library.snapshot().annotations, [a]);
});

const invalidExpected: [string, (a: Annotation) => unknown][] = [
  ['ID mismatch', a => ({ ...a, id: 'other-id' })], ['paper mismatch', a => ({ ...a, paperId: 'other-paper' })],
  ['hash mismatch', a => ({ ...a, sha256: '0'.repeat(64) })], ['page mismatch', a => ({ ...a, page: 2 })],
  ['kind mismatch', a => ({ ...a, kind: 'comment' })], ['quote mismatch', a => ({ ...a, quote: 'different original' })],
  ['comment mismatch', a => ({ ...a, comment: 'different comment' })], ['color mismatch', a => ({ ...a, color: 'pink' })],
  ['rectangles mismatch', a => ({ ...a, rects: [{ ...a.rects[0], x: 0.2 }] })],
  ['createdAt mismatch', a => ({ ...a, createdAt: '2025-01-01T00:00:00.000Z' })],
  ['unknown path', a => ({ ...a, path: '../private.pdf' })], ['unknown group ID', a => ({ ...a, groupId: 'group-id' })],
  ['nested unknown path', a => ({ ...a, rects: [{ ...a.rects[0], path: '../private.pdf' }] })],
  ['malformed timestamp', a => ({ ...a, createdAt: 'yesterday' })], ['malformed hash', a => ({ ...a, sha256: '../private.pdf' })],
  ['missing field', a => { const { quote: _quote, ...input } = a; return input; }],
  ['non-object', () => null], ['symbol field', a => ({ ...a, [Symbol('unknown')]: true })],
  ['nonenumerable path', a => Object.defineProperty({ ...a }, 'path', { value: '../private.pdf' })],
  ['rectangle-array path', a => ({ ...a, rects: Object.assign([...a.rects], { path: '../private.pdf' }) })],
  ['sparse rectangles', a => ({ ...a, rects: new Array<Annotation['rects'][number]>(1) })],
];
for (const [name, input] of invalidExpected) test('checked edit/delete reject expected ' + name + ' without mutation', t => {
  const f = fixture(t), [a] = f.library.addAnnotationBatch(batch(f.paper)), expected = input(a) as Annotation;
  assert.throws(() => f.library.updateAnnotation(a.id, patch(a, { color: 'blue' }), expected));
  assert.throws(() => f.library.deleteAnnotationChecked(a.id, expected));
  assert.deepEqual(f.library.snapshot().annotations, [a]);
});

test('checked edit/delete reject trashed paper, changed original identity and stored anchor mismatch', t => {
  const f = fixture(t, 2), [a] = f.library.addAnnotationBatch(batch(f.paper)), db = f.db();
  f.library.trashPaper(f.paper.id);
  assert.throws(() => f.library.updateAnnotation(a.id, patch(a), a), /回收站/);
  assert.throws(() => f.library.deleteAnnotationChecked(a.id, a), /回收站/);
  f.library.restorePaper(f.paper.id);
  const changedPaper = { ...f.library.snapshot().papers[0], sha256: '0'.repeat(64) };
  db.prepare('UPDATE papers SET sha256 = ?, payload = ? WHERE id = ?').run(changedPaper.sha256, JSON.stringify(changedPaper), f.paper.id);
  assert.throws(() => f.library.updateAnnotation(a.id, patch(a), a), /原文身份/);
  assert.throws(() => f.library.deleteAnnotationChecked(a.id, a), /原文身份/);
  db.prepare('UPDATE papers SET sha256 = ?, payload = ? WHERE id = ?').run(f.paper.sha256, JSON.stringify(f.paper), f.paper.id);
  db.prepare('UPDATE annotations SET page = 2 WHERE id = ?').run(a.id);
  assert.throws(() => f.library.updateAnnotation(a.id, patch(a), a), /锚点与记录不匹配/);
  assert.throws(() => f.library.deleteAnnotationChecked(a.id, a), /锚点与记录不匹配/);
  db.prepare('UPDATE annotations SET page = 1 WHERE id = ?').run(a.id);
  f.library.trashPaper(f.paper.id); f.library.actOnPapers([f.paper.id], 'delete');
  assert.throws(() => f.library.updateAnnotation(a.id, patch(a), a), /已删除/);
  assert.throws(() => f.library.deleteAnnotationChecked(a.id, a), /已删除/);
});

test('checked mutations reject path IDs and roll back database failures without leaving transactions open', t => {
  const f = fixture(t), [a] = f.library.addAnnotationBatch(batch(f.paper)), db = f.db();
  for (const annotationId of ['../private.pdf', 'I:/private.pdf', '']) {
    assert.throws(() => f.library.updateAnnotation(annotationId, patch(a), a), /ID 不合法/);
    assert.throws(() => f.library.deleteAnnotationChecked(annotationId, a), /ID 不合法/);
  }
  db.exec("CREATE TRIGGER annotation_fail_update BEFORE UPDATE ON annotations BEGIN SELECT RAISE(ABORT, 'forced update failure'); END;");
  assert.throws(() => f.library.updateAnnotation(a.id, patch(a, { color: 'blue' }), a), /forced update failure/);
  assert.deepEqual(f.library.snapshot().annotations, [a]); db.exec('DROP TRIGGER annotation_fail_update;');
  const updated = f.library.updateAnnotation(a.id, patch(a, { color: 'blue' }), a);
  db.exec("CREATE TRIGGER annotation_fail_delete BEFORE DELETE ON annotations BEGIN SELECT RAISE(ABORT, 'forced delete failure'); END;");
  assert.throws(() => f.library.deleteAnnotationChecked(a.id, updated), /forced delete failure/);
  assert.deepEqual(f.library.snapshot().annotations, [updated]); db.exec('DROP TRIGGER annotation_fail_delete;');
  f.library.deleteAnnotationChecked(a.id, updated); assert.deepEqual(f.library.snapshot().annotations, []);
});

test('legacy add/delete and highlight comments remain compatible; edited annotations backup/restore without group IDs', t => {
  const f = fixture(t, 2);
  const legacy = f.library.addAnnotation({ paperId: f.paper.id, ...selection(), kind: 'comment', comment: '' });
  const upgraded = f.library.updateAnnotation(legacy.id, { kind: 'highlight', comment: '旧 highlight 评论', color: 'green' }, legacy);
  const added = f.library.addAnnotationBatch(batch(f.paper, [{ ...selection(2), comment: '仍允许 highlight 评论' }]));
  const backup = join(f.temp, 'backup'); f.library.backup(backup);
  const manifest = JSON.parse(readFileSync(join(backup, 'manifest.json'), 'utf8')) as { schemaVersion: number; annotations: Annotation[] };
  assert.equal(manifest.schemaVersion, 5); assert.equal(manifest.annotations.length, 2);
  for (const a of manifest.annotations) assert.deepEqual(Object.keys(a).sort(), [...annotationKeys].sort());
  const restored = f.restored(join(f.temp, 'restored')); restored.restore(backup);
  assert.deepEqual(restored.snapshot().annotations, f.library.snapshot().annotations);
  assert.deepEqual(restored.readPdf(f.paper.id), new Uint8Array(f.original));
  f.library.deleteAnnotation(upgraded.id); f.library.deleteAnnotation(upgraded.id);
  f.library.deleteAnnotationChecked(added[0].id, added[0]); assert.deepEqual(f.library.snapshot().annotations, []);
});

test('annotation styles persist across restart/backup, normalize highlight default, and reject invalid styles', t => {
  const f = fixture(t, 3);
  const underlined = f.library.addAnnotation({ paperId: f.paper.id, ...selection(1), style: 'underline', color: 'blue' });
  assert.equal(underlined.style, 'underline');
  const squigglyBatch = f.library.addAnnotationBatch(batch(f.paper, [
    { ...selection(1), style: 'squiggly', color: 'pink' },
    { ...selection(2), style: 'strikethrough', color: 'green' },
  ]));
  assert.deepEqual(squigglyBatch.map(a => a.style), ['squiggly', 'strikethrough']);
  const area = f.library.addAnnotation({ paperId: f.paper.id, ...selection(3), style: 'area', quote: '第 3 页区域框选' });
  assert.equal(area.style, 'area');
  // Updating back to default highlight removes optional style key for legacy compatibility.
  const reset = f.library.updateAnnotation(underlined.id, { kind: 'highlight', color: 'yellow', comment: '', style: 'highlight' }, underlined);
  assert.equal(Object.hasOwn(reset, 'style'), false);
  // Updating color without specifying style preserves existing non-highlight style.
  const recolored = f.library.updateAnnotation(area.id, { kind: 'highlight', color: 'green', comment: '' }, area);
  assert.equal(recolored.style, 'area');
  assert.equal(recolored.color, 'green');
  assert.throws(() => f.library.addAnnotation({ paperId: f.paper.id, ...selection(1), style: 'neon' as Annotation['style'] }));
  assert.throws(() => f.library.updateAnnotation(recolored.id, { kind: 'highlight', color: 'blue', comment: '', style: 'neon' as Annotation['style'] }, recolored));
  const backup = join(f.temp, 'style-backup'); f.library.backup(backup);
  const restored = f.restored(join(f.temp, 'style-restored')); restored.restore(backup);
  assert.deepEqual(restored.snapshot().annotations, f.restart().snapshot().annotations);
});
