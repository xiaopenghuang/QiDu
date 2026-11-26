import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import type { BibliographicMetadata, MetadataLookup } from '../../shared/contracts';
import { validateBibliographicDetails, validateTitleSource } from './bibliography';
import { normalizeDoi, sanitizePreprintMetadata, usefulTitle } from './metadata';
export const METADATA_CACHE_LIMIT = 200;
export const METADATA_CACHE_TTL_MS = 5 * 60 * 1000;
export const METADATA_PARSER_VERSION = 'qidu-bibliography-v1';
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('元数据缓存记录无效');
  return value as Record<string, unknown>;
}
function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('元数据缓存文本无效');
  return value;
}
function candidate(value: unknown): BibliographicMetadata {
  const o = object(value);
  if (Object.keys(o).some(key => !['title', 'authors', 'year', 'venue', 'doi', 'titleSource', 'bibliography'].includes(key))) throw new Error('元数据缓存候选字段无效');
  const title = text(o.title, 500), doi = text(o.doi, 300);
  if (!usefulTitle(title) || (doi && normalizeDoi(doi) !== doi)) throw new Error('元数据缓存身份无效');
  if (o.year !== null && (typeof o.year !== 'number' || !Number.isInteger(o.year) || o.year < 1800 || o.year > 2199)) throw new Error('元数据缓存年份无效');
  return { title, authors: text(o.authors, 1000), year: o.year, venue: text(o.venue, 1000), doi,
    ...(o.titleSource === undefined ? {} : { titleSource: validateTitleSource(o.titleSource) }),
    ...(o.bibliography === undefined ? {} : { bibliography: validateBibliographicDetails(o.bibliography) }),
  };
}
/** Positive, usable network results only. Validate both writes and reads. */
export function validateCachedLookup(value: unknown): MetadataLookup {
  const o = object(value);
  if (Object.keys(o).some(key => !['source', 'query', 'candidates', 'warnings', 'notices'].includes(key))) throw new Error('元数据缓存字段无效');
  if (o.source !== 'crossref' && o.source !== 'openalex') throw new Error('元数据缓存来源无效');
  if (!Array.isArray(o.candidates) || !o.candidates.length || o.candidates.length > 5) throw new Error('只缓存有效正查询');
  if (o.warnings !== undefined && (!Array.isArray(o.warnings) || o.warnings.length)) throw new Error('有警告的查询不得缓存');
  const notices: string[] = [];
  if (o.notices !== undefined) {
    if (!Array.isArray(o.notices) || o.notices.length > 50) throw new Error('元数据缓存提示无效');
    for (const notice of o.notices) notices.push(text(notice, 2000));
  }
  return { source: o.source, query: text(o.query, 1000), candidates: o.candidates.map(value => sanitizePreprintMetadata(candidate(value))), ...(notices.length ? { notices } : {}) };
}
export interface CachedMetadataLookup { result: MetadataLookup; cachedAt: number; expiresAt: number }
/** Separate derived database; never part of the library schema or PDF identity. */
export class MetadataProviderCache {
  private readonly db: DatabaseSync;
  private closed = false;
  constructor(path: string) {
    if (!isAbsolute(path)) throw new Error('元数据缓存路径必须由主进程提供绝对路径');
    mkdirSync(dirname(path), { recursive: true });
    try { if (lstatSync(path).isSymbolicLink()) throw new Error('元数据缓存不能是符号链接'); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; CREATE TABLE IF NOT EXISTS metadata_cache (cache_key TEXT PRIMARY KEY, payload TEXT NOT NULL, cached_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, accessed_at INTEGER NOT NULL);');
  }
  private ensureOpen(): void { if (this.closed) throw new Error('元数据缓存已关闭'); }
  get(key: string, now: number): CachedMetadataLookup | null {
    this.ensureOpen(); const row = this.db.prepare('SELECT payload, cached_at, expires_at FROM metadata_cache WHERE cache_key = ?').get(key);
    if (!row) return null;
    try {
      const payload = text(row.payload, MAX_PAYLOAD_BYTES);
      if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD_BYTES || typeof row.cached_at !== 'number' || typeof row.expires_at !== 'number' || !Number.isSafeInteger(row.cached_at) || row.cached_at < 0 || row.cached_at > now || row.expires_at !== row.cached_at + METADATA_CACHE_TTL_MS) throw new Error('元数据缓存时间无效');
      const result = validateCachedLookup(JSON.parse(payload) as unknown);
      this.db.prepare('UPDATE metadata_cache SET accessed_at = ? WHERE cache_key = ?').run(now, key);
      return { result, cachedAt: row.cached_at, expiresAt: row.expires_at };
    } catch { this.db.prepare('DELETE FROM metadata_cache WHERE cache_key = ?').run(key); return null; }
  }
  put(key: string, value: MetadataLookup, now: number): boolean {
    this.ensureOpen(); let payload: string;
    try { payload = JSON.stringify(validateCachedLookup(value)); } catch { return false; }
    if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD_BYTES) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO metadata_cache(cache_key, payload, cached_at, expires_at, accessed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, cached_at = excluded.cached_at, expires_at = excluded.expires_at, accessed_at = excluded.accessed_at').run(key, payload, now, now + METADATA_CACHE_TTL_MS, now);
      this.db.prepare('DELETE FROM metadata_cache WHERE cache_key IN (SELECT cache_key FROM metadata_cache ORDER BY accessed_at DESC, cached_at DESC, cache_key DESC LIMIT -1 OFFSET ?)').run(METADATA_CACHE_LIMIT);
      this.db.exec('COMMIT'); return true;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  reset(): void { this.ensureOpen(); this.db.exec('DELETE FROM metadata_cache'); }
  close(): void { if (this.closed) return; this.closed = true; this.db.close(); }
}
