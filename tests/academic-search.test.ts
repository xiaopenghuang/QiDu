import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AcademicSearchService } from '../src/main/academic/academic-search';
import { academicDoiUrl, validateAcademicSearchResult, validateSavedReference } from '../src/main/academic/academic-search-validation';

const NOW = Date.parse('2026-01-01T00:00:00.000Z');
function response(body: unknown, init: ResponseInit = {}): Response { return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, ...init }); }
function work(doi = '10.1000/example', extra: Record<string, unknown> = {}): Record<string, unknown> { return { DOI: doi, title: ['A Result'], author: [{ given: 'Ada', family: 'Lovelace' }], type: 'journal-article', abstract: '<jats:p>Hello <jats:italic>world</jats:italic>.</jats:p>', 'container-title': ['Journal'], published: { 'date-parts': [[2024]] }, ...extra }; }
function page(items: unknown[] = [work()], total = items.length): Response { return response({ status: 'ok', message: { 'total-results': total, items } }); }
async function fixture() { return (await new AcademicSearchService({ now: () => NOW, fetchImpl: async () => page() }).search({ query: 'test' })).items[0]; }

test('fixed Crossref URL, normalized DOI, page offset and plain text metadata', async () => {
  let calls = 0;
  const service = new AcademicSearchService({ now: () => NOW, fetchImpl: async (input, init) => {
    calls++; const url = new URL(input); assert.equal(url.origin + url.pathname, 'https://api.crossref.org/works');
    assert.equal(url.searchParams.get('query'), '水力压裂'); assert.equal(url.searchParams.get('rows'), '20'); assert.equal(url.searchParams.get('offset'), '40');
    assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit');
    return page([work('10.1000/EXAMPLE', { volume: '3', issue: '2', page: '1-8', publisher: 'Press', abstract: '<jats:p>One &amp; two</jats:p><jats:p>&lt;script&gt;bad&lt;/script&gt;Safe.</jats:p>', link: [{ URL: 'http://127.0.0.1/private.pdf' }] })], 300);
  } });
  const result = await service.search({ query: ' 水力压裂 ', page: 3 }); const item = result.items[0];
  assert.equal(result.mode, 'keyword'); assert.equal(result.checkedCandidates, undefined);
  assert.equal(result.pageSize, 20); assert.equal(result.total, 300); assert.equal(result.page, 3); assert.equal(item.id, '10.1000/example');
  assert.equal(item.abstract, 'One & two Safe.'); assert.equal(item.metadata.authors, 'Ada Lovelace'); assert.equal(item.metadata.year, 2024);
  assert.equal(item.metadata.bibliography?.pages, '1-8'); assert.equal(item.metadata.bibliography?.source, 'crossref'); assert.equal(item.metadata.titleSource, 'crossref');
  assert.equal(item.url, 'https://doi.org/10.1000/example'); assert.equal(service.resolve(item.id).metadata.title, 'A Result'); assert.equal(calls, 1);
});

test('title mode checks up to 100 candidates and reports one exact match instead of 43729', async () => {
  const title = '数据-机理权重动态调节驱动的压裂砂堵风险预警模型';
  let calls = 0;
  const candidates = Array.from({ length: 100 }, (_, i) => work('10.1000/unrelated-' + i, { title: ['压裂砂堵相关研究 ' + i] }));
  candidates[78] = work('10.1000/exact', { title: [title] });
  candidates[95] = work('10.1000/exact', { title: [title] });
  candidates.push(work('10.1000/outside-limit', { title: [title] }));
  const service = new AcademicSearchService({ now: () => NOW, fetchImpl: async (input, init) => {
    calls++; const url = new URL(input);
    assert.equal(url.origin + url.pathname, 'https://api.crossref.org/works');
    assert.equal(url.searchParams.get('query.title'), title); assert.equal(url.searchParams.has('query'), false);
    assert.equal(url.searchParams.get('rows'), '100'); assert.equal(url.searchParams.get('offset'), '0');
    assert.equal(init.method, 'GET'); assert.equal(init.body, undefined); assert.equal(init.redirect, 'error');
    return page(candidates, 43729);
  } });
  const result = await service.search({ query: title, mode: 'title' });
  assert.equal(result.mode, 'title'); assert.equal(result.page, 1); assert.equal(result.pageSize, 100);
  assert.equal(result.total, 1); assert.equal(result.checkedCandidates, 100); assert.deepEqual(result.items.map(item => item.id), ['10.1000/exact']);
  assert.equal(calls, 1); assert.throws(() => service.resolve('10.1000/unrelated-0'), /不存在或已过期/);
});

test('title mode returns zero for related titles and replays empty-page metadata from cache', async () => {
  const title = '数据-机理权重动态调节驱动的压裂砂堵风险预警模型';
  let calls = 0;
  const service = new AcademicSearchService({ now: () => NOW, fetchImpl: async () => {
    calls++; return page([null, work('10.1000/prefix', { title: [title + '的研究'] }), work('10.1000/related', { title: ['压裂砂堵风险预警模型'] })], 43729);
  } });
  const result = await service.search({ query: title, mode: 'title' });
  assert.equal(result.total, 0); assert.deepEqual(result.items, []); assert.equal(result.checkedCandidates, 3); assert.equal(result.mode, 'title');
  assert.deepEqual(await service.search({ query: title, page: 1, mode: 'title' }), result); assert.equal(calls, 1);
});

test('title equality ignores Chinese and English punctuation, spaces, width and case', async () => {
  for (const [query, found] of [
    ['数据-机理权重动态调节驱动的压裂砂堵风险预警模型', '《数据—机理权重动态调节驱动的：压裂砂堵风险预警模型》'],
    ['Data-Driven MODEL: A Study', '“ＤＡＴＡ driven model”—a study!'],
    [' 中英 AI：模型（2026） ', '中英ai-模型 2026']
  ]) {
    const service = new AcademicSearchService({ fetchImpl: async () => page([work('10.1000/exact', { title: [found] }), work('10.1000/longer', { title: [found + ' revisited'] })], 43729) });
    const result = await service.search({ query, mode: 'title' });
    assert.equal(result.total, 1); assert.equal(result.checkedCandidates, 2); assert.equal(result.items[0].id, '10.1000/exact');
  }
});

test('title mode compares the complete candidate title before metadata truncation', async () => {
  const query = 'a'.repeat(500);
  const service = new AcademicSearchService({ fetchImpl: async () => page([work('10.1000/longer', { title: [query + 'b'] })], 43729) });
  const result = await service.search({ query, mode: 'title' });
  assert.equal(result.total, 0); assert.equal(result.checkedCandidates, 1);
});

test('title and keyword caches stay separate and replay all page metadata', async () => {
  let now = NOW; let calls = 0;
  const service = new AcademicSearchService({ now: () => now, fetchImpl: async input => {
    calls++; const isTitle = new URL(input).searchParams.has('query.title');
    return page(isTitle ? [work(), work('10.1000/related', { title: ['A Result revisited'] })] : [work('10.1000/keyword')], 43729);
  } });
  const keyword = await service.search({ query: 'A Result' });
  assert.equal(keyword.mode, 'keyword'); assert.equal(keyword.total, 43729); assert.equal(keyword.pageSize, 20); assert.equal(keyword.checkedCandidates, undefined);
  assert.deepEqual(await service.search({ query: 'A Result', mode: 'keyword' }), keyword); assert.equal(calls, 1);
  now += 500;
  const exact = await service.search({ query: 'A Result', mode: 'title' });
  assert.equal(exact.total, 1); assert.equal(exact.mode, 'title'); assert.equal(exact.checkedCandidates, 2); assert.equal(exact.pageSize, 100); assert.equal(calls, 2);
  assert.deepEqual(await service.search({ query: 'A Result', mode: 'title' }), exact);
  assert.deepEqual(await service.search({ query: 'A Result', mode: 'keyword' }), keyword);
  exact.items[0].metadata.title = 'injected';
  assert.equal((await service.search({ query: 'A Result', mode: 'title' })).items[0].metadata.title, 'A Result'); assert.equal(calls, 2);
});

test('title cache invalidates when keyword search changes the title for the same DOI', async () => {
  let now = NOW; let calls = 0;
  const service = new AcademicSearchService({ now: () => now, fetchImpl: async input => {
    calls++; const url = new URL(input);
    return page([work('10.1000/shared', { title: [url.searchParams.has('query.title') && calls === 1 ? 'A Result' : 'Unrelated title'] })], 43729);
  } });
  const exact = await service.search({ query: 'A Result', mode: 'title' });
  assert.equal(exact.total, 1); assert.equal(exact.items[0].metadata.title, 'A Result');
  now += 500;
  const keyword = await service.search({ query: 'A Result', mode: 'keyword' });
  assert.equal(keyword.items[0].metadata.title, 'Unrelated title'); assert.equal(calls, 2);
  await assert.rejects(service.search({ query: 'A Result', mode: 'title' }), /节流/); assert.equal(calls, 2);
  now += 500;
  const refreshed = await service.search({ query: 'A Result', mode: 'title' });
  assert.equal(calls, 3); assert.equal(refreshed.total, 0); assert.deepEqual(refreshed.items, []);
  assert.equal(refreshed.mode, 'title'); assert.equal(refreshed.checkedCandidates, 1);
  assert.deepEqual(await service.search({ query: 'A Result', mode: 'title' }), refreshed); assert.equal(calls, 3);
});

test('title mode rejects other pages, punctuation-only titles and arbitrary request fields before fetch', async () => {
  let calls = 0; const service = new AcademicSearchService({ fetchImpl: async () => { calls++; return page(); } });
  for (const input of [
    { query: 'test', mode: 'title', page: 2 }, { query: 'test', mode: 'title', page: 50 },
    { query: 'test', mode: 'title', page: '1' }, { query: 'test', mode: 'title', page: null },
    { query: '—《》（），。！？ - . :', mode: 'title' }, { query: 'test', mode: 'other' }, { query: 'test', mode: null },
    { query: 'test', mode: 'title', body: {} }, { query: 'test', mode: 'title', url: 'https://evil.invalid' }
  ]) await assert.rejects(service.search(input), /参数无效/);
  assert.equal(calls, 0);
  const valid = await service.search({ query: 'A Result', mode: 'title', page: 1 }); assert.equal(valid.total, 1); assert.equal(calls, 1);
});

test('query and page bounds reject malformed renderer input before networking', async () => {
  let calls = 0; const service = new AcademicSearchService({ fetchImpl: async () => { calls++; return page(); } });
  for (const input of [null, [], '', {}, { query: '' }, { query: ' ' }, { query: 'a'.repeat(501) }, { query: 'x\n' }, { query: 1 }, { query: 'x', page: 0 }, { query: 'x', page: 51 }, { query: 'x', page: 1.2 }, { query: 'x', page: '1' }, { query: 'x', page: null }, { query: 'x', metadata: {} }]) await assert.rejects(service.search(input), /参数无效/);
  assert.equal(calls, 0);
  const accepted = await service.search({ query: 'a'.repeat(500), page: 50 }); assert.equal(accepted.page, 50);
  assert.throws(() => service.resolve({ id: '10.1000/example', metadata: {} }), /ID无效/);
  assert.throws(() => service.resolve('https://doi.org/10.1000/example'), /ID无效/);
});

test('missing fields stay absent and malformed records are skipped and deduplicated', async () => {
  const service = new AcademicSearchService({ fetchImpl: async () => page([null, {}, work('', {}), work('10.1000/no-title', { title: [] }), work('10.1000/minimal', { author: null, type: null, published: null, 'container-title': null, abstract: null }), work('10.1000/minimal', { author: [], type: 'unknown', published: { 'date-parts': [['2024']] }, 'container-title': [], abstract: null })], 10) });
  const result = await service.search({ query: 'test' }); assert.equal(result.items.length, 1); assert.equal(result.total, 10);
  assert.equal(result.items[0].metadata.year, null); assert.equal(result.items[0].metadata.authors, ''); assert.equal(result.items[0].metadata.venue, '');
  assert.equal(result.items[0].metadata.bibliography?.type, 'unknown'); assert.equal(result.items[0].metadata.bibliography?.version, 'unknown'); assert.equal(result.items[0].abstract, '');
});

test('preprints cannot inherit journal fields and DOI URL encodes path separators', async () => {
  const service = new AcademicSearchService({ fetchImpl: async () => page([work('10.1000/path/../paper%2f', { type: 'posted-content', volume: '8', issue: '1', page: '10', publisher: 'Journal Publisher' }), work('10.48550/arxiv.1234.56789')]) });
  const results = (await service.search({ query: 'test' })).items;
  for (const result of results) { assert.equal(result.metadata.venue, ''); assert.equal(result.metadata.bibliography?.type, 'preprint'); for (const field of ['volume', 'issue', 'pages', 'publisher'] as const) assert.equal(result.metadata.bibliography?.[field], ''); }
  assert.equal(results[0].url, 'https://doi.org/10.1000/path%2F..%2Fpaper%252f'); assert.equal(new URL(results[0].url).hostname, 'doi.org');
  assert.throws(() => academicDoiUrl('10.1000/..'), /DOI无效/);
});

test('malformed JSON envelopes and unsafe totals fail instead of inventing totals', async () => {
  for (const payload of [null, {}, { status: 'ok', message: { items: [] } }, { status: 'error', message: { 'total-results': 0, items: [] } }, ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '3', null].map(total => ({ status: 'ok', message: { 'total-results': total, items: [] } }))]) {
    await assert.rejects(new AcademicSearchService({ fetchImpl: async () => response(payload) }).search({ query: 'test' }), /响应结构无效/);
  }
  await assert.rejects(new AcademicSearchService({ fetchImpl: async () => new Response('{', { headers: { 'content-type': 'application/json' } }) }).search({ query: 'test' }), /有效JSON/);
  const empty = await new AcademicSearchService({ fetchImpl: async () => page([], Number.MAX_SAFE_INTEGER) }).search({ query: 'test' }); assert.equal(empty.total, Number.MAX_SAFE_INTEGER); assert.deepEqual(empty.items, []);
});

test('429 provides retry guidance without retries; redirects and non-JSON fail', async () => {
  let calls = 0; const limited = new AcademicSearchService({ fetchImpl: async () => { calls++; return response({}, { status: 429, headers: { 'retry-after': '30' } }); } });
  await assert.rejects(limited.search({ query: 'test' }), /429.*30秒/); assert.equal(calls, 1);
  for (const [res, expected] of [[new Response('', { status: 302, headers: { location: 'https://evil.invalid' } }), /重定向/], [new Response('<html/>', { headers: { 'content-type': 'text/html' } }), /类型无效/], [new Response('', { status: 500 }), /HTTP 500/]] as const) await assert.rejects(new AcademicSearchService({ fetchImpl: async () => res }).search({ query: 'test' }), expected);
});

test('both modes retain the 2MB stream and declared body limit', async () => {
  for (const mode of ['keyword', 'title'] as const) {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); controller.enqueue(new Uint8Array(1024 * 1024 + 1)); }, cancel() { cancelled = true; } });
    await assert.rejects(new AcademicSearchService({ fetchImpl: async () => new Response(stream, { headers: { 'content-type': 'application/json' } }) }).search({ query: 'test', mode }), /2MB/); assert.equal(cancelled, true);
    await assert.rejects(new AcademicSearchService({ fetchImpl: async () => new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '2097153' } }) }).search({ query: 'test', mode }), /2MB/);
  }
});

test('single local slot rejects busy searches; subsequent calls obey 500ms throttle', async () => {
  let now = NOW; let complete: (value: Response) => void = () => assert.fail('fetch not started');
  const service = new AcademicSearchService({ now: () => now, fetchImpl: () => new Promise(resolve => { complete = resolve; }) });
  const first = service.search({ query: 'first' }); await assert.rejects(service.search({ query: 'second' }), /查询忙/);
  complete(page()); await first; await assert.rejects(service.search({ query: 'second' }), /节流/);
  now += 500; const second = service.search({ query: 'second' }); complete(page()); await second;
});

test('successful page and empty results cache briefly and return detached objects', async () => {
  let now = NOW; let calls = 0; const service = new AcademicSearchService({ now: () => now, fetchImpl: async () => { calls++; return page(); } });
  const first = await service.search({ query: 'test' }); first.items[0].metadata.title = 'injected';
  const cached = await service.search({ query: 'test' }); assert.equal(calls, 1); assert.equal(cached.items[0].metadata.title, 'A Result');
  cached.items[0].metadata.title = 'mutated'; assert.equal(service.resolve(first.items[0].id).metadata.title, 'A Result');
  now += 60_001; await service.search({ query: 'test' }); assert.equal(calls, 2);
  let emptyCalls = 0; const empty = new AcademicSearchService({ fetchImpl: async () => { emptyCalls++; return page([]); } });
  await empty.search({ query: 'none' }); await empty.search({ query: 'none' }); assert.equal(emptyCalls, 1);
});

test('200-result LRU evicts stale IDs and invalidates pages referencing them', async () => {
  let now = NOW; let calls = 0;
  const service = new AcademicSearchService({ now: () => now, fetchImpl: async input => { calls++; const offset = Number(new URL(input).searchParams.get('offset')); return page(Array.from({ length: 20 }, (_, i) => work('10.1000/item-' + (offset + i))), 1000); } });
  for (let p = 1; p <= 10; p++) { await service.search({ query: 'test', page: p }); now += 500; }
  service.resolve('10.1000/item-0'); await service.search({ query: 'test', page: 11 }); now += 500;
  assert.equal(service.resolve('10.1000/item-0').id, '10.1000/item-0'); assert.throws(() => service.resolve('10.1000/item-1'), /不存在或已过期/);
  await service.search({ query: 'test', page: 1 }); assert.equal(calls, 12); assert.equal(service.resolve('10.1000/item-1').id, '10.1000/item-1');
});

test('timeout covers a fetch that ignores AbortSignal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'], now: NOW });
  for (const mode of ['keyword', 'title'] as const) {
    let signal: AbortSignal | null | undefined;
    const service = new AcademicSearchService({ fetchImpl: async (_, init) => { signal = init.signal; return new Promise<Response>(() => undefined); } });
    const pending = assert.rejects(service.search({ query: 'test', mode }), /超时/); t.mock.timers.tick(10_000); await pending; assert.equal(signal?.aborted, true);
  }
});

test('timeout also covers a stalled response stream and cancels its reader', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'], now: NOW }); let cancelled = false; let started = false;
  const stream = new ReadableStream<Uint8Array>({ pull() { started = true; }, cancel() { cancelled = true; } });
  const service = new AcademicSearchService({ fetchImpl: async () => new Response(stream, { headers: { 'content-type': 'application/json' } }) });
  const pending = assert.rejects(service.search({ query: 'test' }), /超时/); await Promise.resolve(); await Promise.resolve(); assert.equal(started, true);
  t.mock.timers.tick(10_000); await pending; assert.equal(cancelled, true);
});

test('cancel and close reject in-flight work and discard late responses', async () => {
  let now = NOW; let finish: (value: Response) => void = () => assert.fail('missing fetch');
  const service = new AcademicSearchService({ now: () => now, fetchImpl: () => new Promise(resolve => { finish = resolve; }) });
  const pending = assert.rejects(service.search({ query: 'test' }), /已取消/); service.cancel(); await pending;
  finish(page()); await Promise.resolve(); await Promise.resolve(); assert.throws(() => service.resolve('10.1000/example'), /不存在或已过期/);
  now += 500; const closed = assert.rejects(service.search({ query: 'test' }), /已取消/); service.close(); await closed;
  await assert.rejects(service.search({ query: 'test' }), /已关闭/); assert.throws(() => service.resolve('10.1000/example'), /已关闭/); finish(page());
});

test('strict result validator rejects injected fields, mismatched sources, IDs and author data', async () => {
  const base = await fixture(); assert.deepEqual(validateAcademicSearchResult(base), base);
  for (const patch of [{ id: '10.1000/other' }, { source: 'manual' }, { url: 'https://doi.org.evil.invalid/10.1000/example' }, { pdfUrl: 'https://evil.invalid/x.pdf' }, { retrievedAt: 'yesterday' }, { abstract: 'a'.repeat(100_001) }, { abstract: '<img src=x>' }]) assert.throws(() => validateAcademicSearchResult({ ...base, ...patch }), /无效/);
  for (const patch of [{ titleSource: 'manual' }, { doi: '10.1000/other' }, { year: '2024' }, { year: 2200 }, { year: 1799 }, { title: '' }, { title: 'x'.repeat(501) }, { authors: 'Someone else' }, { injected: true }]) assert.throws(() => validateAcademicSearchResult({ ...base, metadata: { ...base.metadata, ...patch } }), /无效/);
  for (const patch of [{ source: 'manual' }, { sourceUrl: 'https://evil.invalid' }, { retrievedAt: '2026-01-02T00:00:00.000Z' }, { authors: [{ literal: 'Ada', given: 'Ada' }] }, { authors: [{ family: 'x'.repeat(201) }] }, { authors: Array.from({ length: 101 }, () => ({ family: 'A' })) }, { version: 'preprint' }, { type: 'preprint', version: 'preprint' }]) assert.throws(() => validateAcademicSearchResult({ ...base, metadata: { ...base.metadata, bibliography: { ...base.metadata.bibliography, ...patch } } }), /无效/);
});

test('saved reference UUID is distinct from DOI and timestamps are canonical', async () => {
  const result = await fixture(); const base = { id: 'b0bb6294-1c14-4d14-9e86-b09715f96e81', result, savedAt: result.retrievedAt };
  assert.equal(validateSavedReference(base).id, base.id);
  for (const patch of [{ id: result.id }, { savedAt: '2025-12-31T23:59:59.000Z' }, { savedAt: '2026-02-30T00:00:00.000Z' }, { savedAt: '2026-01-01' }, { savedAt: '2026-01-01T00:00:00.000+00:00' }, { extra: true }]) assert.throws(() => validateSavedReference({ ...base, ...patch }), /无效/);
});
