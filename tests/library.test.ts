import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { LibraryService } from '../src/main/library/library';
import type { SavedReference } from '../src/shared/academic-search';
import type { Annotation, Collection, Note, Paper, TopicNote, TextPage } from '../src/shared/contracts';

interface Manifest {
  format: string; formatVersion: number; schemaVersion: number; exportedAt: string;
  papers: { paper: Paper; deletedAt: string | null }[];
  collections: Collection[]; notes: Note[]; annotations: Annotation[];
  objects: { sha256: string; size: number }[];
  savedReferences?: SavedReference[]; topicNotes?: TopicNote[]; legacySources?: { sha256: string; importedAt: string }[];
}
function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'qidu-library-test-'));
  const root = join(temp, 'library'); let library = new LibraryService(root);
  const cleanups: (() => void)[] = [];
  const cleanup = (work: () => void): void => { cleanups.push(work); };
  t.after(() => { for (const work of cleanups.reverse()) work(); library.close(); rmSync(temp, { recursive: true, force: true }); });
  const pdf = (name: string, content = name): string => {
    const path = join(temp, name); writeFileSync(path, '%PDF-1.7\n' + content + '\n%%EOF\n'); return path;
  };
  const restart = (): LibraryService => { library.close(); library = new LibraryService(root); return library; };
  return { temp, root, library, pdf, restart, cleanup };
}
function manifest(path: string): Manifest { return JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')) as Manifest; }
function changeManifest(path: string, change: (data: Manifest) => void): void {
  const data = manifest(path); change(data); writeFileSync(join(path, 'manifest.json'), JSON.stringify(data));
}
function annotation(paperId: string, page = 2) {
  return { paperId, page, kind: 'highlight' as const, quote: '原文引用', comment: '', color: 'yellow' as const, rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }] };
}

test('PDF signature validation, SHA256 deduplication, isolated errors, and path-free snapshot', t => {
  const f = fixture(t); const first = f.pdf('one.pdf', 'same'), duplicate = f.pdf('copy.pdf', 'same'), second = f.pdf('two.pdf');
  const bad = join(f.temp, 'bad.pdf'); writeFileSync(bad, 'not a PDF');
  const report = f.library.importFiles([first, bad, duplicate, join(f.temp, 'missing.pdf'), second]);
  assert.equal(report.imported, 2); assert.equal(report.duplicates, 1); assert.equal(report.errors.length, 2);
  assert.ok(report.errors.every(error => !error.includes(f.temp)));
  const snapshot = f.library.snapshot(); assert.equal(snapshot.papers.length, 2); assert.equal(readdirSync(join(f.root, 'objects')).length, 2);
  assert.ok(!JSON.stringify(snapshot).includes(f.temp));
  const p = snapshot.papers.find(p => p.filename === 'one.pdf')!;
  assert.equal(p.sha256, createHash('sha256').update(readFileSync(first)).digest('hex'));
  assert.deepEqual(f.library.readPdf(p.id), new Uint8Array(readFileSync(first)));
  assert.deepEqual(f.restart().snapshot(), snapshot);
});

test('metadata, collection, reading position, notes and normalized annotations persist across restart', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('research.pdf')]); const p = f.library.snapshot().papers[0];
  const c = f.library.createCollection('  科研  '); assert.equal(c.name, '科研'); assert.deepEqual(f.library.createCollection('科研'), c);
  f.library.updatePaper(p.id, { title: '试验研究', authors: '张三; 李四', year: 2025, venue: '科学', doi: '10.1/test', tags: ['模型', '模型'], collectionId: c.id, starred: true });
  f.library.savePosition(p.id, 4, 20);
  const note = f.library.saveNote(p.id, '初始笔记'); const updatedNote = f.library.saveNote(p.id, '修订笔记', note.id);
  assert.equal(updatedNote.createdAt, note.createdAt);
  const a = f.library.addAnnotation(annotation(p.id)); assert.equal(a.sha256, p.sha256);
  const before = f.library.snapshot(), after = f.restart().snapshot(); assert.deepEqual(after, before);
  assert.equal(after.papers[0].lastPage, 4); assert.equal(after.papers[0].pageCount, 20); assert.equal(after.papers[0].status, 'reading');
  assert.deepEqual(after.papers[0].tags, ['模型']); assert.deepEqual(after.annotations[0].rects, annotation(p.id).rects);
  const service = f.restart(); service.deleteNote(note.id); service.deleteAnnotation(a.id);
  assert.equal(service.snapshot().notes.length, 0); assert.equal(service.snapshot().annotations.length, 0);
});

test('soft delete retains original PDF, notes and annotations in a complete backup', t => {
  const f = fixture(t); const input = f.pdf('trash.pdf'); f.library.importFiles([input]); const p = f.library.snapshot().papers[0];
  f.library.saveNote(p.id, '保留的笔记'); f.library.addAnnotation(annotation(p.id)); f.library.trashPaper(p.id);
  assert.equal(f.library.snapshot().papers.length, 0); assert.equal(f.library.snapshot().notes.length, 0); assert.equal(f.library.snapshot().annotations.length, 0);
  assert.ok(existsSync(join(f.root, 'objects', p.sha256 + '.pdf')));
  assert.equal(f.library.importFiles([input]).duplicates, 1); assert.throws(() => f.library.readPdf(p.id), /回收站/);
  const backup = join(f.temp, 'backup'); f.library.backup(backup); const data = manifest(backup);
  assert.equal(data.papers.length, 1); assert.ok(data.papers[0].deletedAt); assert.equal(data.notes.length, 1); assert.equal(data.annotations.length, 1);
  assert.deepEqual(readFileSync(join(backup, 'objects', p.sha256 + '.pdf')), readFileSync(input));
  const restored = new LibraryService(join(f.temp, 'restored')); f.cleanup(() => restored.close()); restored.restore(backup);
  assert.equal(restored.snapshot().papers.length, 0); assert.ok(existsSync(join(f.temp, 'restored', 'objects', p.sha256 + '.pdf')));
});

test('exports BibTeX, RIS and Markdown without paths, with escaping and notes', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('export.pdf')]); const p = f.library.snapshot().papers[0];
  f.library.updatePaper(p.id, { title: 'A {model} & 50%_test', bibliographicTitle: 'A {model} & 50%_test', authors: 'Alice; Bob', year: 2024, venue: 'Journal', doi: '10.1/demo', tags: ['reading'] });
  f.library.saveNote(p.id, 'Notebook *body*'); f.library.addAnnotation(annotation(p.id));
  const bib = f.library.exportText('bibtex'); assert.match(bib, /@misc\{/); assert.ok(bib.includes('A \\{model\\} \\& 50\\%\\_test')); assert.ok(bib.includes('Alice and Bob'));
  const ris = f.library.exportText('ris'); assert.ok(ris.includes('TY  - GEN\n')); assert.ok(ris.includes('AU  - Alice\nAU  - Bob')); assert.ok(ris.includes('DO  - 10.1/demo'));
  const md = f.library.exportText('markdown'); assert.ok(md.includes('Notebook \\*body\\*')); assert.ok(md.includes('原文引用'));
  for (const result of [bib, ris, md]) assert.ok(!result.includes(f.temp));
  f.library.trashPaper(p.id); assert.equal(f.library.exportText('bibtex'), ''); assert.equal(f.library.exportText('ris'), '');
});

test('backup restores all records, replaces rather than merges, and preserves pre-restore backup', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('before.pdf')]); const p = f.library.snapshot().papers[0];
  f.library.updatePaper(p.id, { collectionId: f.library.createCollection('旧分类').id }); f.library.savePosition(p.id, 8, 12);
  f.library.saveNote(p.id, 'before'); f.library.addAnnotation(annotation(p.id)); const old = f.library.snapshot();
  const backup = join(f.temp, 'backup'); mkdirSync(backup); f.library.backup(backup);
  f.library.importFiles([f.pdf('new.pdf')]); f.library.updatePaper(p.id, { title: 'modified' }); const beforeRestore = f.library.snapshot();
  f.library.restore(backup); assert.deepEqual(f.library.snapshot(), old);
  const automatic = readdirSync(join(f.root, 'backups')); assert.equal(automatic.length, 1);
  const recovery = new LibraryService(join(f.temp, 'recovery')); f.cleanup(() => recovery.close());
  recovery.restore(join(f.root, 'backups', automatic[0])); assert.deepEqual(recovery.snapshot(), beforeRestore);
  assert.deepEqual(f.restart().snapshot(), old);
});

test('invalid API input is rejected before altering the database', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('validate.pdf')]); const p = f.library.snapshot().papers[0];
  const before = f.library.snapshot();
  assert.throws(() => f.library.updatePaper(p.id, { year: -1 })); assert.throws(() => f.library.updatePaper(p.id, { collectionId: 'missing' }));
  assert.throws(() => f.library.updatePaper(p.id, { title: '' })); assert.throws(() => f.library.updatePaper(p.id, { title: 'ok', path: '../hack' } as Parameters<LibraryService['updatePaper']>[1]));
  assert.throws(() => f.library.savePosition(p.id, 11, 10)); assert.throws(() => f.library.savePosition(p.id, 1.5, 10));
  assert.throws(() => f.library.saveNote(p.id, 'hijack', 'missing')); assert.throws(() => f.library.addAnnotation({ ...annotation(p.id), rects: [] }));
  assert.throws(() => f.library.addAnnotation({ ...annotation(p.id), rects: [{ x: 0.9, y: 0, width: 0.5, height: 0.1 }] }));
  assert.throws(() => f.library.addAnnotation({ ...annotation(p.id), rects: [{ x: Number.NaN, y: 0, width: 0.1, height: 0.1 }] }));
  assert.deepEqual(f.library.snapshot(), before);
});

const malformed: [string, (data: Manifest) => void][] = [
  ['format', data => { data.format = 'other'; }], ['schema downgrade', data => { data.schemaVersion = 1; }], ['schema future', data => { data.schemaVersion = 99; }],
  ['format version', data => { data.formatVersion = 5; }], ['unknown property', data => { Object.assign(data, { evil: true }); }],
  ['missing object reference', data => { data.objects = []; }], ['duplicate paper', data => { data.papers.push(data.papers[0]); }],
  ['missing collection', data => { data.papers[0].paper.collectionId = 'missing'; }], ['missing note paper', data => { data.notes[0].paperId = 'missing'; }],
  ['wrong annotation hash', data => { data.annotations[0].sha256 = '0'.repeat(64); }], ['out of bounds annotation', data => { data.annotations[0].rects[0].x = 2; }],
  ['path traversal hash', data => { data.objects[0].sha256 = '../outside'; }], ['bad date', data => { data.exportedAt = 'yesterday'; }],
  ['path leaking filename', data => { data.papers[0].paper.filename = '../paper.pdf'; }],
];
for (const [name, mutate] of malformed) test('restore rejects ' + name + ' and preserves current library', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('safe.pdf')]); const p = f.library.snapshot().papers[0];
  f.library.saveNote(p.id, 'safe'); f.library.addAnnotation(annotation(p.id)); const before = f.library.snapshot();
  const backup = join(f.temp, 'invalid'); f.library.backup(backup); changeManifest(backup, mutate);
  assert.throws(() => f.library.restore(backup)); assert.deepEqual(f.library.snapshot(), before);
  assert.ok(!existsSync(join(f.root, 'backups'))); assert.equal(readdirSync(join(f.root, 'objects')).length, 1);
  assert.deepEqual(f.restart().snapshot(), before);
});

test('restore refuses corrupt PDF, missing PDF, malformed JSON and oversized manifest', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('safe.pdf')]); const before = f.library.snapshot(); const p = before.papers[0];
  const backup = join(f.temp, 'backup'); f.library.backup(backup);
  const corrupt = join(f.temp, 'corrupt'); cpSync(backup, corrupt, { recursive: true }); writeFileSync(join(corrupt, 'objects', p.sha256 + '.pdf'), '%PDF-1.7\ncorrupted');
  assert.throws(() => f.library.restore(corrupt), /哈希/);
  rmSync(join(corrupt, 'objects', p.sha256 + '.pdf')); assert.throws(() => f.library.restore(corrupt), /清单/);
  writeFileSync(join(corrupt, 'manifest.json'), '{'); assert.throws(() => f.library.restore(corrupt));
  truncateSync(join(corrupt, 'manifest.json'), 33 * 1024 * 1024); assert.throws(() => f.library.restore(corrupt), /32 MiB/);
  assert.deepEqual(f.library.snapshot(), before);
});

test('transaction failure rolls back all records, removes staged originals, retains automatic backup', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('current.pdf')]); const current = f.library.snapshot();
  const incoming = new LibraryService(join(f.temp, 'incoming')); f.cleanup(() => incoming.close()); incoming.importFiles([f.pdf('incoming.pdf')]); incoming.createCollection('new');
  const source = join(f.temp, 'backup'); incoming.backup(source);
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  db.exec("CREATE TRIGGER force_restore_failure BEFORE INSERT ON collections BEGIN SELECT RAISE(ABORT, 'forced restore failure'); END;");
  assert.throws(() => f.library.restore(source), /forced restore failure/); assert.deepEqual(f.library.snapshot(), current);
  assert.equal(readdirSync(join(f.root, 'objects')).length, 1); assert.equal(readdirSync(join(f.root, 'backups')).length, 1);
});

test('backup refuses source overlap, nonempty directories, and symlinked source/target', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('safe.pdf')]);
  assert.throws(() => f.library.backup(f.root)); assert.throws(() => f.library.backup(join(f.root, 'objects', 'backup'))); assert.throws(() => f.library.backup(f.temp));
  const source = join(f.temp, 'valid'); f.library.backup(source);
  const link = join(f.temp, 'linked'); symlinkSync(source, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => f.library.restore(link), /符号链接/); assert.throws(() => f.library.backup(join(link, 'child')), /符号链接/);
  const objectLink = join(f.temp, 'object-link'); symlinkSync(join(f.root, 'objects'), objectLink, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => f.library.backup(join(objectLink, 'nested')), /符号链接/);
});

test('schema version protection rejects newer database without changing schema or records', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('version.pdf')]); const before = f.library.snapshot(); f.library.close();
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); db.exec('PRAGMA user_version = 99;'); db.close();
  assert.throws(() => new LibraryService(f.root), /拒绝降级/);
  const check = new DatabaseSync(join(f.root, 'library.sqlite')); assert.equal(check.prepare('PRAGMA user_version').get()?.user_version, 99);
  check.exec('PRAGMA user_version = 4;'); check.close(); assert.deepEqual(f.restart().snapshot(), before);
});

test('v1 to v2 migration is transactional and installs expected indexes without data loss', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('migration.pdf')]); const before = f.library.snapshot(); f.library.close();
  const db = new DatabaseSync(join(f.root, 'library.sqlite'));
  db.exec('DROP TABLE saved_references; DROP TABLE text_pages; DROP TABLE text_indexes; DROP TABLE topic_notes; DROP TABLE legacy_sources; DROP INDEX papers_library; DROP INDEX papers_collection; DROP INDEX papers_status; DROP INDEX papers_starred; DROP INDEX notes_paper; DROP INDEX annotations_source; DROP INDEX annotations_paper; ALTER TABLE papers DROP COLUMN deleted_at; PRAGMA user_version = 1;'); db.close();
  assert.deepEqual(f.restart().snapshot(), before);
  const check = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => check.close());
  assert.equal(check.prepare('PRAGMA user_version').get()?.user_version, 5);
  const indexes = check.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(row => row.name);
  for (const expected of ['papers_library', 'papers_collection', 'papers_status', 'notes_paper', 'annotations_source', 'annotations_paper']) assert.ok(indexes.includes(expected));
});

test('rejects high-bit impostor PDF signature and detects modified stored original', t => {
  const f = fixture(t); const bad = join(f.temp, 'impostor.pdf');
  writeFileSync(bad, Buffer.from([0xa5, 0xd0, 0xc4, 0xc6, 0xad, 0x31, 0x2e, 0x37]));
  assert.equal(f.library.importFiles([bad]).errors.length, 1);
  f.library.importFiles([f.pdf('original.pdf')]); const p = f.library.snapshot().papers[0];
  writeFileSync(join(f.root, 'objects', p.sha256 + '.pdf'), '%PDF-1.7\nmodified');
  assert.throws(() => f.library.readPdf(p.id), /哈希/);
  assert.throws(() => f.library.backup(join(f.temp, 'badbackup')), /哈希/);
  assert.ok(!existsSync(join(f.temp, 'badbackup')));
});

test('restoring an empty library clears current records but retains all originals and recovery backup', t => {
  const f = fixture(t); const emptyBackup = join(f.temp, 'empty'); f.library.backup(emptyBackup);
  f.library.importFiles([f.pdf('existing.pdf')]); const before = f.library.snapshot();
  f.library.restore(emptyBackup); assert.deepEqual(f.library.snapshot(), { papers: [], collections: [], notes: [], annotations: [], topicNotes: [], trash: [], textIndexes: [] });
  assert.equal(readdirSync(join(f.root, 'objects')).length, 1);
  const recovery = join(f.root, 'backups', readdirSync(join(f.root, 'backups'))[0]);
  assert.equal(manifest(recovery).papers[0].paper.id, before.papers[0].id);
});

test('v1 migration failure rolls back schema and version', t => {
  const f = fixture(t); f.library.close();
  const db = new DatabaseSync(join(f.root, 'library.sqlite'));
  db.exec('DROP TABLE saved_references; DROP TABLE text_pages; DROP TABLE text_indexes; DROP TABLE topic_notes; DROP TABLE legacy_sources; DROP INDEX papers_library; DROP INDEX papers_collection; DROP INDEX papers_status; DROP INDEX papers_starred; DROP INDEX notes_paper; DROP INDEX annotations_source; DROP INDEX annotations_paper; ALTER TABLE papers DROP COLUMN deleted_at; CREATE TABLE papers_library (id TEXT); PRAGMA user_version = 1;'); db.close();
  assert.throws(() => new LibraryService(f.root), /papers_library/);
  const check = new DatabaseSync(join(f.root, 'library.sqlite'));
  assert.equal(check.prepare('PRAGMA user_version').get()?.user_version, 1);
  assert.ok(!check.prepare('PRAGMA table_info(papers)').all().some(row => row.name === 'deleted_at'));
  check.exec('DROP TABLE papers_library;'); check.close(); assert.equal(f.restart().snapshot().papers.length, 0);
});


test('valid escaped note and annotation text remain readable after restart and backup', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('escaped.pdf')]); const p = f.library.snapshot().papers[0];
  const escaped = String.fromCharCode(1).repeat(600001);
  f.library.saveNote(p.id, escaped); f.library.addAnnotation({ ...annotation(p.id), comment: escaped });
  const before = f.library.snapshot(); assert.equal(before.notes[0].text, escaped);
  const restarted = f.restart(); assert.deepEqual(restarted.snapshot(), before);
  const backup = join(f.temp, 'escaped-backup'); restarted.backup(backup);
  assert.equal(manifest(backup).notes[0].text, escaped);
});

const invalidIdentifiers = ['', ' ', 'with space', '../outside', 'with_underscore', '中文标识', 'a'.repeat(101)];
for (const kind of ['paper', 'collection', 'note', 'annotation'] as const) test('restore preflight rejects illegal ' + kind + ' IDs without writing current storage', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('safe-id.pdf')]); const p = f.library.snapshot().papers[0];
  f.library.updatePaper(p.id, { collectionId: f.library.createCollection('ID test').id });
  f.library.saveNote(p.id, 'preserve'); f.library.addAnnotation(annotation(p.id)); const before = f.library.snapshot();
  const backup = join(f.temp, 'invalid-id'); f.library.backup(backup);
  const originalPdf = readFileSync(join(f.root, 'objects', p.sha256 + '.pdf'));
  for (const invalid of invalidIdentifiers) {
    changeManifest(backup, data => {
      if (kind === 'paper') data.papers[0].paper.id = invalid;
      else if (kind === 'collection') data.collections[0].id = invalid;
      else if (kind === 'note') data.notes[0].id = invalid;
      else data.annotations[0].id = invalid;
    });
    assert.throws(() => f.library.restore(backup), /ID 不合法/);
    assert.deepEqual(f.library.snapshot(), before);
    assert.ok(!existsSync(join(f.root, 'backups')));
    assert.deepEqual(readFileSync(join(f.root, 'objects', p.sha256 + '.pdf')), originalPdf);
    assert.equal(readdirSync(join(f.root, 'objects')).length, 1);
  }
  assert.deepEqual(f.restart().snapshot(), before);
});



test('trash restore retains original bytes, note identities, annotations and reading position', t => {
  const f = fixture(t); const input = f.pdf('restore-trash.pdf'); f.library.importFiles([input]); const p = f.library.snapshot().papers[0];
  f.library.savePosition(p.id, 3, 4); const note = f.library.saveNote(p.id, 'keep'), a = f.library.addAnnotation(annotation(p.id));
  f.library.replaceTextIndex(p.id, p.sha256, Array.from({ length: 4 }, (_, i) => ({ page: i + 1, text: 'restore needle' })));
  f.library.trashPaper(p.id); const trash = f.library.snapshot().trash;
  assert.equal(trash.length, 1); assert.equal(trash[0].paper.id, p.id); assert.equal(trash[0].paper.lastPage, 3);
  assert.equal(f.library.searchFullText('needle').length, 0); assert.deepEqual(f.library.snapshot().textIndexes, []);
  assert.throws(() => f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'bad' }]), /回收站/);
  f.library.restorePaper(p.id); const restored = f.library.snapshot(); assert.equal(restored.trash.length, 0);
  assert.deepEqual(restored.notes, [note]); assert.deepEqual(restored.annotations, [a]); assert.equal(restored.papers[0].lastPage, 3);
  assert.deepEqual(f.library.readPdf(p.id), new Uint8Array(readFileSync(input))); assert.equal(restored.textIndexes.length, 1);
  assert.throws(() => f.library.restorePaper(p.id), /回收站/); assert.throws(() => f.library.restorePaper('missing'), /回收站/);
  assert.deepEqual(f.restart().snapshot(), restored);
});

test('topic note CRUD validates ownership and survives restart, export and backup restoration', t => {
  const f = fixture(t); const c = f.library.createCollection('专题 A'), other = f.library.createCollection('专题 B');
  const note = f.library.saveTopicNote(c.id, '综述问题', '正文 *保留*');
  const updated = f.library.saveTopicNote(c.id, '修订问题', '修订正文', note.id); assert.equal(updated.createdAt, note.createdAt);
  const before = f.library.snapshot(); assert.deepEqual(before.topicNotes, [updated]);
  const exported = f.library.exportText('markdown'); assert.ok(exported.includes('### 专题 A')); assert.ok(exported.includes('#### 修订问题')); assert.ok(exported.includes('修订正文'));
  assert.equal(f.library.exportText('bibtex'), ''); assert.equal(f.library.exportText('ris'), '');
  const escaped = f.library.saveTopicNote(other.id, '# [escaped]', '*evidence* <tag>'); const escapedOutput = f.library.exportText('markdown'); assert.ok(escapedOutput.includes('\\# \\[escaped\\]')); assert.ok(escapedOutput.includes('\\*evidence\\*')); f.library.deleteTopicNote(escaped.id);
  for (const work of [() => f.library.saveTopicNote('missing', '标题', ''), () => f.library.saveTopicNote(other.id, '标题', '', note.id), () => f.library.saveTopicNote(c.id, ' ', ''), () => f.library.saveTopicNote(c.id, '标题', 'x'.repeat(1000001)), () => f.library.saveTopicNote(c.id, '标题', '\0')]) assert.throws(work);
  assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(f.restart().snapshot(), before);
  const backup = join(f.temp, 'topic-backup'); const service = f.restart(); service.backup(backup);
  assert.equal(manifest(backup).schemaVersion, 5); assert.equal(manifest(backup).formatVersion, 1); assert.deepEqual(manifest(backup).topicNotes, [updated]);
  service.deleteTopicNote(note.id); assert.equal(service.snapshot().topicNotes.length, 0); service.restore(backup); assert.deepEqual(service.snapshot(), before);
});

test('literal Unicode fulltext search returns exact page hits and bounded contextual snippets', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('search.pdf')]); const p = f.library.snapshot().papers[0];
  const pages = [{ page: 1, text: 'prefix 研究方法 Attention MODEL % _ [x] quote \' 100% 研究方法' }, { page: 2, text: '' }, { page: 3, text: 'a'.repeat(200) + 'İ 研究方法 MODEL ' + 'b'.repeat(200) }];
  f.library.replaceTextIndex(p.id, p.sha256, pages);
  assert.deepEqual(f.library.searchFullText('研究方法').map(hit => hit.page), [1, 3]); assert.deepEqual(f.library.searchFullText('mOdEl').map(hit => hit.page), [1, 3]);
  for (const literal of ['%', '_', '[x]', "quote '", 'Attention MODEL']) assert.deepEqual(f.library.searchFullText(literal).map(hit => hit.page), [1]);
  assert.deepEqual(f.library.searchFullText('.*'), []); assert.deepEqual(f.library.searchFullText("' OR 1=1 --"), []); assert.deepEqual(f.library.searchFullText('   '), []);
  for (const invalid of ['x'.repeat(201), '\0']) assert.throws(() => f.library.searchFullText(invalid));
  const snippet = f.library.searchFullText('研究方法')[1].snippet; assert.ok(snippet.includes('研究方法')); assert.ok(snippet.length <= 370); assert.ok(snippet.startsWith('…') && snippet.endsWith('…'));
  const status = f.library.snapshot().textIndexes[0]; assert.equal(status.paperId, p.id); assert.equal(status.sha256, p.sha256); assert.equal(status.pages, 3);
  assert.deepEqual(f.restart().searchFullText('model').map(hit => hit.page), [1, 3]);
});

test('text index validation and SQL failures preserve previous complete index', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('index-guards.pdf')]); const p = f.library.snapshot().papers[0];
  f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'old' }]); const before = f.library.snapshot();
  const invalid: TextPage[][] = [[], [{ page: 2, text: 'bad' }], [{ page: 1, text: 'a' }, { page: 1, text: 'b' }], [{ page: 1, text: 'a' }, { page: 3, text: 'b' }], [{ page: 1.5, text: 'bad' }], [{ page: 1, text: '\0' }], [{ page: 1, text: 'x'.repeat(1000001) }], Array.from({ length: 10001 }, (_, i) => ({ page: i + 1, text: '' })), Array.from({ length: 33 }, (_, i) => ({ page: i + 1, text: 'x'.repeat(1000000) })), new Array<TextPage>(2)];
  for (const pages of invalid) { assert.throws(() => f.library.replaceTextIndex(p.id, p.sha256, pages)); assert.deepEqual(f.library.snapshot(), before); assert.equal(f.library.searchFullText('old').length, 1); }
  assert.throws(() => f.library.replaceTextIndex(p.id, '0'.repeat(64), [{ page: 1, text: '' }]), /哈希/);
  assert.throws(() => f.library.replaceTextIndex('missing', p.sha256, [{ page: 1, text: '' }]));
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  db.exec("CREATE TRIGGER fail_index BEFORE INSERT ON text_pages WHEN NEW.page = 2 BEGIN SELECT RAISE(ABORT, 'forced index failure'); END;");
  assert.throws(() => f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'new' }, { page: 2, text: 'fail' }]), /forced index failure/);
  assert.deepEqual(f.library.snapshot(), before); assert.equal(f.library.searchFullText('old').length, 1); assert.equal(f.library.searchFullText('new').length, 0);
});

test('fulltext hit cap, page count invalidation, and derived index invalidation on restore', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('cap.pdf')]); const p = f.library.snapshot().papers[0];
  f.library.replaceTextIndex(p.id, p.sha256, Array.from({ length: 250 }, (_, i) => ({ page: i + 1, text: 'needle' })));
  const hits = f.library.searchFullText('needle'); assert.equal(hits.length, 200); assert.equal(hits[199].page, 200);
  f.library.savePosition(p.id, 1, 250); assert.equal(f.library.snapshot().textIndexes.length, 1);
  const backup = join(f.temp, 'index-backup'); f.library.backup(backup); f.library.restore(backup); assert.deepEqual(f.library.snapshot().textIndexes, []); assert.deepEqual(f.library.searchFullText('needle'), []);
  assert.throws(() => f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: '' }]), /页数/);
  f.library.replaceTextIndex(p.id, p.sha256, Array.from({ length: 250 }, (_, i) => ({ page: i + 1, text: '' })));
  f.library.savePosition(p.id, 1, 249); assert.deepEqual(f.library.snapshot().textIndexes, []);
});

test('schema2 backups restore into schema4 without new fields', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('schema2.pdf')]); const p = f.library.snapshot().papers[0]; f.library.saveNote(p.id, 'v2'); const before = f.library.snapshot();
  const backup = join(f.temp, 'schema2'); f.library.backup(backup); changeManifest(backup, data => { data.schemaVersion = 2; delete data.topicNotes; delete data.legacySources; delete data.savedReferences; });
  f.library.createCollection('gone'); f.library.restore(backup); assert.deepEqual(f.library.snapshot(), before);
});

test('schema2 to schema4 migration installs all tables without data loss', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('v2-migrate.pdf')]); const p = f.library.snapshot().papers[0]; f.library.saveNote(p.id, 'v2 note'); f.library.addAnnotation(annotation(p.id)); const before = f.library.snapshot(); f.library.close();
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); db.exec('DROP TABLE saved_references; DROP TABLE text_pages; DROP TABLE text_indexes; DROP TABLE topic_notes; DROP TABLE legacy_sources; PRAGMA user_version = 2;'); db.close();
  assert.deepEqual(f.restart().snapshot(), before);
  const check = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => check.close()); assert.equal(check.prepare('PRAGMA user_version').get()?.user_version, 5);
  for (const table of ['topic_notes', 'legacy_sources', 'text_indexes', 'text_pages']) assert.ok(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
});

test('schema3 migration failure rolls back new tables and version', t => {
  const f = fixture(t); f.library.close(); const db = new DatabaseSync(join(f.root, 'library.sqlite'));
  db.exec('DROP TABLE saved_references; DROP TABLE text_pages; DROP TABLE text_indexes; DROP TABLE topic_notes; DROP TABLE legacy_sources; CREATE TABLE text_pages (collision TEXT); PRAGMA user_version = 2;'); db.close();
  assert.throws(() => new LibraryService(f.root), /text_pages/);
  const check = new DatabaseSync(join(f.root, 'library.sqlite')); assert.equal(check.prepare('PRAGMA user_version').get()?.user_version, 2);
  for (const table of ['topic_notes', 'legacy_sources', 'text_indexes']) assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), undefined);
  check.exec('DROP TABLE text_pages;'); check.close(); assert.equal(f.restart().snapshot().papers.length, 0);
});

for (const [name, mutate] of [
  ['topic owner', (m: Manifest) => { m.topicNotes![0].collectionId = 'missing'; }],
  ['topic id', (m: Manifest) => { m.topicNotes![0].id = '../bad'; }],
  ['duplicate topic', (m: Manifest) => { m.topicNotes!.push(m.topicNotes![0]); }],
  ['topic time', (m: Manifest) => { m.topicNotes![0].updatedAt = 'yesterday'; }],
  ['legacy hash', (m: Manifest) => { m.legacySources = [{ sha256: 'bad', importedAt: new Date().toISOString() }]; }],
  ['missing fields', (m: Manifest) => { delete m.topicNotes; }],
] as const) test('schema3 preflight rejects corrupt ' + name + ' preserving current records', t => {
  const f = fixture(t); f.library.saveTopicNote(f.library.createCollection('safe').id, 'safe', 'body'); const before = f.library.snapshot();
  const backup = join(f.temp, 'schema3-bad'); f.library.backup(backup); changeManifest(backup, mutate);
  assert.throws(() => f.library.restore(backup)); assert.deepEqual(f.library.snapshot(), before); assert.ok(!existsSync(join(f.root, 'backups')));
});

test('schema3 restore transaction failure retains topic notes, trash and existing complete text index', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('preserve-index.pdf'), f.pdf('preserve-trash.pdf')]); const [p, trash] = f.library.snapshot().papers;
  f.library.trashPaper(trash.id); f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'old needle' }]);
  f.library.saveTopicNote(f.library.createCollection('keep').id, 'keep', 'safe'); const before = f.library.snapshot();
  const backup = join(f.temp, 'rollback-schema3'); f.library.backup(backup);
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  db.exec("CREATE TRIGGER fail_restore_topic BEFORE INSERT ON topic_notes BEGIN SELECT RAISE(ABORT, 'forced topic restore failure'); END;");
  assert.throws(() => f.library.restore(backup), /forced topic restore failure/); assert.deepEqual(f.library.snapshot(), before); assert.equal(f.library.searchFullText('needle').length, 1);
  assert.equal(readdirSync(join(f.root, 'backups')).length, 1);
});

test('maximum escaped topic note remains readable on restart and schema3 backup restoration', t => {
  const f = fixture(t), collection = f.library.createCollection('bounds'); const content = '\u0001'.repeat(1000000), title = 't'.repeat(10000);
  const note = f.library.saveTopicNote(collection.id, title, content); assert.deepEqual(f.restart().snapshot().topicNotes, [note]);
  const service = f.restart(), backup = join(f.temp, 'topic-bounds'); service.backup(backup); service.restore(backup); assert.deepEqual(service.snapshot().topicNotes, [note]);
  assert.throws(() => service.saveTopicNote(collection.id, 't'.repeat(10001), ''));
});


test('batch metadata updates validate every target and preserve untouched paper fields', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('batch-a.pdf'), f.pdf('batch-b.pdf'), f.pdf('batch-other.pdf')]);
  const [a, b, other] = f.library.snapshot().papers, collection = f.library.createCollection('批量专题');
  f.library.updatePapers([a.id, b.id], { collectionId: collection.id, starred: true, status: 'read', tags: ['模型', '模型'] });
  const after = f.library.snapshot(), changed = after.papers.filter(p => p.id !== other.id);
  assert.deepEqual(after.papers.find(p => p.id === other.id), other);
  for (const p of changed) {
    const original = p.id === a.id ? a : b;
    assert.deepEqual(p, { ...original, collectionId: collection.id, starred: true, status: 'read', tags: ['模型'], updatedAt: p.updatedAt });
  }
  assert.equal(changed[0].updatedAt, changed[1].updatedAt);
  const invalidLists = [[], [a.id, a.id], [a.id, 'missing'], [a.id, '../bad'], Array<string>(2), Array<string>(10001).fill(a.id)];
  for (const ids of invalidLists) {
    assert.throws(() => f.library.updatePapers(ids, { starred: false })); assert.deepEqual(f.library.snapshot(), after);
  }
  for (const patch of [{ year: -1 }, { title: '' }, { collectionId: 'missing' }, { status: 'invalid' }, { starred: 1 }, { tags: [''] }, { filename: 'unsafe.pdf' }]) {
    assert.throws(() => f.library.updatePapers([a.id, b.id], patch as Parameters<LibraryService['updatePapers']>[1]));
    assert.deepEqual(f.library.snapshot(), after);
  }
  f.library.trashPaper(b.id); const withTrash = f.library.snapshot();
  assert.throws(() => f.library.updatePapers([a.id, b.id], { starred: false }), /回收站/); assert.deepEqual(f.library.snapshot(), withTrash);
});

test('batch updates roll back earlier writes when a later SQL update fails', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('rollback-a.pdf'), f.pdf('rollback-b.pdf')]); const [a, b] = f.library.snapshot().papers;
  const before = f.library.snapshot(), db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  db.exec("CREATE TRIGGER fail_batch_update BEFORE UPDATE ON papers WHEN OLD.id = '" + b.id + "' BEGIN SELECT RAISE(ABORT, 'forced batch update failure'); END;");
  assert.throws(() => f.library.updatePapers([a.id, b.id], { starred: true }), /forced batch update failure/);
  assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(f.restart().snapshot(), before);
});

test('batch trash and restore retain notes, annotations and text index without changing reading status', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('act-a.pdf'), f.pdf('act-b.pdf')]); const papers = f.library.snapshot().papers;
  for (const p of papers) {
    f.library.saveNote(p.id, 'retained-' + p.id); f.library.addAnnotation(annotation(p.id, 1));
    f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'retained needle' }]);
  }
  const before = f.library.snapshot(), ids = papers.map(p => p.id);
  f.library.actOnPapers(ids, 'trash'); const trash = f.library.snapshot();
  assert.equal(trash.papers.length, 0); assert.equal(trash.trash.length, 2); assert.equal(trash.notes.length, 0); assert.equal(trash.annotations.length, 0);
  assert.deepEqual(f.library.searchFullText('needle'), []);
  for (const entry of trash.trash) { assert.equal(entry.paper.updatedAt, entry.deletedAt); assert.equal(entry.paper.status, 'unread'); }
  assert.throws(() => f.library.actOnPapers(ids, 'trash')); assert.deepEqual(f.library.snapshot(), trash);
  f.library.actOnPapers(ids, 'restore'); const restored = f.library.snapshot();
  assert.equal(restored.trash.length, 0); assert.deepEqual(restored.notes, before.notes); assert.deepEqual(restored.annotations, before.annotations);
  assert.deepEqual(restored.textIndexes, before.textIndexes); assert.equal(f.library.searchFullText('needle').length, 2);
  for (const p of restored.papers) assert.deepEqual(p, { ...papers.find(original => original.id === p.id), updatedAt: p.updatedAt });
  assert.throws(() => f.library.actOnPapers(ids, 'restore')); assert.throws(() => f.library.actOnPapers(ids, 'delete'));
  assert.deepEqual(f.library.snapshot(), restored);
});

test('batch actions reject malformed lists, unknown operations and mixed active/trash states before mutation', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('mixed-a.pdf'), f.pdf('mixed-b.pdf')]); const [a, b] = f.library.snapshot().papers;
  f.library.trashPaper(b.id); const before = f.library.snapshot();
  for (const action of ['trash', 'restore', 'delete'] as const) {
    for (const ids of [[], [a.id, a.id], [a.id, b.id], [b.id, a.id], [b.id, 'missing'], [b.id, '../bad'], Array<string>(2), Array<string>(10001).fill(b.id)]) {
      assert.throws(() => f.library.actOnPapers(ids, action)); assert.deepEqual(f.library.snapshot(), before);
    }
  }
  assert.throws(() => f.library.actOnPapers([a.id], 'erase' as Parameters<LibraryService['actOnPapers']>[1]));
  assert.deepEqual(f.library.snapshot(), before);
});

for (const action of ['trash', 'restore'] as const) test('batch ' + action + ' rolls back earlier transitions on SQL failure', t => {
  const f = fixture(t); f.library.importFiles([f.pdf(action + '-a.pdf'), f.pdf(action + '-b.pdf')]); const [a, b] = f.library.snapshot().papers;
  if (action === 'restore') f.library.actOnPapers([a.id, b.id], 'trash');
  const before = f.library.snapshot(), db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  db.exec("CREATE TRIGGER fail_batch_action BEFORE UPDATE ON papers WHEN OLD.id = '" + b.id + "' BEGIN SELECT RAISE(ABORT, 'forced batch transition failure'); END;");
  assert.throws(() => f.library.actOnPapers([a.id, b.id], action), /forced batch transition failure/);
  assert.deepEqual(f.library.snapshot(), before);
});

test('permanent deletion removes only trash records and preserves original/managed assets in backup and reimport', t => {
  const f = fixture(t), input = f.pdf('delete-record.pdf'); f.library.importFiles([input]); const p = f.library.snapshot().papers[0];
  f.library.saveNote(p.id, 'remove note'); f.library.addAnnotation(annotation(p.id, 1)); f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'remove needle' }]);
  f.library.actOnPapers([p.id], 'trash'); f.library.actOnPapers([p.id], 'delete');
  assert.deepEqual(f.library.snapshot(), { papers: [], collections: [], notes: [], annotations: [], topicNotes: [], trash: [], textIndexes: [] });
  assert.throws(() => f.library.restorePaper(p.id)); assert.ok(existsSync(input));
  assert.deepEqual(readFileSync(join(f.root, 'objects', p.sha256 + '.pdf')), readFileSync(input));
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  for (const table of ['papers', 'notes', 'annotations', 'text_indexes', 'text_pages']) assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ' + table).get()?.count, 0);
  const backup = join(f.temp, 'deleted-backup'); f.library.backup(backup); const data = manifest(backup);
  assert.equal(data.papers.length, 0); assert.equal(data.objects.length, 1); assert.equal(data.objects[0].sha256, p.sha256);
  f.library.restore(backup); assert.equal(f.library.snapshot().papers.length, 0);
  const report = f.library.importFiles([input], {}); assert.equal(report.imported, 1); assert.equal(report.duplicates, 0); assert.equal(report.paperIds?.length, 1);
  assert.notEqual(report.paperIds?.[0], p.id); assert.equal(readdirSync(join(f.root, 'objects')).length, 1);
});

test('permanent batch delete SQL failure restores all earlier records and dependent rows', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('delete-a.pdf'), f.pdf('delete-b.pdf')]); const [a, b] = f.library.snapshot().papers;
  for (const p of [a, b]) { f.library.saveNote(p.id, 'safe'); f.library.addAnnotation(annotation(p.id, 1)); f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'safe needle' }]); }
  f.library.actOnPapers([a.id, b.id], 'trash'); const before = f.library.snapshot();
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  db.exec("CREATE TRIGGER fail_batch_delete BEFORE DELETE ON papers WHEN OLD.id = '" + b.id + "' BEGIN SELECT RAISE(ABORT, 'forced batch delete failure'); END;");
  assert.throws(() => f.library.actOnPapers([a.id, b.id], 'delete'), /forced batch delete failure/); assert.deepEqual(f.library.snapshot(), before);
  for (const table of ['papers', 'notes', 'annotations', 'text_indexes', 'text_pages']) assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ' + table).get()?.count, 2);
  f.library.actOnPapers([a.id, b.id], 'restore'); assert.equal(f.library.snapshot().notes.length, 2); assert.equal(f.library.snapshot().annotations.length, 2); assert.equal(f.library.searchFullText('needle').length, 2);
});


test('collection rename preserves identity and rejects duplicate, missing and invalid names', t => {
  const f = fixture(t), collection = f.library.createCollection('旧名'), other = f.library.createCollection('另一专题');
  f.library.importFiles([f.pdf('rename.pdf')], { collectionId: collection.id });
  const topic = f.library.saveTopicNote(collection.id, '专题笔记', '内容');
  f.library.renameCollection(collection.id, '  新名  '); const after = f.library.snapshot();
  assert.deepEqual(after.collections.find(c => c.id === collection.id), { id: collection.id, name: '新名' });
  assert.equal(after.papers[0].collectionId, collection.id); assert.deepEqual(after.topicNotes, [topic]);
  f.library.renameCollection(collection.id, '新名'); assert.deepEqual(f.library.snapshot(), after);
  for (const name of [other.name, '  ' + other.name + '  ', '', ' '.repeat(121), 'x'.repeat(121), 'bad\0name']) {
    assert.throws(() => f.library.renameCollection(collection.id, name)); assert.deepEqual(f.library.snapshot(), after);
  }
  assert.throws(() => f.library.renameCollection('missing', '有效名称')); assert.throws(() => f.library.renameCollection('../bad', '有效名称'));
  assert.deepEqual(f.restart().snapshot(), after);
});

test('deleting a collection detaches active and trash papers and deletes only its topic notes', t => {
  const f = fixture(t), removed = f.library.createCollection('删除专题'), retained = f.library.createCollection('保留专题');
  f.library.importFiles([f.pdf('detach-a.pdf'), f.pdf('detach-b.pdf')], { collectionId: removed.id });
  f.library.importFiles([f.pdf('detach-other.pdf')], { collectionId: retained.id });
  const [a, b] = f.library.snapshot().papers.filter(p => p.collectionId === removed.id);
  for (const p of [a, b]) { f.library.saveNote(p.id, '文献笔记'); f.library.addAnnotation(annotation(p.id, 1)); f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'retained needle' }]); }
  f.library.saveTopicNote(removed.id, '要删除的专题笔记', '删除'); const topic = f.library.saveTopicNote(retained.id, '保留的专题笔记', '保留');
  f.library.trashPaper(b.id); const before = f.library.snapshot();
  f.library.deleteCollection(removed.id); const after = f.library.snapshot();
  assert.deepEqual(after.collections, [retained]); assert.deepEqual(after.topicNotes, [topic]);
  assert.deepEqual(after.notes, before.notes); assert.deepEqual(after.annotations, before.annotations); assert.deepEqual(after.textIndexes, before.textIndexes);
  const nextActive = after.papers.find(p => p.id === a.id)!;
  assert.deepEqual(nextActive, { ...before.papers.find(p => p.id === a.id), collectionId: null, updatedAt: nextActive.updatedAt });
  assert.deepEqual(after.trash[0], { paper: { ...before.trash[0].paper, collectionId: null, updatedAt: after.trash[0].paper.updatedAt }, deletedAt: before.trash[0].deletedAt });
  assert.deepEqual(after.papers.find(p => p.collectionId === retained.id), before.papers.find(p => p.collectionId === retained.id));
  assert.throws(() => f.library.deleteCollection(removed.id)); assert.throws(() => f.library.deleteCollection('../bad')); assert.deepEqual(f.library.snapshot(), after);
  const service = f.restart(); assert.deepEqual(service.snapshot(), after); service.restorePaper(b.id);
  assert.equal(service.snapshot().papers.find(p => p.id === b.id)?.collectionId, null);
  assert.equal(service.snapshot().notes.length, 2); assert.equal(service.snapshot().annotations.length, 2); assert.equal(service.searchFullText('needle').length, 2);
  const backup = join(f.temp, 'detached-backup'); service.backup(backup); const data = manifest(backup);
  assert.equal(data.papers.length, 3); assert.equal(data.objects.length, 3); assert.deepEqual(data.collections, [retained]); assert.deepEqual(data.topicNotes, [topic]);
  service.restore(backup); assert.equal(service.snapshot().papers.length, 3); assert.ok(service.snapshot().papers.filter(p => p.id === a.id || p.id === b.id).every(p => p.collectionId === null));
});

for (const failingTable of ['papers', 'topic_notes', 'collections']) test('collection deletion rolls back detach and topic deletion on ' + failingTable + ' SQL failure', t => {
  const f = fixture(t), collection = f.library.createCollection('原子专题');
  f.library.importFiles([f.pdf('collection-a.pdf'), f.pdf('collection-b.pdf')], { collectionId: collection.id }); const [a, b] = f.library.snapshot().papers;
  f.library.saveTopicNote(collection.id, '保留标题', '保留正文'); f.library.saveNote(a.id, '保留笔记'); f.library.addAnnotation(annotation(a.id, 1));
  f.library.trashPaper(b.id); const before = f.library.snapshot(), db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  const operation = failingTable === 'papers' ? 'UPDATE' : 'DELETE', predicate = failingTable === 'papers' ? " WHEN OLD.id = '" + b.id + "'" : '';
  db.exec('CREATE TRIGGER fail_collection BEFORE ' + operation + ' ON ' + failingTable + predicate + " BEGIN SELECT RAISE(ABORT, 'forced collection failure'); END;");
  assert.throws(() => f.library.deleteCollection(collection.id), /forced collection failure/); assert.deepEqual(f.library.snapshot(), before);
  assert.deepEqual(f.restart().snapshot(), before);
});

test('import options associate only newly imported papers and report only committed new identities', t => {
  const f = fixture(t), collection = f.library.createCollection('导入专题'); const existing = f.pdf('existing.pdf');
  assert.deepEqual(f.library.importFiles([existing]), { imported: 1, duplicates: 0, errors: [] }); const original = f.library.snapshot().papers[0];
  const source = f.pdf('new.pdf'), duplicate = f.pdf('new-copy.pdf', 'new.pdf'); const bad = join(f.temp, 'bad.txt'); writeFileSync(bad, 'not a pdf');
  const report = f.library.importFiles([existing, source, duplicate, bad], { collectionId: collection.id, online: false });
  assert.equal(report.imported, 1); assert.equal(report.duplicates, 2); assert.equal(report.errors.length, 1); assert.equal(report.paperIds?.length, 1);
  const next = f.library.snapshot().papers.find(p => p.id === report.paperIds?.[0])!; assert.equal(next.collectionId, collection.id);
  assert.deepEqual(f.library.snapshot().papers.find(p => p.id === original.id), original);
  f.library.trashPaper(next.id); assert.deepEqual(f.library.importFiles([source], { collectionId: null, online: true }), { imported: 0, duplicates: 1, errors: [], paperIds: [] });
  assert.equal(f.library.snapshot().trash[0].paper.collectionId, collection.id);
  const before = f.library.snapshot(), count = readdirSync(join(f.root, 'objects')).length;
  for (const options of [{ collectionId: 'missing' }, { collectionId: '../bad' }, { collectionId: undefined }, { online: 'yes' }, { online: undefined }, { unexpected: true }, null, []]) {
    assert.throws(() => f.library.importFiles([f.pdf('invalid-option.pdf')], options as Parameters<LibraryService['importFiles']>[1]));
    assert.deepEqual(f.library.snapshot(), before); assert.equal(readdirSync(join(f.root, 'objects')).length, count);
  }
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  db.exec("CREATE TRIGGER fail_import BEFORE INSERT ON papers BEGIN SELECT RAISE(ABORT, 'forced import failure'); END;");
  const failed = f.library.importFiles([f.pdf('failed-import.pdf')], { collectionId: collection.id });
  assert.equal(failed.imported, 0); assert.equal(failed.errors.length, 1); assert.deepEqual(failed.paperIds, []); assert.deepEqual(f.library.snapshot(), before);
});

test('import metadata persists page count and bibliographic fields while retaining reading state, identity and attachments', t => {
  const f = fixture(t), collection = f.library.createCollection('元数据专题'); f.library.importFiles([f.pdf('metadata.pdf')], { collectionId: collection.id });
  const p = f.library.snapshot().papers[0]; f.library.updatePaper(p.id, { starred: true, tags: ['保留标签'], status: 'read' });
  f.library.saveNote(p.id, '保留笔记'); f.library.addAnnotation(annotation(p.id, 1)); f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'same count needle' }]);
  const before = f.library.snapshot(), metadata = { title: '正式标题', authors: '作者甲; 作者乙', year: 2024, venue: '期刊', doi: '10.1/existing-validator' };
  f.library.applyImportMetadata(p.id, metadata, 1); const after = f.library.snapshot();
  assert.deepEqual(after.papers[0], { ...before.papers[0], ...metadata, title: before.papers[0].title, bibliographicTitle: metadata.title, titleSource: 'pdf', pageCount: 1, updatedAt: after.papers[0].updatedAt });
  assert.deepEqual(after.notes, before.notes); assert.deepEqual(after.annotations, before.annotations); assert.deepEqual(after.textIndexes, before.textIndexes);
  f.library.applyImportMetadata(p.id, { ...metadata, year: null, doi: '' }, 2); const changed = f.library.snapshot();
  assert.equal(changed.papers[0].pageCount, 2); assert.equal(changed.papers[0].lastPage, 1); assert.equal(changed.papers[0].status, 'read');
  assert.deepEqual(changed.textIndexes, []); assert.deepEqual(f.library.searchFullText('needle'), []); assert.deepEqual(f.restart().snapshot(), changed);
});

test('invalid import metadata, page count and position/annotation conflicts leave records and fulltext untouched', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('metadata-invalid.pdf')]); const p = f.library.snapshot().papers[0];
  f.library.savePosition(p.id, 2, 3); f.library.addAnnotation(annotation(p.id, 3));
  f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'safe needle' }, { page: 2, text: '' }, { page: 3, text: '' }]);
  const before = f.library.snapshot(), metadata = { title: '正式标题', authors: '', year: null, venue: '', doi: '' };
  for (const data of [{ ...metadata, title: 'x'.repeat(10001) }, { ...metadata, authors: 'x'.repeat(10001) }, { ...metadata, year: 0 }, { ...metadata, year: 2024.5 }, { ...metadata, venue: 'x'.repeat(10001) }, { ...metadata, doi: 'x'.repeat(1001) }, { ...metadata, title: '\0' }, { ...metadata, starred: true }, { title: 'only title' }, null, []]) {
    assert.throws(() => f.library.applyImportMetadata(p.id, data as Parameters<LibraryService['applyImportMetadata']>[1], 3)); assert.deepEqual(f.library.snapshot(), before);
  }
  for (const pages of [0, -1, 1.5, 1000001, NaN, 1, 2]) {
    assert.throws(() => f.library.applyImportMetadata(p.id, metadata, pages)); assert.deepEqual(f.library.snapshot(), before);
  }
  assert.throws(() => f.library.applyImportMetadata('missing', metadata, 3)); assert.throws(() => f.library.applyImportMetadata('../bad', metadata, 3));
  assert.deepEqual(f.library.snapshot(), before); assert.equal(f.library.searchFullText('needle').length, 1);
  f.library.trashPaper(p.id); const trash = f.library.snapshot(); assert.throws(() => f.library.applyImportMetadata(p.id, metadata, 3), /回收站/); assert.deepEqual(f.library.snapshot(), trash);
});

test('metadata write and derived-index invalidation are one SQL transaction', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('metadata-atomic.pdf')]); const p = f.library.snapshot().papers[0];
  f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'retained needle' }]); const before = f.library.snapshot();
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  db.exec("CREATE TRIGGER fail_metadata_index BEFORE DELETE ON text_indexes BEGIN SELECT RAISE(ABORT, 'forced index invalidation failure'); END;");
  assert.throws(() => f.library.applyImportMetadata(p.id, { title: 'new title', authors: '', year: null, venue: '', doi: '' }, 2), /forced index invalidation failure/);
  assert.deepEqual(f.library.snapshot(), before); assert.equal(f.library.searchFullText('needle').length, 1);
});

test('selected BibTeX/RIS/Markdown exports include only selected active papers and their related notes/topics', t => {
  const f = fixture(t), selectedCollection = f.library.createCollection('Selected Topic'), omittedCollection = f.library.createCollection('Omitted Topic');
  f.library.importFiles([f.pdf('selected.pdf')], { collectionId: selectedCollection.id }); f.library.importFiles([f.pdf('omitted.pdf')], { collectionId: omittedCollection.id });
  const selected = f.library.snapshot().papers.find(p => p.collectionId === selectedCollection.id)!, omitted = f.library.snapshot().papers.find(p => p.collectionId === omittedCollection.id)!;
  f.library.updatePaper(selected.id, { title: 'SELECTED', bibliographicTitle: 'SELECTED', authors: 'Selected Author' }); f.library.updatePaper(omitted.id, { title: 'OMITTED', bibliographicTitle: 'OMITTED', authors: 'Omitted Author' });
  f.library.saveNote(selected.id, 'SELECTED_NOTE'); f.library.saveNote(omitted.id, 'OMITTED_NOTE'); f.library.addAnnotation({ ...annotation(selected.id, 1), quote: 'SELECTED_QUOTE' }); f.library.addAnnotation({ ...annotation(omitted.id, 1), quote: 'OMITTED_QUOTE' });
  f.library.saveTopicNote(selectedCollection.id, 'SELECTED_TOPIC_NOTE', 'SELECTED_TOPIC_BODY'); f.library.saveTopicNote(omittedCollection.id, 'OMITTED_TOPIC_NOTE', 'OMITTED_TOPIC_BODY');
  for (const format of ['bibtex', 'ris', 'markdown'] as const) {
    const exported = f.library.exportText(format, [selected.id]); assert.ok(exported.includes('SELECTED')); assert.ok(!exported.includes('OMITTED')); assert.ok(!exported.includes(f.temp));
    assert.ok(f.library.exportText(format).includes('OMITTED'));
  }
  const markdown = f.library.exportText('markdown', [selected.id]);
  for (const value of ['SELECTED_NOTE', 'SELECTED_QUOTE', 'SELECTED_TOPIC_NOTE', 'SELECTED_TOPIC_BODY', 'Selected Topic']) assert.ok(markdown.includes(value.replace(/_/g, '\\_')));
  const before = f.library.snapshot();
  for (const ids of [[], [selected.id, selected.id], [selected.id, 'missing'], ['../bad'], Array<string>(1), Array<string>(10001).fill(selected.id)]) assert.throws(() => f.library.exportText('markdown', ids));
  assert.deepEqual(f.library.snapshot(), before); f.library.trashPaper(omitted.id);
  assert.throws(() => f.library.exportText('markdown', [selected.id, omitted.id])); assert.ok(!f.library.exportText('markdown').includes('OMITTED\\_QUOTE'));
});


test('successful permanent batch deletion leaves unrelated active and trash papers with their dependent records', t => {
  const f = fixture(t); f.library.importFiles(['delete-first.pdf', 'delete-second.pdf', 'keep-active.pdf', 'keep-trash.pdf'].map(name => f.pdf(name)));
  const [a, b, active, trash] = f.library.snapshot().papers;
  for (const p of [a, b, active, trash]) { f.library.saveNote(p.id, p.id); f.library.addAnnotation(annotation(p.id, 1)); f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'retained needle' }]); }
  f.library.actOnPapers([a.id, b.id, trash.id], 'trash'); const before = f.library.snapshot(); f.library.actOnPapers([a.id, b.id], 'delete');
  const after = f.library.snapshot(); assert.deepEqual(after.papers, before.papers); assert.deepEqual(after.notes, before.notes); assert.deepEqual(after.annotations, before.annotations); assert.deepEqual(after.textIndexes, before.textIndexes);
  assert.deepEqual(after.trash, before.trash.filter(entry => entry.paper.id === trash.id));
  const backup = join(f.temp, 'bulk-deleted-backup'); f.library.backup(backup); const data = manifest(backup);
  assert.equal(data.objects.length, 4); assert.equal(data.papers.length, 2); assert.equal(data.notes.length, 2); assert.equal(data.annotations.length, 2);
  f.library.restorePaper(trash.id); assert.equal(f.library.snapshot().notes.length, 2); assert.equal(f.library.snapshot().annotations.length, 2); assert.equal(f.library.searchFullText('needle').length, 2);
});

test('rename SQL failure leaves topic identity, attached papers and notes untouched', t => {
  const f = fixture(t), collection = f.library.createCollection('原始名称'); f.library.importFiles([f.pdf('rename-atomic.pdf')], { collectionId: collection.id });
  f.library.saveTopicNote(collection.id, '原始专题标题', '原始专题正文'); const before = f.library.snapshot();
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); f.cleanup(() => db.close());
  db.exec("CREATE TRIGGER fail_rename BEFORE UPDATE ON collections BEGIN SELECT RAISE(ABORT, 'forced rename failure'); END;");
  assert.throws(() => f.library.renameCollection(collection.id, '新名称'), /forced rename failure/); assert.deepEqual(f.library.snapshot(), before);
});

test('core entry points reject the same illegal identifiers as IPC', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('api-ids.pdf')]); const p = f.library.snapshot().papers[0], before = f.library.snapshot();
  for (const invalid of invalidIdentifiers) {
    assert.throws(() => f.library.updatePaper(invalid, { title: 'bad' }), /ID 不合法/);
    assert.throws(() => f.library.updatePaper(p.id, { collectionId: invalid }), /ID 不合法/);
    assert.throws(() => f.library.readPdf(invalid), /ID 不合法/);
    assert.throws(() => f.library.saveNote(p.id, 'bad', invalid), /ID 不合法/);
    assert.throws(() => f.library.deleteNote(invalid), /ID 不合法/);
    assert.throws(() => f.library.addAnnotation(annotation(invalid)), /ID 不合法/);
    assert.throws(() => f.library.deleteAnnotation(invalid), /ID 不合法/);
    assert.throws(() => f.library.restorePaper(invalid), /ID 不合法/);
    assert.throws(() => f.library.trashPaper(invalid), /ID 不合法/);
    assert.throws(() => f.library.updatePapers([p.id, invalid], { starred: true }), /ID 不合法/);
    assert.throws(() => f.library.actOnPapers([p.id, invalid], 'trash'), /ID 不合法/);
    assert.throws(() => f.library.renameCollection(invalid, '有效名称'), /ID 不合法/);
    assert.throws(() => f.library.deleteCollection(invalid), /ID 不合法/);
    assert.throws(() => f.library.applyImportMetadata(invalid, { title: '有效名称', authors: '', year: null, venue: '', doi: '' }, 1), /ID 不合法/);
    assert.throws(() => f.library.exportText('markdown', [p.id, invalid]), /ID 不合法/);
    assert.throws(() => f.library.saveTopicNote(invalid, 'bad', ''), /ID 不合法/);
    assert.throws(() => f.library.deleteTopicNote(invalid), /ID 不合法/);
    assert.throws(() => f.library.replaceTextIndex(invalid, p.sha256, [{ page: 1, text: '' }]), /ID 不合法/);
  }
  assert.deepEqual(f.library.snapshot(), before);
});

