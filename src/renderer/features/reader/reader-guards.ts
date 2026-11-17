import { hasNoteDraftChanges, type NoteDraft } from './note-draft';

export function unsavedReaderContent(comment: string, draft: NoteDraft): string[] {
  return [comment.trim() ? '评论' : '', hasNoteDraftChanges(draft) ? '论文笔记' : ''].filter(Boolean);
}
export function shouldProtectReaderExit(comment: string, draft: NoteDraft, busy: boolean): boolean {
  return busy || unsavedReaderContent(comment, draft).length > 0;
}
