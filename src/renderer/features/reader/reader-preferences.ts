import type { Annotation, AnnotationRect, AnnotationStyle, Note, Paper } from '../../../shared/contracts';

export type AppThemeMode = 'light' | 'dark' | 'system';
export type ReaderTheme = 'light' | 'sepia' | 'green' | 'dark';
export type ReaderTool = 'select' | 'hand' | 'area';
export type ReaderViewMode = 'continuous' | 'single' | 'two-page';
export type ReaderRotation = 0 | 90 | 180 | 270;

export const READER_THEMES: readonly { id: ReaderTheme; label: string; swatch: string }[] = [
  { id: 'light', label: '清爽白', swatch: '#ffffff' },
  { id: 'sepia', label: '暖纸黄', swatch: '#f5ecd7' },
  { id: 'green', label: '护眼绿', swatch: '#e4f0e6' },
  { id: 'dark', label: '夜间深色', swatch: '#222834' },
];

export const ANNOTATION_STYLE_LABELS: Record<AnnotationStyle, string> = {
  highlight: '高亮',
  underline: '下划线',
  squiggly: '波浪线',
  strikethrough: '删除线',
  area: '区域框选',
};

export const ANNOTATION_COLORS: readonly { id: Annotation['color']; label: string; swatch: string }[] = [
  { id: 'yellow', label: '浅黄', swatch: '#facc15' },
  { id: 'green', label: '松绿', swatch: '#22c55e' },
  { id: 'blue', label: '淡蓝', swatch: '#3b82f6' },
  { id: 'pink', label: '粉红', swatch: '#ec4899' },
];

const THEME_STORAGE_KEY = 'qidu:reader-theme';
const RIBBON_STORAGE_KEY = 'qidu:reader-annotation-ribbon';
const APP_THEME_STORAGE_KEY = 'qidu:app-theme';
const SAVED_TABS_STORAGE_KEY = 'qidu:reader-saved-tabs';

export function loadAppTheme(): AppThemeMode {
  try {
    const raw = window.localStorage.getItem(APP_THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch { /* ignore */ }
  return 'light';
}

export function saveAppTheme(mode: AppThemeMode): void {
  try { window.localStorage.setItem(APP_THEME_STORAGE_KEY, mode); } catch { /* ignore */ }
}

export function resolveEffectiveAppTheme(mode: AppThemeMode, prefersDark: boolean): 'light' | 'dark' {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return prefersDark ? 'dark' : 'light';
}

export interface SavedReaderSession {
  paperIds: string[];
  activeId: string | null;
}

export function loadSavedReaderTabs(): SavedReaderSession {
  try {
    const raw = window.localStorage.getItem(SAVED_TABS_STORAGE_KEY);
    if (!raw) return { paperIds: [], activeId: null };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { paperIds: [], activeId: null };
    const obj = parsed as Record<string, unknown>;
    const paperIds = Array.isArray(obj.paperIds) ? obj.paperIds.filter((v): v is string => typeof v === 'string' && v.length > 0).slice(0, 8) : [];
    const activeId = typeof obj.activeId === 'string' && paperIds.includes(obj.activeId) ? obj.activeId : paperIds[0] ?? null;
    return { paperIds, activeId };
  } catch {
    return { paperIds: [], activeId: null };
  }
}

export function saveSavedReaderTabs(paperIds: readonly string[], activeId: string | null): void {
  try {
    if (!paperIds.length) {
      window.localStorage.removeItem(SAVED_TABS_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(SAVED_TABS_STORAGE_KEY, JSON.stringify({ paperIds: paperIds.slice(0, 8), activeId }));
  } catch { /* ignore */ }
}

export function formatQuickBibtex(paper: Paper): string {
  const title = (paper.bibliographicTitle?.trim() || paper.title).trim();
  const firstAuthor = (paper.authors.split(/[,;，；、]/)[0] ?? 'paper').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'paper';
  const citeKey = firstAuthor + (paper.year ?? 'nd');
  const fields: Array<[string, string]> = [
    ['title', title],
    ...(paper.authors.trim() ? [['author', paper.authors.trim()] as [string, string]] : []),
    ...(paper.venue.trim() ? [['journal', paper.venue.trim()] as [string, string]] : []),
    ...(paper.year ? [['year', String(paper.year)] as [string, string]] : []),
    ...(paper.doi.trim() ? [['doi', paper.doi.trim()] as [string, string]] : []),
  ];
  return '@article{' + citeKey + ',\n' + fields.map(([k, v]) => '  ' + k + ' = {' + v.replace(/[{}]/g, '') + '}').join(',\n') + '\n}';
}

export function formatPaperMarkdownSummary(paper: Paper, annotations: readonly Annotation[], notes: readonly Note[]): string {
  const title = (paper.bibliographicTitle?.trim() || paper.title).trim();
  const lines: string[] = ['# ' + title, ''];
  const meta = [
    paper.authors.trim() ? `- **作者**：${paper.authors.trim()}` : '',
    paper.venue.trim() ? `- **来源**：${paper.venue.trim()}${paper.year ? ` (${paper.year})` : ''}` : (paper.year ? `- **年份**：${paper.year}` : ''),
    paper.doi.trim() ? `- **DOI**：${paper.doi.trim()}` : '',
  ].filter(Boolean);
  if (meta.length) lines.push(...meta, '');

  const sortedAnns = [...annotations].sort((a, b) => a.page - b.page || a.createdAt.localeCompare(b.createdAt));
  if (sortedAnns.length) {
    lines.push('## 阅读批注（' + sortedAnns.length + ' 条）', '');
    for (const ann of sortedAnns) {
      const styleLabel = ANNOTATION_STYLE_LABELS[ann.style ?? 'highlight'];
      lines.push(`### 第 ${ann.page} 页 · ${styleLabel}`);
      if (ann.quote.trim()) lines.push('> ' + ann.quote.trim().replace(/\r?\n/g, '\n> '));
      if (ann.comment.trim()) lines.push('', ann.comment.trim());
      lines.push('');
    }
  }
  if (notes.length) {
    lines.push('## 论文笔记（' + notes.length + ' 条）', '');
    for (const note of notes) {
      lines.push(note.text.trim(), '', '---', '');
    }
  }
  return lines.join('\n').trim() + '\n';
}

export function loadReaderTheme(): ReaderTheme {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'sepia' || raw === 'green' || raw === 'dark') return raw;
  } catch { /* ignore storage restrictions */ }
  return 'light';
}

export function saveReaderTheme(theme: ReaderTheme): void {
  try { window.localStorage.setItem(THEME_STORAGE_KEY, theme); } catch { /* ignore */ }
}

export function loadAnnotationRibbonOpen(): boolean {
  try {
    const raw = window.localStorage.getItem(RIBBON_STORAGE_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch { /* ignore */ }
  return false;
}

export function saveAnnotationRibbonOpen(open: boolean): void {
  try { window.localStorage.setItem(RIBBON_STORAGE_KEY, open ? '1' : '0'); } catch { /* ignore */ }
}

export function nextRotation(current: ReaderRotation, delta: 90 | -90): ReaderRotation {
  return (((current + delta) % 360) + 360) % 360 as ReaderRotation;
}

export function zoomByWheelDelta(currentScale: number, deltaY: number): number {
  if (!Number.isFinite(currentScale) || currentScale <= 0 || !Number.isFinite(deltaY) || deltaY === 0) {
    return Math.min(4, Math.max(0.1, Number.isFinite(currentScale) ? currentScale : 1));
  }
  const factor = deltaY < 0 ? 1.12 : 1 / 1.12;
  const next = Math.round(currentScale * factor * 100) / 100;
  return Math.min(4, Math.max(0.1, next));
}

export interface PageHistoryState {
  entries: number[];
  index: number;
}

const MAX_HISTORY_ENTRIES = 30;

export function createPageHistory(initialPage: number): PageHistoryState {
  return { entries: [Math.max(1, Math.trunc(initialPage) || 1)], index: 0 };
}

export function pushPageHistory(state: PageHistoryState, page: number): PageHistoryState {
  const target = Math.max(1, Math.trunc(page) || 1);
  if (state.entries[state.index] === target) return state;
  const truncated = state.entries.slice(0, state.index + 1);
  truncated.push(target);
  const entries = truncated.length > MAX_HISTORY_ENTRIES ? truncated.slice(truncated.length - MAX_HISTORY_ENTRIES) : truncated;
  return { entries, index: entries.length - 1 };
}

export function stepPageHistory(state: PageHistoryState, delta: -1 | 1): { state: PageHistoryState; page: number | null } {
  const nextIndex = state.index + delta;
  if (nextIndex < 0 || nextIndex >= state.entries.length) return { state, page: null };
  return { state: { entries: state.entries, index: nextIndex }, page: state.entries[nextIndex] };
}

export function formatSelectionCitation(paper: Pick<Paper, 'title' | 'bibliographicTitle' | 'authors' | 'year'>, page: number, quote: string): string {
  const cleanQuote = quote.trim();
  const title = (paper.bibliographicTitle?.trim() || paper.title).trim();
  const parts = [paper.authors.trim(), paper.year ? String(paper.year) : '', title].filter(Boolean);
  return '「' + cleanQuote + '」—— ' + parts.join(', ') + ', p. ' + page;
}

export function formatNoteExcerpt(page: number, quote: string): string {
  const cleanQuote = quote.trim();
  return '> ' + cleanQuote.replace(/\r?\n/g, '\n> ') + '\n（第 ' + page + ' 页）';
}

/** Normalize a dragged screen rectangle into unrotated 0..1 page coordinates. */
export function normalizeAreaRect(
  start: { x: number; y: number },
  end: { x: number; y: number },
  bounds: { left: number; top: number; width: number; height: number },
): AnnotationRect | null {
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  const x1 = Math.max(0, Math.min(bounds.width, Math.min(start.x, end.x) - bounds.left));
  const y1 = Math.max(0, Math.min(bounds.height, Math.min(start.y, end.y) - bounds.top));
  const x2 = Math.max(0, Math.min(bounds.width, Math.max(start.x, end.x) - bounds.left));
  const y2 = Math.max(0, Math.min(bounds.height, Math.max(start.y, end.y) - bounds.top));
  if (x2 - x1 < 8 || y2 - y1 < 8) return null;
  return {
    x: x1 / bounds.width,
    y: y1 / bounds.height,
    width: (x2 - x1) / bounds.width,
    height: (y2 - y1) / bounds.height,
  };
}

/** Hit-test existing annotations on a page from a click point without blocking TextLayer selection. */
export function hitTestPageAnnotation(
  annotations: readonly Annotation[],
  clientX: number,
  clientY: number,
  bounds: { left: number; top: number; width: number; height: number },
): Annotation | null {
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  const nx = (clientX - bounds.left) / bounds.width;
  const ny = (clientY - bounds.top) / bounds.height;
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
  // Prefer the smallest matching mark (text marks inside a larger area box win cleanly).
  let best: { annotation: Annotation; area: number } | null = null;
  for (const annotation of annotations) {
    for (const rect of annotation.rects) {
      const padX = 2 / bounds.width;
      const padY = 3 / bounds.height;
      if (nx >= rect.x - padX && nx <= rect.x + rect.width + padX && ny >= rect.y - padY && ny <= rect.y + rect.height + padY) {
        const area = rect.width * rect.height;
        if (!best || area < best.area) best = { annotation, area };
      }
    }
  }
  return best?.annotation ?? null;
}
