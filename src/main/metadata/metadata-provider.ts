import type { MetadataLookup } from '../../shared/contracts';
import { METADATA_PROVIDERS, type MetadataProviderId, type MetadataProviderOptions, type MetadataProviderResult } from '../../shared/metadata-provider';
import { lookupBibliographicMetadata, lookupOpenAlex, type CrossrefFetch } from './metadata-sources';
import { lookupCrossref, normalizeDoi, normalizedTitle, usefulTitle } from './metadata';
import { MetadataProviderCache, METADATA_CACHE_TTL_MS, METADATA_PARSER_VERSION } from './metadata-provider-cache';
export { METADATA_PROVIDERS } from '../../shared/metadata-provider';
export type { MetadataProviderId, MetadataProviderOptions, MetadataProviderResult } from '../../shared/metadata-provider';

export function validateMetadataProviderOptions(value: unknown): MetadataProviderOptions {
  if (value === undefined) return { provider: 'auto', online: true, refresh: false };
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('元数据提供器选项必须是对象');
  const o = value as Record<string, unknown>;
  if (Object.keys(o).some(key => !['provider', 'online', 'refresh'].includes(key))) throw new Error('元数据提供器选项字段不合法');
  if (o.provider !== undefined && !METADATA_PROVIDERS.some(p => p.id === o.provider)) throw new Error('不支持的元数据提供器');
  if (o.online !== undefined && typeof o.online !== 'boolean' || o.refresh !== undefined && typeof o.refresh !== 'boolean') throw new Error('联网/刷新选项必须是布尔值');
  return { provider: o.provider as MetadataProviderId | undefined ?? 'auto', online: o.online ?? true, refresh: o.refresh ?? false };
}
function queryValue(value: unknown): { doi: string; title: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('书目查询参数无效');
  const q = value as Record<string, unknown>;
  if (Object.keys(q).some(k => k !== 'doi' && k !== 'title') || q.doi !== undefined && typeof q.doi !== 'string' || q.title !== undefined && typeof q.title !== 'string') throw new Error('书目查询参数无效');
  const rawDoi = (q.doi as string | undefined ?? '').trim(); const doi = normalizeDoi(rawDoi);
  if (rawDoi && (!doi || rawDoi.length > 300)) throw new Error('DOI格式无效');
  const rawTitle = q.title as string | undefined ?? '';
  const title = rawTitle.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (rawTitle.length > 500 || title && (!usefulTitle(title) || /^https?:\/\//i.test(title))) throw new Error('题名需要可靠的2至500个字符（英文至少8个）');
  if (!doi && !title) throw new Error('请提供DOI或可靠的完整题名');
  return { doi, title };
}
export class MetadataProviderService {
  private readonly cache: MetadataProviderCache;
  private readonly fetchImpl: CrossrefFetch;
  private readonly now: () => number;
  private epoch = 0;
  private closed = false;
  private readonly pending = new Map<string, Promise<MetadataLookup>>();
  constructor(cachePath: string, ports: { fetch?: CrossrefFetch; now?: () => number } = {}) {
    this.cache = new MetadataProviderCache(cachePath); this.now = ports.now ?? Date.now;
    const transport = ports.fetch ?? fetch;
    // Always wrap native fetch, so the legacy process-local cache cannot shadow SQLite TTL/reset.
    this.fetchImpl = (input, init) => transport(input, init);
  }
  async lookup(query: { doi?: string; title?: string }, options?: MetadataProviderOptions): Promise<MetadataProviderResult> {
    if (this.closed) throw new Error('元数据提供器已关闭');
    const o = validateMetadataProviderOptions(options), q = queryValue(query);
    const provider = o.provider ?? 'auto', online = o.online ?? true;
    if (provider === 'openalex' && !q.title) throw new Error('OpenAlex需要已核实完整题名，不使用DOI或文件名代替');
    const source = provider === 'crossref' || provider === 'auto' && q.doi && !/^10\.48550\/arxiv\./i.test(q.doi) || provider === 'auto' && !q.title ? 'crossref' : 'openalex';
    const key = JSON.stringify([METADATA_PARSER_VERSION, provider, q.doi, normalizedTitle(q.title)]);
    const now = this.now(); const cached = this.cache.get(key, now);
    if (cached && (!online || !o.refresh && cached.expiresAt > now)) {
      const stale = cached.expiresAt <= now;
      const cachedAt = new Date(cached.cachedAt).toISOString(), expiresAt = new Date(cached.expiresAt).toISOString();
      return { ...cached.result, provider, cache: stale ? 'stale' : 'fresh', online, cachedAt, expiresAt,
        notices: [...cached.result.notices ?? [], '元数据来自本地缓存（' + cached.result.source + '），获取时间：' + cachedAt + (stale ? '；已超过5分钟联网有效期' : '')],
        ...(stale ? { warnings: [...cached.result.warnings ?? [], '离线缓存已过期，请联网核验后再采用；不得自动应用'] } : {}),
      };
    }
    if (!online) return { source, query: q.doi || q.title, candidates: [], provider, cache: 'miss', online: false, notices: ['离线模式：没有可用的本地元数据缓存，未发送网络请求'] };
    const epoch = this.epoch;
    let pending = this.pending.get(key);
    if (!pending) {
      pending = provider === 'crossref' ? lookupCrossref(q.doi ? { doi: q.doi } : { title: q.title }, this.fetchImpl)
        : provider === 'openalex' ? lookupOpenAlex(q.title, this.fetchImpl) : lookupBibliographicMetadata(q, this.fetchImpl);
      this.pending.set(key, pending);
    }
    let result: MetadataLookup;
    try { result = await pending; } finally { if (this.pending.get(key) === pending) this.pending.delete(key); }
    if (this.closed || epoch !== this.epoch) throw new Error('元数据提供器已重置或关闭，请重新查询');
    const storedAt = this.now(), stored = this.cache.put(key, result, storedAt);
    return { ...structuredClone(result), provider, cache: 'network', online: true,
      ...(stored ? { cachedAt: new Date(storedAt).toISOString(), expiresAt: new Date(storedAt + METADATA_CACHE_TTL_MS).toISOString() } : {}),
    };
  }
  reset(): void { if (this.closed) throw new Error('元数据提供器已关闭'); this.epoch++; this.pending.clear(); this.cache.reset(); }
  close(): void { if (this.closed) return; this.closed = true; this.epoch++; this.pending.clear(); this.cache.close(); }
}
