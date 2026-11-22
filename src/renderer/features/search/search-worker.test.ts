import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { MAX_PAGE_TEXT, MAX_SEARCH_MATCHES } from './matching';
import type { SearchWorkerReply, SearchWorkerRequest } from './search-worker-protocol';

test('browser worker entry bundles without DOM/PDF and searches Unicode in a separate thread', { timeout: 10000 }, async () => {
  const output = await build({ entryPoints: [fileURLToPath(new URL('./search-worker.ts', import.meta.url))], bundle: true, write: false, platform: 'browser', format: 'iife', target: 'es2022' });
  assert.equal(output.outputFiles.length, 1);
  const bootstrap = "const { parentPort } = require('node:worker_threads'); globalThis.postMessage = data => parentPort.postMessage(data); parentPort.on('message', data => globalThis.onmessage({ data }));";
  const worker = new Worker(bootstrap + output.outputFiles[0].text, { eval: true });
  const replies: SearchWorkerReply[] = [];
  const waiters = new Set<() => void>();
  let workerError: Error | null = null;
  worker.on('message', (reply: SearchWorkerReply) => { replies.push(reply); for (const notify of waiters) notify(); });
  worker.on('error', error => { workerError = error; for (const notify of waiters) notify(); });
  const waitFor = async (predicate: (reply: SearchWorkerReply) => boolean): Promise<SearchWorkerReply> => {
    while (true) {
      if (workerError) throw workerError;
      const reply = replies.find(predicate); if (reply) return reply;
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => { waiters.delete(notify); reject(new Error('Isolated PDF search worker did not reply within 5 seconds.')); }, 5000);
        const notify = () => { clearTimeout(timeout); waiters.delete(notify); resolve(); }; waiters.add(notify);
      });
    }
  };
  const send = (message: SearchWorkerRequest) => worker.postMessage(message);
  try {
    send({ type: 'load', pages: [{ page: 1, text: 'İ'.repeat(MAX_PAGE_TEXT - 1) + 'Z' }] });
    assert.deepEqual(await waitFor(reply => reply.type === 'loaded'), { type: 'loaded', hasText: true });
    send({ type: 'query', id: 1, term: 'missing' }); send({ type: 'query', id: 2, term: 'i' }); send({ type: 'query', id: 3, term: 'z' });
    assert.deepEqual(await waitFor(reply => reply.type === 'matches' && reply.id === 3), { type: 'matches', id: 3, matches: [{ page: 1, start: MAX_PAGE_TEXT - 1, end: MAX_PAGE_TEXT }] });
    assert.equal(replies.some(reply => reply.type === 'matches' && (reply.id === 1 || reply.id === 2)), false);
    send({ type: 'query', id: 4, term: '\u0307' });
    const marks = await waitFor(reply => reply.type === 'matches' && reply.id === 4);
    assert.equal(marks.type, 'matches');
    if (marks.type === 'matches') { assert.equal(marks.matches.length, MAX_SEARCH_MATCHES); assert.deepEqual(marks.matches[0], { page: 1, start: 0, end: 1 }); assert.deepEqual(marks.matches.at(-1), { page: 1, start: MAX_SEARCH_MATCHES - 1, end: MAX_SEARCH_MATCHES }); }
  } finally { await worker.terminate(); }
});
