import type { BibliographicAuthor, BibliographicDetails, BibliographicMetadata, MetadataLookup } from '../../shared/contracts';
import { lookupCrossref, normalizeDoi, normalizedTitle, sanitizePreprintMetadata, usefulTitle, type CrossrefFetch } from './metadata';
export type { CrossrefFetch } from './metadata';

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 8000;
const MAX_RESULTS = 5;
const CACHE_LIMIT = 32;
const CACHE_TTL_MS = 5 * 60 * 1000;
// Successful lookups only; callers receive copies so an editor cannot mutate cached data.
const cache = new Map<string, { expires: number; result: MetadataLookup }>();
function record(value: unknown): Record<string, unknown> | null { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null; }
function text(value: unknown, max = 500): string { return typeof value === 'string' ? value.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''; }
function year(value: unknown): number | null { return typeof value === 'number' && Number.isInteger(value) && value >= 1800 && value <= 2199 ? value : null; }
function httpsUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2000) return '';
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''; } catch { return ''; }
}
async function readBounded(response: Response, label: string): Promise<string> {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_BYTES) { await response.body?.cancel(); throw new Error(label + '响应超过1MB'); }
  if (!response.body) throw new Error(label + '响应为空');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength; if (size > MAX_BYTES) throw new Error(label + '响应超过1MB'); chunks.push(next.value); }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error(label + '响应编码无效'); }
}
/** Only called with locally constructed fixed-origin URLs. Covers both headers and streaming body. */
async function request(url: URL, label: string, html: boolean, fetchImpl: CrossrefFetch): Promise<string> {
  const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
  const work = async (): Promise<string> => {
    let response: Response;
    try { response = await fetchImpl(url.href, { method: 'GET', redirect: 'error', credentials: 'omit', signal: controller.signal, headers: { Accept: html ? 'text/html' : 'application/json', 'User-Agent': 'Qidu/0.1 (local bibliographic lookup)' } }); }
    catch { throw new SourceUnavailableError(label + '暂不可用，请检查网络后重试'); }
    // A mock/alternate transport must honor the same restrictions as native fetch.
    if (response.redirected || (response.url && response.url !== url.href) || (response.status >= 300 && response.status < 400)) { await response.body?.cancel(); throw new Error(label + '重定向已拒绝'); }
    if (response.status !== 200) {
      await response.body?.cancel();
      const retry = response.headers.get('retry-after'); const seconds = retry && /^\d{1,6}$/.test(retry) ? Number(retry) : null;
      throw new SourceUnavailableError(response.status === 429 ? label + '请求受限（HTTP 429）' + (seconds ? '，请在' + seconds + '秒后重试' : '，请稍后重试') : label + '暂不可用（HTTP ' + response.status + '）');
    }
    const type = response.headers.get('content-type') ?? '';
    if (!(html ? /^text\/html(?:\s*;|$)/i : /^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i).test(type)) { await response.body?.cancel(); throw new Error(label + '响应类型无效'); }
    return readBounded(response, label);
  };
  try { return await Promise.race([work(), new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new SourceUnavailableError(label + '查询超时')); }, TIMEOUT_MS); })]); }
  finally { if (timer) clearTimeout(timer); controller.abort(); }
}
class SourceUnavailableError extends Error {}
interface OpenAlexCandidate { metadata: BibliographicMetadata; locations: unknown[] }
function openAlexCandidate(value: unknown, query: string): OpenAlexCandidate | null {
  const work = record(value); if (!work) return null;
  const title = usefulTitle(work.title); if (!title || normalizedTitle(title) !== normalizedTitle(query)) return null;
  const id = text(work.id, 100); if (!/^https:\/\/openalex\.org\/W\d+$/i.test(id)) return null;
  const names: BibliographicAuthor[] = [];
  for (const value of Array.isArray(work.authorships) ? work.authorships.slice(0, 100) : []) {
    const literal = text(record(record(value)?.author)?.display_name, 200); if (literal) names.push({ literal });
  }
  const doi = normalizeDoi(work.doi); const primary = record(work.primary_location); const source = record(primary?.source); const biblio = record(work.biblio);
  const preprint = work.type === 'preprint' || /^10\.48550\/arxiv\./i.test(doi);
  const type: BibliographicDetails['type'] = preprint ? 'preprint' : (work.type === 'article' || work.type === 'journal-article') ? 'article-journal' : (work.type === 'conference-paper' || work.type === 'proceedings-article') ? 'paper-conference' : work.type === 'book' ? 'book' : work.type === 'book-chapter' ? 'chapter' : 'unknown';
  const first = text(biblio?.first_page, 40); const last = text(biblio?.last_page, 40);
  const metadata: BibliographicMetadata = {
    title, doi, authors: names.map(name => name.literal).join('; ').slice(0, 1000), year: year(work.publication_year), venue: preprint ? '' : text(source?.display_name), titleSource: 'openalex',
    bibliography: { type, authors: names, volume: preprint ? '' : text(biblio?.volume, 100), issue: preprint ? '' : text(biblio?.issue, 100), pages: preprint ? '' : first && last && first !== last ? first + '-' + last : first, publisher: preprint ? '' : text(source?.host_organization_name), url: preprint && doi ? 'https://doi.org/' + doi : httpsUrl(primary?.landing_page_url) || id, version: preprint ? 'preprint' : primary?.version === 'publishedVersion' && type !== 'unknown' ? 'published' : 'unknown', source: 'openalex', sourceUrl: id, retrievedAt: new Date().toISOString() },
  };
  return { metadata: sanitizePreprintMetadata(metadata), locations: [primary, ...(Array.isArray(work.locations) ? work.locations.slice(0, 100) : [])] };
}
/** Accept publisher locations only; transform its stable PDF path without fetching the PDF. */
function pmlrHtmlUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2000 || /[\\\s]/.test(value)) return '';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname !== 'proceedings.mlr.press' || url.port || url.username || url.password || url.search || url.hash) return '';
    const html = url.pathname.match(/^\/(v\d{1,5})\/([a-zA-Z0-9_-]{1,100})\.html$/);
    const pdf = url.pathname.match(/^\/(v\d{1,5})\/([a-zA-Z0-9_-]{1,100})\/([a-zA-Z0-9_-]{1,100})\.pdf$/);
    if (html) return 'https://proceedings.mlr.press/' + html[1] + '/' + html[2] + '.html';
    if (pdf && pdf[2] === pdf[3]) return 'https://proceedings.mlr.press/' + pdf[1] + '/' + pdf[2] + '.html';
  } catch { /* Not a publisher location. */ }
  return '';
}
function pmlrLocation(candidate: OpenAlexCandidate): string {
  for (const value of candidate.locations) { const location = record(value); if (!location) continue; const url = pmlrHtmlUrl(location.landing_page_url) || pmlrHtmlUrl(location.pdf_url); if (url) return url; }
  return '';
}
function entities(value: string): string {
  const named: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—', eacute: 'é', ccedil: 'ç', uml: '¨' };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity.startsWith('#')) { const point = Number.parseInt(entity.slice(entity[1]?.toLowerCase() === 'x' ? 2 : 1), entity[1]?.toLowerCase() === 'x' ? 16 : 10); return Number.isInteger(point) && point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : ''; }
    return named[entity.toLowerCase()] ?? whole;
  });
}
/** Small data-only BibTeX field reader: braces/quoted values, no macros, no evaluation. */
function bibFields(html: string): Map<string, string> {
  const out = new Map<string, string>(); const start = /@inproceedings\s*\{[^,{}]{1,200},/i.exec(html); if (!start) return out;
  const input = html.slice(start.index + start[0].length, start.index + 100000); let pos = 0;
  for (let field = 0; field < 100 && pos < input.length; field++) {
    const match = /^\s*,?\s*([a-z][a-z0-9_-]*)\s*=\s*/i.exec(input.slice(pos)); if (!match) break;
    const key = match[1].toLowerCase(); pos += match[0].length;
    const opening = input[pos]; let value = '';
    if (opening === '{' || opening === '"') {
      pos++; let depth = 1; const begin = pos;
      while (pos < input.length && depth > 0) {
        if (input[pos] === '\\') { pos += 2; continue; }
        if (opening === '{' && input[pos] === '{') depth++;
        if ((opening === '{' && input[pos] === '}') || (opening === '"' && input[pos] === '"')) depth--;
        if (depth > 32) return new Map(); if (depth > 0) pos++;
      }
      if (depth) return new Map(); value = input.slice(begin, pos++);
    } else { const number = /^\d+/.exec(input.slice(pos)); if (!number) break; value = number[0]; pos += value.length; }
    if (out.has(key)) return new Map(); out.set(key, entities(value));
  }
  return out;
}
function bibText(value: string | undefined): string {
  // Common accents only. Unknown TeX remains unmatched rather than being executed/guessed.
  return text((value ?? '').replace(/\\c\s*\{c\}/g, 'ç').replace(/\\c\s*\{C\}/g, 'Ç').replace(/\\(["'\x60^~])\s*\{?([A-Za-z])\}?/g, (_all, mark: string, letter: string) => (letter + ({ '"': '\u0308', "'": '\u0301', '\x60': '\u0300', '^': '\u0302', '~': '\u0303' }[mark] ?? '')).normalize('NFC')).replace(/[{}]/g, ''), 1000);
}
function authorKey(name: string): string { return name.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en-US').split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' '); }
function sameAuthors(left: BibliographicAuthor[], right: BibliographicAuthor[]): boolean {
  return left.length > 0 && left.length === right.length && left.every((author, index) => authorKey(author.literal || [author.given, author.family].filter(Boolean).join(' ')) === authorKey(right[index].literal || [right[index].given, right[index].family].filter(Boolean).join(' ')));
}
function pmlrMetadata(html: string, url: string, candidate: BibliographicMetadata): BibliographicMetadata {
  const safeHtml = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  const meta = new Map<string, string[]>();
  for (const tag of safeHtml.match(/<meta\s[^>]{1,20000}>/gi)?.slice(0, 500) ?? []) {
    const attrs = new Map<string, string>();
    for (const match of tag.matchAll(/([a-z_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) attrs.set(match[1].toLowerCase(), entities(match[2] ?? match[3]));
    const name = attrs.get('name')?.toLowerCase(); const content = attrs.get('content'); if (name?.startsWith('citation_') && content) meta.set(name, [...(meta.get(name) ?? []), text(content, 1000)]);
  }
  const one = (name: string): string => meta.get(name)?.[0] ?? '';
  const title = usefulTitle(one('citation_title')); const names: BibliographicAuthor[] = (meta.get('citation_author') ?? []).slice(0, 100).map(literal => ({ literal }));
  if (!title || normalizedTitle(title) !== normalizedTitle(candidate.title) || !sameAuthors(names, candidate.bibliography?.authors ?? [])) throw new Error('PMLR题名或作者与候选不符');
  const bib = bibFields(entities(safeHtml)); const bibTitle = bibText(bib.get('title'));
  if (bibTitle && normalizedTitle(bibTitle) !== normalizedTitle(title)) throw new Error('PMLR引用题名冲突');
  const bibAuthors = (bib.get('author') ?? '').split(/\s+and\s+/i).filter(Boolean).slice(0, 100).map((name): BibliographicAuthor => {
    const parts = name.split(','); return parts.length === 2 ? { family: bibText(parts[0]), given: bibText(parts[1]) } : { literal: bibText(name) };
  });
  if (bibAuthors.length && !sameAuthors(names, bibAuthors)) throw new Error('PMLR引用作者冲突');
  const authors = bibAuthors.length ? bibAuthors : names;
  const parsedYear = one('citation_publication_date').match(/^(18\d{2}|19\d{2}|20\d{2}|21\d{2})(?:\D|$)/)?.[1] ?? bib.get('year'); const publishedYear = parsedYear ? year(Number(parsedYear)) : null;
  const venue = bibText(bib.get('booktitle')) || one('citation_conference_title') || one('citation_inbook_title');
  const volume = one('citation_volume') || bibText(bib.get('volume'));
  const first = one('citation_firstpage'); const last = one('citation_lastpage'); const pages = first ? first + (last && last !== first ? '-' + last : '') : bibText(bib.get('pages')).replace(/--+/g, '-');
  if (!venue || !volume || !pages || !publishedYear) throw new Error('PMLR出版字段不完整');
  if (!candidate.year || candidate.year !== publishedYear) throw new Error('PMLR出版年份与候选不符');
  const urlVolume = new URL(url).pathname.match(/^\/v(\d+)\//)?.[1];
  if (urlVolume !== volume || (bib.get('year') && year(Number(bib.get('year'))) !== publishedYear)) throw new Error('PMLR出版卷年冲突');
  for (const [key, values] of meta) { if (key !== 'citation_author' && new Set(values).size > 1) throw new Error('PMLR引用字段冲突'); }
  const publishedDoi = normalizeDoi(one('citation_doi') || bibText(bib.get('doi')));
  // The arXiv identifier describes a different version, even if a publisher page repeats it.
  const doi = /^10\.48550\/arxiv\./i.test(publishedDoi) ? '' : publishedDoi;
  return { title, authors: names.map(author => author.literal).join('; ').slice(0, 1000), year: publishedYear, venue, doi, titleSource: 'pmlr', bibliography: { type: 'paper-conference', authors, volume: text(volume, 100), issue: '', pages: text(pages, 100), publisher: one('citation_publisher') || bibText(bib.get('publisher')), url, version: 'published', source: 'pmlr', sourceUrl: url, retrievedAt: new Date().toISOString() } };
}
export async function lookupOpenAlex(title: string, fetchImpl: CrossrefFetch): Promise<MetadataLookup> {
  const url = new URL('/works', 'https://api.openalex.org'); url.searchParams.set('search.title', title); url.searchParams.set('per-page', String(MAX_RESULTS));
  url.searchParams.set('select', 'id,title,doi,type,publication_year,authorships,biblio,primary_location,locations');
  let payload: unknown; const raw = await request(url, 'OpenAlex', false, fetchImpl);
  try { payload = JSON.parse(raw) as unknown; } catch { throw new Error('OpenAlex响应不是有效JSON'); }
  const values = record(payload)?.results; if (!Array.isArray(values)) throw new Error('OpenAlex响应结构无效');
  const matched = values.slice(0, MAX_RESULTS).map(value => openAlexCandidate(value, title)).filter((value): value is OpenAlexCandidate => value !== null);
  const candidates = matched.map(value => value.metadata); const warnings: string[] = []; const notices: string[] = [];
  // At most one publisher request per lookup, and only for a strictly matched identity.
  const index = matched.findIndex(value => Boolean(pmlrLocation(value)));
  if (index >= 0) {
    const location = pmlrLocation(matched[index]);
    try { candidates[index] = pmlrMetadata(await request(new URL(location), 'PMLR', true, fetchImpl), location, candidates[index]); }
    catch (error) {
      const messages = error instanceof SourceUnavailableError ? notices : warnings;
      messages.push('正式出版版核验未完成：' + (error instanceof Error ? error.message : 'PMLR暂不可用'));
    }
  }
  if (candidates.some(value => value.bibliography?.version === 'preprint')) notices.push('已找到预印本信息，未混入正式出版卷页');
  if (candidates.some(value => value.bibliography?.version === 'unknown')) warnings.push('候选出版版本尚未核实，请确认后采用');
  return { source: 'openalex', query: title, candidates, ...(warnings.length ? { warnings } : {}), ...(notices.length ? { notices } : {}) };
}
/** Normal DOI -> Crossref; arXiv+title or title -> OpenAlex -> optional verified PMLR. No PDF upload. */
export async function lookupBibliographicMetadata(query: { doi?: string; title?: string }, fetchImpl: CrossrefFetch = fetch): Promise<MetadataLookup> {
  const input = record(query);
  if (!input || Object.keys(input).some(key => key !== 'doi' && key !== 'title') || (input.doi !== undefined && typeof input.doi !== 'string') || (input.title !== undefined && typeof input.title !== 'string')) throw new Error('书目查询参数无效');
  const rawDoi = text(input.doi, 2000); const doi = normalizeDoi(rawDoi); const title = text(input.title, 2000);
  if (rawDoi && (!doi || rawDoi.length > 300)) throw new Error('DOI格式无效');
  const arxivTitle = /^10\.48550\/arxiv\./i.test(doi) && Boolean(usefulTitle(title)) && title.length <= 500 && !/^https?:\/\//i.test(title);
  if (!doi && (!usefulTitle(title) || title.length > 500 || /^https?:\/\//i.test(title))) throw new Error('题名需要可靠的2至500个字符（英文至少8个）');
  // Custom fetchers are test/transport boundaries: do not share cached identities across them.
  const cacheable = fetchImpl === fetch; const key = arxivTitle ? 'arxiv:' + doi + ':title:' + normalizedTitle(title) : doi ? 'doi:' + doi : 'title:' + normalizedTitle(title); const cached = cacheable ? cache.get(key) : undefined;
  if (cached && cached.expires > Date.now()) return { ...structuredClone(cached.result), query: arxivTitle ? title : doi || title };
  if (cached) cache.delete(key);
  const result = doi && !arxivTitle ? await lookupCrossref({ doi }, fetchImpl) : await lookupOpenAlex(title, fetchImpl);
  if (cacheable && result.candidates.length && !result.warnings?.length && !result.notices?.length) {
    while (cache.size >= CACHE_LIMIT) { const first = cache.keys().next().value; if (first === undefined) break; cache.delete(first); }
    cache.set(key, { expires: Date.now() + CACHE_TTL_MS, result: structuredClone(result) });
  }
  return result;
}
