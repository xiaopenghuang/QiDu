import type { JournalRanking, JournalRankMetric } from '../../shared/contracts';

export const rankingSourceUrl = 'https://www.easyscholar.cc/document/detail';
const fields: ReadonlyArray<readonly [string, string]> = [
  ['sci', 'JCR · SCI 分区'], ['ssci', 'JCR · SSCI 分区'],
  ['sciUp', '中科院升级版'], ['sciUpSmall', '中科院升级版 · 小类'],
  ['sciBase', '中科院基础版（历史体系）'], ['ccf', 'CCF 等级'],
  ['pku', '北大中文核心'], ['cssci', 'CSSCI · 南大核心'],
  ['cscd', 'CSCD · 中国科学引文数据库'], ['eii', 'EI 收录'],
  ['zhongguokejihexin', '中国科技核心期刊'],
  ['cju', '长江大学期刊分级'], ['xju', '新疆大学期刊分区'],
  ['sciUpTop', '中科院升级版 · Top'], ['sciif', '影响因子'], ['sciif5', '五年影响因子'],
];
const fieldLabels = new Map(fields);
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
export function venueKey(value: string): string { return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US'); }
export function parseJournalRanking(raw: unknown, venue: string, retrievedAt: string): JournalRanking {
  const root = record(raw);
  if (!root || root.code !== 200) throw new Error('easyScholar 未接受请求，请检查密钥或稍后再试');
  const data = record(root.data);
  // Public API has no guaranteed identity/edition echo. Never upgrade this to ISSN-verified.
  for (const key of ['publicationName', 'name']) {
    if (data && data[key] !== undefined && (typeof data[key] !== 'string' || venueKey(data[key]) !== venueKey(venue))) throw new Error('返回的期刊名与查询不一致，未采用');
  }
  const all = record(record(data?.officialRank)?.all);
  const metrics: JournalRankMetric[] = [];
  // Known systems first; retain other official fields by their source key instead
  // of silently treating an unfamiliar classification as an empty response.
  const keys = [...fields.map(([key]) => key), ...Object.keys(all ?? {}).filter(key => !fieldLabels.has(key)).sort()];
  for (const key of keys) {
    if (metrics.length >= 64) break;
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key)) continue;
    const value = all?.[key];
    if (typeof value !== 'string' || !value.trim() || value.length > 120 || /[<>\u0000-\u001f\u007f]/.test(value)) continue;
    const label = fieldLabels.get(key) ?? `其他评价（${key}）`;
    metrics.push({ key, label, value: value.trim(), edition: null });
  }
  return {
    venue, source: 'easyscholar', sourceUrl: rankingSourceUrl, retrievedAt,
    identity: 'name-query-unverified', metrics,
    warnings: ['按期刊名查询，未独立核验 ISSN；请在来源网站复核。', '本次响应未提供年版；查询时间不等于分区年版。', '不同分区体系不可互换，期刊分区不代表单篇论文质量。'],
  };
}
export async function fetchJournalRanking(venue: string, secret: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<JournalRanking> {
  const url = new URL('https://www.easyscholar.cc/open/getPublicationRank');
  url.searchParams.set('secretKey', secret); url.searchParams.set('publicationName', venue);
  const response = await fetchImpl(url, { signal, redirect: 'error', headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('easyScholar 暂时不可用');
  if (!response.body || Number(response.headers.get('content-length')) > 512 * 1024) throw new Error('easyScholar 响应无效');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength;
      if (size > 512 * 1024) throw new Error('easyScholar 响应过大');
      chunks.push(next.value);
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  const buffer = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
  const raw: unknown = JSON.parse(new TextDecoder().decode(buffer));
  const ranking = parseJournalRanking(raw, venue, new Date().toISOString());
  // Even a malformed provider reply must not reflect credentials into IPC or the plaintext cache.
  const reflectsSecret = (value: string): boolean => {
    if (value.includes(secret)) return true;
    // Match each ASCII key character literally or as one %HH byte. Preserve both
    // paths: decoding the whole value would alter literal %HH inside the key.
    // A bounded position set avoids ambiguous-encoding regex backtracking.
    let positions = new Set(Array.from({ length: value.length }, (_, index) => index));
    for (const character of secret) {
      const encoded = '%' + character.charCodeAt(0).toString(16).padStart(2, '0');
      const next = new Set<number>();
      for (const position of positions) {
        if (value[position] === character) next.add(position + 1);
        if (value.slice(position, position + 3).toLowerCase() === encoded) next.add(position + 3);
      }
      if (!next.size) return false;
      positions = next;
    }
    return positions.size > 0;
  };
  if (ranking.metrics.some(metric => reflectsSecret(metric.key) || reflectsSecret(metric.label) || reflectsSecret(metric.value))) throw new Error('easyScholar 返回内容无效');
  return ranking;
}
