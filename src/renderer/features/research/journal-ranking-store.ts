import type { JournalRanking, Paper, QiduAPI } from '../../../shared/contracts';

export function journalKey(venue: string): string {
  return venue.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

/** Local cache reads are shared by journal; list rendering never starts an online lookup. */
export class JournalRankingStore {
  private values = new Map<string, JournalRanking | null>();
  private pending = new Map<string, symbol>();
  private listeners = new Map<string, Set<() => void>>();
  constructor(private api: Pick<QiduAPI, 'journalRanking'>) {}
  get(venue: string): JournalRanking | null | undefined { return this.values.get(journalKey(venue)); }
  subscribe(venue: string, listener: () => void): () => void {
    const key = journalKey(venue);
    const listeners = this.listeners.get(key) ?? new Set<() => void>();
    listeners.add(listener); this.listeners.set(key, listeners);
    return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(key); };
  }
  publish(venue: string, ranking: JournalRanking | null): void {
    const key = journalKey(venue);
    if (ranking && journalKey(ranking.venue) !== key) return;
    this.pending.delete(key);
    this.values.set(key, ranking);
    this.listeners.get(key)?.forEach(listener => listener());
  }
  async load(paper: Pick<Paper, 'id' | 'venue'>): Promise<void> {
    const key = journalKey(paper.venue);
    if (this.values.has(key) || this.pending.has(key)) return;
    const token = Symbol(); this.pending.set(key, token);
    try {
      const result = await this.api.journalRanking(paper.id, false);
      if (this.pending.get(key) === token) this.publish(paper.venue, result.ranking);
    } catch {
      // A failed local read leaves this journal retryable on the next mount.
    } finally { if (this.pending.get(key) === token) this.pending.delete(key); }
  }
}
