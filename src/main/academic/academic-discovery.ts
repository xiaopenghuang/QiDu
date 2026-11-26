import type { AcademicSearchPage, AcademicSearchResult, AcademicSearchSource } from '../../shared/academic-search';
import { keywordEvidence, searchKeywords } from '../../shared/search-keywords';
import { AcademicSearchService, type AcademicFetch } from './academic-search';

/** Sources produce candidates; only this service exposes discovery results to IPC.
 * Pagination is over the locally matched candidate set, never provider totals. */
export class AcademicDiscoveryService {
  private readonly providers: Record<AcademicSearchSource, AcademicSearchService>;
  private readonly results = new Map<string, AcademicSearchResult>();
  private busy = false;
  private closed = false;
  constructor(options: { fetchImpl?: AcademicFetch; now?: () => number } = {}) {
    this.providers = {
      crossref: new AcademicSearchService({ ...options, source: 'crossref', keywordPageSize: 100 }),
      openalex: new AcademicSearchService({ ...options, source: 'openalex', keywordPageSize: 100 }),
    };
  }
  async search(value: unknown): Promise<AcademicSearchPage> {
    if (this.closed) throw new Error('学术搜索服务已关闭');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('学术搜索参数无效');
    const input = value as Record<string, unknown>;
    if (Object.keys(input).some(key => !['query', 'page', 'mode', 'source'].includes(key)) || typeof input.query !== 'string' || input.query.length > 500 || /[\u0000-\u001f\u007f]/.test(input.query)) throw new Error('学术搜索参数无效');
    const source = input.source === undefined ? 'crossref' : input.source, mode = input.mode === undefined ? 'keyword' : input.mode, page = input.page === undefined ? 1 : input.page;
    if ((source !== 'crossref' && source !== 'openalex') || (mode !== 'title' && mode !== 'keyword') || typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 5 || (mode === 'title' && page !== 1)) throw new Error('学术搜索参数无效');
    const query = input.query.normalize('NFKC').trim();
    const keywords = mode === 'keyword' ? searchKeywords(query) : [];
    if (!query || (mode === 'keyword' && (!keywords.length || keywords.length > 32))) throw new Error('请输入 1 至 32 个有效关键词，可用空格分隔专业术语');
    if (this.busy) throw new Error('学术查询忙，请稍后重试');
    this.busy = true;
    try {
      const candidates = await this.providers[source].search({ query: mode === 'keyword' ? keywords.join(' ') : query, mode, page: 1 });
      if (this.closed) throw new Error('学术搜索服务已关闭');
      const matched = mode === 'keyword' ? candidates.items.map(result => ({ result, evidence: keywordEvidence(result.metadata.title, result.abstract, keywords) }))
        .filter(item => item.evidence.matches).sort((a, b) => b.evidence.titleTerms.length - a.evidence.titleTerms.length).map(item => item.result) : candidates.items;
      if (page > Math.max(1, Math.ceil(matched.length / 20))) throw new Error('筛选结果已变化，请回到第一页重新检索');
      for (const result of matched) { this.results.delete(result.id); this.results.set(result.id, structuredClone(result)); }
      while (this.results.size > 200) this.results.delete(this.results.keys().next().value!);
      return { query, source, mode, page, pageSize: mode === 'title' ? 100 : 20, total: matched.length,
        checkedCandidates: candidates.checkedCandidates, ...(mode === 'keyword' ? { sourceTotal: candidates.total, keywords } : {}),
        items: structuredClone(mode === 'title' ? matched : matched.slice((page - 1) * 20, page * 20)),
      };
    } finally { this.busy = false; }
  }
  resolve(id: unknown): AcademicSearchResult {
    if (this.closed) throw new Error('学术搜索服务已关闭');
    const result = typeof id === 'string' ? this.results.get(id) : undefined;
    if (!result) throw new Error('学术搜索结果不存在或已过期，请重新搜索');
    this.results.delete(result.id); this.results.set(result.id, result); return structuredClone(result);
  }
  cancel(): void { this.providers.crossref.cancel(); this.providers.openalex.cancel(); }
  close(): void { this.closed = true; this.providers.crossref.close(); this.providers.openalex.close(); this.results.clear(); }
}
