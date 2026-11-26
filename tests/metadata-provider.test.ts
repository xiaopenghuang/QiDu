import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { MetadataProviderService, validateMetadataProviderOptions } from '../src/main/metadata/metadata-provider';
import { MetadataProviderCache, METADATA_CACHE_TTL_MS, METADATA_CACHE_LIMIT } from '../src/main/metadata/metadata-provider-cache';
import { pickAutomaticMetadata, type CrossrefFetch } from '../src/main/metadata/metadata';
import { resolveMetadataProviderQuery } from '../src/main/metadata/metadata-query-policy';
import type { MetadataLookup, Paper } from '../src/shared/contracts';
const title = 'Reliable Research Methods';
function response(doi = '10.1234/methods'): Response { return new Response(JSON.stringify({ status: 'ok', message: { DOI: doi, title: [title], type: 'journal-article', author: [{ given: 'Ada', family: 'Lovelace' }], 'container-title': ['Research Journal'], published: { 'date-parts': [[2020]] } } }), { headers: { 'content-type': 'application/json' } }); }
function temp(): { root: string; path: string } { const root = mkdtempSync(join(tmpdir(), 'qidu-provider-')); return { root, path: join(root, 'cache.sqlite') }; }
test('SQLite cache survives service restart, canonicalizes DOI/title, serves offline fresh/stale without fetch', async () => {
  const t = temp(); let now = 1800000000000, count = 0;
  const fetcher: CrossrefFetch = async () => { count++; return response(); };
  let service = new MetadataProviderService(t.path, { fetch: fetcher, now: () => now });
  try {
    const first = await service.lookup({ doi: 'https://doi.org/10.1234/METHODS', title }, { provider: 'crossref' }); assert.equal(first.cache, 'network'); assert.equal(count, 1); assert.equal(first.cachedAt, new Date(now).toISOString()); assert.equal(first.expiresAt, new Date(now + METADATA_CACHE_TTL_MS).toISOString());
    service.close(); service = new MetadataProviderService(t.path, { fetch: fetcher, now: () => now });
    const second = await service.lookup({ doi: '10.1234/methods', title: 'RELIABLE research: METHODS' }, { provider: 'crossref', online: false, refresh: true });
    assert.equal(second.cache, 'fresh'); assert.equal(count, 1); assert.ok(second.cachedAt); second.candidates[0].title = 'mutation';
    now += METADATA_CACHE_TTL_MS;
    const stale = await service.lookup({ doi: '10.1234/methods', title }, { provider: 'crossref', online: false }); assert.equal(stale.cache, 'stale'); assert.equal(stale.candidates[0].title, title); assert.ok(stale.warnings?.length); assert.equal(pickAutomaticMetadata(stale.candidates[0], stale), null); assert.equal(count, 1);
    assert.ok(stale.notices?.some(n => n.includes('crossref') && n.includes(stale.cachedAt!)));
    await service.lookup({ doi: '10.1234/methods', title }, { provider: 'crossref' }); assert.equal(count, 2);
    await service.lookup({ doi: '10.1234/methods', title }, { provider: 'crossref', refresh: true }); assert.equal(count, 3);
    const miss = await service.lookup({ doi: '10.1234/other' }, { online: false }); assert.equal(miss.cache, 'miss'); assert.equal(miss.candidates.length, 0); assert.equal(count, 3);
  } finally { service.close(); rmSync(t.root, { recursive: true, force: true }); }
});
test('provider/title/full DOI identity and parser version do not collide; explicit selection routes only allowed endpoints', async () => {
  const t = temp(), calls: string[] = [];
  const service = new MetadataProviderService(t.path, { fetch: async url => { calls.push(url); return new URL(url).hostname === 'api.crossref.org' ? response() : new Response(JSON.stringify({ results: [{ id: 'https://openalex.org/W1', title, type: 'article', doi: 'https://doi.org/10.1234/methods', publication_year: 2020, authorships: [{ author: { display_name: 'Ada Lovelace' } }], primary_location: { version: 'publishedVersion', source: { display_name: 'Research Journal' } }, locations: [], biblio: {} }] }), { headers: { 'content-type': 'application/json' } }); } });
  try {
    await service.lookup({ doi: '10.1234/methods', title }, { provider: 'crossref' });
    const otherTitle = await service.lookup({ doi: '10.1234/methods', title: 'A Completely Different Study' }, { provider: 'crossref', online: false }); assert.equal(otherTitle.cache, 'miss');
    assert.equal((await service.lookup({ doi: '10.1234/methods', title }, { provider: 'auto', online: false })).cache, 'miss');
    const open = await service.lookup({ doi: '10.1234/methods', title }, { provider: 'openalex' }); assert.equal(open.source, 'openalex'); assert.equal(new URL(calls[1]).hostname, 'api.openalex.org'); assert.equal(calls.length, 2);
    await assert.rejects(service.lookup({ doi: '10.1234/methods' }, { provider: 'openalex' }), /完整题名/);
    const db = new DatabaseSync(t.path); db.prepare('UPDATE metadata_cache SET cache_key = cache_key || ?').run('-old-parser'); db.close();
    assert.equal((await service.lookup({ doi: '10.1234/methods', title }, { provider: 'crossref', online: false })).cache, 'miss');
  } finally { service.close(); rmSync(t.root, { recursive: true, force: true }); }
});
test('only positive validated results enter SQLite; corrupted cache is removed; LRU max200', () => {
  const t = temp(), cache = new MetadataProviderCache(t.path), now = 1800000000000;
  const result: MetadataLookup = { source: 'crossref', query: '10.1234/methods', candidates: [{ title, authors: 'Ada', year: 2020, doi: '10.1234/methods', venue: 'Research Journal' }] };
  try {
    assert.equal(cache.put('empty', { ...result, candidates: [] }, now), false); assert.equal(cache.put('warning', { ...result, warnings: ['identity mismatch'] }, now), false);
    assert.equal(cache.put('bad-author', { ...result, candidates: [{ ...result.candidates[0], bibliography: { type: 'article-journal', version: 'published', authors: [{ literal: 'Group', given: 'bad' }], volume: '', issue: '', pages: '', publisher: '', url: '' } }] }, now), false);
    for (let n = 0; n <= METADATA_CACHE_LIMIT; n++) assert.equal(cache.put('key' + n, result, now + n), true);
    const db = new DatabaseSync(t.path); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM metadata_cache').get()?.n, METADATA_CACHE_LIMIT); assert.equal(cache.get('key0', now + 201), null);
    db.prepare('UPDATE metadata_cache SET payload = ? WHERE cache_key = ?').run('{invalid', 'key200'); assert.equal(cache.get('key200', now + 201), null); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM metadata_cache').get()?.n, 199); db.close();
  } finally { cache.close(); rmSync(t.root, { recursive: true, force: true }); }
});
test('concurrent lookup deduplicates; reset and close invalidate in-flight response and prevent re-population', async () => {
  const t = temp(); let release: ((value: Response) => void) | undefined; let count = 0;
  const service = new MetadataProviderService(t.path, { fetch: () => { count++; return new Promise(resolve => { release = resolve; }); } });
  try {
    const one = service.lookup({ doi: '10.1234/methods' }); const two = service.lookup({ doi: '10.1234/methods' }); assert.equal(count, 1);
    service.reset(); release!(response()); await assert.rejects(one, /重置或关闭/); await assert.rejects(two, /重置或关闭/);
    assert.equal((await service.lookup({ doi: '10.1234/methods' }, { online: false })).cache, 'miss');
    const three = service.lookup({ doi: '10.1234/methods' }); service.close(); release!(response()); await assert.rejects(three, /重置或关闭/); service.close();
  } finally { service.close(); rmSync(t.root, { recursive: true, force: true }); }
});
test('online never falls back to expired cache on network error; invalid options/queries rejected even offline', async () => {
  const t = temp(); let now = 1800000000000, fail = false;
  const service = new MetadataProviderService(t.path, { now: () => now, fetch: async () => { if (fail) throw new Error('offline transport'); return response(); } });
  try {
    await service.lookup({ doi: '10.1234/methods' }); now += METADATA_CACHE_TTL_MS; fail = true;
    await assert.rejects(service.lookup({ doi: '10.1234/methods' }), /offline transport/);
    assert.equal((await service.lookup({ doi: '10.1234/methods' }, { online: false })).cache, 'stale');
    for (const o of [null, { online: 'false' }, { refresh: 1 }, { provider: 'evil' }, { path: '/arbitrary' }]) assert.throws(() => validateMetadataProviderOptions(o));
    await assert.rejects(service.lookup({ doi: 'not-a-doi' }, { online: false })); await assert.rejects(service.lookup({ title: 'https://evil.test/' }, { online: false }));
  } finally { service.close(); rmSync(t.root, { recursive: true, force: true }); }
});
test('trusted provider policy retains old DOI priority, requires OpenAlex title, and only supplements arxiv auto', async () => {
  const paper: Paper = { id: 'p', title, bibliographicTitle: title, titleSource: 'crossref', authors: '', year: null, doi: '10.1234/methods', venue: '', filename: 'unsafe-file.pdf', sha256: 'a'.repeat(64), tags: [], collectionId: null, starred: false, status: 'unread', addedAt: '', updatedAt: '', pageCount: 1, lastPage: 1 };
  const extract = async () => { throw new Error('should not extract'); };
  assert.deepEqual(await resolveMetadataProviderQuery(paper, undefined, extract, 'auto'), { doi: paper.doi });
  assert.deepEqual(await resolveMetadataProviderQuery(paper, undefined, extract, 'openalex'), { doi: paper.doi, title });
  assert.deepEqual(await resolveMetadataProviderQuery({ ...paper, doi: '10.48550/arxiv.2006.16236' }, undefined, extract, 'auto'), { doi: '10.48550/arxiv.2006.16236', title });
  assert.deepEqual(await resolveMetadataProviderQuery({ ...paper, doi: 'https://doi.org/10.48550/arXiv.2006.16236' }, undefined, extract, 'auto'), { doi: 'https://doi.org/10.48550/arXiv.2006.16236', title });
  await assert.rejects(resolveMetadataProviderQuery({ ...paper, title: 'unsafe-file', bibliographicTitle: 'unsafe-file', titleSource: 'filename' }, undefined, async () => ({ title: '', authors: '', year: null, doi: '', venue: '' }), 'openalex'), /可靠题名/);
});
