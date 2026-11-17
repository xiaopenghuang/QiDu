import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startImportFeedbackAutoClose } from '../src/renderer/features/library/import-ui';

function scheduler() {
  const queue: { next(): void; delay: number }[] = [];
  return { queue, schedule(next: () => void, delay: number) {
    const entry = { next, delay }; queue.push(entry);
    return () => { const index = queue.indexOf(entry); if (index >= 0) queue.splice(index, 1); };
  } };
}

test('successful import feedback stays for five seconds then closes once', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let closed = 0;
  const stop = startImportFeedbackAutoClose({ state: 'completed', onClose: () => { closed++; } });
  context.mock.timers.tick(4_999); assert.equal(closed, 0);
  context.mock.timers.tick(1); assert.equal(closed, 1);
  context.mock.timers.tick(20_000); assert.equal(closed, 1);
  stop();
});

test('cancelled, failed and warning results allow twelve seconds for reading', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let closed = 0;
  const stops = [
    { state: 'cancelled' as const }, { state: 'failed' as const },
    { state: 'completed' as const, hasIssues: true },
  ].map(result => startImportFeedbackAutoClose({ ...result, onClose: () => { closed++; } }));
  context.mock.timers.tick(11_999); assert.equal(closed, 0);
  context.mock.timers.tick(1); assert.equal(closed, 3);
  for (const stop of stops) stop();
});

test('running import never schedules dismissal even if it already has issues', () => {
  const clock = scheduler();
  const stop = startImportFeedbackAutoClose({ state: 'running', hasIssues: true, onClose: () => assert.fail('Running report closed'), schedule: clock.schedule });
  assert.equal(clock.queue.length, 0); stop();
});

test('starting another batch cancels the prior dismissal including queued callbacks', () => {
  const clock = scheduler(); const closed: string[] = [];
  const stopOld = startImportFeedbackAutoClose({ state: 'completed', onClose: () => closed.push('old'), schedule: clock.schedule });
  const stale = clock.queue[0]!; stopOld(); assert.equal(clock.queue.length, 0);
  const stopNew = startImportFeedbackAutoClose({ state: 'completed', onClose: () => closed.push('new'), schedule: clock.schedule });
  stale.next(); assert.deepEqual(closed, []);
  clock.queue[0]!.next(); assert.deepEqual(closed, ['new']);
  stale.next(); assert.deepEqual(closed, ['new']); stopNew();
});

test('unmount cleanup removes timeout and ignores an already queued callback', () => {
  const clock = scheduler(); let closed = false;
  const stop = startImportFeedbackAutoClose({ state: 'completed', onClose: () => { closed = true; }, schedule: clock.schedule });
  const queued = clock.queue[0]!; stop(); stop();
  assert.equal(clock.queue.length, 0); queued.next(); assert.equal(closed, false);
});
