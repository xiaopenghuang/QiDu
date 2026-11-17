import type { Note } from '../../../shared/contracts';
import { canSaveNoteDraft, hasNoteDraftChanges, type NoteDraft } from './note-draft';

interface ReaderNotesProps {
  notes: Note[]; draft: NoteDraft; busy: boolean; blocked: boolean; message: string; error: string;
  onText(text: string): void; onSave(): void; onEdit(note: Note): void;
  onDelete(note: Note): void; onNew(): void; onCancel(): void;
}
/** Draft state belongs to the reader session and survives panel/tab changes. */
export default function ReaderNotes({ notes, draft, busy, blocked, message, error, onText, onSave, onEdit, onDelete, onNew, onCancel }: ReaderNotesProps) {
  const dirty = hasNoteDraftChanges(draft);
  return <div className="reader-notes-content">
    <div className="reader-notes-heading"><h3>论文笔记</h3><button type="button" disabled={blocked} onClick={onNew}>新建笔记</button></div>
    <form className="reader-note-editor" onSubmit={event => { event.preventDefault(); onSave(); }}>
      <label htmlFor="reader-note-text">{draft.noteId ? '编辑论文笔记' : '新的论文笔记'}</label>
      <textarea id="reader-note-text" aria-label="论文笔记正文" value={draft.text} disabled={blocked} maxLength={1000000} rows={8} placeholder="记录研究问题、方法与局限，或下一步的实验思路" onChange={event => onText(event.target.value)} />
      <div className="reader-note-actions"><button type="submit" disabled={blocked || !canSaveNoteDraft(draft)}>{busy ? '正在保存…' : '保存笔记'}</button><button type="button" disabled={blocked || (!dirty && !draft.noteId)} onClick={onCancel}>取消编辑</button></div>
      <p className="reader-muted">{dirty ? '有未保存修改。切换批注或翻页会保留草稿。' : draft.noteId ? '此笔记已保存在本地。' : '笔记随论文保存在本地文献库。'}</p>
    </form>
    {error && <p className="reader-note-error" role="alert">{error}</p>}
    <p className="reader-feedback" role="status">{busy ? '正在保存笔记…' : message}</p>
    {notes.length ? <ol className="reader-note-list">{[...notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(note => <li key={note.id}>
      <time dateTime={note.updatedAt}>{new Date(note.updatedAt).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</time>
      <p>{note.text}</p><div className="reader-note-actions"><button type="button" disabled={blocked} aria-label={'编辑笔记：' + note.text.slice(0, 30)} onClick={() => onEdit(note)}>编辑</button><button type="button" disabled={blocked} aria-label={'删除笔记：' + note.text.slice(0, 30)} onClick={() => onDelete(note)}>删除</button></div>
    </li>)}</ol> : <p className="reader-muted">尚无论文笔记。读完一节后，留下你的理解。</p>}
  </div>;
}
