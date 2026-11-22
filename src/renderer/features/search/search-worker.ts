import type { TextPage } from '../../../shared/contracts';
import { findTextMatches, MAX_SEARCH_MATCHES, MAX_SEARCH_QUERY, type PdfSearchMatch } from './matching';
import type { SearchWorkerReply, SearchWorkerRequest } from './search-worker-protocol';

// This module is a standard Vite module-worker entry, never evaluated in the renderer.
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<SearchWorkerRequest>) => void) | null;
  postMessage(message: SearchWorkerReply): void;
};
let pages: readonly TextPage[] = [];
let generation = 0;
async function search(id: number, term: string, request: number): Promise<void> {
  const matches: PdfSearchMatch[] = [];
  try {
    if (term && term.length <= MAX_SEARCH_QUERY) {
      let index = 0; let sliceStarted = performance.now();
      for (const page of pages) {
        // Yield before the first page and at a bounded cadence, without one timer per
        // empty/short page. Large-page scanning stays entirely on this worker thread.
        if (index++ % 64 === 0 || performance.now() - sliceStarted >= 8) {
          await new Promise<void>(resolve => setTimeout(resolve, 0)); sliceStarted = performance.now();
        }
        if (request !== generation) return;
        for (const match of findTextMatches(page.text, term, MAX_SEARCH_MATCHES - matches.length)) matches.push({ ...match, page: page.page });
        if (matches.length >= MAX_SEARCH_MATCHES) break;
      }
    }
    if (request === generation) scope.postMessage({ type: 'matches', id, matches });
  } catch (cause) {
    if (request === generation) scope.postMessage({ type: 'error', id, error: cause instanceof Error ? cause.message : String(cause) });
  }
}
scope.onmessage = ({ data }) => {
  const request = ++generation;
  if (data.type === 'load') {
    pages = data.pages;
    scope.postMessage({ type: 'loaded', hasText: pages.some(page => /\S/u.test(page.text)) });
  } else {
    void search(data.id, data.term, request);
  }
};
