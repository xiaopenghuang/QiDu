import type { TextPage } from '../../../shared/contracts';
import type { SearchWorkerReply, SearchWorkerRequest } from './search-worker-protocol';
import type { PdfSearchMatch } from './matching';

export interface PdfSearchWorkerPort {
  onmessage: ((event: { data: SearchWorkerReply }) => void) | null;
  onerror: ((event: { message: string }) => void) | null;
  postMessage(message: SearchWorkerRequest): void;
  terminate(): void;
}
/** Narrow browser events before entering the independently testable adapter. */
export function browserPdfSearchPort(worker: Worker): PdfSearchWorkerPort {
  const port: PdfSearchWorkerPort = {
    onmessage: null, onerror: null,
    postMessage: message => worker.postMessage(message),
    terminate: () => { worker.onmessage = null; worker.onerror = null; worker.terminate(); },
  };
  worker.onmessage = (event: MessageEvent<SearchWorkerReply>) => port.onmessage?.({ data: event.data });
  worker.onerror = event => port.onerror?.({ message: event.message });
  return port;
}

export interface PdfSearchWorkerCallbacks {
  onLoaded(hasText: boolean): void;
  onError(error: string): void;
}

/** Own one document worker. Query replies are latest-only, including A → B → A. */
export function createPdfSearchWorkerClient(port: PdfSearchWorkerPort, callbacks: PdfSearchWorkerCallbacks) {
  let disposed = false; let loaded = false; let id = 0;
  let pending: { id: number; term: string; done(matches: PdfSearchMatch[]): void } | null = null;
  const dispatch = () => {
    if (loaded && pending && !disposed) port.postMessage({ type: 'query', id: pending.id, term: pending.term });
  };
  port.onmessage = ({ data }) => {
    if (disposed) return;
    if (data.type === 'loaded') {
      loaded = true; const before = pending; callbacks.onLoaded(data.hasText);
      if (pending === before) dispatch();
    } else if (data.type === 'matches') {
      if (pending?.id !== data.id) return;
      const done = pending.done; pending = null; done(data.matches);
    } else if (data.id === null || data.id === pending?.id) {
      pending = null; callbacks.onError(data.error);
    }
  };
  port.onerror = event => { if (!disposed) callbacks.onError(event.message || 'PDF 搜索 worker 失败。'); };
  return {
    load(pages: readonly TextPage[]): void { if (!disposed) port.postMessage({ type: 'load', pages }); },
    search(term: string, done: (matches: PdfSearchMatch[]) => void): void {
      if (disposed) return;
      pending = { id: ++id, term, done }; dispatch();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true; pending = null; port.onmessage = null; port.onerror = null; port.terminate();
    },
  };
}
export type PdfSearchWorkerClient = ReturnType<typeof createPdfSearchWorkerClient>;
