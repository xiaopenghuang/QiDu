export interface LibrarySelection { ids: string[]; anchor: string | null }
export interface SelectionGesture { toggle?: boolean; range?: boolean }
export const EMPTY_SELECTION: LibrarySelection = { ids: [], anchor: null };
export const PAPER_DRAG_TYPE = 'application/x-qidu-paper-ids';

/** Every batch derives targets from the current visible rows, never the detail focus. */
export function visibleSelection(ids: readonly string[], visible: readonly string[]): string[] {
  const selected = new Set(ids);
  return visible.filter((id, index) => selected.has(id) && visible.indexOf(id) === index);
}
export function pruneSelection(selection: LibrarySelection, visible: readonly string[]): LibrarySelection {
  return { ids: visibleSelection(selection.ids, visible), anchor: selection.anchor && visible.includes(selection.anchor) ? selection.anchor : null };
}
export function selectPaper(selection: LibrarySelection, visible: readonly string[], id: string, gesture: SelectionGesture = {}): LibrarySelection {
  const current = pruneSelection(selection, visible);
  const index = visible.indexOf(id);
  if (index < 0) return current;
  if (gesture.range) {
    const anchor = current.anchor ?? id;
    const start = visible.indexOf(anchor);
    const range = visible.slice(Math.min(start, index), Math.max(start, index) + 1);
    return { ids: gesture.toggle ? visibleSelection([...current.ids, ...range], visible) : range, anchor };
  }
  if (gesture.toggle) return { ids: current.ids.includes(id) ? current.ids.filter(value => value !== id) : visibleSelection([...current.ids, id], visible), anchor: id };
  return { ids: [id], anchor: id };
}
export function contextSelection(selection: LibrarySelection, visible: readonly string[], id: string): LibrarySelection {
  const current = pruneSelection(selection, visible);
  return current.ids.includes(id) ? current : selectPaper(current, visible, id);
}
export function isTextInteraction(target: { tagName: string; type?: string; isContentEditable?: boolean; closest?(selector: string): unknown } | null): boolean {
  return !!target && ((['TEXTAREA', 'SELECT'].includes(target.tagName.toUpperCase()) || (target.tagName.toUpperCase() === 'INPUT' && target.type !== 'checkbox' && target.type !== 'radio')) || !!target.isContentEditable || !!target.closest?.('[contenteditable="true"], [role="textbox"], [role="dialog"], [role="menu"]'));
}
export function nextMenuIndex(current: number, key: string, count: number): number {
  if (count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') return (current + 1 + count) % count;
  if (key === 'ArrowUp') return (current - 1 + count) % count;
  return current;
}
export function encodePaperDrag(ids: readonly string[]): string { return JSON.stringify([...new Set(ids)]); }
export function decodePaperDrag(text: string): string[] {
  if (text.length > 520_000) return [];
  let value: unknown;
  try { value = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(value) || value.length === 0 || value.length > 5000 || !value.every((id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(id))) return [];
  return [...new Set(value as string[])];
}
