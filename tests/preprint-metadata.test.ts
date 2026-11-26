import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickAutomaticMetadata } from '../src/main/metadata/metadata';
import type { BibliographicMetadata, MetadataLookup } from '../src/shared/contracts';

const title = 'Attention Is All You Need';
const names = [{ family: 'Vaswani', given: 'Ashish' }, { family: 'Shazeer', given: 'Noam' }];
function preprint(): BibliographicMetadata {
  return { title, authors: 'Ashish Vaswani; Noam Shazeer', year: 2017, venue: '', doi: '10.48550/arxiv.1706.03762', titleSource: 'openalex', bibliography: { type: 'preprint', version: 'preprint', source: 'openalex', authors: structuredClone(names), volume: '', issue: '', pages: '', publisher: '', url: 'https://doi.org/10.48550/arxiv.1706.03762', sourceUrl: 'https://openalex.org/W2626778328' } };
}
function published(): BibliographicMetadata {
  const candidate = preprint(); candidate.doi = ''; candidate.venue = 'Verified Conference Proceedings'; candidate.titleSource = 'pmlr';
  candidate.bibliography = { ...candidate.bibliography!, type: 'paper-conference', version: 'published', source: 'pmlr', volume: '119', pages: '1-10', publisher: 'PMLR', url: 'https://proceedings.mlr.press/v119/fixture20a.html', sourceUrl: 'https://proceedings.mlr.press/v119/fixture20a.html' };
  return candidate;
}
function lookup(candidate: BibliographicMetadata): MetadataLookup { return { source: 'openalex', query: title, candidates: [candidate] }; }

test('Attention exact preprint fills authors and year and strips aggregate publication fields', () => {
  const candidate = preprint(); candidate.venue = 'Unverified NeurIPS proceedings'; Object.assign(candidate.bibliography!, { volume: '30', issue: '1', pages: '5998-6008', publisher: 'Unverified publisher' });
  const result = lookup(candidate); result.notices = ['已找到预印本信息'];
  const picked = pickAutomaticMetadata({ title, titleSource: 'pdf', authors: '', year: null, doi: '', venue: '' }, result);
  assert.equal(picked?.authors, 'Ashish Vaswani; Noam Shazeer'); assert.equal(picked?.year, 2017); assert.equal(picked?.bibliography?.version, 'preprint'); assert.equal(picked?.doi, '10.48550/arxiv.1706.03762'); assert.equal(picked?.venue, '');
  for (const field of ['volume', 'issue', 'pages', 'publisher'] as const) assert.equal(picked?.bibliography?.[field], '');
  assert.equal(candidate.bibliography?.pages, '5998-6008');
  assert.equal(pickAutomaticMetadata({ ...preprint(), titleSource: 'manual' }, result), null);
});



// Live OpenAlex returned both W2626778328 (2017 preprint) and W4415754031
// (2025 Routledge chapter) for this exact title; publication fields below are sentinel values.
test('Attention title-only preprint/chapter collision needs identity; exact arxiv DOI selects only the preprint', () => {
  const authors = ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit', 'Llion Jones', 'Aidan N. Gomez', 'Łukasz Kaiser', 'Illia Polosukhin'];
  const attention: BibliographicMetadata = { ...preprint(), authors: authors.join('; '), bibliography: { ...preprint().bibliography!, authors: authors.map(literal => ({ literal })) } };
  const chapter: BibliographicMetadata = {
    title, titleSource: 'openalex', authors: 'Bishop; Seiberth', year: 2025, doi: '10.1201/9781003561460-19', venue: 'Chapter container sentinel',
    bibliography: { type: 'chapter', version: 'published', source: 'openalex', authors: [{ literal: 'Bishop' }, { literal: 'Seiberth' }], volume: 'chapter-volume-sentinel', issue: 'chapter-issue-sentinel', pages: 'chapter-pages-sentinel', publisher: 'Routledge', url: 'https://doi.org/10.1201/9781003561460-19', sourceUrl: 'https://openalex.org/W4415754031' },
  };
  const local: BibliographicMetadata = { title, titleSource: 'pdf', authors: '', year: null, venue: '', doi: '' };
  for (const candidates of [[attention, chapter], [chapter, attention]]) {
    const result: MetadataLookup = { source: 'openalex', query: title, candidates, notices: ['已找到预印本信息'] };
    assert.equal(pickAutomaticMetadata(local, result), null, 'title alone cannot select between different works');
    for (const query of [title, attention.doi]) {
      const picked = pickAutomaticMetadata({ ...local, doi: attention.doi }, { ...result, query });
      assert.ok(picked); assert.equal(picked.doi, attention.doi); assert.equal(picked.year, 2017); assert.equal(picked.authors, authors.join('; '));
      assert.equal(picked.bibliography?.authors.length, 8); assert.equal(picked.bibliography?.type, 'preprint'); assert.equal(picked.bibliography?.version, 'preprint');
      assert.equal(picked.bibliography?.sourceUrl, 'https://openalex.org/W2626778328'); assert.equal(picked.bibliography?.url, 'https://doi.org/10.48550/arxiv.1706.03762'); assert.equal(picked.venue, '');
      for (const field of ['volume', 'issue', 'pages', 'publisher'] as const) assert.equal(picked.bibliography?.[field], '', 'must not mix chapter ' + field);
    }
  }
  assert.equal(chapter.year, 2025); assert.equal(chapter.bibliography?.publisher, 'Routledge'); assert.equal(chapter.bibliography?.pages, 'chapter-pages-sentinel');
});

test('historically polluted published local is never downgraded or silently repaired', () => {
  for (const pollution of [{ doi: '10.48550/arxiv.1706.03762' }, { bibliography: { ...published().bibliography!, type: 'preprint' as const } }]) {
    const prior = { ...published(), ...pollution }; const snapshot = structuredClone(prior);
    assert.equal(pickAutomaticMetadata(prior, lookup(preprint())), null); assert.equal(pickAutomaticMetadata(prior, lookup(published())), null); assert.deepEqual(prior, snapshot);
  }
});

test('unstructured PDF author conflicts block preprints while exact partial names can match in order', () => {
  const prior = { title, titleSource: 'pdf' as const, authors: 'Alice Smith', year: 2017, venue: '', doi: '', bibliography: { ...preprint().bibliography!, type: 'unknown' as const, version: 'unknown' as const, authors: [] } };
  const candidate = preprint(); candidate.authors = 'Bob Jones'; candidate.bibliography!.authors = [{ literal: 'Bob Jones' }];
  assert.equal(pickAutomaticMetadata(prior, lookup(candidate)), null);
  for (const display of ['Ashish Vaswani', 'Noam Shazeer', 'Ashish Vaswani; Noam Shazeer', 'Ashish Vaswani and Noam Shazeer']) assert.ok(pickAutomaticMetadata({ ...prior, authors: display }, lookup(preprint())), display);
  for (const display of ['Vaswani', 'Ashish Different', 'Noam Shazeer; Ashish Vaswani', 'Ashish Vaswani; Wrong Person']) assert.equal(pickAutomaticMetadata({ ...prior, authors: display }, lookup(preprint())), null, display);
});

test('nonblocking notices accept a reliable preprint while any warning still blocks it', () => {
  const result = { ...lookup(preprint()), notices: ['PMLR暂不可用'] };
  assert.ok(pickAutomaticMetadata(preprint(), result));
  assert.equal(pickAutomaticMetadata(preprint(), { ...result, warnings: ['PMLR题名或作者与候选不符'] }), null);
});

test('sparse same-version preprint preserves prior names and year without mutating either input', () => {
  const prior = preprint(); const candidate = preprint(); candidate.authors = ''; candidate.year = null; candidate.bibliography!.authors = [];
  const picked = pickAutomaticMetadata(prior, lookup(candidate));
  assert.equal(picked?.authors, prior.authors); assert.equal(picked?.year, 2017); assert.deepEqual(picked?.bibliography?.authors, names); assert.equal(picked?.doi, prior.doi);
  assert.equal(candidate.authors, ''); assert.equal(candidate.year, null); assert.deepEqual(candidate.bibliography?.authors, []);
  picked!.bibliography!.authors[0].family = 'Mutation'; assert.deepEqual(prior.bibliography?.authors, names);
  const pdf = { title, titleSource: 'pdf' as const, authors: prior.authors, year: 2017, venue: '', doi: '' };
  assert.equal(pickAutomaticMetadata(pdf, lookup(candidate))?.authors, prior.authors); assert.equal(pickAutomaticMetadata(pdf, lookup(candidate))?.year, 2017);
});

test('richer same-version published fields and structured names survive incomplete response', () => {
  const prior = published(); const candidate = published(); candidate.venue = ''; candidate.year = null; candidate.bibliography!.authors = [{ literal: 'Ashish Vaswani' }, { literal: 'Noam Shazeer' }];
  Object.assign(candidate.bibliography!, { volume: '', issue: '', pages: '', publisher: '', url: '' });
  const picked = pickAutomaticMetadata(prior, lookup(candidate));
  assert.equal(picked?.venue, prior.venue); assert.equal(picked?.year, prior.year); assert.equal(picked?.bibliography?.pages, '1-10'); assert.equal(picked?.bibliography?.url, prior.bibliography?.url); assert.deepEqual(picked?.bibliography?.authors, names);
  const conflict = published(); conflict.bibliography!.pages = '12-20'; assert.equal(pickAutomaticMetadata(prior, lookup(conflict)), null);
});

test('preprint gates retain unique-title, DOI, author and year conflicts', () => {
  const prior = preprint(); const base = lookup(preprint());
  assert.equal(pickAutomaticMetadata(prior, { ...base, candidates: [preprint(), preprint()] }), null);
  for (const change of [{ title: 'Attention Is Not What You Need' }, { doi: '10.48550/arxiv.1706.09999' }, { year: 2018 }]) assert.equal(pickAutomaticMetadata(prior, lookup({ ...preprint(), ...change })), null);
  const differentAuthors = preprint(); differentAuthors.bibliography!.authors.reverse(); assert.equal(pickAutomaticMetadata(prior, lookup(differentAuthors)), null);
});

test('published records never downgrade; explicit unknown remains blocked without source warning', () => {
  const prior = published(); assert.equal(pickAutomaticMetadata(prior, lookup(preprint())), null);
  for (const candidate of [published(), preprint()]) { candidate.bibliography!.version = 'unknown'; assert.equal(pickAutomaticMetadata({ title, authors: '', year: null, venue: '', doi: '', titleSource: 'pdf' }, lookup(candidate)), null); }
});

test('only verified PMLR with complete ordered local authors and same year atomically upgrades arxiv', () => {
  const prior = preprint(); const candidate = published();
  const picked = pickAutomaticMetadata(prior, lookup(candidate)); assert.equal(picked?.bibliography?.version, 'published'); assert.equal(picked?.doi, ''); assert.equal(picked?.bibliography?.url, candidate.bibliography?.url);
  candidate.doi = '10.1234/published'; assert.equal(pickAutomaticMetadata(prior, lookup(candidate))?.doi, '10.1234/published');
  assert.equal(prior.doi, '10.48550/arxiv.1706.03762');
  for (const change of [{ year: null }, { year: 2018 }, { titleSource: 'manual' as const }, { bibliography: { ...prior.bibliography!, authors: [] } }, { bibliography: { ...prior.bibliography!, authors: names.slice(0, 1) } }]) assert.equal(pickAutomaticMetadata({ ...prior, ...change }, lookup(candidate)), null);
  for (const source of ['crossref', 'openalex'] as const) { const unverified = published(); unverified.titleSource = source; unverified.bibliography!.source = source; assert.equal(pickAutomaticMetadata(prior, lookup(unverified)), null); }
  for (const sourceUrl of ['https://evil.example/v119/fixture20a.html', 'https://proceedings.mlr.press/v119/fixture20a.html?x=1']) { const unsafe = published(); unsafe.bibliography!.sourceUrl = sourceUrl; assert.equal(pickAutomaticMetadata(prior, lookup(unsafe)), null); }
  const incomplete = published(); incomplete.bibliography!.pages = ''; assert.equal(pickAutomaticMetadata(prior, lookup(incomplete)), null);
});
