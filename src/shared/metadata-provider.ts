import type { MetadataLookup } from './contracts';

export type MetadataProviderId = 'auto' | 'crossref' | 'openalex';
export interface MetadataProviderOptions { provider?: MetadataProviderId; online?: boolean; refresh?: boolean }
export type MetadataCacheState = 'network' | 'fresh' | 'stale' | 'miss';
export interface MetadataProviderResult extends MetadataLookup {
  provider: MetadataProviderId;
  cache: MetadataCacheState;
  online: boolean;
  cachedAt?: string;
  expiresAt?: string;
}
export const METADATA_PROVIDERS: readonly { id: MetadataProviderId; label: string; description: string }[] = [
  { id: 'auto', label: '自动选择', description: 'DOI 使用 Crossref；完整题名使用 OpenAlex，并仅在可信 PMLR 页面核验正式出版版。' },
  { id: 'crossref', label: 'Crossref', description: '按 DOI 或完整题名精确查询 Crossref，不进行模糊自动覆盖。' },
  { id: 'openalex', label: 'OpenAlex + PMLR 核验', description: '需要已核实完整题名；PMLR 仅作为可信出版补全，不接受任意出版页面。' },
];
