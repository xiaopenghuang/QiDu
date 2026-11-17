import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canSaveNoteDraft, createNoteDraft, hasNoteDraftChanges } from './note-draft';

const note = { id: 'note-1', paperId: 'paper-1', text: '方法与局限', createdAt: '2026-11-13', updatedAt: '2026-11-13' };
test('new and saved notes start clean and cannot be saved unchanged', () => {
  for (const draft of [createNoteDraft(), createNoteDraft(note)]) {
    assert.equal(hasNoteDraftChanges(draft), false);
    assert.equal(canSaveNoteDraft(draft), false);
  }
  assert.equal(createNoteDraft(note).noteId, note.id);
});
test('exact draft comparison protects erased content and whitespace without allowing empty saves', () => {
  const emptyEdit = { ...createNoteDraft(note), text: '' };
  assert.equal(hasNoteDraftChanges(emptyEdit), true);
  assert.equal(canSaveNoteDraft(emptyEdit), false);
  const whitespace = { ...createNoteDraft(), text: '  ' };
  assert.equal(hasNoteDraftChanges(whitespace), true);
  assert.equal(canSaveNoteDraft(whitespace), false);
});
test('edited notes can save and returned saved content establishes a clean baseline', () => {
  const edited = { ...createNoteDraft(note), text: '方法与局限\n复现实验' };
  assert.equal(canSaveNoteDraft(edited), true);
  assert.equal(hasNoteDraftChanges(createNoteDraft({ ...note, text: edited.text })), false);
  assert.equal(hasNoteDraftChanges({ ...edited, text: note.text }), false);
});
