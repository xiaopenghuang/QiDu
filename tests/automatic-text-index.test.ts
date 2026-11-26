import test from 'node:test';
import assert from 'node:assert/strict';
import { AutomaticTextIndexQueue } from '../src/main/library/automatic-text-index';
import type { Paper, TextIndexStatus, TextPage } from '../src/shared/contracts';

function makePaper(id: string, sha: string): Paper {
  return {
    id,
    title: `Paper ${id}`,
    authors: '',
    year: 2026,
    venue: '',
    doi: '',
    tags: [],
    collectionId: null,
    starred: false,
    status: 'unread',
    filename: `${id}.pdf`,
    sha256: sha,
    addedAt: '2026-11-25T00:00:00.000Z',
    updatedAt: '2026-11-25T00:00:00.000Z',
    pageCount: 2,
    lastPage: 1,
  };
}

test('AutomaticTextIndexQueue skips indexed papers, indexes missing ones, and isolates failures', async () => {
  const papers = [
    makePaper('p-indexed', 'a'.repeat(64)),
    makePaper('p-bad', 'b'.repeat(64)),
    makePaper('p-new', 'c'.repeat(64)),
  ];
  const textIndexes: TextIndexStatus[] = [
    { paperId: 'p-indexed', sha256: 'a'.repeat(64), pages: 2, indexedAt: '2026-11-25T00:00:00.000Z' },
  ];
  const written: Array<{ paperId: string; sha256: string; pages: TextPage[] }> = [];

  const queue = new AutomaticTextIndexQueue({
    snapshot: () => ({ papers, textIndexes }),
    readPdf: paperId => new Uint8Array(Buffer.from(paperId)),
    extractPages: async bytes => {
      const label = Buffer.from(bytes).toString('utf8');
      if (label === 'p-bad') throw new Error('Malformed scanned PDF');
      return [{ page: 1, text: `Extracted text of ${label}` }];
    },
    replaceTextIndex: (paperId, sha256, pages) => {
      written.push({ paperId, sha256, pages });
      textIndexes.push({ paperId, sha256, pages: pages.length, indexedAt: '2026-11-25T00:01:00.000Z' });
    },
  }, 5);

  try {
    const queued = queue.enqueueMissing(0);
    assert.equal(queued, 2);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(written.length, 1);
    assert.equal(written[0].paperId, 'p-new');
    assert.equal(written[0].sha256, 'c'.repeat(64));
    assert.equal(written[0].pages[0].text, 'Extracted text of p-new');
  } finally {
    queue.stop();
  }
});

test('AutomaticTextIndexQueue reset() invalidates in-flight extraction before writing to a replaced database', async () => {
  const papers = [makePaper('p-slow', 'd'.repeat(64))];
  const textIndexes: TextIndexStatus[] = [];
  const written: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });

  const queue = new AutomaticTextIndexQueue({
    snapshot: () => ({ papers, textIndexes }),
    readPdf: () => new Uint8Array([37, 80, 68, 70]),
    extractPages: async () => {
      await gate;
      return [{ page: 1, text: 'Slow extracted content' }];
    },
    replaceTextIndex: paperId => { written.push(paperId); },
  }, 5);

  try {
    queue.enqueue('p-slow', 0);
    await new Promise(resolve => setTimeout(resolve, 20));
    queue.reset();
    release();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(written, []);
  } finally {
    queue.stop();
  }
});
