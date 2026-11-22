import test from 'node:test';
import assert from 'node:assert/strict';
import { createPdfSearchGate, createPdfSearchPublication } from './search-session';
import { createPdfSearchWorkerClient, type PdfSearchWorkerPort } from './search-worker-client';
import type { SearchWorkerReply, SearchWorkerRequest } from './search-worker-protocol';

function fakePort() {
  const sent: SearchWorkerRequest[] = []; let terminated = 0;
  const port: PdfSearchWorkerPort = {
    onmessage: null, onerror: null,
    postMessage(message) { sent.push(message); },
    terminate() { terminated++; },
  };
  return { port, sent, reply(data: SearchWorkerReply) { port.onmessage?.({ data }); }, terminated: () => terminated };
}

test('query, document and active A → B → A invalidate already captured publications', () => {
  const gate = createPdfSearchGate(); const first = {}; const second = {};
  const update = (document: object | null, active = true, blocked = false, term = 'A') => gate.update({ document, active, blocked, term });
  update(first); const initial = gate.capture(); assert.equal(gate.isCurrent(initial), true);
  update(first, true, false, 'B'); update(first); assert.equal(gate.isCurrent(initial), false);
  const query = gate.capture(); update(second); update(first); assert.equal(gate.isCurrent(query), false);
  const document = gate.capture(); update(first, false); update(first); assert.equal(gate.isCurrent(document), false);
  const active = gate.capture(); update(first, true, true); assert.equal(gate.isCurrent(active), false); assert.equal(gate.isEligible(), false);
  update(first); assert.equal(gate.isCurrent(active), false); assert.equal(gate.isCurrent(gate.capture()), true);
  update(null); assert.equal(gate.isEligible(), false);
});

test('blocked publication preserves exact term, matches, progress and active-derived index', () => {
  const before = { term: 'reading', matches: [{ page: 3, start: 2, end: 9 }], progress: 3, hasText: true, state: 'ready' };
  const queued = { term: 'new query', matches: [{ page: 9, start: 0, end: 1 }], progress: 9, hasText: false, state: 'loading' };
  const publication = createPdfSearchPublication(before);
  assert.equal(publication.read(queued, true), before); assert.equal(publication.read(queued, true).matches[0].page, 3);
  assert.equal(publication.read(queued, false), queued);
});

test('hidden teardown plus synchronous generation rejects a queued old reply after reactivation', () => {
  const first = fakePort(); const gate = createPdfSearchGate(); const document = {}; let publications = 0;
  gate.update({ document, active: true, blocked: false, term: 'A' }); const token = gate.capture();
  const oldClient = createPdfSearchWorkerClient(first.port, { onLoaded: () => {}, onError: assert.fail });
  oldClient.search('A', () => { if (gate.isCurrent(token)) publications++; }); first.reply({ type: 'loaded', hasText: true });
  const queued = first.port.onmessage; gate.update({ document, active: false, blocked: false, term: 'A' }); oldClient.dispose();
  gate.update({ document, active: true, blocked: false, term: 'A' }); queued?.({ data: { type: 'matches', id: 1, matches: [] } });
  assert.equal(publications, 0); assert.equal(first.terminated(), 1); assert.equal(gate.isCurrent(token), false);
});

test('worker adapter defers the latest query until load and rejects out-of-order ABA replies', () => {
  const fake = fakePort(); const published: number[] = []; let loaded = 0;
  const client = createPdfSearchWorkerClient(fake.port, { onLoaded: value => { if (value) loaded++; }, onError: assert.fail });
  client.load([{ page: 1, text: 'İ reading 阅读' }]);
  client.search('A', () => published.push(1)); client.search('B', () => published.push(2)); client.search('A', () => published.push(3));
  assert.equal(fake.sent.length, 1); fake.reply({ type: 'loaded', hasText: true }); assert.equal(loaded, 1);
  assert.deepEqual(fake.sent[1], { type: 'query', id: 3, term: 'A' });
  fake.reply({ type: 'matches', id: 1, matches: [] }); fake.reply({ type: 'matches', id: 2, matches: [] }); assert.deepEqual(published, []);
  fake.reply({ type: 'matches', id: 3, matches: [] }); assert.deepEqual(published, [3]);
  client.dispose(); client.dispose(); assert.equal(fake.terminated(), 1); assert.equal(fake.port.onmessage, null); assert.equal(fake.port.onerror, null);
});

test('loaded callbacks can dispatch a new query once and terminated work cannot publish', () => {
  const fake = fakePort(); const errors: string[] = []; let publications = 0;
  const client = createPdfSearchWorkerClient(fake.port, { onLoaded: () => client.search('latest', () => publications++), onError: error => errors.push(error) });
  client.search('old', () => publications++); fake.reply({ type: 'loaded', hasText: true });
  assert.deepEqual(fake.sent, [{ type: 'query', id: 2, term: 'latest' }]);
  fake.reply({ type: 'error', id: 1, error: 'stale' }); assert.deepEqual(errors, []);
  const queued = fake.port.onmessage; client.dispose(); queued?.({ data: { type: 'matches', id: 2, matches: [] } });
  assert.equal(publications, 0); client.search('hidden', () => publications++); assert.equal(fake.sent.length, 1);
});
