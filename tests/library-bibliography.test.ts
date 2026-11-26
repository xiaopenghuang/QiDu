import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { LibraryService } from '../src/main/library/library';
import { validateBibliographicDetails, validateTitleSource } from '../src/main/metadata/bibliography';
import type { BibliographicDetails, BibliographicMetadata, Paper, PaperPatch } from '../src/shared/contracts';

function details(patch: Partial<BibliographicDetails> = {}): BibliographicDetails {
  return { type: 'paper-conference', authors: [{ given: 'Angelos', family: 'Katharopoulos' }, { given: 'François', family: 'Fleuret' }],
    volume: '119', issue: '', pages: '5156–5165', publisher: 'PMLR', url: 'https://proceedings.mlr.press/v119/katharopoulos20a.html',
    version: 'published', source: 'pmlr', sourceUrl: 'https://proceedings.mlr.press/v119/katharopoulos20a.html', retrievedAt: '2026-11-13T00:00:00.000Z', ...patch };
}
function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'qidu-bibliography-test-')), root = join(temp, 'library');
  let library = new LibraryService(root);
  const extra: LibraryService[] = [];
  t.after(() => { library.close(); for (const service of extra) service.close(); rmSync(temp, { recursive: true, force: true }); });
  const pdf = (name: string): string => { const path = join(temp, name); writeFileSync(path, '%PDF-1.7\n' + name + '\n%%EOF\n'); return path; };
  const restart = (): LibraryService => { library.close(); library = new LibraryService(root); return library; };
  const restored = (): LibraryService => { const service = new LibraryService(join(temp, 'restore-' + extra.length)); extra.push(service); return service; };
  return { temp, root, library, pdf, restart, restored };
}
function only(service: LibraryService): Paper { return service.snapshot().papers[0]; }
interface Manifest { schemaVersion: number; papers: { paper: Paper; deletedAt: string | null }[]; topicNotes?: unknown[]; legacySources?: unknown[]; savedReferences?: unknown[] }
function changeBackup(path: string, mutate: (value: Manifest) => void): void {
  const file = join(path, 'manifest.json'), data = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
  mutate(data); writeFileSync(file, JSON.stringify(data));
}

test('new placeholders record filename provenance; accepted metadata survives restart without changing identities or original assets', t => {
  const f = fixture(t), path = f.pdf('nonidentity-name.pdf'); f.library.importFiles([path]); const original = only(f.library);
  assert.equal(original.titleSource, 'filename');
  const note = f.library.saveNote(original.id, 'Persistent research note');
  const annotation = f.library.addAnnotation({ paperId: original.id, page: 1, kind: 'highlight', quote: '本文', comment: '', color: 'green', rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.02 }] });
  f.library.applyImportMetadata(original.id, { title: 'Transformers are RNNs', authors: 'Angelos Katharopoulos; François Fleuret', year: 2020, venue: 'ICML', doi: '', titleSource: 'pmlr', bibliography: details() }, 10);
  const saved = only(f.library); assert.equal(saved.titleSource, 'pmlr'); assert.deepEqual(saved.bibliography, details());
  assert.equal(saved.id, original.id); assert.equal(saved.sha256, original.sha256); assert.equal(saved.addedAt, original.addedAt);
  const service = f.restart(); assert.deepEqual(only(service), saved); assert.deepEqual(service.snapshot().notes, [note]); assert.deepEqual(service.snapshot().annotations, [annotation]);
  assert.deepEqual(service.readPdf(saved.id), new Uint8Array(readFileSync(path)));
  assert.deepEqual(readFileSync(join(f.root, 'objects', saved.sha256 + '.pdf')), readFileSync(path));
});

test('manual title edits set manual provenance and plain author changes invalidate stale structured authors only', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('authors.pdf')]); const p = only(f.library);
  f.library.updatePaper(p.id, { bibliographicTitle: 'Extracted title', titleSource: 'pdf', authors: 'Original', bibliography: details() });
  f.library.updatePaper(p.id, { bibliographicTitle: 'Edited title' }); assert.equal(only(f.library).titleSource, 'manual');
  f.library.updatePaper(p.id, { bibliographicTitle: 'Edited title', starred: true }); assert.equal(only(f.library).titleSource, 'manual');
  f.library.updatePaper(p.id, { authors: 'Corrected; Names' });
  assert.deepEqual(only(f.library).bibliography, details({ authors: [] }));
  assert.match(f.library.exportText('ris'), /AU  - Corrected\nAU  - Names/);
  f.library.updatePaper(p.id, { authors: 'New display', bibliography: details({ authors: [{ literal: 'A Research Group' }] }) });
  assert.deepEqual(only(f.library).bibliography?.authors, [{ literal: 'A Research Group' }]);
  f.library.updatePaper(p.id, { authors: 'New display', status: 'read' }); assert.equal(only(f.library).bibliography?.authors.length, 1);
});

test('legacy database payload without optional fields opens and remains unmodified until explicit edits', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('old.pdf')]); const p = only(f.library); f.library.close();
  const { titleSource: _source, bibliography: _bibliography, bibliographicTitle: _formal, metadataStatus: _status, ...legacy } = p;
  const db = new DatabaseSync(join(f.root, 'library.sqlite'));
  const encoded = JSON.stringify(legacy); db.prepare('UPDATE papers SET payload = ? WHERE id = ?').run(encoded, p.id); db.close();
  const service = f.restart(); assert.deepEqual(only(service), legacy); service.close();
  const reopened = new DatabaseSync(join(f.root, 'library.sqlite'));
  try { assert.equal(reopened.prepare('SELECT payload FROM papers WHERE id = ?').get(p.id)?.payload, encoded); assert.equal(reopened.prepare('PRAGMA user_version').get()?.user_version, 5); } finally { reopened.close(); }
  const live = f.restart(); live.updatePaper(p.id, { bibliographicTitle: 'Confirmed formal title' }); assert.equal(only(live).titleSource, 'manual');
});

test('new bibliography and trash preserve all records through complete backup and restore', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('backup.pdf')]); const p = only(f.library);
  f.library.updatePaper(p.id, { titleSource: 'manual', bibliography: details() }); f.library.saveNote(p.id, 'Keep this note'); f.library.trashPaper(p.id);
  const backup = join(f.temp, 'backup'); f.library.backup(backup); const service = f.restored(); service.restore(backup);
  assert.deepEqual(service.snapshot().trash, f.library.snapshot().trash); service.restorePaper(p.id);
  assert.deepEqual(only(service).bibliography, details()); assert.equal(service.snapshot().notes[0].text, 'Keep this note');
  assert.deepEqual(service.readPdf(p.id), new Uint8Array(readFileSync(join(backup, 'objects', p.sha256 + '.pdf'))));
});

for (const version of [2, 3]) test('legacy schema ' + version + ' backup without optional fields restores safely', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('legacy-backup.pdf')]); const p = only(f.library); f.library.saveNote(p.id, 'Old notes');
  const backup = join(f.temp, 'backup'); f.library.backup(backup);
  changeBackup(backup, data => { data.schemaVersion = version; delete data.savedReferences; for (const row of data.papers) { delete row.paper.titleSource; delete row.paper.bibliography; } if (version === 2) { delete data.topicNotes; delete data.legacySources; } });
  const restored = f.restored(); restored.restore(backup); assert.equal(only(restored).id, p.id); assert.equal(only(restored).titleSource, undefined);
  assert.equal(restored.snapshot().notes[0].text, 'Old notes'); assert.match(restored.exportText('bibtex'), /^@misc/); assert.match(restored.exportText('ris'), /^TY  - GEN/);
});

const invalidDetails: unknown[] = [null, [], {}, { ...details(), surprise: true }, { ...details(), authors: null }, { ...details(), authors: new Array(1) },
  { ...details(), authors: [{ literal: 'Group', family: 'Name' }] }, { ...details(), authors: [{}] }, { ...details(), authors: [{ given: 7 }] },
  { ...details(), authors: Array.from({ length: 501 }, () => ({ family: 'Name' })) }, { ...details(), authors: [{ family: 'X'.repeat(501) }] },
  { ...details(), type: 'journal' }, { ...details(), version: 'draft' }, { ...details(), source: 'invented' }, { ...details(), source: undefined },
  { ...details(), pages: 123 }, { ...details(), volume: 'x'.repeat(201) }, { ...details(), publisher: 'a\u0000b' }, { ...details(), pages: '1\nTY  - JOUR' },
  { ...details(), url: 'javascript:alert(1)' }, { ...details(), url: 'file:///C:/private.pdf' }, { ...details(), url: 'https://user:pass@example.com' },
  { ...details(), sourceUrl: 'https://example.com/\nprivate' }, { ...details(), sourceUrl: 'https://example.com/' + 'x'.repeat(4096) },
  { ...details(), retrievedAt: '2026-11-13' }, { ...details(), retrievedAt: '2026-02-30T00:00:00.000Z' }, { ...details(), retrievedAt: null }];

test('strict bibliography and source validators reject malformed values and detach nested author data', () => {
  for (const bad of invalidDetails) assert.throws(() => validateBibliographicDetails(bad));
  for (const bad of [null, undefined, '', 'unknown', 3]) assert.throws(() => validateTitleSource(bad));
  for (const source of ['pdf', 'crossref', 'openalex', 'pmlr', 'manual', 'filename']) assert.equal(validateTitleSource(source), source);
  const b = details(), copy = validateBibliographicDetails(b); b.authors[0].family = 'Mutated'; assert.equal(copy.authors[0].family, 'Katharopoulos');
});

test('bad bibliography patches are atomic across batch updates and import metadata', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('one.pdf'), f.pdf('two.pdf')]); const before = f.library.snapshot(), ids = before.papers.map(p => p.id);
  for (const bibliography of invalidDetails) assert.throws(() => f.library.updatePapers(ids, { starred: true, bibliography } as unknown as PaperPatch));
  for (const patch of [{ titleSource: null }, { bibliography: undefined }, { titleSource: 'forged' }]) assert.throws(() => f.library.updatePapers(ids, patch as unknown as PaperPatch));
  assert.deepEqual(f.library.snapshot(), before);
  assert.throws(() => f.library.applyImportMetadata(ids[0], { title: 'Should not save', authors: '', year: 2020, venue: '', doi: '', bibliography: null } as unknown as BibliographicMetadata, 10));
  assert.deepEqual(f.library.snapshot(), before);
});

test('invalid optional metadata in backup fails preflight before changing live records or assets', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('existing.pdf')]); const p = only(f.library); f.library.saveNote(p.id, 'Untouched');
  const backup = join(f.temp, 'backup'); f.library.backup(backup);
  const before = f.library.snapshot(), assets = readdirSync(join(f.root, 'objects'));
  changeBackup(backup, data => { data.papers[0].paper.bibliography = { ...details(), url: 'file:///secret' }; });
  assert.throws(() => f.library.restore(backup)); assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(readdirSync(join(f.root, 'objects')), assets);
});

test('conference exports include correct type, proceedings, authors and complete publication fields', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('conference.pdf')]); const p = only(f.library);
  f.library.updatePaper(p.id, { bibliographicTitle: 'A {model} & 50%_test', authors: 'Display string is not the author array', venue: 'Proceedings of ICML', year: 2020,
    bibliography: details({ issue: '2', authors: [{ family: 'Katharopoulos', given: 'Angelos' }, { family: 'Fleuret', given: 'François' }, { literal: 'Research and Science Group' }] }) });
  const bib = f.library.exportText('bibtex'), ris = f.library.exportText('ris');
  assert.match(bib, /^@inproceedings\{/); assert.ok(bib.includes('booktitle = {Proceedings of ICML}')); assert.ok(!bib.includes('journal ='));
  assert.ok(bib.includes('author = {Katharopoulos, Angelos and Fleuret, François and {Research and Science Group}}'));
  assert.ok(bib.includes('A \\{model\\} \\& 50\\%\\_test')); assert.ok(bib.includes('volume = {119}')); assert.ok(bib.includes('number = {2}'));
  assert.ok(bib.includes('pages = {5156--5165}')); assert.ok(bib.includes('publisher = {PMLR}')); assert.ok(bib.includes('url = {https://proceedings.mlr.press/v119/katharopoulos20a.html}'));
  assert.ok(!bib.includes('doi =')); assert.ok(!bib.includes('Display string'));
  assert.match(ris, /^TY  - CPAPER\n/); assert.ok(ris.includes('T2  - Proceedings of ICML\n')); assert.ok(!ris.includes('\nJO  - '));
  assert.ok(ris.includes('AU  - Katharopoulos, Angelos\nAU  - Fleuret, François\nAU  - Research and Science Group'));
  for (const field of ['VL  - 119', 'IS  - 2', 'SP  - 5156', 'EP  - 5165', 'PB  - PMLR', 'UR  - https://proceedings.mlr.press/v119/katharopoulos20a.html']) assert.ok(ris.includes(field), field);
  assert.ok(!ris.includes('DO  - ')); assert.equal(ris.trimEnd().split('\n').at(-1), 'ER  -');
});

test('journal exports remain article/JOUR and preserve e-locator and DOI', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('journal.pdf')]); const p = only(f.library);
  f.library.updatePaper(p.id, { venue: 'Journal of Testing', doi: '10.1234/test', bibliography: details({ type: 'article-journal', pages: 'e1024' }) });
  const bib = f.library.exportText('bibtex'), ris = f.library.exportText('ris');
  assert.match(bib, /^@article\{/); assert.ok(bib.includes('journal = {Journal of Testing}')); assert.ok(bib.includes('pages = {e1024}')); assert.ok(bib.includes('doi = {10.1234/test}'));
  assert.match(ris, /^TY  - JOUR\n/); assert.ok(ris.includes('JO  - Journal of Testing')); assert.ok(ris.includes('SP  - e1024')); assert.ok(!ris.includes('EP  - '));
});

for (const entry of [
  { type: 'unknown', bib: 'misc', ris: 'GEN' }, { type: 'preprint', bib: 'misc', ris: 'UNPB' },
  { type: 'book', bib: 'book', ris: 'BOOK' }, { type: 'chapter', bib: 'incollection', ris: 'CHAP' },
] as const) test(entry.type + ' exports never fabricate a journal type', t => {
  const f = fixture(t); f.library.importFiles([f.pdf(entry.type + '.pdf')]); const p = only(f.library);
  f.library.updatePaper(p.id, { bibliography: details({ type: entry.type, version: entry.type === 'preprint' ? 'preprint' : 'unknown' }) });
  assert.ok(f.library.exportText('bibtex').startsWith('@' + entry.bib + '{')); assert.ok(f.library.exportText('ris').startsWith('TY  - ' + entry.ris + '\n'));
  if (entry.type === 'preprint') assert.ok(f.library.exportText('bibtex').includes('note = {Preprint}'));
});

test('preprint version wins over conflicting nominal journal type; legacy comma author is not split', t => {
  const f = fixture(t); f.library.importFiles([f.pdf('preprint.pdf')]); const p = only(f.library);
  f.library.updatePaper(p.id, { authors: 'Smith, Alex; Doe, Jane', bibliography: details({ type: 'article-journal', version: 'preprint', authors: [] }) });
  assert.match(f.library.exportText('bibtex'), /^@misc/); assert.match(f.library.exportText('ris'), /^TY  - UNPB/);
  assert.ok(f.library.exportText('ris').includes('AU  - Smith, Alex\nAU  - Doe, Jane')); assert.ok(!f.library.exportText('ris').includes('AU  - Alex'));
});

