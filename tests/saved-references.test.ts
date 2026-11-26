import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { LibraryService } from '../src/main/library/library';
import type { AcademicSearchResult, SavedReference } from '../src/shared/academic-search';

function result(suffix = 'one'): AcademicSearchResult {
  return { id: '10.1234/' + suffix, source: 'crossref',
    metadata: { title: 'Saved study ' + suffix, authors: 'Alice; Bob', year: 2025, venue: 'Journal', doi: '10.1234/' + suffix, titleSource: 'crossref',
      bibliography: { type: 'article-journal', authors: [{ literal: 'Alice' }, { literal: 'Bob' }], volume: '', issue: '', pages: '', publisher: '', url: 'https://doi.org/10.1234/' + suffix, version: 'published', source: 'crossref' } },
    abstract: 'A study without an imported PDF.', url: 'https://doi.org/10.1234/' + suffix, retrievedAt: '2026-01-02T03:04:05.000Z' };
}
function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'qidu-references-test-')), root = join(temp, 'library');
  let service = new LibraryService(root);
  t.after(() => { service.close(); rmSync(temp, { recursive: true, force: true }); });
  return { temp, root, get library() { return service; }, restart() { service.close(); service = new LibraryService(root); return service; },
    pdf(name: string) { const path = join(temp, name + '.pdf'); writeFileSync(path, '%PDF-1.7\n' + name + '\n%%EOF\n'); return path; } };
}
interface Manifest extends Record<string, unknown> { schemaVersion: number; savedReferences: SavedReference[] }
function manifest(path: string): Manifest { return JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')) as Manifest; }
function changeManifest(path: string, mutate: (value: Manifest) => void): void {
  const data = manifest(path); mutate(data); writeFileSync(join(path, 'manifest.json'), JSON.stringify(data));
}

test('saved references persist independently, keep first result on duplicate save, and remove idempotently', t => {
  const f = fixture(t), empty = f.library.snapshot(), input = result();
  const first = f.library.saveReference(input), second = f.library.saveReference(result('two'));
  assert.deepEqual(first.result, input); assert.ok(first.id); assert.equal(new Date(first.savedAt).toISOString(), first.savedAt);
  assert.equal(Object.hasOwn(first, 'sha256'), false); assert.equal(Object.hasOwn(first.result, 'sha256'), false);
  const changed = { ...input, abstract: 'Updated upstream abstract', retrievedAt: '2026-01-03T03:04:05.000Z' };
  assert.deepEqual(f.library.saveReference(changed), first);
  input.metadata.title = 'Caller mutation'; first.result.metadata.title = 'Returned value mutation';
  const saved = f.library.savedReferences(); assert.equal(saved[0].result.metadata.title, 'Saved study one');
  assert.deepEqual(f.library.snapshot(), empty); assert.deepEqual(readdirSync(join(f.root, 'objects')), []);
  assert.deepEqual(f.restart().savedReferences(), saved);
  assert.deepEqual(f.library.saveReference(changed), saved[0]);
  f.library.removeReference(saved[0].id); f.library.removeReference(saved[0].id); f.library.removeReference('missing');
  assert.deepEqual(f.restart().savedReferences(), [second]);
  assert.throws(() => f.library.removeReference('../outside')); assert.deepEqual(f.library.savedReferences(), [second]);
});

test('invalid search results cannot be saved or replace the first saved result', t => {
  const f = fixture(t), saved = f.library.saveReference(result());
  for (const invalid of [{ ...result(), source: 'unknown' }, { ...result(), url: 'file:///private.pdf' }, { ...result(), metadata: { ...result().metadata, year: -1 } }, { ...result(), sha256: '0'.repeat(64) }]) {
    assert.throws(() => f.library.saveReference(invalid as AcademicSearchResult));
    assert.deepEqual(f.library.savedReferences(), [saved]);
  }
});

test('schema4 backup replaces references and paper records together and includes recovery references', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('old')]); const old = f.library.snapshot();
  const saved = f.library.saveReference(result()), backup = join(f.temp, 'backup'); f.library.backup(backup);
  assert.equal(manifest(backup).schemaVersion, 5); assert.deepEqual(manifest(backup).savedReferences, [saved]);
  f.library.removeReference(saved.id); const current = f.library.saveReference(result('current')); f.library.importFiles([f.pdf('current')]);
  f.library.restore(backup); assert.deepEqual(f.library.snapshot(), old); assert.deepEqual(f.library.savedReferences(), [saved]);
  const recovery = join(f.root, 'backups', readdirSync(join(f.root, 'backups'))[0]); assert.deepEqual(manifest(recovery).savedReferences, [current]);
  assert.deepEqual(f.restart().savedReferences(), [saved]);
});

for (const version of [2, 3]) test('schema' + version + ' backup restores as schema4 with empty saved references', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('legacy')]); const old = f.library.snapshot();
  const backup = join(f.temp, 'backup'); f.library.backup(backup);
  changeManifest(backup, data => { data.schemaVersion = version; Reflect.deleteProperty(data, 'savedReferences'); if (version === 2) { delete data.topicNotes; delete data.legacySources; } });
  f.library.saveReference(result()); f.library.createCollection('new'); f.library.restore(backup);
  assert.deepEqual(f.library.savedReferences(), []); assert.deepEqual(f.library.snapshot(), old);
  assert.deepEqual(f.restart().savedReferences(), []);
  const upgraded = join(f.temp, 'upgraded'); f.library.backup(upgraded);
  assert.equal(manifest(upgraded).schemaVersion, 5); assert.deepEqual(manifest(upgraded).savedReferences, []);
});

test('schema3 database migrates to a strict schema4 table without changing existing records', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('legacy-db')]); const before = f.library.snapshot(); f.library.close();
  const db = new DatabaseSync(join(f.root, 'library.sqlite')); db.exec('DROP TABLE saved_references; PRAGMA user_version = 3;'); db.close();
  assert.deepEqual(f.restart().snapshot(), before); assert.deepEqual(f.library.savedReferences(), []);
  const check = new DatabaseSync(join(f.root, 'library.sqlite'));
  try {
    assert.equal(check.prepare('PRAGMA user_version').get()?.user_version, 5);
    assert.equal(check.prepare("SELECT strict FROM pragma_table_list WHERE name = 'saved_references'").get()?.strict, 1);
    assert.throws(() => check.prepare('INSERT INTO saved_references (id, result_id, payload) VALUES (?, ?, ?)').run('invalid', 'result', '{'));
  } finally { check.close(); }
  const saved = f.library.saveReference(result()); assert.deepEqual(f.restart().savedReferences(), [saved]);
});

test('schema4 migration failure leaves schema3 version and original records intact', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('migration-failure')]); const before = f.library.snapshot(); f.library.close();
  const db = new DatabaseSync(join(f.root, 'library.sqlite'));
  db.exec('DROP TABLE saved_references; CREATE VIEW saved_references AS SELECT id FROM papers; PRAGMA user_version = 3;'); db.close();
  assert.throws(() => new LibraryService(f.root), /saved_references/);
  const check = new DatabaseSync(join(f.root, 'library.sqlite'));
  try { assert.equal(check.prepare('PRAGMA user_version').get()?.user_version, 3); check.exec('DROP VIEW saved_references;'); } finally { check.close(); }
  assert.deepEqual(f.restart().snapshot(), before); assert.deepEqual(f.library.savedReferences(), []);
});

const malformed: [string, (value: Manifest) => void][] = [
  ['missing references', value => { Reflect.deleteProperty(value, 'savedReferences'); }],
  ['non-array references', value => { Object.assign(value, { savedReferences: {} }); }],
  ['unknown reference field', value => { Object.assign(value.savedReferences[0], { sha256: '0'.repeat(64) }); }],
  ['invalid reference id', value => { value.savedReferences[0].id = '../bad'; }],
  ['invalid saved timestamp', value => { value.savedReferences[0].savedAt = 'yesterday'; }],
  ['unknown result field', value => { Object.assign(value.savedReferences[0].result, { path: '/private' }); }],
  ['invalid result url', value => { value.savedReferences[0].result.url = 'javascript:alert(1)'; }],
  ['invalid result metadata', value => { value.savedReferences[0].result.metadata.title = ''; }],
  ['invalid result id', value => { value.savedReferences[0].result.id = 'mismatched-result'; }],
  ['duplicate reference id', value => { value.savedReferences.push({ ...value.savedReferences[0], result: result('other') }); }],
  ['duplicate result id', value => { value.savedReferences.push({ ...value.savedReferences[0], id: '00000000-0000-4000-8000-000000000001' }); }],
];
for (const [name, mutate] of malformed) test('invalid backup ' + name + ' is rejected before modifying live storage or making recovery backup', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('safe')]); const before = f.library.snapshot(), saved = f.library.saveReference(result());
  const backup = join(f.temp, 'bad'); f.library.backup(backup); changeManifest(backup, mutate);
  const pdf = join(f.root, 'objects', before.papers[0].sha256 + '.pdf'), bytes = readFileSync(pdf);
  assert.throws(() => f.library.restore(backup));
  assert.deepEqual(f.library.savedReferences(), [saved]); assert.deepEqual(f.library.snapshot(), before);
  assert.equal(existsSync(join(f.root, 'backups')), false); assert.deepEqual(readFileSync(pdf), bytes);
  assert.deepEqual(f.restart().savedReferences(), [saved]); assert.deepEqual(f.library.snapshot(), before);
});

test('reference validation runs before checking PDF relationships', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('safe')]); f.library.saveReference(result());
  const backup = join(f.temp, 'bad'); f.library.backup(backup);
  changeManifest(backup, data => { data.savedReferences[0].savedAt = 'invalid'; data.objects = []; });
  assert.throws(() => f.library.restore(backup), /已保存文献/); assert.equal(existsSync(join(f.root, 'backups')), false);
});

test('reference insertion failure rolls back references, paper records and newly staged PDF files', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('current')]); const before = f.library.snapshot(), current = f.library.saveReference(result('current'));
  const incoming = new LibraryService(join(f.temp, 'incoming')), backup = join(f.temp, 'backup');
  try { incoming.importFiles([f.pdf('incoming')]); incoming.saveReference(result('incoming')); incoming.backup(backup); } finally { incoming.close(); }
  const db = new DatabaseSync(join(f.root, 'library.sqlite'));
  try {
    db.exec("CREATE TRIGGER fail_reference BEFORE INSERT ON saved_references BEGIN SELECT RAISE(ABORT, 'forced reference failure'); END;");
    assert.throws(() => f.library.restore(backup), /forced reference failure/);
  } finally { db.close(); }
  assert.deepEqual(f.library.savedReferences(), [current]); assert.deepEqual(f.library.snapshot(), before);
  assert.equal(readdirSync(join(f.root, 'objects')).length, 1); assert.equal(readdirSync(join(f.root, 'backups')).length, 1);
});

test('failure after inserting incoming references rolls them back with all other tables', t => {
  const f = fixture(t), current = f.library.saveReference(result('current'));
  const incoming = new LibraryService(join(f.temp, 'incoming')), backup = join(f.temp, 'backup');
  try { incoming.createCollection('incoming'); incoming.saveReference(result('incoming')); incoming.backup(backup); } finally { incoming.close(); }
  const db = new DatabaseSync(join(f.root, 'library.sqlite'));
  try {
    db.exec("CREATE TRIGGER fail_collection BEFORE INSERT ON collections BEGIN SELECT RAISE(ABORT, 'forced collection failure'); END;");
    assert.throws(() => f.library.restore(backup), /forced collection failure/);
  } finally { db.close(); }
  assert.deepEqual(f.library.savedReferences(), [current]); assert.deepEqual(f.library.snapshot().collections, []);
});
