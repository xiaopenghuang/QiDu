import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReaderPositionQueue, type ReaderPositionRequest, type ReaderPositionState } from './reader-position';

const position = (page: number): ReaderPositionRequest => ({ paperId: 'paper-a', page, pageCount: 40 });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(resolvePromise => { resolve = resolvePromise; });
  return { promise, resolve };
}

test('an empty queue flushes without creating a write', async () => {
  let writes = 0;
  const queue = createReaderPositionQueue(async () => { writes++; });
  await queue.flush();
  assert.equal(writes, 0);
});

test('rapid submissions stay sequential and latest success supersedes an earlier failure', async () => {
  const firstStarted = deferred(); const releaseFirst = deferred();
  const writes: number[] = []; const states: ReaderPositionState[] = [];
  let inFlight = 0; let maximum = 0;
  const queue = createReaderPositionQueue(async request => {
    writes.push(request.page); inFlight++; maximum = Math.max(maximum, inFlight);
    try {
      if (request.page === 1) { firstStarted.resolve(); await releaseFirst.promise; throw new Error('old failure'); }
    } finally { inFlight--; }
  }, state => { states.push(state); });
  const first = queue.submit(position(1));
  await firstStarted.promise;
  const second = queue.submit(position(2)); const third = queue.submit(position(3));
  const flushed = queue.flush();
  assert.deepEqual(writes, [1]);
  releaseFirst.resolve();
  await Promise.all([first, second, third, flushed]);
  assert.deepEqual(writes, [1, 2, 3]); assert.equal(maximum, 1);
  assert.deepEqual(states.map(state => [state.status, state.request.page]), [
    ['saving', 1], ['saving', 2], ['saving', 3], ['saved', 3],
  ]);
  await queue.flush(); assert.deepEqual(writes, [1, 2, 3]);
});

test('flush retries exactly the same latest request and a successful retry clears failure', async () => {
  const failure = new Error('write unavailable');
  const writes: ReaderPositionRequest[] = []; const states: ReaderPositionState[] = [];
  const queue = createReaderPositionQueue(async request => {
    writes.push(request); if (writes.length === 1) throw failure;
  }, state => { states.push(state); });
  await assert.doesNotReject(queue.submit(position(7)));
  assert.equal(states.at(-1)?.status, 'error');
  await queue.flush();
  assert.equal(writes.length, 2); assert.strictEqual(writes[0], writes[1]);
  assert.deepEqual(writes[1], position(7));
  assert.deepEqual(states.map(state => state.status), ['saving', 'error', 'saving', 'saved']);
  await queue.flush(); assert.equal(writes.length, 2);
});

test('persistent failure rejects flush with its exact error, and a later flush can retry again', async () => {
  const failure = new Error('disk full'); let attempts = 0;
  const queue = createReaderPositionQueue(async () => { attempts++; throw failure; });
  await queue.submit(position(5));
  await assert.rejects(queue.flush(), error => error === failure); assert.equal(attempts, 2);
  await assert.rejects(queue.flush(), error => error === failure); assert.equal(attempts, 3);
});

test('concurrent flush calls share one bounded retry instead of issuing duplicate writes', async () => {
  const started = deferred(); const released = deferred(); let attempts = 0;
  const queue = createReaderPositionQueue(async () => {
    attempts++;
    if (attempts === 1) throw new Error('first failure');
    started.resolve(); await released.promise;
  });
  await queue.submit(position(8));
  const first = queue.flush(); const second = queue.flush();
  assert.strictEqual(first, second);
  await started.promise; assert.equal(attempts, 2);
  released.resolve(); await Promise.all([first, second]); assert.equal(attempts, 2);
});

test('flush waits for an in-flight write before deciding whether to retry', async () => {
  const started = deferred(); const released = deferred(); let attempts = 0;
  const queue = createReaderPositionQueue(async () => {
    attempts++;
    if (attempts === 1) { started.resolve(); await released.promise; throw new Error('first failure'); }
  });
  const submitted = queue.submit(position(9)); await started.promise;
  const flushed = queue.flush(); assert.equal(attempts, 1);
  released.resolve(); await Promise.all([submitted, flushed]); assert.equal(attempts, 2);
});

test('a new successful request arriving during retry wins over the stale retry failure', async () => {
  const retryStarted = deferred(); const releaseRetry = deferred();
  const writes: number[] = []; const states: ReaderPositionState[] = [];
  const queue = createReaderPositionQueue(async request => {
    writes.push(request.page);
    if (request.page === 10) {
      if (writes.length === 2) { retryStarted.resolve(); await releaseRetry.promise; }
      throw new Error('old request failure');
    }
  }, state => { states.push(state); });
  await queue.submit(position(10));
  const flushed = queue.flush(); await retryStarted.promise;
  const newer = queue.submit(position(11)); releaseRetry.resolve();
  await Promise.all([flushed, newer]);
  assert.deepEqual(writes, [10, 10, 11]);
  assert.equal(states.at(-1)?.status, 'saved'); assert.equal(states.at(-1)?.request.page, 11);
  assert.equal(states.filter(state => state.status === 'error').length, 1);
});

test('latest failure is retried, not an older failed request waiting ahead of it', async () => {
  const writes: number[] = [];
  const queue = createReaderPositionQueue(async request => {
    writes.push(request.page); throw new Error('write unavailable');
  });
  await Promise.all([queue.submit(position(12)), queue.submit(position(13))]);
  await assert.rejects(queue.flush(), /write unavailable/);
  assert.deepEqual(writes, [12, 13, 13]);
});

test('request fields are captured at submission rather than read from a mutable caller later', async () => {
  const writes: ReaderPositionRequest[] = [];
  const queue = createReaderPositionQueue(async request => { writes.push(request); });
  const request = { paperId: 'paper-a', page: 14, pageCount: 40 };
  const submitted = queue.submit(request);
  request.paperId = 'replacement'; request.page = 20; request.pageCount = 90;
  await submitted; await queue.flush();
  assert.deepEqual(writes, [position(14)]);
});

test('a dynamic API is read at execution and invalid documents skip retries without claiming saved', async () => {
  const writes: string[] = []; const states: ReaderPositionState[] = [];
  let writable = true;
  let save = async (request: ReaderPositionRequest) => { writes.push('old:' + request.page); };
  const queue = createReaderPositionQueue(async request => {
    if (!writable) return 'skipped';
    await save(request);
  }, state => { states.push(state); });
  const submitted = queue.submit(position(15));
  save = async request => { writes.push('new:' + request.page); throw new Error('removed document'); };
  await submitted;
  writable = false;
  await queue.flush(); await queue.flush();
  assert.deepEqual(writes, ['new:15']);
  assert.deepEqual(states.map(state => state.status), ['saving', 'error', 'saving', 'skipped']);
  assert.equal(states.some(state => state.status === 'saved'), false);
});

test('synchronously thrown save errors are recorded and do not poison subsequent submissions', async () => {
  const states: ReaderPositionState[] = [];
  const queue = createReaderPositionQueue(request => {
    if (request.page === 16) throw 'synchronous failure';
    return Promise.resolve();
  }, state => { states.push(state); });
  await queue.submit(position(16));
  const failure = states.at(-1);
  assert.equal(failure?.status, 'error');
  if (failure?.status === 'error') assert.equal(failure.error, 'synchronous failure');
  await queue.submit(position(17)); await queue.flush();
  assert.equal(states.at(-1)?.status, 'saved');
});

test('observer exceptions cannot poison persistence or produce an unhandled rejection', async () => {
  let writes = 0;
  const queue = createReaderPositionQueue(async () => { writes++; }, () => { throw new Error('observer failed'); });
  await queue.submit(position(18)); await queue.flush(); assert.equal(writes, 1);
});

test('ignored submit and failed flush promises remain observed internally', async () => {
  const unhandled: unknown[] = []; const failure = new Error('ignored failure'); let attempts = 0;
  const listener = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', listener);
  try {
    const queue = createReaderPositionQueue(async () => { attempts++; throw failure; });
    void queue.submit(position(19));
    void queue.flush();
    await new Promise<void>(resolve => { setImmediate(resolve); });
    assert.equal(attempts, 2); assert.deepEqual(unhandled, []);
    await assert.rejects(queue.flush(), error => error === failure);
  } finally { process.off('unhandledRejection', listener); }
});
