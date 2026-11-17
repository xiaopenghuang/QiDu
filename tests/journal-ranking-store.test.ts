import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JournalRanking, JournalRankingResult } from '../src/shared/contracts';
import { JournalRankingStore } from '../src/renderer/features/research/journal-ranking-store';

const ranking: JournalRanking = { venue: '钻采工艺', source: 'easyscholar', sourceUrl: 'https://www.easyscholar.cc/document/detail', retrievedAt: '2026-11-17T00:00:00Z', identity: 'name-query-unverified', warnings: [], metrics: [{ key: 'pku', label: '北大中文核心', value: '1', edition: null }] };
const paper = { id: 'paper-1', venue: '钻采工艺' };
test('list shares one local cache read per normalized journal and never requests online refresh', async () => {
  let calls = 0;
  const store = new JournalRankingStore({ journalRanking: async (_id, refresh) => { calls++; assert.equal(refresh, false); return { state: 'cached', ranking, message: '' }; } });
  await Promise.all([store.load(paper), store.load({ id: 'paper-2', venue: ' 钻采工艺 ' })]);
  await store.load(paper);
  assert.equal(calls, 1); assert.equal(store.get(' 钻采工艺 '), ranking); assert.equal(store.get('石油科学通报'), undefined);
});
test('online publication updates every subscriber and beats a late empty local read', async () => {
  let resolve: (value: JournalRankingResult) => void = () => {};
  const store = new JournalRankingStore({ journalRanking: () => new Promise(done => { resolve = done; }) });
  let notifications = 0;
  const unsubscribe = store.subscribe(paper.venue, () => { notifications++; });
  const load = store.load(paper);
  store.publish(paper.venue, ranking);
  resolve({ state: 'not-queried', ranking: null, message: '' }); await load;
  assert.equal(store.get(paper.venue), ranking); assert.equal(notifications, 1);
  unsubscribe(); store.publish(paper.venue, ranking); assert.equal(notifications, 1);
});
test('mismatched journal cannot populate the list, and failed reads can retry', async () => {
  let calls = 0;
  const store = new JournalRankingStore({ journalRanking: async () => { if (++calls === 1) throw new Error('read failed'); return { state: 'cached', ranking, message: '' }; } });
  await store.load(paper); assert.equal(store.get(paper.venue), undefined);
  await store.load(paper); assert.equal(store.get(paper.venue), ranking);
  store.publish('石油科学通报', ranking); assert.equal(store.get('石油科学通报'), undefined);
});
test('empty cache is shared without phantom badges and an explicit lookup can replace it', async () => {
  let calls = 0;
  const store = new JournalRankingStore({ journalRanking: async () => { calls++; return { state: 'not-queried', ranking: null, message: '' }; } });
  await store.load(paper); await store.load(paper);
  assert.equal(calls, 1); assert.equal(store.get(paper.venue), null);
  store.publish(paper.venue, ranking); assert.equal(store.get(paper.venue), ranking);
});
