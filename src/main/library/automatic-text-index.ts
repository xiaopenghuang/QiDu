import type { LibrarySnapshot, TextPage } from '../../shared/contracts';

export interface AutomaticTextIndexPorts {
  snapshot(): Pick<LibrarySnapshot, 'papers' | 'textIndexes'>;
  readPdf(paperId: string): Uint8Array;
  extractPages(bytes: Uint8Array): Promise<TextPage[]>;
  replaceTextIndex(paperId: string, sha256: string, pages: TextPage[]): void;
}

/**
 * Single-flight background full-text indexing queue so newly imported PDFs
 * and previously unindexed library papers become searchable by both full-text search
 * and the Research Agent without requiring manual opening.
 */
export class AutomaticTextIndexQueue {
  private pending = new Set<string>();
  private active: string | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  private stopped = false;

  constructor(
    private readonly ports: AutomaticTextIndexPorts,
    private readonly stepDelayMs = 120,
  ) {}

  enqueue(paperId: string, delayMs = this.stepDelayMs): void {
    if (this.stopped || !paperId || this.pending.has(paperId) || this.active === paperId) return;
    this.pending.add(paperId);
    this.schedule(delayMs);
  }

  enqueueMissing(initialDelayMs = 1600): number {
    if (this.stopped) return 0;
    const snap = this.ports.snapshot();
    const indexedByPaper = new Map(snap.textIndexes.map(item => [item.paperId, item.sha256]));
    let added = 0;
    for (const paper of snap.papers) {
      const currentHash = indexedByPaper.get(paper.id);
      if (currentHash === paper.sha256) continue;
      if (!this.pending.has(paper.id) && this.active !== paper.id) {
        this.pending.add(paper.id);
        added++;
      }
    }
    if (added > 0) this.schedule(initialDelayMs);
    return added;
  }

  /** Invalidate in-flight work before backup restore or shutdown. */
  reset(): void {
    this.generation++;
    this.pending.clear();
    this.active = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  stop(): void {
    this.stopped = true;
    this.reset();
  }

  private schedule(delayMs: number): void {
    if (this.stopped || this.active || this.timer || this.pending.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.next();
    }, Math.max(0, delayMs));
    this.timer.unref?.();
  }

  private async next(): Promise<void> {
    const first = this.pending.values().next().value;
    if (!first) return;
    this.pending.delete(first);
    this.active = first;
    const generation = this.generation;
    try {
      await this.indexOne(first, generation);
    } catch {
      // Best-effort background indexing: never crash or spam dialogs on malformed/scanned PDFs
    } finally {
      if (generation === this.generation) {
        this.active = null;
        this.schedule(this.stepDelayMs);
      }
    }
  }

  private async indexOne(paperId: string, generation: number): Promise<void> {
    if (this.stopped || generation !== this.generation) return;
    const snap = this.ports.snapshot();
    const paper = snap.papers.find(p => p.id === paperId);
    if (!paper) return;
    const existing = snap.textIndexes.find(t => t.paperId === paperId);
    if (existing && existing.sha256 === paper.sha256) return;

    const bytes = new Uint8Array(this.ports.readPdf(paperId));
    if (this.stopped || generation !== this.generation) return;

    const pages = await this.ports.extractPages(bytes);
    if (this.stopped || generation !== this.generation) return;

    // Re-verify paper and index status before writing into SQLite
    const freshSnap = this.ports.snapshot();
    const freshPaper = freshSnap.papers.find(p => p.id === paperId);
    if (!freshPaper || freshPaper.sha256 !== paper.sha256) return;
    const freshExisting = freshSnap.textIndexes.find(t => t.paperId === paperId);
    if (freshExisting && freshExisting.sha256 === paper.sha256) return;

    this.ports.replaceTextIndex(paperId, paper.sha256, pages);
  }
}
