import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCitationPreviewCurrent } from '../src/main/academic/citation-preview';
const current = { text: '参考文献\n', entryIds: [['paper-a']], warnings: ['missing author'] };
test('citation export accepts the exact displayed bibliography independent of key order', () => {
  assert.doesNotThrow(() => assertCitationPreviewCurrent({ warnings: current.warnings, entryIds: current.entryIds, text: current.text }, current));
});
test('citation export rejects changed text, sort order and warnings', () => {
  for (const expected of [{ ...current, text: 'changed' }, { ...current, entryIds: [['paper-b']] }, { ...current, warnings: [] }]) assert.throws(() => assertCitationPreviewCurrent(expected, current), /已变化/);
});
test('citation export rejects malformed or oversized previews', () => {
  for (const expected of [undefined, [], {}, { ...current, extra: true }, { ...current, text: 3 }, { ...current, entryIds: [['../escape']] }, { ...current, warnings: [null] }, { ...current, text: 'x'.repeat(10000001) }]) assert.throws(() => assertCitationPreviewCurrent(expected, current));
});
