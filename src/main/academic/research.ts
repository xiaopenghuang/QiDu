import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { JournalRanking, JournalRankingResult, Paper, ResearchSettings } from '../../shared/contracts';
import { academicSearchUrl, publicationKind } from '../../shared/research';
import { fetchJournalRanking, parseJournalRanking, venueKey } from './journal-ranking';

export interface ResearchOptions {
  paper: (id: string) => Paper;
  openExternal: (url: string) => Promise<void>;
  vault: { available: () => Promise<boolean>; encrypt: (text: string) => Promise<Uint8Array>; decrypt: (bytes: Uint8Array) => Promise<string> };
  fetchImpl?: typeof fetch;
  onRankingUpdated?: (ranking: JournalRanking) => void;
}
function paperId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 128 || /[\u0000-\u001f]/.test(value)) throw new Error('论文标识无效');
  return value;
}
function fingerprint(paper: Paper): string {
  return JSON.stringify([paper.id, paper.sha256, paper.doi, paper.venue, paper.bibliography?.type, paper.bibliography?.version]);
}
function result(state: JournalRankingResult['state'], message: string, ranking: JournalRanking | null = null): JournalRankingResult { return { state, message, ranking }; }

/** Rebuildable lookup cache and machine-bound settings are separate from portable library backups. */
export class ResearchService {
  private readonly db: DatabaseSync;
  private closed = false;
  private epoch = 0;
  private request: AbortController | undefined;
  private lastRequest = 0;
  private pending = new Map<string, string>();
  private attempted = new Map<string, number>();
  private queueTimer: ReturnType<typeof setTimeout> | undefined;
  private draining = false;
  constructor(dataDir: string, private readonly options: ResearchOptions) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(join(dataDir, 'research.sqlite'));
    this.db.exec('CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id = 1), ciphertext BLOB NOT NULL); CREATE TABLE IF NOT EXISTS ranks (venue_key TEXT PRIMARY KEY, venue TEXT NOT NULL, fetched TEXT NOT NULL, payload TEXT NOT NULL)');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Pre-fix responses may contain encoded credentials. Invalidate this derived
      // cache once, before any IPC read, without decrypting or changing settings.
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
      if (version === 0) this.db.exec('DELETE FROM ranks; PRAGMA user_version=1');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK'); this.db.close(); throw error;
    }
  }
  private ensureOpen(): void { if (this.closed) throw new Error('科研服务已关闭'); }
  private async available(): Promise<boolean> { try { return await this.options.vault.available(); } catch { return false; } }
  async settings(): Promise<ResearchSettings> {
    this.ensureOpen(); const secureStorageAvailable = await this.available(); this.ensureOpen();
    return { easyScholarConfigured: Boolean(this.db.prepare('SELECT id FROM settings WHERE id=1').get()), secureStorageAvailable,
      ...(!secureStorageAvailable ? { message: '系统安全存储不可用；不能保存或使用密钥，可使用官网查询。' } : {}) };
  }
  async setKey(value: unknown): Promise<ResearchSettings> {
    this.ensureOpen();
    if (typeof value !== 'string' || value.length > 256 || (value !== '' && !/^[\x21-\x7e]+$/.test(value))) throw new Error('密钥应为不含空格的可打印字符，最多 256 字符');
    this.resetAutomatic(); const epoch = this.epoch;
    if (!value) { this.db.prepare('DELETE FROM settings').run(); return this.settings(); }
    if (!await this.available()) throw new Error('系统安全存储不可用，未保存密钥');
    let encrypted: Uint8Array;
    try { encrypted = await this.options.vault.encrypt(value); } catch { throw new Error('系统加密失败，未保存密钥'); }
    this.ensureOpen(); if (epoch !== this.epoch) throw new Error('密钥设置已被更新');
    if (!encrypted.byteLength) throw new Error('系统加密失败，未保存密钥');
    this.db.prepare('INSERT INTO settings(id,ciphertext) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET ciphertext=excluded.ciphertext').run(encrypted);
    return this.settings();
  }
  async openAcademicSearch(value: unknown): Promise<void> {
    this.ensureOpen(); await this.options.openExternal(academicSearchUrl(value));
  }
  async openResource(resource: unknown, id?: unknown): Promise<void> {
    this.ensureOpen(); let url: URL;
    if (resource === 'easyscholar') {
      if (id !== undefined) throw new Error('来源参数无效');
      url = new URL('https://www.easyscholar.cc/');
    } else if (resource === 'letpub') {
      url = new URL('https://www.letpub.com.cn/index.php'); url.searchParams.set('page', 'journalapp');
      if (id !== undefined) {
        const paper = this.options.paper(paperId(id));
        if (publicationKind(paper) !== 'journal') throw new Error('仅正式发表的期刊论文可按期刊名查询');
        this.validVenue(paper.venue); url.searchParams.set('view', 'search'); url.searchParams.set('searchname', paper.venue.trim());
      }
    } else throw new Error('不支持的科研信息来源');
    await this.options.openExternal(url.href);
  }
  private validVenue(venue: string): void {
    if (!venue.trim() || venue.length > 500 || /[\u0000-\u001f\u007f]/.test(venue)) throw new Error('期刊名无效，请先核对书目信息');
  }
  private cached(venue: string): JournalRanking | null {
    const row = this.db.prepare('SELECT venue,fetched,payload FROM ranks WHERE venue_key=?').get(venueKey(venue));
    // Up to 64 fields with bounded keys/values, including JSON-escaped quotes/backslashes.
    if (!row || typeof row.venue !== 'string' || typeof row.fetched !== 'string' || !Number.isFinite(Date.parse(row.fetched)) || typeof row.payload !== 'string' || row.payload.length > 32 * 1024) return null;
    try {
      const all: unknown = JSON.parse(row.payload);
      return parseJournalRanking({ code: 200, data: { publicationName: row.venue, officialRank: { all } } }, venue, row.fetched);
    } catch { return null; }
  }
  private samePaper(id: string, identity: string): boolean {
    if (this.closed) return false;
    try { return fingerprint(this.options.paper(id)) === identity; } catch { return false; }
  }
  /** Called after bibliography work, never from rendering a list. Cache hits cost no request. */
  enqueueRanking(id: string): void {
    if (this.closed || !this.db.prepare('SELECT id FROM settings WHERE id=1').get()) return;
    try {
      const paper = this.options.paper(id);
      if (publicationKind(paper) !== 'journal') return;
      this.validVenue(paper.venue);
      if (this.cached(paper.venue)) return;
      this.pending.set(id, fingerprint(paper)); this.scheduleRanking();
    } catch { /* Removed or incomplete papers have nothing to query. */ }
  }
  resetAutomatic(): void {
    this.epoch++; this.request?.abort(); this.pending.clear(); this.attempted.clear();
    if (this.queueTimer) clearTimeout(this.queueTimer);
    this.queueTimer = undefined;
  }
  private scheduleRanking(): void {
    if (this.closed || this.draining || this.queueTimer || !this.pending.size) return;
    const delay = this.request ? 250 : Math.max(0, 3000 - (Date.now() - this.lastRequest));
    this.queueTimer = setTimeout(() => { this.queueTimer = undefined; void this.nextRanking(); }, delay);
    this.queueTimer.unref();
  }
  private async nextRanking(): Promise<void> {
    if (this.closed) return;
    if (this.request || Date.now() - this.lastRequest < 3000) { this.scheduleRanking(); return; }
    const next = this.pending.entries().next().value; if (!next) return;
    const [id, identity] = next; this.pending.delete(id); this.draining = true;
    try {
      if (!this.samePaper(id, identity)) return;
      const paper = this.options.paper(id), key = venueKey(paper.venue);
      if (this.cached(paper.venue) || Date.now() - (this.attempted.get(key) ?? 0) < 600000) return;
      this.attempted.set(key, Date.now());
      const epoch = this.epoch;
      await this.ranking(id, true);
      // A newer correction may already be queued for this same journal. A discarded
      // response is not a failed provider lookup and must not suppress that correction.
      if (!this.closed && epoch === this.epoch && !this.samePaper(id, identity)) this.attempted.delete(key);
    } catch { /* Background failure must not interrupt import or reading. */ }
    finally { this.draining = false; this.scheduleRanking(); }
  }
  async ranking(id: unknown, refresh: unknown = false): Promise<JournalRankingResult> {
    this.ensureOpen(); if (typeof refresh !== 'boolean') throw new Error('查询选项无效');
    const key = paperId(id); const paper = this.options.paper(key);
    if (publicationKind(paper) !== 'journal') return result('not-applicable', '仅正式发表的期刊论文查询期刊分区；预印本与会议论文不套用期刊分区。');
    this.validVenue(paper.venue); const venue = paper.venue.trim(); const prior = this.cached(venue);
    if (!refresh) return prior ? result('cached', '已缓存期刊级别。', prior) : result('not-queried', '暂无期刊级别。');
    const epoch = this.epoch; const identity = fingerprint(paper);
    const finish = (state: JournalRankingResult['state'], message: string, ranking: JournalRanking | null = prior): JournalRankingResult =>
      this.samePaper(key, identity) ? result(state, message, ranking) : result('error', '书目信息已变化，请按新期刊信息重新查询。');
    const row = this.db.prepare('SELECT ciphertext FROM settings WHERE id=1').get();
    if (!(row?.ciphertext instanceof Uint8Array)) return result('not-configured', '请在设置中配置 easyScholar 密钥，或到 LetPub 官网查询。', prior);
    if (this.request || Date.now() - this.lastRequest < 3000) return result('error', '请稍候再查询，已保留上次结果。', prior);
    const controller = new AbortController(); this.request = controller;
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      if (!await this.available()) return finish('error', '系统安全存储不可用，已保留上次结果。');
      if (!this.samePaper(key, identity)) return finish('error', '查询已取消。');
      const secret = await this.options.vault.decrypt(row.ciphertext);
      if (this.closed || epoch !== this.epoch || controller.signal.aborted) return finish('error', '查询已取消。');
      if (!secret || secret.length > 256 || !/^[\x21-\x7e]+$/.test(secret)) return finish('error', '密钥无法使用，请在设置中重新配置。');
      if (!this.samePaper(key, identity)) return finish('error', '查询已取消。');
      this.lastRequest = Date.now();
      const ranking = await fetchJournalRanking(venue, secret, controller.signal, this.options.fetchImpl);
      if (this.closed || epoch !== this.epoch || controller.signal.aborted) return finish('error', '查询已取消。');
      if (!this.samePaper(key, identity)) return finish('error', '查询已取消。');
      if (!ranking.metrics.length) return result('empty', 'easyScholar 未返回可展示的分区或级别信息；不代表未收录。' + (prior ? '已保留原有查询结果。' : ''), prior);
      const payload = Object.fromEntries(ranking.metrics.map(metric => [metric.key, metric.value]));
      this.db.prepare('INSERT INTO ranks(venue_key,venue,fetched,payload) VALUES(?,?,?,?) ON CONFLICT(venue_key) DO UPDATE SET venue=excluded.venue,fetched=excluded.fetched,payload=excluded.payload').run(venueKey(venue), venue, ranking.retrievedAt, JSON.stringify(payload));
      this.options.onRankingUpdated?.(ranking);
      return result('updated', '来源标签仅供核对；按期刊名查询，年版未提供。', ranking);
    } catch {
      // Never propagate a fetch URL/provider error: it may contain the secret query parameter.
      return finish('error', '查询失败或密钥不可用，已保留上次结果。请检查密钥、网络后重试。');
    } finally { clearTimeout(timer); if (this.request === controller) this.request = undefined; }
  }
  close(): void { if (this.closed) return; this.resetAutomatic(); this.closed = true; this.db.close(); }
}
