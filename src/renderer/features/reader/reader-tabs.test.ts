import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeReaderTab, MAX_READER_TABS, openReaderTab, readerSessionKey, readerTabKeyTarget, type ReaderTabsState } from './reader-tabs';

const tab = (paperId: string, sha256 = 'original') => ({ paperId, sha256 });
const initial = (): ReaderTabsState => ({ tabs: [], activeId: null });

test('opening a paper deduplicates and activates its retained session even at the eight-tab limit', () => {
  let state = initial();
  for (let index = 0; index < MAX_READER_TABS; index++) state = openReaderTab(state, tab(String(index))).state;
  const full = openReaderTab(state, tab('ninth'));
  assert.equal(full.limitReached, true); assert.strictEqual(full.state, state);
  const existing = openReaderTab(state, tab('0'));
  assert.equal(existing.limitReached, false); assert.equal(existing.state.tabs.length, 8);
  assert.equal(existing.state.activeId, '0'); assert.strictEqual(existing.state.tabs[0], state.tabs[0]);
});
test('content identity replaces a same-id session while metadata and normal activation keep it', () => {
  const original = openReaderTab(initial(), tab('a')).state;
  const updated = openReaderTab(original, tab('a', 'replacement')).state;
  assert.equal(updated.tabs.length, 1); assert.equal(updated.tabs[0].sha256, 'replacement');
  assert.notEqual(readerSessionKey(original.tabs[0]), readerSessionKey(updated.tabs[0]));
  assert.notEqual(readerSessionKey(tab('a:b', 'c')), readerSessionKey(tab('a', 'b:c')));
});
test('closing the active tab selects its right neighbor, then left neighbor at the end', () => {
  const state = { tabs: [tab('a'), tab('b'), tab('c')], activeId: 'b' };
  const next = closeReaderTab(state, 'b'); assert.equal(next.activeId, 'c');
  const left = closeReaderTab(next, 'c'); assert.equal(left.activeId, 'a');
  assert.equal(closeReaderTab(left, 'a').activeId, null);
  assert.equal(closeReaderTab(state, 'a').activeId, 'b');
  assert.strictEqual(closeReaderTab(state, 'missing'), state);
});
test('keyboard tabs wrap with left/right, reach ends with Home/End, and ignore unrelated keys', () => {
  assert.equal(readerTabKeyTarget('ArrowRight', 7, 8), 0);
  assert.equal(readerTabKeyTarget('ArrowLeft', 0, 8), 7);
  assert.equal(readerTabKeyTarget('Home', 5, 8), 0);
  assert.equal(readerTabKeyTarget('End', 1, 8), 7);
  assert.equal(readerTabKeyTarget('ArrowDown', 1, 8), null);
  assert.equal(readerTabKeyTarget('Home', 0, 0), null);
});
