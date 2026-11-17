import { useEffect, useMemo, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextPage } from '../../../shared/contracts';
import { collectPdfText } from './collect-text';
import { findTextMatches, MAX_SEARCH_MATCHES, type PdfSearchMatch } from './matching';

/** In-memory search only: opening a PDF never writes/replaces the library text index. */
export function usePdfSearch(pdf: PDFDocumentProxy | null, initialSearch = '') {
  const [query, setQuery] = useState(initialSearch);
  const [pages, setPages] = useState<TextPage[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState(''); const [progress, setProgress] = useState(0);
  useEffect(() => { setQuery(initialSearch); }, [initialSearch]);
  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    setState('loading'); setPages([]); setError(''); setProgress(0);
    void collectPdfText(pdf, { shouldCancel: () => cancelled, onProgress: page => { if (!cancelled) setProgress(page); } })
      .then(result => { if (!cancelled) { setPages(result); setState('ready'); } })
      .catch(cause => { if (!cancelled) { setError(cause instanceof Error ? cause.message : String(cause)); setState('error'); } });
    return () => { cancelled = true; };
  }, [pdf]);
  const term = query.trim();
  const matches = useMemo(() => {
    const result: PdfSearchMatch[] = [];
    for (const page of pages) {
      result.push(...findTextMatches(page.text, term, MAX_SEARCH_MATCHES - result.length).map(match => ({ ...match, page: page.page })));
      if (result.length >= MAX_SEARCH_MATCHES) break;
    }
    return result;
  }, [pages, term]);
  return { query, setQuery, term, state, error, progress, matches, hasText: pages.some(page => page.text.trim().length > 0) };
}
