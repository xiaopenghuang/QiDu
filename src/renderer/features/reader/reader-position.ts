export interface ReaderPositionRequest {
  readonly paperId: string;
  readonly page: number;
  readonly pageCount: number;
}

export type ReaderPositionState =
  | { status: 'saving' | 'saved' | 'skipped'; request: ReaderPositionRequest }
  | { status: 'error'; request: ReaderPositionRequest; error: unknown };

export interface ReaderPositionQueue {
  /** Save errors are recorded and observed here; flush is the exit gate. */
  submit(request: ReaderPositionRequest): Promise<void>;
  /** Retry the latest failed request once; reject if it still cannot be saved. */
  flush(): Promise<void>;
}

type PositionResult = { status: 'pending' | 'saved' | 'skipped' } | { status: 'error'; error: unknown };
interface QueuedPosition { request: ReaderPositionRequest; result: PositionResult }

/** One queue per paper/hash session. Read live API/writability refs inside save. */
export function createReaderPositionQueue(
  save: (request: ReaderPositionRequest) => Promise<void | 'skipped'>,
  onState?: (state: ReaderPositionState) => void,
): ReaderPositionQueue {
  let tail: Promise<void> = Promise.resolve();
  let latest: QueuedPosition | null = null;
  let flushing: Promise<void> | null = null;

  function notify(entry: QueuedPosition, state: ReaderPositionState): void {
    if (entry !== latest) return;
    // A UI observer must not poison persistence ordering or create a rejection.
    try { onState?.(state); } catch { /* Persistence results remain authoritative. */ }
  }

  function enqueue(entry: QueuedPosition): Promise<void> {
    entry.result = { status: 'pending' };
    tail = tail.then(async () => {
      try {
        const result = await save(entry.request);
        const status = result === 'skipped' ? 'skipped' : 'saved';
        entry.result = { status };
        notify(entry, { status, request: entry.request });
      } catch (error) {
        entry.result = { status: 'error', error };
        notify(entry, { status: 'error', request: entry.request, error });
      }
    });
    notify(entry, { status: 'saving', request: entry.request });
    return tail;
  }

  async function flushPending(): Promise<void> {
    let retried: QueuedPosition | null = null;
    for (;;) {
      const pending = tail;
      await pending;
      // Navigation may append a newer request while a flush/retry is pending.
      if (pending !== tail) continue;
      const current = latest;
      if (!current || current.result.status !== 'error') return;
      if (current === retried) throw current.result.error;
      retried = current;
      enqueue(current);
    }
  }

  return {
    submit(request) {
      const entry: QueuedPosition = {
        request: { paperId: request.paperId, page: request.page, pageCount: request.pageCount },
        result: { status: 'pending' },
      };
      latest = entry;
      return enqueue(entry);
    },
    flush() {
      if (flushing) return flushing;
      const result = flushPending();
      flushing = result;
      // Observe the rejecting gate internally too: fire-and-forget must be safe.
      void result.then(
        () => { if (flushing === result) flushing = null; },
        () => { if (flushing === result) flushing = null; },
      );
      return result;
    },
  };
}
