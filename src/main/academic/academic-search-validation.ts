import type { BibliographicAuthor, BibliographicDetails, BibliographicMetadata } from '../../shared/contracts';
import type { AcademicSearchResult, AcademicSearchSource, SavedReference } from '../../shared/academic-search';
import { normalizeDoi } from '../metadata/metadata';

type Obj = Record<string, unknown>;
function object(value: unknown): Obj | null { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Obj : null; }
function exact(value: Obj, keys: readonly string[]): boolean { return Object.keys(value).every(key => keys.includes(key)); }
function str(value: unknown, max: number, required = false): value is string {
  return typeof value === 'string' && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) && !/<\/?[a-z!][^>]*>/i.test(value) && (!required || value.trim().length > 0);
}
function time(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return false;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) && stamp >= 0 && new Date(stamp).toISOString() === value;
}
/** Encode the suffix as one path segment; literal percent signs cannot become escapes. */
export function academicDoiUrl(doi: string): string {
  if (!doi || doi.length > 300 || normalizeDoi(doi) !== doi) throw new Error('学术搜索结果DOI无效');
  const slash = doi.indexOf('/'); const suffix = doi.slice(slash + 1);
  if (suffix === '.' || suffix === '..') throw new Error('学术搜索结果DOI无效');
  try { return 'https://doi.org/' + doi.slice(0, slash + 1) + encodeURIComponent(suffix); }
  catch { throw new Error('学术搜索结果DOI无效'); }
}
function author(value: unknown): value is BibliographicAuthor {
  const item = object(value); if (!item || !exact(item, ['given', 'family', 'literal'])) return false;
  const present = ['given', 'family', 'literal'].filter(key => item[key] !== undefined);
  if (!present.length || present.some(key => !str(item[key], 200, true))) return false;
  return !('literal' in item && ('given' in item || 'family' in item));
}
function details(value: unknown, doi: string, url: string, retrievedAt: string, source: AcademicSearchSource): value is BibliographicDetails {
  const item = object(value); if (!item || !exact(item, ['type', 'authors', 'volume', 'issue', 'pages', 'publisher', 'url', 'version', 'source', 'sourceUrl', 'retrievedAt'])) return false;
  if (typeof item.type !== 'string' || !['unknown', 'article-journal', 'paper-conference', 'preprint', 'book', 'chapter'].includes(item.type) || !Array.isArray(item.authors) || item.authors.length > 100 || !item.authors.every(author)) return false;
  for (const key of ['volume', 'issue', 'pages', 'publisher'] as const) if (!str(item[key], key === 'publisher' ? 500 : 100)) return false;
  if (item.url !== url || item.source !== source) return false;
  const expectedVersion = item.type === 'preprint' ? 'preprint' : item.type === 'unknown' ? 'unknown' : 'published';
  if (source === 'crossref' ? item.version !== expectedVersion : !['unknown', expectedVersion].includes(String(item.version)) || (item.type === 'preprint' && item.version !== 'preprint')) return false;
  if (source === 'crossref' && item.sourceUrl !== undefined && item.sourceUrl !== 'https://api.crossref.org/works/' + encodeURIComponent(doi)) return false;
  if (source === 'openalex' && (typeof item.sourceUrl !== 'string' || !/^https:\/\/openalex\.org\/W\d+$/.test(item.sourceUrl))) return false;
  return item.retrievedAt === undefined || (time(item.retrievedAt) && item.retrievedAt === retrievedAt);
}
function metadata(value: unknown, doi: string, url: string, retrievedAt: string, source: AcademicSearchSource): value is BibliographicMetadata {
  const item = object(value); if (!item || !exact(item, ['title', 'authors', 'year', 'venue', 'doi', 'titleSource', 'bibliography'])) return false;
  if (!str(item.title, 500, true) || !str(item.authors, 1000) || !str(item.venue, 500) || item.doi !== doi) return false;
  if (item.year !== null && (typeof item.year !== 'number' || !Number.isSafeInteger(item.year) || item.year < 1800 || item.year > 2199)) return false;
  if (item.titleSource !== source || !details(item.bibliography, doi, url, retrievedAt, source)) return false;
  const bibliography = item.bibliography;
  const display = bibliography.authors.map(a => a.literal || [a.given, a.family].filter(Boolean).join(' ')).join('; ').slice(0, 1000);
  if (item.authors !== display) return false;
  const preprint = bibliography.type === 'preprint' || /^10\.48550\/arxiv\./.test(doi);
  return !preprint || (bibliography.type === 'preprint' && bibliography.version === 'preprint' && !item.venue && !bibliography.volume && !bibliography.issue && !bibliography.pages && !bibliography.publisher);
}
export function validateAcademicSearchResult(value: unknown): AcademicSearchResult {
  const item = object(value);
  if (!item || !exact(item, ['id', 'source', 'metadata', 'abstract', 'url', 'retrievedAt']) || typeof item.id !== 'string') throw new Error('学术搜索结果无效');
  const url = academicDoiUrl(item.id);
  if ((item.source !== 'crossref' && item.source !== 'openalex') || item.url !== url || !time(item.retrievedAt) || !str(item.abstract, 100_000) || !metadata(item.metadata, item.id, url, item.retrievedAt, item.source)) throw new Error('学术搜索结果无效');
  return { id: item.id, source: item.source, metadata: structuredClone(item.metadata), abstract: item.abstract, url, retrievedAt: item.retrievedAt };
}
export function validateSavedReference(value: unknown): SavedReference {
  const item = object(value); if (!item || !exact(item, ['id', 'result', 'savedAt']) || typeof item.id !== 'string' || !time(item.savedAt)) throw new Error('已保存文献无效');
  const result = validateAcademicSearchResult(item.result);
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(item.id)) throw new Error('已保存文献ID无效');
  if (Date.parse(item.savedAt) < Date.parse(result.retrievedAt)) throw new Error('已保存文献时间无效');
  return { id: item.id, result, savedAt: item.savedAt };
}
