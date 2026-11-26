import type { JournalRankMetric, JournalRanking, JournalRankingResult, Paper } from '../../../shared/contracts';
import { publicationKind } from '../../../shared/research';

export interface PublicationSummary { kind: ReturnType<typeof publicationKind>; label: string; canQueryRanking: boolean; explanation: string }

export function publicationSummary(paper: Pick<Paper, 'bibliography' | 'doi' | 'venue'>): PublicationSummary {
  const kind = publicationKind(paper);
  if (kind === 'preprint') return { kind, label: '预印本', canQueryRanking: false, explanation: '当前记录为预印本，不套用期刊分区。正式发表版本需单独核实。' };
  if (kind === 'journal') return { kind, label: '已发期刊', canQueryRanking: true, explanation: '期刊分区描述期刊，不是这篇论文的质量评分。' };
  if (kind === 'conference') return { kind, label: '已发会议', canQueryRanking: false, explanation: '会议论文不套用期刊分区。' };
  if (kind === 'other') {
    const label = paper.bibliography?.type === 'book' ? '图书' : paper.bibliography?.type === 'chapter' ? '章节' : '出版信息待补全';
    return { kind, label, canQueryRanking: false, explanation: '仅对已确认发表期刊及名称的记录查询期刊分区。' };
  }
  return { kind, label: '出版状态待确认', canQueryRanking: false, explanation: '确认已发表的期刊版本及期刊名称后，才能查询对应期刊分区。' };
}

export function rankingMetricCaption(metric: JournalRankMetric): string {
  return metric.edition?.trim() ? '年版：' + metric.edition : '年版未提供';
}
export function rankingResultNotice(result: JournalRankingResult): string {
  if (result.state === 'error') return result.ranking ? '更新失败，显示上次结果。' : '查询失败，请重试。';
  if (result.state === 'empty') return result.ranking ? '暂无新数据，显示上次结果。' : '暂无分区或级别信息。';
  if (result.state === 'not-configured') return '请在设置中配置 easyScholar 密钥。';
  return '';
}
const LIST_RANKING_PRIORITY: Record<string, number> = {
  sciUpTop: 1,
  sciUp: 2,
  sci: 3,
  ssci: 4,
  ccf: 5,
  sciif: 6,
  eii: 7,
  cssci: 8,
  cscd: 9,
  pku: 10,
  zhongguokejihexin: 11,
  sciif5: 20,
  sciBase: 21,
  sciUpSmall: 22,
};

export function prioritizeRankingMetrics(metrics: readonly JournalRankMetric[]): JournalRankMetric[] {
  return metrics
    .map((metric, index) => ({ metric, index, rank: LIST_RANKING_PRIORITY[metric.key] ?? 50 }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(item => item.metric);
}

export function rankingTag(metric: JournalRankMetric): { text: string; tone: string } {
  const value = metric.value.trim();
  if (metric.key === 'pku') return { text: value === '1' ? '北大中文核心' : `北大核心 ${value}`, tone: 'core' };
  if (metric.key === 'zhongguokejihexin') return { text: value === '中国科技核心期刊' ? '科技核心' : `科技核心 ${value}`, tone: 'index' };
  if (metric.key === 'cju') return { text: `长江大学 ${/^T[123](?=[^0-9]|$)/.exec(value)?.[0] ?? value}`, tone: 'institution' };
  if (metric.key === 'xju') return { text: `新疆大学 ${value}`, tone: 'institution' };
  const names: Record<string, string> = { sci: 'SCI', ssci: 'SSCI', sciUp: '中科院', sciUpSmall: '中科院小类', sciBase: '中科院基础版', sciUpTop: '中科院 Top', ccf: 'CCF', cssci: 'CSSCI', cscd: 'CSCD', eii: 'EI', sciif: 'IF', sciif5: '五年 IF' };
  const name = names[metric.key] ?? metric.label;
  const tone = ['cssci', 'cscd', 'eii'].includes(metric.key) ? 'index' : metric.key.startsWith('sciUp') || metric.key === 'sciBase' ? 'cas' : 'international';
  return { text: value === name ? name : `${name} ${value}`, tone };
}
export function rankingRows(ranking: JournalRanking): Array<JournalRankMetric & { source: string; caption: string }> {
  // No cross-system score, best-quartile selection, inferred year, or deduplication.
  return ranking.metrics.map(metric => ({ ...metric,
    value: metric.key === 'pku' && metric.value === '1' ? '已收录' : metric.value,
    source: 'easyScholar', caption: rankingMetricCaption(metric) }));
}
export function easyScholarKeyError(key: string): string {
  if (!key) return '请输入密钥；清除已保存密钥请使用清除按钮。';
  if (key.length > 256 || !/^[!-~]+$/.test(key)) return '密钥须为 1 至 256 位可打印 ASCII 字符，不能含空格。';
  return '';
}
