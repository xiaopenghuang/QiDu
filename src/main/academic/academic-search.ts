import type { BibliographicAuthor, BibliographicDetails, BibliographicMetadata } from '../../shared/contracts';
import { academicSourceLabels, type AcademicSearchPage, type AcademicSearchResult, type AcademicSearchSource } from '../../shared/academic-search';
import { normalizeDoi, normalizedTitle, sanitizePreprintMetadata } from '../metadata/metadata';
import { academicDoiUrl, validateAcademicSearchResult } from './academic-search-validation';
import { academicText as text } from './academic-search-text';
import { parseOpenAlexResult } from './academic-search-openalex';

export type AcademicFetch = (input: string, init: RequestInit) => Promise<Response>;
export interface AcademicSearchOptions { fetchImpl?: AcademicFetch; now?: () => number; source?: AcademicSearchSource; keywordPageSize?: 20 | 100 }
const API_URL = 'https://api.crossref.org/works';
const PAGE_SIZE = 20;
const TITLE_CANDIDATES = 100;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MIN_INTERVAL_MS = 500;
const CACHE_TTL_MS = 60_000;
const MAX_RESULTS = 200;
const MAX_PAGES = 64;

type Obj = Record<string, unknown>;
function object(value: unknown): Obj | null { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Obj : null; }
function first(value: unknown, max: number): string { return text(Array.isArray(value) ? value[0] : value, max); }
function year(work: Obj): number | null {
  for (const key of ['published-print', 'published-online', 'published', 'issued']) {
    const parts = object(work[key])?.['date-parts'];
    const value: unknown = Array.isArray(parts) && Array.isArray(parts[0]) ? parts[0][0] : undefined;
    if (typeof value === 'number' && Number.isInteger(value) && value >= 1800 && value <= 2199) return value;
  }
  return null;
}
function typeOf(value: unknown): BibliographicDetails['type'] {
  if (value === 'journal-article') return 'article-journal';
  if (value === 'proceedings-article') return 'paper-conference';
  if (value === 'posted-content') return 'preprint';
  if (value === 'book' || value === 'monograph') return 'book';
  return value === 'book-chapter' ? 'chapter' : 'unknown';
}
function parseResult(raw: unknown, retrievedAt: string, expectedTitle?: string): AcademicSearchResult | null {
  const work = object(raw); if (!work || typeof work.DOI !== 'string' || work.DOI.length > 300) return null;
  const doi = normalizeDoi(work.DOI); const title = first(work.title, expectedTitle === undefined ? 500 : MAX_RESPONSE_BYTES);
  if (!doi || !title || title.length > 500 || (expectedTitle !== undefined && normalizedTitle(title) !== expectedTitle)) return null;
  let url: string; try { url = academicDoiUrl(doi); } catch { return null; }
  const authors: BibliographicAuthor[] = [];
  for (const item of Array.isArray(work.author) ? work.author.slice(0, 100) : []) {
    const author = object(item); if (!author) continue;
    const literal = text(author.name, 200), given = text(author.given, 200), family = text(author.family, 200);
    if (literal) authors.push({ literal }); else if (given || family) authors.push({ ...(given ? { given } : {}), ...(family ? { family } : {}) });
  }
  const kind = typeOf(work.type);
  const metadata: BibliographicMetadata = sanitizePreprintMetadata({
    title, authors: authors.map(a => a.literal || [a.given, a.family].filter(Boolean).join(' ')).join('; ').slice(0, 1000), year: year(work), venue: first(work['container-title'], 500), doi,
    titleSource: 'crossref', bibliography: {
      type: kind, authors, volume: text(work.volume, 100), issue: text(work.issue, 100), pages: text(work.page, 100), publisher: text(work.publisher, 500),
      url, version: kind === 'preprint' ? 'preprint' : kind === 'unknown' ? 'unknown' : 'published', source: 'crossref', sourceUrl: API_URL + '/' + encodeURIComponent(doi), retrievedAt
    }
  });
  // The common preprint sanitizer restores a raw DOI URL; enforce safe path encoding here.
  if (metadata.bibliography) metadata.bibliography.url = url;
  return validateAcademicSearchResult({ id: doi, source: 'crossref', metadata, abstract: text(work.abstract, 100_000), url, retrievedAt });
}
function discard(response: Response): void { void response.body?.cancel().catch(() => undefined); }
async function readJson(response: Response, signal: AbortSignal, label: string): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) { discard(response); throw new Error(label + '响应超过2MB'); }
  if (!response.body) throw new Error(label + '响应为空');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  // Do not await cancel: even a non-cooperative stream must not extend the deadline.
  const cancel = (): void => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      signal.throwIfAborted(); const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength; if (size > MAX_RESPONSE_BYTES) throw new Error(label + '响应超过2MB'); chunks.push(part.value);
    }
    signal.throwIfAborted();
  } finally { signal.removeEventListener('abort', cancel); cancel(); reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown; } catch { throw new Error(label + '响应不是有效JSON'); }
}
interface CachedPage { metadata: Omit<AcademicSearchPage, 'items'>; ids: string[]; expires: number }
/** Bounded raw provider candidates. Production discovery applies keyword evidence. */
export class AcademicSearchService {
  private readonly fetchImpl: AcademicFetch;
  private readonly now: () => number;
  private readonly source: AcademicSearchSource;
  private readonly keywordPageSize: number;
  private readonly results = new Map<string, AcademicSearchResult>();
  private readonly pages = new Map<string, CachedPage>();
  private request: AbortController | undefined;
  private lastRequest = -Infinity;
  private closed = false;
  constructor(options: AcademicSearchOptions = {}) { this.fetchImpl = options.fetchImpl ?? fetch; this.now = options.now ?? Date.now; this.source = options.source ?? 'crossref'; this.keywordPageSize = options.keywordPageSize ?? PAGE_SIZE; }
  async search(value: unknown): Promise<AcademicSearchPage> {
    if (this.closed) throw new Error('学术搜索服务已关闭');
    const input = object(value); if (!input || Object.keys(input).some(k => k !== 'query' && k !== 'page' && k !== 'mode') || typeof input.query !== 'string' || input.query.length > 500) throw new Error('学术搜索参数无效');
    const query = input.query.normalize('NFKC').trim(); const page = input.page === undefined ? 1 : input.page;
    const mode = input.mode === undefined ? 'keyword' : input.mode;
    if (mode !== 'title' && mode !== 'keyword') throw new Error('学术搜索参数无效');
    const expectedTitle = mode === 'title' ? normalizedTitle(query) : undefined;
    if (mode === 'title' && (!expectedTitle || page !== 1)) throw new Error('学术搜索参数无效');
    const pageSize = mode === 'title' ? TITLE_CANDIDATES : this.keywordPageSize;
    const label = academicSourceLabels[this.source];
    if (!query || query.length > 500 || /[\u0000-\u001f\u007f]/.test(input.query) || typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 50) throw new Error('学术搜索参数无效');
    for (const [key, cached] of this.pages) if (cached.expires <= this.now()) this.pages.delete(key);
    const key = JSON.stringify([mode, query, page]); const cached = this.pages.get(key);
    if (cached && cached.ids.every(id => this.results.has(id))) {
      const items = cached.ids.map(id => this.resolve(id));
      if (expectedTitle === undefined || items.every(item => normalizedTitle(item.metadata.title) === expectedTitle)) return { ...cached.metadata, items };
    }
    this.pages.delete(key);
    if (this.request) throw new Error(label + '查询忙，请稍后重试');
    if (this.now() - this.lastRequest < MIN_INTERVAL_MS) throw new Error(label + '请求节流中，请稍后重试');
    const controller = new AbortController(); this.request = controller; this.lastRequest = this.now();
    const timer = setTimeout(() => controller.abort(new Error(label + '查询超时')), TIMEOUT_MS);
    let rejectAbort: () => void = () => undefined;
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', rejectAbort, { once: true });
    });
    const work = async (): Promise<AcademicSearchPage> => {
      const url = new URL(this.source === 'crossref' ? API_URL : 'https://api.openalex.org/works');
      if (this.source === 'crossref') {
        url.searchParams.set(mode === 'title' ? 'query.title' : 'query', query); url.searchParams.set('rows', String(pageSize)); url.searchParams.set('offset', String((page - 1) * pageSize));
        url.searchParams.set('select', 'DOI,title,author,published-print,published-online,published,issued,container-title,type,volume,issue,page,publisher,abstract');
      } else {
        url.searchParams.set(mode === 'title' ? 'search.title' : 'search.title_and_abstract', query);
        url.searchParams.set('per-page', String(pageSize)); url.searchParams.set('page', String(page));
        url.searchParams.set('select', 'id,doi,title,authorships,publication_year,type,primary_location,biblio,abstract_inverted_index');
      }
      let response: Response;
      try { response = await this.fetchImpl(url.href, { method: 'GET', redirect: 'error', credentials: 'omit', signal: controller.signal, headers: { Accept: 'application/json', 'User-Agent': 'Qidu/0.1 (local academic search)' } }); }
      catch { controller.signal.throwIfAborted(); throw new Error(label + '暂不可用，请检查网络后重试'); }
      if (controller.signal.aborted) { discard(response); controller.signal.throwIfAborted(); }
      if (response.redirected || (response.url && response.url !== url.href) || (response.status >= 300 && response.status < 400)) { discard(response); throw new Error(label + '重定向已拒绝'); }
      if (response.status === 429) {
        const retry = response.headers.get('retry-after'); const seconds = retry && /^\d{1,5}$/.test(retry) ? Number(retry) : 0;
        discard(response); throw new Error(label + '请求受限（HTTP 429），请' + (seconds ? seconds + '秒后' : '稍后') + '重试');
      }
      if (response.status !== 200) { discard(response); throw new Error(label + '暂不可用（HTTP ' + response.status + '），可稍后重试或切换来源'); }
      if (!/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) { discard(response); throw new Error(label + '响应类型无效'); }
      const payload = object(await readJson(response, controller.signal, label)); const message = object(payload?.message);
      const rawItems = this.source === 'crossref' ? message?.items : payload?.results;
      const total = this.source === 'crossref' ? message?.['total-results'] : object(payload?.meta)?.count;
      if ((this.source === 'crossref' && payload?.status !== 'ok') || !Array.isArray(rawItems) || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) throw new Error(label + '响应结构无效');
      const retrievedAt = new Date(this.now()).toISOString(); const unique = new Map<string, AcademicSearchResult>();
      const candidates = rawItems.slice(0, pageSize);
      for (const raw of candidates) { const result = this.source === 'crossref' ? parseResult(raw, retrievedAt, expectedTitle) : parseOpenAlexResult(raw, retrievedAt, expectedTitle); if (result) unique.set(result.id, result); }
      controller.signal.throwIfAborted();
      const items = [...unique.values()];
      for (const result of items) { this.results.delete(result.id); this.results.set(result.id, result); }
      while (this.results.size > MAX_RESULTS) this.results.delete(this.results.keys().next().value!);
      const metadata: CachedPage['metadata'] = { query, page, pageSize, mode, source: this.source, total: mode === 'title' ? items.length : total, ...(mode === 'title' || this.keywordPageSize === 100 ? { checkedCandidates: candidates.length } : {}) };
      const result: AcademicSearchPage = { ...metadata, items };
      // Page entries hold IDs only: full result objects are bounded to 200 across all caches.
      this.pages.set(key, { metadata, ids: items.map(item => item.id), expires: this.now() + CACHE_TTL_MS });
      while (this.pages.size > MAX_PAGES) this.pages.delete(this.pages.keys().next().value!);
      return structuredClone(result);
    };
    try { return await Promise.race([work(), aborted]); }
    catch (error) { if (controller.signal.aborted) throw controller.signal.reason; throw error; }
    finally { clearTimeout(timer); controller.signal.removeEventListener('abort', rejectAbort); controller.abort(); if (this.request === controller) this.request = undefined; }
  }
  resolve(id: unknown): AcademicSearchResult {
    if (this.closed) throw new Error('学术搜索服务已关闭');
    if (typeof id !== 'string' || !id || id.length > 300 || normalizeDoi(id) !== id) throw new Error('学术搜索结果ID无效');
    const result = this.results.get(id); if (!result) throw new Error('学术搜索结果不存在或已过期，请重新搜索');
    this.results.delete(id); this.results.set(id, result); return structuredClone(result);
  }
  cancel(): void { this.request?.abort(new Error('Crossref查询已取消')); }
  close(): void { this.closed = true; this.cancel(); this.results.clear(); this.pages.clear(); }
}
