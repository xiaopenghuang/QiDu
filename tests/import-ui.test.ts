import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Collection, ImportProgress, ImportReport } from '../src/shared/contracts';
import { attachExternalDropGuard, finalImportProgress, importCollectionId, importDropBlockReason, importReportSummary, isExternalFileDrag, partitionDroppedPdfs, startImportProgressPolling } from '../src/renderer/features/library/import-ui';
import { PAPER_DRAG_TYPE } from '../src/renderer/features/library/library-selection';

const transfer = (types: string[], files: File[] = []) => ({ types, files: Object.assign(files, { item: (index: number) => files[index] ?? null }) });
const dragEvent = (type: string, data = transfer(['Files'])) => Object.defineProperty(new Event(type, { cancelable: true }), 'dataTransfer', { value: data });
const progress = (batchId: string, state: ImportProgress['state'] = 'running'): ImportProgress => ({ batchId, state, total: 4, processed: 1, current: 'paper.pdf', report: { imported: 1, duplicates: 0, errors: [] } });
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function scheduler() {
  const queue: (() => void)[] = [];
  return { queue, schedule(next: () => void) { queue.push(next); return () => { const index = queue.indexOf(next); if (index >= 0) queue.splice(index, 1); }; }, next() { const callback = queue.shift(); assert.ok(callback); callback(); } };
}

test('external file detection handles protected dragover and excludes internal paper or text drags', () => {
  assert.equal(isExternalFileDrag(transfer(['Files'])), true);
  assert.equal(isExternalFileDrag(transfer([], [new File(['pdf'], 'one.pdf')])), true);
  assert.equal(isExternalFileDrag(transfer(['Files', PAPER_DRAG_TYPE])), false);
  assert.equal(isExternalFileDrag(transfer(['Files']), true), false);
  assert.equal(isExternalFileDrag(transfer(['text/uri-list', 'text/plain'])), false);
  assert.equal(isExternalFileDrag(null), false);
});

test('drop validation retains real File objects and reports empty, non-PDF and folder-like entries', () => {
  const pdf = new File(['%PDF'], 'PAPER.PDF', { type: '' });
  const wrong = new File(['text'], 'notpdf', { type: 'application/pdf' });
  const empty = new File([], 'empty.pdf');
  const result = partitionDroppedPdfs([pdf, wrong, empty, new File(['text'], 'file.pdf.txt'), new File([], 'folder')]);
  assert.deepEqual(result.files, [pdf]); assert.equal(result.files[0], pdf); assert.equal(result.errors.length, 4);
  assert.match(result.errors[0]!, /notpdf.*仅支持/); assert.match(result.errors[1]!, /empty.pdf.*为空/);
  assert.match(partitionDroppedPdfs([]).errors[0]!, /未找到本地文件/);
});

test('drop destination prefers the explicit topic without silently inheriting a stale topic', () => {
  const collections: Collection[] = [{ id: 'a', name: 'Topic A' }, { id: 'b', name: 'Topic B' }];
  assert.equal(importCollectionId('collection:a', undefined, collections), 'a');
  assert.equal(importCollectionId('collection:a', 'b', collections), 'b');
  assert.equal(importCollectionId('all', undefined, collections), null);
  assert.equal(importCollectionId('collection:deleted', undefined, collections), null);
  assert.equal(importCollectionId('collection:a', 'deleted', collections), null);
});

test('reader, dialogs, disabled targets, busy/saving and non-library targets never import', () => {
  const allowed = { reading: false, busy: false, saving: false, modal: false, targetBlocked: false, inDropZone: true };
  assert.equal(importDropBlockReason(allowed), null);
  for (const key of ['reading', 'busy', 'saving', 'modal', 'targetBlocked'] as const) assert.equal(typeof importDropBlockReason({ ...allowed, [key]: true }), 'string');
  assert.match(importDropBlockReason({ ...allowed, inDropZone: false })!, /文献列表或目标专题/);
});

test('global guard blocks browser navigation for files and URL drops including rejected targets', () => {
  const target = new EventTarget(); let drops = 0; let overs = 0; let leaves = 0;
  const stop = attachExternalDropGuard(target, { over: () => { overs++; }, drop: () => { drops++; }, leave: () => { leaves++; } });
  for (const data of [transfer(['Files']), transfer(['text/uri-list']), transfer([])]) {
    const over = dragEvent('dragover', data); const drop = dragEvent('drop', data);
    target.dispatchEvent(over); target.dispatchEvent(drop);
    assert.equal(over.defaultPrevented, true); assert.equal(drop.defaultPrevented, true);
  }
  assert.equal(overs, 3); assert.equal(drops, 3); assert.equal(leaves, 3);
  stop(); const after = dragEvent('drop'); target.dispatchEvent(after); assert.equal(after.defaultPrevented, false); assert.equal(drops, 3);
});

test('internal library and local text drags retain their existing handlers and never enter file import', () => {
  const target = new EventTarget(); let drops = 0; let overs = 0;
  const stop = attachExternalDropGuard(target, { over: () => { overs++; }, drop: () => { drops++; }, leave: () => {} });
  const internal = transfer([PAPER_DRAG_TYPE, 'Files']);
  const paperOver = dragEvent('dragover', internal); const paperDrop = dragEvent('drop', internal);
  target.dispatchEvent(paperOver); target.dispatchEvent(paperDrop);
  assert.equal(paperOver.defaultPrevented, false); assert.equal(paperDrop.defaultPrevented, false);
  const text = transfer(['text/plain']); const textOver = dragEvent('dragover', text); const textDrop = dragEvent('drop', text);
  target.dispatchEvent(new Event('dragstart')); target.dispatchEvent(textOver); target.dispatchEvent(textDrop);
  assert.equal(textOver.defaultPrevented, false); assert.equal(textDrop.defaultPrevented, false);
  assert.equal(overs, 0); assert.equal(drops, 0);
  target.dispatchEvent(dragEvent('drop')); assert.equal(drops, 1);
  target.dispatchEvent(new Event('dragstart')); target.dispatchEvent(new Event('dragend')); target.dispatchEvent(dragEvent('drop')); assert.equal(drops, 2);
  stop();
});

test('cancelled final reports retain successful papers and separate metadata queue from import cancellation', () => {
  const report: ImportReport = { imported: 2, duplicates: 1, errors: ['one failed'], paperIds: ['saved'], processed: 4, total: 12, cancelled: true };
  const final = finalImportProgress('current', report);
  assert.equal(final.state, 'cancelled'); assert.equal(final.processed, 4); assert.equal(final.total, 12); assert.equal(final.report, report);
  assert.match(importReportSummary(report), /已成功导入的文献保留/); assert.match(importReportSummary(report), /后台获取/);
  assert.equal(finalImportProgress('old', { imported: 1, duplicates: 2, errors: ['bad'] }).processed, 4);
});

test('polling is single-flight, ignores another batch, then stops on the current terminal report', async () => {
  const clock = scheduler(); const pending = deferred<ImportProgress | null>(); let reads = 0; const seen: ImportProgress[] = [];
  const stop = startImportProgressPolling({ batchId: 'current', read: () => { reads++; return reads === 1 ? pending.promise : Promise.resolve(progress('current', 'cancelled')); }, onProgress: value => seen.push(value), onError: assert.fail, schedule: clock.schedule });
  assert.equal(reads, 1); assert.equal(clock.queue.length, 0);
  pending.resolve(progress('previous')); await settle(); assert.equal(seen.length, 0); assert.equal(clock.queue.length, 1);
  clock.next(); await settle(); assert.equal(reads, 2); assert.equal(seen[0]?.state, 'cancelled'); assert.equal(clock.queue.length, 0);
  stop();
});

test('cleanup prevents late previous batch data or errors from leaking into the next import', async () => {
  const old = deferred<ImportProgress | null>(); const clock = scheduler(); const seen: string[] = []; const errors: string[] = [];
  const stopOld = startImportProgressPolling({ batchId: 'old', read: () => old.promise, onProgress: value => seen.push(value.batchId), onError: value => errors.push(value), schedule: clock.schedule });
  stopOld();
  const stopNew = startImportProgressPolling({ batchId: 'new', read: async () => progress('new', 'completed'), onProgress: value => seen.push(value.batchId), onError: value => errors.push(value), schedule: clock.schedule });
  old.resolve(progress('old')); await settle(); assert.deepEqual(seen, ['new']); assert.equal(errors.length, 0); assert.equal(clock.queue.length, 0); stopNew();
  const staleError = deferred<ImportProgress | null>();
  const stopError = startImportProgressPolling({ batchId: 'old-error', read: () => staleError.promise, onProgress: value => assert.fail('Unexpected progress: ' + value.batchId), onError: value => errors.push(value), schedule: clock.schedule });
  stopError(); staleError.reject(new Error('late failure')); await settle(); assert.equal(errors.length, 0); assert.equal(clock.queue.length, 0);
});

test('polling recovers from null or read failure and cleanup cancels queued work', async () => {
  const clock = scheduler(); const errors: string[] = []; let reads = 0;
  const stop = startImportProgressPolling({ batchId: 'current', read: async () => { reads++; if (reads === 2) throw new Error('IPC unavailable'); return null; }, onProgress: value => assert.fail('Unexpected progress: ' + value.batchId), onError: value => errors.push(value), schedule: clock.schedule });
  await settle(); clock.next(); await settle(); assert.match(errors[0]!, /IPC unavailable/);
  const lateCallback = clock.queue[0]; assert.ok(lateCallback); stop(); assert.equal(clock.queue.length, 0);
  lateCallback(); await settle(); assert.equal(reads, 2);
});
