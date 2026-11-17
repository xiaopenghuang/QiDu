import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNoteDraft } from './note-draft';
import { shouldProtectReaderExit, unsavedReaderContent } from './reader-guards';

test('exit and panel close guards include drafts from both visible and hidden reader tabs', () => {
  const clean = createNoteDraft();
  const dirty = { ...clean, text: '研究问题' };
  assert.deepEqual(unsavedReaderContent('', clean), []);
  assert.deepEqual(unsavedReaderContent('待验证', clean), ['评论']);
  assert.deepEqual(unsavedReaderContent('', dirty), ['论文笔记']);
  assert.deepEqual(unsavedReaderContent('待验证', dirty), ['评论', '论文笔记']);
  assert.equal(shouldProtectReaderExit('', dirty, false), true);
  assert.equal(shouldProtectReaderExit('待验证', clean, false), true);
});
test('in-flight mutations protect an otherwise clean session; committed drafts do not', () => {
  const clean = createNoteDraft();
  assert.equal(shouldProtectReaderExit('', clean, true), true);
  assert.equal(shouldProtectReaderExit('', clean, false), false);
  const saved = createNoteDraft({ id: 'n1', paperId: 'p1', text: '已保存', createdAt: '', updatedAt: '' });
  assert.equal(shouldProtectReaderExit('', saved, false), false);
  assert.equal(shouldProtectReaderExit('', { ...saved, text: '' }, false), true);
});
