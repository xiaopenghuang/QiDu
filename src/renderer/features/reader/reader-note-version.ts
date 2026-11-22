import type { Note, QiduAPI } from '../../../shared/contracts';
import { createNoteDraft, hasNoteDraftChanges, type NoteDraft } from './note-draft';

export type ReaderNoteConflict = 'changed' | 'deleted';
export function readerNoteConflict(draft: NoteDraft, notes: Note[], paperId: string): ReaderNoteConflict | null {
  if (!draft.noteId) return null;
  const latest = notes.find(note => note.id === draft.noteId && note.paperId === paperId);
  if (!latest) return 'deleted';
  return latest.text === draft.savedText ? null : 'changed';
}
/** A refreshed saved note may replace an untouched editor, never an unsaved draft. */
export function reconcileReaderNoteDraft(draft: NoteDraft, notes: Note[], paperId: string): NoteDraft {
  if (!draft.noteId || hasNoteDraftChanges(draft)) return draft;
  const latest = notes.find(note => note.id === draft.noteId && note.paperId === paperId);
  if (!latest) return createNoteDraft();
  return latest.text === draft.savedText ? draft : createNoteDraft(latest);
}
export function readerNoteAsNew(draft: NoteDraft): NoteDraft {
  return { noteId: null, text: draft.text, savedText: '' };
}
export function readerNoteConflictMessage(conflict: ReaderNoteConflict): string {
  return conflict === 'deleted'
    ? '原笔记已删除，无法把旧草稿保存回原笔记。草稿仍保留，可另存为新笔记。'
    : '这条笔记已有新的已存版本，无法直接覆盖。当前草稿仍保留，可载入已存版本，或另存为新笔记。';
}
export type ReaderNoteSaveResult = { kind: 'saved'; note: Note } | { kind: 'conflict'; conflict: ReaderNoteConflict; notes: Note[] };
/** Recheck stored text immediately before updating an existing note; deleted ids never reach saveNote. */
export async function saveReaderNoteDraft(api: Pick<QiduAPI, 'snapshot' | 'saveNote'>, paperId: string, draft: NoteDraft): Promise<ReaderNoteSaveResult> {
  if (draft.noteId) {
    const latest = await api.snapshot();
    const conflict = readerNoteConflict(draft, latest.notes, paperId);
    if (conflict) return { kind: 'conflict', conflict, notes: latest.notes };
  }
  return { kind: 'saved', note: await api.saveNote(paperId, draft.text.trim(), draft.noteId ?? undefined) };
}
