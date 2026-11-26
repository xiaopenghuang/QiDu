import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AcademicDiscoveryService } from '../src/main/academic/academic-discovery';
import { AcademicSearchService } from '../src/main/academic/academic-search';
import { openAlexAbstract } from '../src/main/academic/academic-search-openalex';
import { validateAcademicSearchResult } from '../src/main/academic/academic-search-validation';
import { searchMetadataPatch } from '../src/main/academic/academic-search-workflow';
import { LibraryService } from '../src/main/library/library';
import { keywordEvidence, searchKeywords } from '../src/shared/search-keywords';
import type { Paper } from '../src/shared/contracts';

const NOW = Date.parse('2026-11-17T00:00:00.000Z');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const crossref = (title: string, doi: string, abstract = '') => ({ DOI: doi, title: [title], abstract, type: 'journal-article' });
const openalex = (extra: Record<string, unknown> = {}) => ({
  id: 'https://openalex.org/W123', doi: 'https://doi.org/10.1000/relevant', title: 'Numerical simulation of hydraulic fractures', type: 'article', publication_year: 2025,
  authorships: [{ author: { display_name: 'Example Author' } }], primary_location: { version: 'publishedVersion', source: { display_name: 'Example Journal', host_organization_name: 'Example Publisher' } },
  biblio: { volume: '4', issue: '2', first_page: '10', last_page: '19' },
  abstract_inverted_index: { '压裂过程中砂堵的风险识别与预警。': [0] }, ...extra,
});

test('Chinese technical query is visible as usable terms and explicit spacing overrides segmentation', () => {
  assert.deepEqual(searchKeywords('压裂砂堵风险预警'), ['压裂', '砂堵', '风险', '预警']);
  assert.deepEqual(searchKeywords('压裂砂堵 风险预警'), ['压裂砂堵', '风险预警']);
  assert.deepEqual(searchKeywords('The Hydraulic Fracturing risk risk'), ['hydraulic', 'fracturing', 'risk']);
  assert.deepEqual(searchKeywords('，。！？'), []);
});
test('matching requires every term in title or abstract and rejects unrelated shared risk words', () => {
  const terms = searchKeywords('压裂砂堵风险预警');
  for (const title of ['房地产财务风险预警浅析', '基于心脏破裂风险预警的预见性护理', '水力喷砂射孔压裂的工艺设计']) assert.equal(keywordEvidence(title, '', terms).matches, false);
  const evidence = keywordEvidence('压裂砂堵研究', '建立风险与预警模型。', terms);
  assert.equal(evidence.matches, true); assert.deepEqual(evidence.titleTerms, ['压裂', '砂堵']); assert.deepEqual(evidence.abstractTerms, ['风险', '预警']);
  assert.equal(keywordEvidence('Brisk markets', '', ['risk']).matches, false);
  assert.equal(keywordEvidence('Risk-aware fracturing', '', ['risk', 'fracturing']).matches, true);
});
test('Crossref discovery filters before exposing results, preserves exact-match counts and rejects hidden IDs', async () => {
  const service = new AcademicDiscoveryService({ now: () => NOW, fetchImpl: async (input, init) => {
    const url = new URL(input); assert.equal(url.hostname, 'api.crossref.org'); assert.equal(url.searchParams.get('rows'), '100'); assert.equal(url.searchParams.get('query'), '压裂 砂堵 风险 预警');
    assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'error');
    return json({ status: 'ok', message: { 'total-results': 58874, items: [
      crossref('房地产财务风险预警浅析', '10.1000/irrelevant'),
      crossref('压裂砂堵风险预警模型', '10.1000/title'),
      crossref('Fracture simulation', '10.1000/abstract', '<jats:p>压裂砂堵的风险识别与预警。</jats:p>'),
      { ...crossref('Unrelated', '10.1000/venue'), 'container-title': ['压裂砂堵风险预警'] },
    ] } });
  } });
  const page = await service.search({ source: 'crossref', query: '压裂砂堵风险预警', mode: 'keyword' });
  assert.equal(page.total, 2); assert.equal(page.sourceTotal, 58874); assert.equal(page.checkedCandidates, 4);
  assert.deepEqual(page.items.map(item => item.id), ['10.1000/title', '10.1000/abstract']);
  assert.throws(() => service.resolve('10.1000/irrelevant'), /不存在/);
  assert.equal(service.resolve('10.1000/title').source, 'crossref'); service.close();
});
test('pagination uses the matched set without refetching, exposing empty upstream pages or widening the search', async () => {
  let calls = 0;
  const service = new AcademicDiscoveryService({ now: () => NOW, fetchImpl: async () => {
    calls++; return json({ status: 'ok', message: { 'total-results': 90000, items: Array.from({ length: 100 }, (_, i) => crossref(i % 2 === 0 ? 'hydraulic risk ' + i : 'Real estate', '10.1000/' + i)) } });
  } });
  const first = await service.search({ query: 'hydraulic risk' }); const third = await service.search({ query: 'hydraulic risk', page: 3 });
  assert.equal(first.total, 50); assert.equal(first.items.length, 20); assert.equal(third.items.length, 10); assert.equal(calls, 1);
  assert.equal(third.items[0].id, '10.1000/80'); await assert.rejects(service.search({ query: 'hydraulic risk', page: 4 }), /第一页/);
  const copy = service.resolve(first.items[0].id); copy.metadata.title = 'modified'; assert.notEqual(service.resolve(copy.id).metadata.title, 'modified'); service.close();
});
test('no matches returns zero with candidate scope, not the provider total', async () => {
  const service = new AcademicDiscoveryService({ fetchImpl: async () => json({ status: 'ok', message: { 'total-results': 58874, items: [crossref('房地产风险预警', '10.1000/unrelated')] } }) });
  const result = await service.search({ query: '压裂砂堵风险预警' }); assert.equal(result.total, 0); assert.equal(result.sourceTotal, 58874); assert.equal(result.checkedCandidates, 1); assert.deepEqual(result.items, []); service.close();
});
test('OpenAlex query and reconstructed Chinese abstract carry real provenance through filtering', async () => {
  const service = new AcademicDiscoveryService({ now: () => NOW, fetchImpl: async (input, init) => {
    const url = new URL(input); assert.equal(url.origin + url.pathname, 'https://api.openalex.org/works');
    assert.equal(url.searchParams.get('search.title_and_abstract'), '压裂 砂堵 风险 预警'); assert.equal(url.searchParams.get('per-page'), '100');
    assert.equal(url.searchParams.has('api_key'), false); assert.equal(init.body, undefined);
    return json({ meta: { count: 539 }, results: [openalex(), openalex({ id: 'https://openalex.org/W124', doi: 'https://doi.org/10.1000/wrong', abstract_inverted_index: { '房地产风险预警': [0] } }), openalex({ doi: null })] });
  } });
  const result = await service.search({ query: '压裂砂堵风险预警', source: 'openalex' }); assert.equal(result.total, 1); assert.equal(result.sourceTotal, 539);
  const item = result.items[0]; assert.equal(item.source, 'openalex'); assert.equal(item.metadata.titleSource, 'openalex'); assert.equal(item.metadata.bibliography?.sourceUrl, 'https://openalex.org/W123');
  assert.equal(item.metadata.authors, 'Example Author'); assert.equal(item.metadata.bibliography?.pages, '10-19');
  assert.equal(item.abstract, '压裂过程中砂堵的风险识别与预警。'); assert.deepEqual(validateAcademicSearchResult(item), item);
  assert.throws(() => validateAcademicSearchResult({ ...item, source: 'crossref' })); service.close();
});
test('OpenAlex abstract reconstruction orders positions and bounds malformed or huge indexes', () => {
  assert.equal(openAlexAbstract({ world: [1], Hello: [0] }), 'Hello world');
  for (const input of [null, [], { x: [-1] }, { x: [1.2] }, { x: [50001] }, { a: [0], b: [0] }, { x: '0' }, { ['x'.repeat(100001)]: [0] }]) assert.equal(openAlexAbstract(input), '');
});
test('OpenAlex preserves unknown publication versions and sanitizes arXiv preprints', async () => {
  const provider = new AcademicSearchService({ source: 'openalex', fetchImpl: async () => json({ meta: { count: 2 }, results: [openalex({ primary_location: { version: 'acceptedVersion' } }), openalex({ doi: 'https://doi.org/10.48550/arxiv.1706.03762' })] }) });
  const page = await provider.search({ query: 'test' }); assert.equal(page.items[0].metadata.bibliography?.version, 'unknown');
  const preprint = page.items[1].metadata; assert.equal(preprint.bibliography?.version, 'preprint'); assert.equal(preprint.venue, ''); assert.equal(preprint.bibliography?.volume, ''); provider.close();
});
test('OpenAlex response validation enforces quotas, redirect rules and bounded bodies', async () => {
  for (const response of [new Response('', { status: 302 }), new Response('', { status: 429 }), new Response('{}', { headers: { 'content-type': 'text/html' } }), json({ meta: { count: -1 }, results: [] }), new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '2097153' } })]) {
    const service = new AcademicDiscoveryService({ fetchImpl: async () => response }); await assert.rejects(service.search({ source: 'openalex', query: 'risk' }), /OpenAlex/); service.close();
  }
});
test('discovery validates source, modes, terms and page before sending requests', async () => {
  let calls = 0; const service = new AcademicDiscoveryService({ fetchImpl: async () => { calls++; return json({}); } });
  for (const input of [{ query: 'test', source: 'unknown' }, { query: 'test', source: null }, { query: 'test', page: null }, { query: 'test', page: 6 }, { query: 'test', mode: 'title', page: 2 }, { query: 'the and' }, { query: '！？' }, { query: 'x', url: 'https://example.org' }]) await assert.rejects(service.search(input));
  assert.equal(calls, 0); service.close(); await assert.rejects(service.search({ query: 'test' }), /关闭/);
});
test('source selection is isolated and local titles are not overwritten with another provider provenance', async () => {
  const service = new AcademicDiscoveryService({ fetchImpl: async input => new URL(input).hostname === 'api.openalex.org' ? json({ meta: { count: 1 }, results: [openalex({ title: 'hydraulic risk' })] }) : json({ status: 'ok', message: { 'total-results': 1, items: [crossref('hydraulic risk', '10.1000/relevant')] } }) });
  const first = await service.search({ query: 'hydraulic risk', source: 'crossref' }); const second = await service.search({ query: 'hydraulic risk', source: 'openalex' });
  assert.equal(first.items[0].source, 'crossref'); assert.equal(second.items[0].source, 'openalex');
  const paper = { title: 'Private nickname', bibliography: undefined } as Pick<Paper, 'title' | 'bibliography'>;
  const patch = searchMetadataPatch(paper as Paper, second.items[0]); assert.equal(patch.titleSource, 'openalex'); assert.equal(patch.bibliography?.source, 'openalex'); assert.equal(patch.title, undefined); service.close();
});
test('schema5 persists and restores OpenAlex snapshots while schema4 Crossref backups still restore', async () => {
  const root = mkdtempSync(join(tmpdir(), 'qidu-discovery-'));
  const provider = new AcademicSearchService({ source: 'openalex', now: () => NOW, fetchImpl: async () => json({ meta: { count: 1 }, results: [openalex()] }) });
  let library = new LibraryService(join(root, 'library'));
  try {
    const item = (await provider.search({ query: 'risk' })).items[0]; const saved = library.saveReference(item);
    library.close(); library = new LibraryService(join(root, 'library')); assert.deepEqual(library.savedReferences(), [saved]);
    const db = new DatabaseSync(join(root, 'library', 'library.sqlite'), { readOnly: true }); assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 5); db.close();
    const backup = join(root, 'backup'); library.backup(backup); library.removeReference(saved.id); library.restore(backup); assert.deepEqual(library.savedReferences(), [saved]);
    const path = join(backup, 'manifest.json'); const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; assert.equal(manifest.schemaVersion, 5);
    const old = structuredClone(saved); old.result.source = 'crossref'; old.result.metadata.titleSource = 'crossref'; old.result.metadata.bibliography!.source = 'crossref'; old.result.metadata.bibliography!.sourceUrl = 'https://api.crossref.org/works/' + encodeURIComponent(old.result.id);
    manifest.schemaVersion = 4; manifest.savedReferences = [old]; writeFileSync(path, JSON.stringify(manifest)); library.restore(backup); assert.deepEqual(library.savedReferences(), [old]);
  } finally { library.close(); provider.close(); rmSync(root, { recursive: true, force: true }); }
});
