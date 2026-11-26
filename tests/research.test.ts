import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { academicEngines, academicSearchUrl, publicationKind } from '../src/shared/research';
import { fetchJournalRanking, parseJournalRanking } from '../src/main/academic/journal-ranking';
import { ResearchService, type ResearchOptions } from '../src/main/academic/research';
import type { Paper } from '../src/shared/contracts';

function paper(): Paper {
  return { id: 'paper-1', title: 'Private title', bibliographicTitle: 'Private formal title', authors: 'Private Author', year: 2020, venue: 'Journal & Methods', doi: '10.1000/test',
    tags: ['private'], collectionId: null, starred: false, status: 'unread', filename: 'private.pdf', sha256: 'a'.repeat(64), addedAt: '2026-11-16', updatedAt: '2026-11-16', pageCount: 1, lastPage: 1,
    bibliography: { type: 'article-journal', version: 'published', authors: [], volume: '', issue: '', pages: '', publisher: '', url: '' } };
}
const payload = { code: 200, msg: 'SUCCESS', data: { officialRank: { all: { sci: 'Q1', ssci: 'Q2', sciUp: '计算机科学2区', sciBase: '工程技术2区', ccf: 'A', sciif: '8.9', unknown: 'Q1' }, select: { sci: 'Q4' } }, customRank: { rankInfo: [{ abbName: 'CCF' }], rank: ['TOP'] } } };
const chineseFixtures: Record<string, unknown> = JSON.parse(readFileSync(new URL('./fixtures/easyscholar-chinese.json', import.meta.url), 'utf8'));
function fixture(t: TestContext, fetchImpl: typeof fetch = async () => Response.json(payload), vault?: ResearchOptions['vault']) {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-research-')); let current = paper(); const urls: string[] = [];
  const services: ResearchService[] = [];
  const opts: ResearchOptions = { paper: id => { if (id !== current.id) throw new Error('missing'); return current; }, openExternal: async url => { urls.push(url); }, fetchImpl,
    vault: vault ?? { available: async () => true, encrypt: async value => Uint8Array.from(Buffer.from(value), byte => byte ^ 0x6f), decrypt: async value => Buffer.from(Uint8Array.from(value, byte => byte ^ 0x6f)).toString() } };
  const open = () => { const service = new ResearchService(dir, opts); services.push(service); return service; };
  const service = open(); t.after(() => { services.forEach(item => item.close()); rmSync(dir, { recursive: true, force: true }); });
  return { service, dir, urls, open, opts, current: () => current, change: (next: Paper) => { current = next; } };
}
function deferred<T>() { let resolve: (value: T) => void = () => {}; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

async function eventually(check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 6500;
  while (!await check()) {
    assert.ok(Date.now() < deadline, 'background query did not settle');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('automatic ranking shares journal cache and serializes different journals at provider rate', async t => {
  const calls: number[] = []; const published: string[] = [];
  const f = fixture(t, async () => { calls.push(Date.now()); return Response.json(payload); });
  f.opts.onRankingUpdated = ranking => { published.push(ranking.venue); };
  const papers = new Map([['paper-1', paper()], ['paper-2', { ...paper(), id: 'paper-2' }], ['paper-3', { ...paper(), id: 'paper-3', venue: 'Another Journal' }]]);
  f.opts.paper = id => { const value = papers.get(id); if (!value) throw new Error('missing'); return value; };
  await f.service.setKey('key');
  for (const id of papers.keys()) { f.service.enqueueRanking(id); f.service.enqueueRanking(id); }
  await eventually(() => published.length === 2);
  assert.equal(calls.length, 2); assert.ok(calls[1] - calls[0] >= 2990);
  assert.deepEqual(published, ['Journal & Methods', 'Another Journal']);
  assert.equal((await f.service.ranking('paper-2')).state, 'cached');
  f.service.close(); const next = f.open(); next.enqueueRanking('paper-1');
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(calls.length, 2);
});

test('automatic ranking skips missing credentials, unsupported publications and changed queued identities', async t => {
  let calls = 0; const f = fixture(t, async () => { calls++; return Response.json(payload); });
  f.service.enqueueRanking('paper-1'); await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(calls, 0);
  await f.service.setKey('key');
  for (const type of ['preprint', 'paper-conference', 'unknown'] as const) {
    f.change({ ...paper(), bibliography: { ...paper().bibliography!, type } }); f.service.enqueueRanking('paper-1');
  }
  f.change(paper()); f.service.enqueueRanking('paper-1'); f.change({ ...paper(), venue: 'Changed while queued' });
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(calls, 0);
  f.service.enqueueRanking('paper-1'); await eventually(async () => (await f.service.ranking('paper-1')).state === 'cached');
  assert.equal(calls, 1);
});

test('automatic empty or failed queries do not loop and reset prevents a late result from being cached', async t => {
  for (const empty of [true, false]) {
    let calls = 0; const f = fixture(t, async () => { calls++; if (!empty) throw new Error('offline'); return Response.json({ code: 200, data: null }); });
    await f.service.setKey('key'); f.service.enqueueRanking('paper-1'); await eventually(() => calls === 1);
    f.service.enqueueRanking('paper-1'); await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(calls, 1);
    assert.equal((await f.service.ranking('paper-1')).ranking, null);
  }
  const response = deferred<Response>(); let started = false, published = false;
  const f = fixture(t, async () => { started = true; return response.promise; });
  f.opts.onRankingUpdated = () => { published = true; };
  await f.service.setKey('key'); f.service.enqueueRanking('paper-1'); await eventually(() => started);
  f.service.resetAutomatic(); response.resolve(Response.json(payload));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(published, false); assert.equal((await f.service.ranking('paper-1')).ranking, null);
});

test('a correction during automatic lookup can retry the same journal after discarding the old identity', async t => {
  const first = deferred<Response>(); let calls = 0;
  const f = fixture(t, async () => ++calls === 1 ? first.promise : Response.json(payload));
  await f.service.setKey('key'); f.service.enqueueRanking('paper-1'); await eventually(() => calls === 1);
  f.change({ ...paper(), doi: '10.1000/corrected' }); f.service.enqueueRanking('paper-1');
  first.resolve(Response.json(payload));
  await eventually(async () => (await f.service.ranking('paper-1')).state === 'cached');
  assert.equal(calls, 2);
});

test('academic searches encode only a query on fixed HTTPS hosts', () => {
  for (const engine of academicEngines) {
    const url = new URL(academicSearchUrl({ engine: engine.id, query: 'transformer & 中文 # ? https://evil.test' }));
    assert.equal(url.protocol, 'https:'); assert.equal(url.hash, ''); assert.ok(!url.hostname.includes('evil'));
    assert.ok([...url.searchParams.values()].includes('transformer & 中文 # ? https://evil.test'));
  }
  for (const input of [null, [], {}, { engine: 'javascript:alert(1)', query: 'x' }, { engine: 'pubmed', query: '' }, { engine: 'arxiv', query: 'x'.repeat(501) }, { engine: 'arxiv', query: 'a\nb' }, { engine: 'arxiv', query: 'x', url: 'https://evil.test' }]) assert.throws(() => academicSearchUrl(input));
});
test('preprint identities win over polluted published details; conference is not journal', () => {
  const p = paper(); assert.equal(publicationKind(p), 'journal');
  for (const doi of ['10.48550/arxiv.1706.03762', 'https://doi.org/10.48550/arXiv.1706.03762', 'doi: 10.48550/arxiv.1706.03762']) assert.equal(publicationKind({ ...p, doi }), 'preprint');
  assert.equal(publicationKind({ ...p, bibliography: { ...p.bibliography!, type: 'preprint' } }), 'preprint');
  assert.equal(publicationKind({ ...p, bibliography: { ...p.bibliography!, version: 'unknown' } }), 'unknown');
  assert.equal(publicationKind({ ...p, bibliography: { ...p.bibliography!, type: 'paper-conference' } }), 'conference');
});
test('provider fields stay separate, source-labelled and edition-unknown; custom ranks ignored', () => {
  const rank = parseJournalRanking(payload, 'Journal', '2026-11-16T00:00:00Z');
  assert.equal(rank.identity, 'name-query-unverified'); assert.equal(rank.source, 'easyscholar');
  assert.deepEqual(rank.metrics.map(metric => [metric.key, metric.value]), [['sci', 'Q1'], ['ssci', 'Q2'], ['sciUp', '计算机科学2区'], ['sciBase', '工程技术2区'], ['ccf', 'A'], ['sciif', '8.9'], ['unknown', 'Q1']]);
  assert.equal(rank.metrics.at(-1)?.label, '其他评价（unknown）');
  assert.ok(rank.metrics.every(metric => metric.edition === null)); assert.match(rank.warnings.join(' '), /ISSN/);
  assert.equal(parseJournalRanking({ code: 200, data: null }, 'J', 'x').metrics.length, 0);
  assert.throws(() => parseJournalRanking({ code: 400, msg: 'secret' }, 'J', 'x'));
  assert.throws(() => parseJournalRanking({ code: 200, data: { publicationName: 'Other', officialRank: payload.data.officialRank } }, 'J', 'x'));
  assert.equal(parseJournalRanking({ code: 200, data: { officialRank: { all: { sci: '<script>', sciUp: 'x'.repeat(121), ssci: ['Q1'] } } } }, 'J', 'x').metrics.length, 0);
});
test('real Chinese journal response fields survive lookup and offline restart by venue', async t => {
  for (const venue of ['钻采工艺', '石油科学通报']) {
    let calls = 0;
    const f = fixture(t, async () => { calls++; return Response.json(chineseFixtures[venue]); });
    f.change({ ...paper(), venue });
    await f.service.setKey('fixture-secret');
    const fresh = await f.service.ranking('paper-1', true);
    assert.equal(fresh.state, 'updated');
    assert.deepEqual(fresh.ranking?.metrics.map(metric => [metric.key, metric.label, metric.value]), venue === '钻采工艺'
      ? [['pku', '北大中文核心', '1'], ['cju', '长江大学期刊分级', 'T3石油、天然气工业类'], ['xju', '新疆大学期刊分区', '四区']]
      : [['zhongguokejihexin', '中国科技核心期刊', '中国科技核心期刊']]);
    f.service.close();
    const next = f.open();
    assert.deepEqual((await next.ranking('paper-1')).ranking, fresh.ranking);
    f.change({ ...paper(), venue: 'Other journal' });
    assert.equal((await next.ranking('paper-1')).ranking, null);
    assert.equal(calls, 1);
  }
});
test('unrecognized official fields are bounded, labelled by source key and remain literal', () => {
  const all = { futureCatalog: 'T2', badValue: '<script>', nonString: 1, 'bad<key>': 'Q1', ...Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['catalog' + i, 'A'])) };
  const rank = parseJournalRanking({ code: 200, data: { officialRank: { all } } }, 'J', 'x');
  assert.equal(rank.metrics.length, 64);
  assert.ok(rank.metrics.every(metric => metric.key.startsWith('catalog') && metric.label === `其他评价（${metric.key}）`));
  const lone = parseJournalRanking({ code: 200, data: { officialRank: { all: { futureCatalog: 'T2' } } } }, 'J', 'x');
  assert.deepEqual(lone.metrics, [{ key: 'futureCatalog', label: '其他评价（futureCatalog）', value: 'T2', edition: null }]);
});
test('credential reflected in a new official field name is rejected', async () => {
  await assert.rejects(fetchJournalRanking('J', 'secretCatalog', new AbortController().signal,
    async () => Response.json({ code: 200, data: { officialRank: { all: { secretCatalog: 'A' } } } })), /返回内容无效/);
});
test('bounded extended ranking payload survives JSON escaping and cache restart', async t => {
  const all = Object.fromEntries(Array.from({ length: 64 }, (_, index) => ['catalog' + String(index).padStart(2, '0') + 'x'.repeat(55), '"'.repeat(120)]));
  assert.ok(JSON.stringify(all).length > 16000);
  const f = fixture(t, async () => Response.json({ code: 200, data: { officialRank: { all } } }));
  await f.service.setKey('fixture-secret');
  const fresh = await f.service.ranking('paper-1', true);
  assert.equal(fresh.ranking?.metrics.length, 64);
  f.service.close();
  assert.deepEqual((await f.open().ranking('paper-1')).ranking, fresh.ranking);
});
test('an empty first lookup does not claim to have preserved a previous result', async t => {
  const f = fixture(t, async () => Response.json({ code: 200, data: { officialRank: { all: {} } } }));
  await f.service.setKey('fixture-secret');
  const result = await f.service.ranking('paper-1', true);
  assert.equal(result.state, 'empty'); assert.equal(result.ranking, null);
  assert.doesNotMatch(result.message, /已保留/);
});
test('ranking network request has only venue and key, no redirects or private paper data', async t => {
  let calls = 0;
  const f = fixture(t, async (input, init) => { calls++; const url = new URL(String(input)); assert.equal(url.origin, 'https://www.easyscholar.cc'); assert.deepEqual([...url.searchParams.keys()], ['secretKey', 'publicationName']); assert.equal(url.searchParams.get('publicationName'), 'Journal & Methods'); assert.equal(init?.redirect, 'error'); assert.ok(init?.signal); assert.ok(!url.href.includes('Private')); return Response.json(payload); });
  assert.equal((await f.service.ranking('paper-1')).state, 'not-queried'); assert.equal((await f.service.ranking('paper-1', true)).state, 'not-configured'); assert.equal(calls, 0);
  const state = await f.service.setKey('private-secret-key'); assert.deepEqual(state, { easyScholarConfigured: true, secureStorageAvailable: true });
  assert.equal((await f.service.ranking('paper-1', true)).state, 'updated'); assert.equal(calls, 1);
  assert.equal((await f.service.ranking('paper-1')).state, 'cached'); assert.equal(calls, 1);
  assert.equal(readFileSync(join(f.dir, 'research.sqlite')).includes(Buffer.from('private-secret-key')), false);
  f.service.close(); const next = f.open(); assert.equal((await next.settings()).easyScholarConfigured, true); assert.equal((await next.ranking('paper-1')).ranking?.metrics[0].value, 'Q1');
});
test('legacy ranking caches are invalidated before IPC without decrypting or losing encrypted settings', async t => {
  for (const mode of ['configured', 'unavailable', 'no-key']) {
    let network = 0, decrypted = 0;
    const f = fixture(t, async () => { network++; return Response.json(payload); }, {
      available: async () => mode !== 'unavailable', encrypt: async () => new Uint8Array([1]),
      decrypt: async () => { decrypted++; throw new Error('must not decrypt legacy cache'); },
    });
    f.service.close();
    const db = new DatabaseSync(join(f.dir, 'research.sqlite'));
    const ciphertext = new Uint8Array([17, 31, 47]);
    if (mode !== 'no-key') db.prepare('INSERT INTO settings(id,ciphertext) VALUES(1,?)').run(ciphertext);
    const echo = 'echo: private%41%2Bkey (100%)';
    db.prepare('INSERT INTO ranks(venue_key,venue,fetched,payload) VALUES(?,?,?,?)')
      .run('journal & methods', 'Journal & Methods', '2026-11-16T00:00:00Z', JSON.stringify({ sci: echo }));
    db.exec('PRAGMA user_version=0'); db.close();
    const next = f.open();
    const cached = await next.ranking('paper-1');
    assert.equal(cached.state, 'not-queried', mode); assert.equal(cached.ranking, null);
    assert.ok(!JSON.stringify(cached).includes(echo));
    assert.equal((await next.settings()).easyScholarConfigured, mode !== 'no-key');
    assert.equal(network, 0); assert.equal(decrypted, 0); next.close();
    const stored = new DatabaseSync(join(f.dir, 'research.sqlite'));
    assert.equal(stored.prepare('SELECT COUNT(*) AS count FROM ranks').get()?.count, 0);
    assert.equal(stored.prepare('PRAGMA user_version').get()?.user_version, 1);
    const key = stored.prepare('SELECT ciphertext FROM settings WHERE id=1').get();
    if (mode !== 'no-key') assert.deepEqual(key?.ciphertext, ciphertext); else assert.equal(key, undefined);
    stored.close();
  }
});
test('validated post-upgrade ranking cache survives subsequent restarts and key removal', async t => {
  let network = 0; const f = fixture(t, async () => { network++; return Response.json(payload); });
  await f.service.setKey('private%41+key');
  const fresh = await f.service.ranking('paper-1', true); assert.equal(fresh.state, 'updated');
  f.service.close(); const next = f.open();
  assert.deepEqual((await next.ranking('paper-1')).ranking, fresh.ranking);
  await next.setKey(''); next.close(); const last = f.open();
  assert.equal((await last.ranking('paper-1')).state, 'cached');
  assert.deepEqual((await last.ranking('paper-1')).ranking, fresh.ranking); assert.equal(network, 1);
});
test('preprint, unknown and conference papers never query or inherit a journal cache', async t => {
  let calls = 0; const f = fixture(t, async () => { calls++; return Response.json(payload); });
  await f.service.setKey('key'); await f.service.ranking('paper-1', true); assert.equal(calls, 1);
  for (const type of ['preprint', 'paper-conference', 'unknown'] as const) {
    f.change({ ...paper(), bibliography: { ...paper().bibliography!, type } });
    const value = await f.service.ranking('paper-1', true); assert.equal(value.state, 'not-applicable'); assert.equal(value.ranking, null);
    await assert.rejects(f.service.openResource('letpub', 'paper-1')); assert.equal(calls, 1);
  }
});
test('offline refresh keeps cached values and hides secret-bearing network errors', async t => {
  let fail = false; const f = fixture(t, async () => { if (fail) throw new Error('https://secret-url?secretKey=private-secret-key'); return Response.json(payload); });
  await f.service.setKey('private-secret-key'); const first = await f.service.ranking('paper-1', true); f.service.close(); fail = true;
  const next = f.open(); const failed = await next.ranking('paper-1', true); assert.equal(failed.state, 'error'); assert.deepEqual(failed.ranking, first.ranking); assert.ok(!JSON.stringify(failed).includes('private-secret-key'));
});
test('changed venue/version during a query never writes a stale rank', async t => {
  const response = deferred<Response>(); const begun = deferred<void>();
  const f = fixture(t, async () => { begun.resolve(); return response.promise; }); await f.service.setKey('key');
  const pending = f.service.ranking('paper-1', true); await begun.promise;
  f.change({ ...paper(), venue: 'Another Journal' }); response.resolve(Response.json(payload));
  assert.equal((await pending).state, 'error'); assert.equal((await f.service.ranking('paper-1')).state, 'not-queried');
  f.change(paper()); assert.equal((await f.service.ranking('paper-1')).state, 'not-queried');
});
test('clearing a key cancels the in-flight lookup and persists no late response', async t => {
  const response = deferred<Response>(); const begun = deferred<void>(); const f = fixture(t, async () => { begun.resolve(); return response.promise; });
  await f.service.setKey('key'); const pending = f.service.ranking('paper-1', true); await begun.promise; await f.service.setKey(''); response.resolve(Response.json(payload));
  assert.equal((await pending).state, 'error'); assert.equal((await f.service.ranking('paper-1')).state, 'not-queried'); assert.equal((await f.service.settings()).easyScholarConfigured, false);
});
test('concurrent key writes cannot resurrect a key after deletion', async t => {
  const cipher = deferred<Uint8Array>(); const started = deferred<void>();
  const f = fixture(t, undefined, { available: async () => true, encrypt: async () => { started.resolve(); return cipher.promise; }, decrypt: async () => '' });
  const saving = f.service.setKey('old-key'); await started.promise; await f.service.setKey(''); cipher.resolve(new Uint8Array([1, 2])); await assert.rejects(saving, /已被更新/); assert.equal((await f.service.settings()).easyScholarConfigured, false);
});
test('unavailable secure storage refuses plaintext persistence; external resources remain available', async t => {
  const f = fixture(t, undefined, { available: async () => false, encrypt: async () => { throw new Error('not called'); }, decrypt: async () => { throw new Error('not called'); } });
  await assert.rejects(f.service.setKey('key'), /安全存储/); assert.equal((await f.service.settings()).easyScholarConfigured, false);
  await f.service.openResource('letpub', 'paper-1'); const url = new URL(f.urls[0]); assert.equal(url.hostname, 'www.letpub.com.cn'); assert.equal(url.searchParams.get('searchname'), 'Journal & Methods');
  await f.service.openResource('easyscholar'); await assert.rejects(f.service.openResource('https://evil.test')); await assert.rejects(f.service.openResource('easyscholar', 'paper-1'));
  await f.service.openAcademicSearch({ engine: 'pubmed', query: 'test' }); assert.equal(new URL(f.urls[2]).hostname, 'pubmed.ncbi.nlm.nih.gov');
  for (const key of ['a b', 'a\nb', 'a'.repeat(257)]) await assert.rejects(f.service.setKey(key));
  await assert.rejects(f.service.ranking('paper-1', 'true')); await assert.rejects(f.service.ranking({ id: 'paper-1' }));
});
test('provider credential echoes never reach IPC or plaintext ranking cache', async t => {
  const secret = 'private+secret/key'; let value = secret;
  const f = fixture(t, async () => Response.json({ code: 200, data: { officialRank: { all: { sci: value } } } }));
  await f.service.setKey(secret);
  const first = await f.service.ranking('paper-1', true); assert.equal(first.state, 'error'); assert.equal(first.ranking, null); assert.ok(!JSON.stringify(first).includes(secret));
  assert.equal((await f.service.ranking('paper-1')).state, 'not-queried'); f.service.close();
  value = 'echo: ' + encodeURIComponent(secret).replace(/%[0-9A-F]{2}/g, code => code.toLowerCase());
  const next = f.open(); assert.equal((await next.ranking('paper-1', true)).state, 'error'); next.close();
  const bytes = readFileSync(join(f.dir, 'research.sqlite')); assert.equal(bytes.includes(Buffer.from(secret)), false); assert.equal(bytes.includes(Buffer.from(value)), false);
});
test('malformed percent text cannot conceal encoded credential echoes from IPC or cache', async t => {
  const secret = 'private+secret/key';
  const encoded = encodeURIComponent(secret);
  const values = [
    'echo: ' + encoded + ' (100%)',
    'invalid % prefix: ' + encoded.replace(/%[0-9A-F]{2}/g, code => code.toLowerCase()),
    'echo: ' + encoded.replace('private', '%70rivate') + ' %FF',
  ];
  for (const value of values) {
    const f = fixture(t, async () => Response.json({ code: 200, data: { officialRank: { all: { sci: value } } } }));
    await f.service.setKey(secret);
    const result = await f.service.ranking('paper-1', true);
    assert.equal(result.state, 'error', value); assert.equal(result.ranking, null);
    assert.ok(!JSON.stringify(result).includes(secret)); assert.ok(!JSON.stringify(result).includes(value));
    assert.equal((await f.service.ranking('paper-1')).state, 'not-queried'); f.service.close();
    const next = f.open(); assert.equal((await next.ranking('paper-1')).state, 'not-queried'); next.close();
    const bytes = readFileSync(join(f.dir, 'research.sqlite'));
    assert.equal(bytes.includes(Buffer.from(secret)), false); assert.equal(bytes.includes(Buffer.from(value)), false);
  }
});
test('partly encoded keys containing literal percent bytes never reach IPC or cache', async t => {
  for (const [secret, value] of [['private%41+key', 'echo: private%41%2Bkey (100%)'], ['private%2F/key', 'private%2F%2fkey'], ['private%25%key', 'private%25%25key']]) {
    const f = fixture(t, async () => Response.json({ code: 200, data: { officialRank: { all: { sci: value } } } }));
    await f.service.setKey(secret);
    const result = await f.service.ranking('paper-1', true);
    assert.equal(result.state, 'error', value); assert.equal(result.ranking, null);
    assert.ok(!JSON.stringify(result).includes(secret)); assert.ok(!JSON.stringify(result).includes(value));
    assert.equal((await f.service.ranking('paper-1')).state, 'not-queried'); f.service.close();
    const next = f.open(); assert.equal((await next.ranking('paper-1')).state, 'not-queried'); next.close();
    const bytes = readFileSync(join(f.dir, 'research.sqlite'));
    assert.equal(bytes.includes(Buffer.from(secret)), false); assert.equal(bytes.includes(Buffer.from(value)), false);
  }
});
test('ordinary percent text remains displayable without changing its value', async () => {
  const value = 'Q1 (top 10%) / literal %FF';
  const ranking = await fetchJournalRanking('J', 'private+secret/key', new AbortController().signal,
    async () => Response.json({ code: 200, data: { officialRank: { all: { sci: value } } } }));
  assert.equal(ranking.metrics[0].value, value);
});
test('a failed old-venue request never returns stale cached rankings after identity changes', async t => {
  const response = deferred<Response>(); const begun = deferred<void>(); let failing = false;
  const f = fixture(t, async () => { if (!failing) return Response.json(payload); begun.resolve(); await response.promise; throw new Error('offline'); });
  await f.service.setKey('key'); await f.service.ranking('paper-1', true); f.service.close(); failing = true;
  const next = f.open(); const pending = next.ranking('paper-1', true); await begun.promise; f.change({ ...paper(), venue: 'Other Journal' }); response.resolve(Response.json({}));
  const result = await pending; assert.equal(result.state, 'error'); assert.equal(result.ranking, null); assert.match(result.message, /已变化/);
});
test('identity changes during key decryption prevent sending the old venue', async t => {
  const started = deferred<void>(); const key = deferred<string>(); let calls = 0;
  const f = fixture(t, async () => { calls++; return Response.json(payload); }, { available: async () => true, encrypt: async () => new Uint8Array([1]), decrypt: async () => { started.resolve(); return key.promise; } });
  await f.service.setKey('key'); const pending = f.service.ranking('paper-1', true); await started.promise; f.change({ ...paper(), venue: 'Other Journal' }); key.resolve('key');
  assert.equal((await pending).ranking, null); assert.equal(calls, 0);
});
test('provider response body is capped with and without a content-length header', async () => {
  const signal = new AbortController().signal;
  await assert.rejects(fetchJournalRanking('J', 'key', signal, async () => new Response('x', { headers: { 'content-length': '600000' } })), /响应无效/);
  await assert.rejects(fetchJournalRanking('J', 'key', signal, async () => new Response('x'.repeat(600000))), /响应过大/);
});
