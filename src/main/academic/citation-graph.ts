import type { AcademicSearchResult, SavedReference } from '../../shared/academic-search';
import type { CitationGraphNode, CitationGraphResult } from '../../shared/citation-graph';
import type { Paper } from '../../shared/contracts';
import { parseOpenAlexResult } from './academic-search-openalex';
import { academicDoiUrl } from './academic-search-validation';
import { normalizeDoi, normalizedTitle } from '../metadata/metadata';

export type CitationGraphFetch = (input: string, init: RequestInit) => Promise<Response>;

export interface CitationGraphLibraryPort {
  snapshot(): { papers: Paper[] };
  savedReferences(): SavedReference[];
  saveReference(result: AcademicSearchResult): SavedReference;
}

export interface CitationGraphServiceOptions {
  library: CitationGraphLibraryPort;
  fetchImpl?: CitationGraphFetch;
  now?: () => number;
}

const OPENALEX_API = 'https://api.openalex.org/works';
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const CACHE_TTL_MS = 10 * 60_000;
const MAX_CACHE_ENTRIES = 40;
const MAX_STORED_NODES = 400;
const MAX_NEIGHBORS = 25;
const WORK_SELECT = 'id,doi,title,authorships,publication_year,type,primary_location,open_access,biblio,cited_by_count,abstract_inverted_index';
const SEED_SELECT = 'id,doi,title,publication_year,cited_by_count,referenced_works';

type Obj = Record<string, unknown>;
function asObj(value: unknown): Obj | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function extractOpenAlexShortId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = /^(?:https:\/\/openalex\.org\/)?(W\d+)$/.exec(raw.trim());
  return match ? match[1] : null;
}

function safeHttpsUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : '';
  } catch {
    return '';
  }
}

interface RawGraphNode {
  openAlexId: string;
  doi: string;
  title: string;
  authors: string;
  year: number | null;
  venue: string;
  citedByCount: number;
  url: string;
  oaPdfUrl: string;
  searchResult: AcademicSearchResult | null;
}

interface CachedGraph {
  paperId: string;
  seedOpenAlexId: string | null;
  seedTitle: string;
  seedDoi: string;
  seedCitedByCount: number;
  seedReferenceCount: number;
  references: RawGraphNode[];
  citedBy: RawGraphNode[];
  fetchedAt: string;
  expiresAt: number;
  message?: string;
}

export class CitationGraphService {
  private readonly library: CitationGraphLibraryPort;
  private readonly fetchImpl: CitationGraphFetch;
  private readonly now: () => number;
  private readonly cache = new Map<string, CachedGraph>();
  private readonly nodeRegistry = new Map<string, RawGraphNode>();

  constructor(options: CitationGraphServiceOptions) {
    this.library = options.library;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  private async fetchJson(url: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('OpenAlex 引文查询超时，请稍后重试')), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(url, {
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Qidu/0.1 (local citation graph)',
        },
      });
      if (response.status === 404) return null;
      if (response.status === 429) {
        throw new Error('OpenAlex 请求过于频繁（HTTP 429），请稍后重试');
      }
      if (response.status !== 200) {
        throw new Error(`OpenAlex 引文服务暂不可用（HTTP ${response.status}）`);
      }
      const text = await response.text();
      if (text.length > MAX_RESPONSE_BYTES) {
        throw new Error('OpenAlex 响应体超过安全上限');
      }
      return JSON.parse(text) as unknown;
    } catch (cause) {
      if (controller.signal.aborted) {
        throw controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new Error('OpenAlex 引文查询超时');
      }
      throw cause instanceof Error ? cause : new Error('无法连接 OpenAlex 引文服务');
    } finally {
      clearTimeout(timer);
    }
  }

  private parseWorkNode(raw: unknown, retrievedAt: string): RawGraphNode | null {
    const work = asObj(raw);
    if (!work) return null;
    const openAlexId = extractOpenAlexShortId(work.id);
    const title = cleanText(work.title, 400);
    if (!openAlexId || !title) return null;

    const doi = normalizeDoi(work.doi) || '';
    const authorsList: string[] = [];
    if (Array.isArray(work.authorships)) {
      for (const item of work.authorships.slice(0, 12)) {
        const name = cleanText(asObj(asObj(item)?.author)?.display_name, 120);
        if (name) authorsList.push(name);
      }
    }
    const year = typeof work.publication_year === 'number' && Number.isInteger(work.publication_year) && work.publication_year >= 1800 && work.publication_year <= 2199
      ? work.publication_year
      : null;
    const location = asObj(work.primary_location);
    const source = asObj(location?.source);
    const venue = cleanText(source?.display_name, 200);
    const citedByCount = typeof work.cited_by_count === 'number' && Number.isFinite(work.cited_by_count) && work.cited_by_count >= 0
      ? Math.floor(work.cited_by_count)
      : 0;

    let url = `https://openalex.org/${openAlexId}`;
    if (doi) {
      try { url = academicDoiUrl(doi); } catch { /* fallback to openalex url */ }
    }
    const oaObj = asObj(work.open_access);
    const oaPdfUrl = safeHttpsUrl(location?.pdf_url) || safeHttpsUrl(oaObj?.oa_url);

    // Parse full AcademicSearchResult when a valid DOI exists so it can be saved directly to saved_references
    const searchResult = parseOpenAlexResult(work, retrievedAt);

    return {
      openAlexId,
      doi,
      title,
      authors: authorsList.join('; '),
      year,
      venue,
      citedByCount,
      url,
      oaPdfUrl,
      searchResult,
    };
  }

  private attachLocalMatches(nodes: readonly RawGraphNode[]): CitationGraphNode[] {
    const papers = this.library.snapshot().papers;
    const refs = this.library.savedReferences();

    const paperByDoi = new Map<string, string>();
    const paperByTitle = new Map<string, string>();
    for (const p of papers) {
      const d = normalizeDoi(p.doi);
      if (d) paperByDoi.set(d, p.id);
      const t1 = normalizedTitle(p.bibliographicTitle || '');
      const t2 = normalizedTitle(p.title);
      if (t1) paperByTitle.set(t1, p.id);
      if (t2) paperByTitle.set(t2, p.id);
    }

    const refByDoi = new Map<string, string>();
    for (const r of refs) {
      const d = normalizeDoi(r.result.metadata.doi || r.result.id);
      if (d) refByDoi.set(d, r.id);
    }

    return nodes.map(node => {
      const localPaperId = (node.doi && paperByDoi.get(node.doi))
        || paperByTitle.get(normalizedTitle(node.title))
        || null;
      const savedReferenceId = (node.doi && refByDoi.get(node.doi)) || null;
      return {
        openAlexId: node.openAlexId,
        doi: node.doi,
        title: node.title,
        authors: node.authors,
        year: node.year,
        venue: node.venue,
        citedByCount: node.citedByCount,
        url: node.url,
        oaPdfUrl: node.oaPdfUrl,
        localPaperId,
        savedReferenceId,
      };
    });
  }

  private registerNodes(nodes: readonly RawGraphNode[]): void {
    for (const node of nodes) {
      this.nodeRegistry.delete(node.openAlexId);
      this.nodeRegistry.set(node.openAlexId, node);
    }
    while (this.nodeRegistry.size > MAX_STORED_NODES) {
      const oldest = this.nodeRegistry.keys().next().value;
      if (oldest) this.nodeRegistry.delete(oldest);
      else break;
    }
  }

  private async resolveSeedWork(paper: Paper): Promise<Obj | null> {
    const doi = normalizeDoi(paper.doi);
    if (doi) {
      const url = `${OPENALEX_API}/https://doi.org/${encodeURIComponent(doi)}?select=${SEED_SELECT}`;
      const found = asObj(await this.fetchJson(url));
      if (found && extractOpenAlexShortId(found.id)) return found;
    }

    const title = (paper.bibliographicTitle?.trim() || paper.title).trim();
    const targetNorm = normalizedTitle(title);
    if (!targetNorm || targetNorm.length < 4) return null;

    const url = new URL(OPENALEX_API);
    url.searchParams.set('search.title', title.slice(0, 240));
    url.searchParams.set('per-page', '5');
    url.searchParams.set('select', SEED_SELECT);
    const payload = asObj(await this.fetchJson(url.href));
    const results = Array.isArray(payload?.results) ? payload.results : [];
    for (const item of results) {
      const work = asObj(item);
      if (!work) continue;
      const candTitle = normalizedTitle(cleanText(work.title, 400));
      if (!candTitle) continue;
      const yearMatch = !paper.year || !work.publication_year || Math.abs(Number(work.publication_year) - paper.year) <= 1;
      if (candTitle === targetNorm && yearMatch) return work;
    }
    return null;
  }

  async getCitationGraph(paperId: string, refresh = false): Promise<CitationGraphResult> {
    const paper = this.library.snapshot().papers.find(p => p.id === paperId);
    if (!paper) throw new Error('文献不存在或已移入回收站');

    const nowMs = this.now();
    const cached = this.cache.get(paperId);
    if (!refresh && cached && cached.expiresAt > nowMs) {
      return {
        paperId: cached.paperId,
        seedOpenAlexId: cached.seedOpenAlexId,
        seedTitle: cached.seedTitle,
        seedDoi: cached.seedDoi,
        seedCitedByCount: cached.seedCitedByCount,
        seedReferenceCount: cached.seedReferenceCount,
        references: this.attachLocalMatches(cached.references),
        citedBy: this.attachLocalMatches(cached.citedBy),
        fetchedAt: cached.fetchedAt,
        cached: true,
        ...(cached.message ? { message: cached.message } : {}),
      };
    }

    const seed = await this.resolveSeedWork(paper);
    const fetchedAt = new Date(nowMs).toISOString();
    const fallbackTitle = paper.bibliographicTitle?.trim() || paper.title;

    if (!seed) {
      const empty: CachedGraph = {
        paperId,
        seedOpenAlexId: null,
        seedTitle: fallbackTitle,
        seedDoi: normalizeDoi(paper.doi) || '',
        seedCitedByCount: 0,
        seedReferenceCount: 0,
        references: [],
        citedBy: [],
        fetchedAt,
        expiresAt: nowMs + CACHE_TTL_MS,
        message: '未在 OpenAlex 中匹配到该文献记录（可先补全 DOI 或正式英文题名后重试）',
      };
      this.storeCache(paperId, empty);
      return {
        paperId,
        seedOpenAlexId: null,
        seedTitle: fallbackTitle,
        seedDoi: empty.seedDoi,
        seedCitedByCount: 0,
        seedReferenceCount: 0,
        references: [],
        citedBy: [],
        fetchedAt,
        cached: false,
        message: empty.message,
      };
    }

    const seedId = extractOpenAlexShortId(seed.id)!;
    const seedTitle = cleanText(seed.title, 400) || fallbackTitle;
    const seedDoi = normalizeDoi(seed.doi) || normalizeDoi(paper.doi) || '';
    const seedCitedByCount = typeof seed.cited_by_count === 'number' && Number.isFinite(seed.cited_by_count)
      ? Math.max(0, Math.floor(seed.cited_by_count))
      : 0;
    const rawRefs = Array.isArray(seed.referenced_works) ? seed.referenced_works : [];
    const refIds = rawRefs
      .map(extractOpenAlexShortId)
      .filter((id): id is string => Boolean(id))
      .slice(0, MAX_NEIGHBORS);

    const [refsPayload, citedByPayload] = await Promise.all([
      refIds.length > 0
        ? (() => {
            const u = new URL(OPENALEX_API);
            u.searchParams.set('filter', `openalex:${refIds.join('|')}`);
            u.searchParams.set('per-page', String(MAX_NEIGHBORS));
            u.searchParams.set('select', WORK_SELECT);
            return this.fetchJson(u.href);
          })()
        : Promise.resolve(null),
      (() => {
        const u = new URL(OPENALEX_API);
        u.searchParams.set('filter', `cites:${seedId}`);
        u.searchParams.set('sort', 'cited_by_count:desc');
        u.searchParams.set('per-page', String(MAX_NEIGHBORS));
        u.searchParams.set('select', WORK_SELECT);
        return this.fetchJson(u.href);
      })(),
    ]);

    const refResults = Array.isArray(asObj(refsPayload)?.results) ? (asObj(refsPayload)!.results as unknown[]) : [];
    const citedByResults = Array.isArray(asObj(citedByPayload)?.results) ? (asObj(citedByPayload)!.results as unknown[]) : [];

    const references = refResults
      .map(item => this.parseWorkNode(item, fetchedAt))
      .filter((n): n is RawGraphNode => Boolean(n));
    const citedBy = citedByResults
      .map(item => this.parseWorkNode(item, fetchedAt))
      .filter((n): n is RawGraphNode => Boolean(n));

    this.registerNodes([...references, ...citedBy]);

    const entry: CachedGraph = {
      paperId,
      seedOpenAlexId: seedId,
      seedTitle,
      seedDoi,
      seedCitedByCount,
      seedReferenceCount: rawRefs.length,
      references,
      citedBy,
      fetchedAt,
      expiresAt: nowMs + CACHE_TTL_MS,
    };
    this.storeCache(paperId, entry);

    return {
      paperId,
      seedOpenAlexId: seedId,
      seedTitle,
      seedDoi,
      seedCitedByCount,
      seedReferenceCount: rawRefs.length,
      references: this.attachLocalMatches(references),
      citedBy: this.attachLocalMatches(citedBy),
      fetchedAt,
      cached: false,
    };
  }

  saveCitationNode(rawOpenAlexId: string): SavedReference {
    const shortId = extractOpenAlexShortId(rawOpenAlexId);
    if (!shortId) throw new Error('引文 OpenAlex 标识无效');
    const node = this.nodeRegistry.get(shortId);
    if (!node) throw new Error('该引文条目已过期，请重新加载引文脉络');
    if (!node.searchResult) {
      throw new Error('该引文缺少有效 DOI，无法存为离线书目（可直接点击「打开网页」查阅）');
    }
    return this.library.saveReference(node.searchResult);
  }

  private storeCache(paperId: string, entry: CachedGraph): void {
    this.cache.delete(paperId);
    this.cache.set(paperId, entry);
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
      else break;
    }
  }
}
