export const MAX_READER_TABS = 8;

export interface ReaderTabIdentity { paperId: string; sha256: string }
export interface ReaderTabsState<T extends ReaderTabIdentity = ReaderTabIdentity> { tabs: T[]; activeId: string | null }

/** Paper identity deduplicates requests; content identity determines session reuse. */
export function readerSessionKey(tab: ReaderTabIdentity): string { return JSON.stringify([tab.paperId, tab.sha256]); }
export function openReaderTab<T extends ReaderTabIdentity>(state: ReaderTabsState<T>, tab: T): { state: ReaderTabsState<T>; limitReached: boolean } {
  const existing = state.tabs.find(item => item.paperId === tab.paperId);
  if (existing) return { state: { tabs: state.tabs.map(item => item === existing && item.sha256 !== tab.sha256 ? tab : item), activeId: tab.paperId }, limitReached: false };
  if (state.tabs.length >= MAX_READER_TABS) return { state, limitReached: true };
  return { state: { tabs: [...state.tabs, tab], activeId: tab.paperId }, limitReached: false };
}
export function closeReaderTab<T extends ReaderTabIdentity>(state: ReaderTabsState<T>, paperId: string): ReaderTabsState<T> {
  const index = state.tabs.findIndex(tab => tab.paperId === paperId);
  if (index < 0) return state;
  const tabs = state.tabs.filter(tab => tab.paperId !== paperId);
  return { tabs, activeId: state.activeId === paperId ? (tabs[Math.min(index, tabs.length - 1)]?.paperId ?? null) : state.activeId };
}
export function readerTabKeyTarget(key: string, current: number, count: number): number | null {
  if (!count) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowRight') return (current + 1) % count;
  if (key === 'ArrowLeft') return (current - 1 + count) % count;
  return null;
}
