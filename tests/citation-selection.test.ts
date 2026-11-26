import test from 'node:test';
import assert from 'node:assert/strict';
import type { Paper } from '../src/shared/contracts';
import { MAX_CITATION_PAPERS, selectCitationPapers } from '../src/main/academic/citation-selection';

function paper(id: string): Paper {
  return { id, title: id, authors: '', year: null, venue: '', doi: '', tags: [], collectionId: null, starred: false, status: 'unread', filename: id + '.pdf', sha256: 'a'.repeat(64), addedAt: '2026-11-22', updatedAt: '2026-11-22', pageCount: 1, lastPage: 1 };
}
test('CSL selection preserves requested order and the active library', () => {
  const a = paper('paper-a'), b = paper('paper-b'); const papers = [a, b];
  const result = selectCitationPapers(papers, ['paper-b', 'paper-a']);
  assert.deepEqual(result, [b, a]); assert.strictEqual(result[0], b); assert.deepEqual(papers, [a, b]);
});
test('CSL selection rejects missing, duplicate and malformed IDs', () => {
  const papers = [paper('paper-a')];
  for (const value of [null, {}, [], new Array(1), ['paper-a', 'paper-a'], ['missing'], [3], ['../paper-a'], [''], ['a'.repeat(101)]]) assert.throws(() => selectCitationPapers(papers, value));
});
test('CSL selection accepts its exact limit and rejects one beyond', () => {
  const papers = Array.from({ length: MAX_CITATION_PAPERS + 1 }, (_, index) => paper('paper-' + index));
  assert.equal(selectCitationPapers(papers, papers.slice(0, MAX_CITATION_PAPERS).map(item => item.id)).length, MAX_CITATION_PAPERS);
  assert.throws(() => selectCitationPapers(papers, papers.map(item => item.id)), /1000/);
});
