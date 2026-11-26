import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { LibraryService } from '../src/main/library/library';
import type { BibliographicDetails, BibliographicMetadata, MetadataStatus, Paper, PaperPatch, TitleSource } from '../src/shared/contracts';

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'qidu-automatic-test-')), root = join(temp, 'library');
  let library = new LibraryService(root);
  const extra: LibraryService[] = [];
  t.after(() => { library.close(); for (const service of extra) service.close(); rmSync(temp, { recursive: true, force: true }); });
  const pdf = (name: string): string => { const path = join(temp, name); writeFileSync(path, '%PDF-1.7\n' + name + '\n%%EOF\n'); return path; };
  const restart = (): LibraryService => { library.close(); library = new LibraryService(root); return library; };
  const restored = (): LibraryService => { const service = new LibraryService(join(temp, 'restore-' + extra.length)); extra.push(service); return service; };
  return { temp, root, library, pdf, restart, restored };
}
function only(service: LibraryService): Paper { return service.snapshot().papers[0]; }
function details(): BibliographicDetails {
  return { type: 'paper-conference', authors: [{ given: 'Ada', family: 'Lovelace' }], volume: '119', issue: '', pages: '1–9', publisher: 'PMLR',
    url: 'https://proceedings.mlr.press/v119/example20a.html', version: 'published', source: 'pmlr',
    sourceUrl: 'https://proceedings.mlr.press/v119/example20a.html', retrievedAt: '2026-11-16T00:00:00.000Z' };
}
function metadata(patch: Partial<BibliographicMetadata> = {}): BibliographicMetadata {
  return { title: 'Verified formal title', authors: 'Ada Lovelace', year: 2020, venue: 'ICML', doi: '10.1234/example', titleSource: 'pmlr', bibliography: details(), ...patch };
}
function annotation(paperId: string, page = 1) {
  return { paperId, page, kind: 'highlight' as const, quote: 'evidence', comment: '', color: 'green' as const, rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.02 }] };
}
interface Manifest { schemaVersion: number; papers: { paper: Paper; deletedAt: string | null }[]; topicNotes?: unknown[]; legacySources?: unknown[] }
function changeBackup(path: string, mutate: (value: Manifest) => void): void {
  const file = join(path, 'manifest.json'), value = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
  mutate(value); writeFileSync(file, JSON.stringify(value));
}
function makeLegacy(root: string, paper: Paper, source: TitleSource | undefined): Paper {
  const legacy = { ...paper };
  delete legacy.bibliographicTitle; delete legacy.metadataStatus;
  if (source === undefined) delete legacy.titleSource; else legacy.titleSource = source;
  const db = new DatabaseSync(join(root, 'library.sqlite'));
  try { db.prepare('UPDATE papers SET payload = ? WHERE id = ?').run(JSON.stringify(legacy), paper.id); } finally { db.close(); }
  return legacy;
}

test('new imports keep personal filename and explicitly unknown formal title, including citation exports', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('My personal shorthand.pdf')]); const p = only(f.library);
  assert.equal(p.title, 'My personal shorthand'); assert.equal(p.bibliographicTitle, ''); assert.equal(p.titleSource, 'filename');
  assert.equal(p.metadataStatus, undefined);
  for (const format of ['bibtex', 'ris'] as const) assert.ok(!f.library.exportText(format).includes(p.title));
  assert.ok(f.library.exportText('markdown').includes(p.title)); assert.deepEqual(only(f.restart()), p);
});

test('automatic and compatibility metadata preserve names and management fields while updating formal citations', t => {
  const f = fixture(t), collection = f.library.createCollection('Reading');
  const path = f.pdf('personal.pdf'); f.library.importFiles([path], { collectionId: collection.id }); const original = only(f.library);
  f.library.updatePaper(original.id, { title: 'My annotated reading name', tags: ['keep'], starred: true, status: 'read' });
  const note = f.library.saveNote(original.id, 'Personal notes'), mark = f.library.addAnnotation(annotation(original.id));
  f.library.savePosition(original.id, 8, 10);
  f.library.replaceTextIndex(original.id, original.sha256, Array.from({ length: 10 }, (_, i) => ({ page: i + 1, text: 'old needle' })));
  f.library.setMetadataStatus(original.id, { state: 'processing' }); const before = only(f.library);
  f.library.applyAutomaticMetadata(original.id, metadata(), 5); const after = only(f.library);
  assert.deepEqual(after, { ...before, bibliographicTitle: 'Verified formal title', authors: 'Ada Lovelace', year: 2020, venue: 'ICML', doi: '10.1234/example',
    titleSource: 'pmlr', bibliography: details(), pageCount: 5, lastPage: 5, updatedAt: after.updatedAt });
  assert.deepEqual(f.library.snapshot().notes, [note]); assert.deepEqual(f.library.snapshot().annotations, [mark]); assert.deepEqual(f.library.snapshot().textIndexes, []);
  for (const format of ['bibtex', 'ris'] as const) { const exported = f.library.exportText(format); assert.ok(exported.includes('Verified formal title')); assert.ok(!exported.includes(before.title)); }
  assert.deepEqual(f.library.readPdf(after.id), new Uint8Array(readFileSync(path)));
  f.library.applyImportMetadata(after.id, { title: 'Local title', authors: '', year: null, venue: '', doi: '' }, 5);
  const compatible = only(f.library); assert.equal(compatible.title, before.title); assert.equal(compatible.bibliographicTitle, 'Local title'); assert.equal(compatible.titleSource, 'pdf');
  assert.deepEqual(compatible.bibliography?.authors, []); assert.deepEqual(only(f.restart()), compatible);
});

test('formal corrections default to manual provenance while personal renames leave citation provenance intact', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('rename.pdf')]); const p = only(f.library); f.library.applyAutomaticMetadata(p.id, metadata(), 2);
  f.library.updatePaper(p.id, { title: 'My nickname' }); assert.equal(only(f.library).titleSource, 'pmlr'); assert.equal(only(f.library).bibliographicTitle, metadata().title);
  f.library.updatePaper(p.id, { bibliographicTitle: 'Corrected formal title' }); assert.equal(only(f.library).titleSource, 'manual'); assert.equal(only(f.library).title, 'My nickname');
  f.library.updatePaper(p.id, { bibliographicTitle: '', title: 'Still personal' }); assert.equal(only(f.library).bibliographicTitle, '');
  for (const format of ['bibtex', 'ris'] as const) assert.ok(!f.library.exportText(format).includes('Still personal'));
  f.library.updatePaper(p.id, { bibliographicTitle: 'Trusted formal', titleSource: 'crossref' });
  f.library.updatePaper(p.id, { bibliographicTitle: 'Trusted formal', starred: true }); assert.equal(only(f.library).titleSource, 'crossref');
});

for (const patch of [{ authors: 'New author' }, { year: 2021 }, { venue: 'Other venue' }, { doi: '' }, { bibliography: { ...details(), pages: '3–8' } }] satisfies PaperPatch[]) test('manual citation corrections mark provenance: ' + Object.keys(patch)[0], t => {
  const f = fixture(t); f.library.importFiles([f.pdf('citation-edit.pdf')]); const p = only(f.library); f.library.applyAutomaticMetadata(p.id, metadata(), 2);
  f.library.updatePaper(p.id, patch); assert.equal(only(f.library).titleSource, 'manual'); assert.equal(only(f.library).title, p.title);
  f.library.updatePaper(p.id, { ...patch, titleSource: 'openalex' }); assert.equal(only(f.library).titleSource, 'openalex');
});

test('unchanged citation fields do not falsely change provenance', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('unchanged.pdf')]); const p = only(f.library); f.library.applyAutomaticMetadata(p.id, metadata(), 2);
  f.library.updatePaper(p.id, { authors: metadata().authors, year: metadata().year, venue: metadata().venue, doi: metadata().doi, bibliography: details(), title: 'Just a nickname' });
  assert.equal(only(f.library).titleSource, 'pmlr');
});

test('status progression replaces messages without changing update time, order or other records', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('first.pdf'), f.pdf('second.pdf')]); const before = f.library.snapshot(), p = before.papers[1];
  for (const state of ['queued', 'processing', 'ready', 'partial', 'error'] as const) {
    const status: MetadataStatus = { state, message: state + ' message' }; f.library.setMetadataStatus(p.id, status); status.message = 'mutated by caller';
    const saved = f.library.snapshot(); assert.deepEqual(saved.papers.map(paper => paper.id), before.papers.map(paper => paper.id));
    assert.deepEqual(saved.papers[1], { ...p, metadataStatus: { state, message: state + ' message' } }); assert.deepEqual(saved.papers[0], before.papers[0]);
  }
  f.library.setMetadataStatus(p.id, { state: 'queued' }); assert.deepEqual(f.library.snapshot().papers[1].metadataStatus, { state: 'queued' });
  assert.equal(f.library.snapshot().papers[1].updatedAt, p.updatedAt); const saved = f.library.snapshot(); assert.deepEqual(f.restart().snapshot(), saved);
});

for (const online of [false, true]) test('status persists explicit online policy through restart: ' + String(online), t => {
  const f = fixture(t); f.library.importFiles([f.pdf('online-policy.pdf')]); const p = only(f.library);
  f.library.setMetadataStatus(p.id, { state: 'queued', online });
  const saved = only(f.library); assert.equal(saved.updatedAt, p.updatedAt); assert.deepEqual(saved.metadataStatus, { state: 'queued', online });
  assert.deepEqual(only(f.restart()), saved);
});

test('partial metadata accepts unknown formal title without inventing a citation name', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('scanned personal.pdf')]); const p = only(f.library);
  f.library.applyAutomaticMetadata(p.id, { title: '', authors: '', year: null, venue: '', doi: '' }, 2);
  f.library.setMetadataStatus(p.id, { state: 'partial', message: '未识别到正式题名' });
  assert.equal(only(f.library).title, p.title); assert.equal(only(f.library).bibliographicTitle, '');
  for (const format of ['bibtex', 'ris'] as const) assert.ok(!f.library.exportText(format).includes(p.title));
});

for (const source of ['pdf', 'crossref', 'openalex', 'pmlr', 'manual', 'filename', undefined] as const) test('legacy personal rename separates citation according to provenance: ' + String(source), t => {
  const f = fixture(t); f.library.importFiles([f.pdf('Legacy display.pdf')]); const p = only(f.library); f.library.close(); const legacy = makeLegacy(f.root, p, source);
  const service = f.restart(); assert.deepEqual(only(service), legacy);
  for (const format of ['bibtex', 'ris'] as const) assert.ok(service.exportText(format).includes(legacy.title));
  service.updatePaper(p.id, { title: 'A new personal nickname' }); const renamed = only(service);
  const trusted = source !== undefined && !['manual', 'filename'].includes(source);
  assert.equal(renamed.bibliographicTitle, trusted ? legacy.title : ''); assert.equal(renamed.titleSource, source);
  for (const format of ['bibtex', 'ris'] as const) { const exported = service.exportText(format); assert.ok(!exported.includes(renamed.title)); assert.equal(exported.includes(legacy.title), trusted); }
  assert.deepEqual(only(f.restart()), renamed);
});

for (const source of ['pdf', 'crossref', 'openalex', 'pmlr', 'manual', 'filename', undefined] as const) {
  for (const patch of [{ authors: 'Corrected author' }, { year: 2025 }, { venue: 'Corrected venue' }, { doi: '10.1234/corrected' }, { bibliography: details() }] satisfies PaperPatch[]) {
    test('legacy citation-only correction materializes formal title: ' + String(source) + '/' + Object.keys(patch)[0], t => {
      const f = fixture(t); f.library.importFiles([f.pdf('Legacy citation title.pdf')]); const p = only(f.library); f.library.close(); const legacy = makeLegacy(f.root, p, source);
      const service = f.restart(); service.updatePaper(p.id, patch); const corrected = only(service);
      const trusted = source !== undefined && !['manual', 'filename'].includes(source);
      assert.equal(corrected.title, legacy.title); assert.equal(corrected.bibliographicTitle, trusted ? legacy.title : ''); assert.equal(corrected.titleSource, 'manual');
      for (const format of ['bibtex', 'ris'] as const) assert.equal(service.exportText(format).includes(legacy.title), trusted);
      assert.deepEqual(only(f.restart()), corrected);
    });
  }
}

test('first legacy correction retains intentionally blank formal title and manual provenance', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('Legacy nickname.pdf')]); const p = only(f.library); f.library.close(); makeLegacy(f.root, p, 'manual');
  const service = f.restart(); service.updatePaper(p.id, { bibliographicTitle: '' }); service.updatePaper(p.id, { year: 2025 });
  assert.equal(only(service).title, p.title); assert.equal(only(service).bibliographicTitle, ''); assert.equal(only(service).titleSource, 'manual');
  for (const format of ['bibtex', 'ris'] as const) assert.ok(!service.exportText(format).includes(p.title));
  const backup = join(f.temp, 'blank-manual-backup'); service.backup(backup); const restored = f.restored(); restored.restore(backup);
  assert.deepEqual(only(restored), only(service));
});

test('unchanged legacy citation fields and management edits do not split titles', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('Legacy trusted title.pdf')]); const p = only(f.library); f.library.close(); makeLegacy(f.root, p, 'pdf');
  const service = f.restart(); service.updatePaper(p.id, { authors: p.authors, year: p.year, starred: true });
  assert.equal(only(service).bibliographicTitle, undefined); assert.equal(only(service).titleSource, 'pdf');
});

test('legacy manually named records retain personal title during automatic recognition', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('My older hand-edited name.pdf')]); const p = only(f.library); f.library.close(); const legacy = makeLegacy(f.root, p, 'manual');
  const service = f.restart(); service.applyAutomaticMetadata(p.id, metadata(), 3);
  assert.equal(only(service).title, legacy.title); assert.equal(only(service).bibliographicTitle, metadata().title); assert.equal(only(service).titleSource, 'pmlr');
});

test('backup and restore preserve formal title, progress status, provenance, notes and trash', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('backup.pdf')]); const p = only(f.library); f.library.applyAutomaticMetadata(p.id, metadata(), 2);
  f.library.setMetadataStatus(p.id, { state: 'error', message: 'Retry later', online: false }); f.library.saveNote(p.id, 'Keep notes'); f.library.addAnnotation(annotation(p.id)); f.library.trashPaper(p.id);
  const backup = join(f.temp, 'backup'); f.library.backup(backup); const restored = f.restored(); restored.restore(backup);
  assert.deepEqual(restored.snapshot(), f.library.snapshot()); restored.restorePaper(p.id);
  assert.equal(only(restored).bibliographicTitle, metadata().title); assert.deepEqual(only(restored).metadataStatus, { state: 'error', message: 'Retry later', online: false });
  assert.equal(restored.snapshot().notes[0].text, 'Keep notes'); assert.deepEqual(only(restored).bibliography, details());
});

for (const version of [2, 3]) test('legacy schema ' + version + ' backup preserves fallback without silently upgrading names', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('Legacy citation.pdf')]); const p = only(f.library), backup = join(f.temp, 'backup'); f.library.backup(backup);
  changeBackup(backup, m => { m.schemaVersion = version; Reflect.deleteProperty(m, 'savedReferences'); delete m.papers[0].paper.bibliographicTitle; delete m.papers[0].paper.metadataStatus; delete m.papers[0].paper.titleSource;
    if (version === 2) { delete m.topicNotes; delete m.legacySources; } });
  const restored = f.restored(); restored.restore(backup); assert.equal(only(restored).bibliographicTitle, undefined); assert.equal(only(restored).metadataStatus, undefined);
  assert.equal(only(restored).title, p.title); for (const format of ['bibtex', 'ris'] as const) assert.ok(restored.exportText(format).includes(p.title));
});

const invalidStatus: unknown[] = [null, undefined, [], {}, { state: 'done' }, { state: 1 }, { state: 'ready', extra: true }, { state: 'ready', message: null },
  { state: 'ready', online: null }, { state: 'ready', online: 'false' }, { state: 'ready', online: 1 }, { state: 'ready', online: undefined },
  { state: 'ready', message: undefined }, { state: 'ready', message: 'a'.repeat(1001) }, { state: 'ready', message: 'bad\0message' }];
const invalidTitles: unknown[] = [null, undefined, 3, [], 'a'.repeat(10001), 'bad\0title'];

test('strict optional fields and internal status cannot bypass atomic patch and metadata validation', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('one.pdf'), f.pdf('two.pdf')]); const before = f.library.snapshot(), ids = before.papers.map(p => p.id);
  for (const status of invalidStatus) assert.throws(() => f.library.setMetadataStatus(ids[0], status as MetadataStatus));
  for (const title of invalidTitles) {
    assert.throws(() => f.library.updatePapers(ids, { starred: true, bibliographicTitle: title } as PaperPatch));
    assert.throws(() => f.library.applyAutomaticMetadata(ids[0], { ...metadata(), title } as BibliographicMetadata, 2));
  }
  for (const patch of [{ metadataStatus: { state: 'ready' } }, { bibliographicTitle: 'Safe', unknown: true }]) assert.throws(() => f.library.updatePapers(ids, patch as PaperPatch));
  for (const extra of [{ tags: [] }, { status: 'read' }, { bibliographicTitle: 'forged' }, { titleSource: undefined }]) {
    assert.throws(() => f.library.applyAutomaticMetadata(ids[0], { ...metadata(), ...extra } as BibliographicMetadata, 2));
  }
  assert.deepEqual(f.library.snapshot(), before);
});

test('invalid optional backup fields fail preflight without writes to live records or assets', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('safe.pdf')]); const backup = join(f.temp, 'backup'); f.library.backup(backup);
  const before = f.library.snapshot(), assets = readdirSync(join(f.root, 'objects'));
  const manifestPath = join(backup, 'manifest.json'), original = readFileSync(manifestPath, 'utf8');
  // JSON omits undefined properties, so these runtime-only invalid cases cannot survive a backup fixture.
  const patches = [...invalidStatus.filter(v => v !== undefined && !(typeof v === 'object' && v !== null && Object.values(v).includes(undefined))).map(metadataStatus => ({ metadataStatus })),
    ...invalidTitles.filter(v => v !== undefined).map(bibliographicTitle => ({ bibliographicTitle }))];
  for (const patch of patches) {
    writeFileSync(manifestPath, original); changeBackup(backup, m => { Object.assign(m.papers[0].paper, patch); }); assert.throws(() => f.library.restore(backup));
    assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(readdirSync(join(f.root, 'objects')), assets);
  }
});

test('automatic metadata enforces annotation bounds and rejects missing or trashed records', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('bounds.pdf')]); const p = only(f.library); f.library.savePosition(p.id, 4, 4); f.library.addAnnotation(annotation(p.id, 4));
  const before = f.library.snapshot(); assert.throws(() => f.library.applyAutomaticMetadata(p.id, metadata(), 3), /标注/); assert.deepEqual(f.library.snapshot(), before);
  for (const pages of [0, -1, 1.5, 1000001, NaN]) assert.throws(() => f.library.applyAutomaticMetadata(p.id, metadata(), pages));
  for (const id of ['missing', '../bad']) { assert.throws(() => f.library.setMetadataStatus(id, { state: 'ready' })); assert.throws(() => f.library.applyAutomaticMetadata(id, metadata(), 4)); }
  f.library.trashPaper(p.id); const trashed = f.library.snapshot(); assert.throws(() => f.library.setMetadataStatus(p.id, { state: 'queued' }), /回收站/);
  assert.throws(() => f.library.applyAutomaticMetadata(p.id, metadata(), 4), /回收站/); assert.deepEqual(f.library.snapshot(), trashed);
});

test('automatic metadata and index invalidation roll back together on database failure', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('atomic.pdf')]); const p = only(f.library); f.library.replaceTextIndex(p.id, p.sha256, [{ page: 1, text: 'retained needle' }]);
  const before = f.library.snapshot(), db = new DatabaseSync(join(f.root, 'library.sqlite'));
  try {
    db.exec("CREATE TRIGGER fail_automatic_index BEFORE DELETE ON text_indexes BEGIN SELECT RAISE(ABORT, 'forced automatic failure'); END;");
    assert.throws(() => f.library.applyAutomaticMetadata(p.id, metadata(), 2), /forced automatic failure/); assert.deepEqual(f.library.snapshot(), before);
    assert.equal(f.library.searchFullText('needle').length, 1);
  } finally { db.close(); }
});

test('Markdown retains personal headings and exports escaped formal titles and selected reading notes', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('reading.pdf'), f.pdf('excluded.pdf')]);
  const p = f.library.snapshot().papers.find(paper => paper.title === 'reading'); assert.ok(p);
  f.library.updatePaper(p.id, { title: 'My [reading] name', bibliographicTitle: 'Formal *title* [verified]' });
  f.library.saveNote(p.id, 'Kept note');
  const output = f.library.exportText('markdown', [p.id]);
  assert.ok(output.includes('## My \\[reading\\] name\n'));
  assert.ok(output.includes('**正式题名：** Formal \\*title\\* \\[verified\\]\n'));
  assert.ok(output.includes('Kept note')); assert.ok(!output.includes('excluded'));
  assert.equal(f.restart().exportText('markdown', [p.id]), output);
});

test('Markdown explicit empty formal title never substitutes the personal name', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('Personal nickname.pdf')]); const p = only(f.library);
  for (const titleSource of ['filename', 'manual', 'pdf'] as const) {
    f.library.updatePaper(p.id, { bibliographicTitle: '', titleSource });
    const output = f.library.exportText('markdown');
    assert.ok(output.includes('## Personal nickname\n'));
    assert.ok(output.includes('**正式题名：** 未填写\n'));
    assert.ok(!output.includes('**正式题名：** Personal nickname'));
  }
});

test('Markdown legacy missing formal title uses its historical title until explicitly cleared', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('Historical title.pdf')]); const p = only(f.library);
  makeLegacy(f.root, p, 'crossref'); const library = f.restart();
  assert.ok(library.exportText('markdown').includes('**正式题名：** Historical title\n'));
  library.updatePaper(p.id, { bibliographicTitle: '' });
  assert.ok(library.exportText('markdown').includes('**正式题名：** 未填写\n'));
});

