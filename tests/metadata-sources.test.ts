import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lookupBibliographicMetadata, type CrossrefFetch } from '../src/main/metadata/metadata-sources';
import { pickAutomaticMetadata } from '../src/main/metadata/metadata';
import type { BibliographicMetadata, Paper } from '../src/shared/contracts';
import { exportBibtex, exportRis } from '../src/main/metadata/bibliography';

const title = 'Transformers are RNNs: Fast Autoregressive Transformers with Linear Attention';
const authors = ['Angelos Katharopoulos', 'Apoorv Vyas', 'Nikolaos Pappas', 'François Fleuret'];
const canonical = 'https://proceedings.mlr.press/v119/katharopoulos20a.html';
const location = { pdf_url: 'http://proceedings.mlr.press/v119/katharopoulos20a/katharopoulos20a.pdf' };
const local: BibliographicMetadata = { title, authors: '', year: 2020, venue: '', doi: '', titleSource: 'pdf' };
function work(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'https://openalex.org/W3034573343', title, publication_year: 2020, doi: 'https://doi.org/10.48550/arXiv.2006.16236', type: 'preprint', authorships: authors.map(display_name => ({ author: { display_name } })), primary_location: { source: { display_name: 'arXiv' }, version: 'submittedVersion' }, biblio: { volume: '1', first_page: '5156', last_page: '5165' }, locations: [location], ...patch };
}
function json(results: unknown[], init: ResponseInit = {}): Response { return new Response(JSON.stringify({ results }), { ...init, headers: { 'content-type': 'application/json' } }); }
function html(body = publisherHtml()): Response { return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } }); }
function publisherHtml(): string {
  return '<html><head><meta name="citation_title" content="' + title + '">' + authors.map(name => '<meta content="' + name + '" name="citation_author">').join('') + '<meta name="citation_publication_date" content="2020/11/21"><meta name="citation_conference_title" content="International Conference on Machine Learning"></head><body><pre>' + String.raw`@InProceedings{pmlr-v119-katharopoulos20a,
 title = {Transformers are {RNN}s: Fast Autoregressive Transformers with Linear Attention},
 author = {Katharopoulos, Angelos and Vyas, Apoorv and Pappas, Nikolaos and Fleuret, Fran{\c{c}}ois},
 booktitle = {Proceedings of the 37th International Conference on Machine Learning},
 volume = {119},
 pages = {5156--5165},
 year = {2020},
 publisher = {PMLR}
}` + '</pre></body></html>';
}
function mock(results: unknown[], page = publisherHtml()): { calls: string[]; fetcher: CrossrefFetch } {
  const calls: string[] = [];
  const fetcher: CrossrefFetch = async (url, init) => { calls.push(url); assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit'); assert.equal(init.body, undefined); return new URL(url).hostname === 'api.openalex.org' ? json(results) : html(page); };
  return { calls, fetcher };
}
test('OpenAlex search.title is fixed-host and field/result bounded; PMLR supplies independent published record', async () => {
  const net = mock([work()]); const result = await lookupBibliographicMetadata({ title }, net.fetcher);
  assert.equal(net.calls.length, 2); const url = new URL(net.calls[0]); assert.equal(url.origin, 'https://api.openalex.org'); assert.equal(url.pathname, '/works'); assert.equal(url.searchParams.get('search.title'), title); assert.equal(url.searchParams.get('per-page'), '5'); assert.equal(url.searchParams.get('search'), null);
  assert.equal(url.searchParams.get('select'), 'id,title,doi,type,publication_year,authorships,biblio,primary_location,locations'); assert.equal(net.calls[1], canonical);
  const paper = result.candidates[0]; assert.equal(paper.titleSource, 'pmlr'); assert.equal(paper.doi, ''); assert.equal(paper.year, 2020); assert.equal(paper.bibliography?.volume, '119'); assert.equal(paper.bibliography?.pages, '5156-5165'); assert.equal(paper.bibliography?.type, 'paper-conference'); assert.equal(paper.bibliography?.version, 'published'); assert.equal(paper.bibliography?.source, 'pmlr'); assert.equal(paper.bibliography?.url, canonical);
  assert.deepEqual(paper.bibliography?.authors, [{ family: 'Katharopoulos', given: 'Angelos' }, { family: 'Vyas', given: 'Apoorv' }, { family: 'Pappas', given: 'Nikolaos' }, { family: 'Fleuret', given: 'François' }]); assert.equal(result.warnings, undefined); assert.equal(pickAutomaticMetadata(local, result)?.bibliography?.volume, '119');
});
test('OpenAlex current conference-paper and journal-article types retain published export semantics', async () => {
  const queriedTitle = 'Deep Residual Learning for Image Recognition';
  for (const [sourceType, expectedType, risType, bibType] of [
    ['conference-paper', 'paper-conference', 'CPAPER', 'inproceedings'],
    ['proceedings-article', 'paper-conference', 'CPAPER', 'inproceedings'],
    ['journal-article', 'article-journal', 'JOUR', 'article'],
    ['article', 'article-journal', 'JOUR', 'article'],
  ]) {
    const net = mock([work({ id: 'https://openalex.org/W2194775991', title: queriedTitle, type: sourceType, doi: 'https://doi.org/10.1109/cvpr.2016.90', publication_year: 2016, locations: [], primary_location: { version: 'publishedVersion', raw_type: 'proceedings-article' } })]);
    const result = await lookupBibliographicMetadata({ title: queriedTitle }, net.fetcher); const candidate = result.candidates[0];
    assert.equal(net.calls.length, 1); assert.equal(candidate.bibliography?.type, expectedType); assert.equal(candidate.bibliography?.version, 'published'); assert.equal(candidate.bibliography?.source, 'openalex'); assert.equal(result.warnings, undefined);
    const paper: Paper = { ...candidate, id: 'test-conference', tags: [], collectionId: null, starred: false, status: 'unread', filename: 'paper.pdf', sha256: 'a'.repeat(64), addedAt: '2026-11-13T00:00:00.000Z', updatedAt: '2026-11-13T00:00:00.000Z', pageCount: 1, lastPage: 1 };
    assert.ok(exportRis(paper).startsWith('TY  - ' + risType + String.fromCharCode(10))); assert.ok(exportBibtex(paper).startsWith('@' + bibType + '{'));
  }
  const preprint = await lookupBibliographicMetadata({ title }, mock([work({ type: 'conference-paper', locations: [], primary_location: { version: 'publishedVersion' } })]).fetcher);
  assert.equal(preprint.candidates[0].bibliography?.type, 'preprint'); assert.equal(preprint.candidates[0].bibliography?.version, 'preprint');
});
test('unrelated or truncated-away candidates never trigger publisher requests; Chinese titles match strictly', async () => {
  const unrelated = mock([work({ title: 'A Study of Transformer Motor Coils' })]); assert.equal((await lookupBibliographicMetadata({ title }, unrelated.fetcher)).candidates.length, 0); assert.equal(unrelated.calls.length, 1);
  const bounded = mock([...Array.from({ length: 5 }, () => work({ title: 'A Related But Different Study' })), work()]); assert.equal((await lookupBibliographicMetadata({ title }, bounded.fetcher)).candidates.length, 0); assert.equal(bounded.calls.length, 1);
  const chinese = mock([work({ title: '机器学习', type: 'article', doi: null, locations: [] }), work({ title: '机器学习方法', locations: [] })]); const result = await lookupBibliographicMetadata({ title: '机器学习' }, chinese.fetcher); assert.equal(result.candidates.length, 1); assert.equal(result.candidates[0].title, '机器学习');
});
test('normalization tolerates punctuation/case/ligatures but never translates unrelated titles', async () => {
  const net = mock([work({ title: 'Reliable efﬁcient retrieval: for research', locations: [] })]);
  const result = await lookupBibliographicMetadata({ title: 'RELIABLE efficient retrieval for research' }, net.fetcher); assert.equal(result.candidates.length, 1);
  const no = await lookupBibliographicMetadata({ title: '可靠文献检索' }, net.fetcher); assert.equal(no.candidates.length, 0);
});
test('DOI uses Crossref only and keeps structured conference fields', async () => {
  const calls: string[] = []; const result = await lookupBibliographicMetadata({ doi: '10.1234/EXAMPLE', title }, async (url) => {
    calls.push(url); return new Response(JSON.stringify({ status: 'ok', message: { DOI: '10.1234/example', title: [title], type: 'proceedings-article', author: [{ given: 'Angelos', family: 'Katharopoulos' }], volume: '119', page: '5156-5165', publisher: 'PMLR', 'container-title': ['ICML'], published: { 'date-parts': [[2020]] } } }), { headers: { 'content-type': 'application/json' } });
  });
  assert.deepEqual(calls, ['https://api.crossref.org/works/10.1234%2Fexample']); assert.equal(result.source, 'crossref'); assert.equal(result.candidates[0].bibliography?.type, 'paper-conference'); assert.deepEqual(result.candidates[0].bibliography?.authors, [{ given: 'Angelos', family: 'Katharopoulos' }]);
});
test('unavailable publisher retains usable unmixed preprint with notice; verified publisher may upgrade', async () => {
  const result = await lookupBibliographicMetadata({ title }, async url => new URL(url).hostname === 'api.openalex.org' ? json([work()]) : new Response(null, { status: 503 }));
  const paper = result.candidates[0]; assert.equal(paper.titleSource, 'openalex'); assert.equal(paper.doi, '10.48550/arxiv.2006.16236'); assert.equal(paper.bibliography?.volume, ''); assert.equal(paper.bibliography?.pages, ''); assert.equal(paper.venue, ''); assert.ok(result.notices?.some(w => w.includes('503'))); assert.equal(result.warnings, undefined); assert.equal(pickAutomaticMetadata(local, result)?.bibliography?.version, 'preprint');
  const published = await lookupBibliographicMetadata({ title }, mock([work()]).fetcher); assert.equal(pickAutomaticMetadata({ ...local, bibliography: { ...paper.bibliography!, version: 'preprint' } }, published)?.bibliography?.version, 'published');
});
test('publisher URL derivation is generic, safe and limited to one request', async () => {
  const net = mock([work({ locations: [{ pdf_url: 'https://proceedings.mlr.press/v222/different24a/different24a.pdf' }] }), work()]); await lookupBibliographicMetadata({ title }, net.fetcher); assert.equal(net.calls.length, 2); assert.equal(net.calls[1], 'https://proceedings.mlr.press/v222/different24a.html');
  for (const bad of ['https://proceedings.mlr.press.evil.test/v119/a.html', 'https://evil.test/v119/a.html', 'file:///v119/a.html', 'https://user:pass@proceedings.mlr.press/v119/a.html', 'https://proceedings.mlr.press:444/v119/a.html', 'https://proceedings.mlr.press/v119/a.html?next=evil', 'https://proceedings.mlr.press/v119/a/a-other.pdf', 'https://proceedings.mlr.press/v119/%2e%2e/a.html']) {
    const unsafe = mock([work({ locations: [{ pdf_url: bad }] })]); await lookupBibliographicMetadata({ title }, unsafe.fetcher); assert.equal(unsafe.calls.length, 1, bad);
  }
});
test('PMLR title/author mismatches are not adopted; no DOI invented from arxiv or URL', async () => {
  for (const body of [publisherHtml().replaceAll(title, 'Another Unrelated Paper Title'), publisherHtml().replace('Angelos Katharopoulos', 'Another Person')]) {
    const result = await lookupBibliographicMetadata({ title }, mock([work()], body).fetcher); assert.equal(result.candidates[0].titleSource, 'openalex'); assert.ok(result.warnings?.some(w => w.includes('不符')));
  }
  const result = await lookupBibliographicMetadata({ title }, mock([work()], publisherHtml().replace('</head>', '<meta name="citation_doi" content="10.48550/arxiv.2006.16236"></head>')).fetcher); assert.equal(result.candidates[0].doi, '');
});
test('429, unavailable, malformed and actual no-match states remain distinct', async () => {
  await assert.rejects(lookupBibliographicMetadata({ title }, async () => new Response(null, { status: 429, headers: { 'retry-after': '30' } })), /HTTP 429.*30秒/);
  await assert.rejects(lookupBibliographicMetadata({ title }, async () => new Response(null, { status: 202 })), /暂不可用.*202/);
  await assert.rejects(lookupBibliographicMetadata({ title }, async () => { throw new Error('offline'); }), /暂不可用/);
  assert.deepEqual((await lookupBibliographicMetadata({ title }, async () => json([]))).candidates, []);
  await assert.rejects(lookupBibliographicMetadata({ title }, async () => html()), /类型无效/);
  await assert.rejects(lookupBibliographicMetadata({ title }, async () => new Response('{bad', { headers: { 'content-type': 'application/json' } })), /有效JSON/);
  await assert.rejects(lookupBibliographicMetadata({ title }, async () => new Response('{}', { headers: { 'content-type': 'application/json' } })), /结构无效/);
});
test('invalid queries and redirects cannot become arbitrary network requests', async () => {
  let calls = 0; const noFetch: CrossrefFetch = async () => { calls++; return json([]); };
  for (const query of [{ title: 'x'.repeat(501) }, { title: 'short' }, { title: 'https://evil.example/paper' }, { title, url: 'https://evil.example' }, { doi: '10.1234/a?x=y' }, { doi: 'https://evil.example' }]) await assert.rejects(lookupBibliographicMetadata(query, noFetch)); assert.equal(calls, 0);
  await assert.rejects(lookupBibliographicMetadata({ title }, async () => new Response(null, { status: 302 })), /重定向/);
  const foreign = json([]); Object.defineProperty(foreign, 'url', { value: 'https://evil.example/' }); await assert.rejects(lookupBibliographicMetadata({ title }, async () => foreign), /重定向/);
  const publisherRedirect = await lookupBibliographicMetadata({ title }, async url => new URL(url).hostname === 'api.openalex.org' ? json([work()]) : new Response(null, { status: 302 })); assert.ok(publisherRedirect.warnings?.some(w => w.includes('重定向')));
});
test('declared and streamed response limits apply to both providers', async () => {
  const declared = json([]); declared.headers.set('content-length', String(1024 * 1024 + 1)); await assert.rejects(lookupBibliographicMetadata({ title }, async () => declared), /超过1MB/);
  let cancelled = false; const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(1024 * 1024 + 1)); }, cancel() { cancelled = true; } }); await assert.rejects(lookupBibliographicMetadata({ title }, async () => new Response(stream, { headers: { 'content-type': 'application/json' } })), /超过1MB/); assert.equal(cancelled, true);
  const result = await lookupBibliographicMetadata({ title }, async url => new URL(url).hostname === 'api.openalex.org' ? json([work()]) : html('x'.repeat(1024 * 1024 + 1))); assert.equal(result.candidates[0].titleSource, 'openalex'); assert.ok(result.warnings?.some(w => w.includes('超过1MB')));
});
test('8s timeout aborts OpenAlex even when transport ignores signal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); let signal: AbortSignal | null | undefined;
  const pending = lookupBibliographicMetadata({ title }, (_url, init) => { signal = init.signal; return new Promise<Response>(() => undefined); }); const rejected = assert.rejects(pending, /查询超时/); t.mock.timers.tick(8000); await rejected; assert.equal(signal?.aborted, true);
});
test('publication field contradictions cannot mix into confirmed candidate', async () => {
  for (const page of [publisherHtml().replace('volume = {119}', 'volume = {118}'), publisherHtml().replace('year = {2020}', 'year = {2021}'), publisherHtml().replace('Katharopoulos, Angelos', 'Wrong, Person')]) {
    const result = await lookupBibliographicMetadata({ title }, mock([work()], page).fetcher); assert.equal(result.candidates[0].titleSource, 'openalex'); assert.ok(result.warnings?.some(w => w.includes('冲突')));
  }
  const good = await lookupBibliographicMetadata({ title }, mock([work()]).fetcher); const published = good.candidates[0];
  assert.equal(pickAutomaticMetadata({ ...local, year: 2021 }, good), null);
  assert.equal(pickAutomaticMetadata({ ...local, bibliography: { ...published.bibliography!, authors: [{ literal: 'Another Author' }] } }, good), null);
  const uncertain = { ...good, candidates: [{ ...published, bibliography: { ...published.bibliography!, version: 'unknown' as const } }] };
  assert.equal(pickAutomaticMetadata(published, uncertain), null);
});
test('native cache is bounded, expires, returns copies and never caches unavailable/no-match', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 }); let calls = 0; let unavailable = false; let empty = false;
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    calls++; if (unavailable) return new Response(null, { status: 429 }); if (empty) return json([]);
    const requested = new URL(input).searchParams.get('search.title'); return json([work({ title: requested, doi: null, type: 'article', locations: [], primary_location: { version: 'publishedVersion' } })]);
  });
  const query = { title: 'Cache Fixture Initial Paper' }; const first = await lookupBibliographicMetadata(query); first.candidates[0].title = 'mutated';
  assert.equal((await lookupBibliographicMetadata(query)).candidates[0].title, query.title); assert.equal(calls, 1);
  for (let i = 0; i < 32; i++) await lookupBibliographicMetadata({ title: 'Cache Fixture Paper Number ' + i });
  await lookupBibliographicMetadata(query); assert.equal(calls, 34);
  t.mock.timers.tick(5 * 60 * 1000 + 1); await lookupBibliographicMetadata(query); assert.equal(calls, 35);
  unavailable = true; const bad = { title: 'Unavailable Fixture Paper Title' }; await assert.rejects(lookupBibliographicMetadata(bad), /429/); await assert.rejects(lookupBibliographicMetadata(bad), /429/); assert.equal(calls, 37);
  unavailable = false; empty = true; await lookupBibliographicMetadata(bad); await lookupBibliographicMetadata(bad); assert.equal(calls, 39);
});

test('preprint without DOI keeps only trusted arxiv URL, never aggregated publication landing page', async () => {
  for (const [landing, expected] of [
    ['https://arxiv.org/abs/1706.03762', 'https://arxiv.org/abs/1706.03762'],
    ['https://proceedings.neurips.cc/paper_files/paper/2017/hash/not-a-preprint.html', ''],
    ['https://arxiv.org.evil.test/abs/1706.03762', ''],
    ['https://arxiv.org/abs/1706.03762?redirect=evil', ''],
  ]) {
    const candidate = work({ doi: null, locations: [], primary_location: { landing_page_url: landing, version: 'submittedVersion' } });
    const result = await lookupBibliographicMetadata({ title }, mock([candidate]).fetcher);
    assert.equal(result.candidates[0].bibliography?.url, expected);
    assert.equal(result.candidates[0].bibliography?.pages, '');
  }
});
test('arxiv DOI with title uses OpenAlex and verified publisher, while identity conflicts block fallback', async () => {
  const prior = (await lookupBibliographicMetadata({ title }, mock([work({ locations: [] })]).fetcher)).candidates[0];
  const net = mock([work()]); const result = await lookupBibliographicMetadata({ doi: prior.doi, title }, net.fetcher);
  assert.equal(new URL(net.calls[0]).hostname, 'api.openalex.org'); assert.equal(result.query, title);
  assert.equal(pickAutomaticMetadata(prior, result)?.bibliography?.version, 'published');
  for (const page of [publisherHtml().replaceAll('2020', '2021'), publisherHtml().replace('Angelos Katharopoulos', 'Wrong Author')]) {
    const failed = await lookupBibliographicMetadata({ doi: prior.doi, title }, mock([work()], page).fetcher);
    assert.ok(failed.warnings?.length); assert.equal(pickAutomaticMetadata(prior, failed), null); assert.equal(failed.candidates[0].bibliography?.version, 'preprint');
  }
});
test('Crossref posted content stays usable as a clean preprint', async () => {
  const result = await lookupBibliographicMetadata({ doi: '10.1234/preprint' }, async () => new Response(JSON.stringify({ status: 'ok', message: { DOI: '10.1234/preprint', title: [title], type: 'posted-content', author: [{ given: 'Angelos', family: 'Katharopoulos' }], published: { 'date-parts': [[2020]] }, 'container-title': ['Unverified publication'], volume: '119', issue: '2', page: '5156-5165', publisher: 'Unverified publisher' } }), { headers: { 'content-type': 'application/json' } }));
  assert.equal(result.warnings, undefined); assert.ok(result.notices?.some(notice => notice.includes('预印本')));
  const chosen = pickAutomaticMetadata({ ...local, doi: '10.1234/preprint' }, result); assert.equal(chosen?.bibliography?.version, 'preprint'); assert.equal(chosen?.authors, 'Angelos Katharopoulos'); assert.equal(chosen?.year, 2020); assert.equal(chosen?.venue, ''); assert.equal(chosen?.bibliography?.pages, '');
});
test('publisher unavailable preprint is not cached and explicit retry reaches publisher immediately', async t => {
  let calls = 0; let unavailable = true;
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    calls++; return new URL(input).hostname === 'api.openalex.org' ? json([work()]) : unavailable ? new Response(null, { status: 503 }) : html();
  });
  const query = { doi: '10.48550/arxiv.2006.16236', title };
  const first = await lookupBibliographicMetadata(query); assert.equal(first.candidates[0].bibliography?.version, 'preprint'); assert.ok(first.notices?.some(notice => notice.includes('503')));
  unavailable = false; const next = await lookupBibliographicMetadata(query); assert.equal(next.candidates[0].bibliography?.version, 'published'); assert.equal(calls, 4);
  await lookupBibliographicMetadata(query); assert.equal(calls, 4);
  const anotherTitle = 'A Different Strictly Matched Title'; const other = await lookupBibliographicMetadata({ ...query, title: anotherTitle }); assert.equal(other.candidates.length, 0); assert.equal(calls, 5);
});

test('PMLR timeout retains preprint and aborts after its independent 8s budget', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); let signal: AbortSignal | null | undefined; let started: () => void = () => undefined; const ready = new Promise<void>(resolve => { started = resolve; });
  const pending = lookupBibliographicMetadata({ title }, (url, init) => { if (new URL(url).hostname === 'api.openalex.org') return Promise.resolve(json([work()])); signal = init.signal; started(); return new Promise<Response>(() => undefined); });
  await ready; t.mock.timers.tick(8000); const result = await pending; assert.equal(signal?.aborted, true); assert.ok(result.notices?.some(w => w.includes('PMLR查询超时'))); assert.equal(result.warnings, undefined);
});
