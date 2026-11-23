import assert from 'node:assert/strict';
import test from 'node:test';
import type { Paper } from '../src/shared/contracts';
import { paperReadingProgress, sortPapers } from '../src/renderer/features/library/library-view';

function makePaper(overrides: Partial<Paper>): Paper {
  return {
    id: 'p-1',
    title: 'Alpha Paper',
    authors: 'Author',
    year: 2024,
    venue: 'Journal',
    doi: '',
    filename: 'alpha.pdf',
    sha256: 'a'.repeat(64),
    pageCount: 20,
    lastPage: 1,
    status: 'unread',
    starred: false,
    collectionId: null,
    tags: [],
    addedAt: '2026-11-23T00:00:00.000Z',
    updatedAt: '2026-11-23T00:00:00.000Z',
    ...overrides,
  };
}

test('sortPapers supports recent, year, title, annotation count, and progress while preserving stability', () => {
  const p1 = makePaper({ id: 'p-1', title: 'Beta Study', year: 2022, status: 'reading', lastPage: 10, pageCount: 20 });
  const p2 = makePaper({ id: 'p-2', title: 'Alpha Study', year: 2026, status: 'unread', lastPage: 1, pageCount: 10 });
  const p3 = makePaper({ id: 'p-3', title: 'Gamma Study', year: null, status: 'read', lastPage: 12, pageCount: 12 });
  const counts = new Map([['p-1', 5], ['p-2', 1], ['p-3', 8]]);

  assert.deepEqual(sortPapers([p1, p2, p3], 'recent', counts).map(p => p.id), ['p-1', 'p-2', 'p-3']);
  assert.deepEqual(sortPapers([p1, p2, p3], 'year-desc', counts).map(p => p.id), ['p-2', 'p-1', 'p-3']);
  assert.deepEqual(sortPapers([p1, p2, p3], 'year-asc', counts).map(p => p.id), ['p-1', 'p-2', 'p-3']);
  assert.deepEqual(sortPapers([p1, p2, p3], 'title-asc', counts).map(p => p.id), ['p-2', 'p-1', 'p-3']);
  assert.deepEqual(sortPapers([p1, p2, p3], 'annotations-desc', counts).map(p => p.id), ['p-3', 'p-1', 'p-2']);
  assert.deepEqual(sortPapers([p1, p2, p3], 'progress-desc', counts).map(p => p.id), ['p-3', 'p-1', 'p-2']);
});

test('paperReadingProgress hides unread page-1 default and formats reading/read status cleanly', () => {
  assert.equal(paperReadingProgress({ status: 'unread', lastPage: 1, pageCount: 18 }), null);
  assert.equal(paperReadingProgress({ status: 'reading', lastPage: 1, pageCount: 0 }), null);
  assert.deepEqual(paperReadingProgress({ status: 'reading', lastPage: 9, pageCount: 18 }), { percent: 50, label: '第 9/18 页' });
  assert.deepEqual(paperReadingProgress({ status: 'read', lastPage: 3, pageCount: 18 }), { percent: 100, label: '已读完 · 18 页' });
});
