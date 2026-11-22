import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { collectPdfText } from './collect-text';
import type { PdfSearchMatch } from './matching';
import { createPdfSearchGate, createPdfSearchPublication, type PdfSearchToken } from './search-session';
import { browserPdfSearchPort, createPdfSearchWorkerClient, type PdfSearchWorkerClient } from './search-worker-client';

export interface PdfSearchOptions { active?: boolean; blocked?: boolean }
interface SearchSnapshot {
  document: PDFDocumentProxy | null;
  term: string;
  state: 'idle' | 'loading' | 'ready' | 'error';
  error: string;
  progress: number;
  matches: PdfSearchMatch[];
  hasText: boolean;
}
const emptySnapshot = (document: PDFDocumentProxy | null, term: string): SearchSnapshot => ({
  document, term, state: 'idle', error: '', progress: 0, matches: [], hasText: false,
});

/** In-memory only. Hidden/blocked sessions cancel extraction and terminate their worker.
 * A blocked mutation retains the exact published search snapshot until it unlocks. */
export function usePdfSearch(pdf: PDFDocumentProxy | null, initialSearch = '', options: PdfSearchOptions = {}) {
  const active = options.active ?? true; const blocked = options.blocked ?? false;
  const [query, setQuery] = useState(initialSearch);
  const term = query.trim(); const termRef = useRef(term); termRef.current = term;
  const [snapshot, setSnapshot] = useState<SearchSnapshot>(() => emptySnapshot(null, term));
  const loadGate = useRef(createPdfSearchGate()); const queryGate = useRef(createPdfSearchGate());
  loadGate.current.update({ document: pdf, active, blocked, term: '' });
  queryGate.current.update({ document: pdf, active, blocked, term });
  const client = useRef<PdfSearchWorkerClient | null>(null);
  const requested = useRef<PdfSearchToken | null>(null);
  const requestSearch = useRef<() => void>(() => {});
  requestSearch.current = () => {
    if (!queryGate.current.isEligible() || !client.current) return;
    const token = queryGate.current.capture(); const requestedTerm = termRef.current; requested.current = token;
    client.current.search(requestedTerm, matches => {
      if (!queryGate.current.isCurrent(token)) return;
      setSnapshot(value => queryGate.current.isCurrent(token) ? { ...value, term: requestedTerm, state: 'ready', error: '', matches } : value);
    });
  };
  useEffect(() => { setQuery(initialSearch); }, [initialSearch]);
  useEffect(() => {
    if (blocked) return;
    if (!pdf || !active) { setSnapshot(emptySnapshot(pdf, termRef.current)); return; }
    const token = loadGate.current.capture(); let cancelled = false;
    const current = () => !cancelled && loadGate.current.isCurrent(token);
    setSnapshot({ ...emptySnapshot(pdf, termRef.current), state: 'loading' });
    let workerClient: PdfSearchWorkerClient;
    try {
      const worker = new Worker(new URL('./search-worker.ts', import.meta.url), { type: 'module' });
      workerClient = createPdfSearchWorkerClient(browserPdfSearchPort(worker), {
        onLoaded: hasText => {
          if (!current()) return;
          setSnapshot(value => current() ? { ...value, hasText } : value); requestSearch.current();
        },
        onError: error => {
          const queryToken = requested.current;
          if (current() && (!queryToken || queryGate.current.isCurrent(queryToken))) setSnapshot(value => current() && (!queryToken || queryGate.current.isCurrent(queryToken)) ? { ...value, state: 'error', error, matches: [] } : value);
        },
      });
    } catch (cause) {
      setSnapshot(value => ({ ...value, state: 'error', error: cause instanceof Error ? cause.message : String(cause) }));
      return;
    }
    client.current = workerClient; requested.current = null;
    void collectPdfText(pdf, {
      shouldCancel: () => !current(),
      onProgress: progress => { if (current()) setSnapshot(value => current() ? { ...value, progress } : value); },
    }).then(pages => {
      if (current()) workerClient.load(pages); // Only text pages, never the live PDF proxy or original bytes.
    }).catch(cause => {
      if (current()) setSnapshot(value => current() ? { ...value, state: 'error', error: cause instanceof Error ? cause.message : String(cause), matches: [] } : value);
    });
    return () => {
      cancelled = true; workerClient.dispose();
      if (client.current === workerClient) client.current = null;
    };
  }, [pdf, active, blocked]);
  useEffect(() => {
    if (!queryGate.current.isEligible()) return;
    setSnapshot(value => ({ ...value, term, matches: [] })); requestSearch.current();
  }, [term]);
  const publication = useRef(createPdfSearchPublication(snapshot));
  const visible = publication.current.read(snapshot.document === pdf && active ? snapshot : emptySnapshot(pdf, term), blocked);
  return {
    query, setQuery, term: blocked ? visible.term : term,
    state: visible.state, error: visible.error, progress: visible.progress,
    matches: blocked || visible.term === term ? visible.matches : [], hasText: visible.hasText,
  };
}
