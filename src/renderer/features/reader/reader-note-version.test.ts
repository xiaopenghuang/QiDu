import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LibrarySnapshot, Note, QiduAPI } from '../../../shared/contracts';
import { createNoteDraft } from './note-draft';
import { readerNoteAsNew, readerNoteConflict, reconcileReaderNoteDraft, saveReaderNoteDraft } from './reader-note-version';

const original: Note = { id: 'note-n', paperId: 'paper-a', text: 'original O', createdAt: '2026-11-21', updatedAt: '2026-11-21' };
const changed = { ...original, text: 'library L' };
const dirty = { ...createNoteDraft(original), text: 'reader D' };
function store(notes: Note[]) {
  const writes: { paperId: string; text: string; noteId?: string }[] = [];
  let snapshots = 0;
  const api: Pick<QiduAPI, 'snapshot' | 'saveNote'> = {
    snapshot: async (): Promise<LibrarySnapshot> => { snapshots++; return { papers: [], collections: [], notes, annotations: [], topicNotes: [], trash: [], textIndexes: [] }; },
    saveNote: async (paperId, text, noteId) => {
      writes.push({ paperId, text, noteId });
      return { ...original, id: noteId ?? 'new-note', paperId, text };
    },
  };
  return { api, writes, snapshots: () => snapshots };
}
test('parent refresh synchronizes an untouched retained editor, including deletion', () => {
  const clean = createNoteDraft(original);
  assert.deepEqual(reconcileReaderNoteDraft(clean, [changed], 'paper-a'), createNoteDraft(changed));
  assert.deepEqual(reconcileReaderNoteDraft(clean, [], 'paper-a'), createNoteDraft());
  assert.strictEqual(reconcileReaderNoteDraft(clean, [original], 'paper-a'), clean);
});
test('parent refresh preserves dirty drafts and detects changed, deleted and wrong-paper versions', () => {
  assert.strictEqual(reconcileReaderNoteDraft(dirty, [changed], 'paper-a'), dirty);
  assert.strictEqual(reconcileReaderNoteDraft(dirty, [], 'paper-a'), dirty);
  assert.equal(readerNoteConflict(dirty, [changed], 'paper-a'), 'changed');
  assert.equal(readerNoteConflict(dirty, [], 'paper-a'), 'deleted');
  assert.equal(readerNoteConflict(dirty, [{ ...original, paperId: 'paper-b' }], 'paper-a'), 'deleted');
  assert.equal(readerNoteConflict(dirty, [original], 'paper-a'), null);
});
test('saving an old reader draft cannot overwrite a library edit or resurrect a deleted note', async () => {
  for (const notes of [[changed], []]) {
    const storage = store(notes);
    const result = await saveReaderNoteDraft(storage.api, 'paper-a', dirty);
    assert.equal(result.kind, 'conflict');
    assert.equal(storage.snapshots(), 1); assert.deepEqual(storage.writes, []);
    assert.equal(dirty.text, 'reader D'); assert.equal(dirty.savedText, 'original O');
  }
});
test('ordinary edits save to the original id after version verification', async () => {
  const storage = store([original]);
  const result = await saveReaderNoteDraft(storage.api, 'paper-a', dirty);
  assert.equal(result.kind, 'saved');
  assert.deepEqual(storage.writes, [{ paperId: 'paper-a', text: 'reader D', noteId: 'note-n' }]);
  assert.equal(storage.snapshots(), 1);
});
test('saving a conflicted draft as a new note keeps all text and never targets the old id', async () => {
  const asNew = readerNoteAsNew(dirty);
  assert.equal(asNew.text, dirty.text); assert.equal(asNew.noteId, null); assert.equal(asNew.savedText, '');
  const storage = store([changed]);
  const result = await saveReaderNoteDraft(storage.api, 'paper-a', asNew);
  assert.equal(result.kind, 'saved');
  assert.deepEqual(storage.writes, [{ paperId: 'paper-a', text: 'reader D', noteId: undefined }]);
  assert.equal(storage.snapshots(), 0); assert.equal(changed.text, 'library L');
});
