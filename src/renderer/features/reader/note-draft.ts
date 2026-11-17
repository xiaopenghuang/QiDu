import type { Note } from '../../../shared/contracts';

export interface NoteDraft { noteId: string | null; text: string; savedText: string }
export function createNoteDraft(note?: Note): NoteDraft {
  return { noteId: note?.id ?? null, text: note?.text ?? '', savedText: note?.text ?? '' };
}
/** Compare exact text so deleting an existing note or typing whitespace still protects the draft. */
export function hasNoteDraftChanges(draft: NoteDraft): boolean {
  return draft.text !== draft.savedText;
}
export function canSaveNoteDraft(draft: NoteDraft): boolean {
  return hasNoteDraftChanges(draft) && draft.text.trim().length > 0;
}
