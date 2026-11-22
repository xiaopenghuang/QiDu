import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialProviderQuery, providerQueryDirty } from '../src/renderer/features/library/metadata-provider-query';

test('provider query never sends private labels and follows canonical DOI/title', () => {
  assert.deepEqual(initialProviderQuery({ title: 'private filename', titleSource: 'filename' }), { doi: '', title: '' });
  assert.deepEqual(initialProviderQuery({ doi: '10.1/a', bibliographicTitle: 'Formal', title: 'private' }), { doi: '10.1/a', title: 'Formal' });
  assert.deepEqual(initialProviderQuery({ doi: '10.1/b', bibliographicTitle: '' }), { doi: '10.1/b', title: '' });
});
test('editing and reverting either query field clears dirty without losing independent fields', () => {
  const baseline = { doi: '10.1/a', title: 'Formal' };
  assert.equal(providerQueryDirty({ ...baseline }, baseline), false);
  assert.equal(providerQueryDirty({ ...baseline, doi: '' }, baseline), true);
  assert.equal(providerQueryDirty({ ...baseline, title: 'changed' }, baseline), true);
  assert.equal(providerQueryDirty({ ...baseline }, baseline), false);
});
