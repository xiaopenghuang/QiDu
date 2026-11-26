import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import type { JournalRanking, Paper, QiduAPI } from '../../../shared/contracts';
import { prioritizeRankingMetrics, publicationSummary, rankingTag } from './publication-model';
import { JournalRankingStore } from './journal-ranking-store';
import './research.css';

const RankingContext = createContext<JournalRankingStore | null>(null);
export function JournalRankingsProvider({ api, children }: { api: QiduAPI; children: ReactNode }) {
  const store = useMemo(() => new JournalRankingStore(api), [api]);
  useEffect(() => api.onJournalRankingUpdated(ranking => store.publish(ranking.venue, ranking)), [api, store]);
  return <RankingContext.Provider value={store}>{children}</RankingContext.Provider>;
}
export function useJournalRankingStore(): JournalRankingStore | null { return useContext(RankingContext); }

export function RankingTags({ ranking, maxVisible }: { ranking: JournalRanking; maxVisible?: number }) {
  if (!ranking.metrics.length) return null;
  const ordered = maxVisible ? prioritizeRankingMetrics(ranking.metrics) : ranking.metrics;
  const visible = maxVisible && ordered.length > maxVisible ? ordered.slice(0, maxVisible) : ordered;
  const hidden = maxVisible && ordered.length > maxVisible ? ordered.slice(maxVisible) : [];
  const overflowTitle = hidden
    .map(metric => `${metric.label}：${metric.value}${metric.edition ? ' (' + metric.edition + ')' : ''}`)
    .join('\n');

  return (
    <span className={'journal-ranking-tags' + (maxVisible ? ' is-compact-row' : '')} aria-label="期刊级别">
      {visible.map((metric, index) => {
        const tag = rankingTag(metric);
        const description = `${metric.label}：${metric.value}${metric.edition ? ' · ' + metric.edition : ''} · easyScholar`;
        return (
          <span className="journal-ranking-tag" data-tone={tag.tone} key={metric.key + ':' + index} title={description} aria-label={description}>
            {tag.text}
          </span>
        );
      })}
      {hidden.length > 0 && (
        <span
          className="journal-ranking-overflow"
          title={`其余 ${hidden.length} 项期刊评价（点击查看详情）：\n${overflowTitle}`}
          aria-label={`其余 ${hidden.length} 项期刊评价`}
        >
          +{hidden.length}
        </span>
      )}
    </span>
  );
}

export function PaperRankingTags({ paper, maxVisible = 4 }: { paper: Paper; maxVisible?: number }) {
  const store = useJournalRankingStore();
  const eligible = publicationSummary(paper).canQueryRanking;
  const ranking = useSyncExternalStore(
    listener => eligible && store ? store.subscribe(paper.venue, listener) : () => {},
    () => eligible ? store?.get(paper.venue) : null,
    () => null,
  );
  useEffect(() => { if (eligible) void store?.load(paper); }, [store, eligible, paper.id, paper.venue]);
  return ranking ? <RankingTags ranking={ranking} maxVisible={maxVisible} /> : null;
}
