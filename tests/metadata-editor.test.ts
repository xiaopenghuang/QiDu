import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adoptMetadata, editBibliography, emptyBibliography, formatBibliographicAuthors, formalFields, formalPaperTitle, formalTitlePatch, initialMetadataDraft, managementFields, mergeMetadataDraft, metadataSavePatch, personalNamePatch, metadataValuesEqual, metadataDifferences, plainAuthorsPatch, structuredAuthorsPatch } from '../src/renderer/features/library/metadata-editor';
import type { BibliographicMetadata, PaperPatch } from '../src/shared/contracts';
const candidate = (patch: Partial<BibliographicMetadata> = {}): BibliographicMetadata => ({ title: '', authors: '', year: null, venue: '', doi: '', ...patch });

test('partial PDF candidates retain manual nonempty fields and publication details', () => {
  const current: PaperPatch = { title: 'Manual title', titleSource: 'manual', authors: 'Ada Lovelace', year: 2020, venue: 'ICML', doi: '10.1/manual', bibliography: { ...emptyBibliography(), type: 'paper-conference', version: 'published', volume: '119', pages: '5156–5165', publisher: 'PMLR', authors: [{ given: 'Ada', family: 'Lovelace' }] } };
  const original = structuredClone(current);
  const patch = adoptMetadata(current, candidate({ bibliography: emptyBibliography() }), 'pdf');
  assert.deepEqual({ ...current, ...patch }, original);
  assert.deepEqual(current, original);
  const titled = adoptMetadata(current, candidate({ title: 'PDF real title', titleSource: 'pdf' }), 'pdf');
  assert.equal(titled.bibliographicTitle, 'PDF real title'); assert.equal(titled.title, undefined); assert.equal(titled.titleSource, 'pdf'); assert.equal(titled.doi, undefined);
});

test('published version explicitly replaces arXiv DOI and all version fields', () => {
  const current: PaperPatch = { title: 'Same paper', authors: 'Ada Lovelace', year: 2020, venue: 'arXiv', doi: '10.48550/arxiv.2006.16236', bibliography: { ...emptyBibliography(), type: 'preprint', version: 'preprint', volume: '1', issue: 'old', pages: 'old pages', publisher: 'arXiv', url: 'https://arxiv.org/abs/2006.16236' } };
  const selected = candidate({ title: 'Same paper', year: 2020, venue: 'ICML', bibliography: { ...emptyBibliography(), source: 'pmlr', type: 'paper-conference', version: 'published', volume: '119', pages: '5156–5165', publisher: 'PMLR', url: 'https://proceedings.mlr.press/v119/example.html' } });
  const patch = adoptMetadata(current, selected, 'openalex');
  assert.equal(patch.doi, ''); assert.equal(patch.venue, 'ICML'); assert.equal(patch.bibliography?.issue, '');
  assert.equal(patch.bibliography?.volume, '119'); assert.equal(patch.bibliography?.version, 'published');
  const diff = metadataDifferences(current, selected, 'openalex');
  assert.deepEqual(diff.find(item => item.field === 'doi'), { field: 'doi', label: 'DOI', before: '10.48550/arxiv.2006.16236', after: '' });
  for (const field of ['type', 'version', 'volume', 'pages', 'publisher', 'url']) assert.ok(diff.some(item => item.field === field));
  assert.equal(current.doi, '10.48550/arxiv.2006.16236');
});

test('structured contributors preserve order and literal comma-containing names', () => {
  const authors = [{ family: 'Doe', given: 'Jane' }, { literal: 'Research Team, North' }, { family: '王', given: '小明' }];
  assert.equal(formatBibliographicAuthors(authors), 'Jane Doe; Research Team, North; 小明 王');
  const patch = structuredAuthorsPatch({}, authors);
  assert.deepEqual(patch.bibliography?.authors, authors);
  assert.notEqual(patch.bibliography?.authors, authors);
});

test('plain author edits clear stale structured identities without comma splitting', () => {
  const current: PaperPatch = { bibliography: { ...emptyBibliography(), volume: '119', source: 'pmlr', sourceUrl: 'https://proceedings.mlr.press/', retrievedAt: '2026-11-13T00:00:00Z', authors: [{ family: 'Old', given: 'Author' }] } };
  const patch = plainAuthorsPatch(current, 'Doe, Jane; Team, North');
  assert.equal(patch.authors, 'Doe, Jane; Team, North'); assert.deepEqual(patch.bibliography?.authors, []);
  assert.equal(patch.bibliography?.volume, '119'); assert.equal(patch.bibliography?.source, undefined);
  assert.equal(current.bibliography?.authors.length, 1);
});

test('partial PDF plain authors do not preserve conflicting structured authors', () => {
  const current: PaperPatch = { authors: 'Old Name', bibliography: { ...emptyBibliography(), authors: [{ literal: 'Old Name' }], volume: '119' } };
  for (const bibliography of [undefined, emptyBibliography()]) {
    const patch = adoptMetadata(current, candidate({ authors: 'New, Full Name', bibliography }), 'pdf');
    assert.equal(patch.authors, 'New, Full Name'); assert.deepEqual(patch.bibliography?.authors, []); assert.equal(patch.bibliography?.volume, '119');
  }
});

test('formal summary never substitutes a personal name for an explicit empty citation title', () => {
  for (const titleSource of ['pdf', 'crossref', 'openalex', 'pmlr', 'manual', 'filename', undefined] as const) {
    assert.equal(formalPaperTitle({ title: 'My private reading label', bibliographicTitle: '', titleSource }), '');
    assert.equal(formalPaperTitle({ title: 'My private reading label', bibliographicTitle: 'Formal paper title', titleSource }), 'Formal paper title');
  }
});

test('legacy formal title fallback requires PDF or provider provenance', () => {
  for (const titleSource of ['pdf', 'crossref', 'openalex', 'pmlr'] as const) assert.equal(formalPaperTitle({ title: 'Legacy recognized title', titleSource }), 'Legacy recognized title');
  for (const titleSource of ['manual', 'filename', undefined] as const) {
    assert.equal(formalPaperTitle({ title: 'Private name', titleSource }), '');
    assert.equal(initialMetadataDraft({ title: 'Private name', titleSource }).bibliographicTitle, '');
  }
});

test('personal rename changes no bibliographic field or title provenance', () => {
  const current: PaperPatch = { title: 'Old label', bibliographicTitle: 'Formal paper', titleSource: 'pmlr', bibliography: { ...emptyBibliography(), source: 'pmlr', volume: '119' } };
  const patch = personalNamePatch('  Read this next  ');
  assert.deepEqual(patch, { title: 'Read this next' });
  assert.equal({ ...current, ...patch }.bibliographicTitle, 'Formal paper');
  assert.equal({ ...current, ...patch }.titleSource, 'pmlr');
  assert.deepEqual(formalTitlePatch('Corrected title'), { bibliographicTitle: 'Corrected title', titleSource: 'manual' });
  assert.deepEqual(formalTitlePatch(''), { bibliographicTitle: '', titleSource: 'manual' });
});

test('background snapshots refresh clean fields while preserving every touched draft', () => {
  const before: PaperPatch = { title: 'Personal name', bibliographicTitle: 'Old formal title', authors: 'Before', year: null, tags: ['old'] };
  const draft = { ...initialMetadataDraft(before), title: 'Unsaved personal name', bibliographicTitle: 'Manual correction', titleSource: 'manual' as const, tags: ['draft'] };
  const touched = new Set<keyof PaperPatch>(['title', 'bibliographicTitle', 'titleSource', 'tags']);
  const next = mergeMetadataDraft(draft, { ...before, bibliographicTitle: 'New automatically recognized title', titleSource: 'pmlr', authors: 'After', year: 2026, tags: ['remote'] }, touched);
  assert.equal(next.title, 'Unsaved personal name'); assert.equal(next.bibliographicTitle, 'Manual correction'); assert.equal(next.titleSource, 'manual');
  assert.deepEqual(next.tags, ['draft']); assert.equal(next.authors, 'After'); assert.equal(next.year, 2026);
  assert.equal(draft.authors, 'Before');
});

test('name, management and manual citation saves persist only their own touched fields', () => {
  const draft: PaperPatch = { title: 'New personal name', bibliographicTitle: 'Manual formal title', titleSource: 'manual', tags: ['keep'], collectionId: 'topic', authors: 'Automatic author', year: 2026 };
  const touched = new Set<keyof PaperPatch>(['title', 'bibliographicTitle', 'titleSource', 'tags', 'collectionId']);
  assert.deepEqual(metadataSavePatch(draft, touched, ['title']), { title: 'New personal name' });
  assert.deepEqual(metadataSavePatch(draft, touched, managementFields), { tags: ['keep'], collectionId: 'topic' });
  assert.deepEqual(metadataSavePatch(draft, touched, formalFields), { bibliographicTitle: 'Manual formal title', titleSource: 'manual' });
  assert.equal(touched.size, 5);
  assert.deepEqual(metadataSavePatch({ titleSource: undefined }, new Set(['titleSource']), formalFields), {});
});

test('save acknowledgements ignore object key order but preserve ordered author values', () => {
  const saved = { ...emptyBibliography(), authors: [{ family: 'Doe', given: 'Jane' }, { literal: 'Team' }] };
  const snapshot = { ...emptyBibliography(), authors: [{ given: 'Jane', family: 'Doe' }, { literal: 'Team' }] };
  assert.equal(metadataValuesEqual(saved, snapshot), true);
  assert.equal(metadataValuesEqual(saved, { ...snapshot, authors: [...snapshot.authors].reverse() }), false);
  assert.equal(metadataValuesEqual(saved, { ...snapshot, volume: '2' }), false);
  assert.equal(metadataValuesEqual([], {}), false);
  assert.deepEqual(metadataSavePatch({ tags: ['one', 'one', 'two'] }, new Set(['tags']), managementFields), { tags: ['one', 'two'] });
});

test('successful write protection can keep names through a stale background snapshot', () => {
  const draft: PaperPatch = { title: 'Just saved', bibliographicTitle: 'Recognized' };
  const protectedFields = new Set<keyof PaperPatch>(['title']);
  assert.equal(mergeMetadataDraft(draft, { title: 'Old snapshot', bibliographicTitle: 'New formal' }, protectedFields).title, 'Just saved');
  assert.equal(mergeMetadataDraft(draft, { title: 'Just saved', bibliographicTitle: 'New formal' }, new Set()).bibliographicTitle, 'New formal');
});

test('candidate adoption and differences cannot mutate or compare the personal label', () => {
  const current: PaperPatch = { title: 'Personal label', bibliographicTitle: 'Old formal title' };
  const selected = candidate({ title: 'New formal title', authors: 'New author' });
  const patch = adoptMetadata(current, selected, 'crossref');
  assert.equal(patch.title, undefined); assert.equal(patch.bibliographicTitle, 'New formal title');
  assert.equal({ ...current, ...patch }.title, 'Personal label');
  assert.deepEqual(metadataDifferences(current, selected, 'crossref').find(item => item.field === 'bibliographicTitle'), { field: 'bibliographicTitle', label: '正式题名', before: 'Old formal title', after: 'New formal title' });
  assert.equal(metadataDifferences(current, selected, 'crossref').some(item => item.field === 'title'), false);
});

test('manual bibliography changes drop provider provenance and clone authors', () => {
  const before = { ...emptyBibliography(), source: 'openalex' as const, sourceUrl: 'https://openalex.org/W1', authors: [{ literal: 'A' }] };
  const after = editBibliography(before, { pages: '10–20' });
  assert.equal(after.source, undefined); assert.equal(after.sourceUrl, undefined); assert.equal(after.pages, '10–20');
  after.authors[0].literal = 'B'; assert.equal(before.authors[0].literal, 'A');
});
