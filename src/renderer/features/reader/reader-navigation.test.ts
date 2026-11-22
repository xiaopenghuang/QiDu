import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReaderNavigationGate } from './reader-navigation';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function activeGate() { const gate = createReaderNavigationGate(); gate.setAvailable(true); return gate; }

test('hidden or blocked readers cannot begin or apply navigation', () => {
  const gate = createReaderNavigationGate(); assert.equal(gate.begin(), null);
  gate.setAvailable(true); const request = gate.begin()!; assert.equal(gate.isCurrent(request), true);
  gate.setAvailable(false); assert.equal(gate.begin(), null); assert.equal(gate.isCurrent(request), false);
});

test('slow outline completion cannot change the anchor after switching tabs or returning to the library', async () => {
  const gate = activeGate(); const destination = deferred<number>(); const request = gate.begin()!; let page = 76;
  const completion = destination.promise.then(next => { if (gate.isCurrent(request)) page = next; });
  gate.setAvailable(false); destination.resolve(123); await completion; assert.equal(page, 76);
});

test('reactivating A after A to B to A does not revive a pending outline request', async () => {
  const gate = activeGate(); const destination = deferred<number>(); const request = gate.begin()!; let page = 76;
  const completion = destination.promise.then(next => { if (gate.isCurrent(request)) page = next; });
  gate.setAvailable(false); gate.setAvailable(true); destination.resolve(123); await completion;
  assert.equal(page, 76); assert.equal(gate.isCurrent(gate.begin()!), true);
});

test('a newer explicit navigation supersedes older directory resolution', async () => {
  const gate = activeGate(); const destination = deferred<number>(); const old = gate.begin()!; let page = 76;
  const completion = destination.promise.then(next => { if (gate.isCurrent(old)) page = next; });
  const current = gate.begin()!; if (gate.isCurrent(current)) { page = 77; gate.invalidate(); }
  destination.resolve(123); await completion; assert.equal(page, 77);
});

test('availability must be checked again after a delayed discard confirmation', async () => {
  const gate = activeGate(); const confirm = deferred<boolean>(); const request = gate.begin()!; let clears = 0;
  const completion = confirm.promise.then(allowed => { if (allowed && gate.isCurrent(request)) clears++; });
  gate.setAvailable(false); gate.setAvailable(true); confirm.resolve(true); await completion; assert.equal(clears, 0);
});

test('unchanged availability preserves the current request while newest outline wins', () => {
  const gate = activeGate(); const old = gate.begin()!; gate.setAvailable(true); assert.equal(gate.isCurrent(old), true);
  const next = gate.begin()!; assert.equal(gate.isCurrent(old), false); assert.equal(gate.isCurrent(next), true);
});

test('healthy worker and confirmation completions apply once and mutation invalidation cancels older work', async () => {
  const gate = activeGate(); const worker = deferred<number>(); const confirm = deferred<boolean>(); const request = gate.begin()!; let page = 76; let clears = 0;
  const completion = (async () => { const next = await worker.promise; if (!gate.isCurrent(request)) return;
    const allowed = await confirm.promise; if (!allowed || !gate.isCurrent(request)) return; page = next; clears++; gate.invalidate(); })();
  worker.resolve(123); confirm.resolve(true); await completion; assert.equal(page, 123); assert.equal(clears, 1);
  const pending = gate.begin()!; gate.invalidate(); assert.equal(gate.isCurrent(pending), false);
});
