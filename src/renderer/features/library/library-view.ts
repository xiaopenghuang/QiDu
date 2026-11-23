import type { Paper } from '../../../shared/contracts';

export type LibrarySort = 'recent' | 'year-desc' | 'year-asc' | 'title-asc' | 'annotations-desc' | 'progress-desc';
export type LibraryDensity = 'comfortable' | 'compact';

const SORT_STORAGE_KEY = 'qidu:library-sort';
const DENSITY_STORAGE_KEY = 'qidu:library-density';

export function loadLibrarySort(): LibrarySort {
  try {
    const raw = window.localStorage.getItem(SORT_STORAGE_KEY);
    if (
      raw === 'recent' ||
      raw === 'year-desc' ||
      raw === 'year-asc' ||
      raw === 'title-asc' ||
      raw === 'annotations-desc' ||
      raw === 'progress-desc'
    ) {
      return raw;
    }
  } catch { /* ignore */ }
  return 'recent';
}

export function saveLibrarySort(sort: LibrarySort): void {
  try { window.localStorage.setItem(SORT_STORAGE_KEY, sort); } catch { /* ignore */ }
}

export function loadLibraryDensity(): LibraryDensity {
  try {
    const raw = window.localStorage.getItem(DENSITY_STORAGE_KEY);
    if (raw === 'comfortable' || raw === 'compact') return raw;
  } catch { /* ignore */ }
  return 'comfortable';
}

export function saveLibraryDensity(density: LibraryDensity): void {
  try { window.localStorage.setItem(DENSITY_STORAGE_KEY, density); } catch { /* ignore */ }
}

export function paperReadingProgress(paper: Pick<Paper, 'status' | 'lastPage' | 'pageCount'>): { percent: number; label: string } | null {
  if (!Number.isFinite(paper.pageCount) || paper.pageCount <= 0) return null;
  if (paper.status === 'read') {
    return { percent: 100, label: '已读完 · ' + paper.pageCount + ' 页' };
  }
  const page = Math.max(1, Math.min(paper.pageCount, Math.trunc(paper.lastPage || 1)));
  if (paper.status === 'unread' && page <= 1) return null;
  const percent = Math.max(4, Math.min(100, Math.round((page / paper.pageCount) * 100)));
  return { percent, label: '第 ' + page + '/' + paper.pageCount + ' 页' };
}

function progressRatio(paper: Paper): number {
  if (paper.status === 'read') return 1;
  if (!paper.pageCount || paper.pageCount <= 0) return 0;
  return Math.max(0, Math.min(1, (paper.lastPage || 0) / paper.pageCount));
}

export function sortPapers(
  papers: readonly Paper[],
  sort: LibrarySort,
  annotationCounts: ReadonlyMap<string, number>,
): Paper[] {
  if (sort === 'recent') return [...papers];
  const indexed = papers.map((paper, index) => ({ paper, index }));
  indexed.sort((a, b) => {
    let cmp = 0;
    if (sort === 'year-desc') {
      const ay = a.paper.year ?? -Infinity;
      const by = b.paper.year ?? -Infinity;
      cmp = by === ay ? 0 : by > ay ? 1 : -1;
    } else if (sort === 'year-asc') {
      const ay = a.paper.year ?? Infinity;
      const by = b.paper.year ?? Infinity;
      cmp = ay === by ? 0 : ay > by ? 1 : -1;
    } else if (sort === 'title-asc') {
      cmp = a.paper.title.localeCompare(b.paper.title, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
    } else if (sort === 'annotations-desc') {
      cmp = (annotationCounts.get(b.paper.id) ?? 0) - (annotationCounts.get(a.paper.id) ?? 0);
    } else if (sort === 'progress-desc') {
      cmp = progressRatio(b.paper) - progressRatio(a.paper);
    }
    return cmp !== 0 ? cmp : a.index - b.index;
  });
  return indexed.map(item => item.paper);
}
