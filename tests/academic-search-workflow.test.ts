import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AcademicSearchWorkflow, assertSearchIdentity } from '../src/main/academic/academic-search-workflow';
import { LibraryService } from '../src/main/library/library';
import type { PdfMetadataResult } from '../src/main/metadata/metadata';
import type { AcademicSearchResult } from '../src/shared/academic-search';
import type { BibliographicDetails, BibliographicMetadata, Paper } from '../src/shared/contracts';

const DOI = '10.1234/identity';
const TITLE = 'Reliable identity for local research papers';
function details(patch: Partial<BibliographicDetails> = {}): BibliographicDetails {
  return { type: 'article-journal', authors: [{ given: 'Ada', family: 'Lovelace' }], volume: '12', issue: '3', pages: '10–20',
    publisher: 'Research Press', url: 'https://example.org/original', version: 'published', source: 'crossref',
    sourceUrl: 'https://api.crossref.org/works/10.1234/identity', retrievedAt: '2026-11-16T00:00:00.000Z', ...patch };
}
function metadata(patch: Partial<BibliographicMetadata> = {}): BibliographicMetadata {
  return { title: TITLE, authors: 'Ada Lovelace', year: 2024, venue: 'Journal of Identity', doi: DOI,
    titleSource: 'crossref', bibliography: details(), ...patch };
}
function result(patch: Partial<BibliographicMetadata> = {}): AcademicSearchResult {
  return { id: 'crossref:' + DOI, source: 'crossref', metadata: metadata(patch), abstract: '',
    url: 'https://doi.org/' + DOI, retrievedAt: '2026-11-16T00:00:00.000Z' };
}
function extracted(patch: Partial<BibliographicMetadata> = {}): PdfMetadataResult {
  return { metadata: metadata({ titleSource: 'pdf', ...patch }), pageCount: 12, warnings: [] };
}
function only(library: LibraryService): Paper {
  const papers = library.snapshot().papers;
  assert.equal(papers.length, 1);
  return papers[0];
}
function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'qidu-search-workflow-'));
  const root = join(temp, 'library'), library = new LibraryService(root);
  t.after(() => { library.close(); rmSync(temp, { recursive: true, force: true }); });
  const pdf = (name = 'personal-filename.pdf'): string => {
    const path = join(temp, name);
    // Parsing is injected: bytes only need the local library's PDF signature.
    writeFileSync(path, '%PDF-1.7\n' + name + '\n%%EOF\n');
    return path;
  };
  const seed = (patch: Partial<BibliographicMetadata> = {}): Paper => {
    const report = library.importFiles([pdf()], { online: false });
    assert.deepEqual(report.errors, []); assert.equal(report.imported, 1);
    const paper = only(library);
    library.applyImportMetadata(paper.id, metadata(patch), 12);
    return only(library);
  };
  const assets = (): string[] => readdirSync(join(root, 'objects')).sort();
  return { library, root, pdf, seed, assets };
}
function personalize(library: LibraryService, paper: Paper): Paper {
  const collection = library.createCollection('My review');
  library.updatePaper(paper.id, { title: 'My reading name', tags: ['identity', 'keep'], starred: true, collectionId: collection.id });
  library.savePosition(paper.id, 7, 12);
  library.saveNote(paper.id, 'Keep this research note');
  library.addAnnotation({ paperId: paper.id, page: 7, kind: 'highlight', quote: 'stable source', comment: 'my comment',
    color: 'green', rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }] });
  return only(library);
}

for (const entry of [
  { name: 'different DOI even with identical title', local: { doi: '10.1234/different' } },
  { name: 'no DOI or title evidence', local: { doi: '', title: '' } },
  { name: 'only a similar title', local: { doi: '', title: TITLE + ' revisited' } },
]) test('identity rejects ' + entry.name, () => {
  assert.throws(() => assertSearchIdentity(metadata(entry.local), result()), /不一致|无法确认/);
});

test('identity accepts a normalized identical DOI even when the title differs', () => {
  assert.doesNotThrow(() => assertSearchIdentity(metadata({ doi: 'https://doi.org/10.1234/IDENTITY', title: 'Earlier formal title' }), result()));
});

test('identity accepts exact formal title with normalized punctuation and case when local DOI is missing', () => {
  assert.doesNotThrow(() => assertSearchIdentity(metadata({ doi: '', title: 'RELIABLE IDENTITY: for local research papers.' }), result()));
});

for (const patch of [{ doi: '' }, { title: '' }]) test('identity rejects search result missing ' + Object.keys(patch)[0], () => {
  assert.throws(() => assertSearchIdentity(metadata(), result(patch)), /缺少可靠/);
});

test('apply rejects a conflicting DOI without changing any record or original bytes', t => {
  const f = fixture(t), p = personalize(f.library, f.seed({ doi: '10.1234/other' }));
  const before = f.library.snapshot(), bytes = f.library.readPdf(p.id), assets = f.assets();
  assert.throws(() => new AcademicSearchWorkflow(f.library).apply(p.id, result(), p.updatedAt), /DOI.*不一致/);
  assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(f.assets(), assets);
  assert.deepEqual(f.library.readPdf(p.id), bytes);
});

for (const source of ['filename', 'manual'] as const) test('apply cannot use a ' + source + ' personal name as identity evidence', t => {
  const f = fixture(t); f.library.importFiles([f.pdf()]); const p = only(f.library);
  f.library.updatePaper(p.id, { title: TITLE, titleSource: source });
  const current = only(f.library), before = f.library.snapshot();
  assert.throws(() => new AcademicSearchWorkflow(f.library).apply(p.id, result(), current.updatedAt), /无法确认/);
  assert.deepEqual(f.library.snapshot(), before);
});

test('apply accepts formal title evidence independently of a different personal name', t => {
  const f = fixture(t), p = personalize(f.library, f.seed({ doi: '' }));
  new AcademicSearchWorkflow(f.library).apply(p.id, result(), p.updatedAt);
  const saved = only(f.library);
  assert.equal(saved.doi, DOI); assert.equal(saved.title, p.title); assert.equal(saved.bibliographicTitle, TITLE);
  assert.equal(saved.titleSource, 'crossref'); assert.equal(saved.metadataStatus?.state, 'ready');
});

test('apply same DOI updates bibliography while preserving personal name, notes, position, tags, star and source', t => {
  const f = fixture(t), p = personalize(f.library, f.seed({ title: 'Earlier formal title' }));
  const before = f.library.snapshot(), bytes = f.library.readPdf(p.id), assets = f.assets();
  new AcademicSearchWorkflow(f.library).apply(p.id, result({ authors: 'New Author', year: 2025, venue: 'New Venue',
    bibliography: details({ authors: [{ literal: 'New Author' }] }) }), p.updatedAt);
  const saved = only(f.library), after = f.library.snapshot();
  assert.equal(saved.bibliographicTitle, TITLE); assert.equal(saved.authors, 'New Author');
  assert.equal(saved.year, 2025); assert.equal(saved.venue, 'New Venue'); assert.equal(saved.titleSource, 'crossref');
  for (const key of ['id', 'title', 'sha256', 'filename', 'addedAt', 'lastPage', 'pageCount', 'status', 'tags', 'starred', 'collectionId'] as const) {
    assert.deepEqual(saved[key], p[key], key);
  }
  assert.deepEqual(after.notes, before.notes); assert.deepEqual(after.annotations, before.annotations);
  assert.deepEqual(after.collections, before.collections); assert.deepEqual(f.assets(), assets);
  assert.deepEqual(f.library.readPdf(p.id), bytes);
});

test('stale expectedUpdatedAt refuses adoption and preserves the entire current snapshot', t => {
  const f = fixture(t), p = personalize(f.library, f.seed());
  f.library.updatePaper(p.id, { authors: 'Concurrent correction', venue: 'Concurrent venue' });
  f.library.setMetadataStatus(p.id, { state: 'partial', message: 'Keep current status' });
  const before = f.library.snapshot(), bytes = f.library.readPdf(p.id);
  // An explicitly old revision avoids depending on wall-clock millisecond gaps.
  assert.throws(() => new AcademicSearchWorkflow(f.library).apply(p.id, result(), '2000-01-01T00:00:00.000Z'), /已变化/);
  assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(f.library.readPdf(p.id), bytes);
});

test('empty incoming fields do not clear existing metadata or publication details', t => {
  const f = fixture(t), p = f.seed();
  new AcademicSearchWorkflow(f.library).apply(p.id, result({ authors: '', year: null, venue: '',
    bibliography: details({ authors: [], volume: '', issue: '', pages: '', publisher: '', url: '', type: 'unknown', version: 'unknown' }) }), p.updatedAt);
  const saved = only(f.library);
  for (const key of ['authors', 'year', 'venue'] as const) assert.deepEqual(saved[key], p[key], key);
  for (const key of ['authors', 'volume', 'issue', 'pages', 'publisher', 'url', 'type', 'version'] as const) {
    assert.deepEqual(saved.bibliography?.[key], p.bibliography?.[key], key);
  }
});

test('missing incoming bibliography leaves existing details intact', t => {
  const f = fixture(t), p = f.seed(), candidate = result({ authors: '', year: null, venue: '' });
  delete candidate.metadata.bibliography;
  new AcademicSearchWorkflow(f.library).apply(p.id, candidate, p.updatedAt);
  assert.deepEqual(only(f.library).bibliography, p.bibliography);
});

for (const version of ['preprint', 'published'] as const) test('apply rejects ' + version + ' to opposite version without partial writes', t => {
  const f = fixture(t), p = personalize(f.library, f.seed({ bibliography: details({ version }) }));
  const before = f.library.snapshot();
  const candidate = result({ bibliography: details({ version: version === 'preprint' ? 'published' : 'preprint' }) });
  assert.throws(() => new AcademicSearchWorkflow(f.library).apply(p.id, candidate, p.updatedAt), /版本不一致/);
  assert.deepEqual(f.library.snapshot(), before);
});

function unpaginated(version: BibliographicDetails['version']): BibliographicDetails {
  return details({ type: version === 'preprint' ? 'preprint' : 'unknown', version, volume: '', issue: '', pages: '', publisher: '' });
}
for (const field of ['venue', 'volume', 'issue', 'pages', 'publisher'] as const) {
  test('unknown to preprint cannot retain an old publication ' + field, t => {
    const f = fixture(t), local = metadata({ venue: '', bibliography: unpaginated('unknown') });
    if (field === 'venue') local.venue = 'Old Journal';
    else { assert.ok(local.bibliography); local.bibliography[field] = 'Old publication detail'; }
    const p = personalize(f.library, f.seed(local)), before = f.library.snapshot(), bytes = f.library.readPdf(p.id);
    const candidate = result({ venue: '', bibliography: unpaginated('preprint') });
    assert.throws(() => new AcademicSearchWorkflow(f.library).apply(p.id, candidate, p.updatedAt), /出版字段不能混用/);
    assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(f.library.readPdf(p.id), bytes);
  });
  test('preprint with unknown incoming version cannot acquire a publication ' + field, t => {
    const f = fixture(t), p = personalize(f.library, f.seed({ venue: '', bibliography: unpaginated('preprint') }));
    const before = f.library.snapshot(), bytes = f.library.readPdf(p.id);
    const candidate = result({ venue: '', bibliography: unpaginated('unknown') });
    if (field === 'venue') candidate.metadata.venue = 'Incoming Journal';
    else { assert.ok(candidate.metadata.bibliography); candidate.metadata.bibliography[field] = 'Incoming publication detail'; }
    assert.throws(() => new AcademicSearchWorkflow(f.library).apply(p.id, candidate, p.updatedAt), /出版字段不能混用/);
    assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(f.library.readPdf(p.id), bytes);
  });
}

test('preprint adoption rejects an existing venue even without local bibliography', t => {
  const f = fixture(t), local = metadata({ venue: 'Existing Journal' }); delete local.bibliography;
  f.library.importFiles([f.pdf()], { online: false });
  f.library.applyImportMetadata(only(f.library).id, local, 12);
  const p = only(f.library), before = f.library.snapshot();
  assert.equal(p.bibliography, undefined);
  assert.throws(() => new AcademicSearchWorkflow(f.library).apply(p.id,
    result({ venue: '', bibliography: unpaginated('preprint') }), p.updatedAt), /出版字段不能混用/);
  assert.deepEqual(f.library.snapshot(), before);
});

test('preprint cannot acquire a venue when incoming bibliography is absent', t => {
  const f = fixture(t), p = f.seed({ venue: '', bibliography: unpaginated('preprint') });
  const before = f.library.snapshot(), candidate = result({ venue: 'Incoming Journal' });
  delete candidate.metadata.bibliography;
  assert.throws(() => new AcademicSearchWorkflow(f.library).apply(p.id, candidate, p.updatedAt), /出版字段不能混用/);
  assert.deepEqual(f.library.snapshot(), before);
});

test('unknown and preprint versions can merge when neither side has publication fields', t => {
  const f = fixture(t), p = f.seed({ venue: '', bibliography: unpaginated('unknown') });
  const workflow = new AcademicSearchWorkflow(f.library);
  workflow.apply(p.id, result({ venue: '', bibliography: unpaginated('preprint') }), p.updatedAt);
  const preprint = only(f.library); assert.equal(preprint.bibliography?.version, 'preprint');
  workflow.apply(p.id, result({ venue: '', bibliography: unpaginated('unknown') }), preprint.updatedAt);
  assert.equal(only(f.library).bibliography?.version, 'preprint');
});

test('apply refuses a trashed paper without changing trash or managed bytes', t => {
  const f = fixture(t), p = f.seed(), bytes = f.library.readPdf(p.id);
  f.library.trashPaper(p.id); const before = f.library.snapshot();
  assert.throws(() => new AcademicSearchWorkflow(f.library).apply(p.id, result(), p.updatedAt), /回收站/);
  assert.deepEqual(f.library.snapshot(), before);
  assert.deepEqual(new Uint8Array(readFileSync(join(f.root, 'objects', p.sha256 + '.pdf'))), bytes);
});

for (const entry of [
  { name: 'wrong DOI', data: extracted({ doi: '10.1234/wrong' }), error: /DOI.*不一致/ },
  { name: 'missing identity', data: extracted({ doi: '', title: '' }), error: /无法确认/ },
  { name: 'conflicting PDF identity fields', data: { ...extracted(), identityConflict: true }, error: /身份信息冲突/ },
]) test('PDF association rejects ' + entry.name + ' before importing records or assets', async t => {
  const f = fixture(t), path = f.pdf(), before = f.library.snapshot(), bytes = readFileSync(path), assets = f.assets();
  const workflow = new AcademicSearchWorkflow(f.library, async () => entry.data);
  await assert.rejects(workflow.importPdf(path, result()), entry.error);
  assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(f.assets(), assets); assert.deepEqual(readFileSync(path), bytes);
});

for (const version of ['preprint', 'published'] as const) test('PDF association rejects ' + version + ' to opposite version before importing', async t => {
  const f = fixture(t), path = f.pdf(), before = f.library.snapshot(), assets = f.assets();
  const workflow = new AcademicSearchWorkflow(f.library, async () => extracted({ bibliography: details({ version }) }));
  await assert.rejects(workflow.importPdf(path, result({ bibliography: details({ version: version === 'preprint' ? 'published' : 'preprint' }) })), /版本不一致/);
  assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(f.assets(), assets);
});

test('identical hash returns duplicate without modifying any existing record, metadata status or bytes', async t => {
  const f = fixture(t), p = personalize(f.library, f.seed());
  f.library.setMetadataStatus(p.id, { state: 'partial', message: 'Original status' });
  const before = f.library.snapshot(), bytes = f.library.readPdf(p.id), assets = f.assets();
  const path = f.pdf('same-bytes-different-filename.pdf'); writeFileSync(path, bytes);
  const workflow = new AcademicSearchWorkflow(f.library, async () => extracted());
  assert.deepEqual(await workflow.importPdf(path, result({ authors: 'Should not replace existing author' })), { paperId: p.id, duplicate: true });
  assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(f.assets(), assets);
  assert.deepEqual(f.library.readPdf(p.id), bytes); assert.deepEqual(new Uint8Array(readFileSync(path)), bytes);
});

test('identical hash in trash refuses association rather than creating a new paper', async t => {
  const f = fixture(t), p = personalize(f.library, f.seed()), path = f.pdf('trash-duplicate.pdf');
  const bytes = f.library.readPdf(p.id); writeFileSync(path, bytes); f.library.trashPaper(p.id);
  const before = f.library.snapshot(), assets = f.assets();
  await assert.rejects(new AcademicSearchWorkflow(f.library, async () => extracted()).importPdf(path, result()), /回收站/);
  assert.deepEqual(f.library.snapshot(), before); assert.deepEqual(f.assets(), assets);
  assert.deepEqual(new Uint8Array(readFileSync(join(f.root, 'objects', p.sha256 + '.pdf'))), bytes);
});

test('successful PDF association stores exact original bytes and adopts metadata without touching the source', async t => {
  const f = fixture(t), path = f.pdf(), bytes = readFileSync(path);
  let calls = 0;
  const workflow = new AcademicSearchWorkflow(f.library, async (input, filename) => {
    calls++; assert.equal(filename, 'personal-filename.pdf'); assert.deepEqual(input, new Uint8Array(bytes));
    return extracted({ doi: '' });
  });
  const imported = await workflow.importPdf(path, result());
  const p = only(f.library);
  assert.deepEqual(imported, { paperId: p.id, duplicate: false }); assert.equal(calls, 1);
  assert.equal(p.title, 'personal-filename'); assert.equal(p.bibliographicTitle, TITLE); assert.equal(p.doi, DOI);
  assert.equal(p.pageCount, 12); assert.equal(p.metadataStatus?.state, 'ready');
  assert.equal(p.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(f.library.readPdf(p.id), new Uint8Array(bytes)); assert.deepEqual(readFileSync(path), bytes);
});

test('source replacement and extractor buffer mutation cannot alter the identified bytes that are imported', async t => {
  const f = fixture(t), path = f.pdf(), original = readFileSync(path), replacement = Buffer.from('%PDF-1.7\nreplacement\n%%EOF\n');
  const workflow = new AcademicSearchWorkflow(f.library, async input => {
    assert.deepEqual(input, new Uint8Array(original));
    writeFileSync(path, replacement); input.fill(0);
    return extracted();
  });
  const imported = await workflow.importPdf(path, result()), p = only(f.library);
  assert.equal(imported.duplicate, false); assert.equal(p.sha256, createHash('sha256').update(original).digest('hex'));
  assert.deepEqual(f.library.readPdf(p.id), new Uint8Array(original));
  assert.deepEqual(readFileSync(path), replacement);
});
