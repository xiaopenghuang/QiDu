import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { JournalRanking, JournalRankingResult, Paper, QiduAPI } from '../../../shared/contracts';
import { publicationSummary, rankingResultNotice, rankingRows } from './publication-model';
import { RankingTags, useJournalRankingStore } from './JournalRankingTags';
import './research.css';

export function PublicationBadge({ paper }: { paper: Paper }) {
  const summary = publicationSummary(paper);
  return <span className="publication-badge" data-kind={summary.kind}>{summary.label}</span>;
}

export function RankingDetails({ ranking }: { ranking: JournalRanking }) {
  const time = new Date(ranking.retrievedAt);
  return <div className="ranking-result">
    <h4>{ranking.venue}</h4>
    <RankingTags ranking={ranking} />
    <p className="ranking-source">easyScholar{!Number.isNaN(time.getTime()) && ` · 更新于 ${time.toLocaleDateString('zh-CN')}`}</p>
    <details className="ranking-metadata"><summary>详细指标</summary><dl className="ranking-entries">{rankingRows(ranking).map((metric, index) => <div key={metric.key + ':' + index}>
      <dt>{metric.label}</dt><dd>{metric.value}{metric.edition && <small>{metric.edition}</small>}</dd>
    </div>)}</dl></details>
  </div>;
}

function PublicationInfoSession({ paper, api, disabled }: { paper: Paper; api: QiduAPI; disabled: boolean }) {
  const summary = publicationSummary(paper);
  const rankingStore = useJournalRankingStore();
  const sharedRanking = useSyncExternalStore(
    listener => summary.canQueryRanking && rankingStore ? rankingStore.subscribe(paper.venue, listener) : () => {},
    () => summary.canQueryRanking ? rankingStore?.get(paper.venue) : null,
    () => null,
  );
  const [result, setResult] = useState<JournalRankingResult | null>(null);
  const [loading, setLoading] = useState(summary.canQueryRanking);
  const [refreshing, setRefreshing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [resourceError, setResourceError] = useState('');
  const mounted = useRef(true);
  const lock = useRef(false);
  const resourceLock = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!summary.canQueryRanking) return;
    let ignore = false;
    setLoading(true);
    // Selection reads local cache; background import results arrive through the shared store.
    void api.journalRanking(paper.id, false).then(value => { if (!ignore) setResult(value); }).catch(() => {
      if (!ignore) setResult({ state: 'error', ranking: null, message: '未能读取本地查询缓存，请重试。' });
    }).finally(() => { if (!ignore) setLoading(false); });
    return () => { ignore = true; };
  }, [api, paper.id, summary.canQueryRanking]);
  const ranking = sharedRanking ?? result?.ranking;
  const refresh = async () => {
    if (disabled || loading || lock.current || !summary.canQueryRanking) return;
    lock.current = true; setRefreshing(true);
    try {
      const value = await api.journalRanking(paper.id, true);
      if (value.ranking) rankingStore?.publish(paper.venue, value.ranking);
      if (mounted.current) setResult(value);
    } catch {
      if (mounted.current) setResult(current => ({ state: 'error', ranking: current?.ranking ?? null, message: '在线查询失败，请稍后重试。' }));
    } finally { lock.current = false; if (mounted.current) setRefreshing(false); }
  };
  const openLetPub = async () => {
    if (disabled || resourceLock.current || !summary.canQueryRanking) return;
    resourceLock.current = true; setOpening(true); setResourceError('');
    try { await api.openResearchResource('letpub', paper.id); }
    catch { if (mounted.current) setResourceError('未能打开 LetPub，请稍后重试。'); }
    finally { resourceLock.current = false; if (mounted.current) setOpening(false); }
  };
  return <section className="publication-info" aria-label="出版与期刊分区">
    <div className="publication-info-heading"><h3>期刊级别</h3><PublicationBadge paper={paper} /></div>
    {summary.canQueryRanking && <>
      {ranking && <RankingDetails ranking={ranking} />}
      <div className="publication-actions">
        <button type="button" disabled={disabled || loading || refreshing} onClick={() => void refresh()}>{refreshing ? '查询中…' : ranking ? '更新级别' : '查询级别'}</button>
        <button type="button" disabled={disabled || opening} onClick={() => void openLetPub()}>{opening ? '打开中…' : 'LetPub'}</button>
      </div>
      {loading && <p role="status">加载中…</p>}
      {!loading && result && rankingResultNotice(result) && <p role={result.state === 'error' ? 'alert' : 'status'} className={result.state === 'error' ? 'research-error' : undefined}>{rankingResultNotice(result)}</p>}
      {resourceError && <p className="research-error" role="alert">{resourceError}</p>}
    </>}
  </section>;
}

export function PublicationInfo({ paper, api, disabled = false }: { paper: Paper; api: QiduAPI; disabled?: boolean }) {
  // A changed identity destroys the old request session so late responses cannot label another paper.
  return <PublicationInfoSession key={JSON.stringify([paper.id, paper.venue, paper.doi, paper.bibliography?.type, paper.bibliography?.version])} paper={paper} api={api} disabled={disabled} />;
}
