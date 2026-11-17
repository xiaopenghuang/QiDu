import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import type { JournalRanking, Paper, QiduAPI } from '../../../shared/contracts';
import { publicationSummary, rankingTag } from './publication-model';
import { JournalRankingStore } from './journal-ranking-store';
import './research.css';

const RankingContext = createContext<JournalRankingStore | null>(null);
export function JournalRankingsProvider({ api, children }: { api: QiduAPI; children: ReactNode }) {
  const store = useMemo(() => new JournalRankingStore(api), [api]);
  useEffect(() => api.onJournalRankingUpdated(ranking => store.publish(ranking.venue, ranking)), [api, store]);
  return <RankingContext.Provider value={store}>{children}</RankingContext.Provider>;
}
export function useJournalRankingStore(): JournalRankingStore | null { return useContext(RankingContext); }

export function RankingTags({ ranking }: { ranking: JournalRanking }) {
  if (!ranking.metrics.length) return null;
  return <span className="journal-ranking-tags" aria-label="期刊级别">{ranking.metrics.map((metric, index) => {
    const tag = rankingTag(metric);
    const description = `${metric.label}：${metric.value}${metric.edition ? ' · ' + metric.edition : ''} · easyScholar`;
    return <span className="journal-ranking-tag" data-tone={tag.tone} key={metric.key + ':' + index} title={description} aria-label={description}>{tag.text}</span>;
  })}</span>;
}

export function PaperRankingTags({ paper }: { paper: Paper }) {
  const store = useJournalRankingStore();
  const eligible = publicationSummary(paper).canQueryRanking;
  const ranking = useSyncExternalStore(
    listener => eligible && store ? store.subscribe(paper.venue, listener) : () => {},
    () => eligible ? store?.get(paper.venue) : null,
    () => null,
  );
  useEffect(() => { if (eligible) void store?.load(paper); }, [store, eligible, paper.id, paper.venue]);
  return ranking ? <RankingTags ranking={ranking} /> : null;
}
