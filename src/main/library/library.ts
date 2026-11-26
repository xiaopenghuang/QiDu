import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Annotation, AnnotationBatchInput, AnnotationInput, AnnotationPatch, AnnotationRect, AnnotationStyle, BibliographicMetadata, Collection, ImportOptions, ImportReport, LegacyImportReport, LibrarySnapshot, MetadataStatus, Note, Paper, PaperBatchAction, PaperPatch, TextIndexStatus, TextPage, TextSearchHit, TopicNote } from '../../shared/contracts';
import type { AcademicSearchResult, SavedReference } from '../../shared/academic-search';
import { validateAcademicSearchResult, validateSavedReference } from '../academic/academic-search-validation';
import { parseLegacyData } from './legacy';
import { exportBibtex, exportRis, validateBibliographicDetails, validateTitleSource } from '../metadata/bibliography';

const SCHEMA_VERSION = 5;
const TEXT_PAGE_LIMIT = 10000;
const TEXT_LENGTH_LIMIT = 1000000;
const TEXT_TOTAL_LIMIT = 32000000;
const SEARCH_QUERY_LIMIT = 200;
const SEARCH_HIT_LIMIT = 200;
// JSON escaping can expand a valid one-million-character note sixfold.
const RECORD_JSON_LIMIT = 8 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const PAPER_KEYS = ['id', 'title', 'authors', 'year', 'venue', 'doi', 'tags', 'collectionId', 'starred', 'status', 'filename', 'sha256', 'addedAt', 'updatedAt', 'pageCount', 'lastPage'];
const BIBLIOGRAPHIC_KEYS = ['titleSource', 'bibliography'];
const PAPER_OPTIONAL_KEYS = ['bibliographicTitle', 'metadataStatus', ...BIBLIOGRAPHIC_KEYS];
const PATCH_KEYS = ['title', 'authors', 'year', 'venue', 'doi', 'tags', 'collectionId', 'starred', 'status', 'bibliographicTitle', ...BIBLIOGRAPHIC_KEYS];
const NOTE_KEYS = ['id', 'paperId', 'text', 'createdAt', 'updatedAt'];
const ANNOTATION_KEYS = ['id', 'paperId', 'sha256', 'page', 'kind', 'quote', 'comment', 'color', 'rects', 'createdAt'];
const ANNOTATION_OPTIONAL_KEYS = ['style'];
const ANNOTATION_STYLES: readonly AnnotationStyle[] = ['highlight', 'underline', 'squiggly', 'strikethrough', 'area'];
interface StoredPaper { paper: Paper; deletedAt: string | null }
interface Asset { sha256: string; size: number }
interface LegacySource { sha256: string; importedAt: string }
interface BackupManifest {
  format: 'qidu-library'; formatVersion: 1; schemaVersion: number; exportedAt: string;
  papers: StoredPaper[]; collections: Collection[]; notes: Note[]; annotations: Annotation[]; objects: Asset[];
  topicNotes: TopicNote[]; legacySources: LegacySource[]; savedReferences: SavedReference[];
}
type Row = Record<string, unknown>;

function record(value: unknown, label: string): Row {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(label + ' 必须是对象');
  return value as Row;
}
function keys(value: Row, allowed: string[], label: string, partial = false, optional: string[] = []): void {
  if (Object.keys(value).some(key => !allowed.includes(key) && !optional.includes(key)) || (!partial && allowed.some(key => !Object.hasOwn(value, key)))) throw new Error(label + ' 字段不合法');
}
function text(value: unknown, label: string, max = 10000, nonempty = false): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (nonempty && !value.trim())) throw new Error(label + ' 不合法');
  return value;
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(value)) throw new Error('ID 不合法');
  return value;
}
function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(label + ' 不合法');
  return value;
}
function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(label + ' 不合法');
  return value;
}
function timestamp(value: unknown): string {
  const result = text(value, '时间', 40, true);
  const date = new Date(result);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== result) throw new Error('时间格式不合法');
  return result;
}
function hash(value: unknown): string {
  if (typeof value !== 'string' || !HASH.test(value)) throw new Error('PDF SHA256 不合法');
  return value;
}
function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value) || value.length > 100000) throw new Error(label + ' 必须是最多 100000 项的数组');
  return value;
}
function paperIds(value: unknown): string[] {
  const input = array(value, '文献列表');
  if (input.length === 0 || input.length > 10000) throw new Error('文献列表必须包含 1..10000 项');
  const result = Array.from(input, item => id(item));
  unique(result, item => item, '文献列表');
  return result;
}
function enumValue<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new Error(label + ' 不合法');
  return value as T;
}
function validateMetadataStatus(value: unknown): MetadataStatus {
  const status = record(value, '识别状态'); keys(status, ['state'], '识别状态', false, ['message', 'online']);
  return {
    state: enumValue(status.state, ['queued', 'processing', 'ready', 'partial', 'error'], '识别状态'),
    ...(Object.hasOwn(status, 'message') ? { message: text(status.message, '识别消息', 1000) } : {}),
    ...(Object.hasOwn(status, 'online') ? { online: boolean(status.online, '在线识别策略') } : {}),
  };
}
function validatePaper(value: unknown): Paper {
  const p = record(value, '文献'); keys(p, PAPER_KEYS, '文献', false, PAPER_OPTIONAL_KEYS);
  const tags = array(p.tags, '标签');
  if (tags.length > 100) throw new Error('标签过多');
  const filename = text(p.filename, '文件名', 255, true);
  if (filename === '.' || filename === '..' || /[\\/]/.test(filename)) throw new Error('文件名不能包含路径');
  const pageCount = integer(p.pageCount, '页数', 0, 1000000);
  const lastPage = integer(p.lastPage, '阅读页码', 1, Math.max(1, pageCount));
  const addedAt = timestamp(p.addedAt); const updatedAt = timestamp(p.updatedAt);
  if (updatedAt < addedAt) throw new Error('更新时间早于创建时间');
  return {
    id: id(p.id), title: text(p.title, '标题', 10000, true), authors: text(p.authors, '作者'),
    year: p.year === null ? null : integer(p.year, '年份', 1, 9999), venue: text(p.venue, '出版物'), doi: text(p.doi, 'DOI', 1000),
    tags: [...new Set(tags.map(tag => text(tag, '标签', 120, true)))], collectionId: p.collectionId === null ? null : id(p.collectionId),
    starred: boolean(p.starred, '收藏'), status: enumValue(p.status, ['unread', 'reading', 'read'], '阅读状态'),
    filename, sha256: hash(p.sha256), addedAt, updatedAt, pageCount, lastPage,
    ...(Object.hasOwn(p, 'bibliographicTitle') ? { bibliographicTitle: text(p.bibliographicTitle, '正式题名') } : {}),
    ...(Object.hasOwn(p, 'metadataStatus') ? { metadataStatus: validateMetadataStatus(p.metadataStatus) } : {}),
    ...(Object.hasOwn(p, 'titleSource') ? { titleSource: validateTitleSource(p.titleSource) } : {}),
    ...(Object.hasOwn(p, 'bibliography') ? { bibliography: validateBibliographicDetails(p.bibliography) } : {}),
  };
}
function validateCollection(value: unknown): Collection {
  const c = record(value, '分类'); keys(c, ['id', 'name'], '分类');
  return { id: id(c.id), name: text(c.name, '分类名', 120, true).trim() };
}
function validateNote(value: unknown): Note {
  const n = record(value, '笔记'); keys(n, NOTE_KEYS, '笔记');
  const createdAt = timestamp(n.createdAt); const updatedAt = timestamp(n.updatedAt);
  if (updatedAt < createdAt) throw new Error('笔记更新时间不合法');
  return { id: id(n.id), paperId: id(n.paperId), text: text(n.text, '笔记', 1000000), createdAt, updatedAt };
}
function validateTopicNote(value: unknown): TopicNote {
  const n = record(value, '专题笔记'); keys(n, ['id', 'collectionId', 'title', 'text', 'createdAt', 'updatedAt'], '专题笔记');
  const createdAt = timestamp(n.createdAt), updatedAt = timestamp(n.updatedAt);
  if (updatedAt < createdAt) throw new Error('专题笔记更新时间不合法');
  return { id: id(n.id), collectionId: id(n.collectionId), title: text(n.title, '专题笔记标题', 10000, true), text: text(n.text, '专题笔记', 1000000), createdAt, updatedAt };
}
function validateSavedReferenceRow(row: Row): SavedReference {
  const reference = validateSavedReference(JSON.parse(text(row.payload, '收藏书目记录', RECORD_JSON_LIMIT)) as unknown);
  if (reference.id !== row.id || reference.result.id !== row.result_id) throw new Error('收藏书目标识与记录不匹配');
  return reference;
}
function validateLegacySource(value: unknown): LegacySource {
  const s = record(value, '迁移来源'); keys(s, ['sha256', 'importedAt'], '迁移来源');
  return { sha256: hash(s.sha256), importedAt: timestamp(s.importedAt) };
}
function validateRect(value: unknown): AnnotationRect {
  const r = record(value, '坐标'); keys(r, ['x', 'y', 'width', 'height'], '坐标');
  const component = (v: unknown, positive: boolean): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1 || (positive && v === 0)) throw new Error('标注坐标必须归一化至 0..1');
    return v;
  };
  const x = component(r.x, false), y = component(r.y, false), width = component(r.width, true), height = component(r.height, true);
  if (x + width > 1 + 1e-9 || y + height > 1 + 1e-9) throw new Error('标注坐标超出页面');
  return { x, y, width, height };
}
function validateAnnotationStyle(value: unknown): AnnotationStyle | undefined {
  if (value === undefined) return undefined;
  const style = enumValue(value, ANNOTATION_STYLES, '标注样式');
  return style === 'highlight' ? undefined : style;
}
function validateAnnotation(value: unknown): Annotation {
  const a = record(value, '标注'); keys(a, ANNOTATION_KEYS, '标注', false, ANNOTATION_OPTIONAL_KEYS);
  const rects = array(a.rects, '标注坐标');
  if (rects.length === 0 || rects.length > 500) throw new Error('标注必须包含 1..500 个坐标');
  const style = Object.hasOwn(a, 'style') ? validateAnnotationStyle(a.style) : undefined;
  return { id: id(a.id), paperId: id(a.paperId), sha256: hash(a.sha256), page: integer(a.page, '标注页码', 1, 1000000),
    kind: enumValue(a.kind, ['highlight', 'comment'], '标注类型'), ...(style ? { style } : {}), quote: text(a.quote, '引用文本', 100000), comment: text(a.comment, '评论', 1000000),
    color: enumValue(a.color, ['yellow', 'green', 'blue', 'pink'], '标注颜色'), rects: rects.map(validateRect), createdAt: timestamp(a.createdAt) };
}
// New edit/batch endpoints require exact own keys, including nested anchors.
// Legacy annotation validation remains unchanged for existing calls and backups.
function annotationKeys(value: object, allowed: readonly string[], label: string, optional: readonly string[] = []): void {
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || (!allowed.includes(key) && !optional.includes(key))) || allowed.some(key => !Object.hasOwn(value, key))) throw new Error(label + ' 字段不合法');
}
function annotationArray(value: unknown, label: string, max: number): unknown[] {
  const items = array(value, label);
  if (items.length === 0 || items.length > max) throw new Error(label + ' 必须包含 1..' + max + ' 项');
  const allowed = ['length', ...Array.from({ length: items.length }, (_, index) => String(index))];
  annotationKeys(items, allowed, label);
  return items;
}
function validateCheckedAnnotation(value: unknown): Annotation {
  const a = record(value, '标注'); annotationKeys(a, ANNOTATION_KEYS, '标注', ANNOTATION_OPTIONAL_KEYS);
  for (const rect of annotationArray(a.rects, '标注坐标', 500)) annotationKeys(record(rect, '坐标'), ['x', 'y', 'width', 'height'], '坐标');
  return validateAnnotation(a);
}
function validateAnnotationPatch(value: unknown): AnnotationPatch & { hasStyle: boolean } {
  const patch = record(value, '标注修改'); annotationKeys(patch, ['color', 'comment', 'kind'], '标注修改', ANNOTATION_OPTIONAL_KEYS);
  const kind = enumValue(patch.kind, ['highlight', 'comment'], '标注类型');
  const hasStyle = Object.hasOwn(patch, 'style');
  const style = hasStyle ? enumValue(patch.style, ANNOTATION_STYLES, '标注样式') : undefined;
  return { color: enumValue(patch.color, ['yellow', 'green', 'blue', 'pink'], '标注颜色'), comment: text(patch.comment, '评论', 1000000, kind === 'comment'), kind, ...(hasStyle ? { style } : {}), hasStyle };
}
function digest(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }
function validatePdf(bytes: Uint8Array): void {
  if (bytes.length < 8 || !Buffer.from(bytes.subarray(0, 5)).equals(Buffer.from('%PDF-', 'ascii'))) throw new Error('不是有效的 PDF 头签名');
}
function regularFile(path: string): void {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('备份文件必须是普通文件');
}
function noSymlinks(path: string): void {
  let current = resolve(path);
  while (true) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error('文献库或备份路径不能经过符号链接');
    const parent = dirname(current); if (parent === current) return; current = parent;
  }
}
function unique<T>(items: T[], getKey: (item: T) => string, label: string): Set<string> {
  const result = new Set(items.map(getKey));
  if (result.size !== items.length) throw new Error(label + ' 存在重复');
  return result;
}
function inside(path: string, parent: string): boolean {
  const rel = relative(parent, path);
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}
function mergeMetadata(paper: Paper, data: Row, defaultTitleSource: 'manual' | 'pdf'): Row {
  const next: Row = { ...paper, ...data };
  const citationFields = ['bibliographicTitle', 'authors', 'year', 'venue', 'doi', 'bibliography'] as const;
  const citationChanged = citationFields.some(field => Object.hasOwn(data, field) && (field === 'bibliography'
    ? JSON.stringify(validateBibliographicDetails(data[field])) !== JSON.stringify(paper[field])
    : data[field] !== paper[field]));
  const nameChanged = Object.hasOwn(data, 'title') && data.title !== paper.title;
  if ((nameChanged || citationChanged) && !Object.hasOwn(paper, 'bibliographicTitle') && !Object.hasOwn(data, 'bibliographicTitle')) {
    // Materialize legacy formal titles before a correction replaces their trusted provenance.
    // Personal/manual names remain separate instead of becoming invented citation titles.
    next.bibliographicTitle = paper.titleSource && ['pdf', 'crossref', 'openalex', 'pmlr'].includes(paper.titleSource) ? paper.title : '';
  }
  if (citationChanged && !Object.hasOwn(data, 'titleSource')) next.titleSource = defaultTitleSource;
  if (Object.hasOwn(data, 'authors') && data.authors !== paper.authors && !Object.hasOwn(data, 'bibliography') && paper.bibliography) {
    next.bibliography = { ...paper.bibliography, authors: [] };
  }
  return next;
}
function markdown(value: string): string { return value.replace(/[\\`*_{}\[\]<>#|]/g, '\\$&'); }

/** Main-process only. All public record types are the path-free shared contract. */
export class LibraryService {
  private readonly root: string;
  private readonly objects: string;
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(root: string) {
    this.root = resolve(text(root, '文献库目录', 32768, true));
    noSymlinks(this.root); noSymlinks(join(this.root, 'objects'));
    mkdirSync(this.root, { recursive: true });
    this.objects = join(this.root, 'objects'); mkdirSync(this.objects, { recursive: true });
    noSymlinks(join(this.root, 'library.sqlite'));
    this.db = new DatabaseSync(join(this.root, 'library.sqlite'));
    try {
      // Check version before changing pragmas or performing any schema writes.
      const version = integer(this.db.prepare('PRAGMA user_version').get()?.user_version, '数据库版本', 0, 2147483647);
      if (version > SCHEMA_VERSION) throw new Error('数据库版本较新，拒绝降级打开');
      this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
      this.transaction(() => {
        if (version < 1) {
          this.db.exec(`CREATE TABLE collections (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE) STRICT;
            CREATE TABLE papers (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, collection_id TEXT REFERENCES collections(id),
              status TEXT NOT NULL CHECK(status IN ('unread','reading','read')), starred INTEGER NOT NULL CHECK(starred IN (0,1)),
              updated_at TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
            CREATE TABLE notes (id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id), payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
            CREATE TABLE annotations (id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id), sha256 TEXT NOT NULL,
              page INTEGER NOT NULL CHECK(page > 0), payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
            PRAGMA user_version = 1;`);
        }
        if (version < 2) {
          this.db.exec(`ALTER TABLE papers ADD COLUMN deleted_at TEXT;
            CREATE INDEX papers_library ON papers(deleted_at, updated_at DESC);
            CREATE INDEX papers_collection ON papers(collection_id, deleted_at);
            CREATE INDEX papers_status ON papers(status, deleted_at);
            CREATE INDEX papers_starred ON papers(starred, deleted_at);
            CREATE INDEX notes_paper ON notes(paper_id);
            CREATE INDEX annotations_source ON annotations(sha256, page);
            CREATE INDEX annotations_paper ON annotations(paper_id, page);
            PRAGMA user_version = 2;`);
        }
        if (version < 3) {
          this.db.exec(`CREATE TABLE topic_notes (id TEXT PRIMARY KEY, collection_id TEXT NOT NULL REFERENCES collections(id), payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
            CREATE INDEX topic_notes_collection ON topic_notes(collection_id);
            CREATE TABLE legacy_sources (sha256 TEXT PRIMARY KEY, imported_at TEXT NOT NULL) STRICT;
            CREATE TABLE text_indexes (paper_id TEXT PRIMARY KEY REFERENCES papers(id), sha256 TEXT NOT NULL, pages INTEGER NOT NULL CHECK(pages > 0), indexed_at TEXT NOT NULL) STRICT;
            CREATE TABLE text_pages (paper_id TEXT NOT NULL REFERENCES text_indexes(paper_id) ON DELETE CASCADE, page INTEGER NOT NULL CHECK(page > 0), text TEXT NOT NULL, folded TEXT NOT NULL, PRIMARY KEY(paper_id, page)) STRICT;
            PRAGMA user_version = 3;`);
        }
        if (version < 4) {
          this.db.exec(`CREATE TABLE saved_references (id TEXT PRIMARY KEY, result_id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
            PRAGMA user_version = 4;`);
        }
        // v5 permits OpenAlex provenance in saved_references. No rows are rewritten;
        // older applications must refuse to open rather than misread the new variant.
        if (version < 5) this.db.exec('PRAGMA user_version = 5;');
      });
    } catch (error) { this.db.close(); throw error; }
  }

  close(): void { if (!this.closed) { this.db.close(); this.closed = true; } }
  private ensureOpen(): void { if (this.closed) throw new Error('文献库已经关闭'); }
  private transaction<T>(work: () => T): T {
    this.ensureOpen(); this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private paperRows(includeDeleted = false): StoredPaper[] {
    this.ensureOpen();
    return this.db.prepare('SELECT payload, deleted_at FROM papers' + (includeDeleted ? '' : ' WHERE deleted_at IS NULL') + ' ORDER BY updated_at DESC, id').all().map(row => ({
      paper: validatePaper(JSON.parse(text(row.payload, '文献记录', RECORD_JSON_LIMIT)) as unknown),
      deletedAt: row.deleted_at === null ? null : timestamp(row.deleted_at),
    }));
  }
  private paper(paperId: string): Paper {
    this.ensureOpen();
    const row = this.db.prepare('SELECT payload FROM papers WHERE id = ? AND deleted_at IS NULL').get(id(paperId));
    if (!row) throw new Error('文献不存在或已移入回收站');
    return validatePaper(JSON.parse(text(row.payload, '文献记录', RECORD_JSON_LIMIT)) as unknown);
  }
  private collectionExists(collectionId: string | null): void {
    if (collectionId !== null && !this.db.prepare('SELECT id FROM collections WHERE id = ?').get(collectionId)) throw new Error('分类不存在');
  }
  private insertPaper(paper: Paper, deletedAt: string | null = null): void {
    this.db.prepare('INSERT INTO papers (id, sha256, collection_id, status, starred, updated_at, payload, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(paper.id, paper.sha256, paper.collectionId, paper.status, Number(paper.starred), paper.updatedAt, JSON.stringify(paper), deletedAt);
  }
  private writePaper(paper: Paper): void {
    this.db.prepare('UPDATE papers SET collection_id = ?, status = ?, starred = ?, updated_at = ?, payload = ? WHERE id = ?')
      .run(paper.collectionId, paper.status, Number(paper.starred), paper.updatedAt, JSON.stringify(paper), paper.id);
  }
  private assetPath(sha256: string): string { return join(this.objects, hash(sha256) + '.pdf'); }
  private putAsset(sha256: string, bytes: Buffer): boolean {
    const target = this.assetPath(sha256);
    if (existsSync(target)) {
      regularFile(target);
      if (digest(readFileSync(target)) !== sha256) throw new Error('已有 PDF 原文哈希不一致');
      return false;
    }
    const temp = target + '.' + randomUUID() + '.tmp';
    try { writeFileSync(temp, bytes, { flag: 'wx' }); renameSync(temp, target); }
    finally { if (existsSync(temp)) rmSync(temp); }
    return true;
  }
  private allNotes(includeDeleted = false): Note[] {
    return this.db.prepare('SELECT n.payload FROM notes n JOIN papers p ON p.id = n.paper_id' + (includeDeleted ? '' : ' WHERE p.deleted_at IS NULL') + ' ORDER BY n.id').all()
      .map(row => validateNote(JSON.parse(text(row.payload, '笔记记录', RECORD_JSON_LIMIT)) as unknown));
  }
  private allAnnotations(includeDeleted = false): Annotation[] {
    return this.db.prepare('SELECT a.payload FROM annotations a JOIN papers p ON p.id = a.paper_id' + (includeDeleted ? '' : ' WHERE p.deleted_at IS NULL') + ' ORDER BY a.page, a.id').all()
      .map(row => validateAnnotation(JSON.parse(text(row.payload, '标注记录', RECORD_JSON_LIMIT)) as unknown));
  }
  private collections(): Collection[] {
    return this.db.prepare('SELECT id, name FROM collections ORDER BY name, id').all().map(validateCollection);
  }
  snapshot(): LibrarySnapshot {
    this.ensureOpen(); return { papers: this.paperRows().map(row => row.paper), collections: this.collections(), notes: this.allNotes(), annotations: this.allAnnotations(), topicNotes: this.topicNotes(), trash: this.paperRows(true).flatMap(row => row.deletedAt === null ? [] : [{ paper: row.paper, deletedAt: row.deletedAt }]), textIndexes: this.textIndexes() };
  }
  savedReferences(): SavedReference[] {
    this.ensureOpen();
    return this.db.prepare('SELECT id, result_id, payload FROM saved_references ORDER BY rowid').all().map(validateSavedReferenceRow);
  }
  saveReference(result: AcademicSearchResult): SavedReference {
    this.ensureOpen(); const validated = validateAcademicSearchResult(result);
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT id, result_id, payload FROM saved_references WHERE result_id = ?').get(validated.id);
      if (existing) return validateSavedReferenceRow(existing);
      const reference = validateSavedReference({ id: randomUUID(), result: validated, savedAt: new Date().toISOString() });
      this.db.prepare('INSERT INTO saved_references (id, result_id, payload) VALUES (?, ?, ?)').run(reference.id, reference.result.id, JSON.stringify(reference));
      return reference;
    });
  }
  removeReference(referenceId: string): void {
    this.ensureOpen(); this.db.prepare('DELETE FROM saved_references WHERE id = ?').run(id(referenceId));
  }
  private topicNotes(): TopicNote[] {
    return this.db.prepare('SELECT payload FROM topic_notes ORDER BY id').all().map(row => validateTopicNote(JSON.parse(text(row.payload, '专题笔记记录', RECORD_JSON_LIMIT)) as unknown));
  }
  private legacySources(): LegacySource[] {
    return this.db.prepare('SELECT sha256, imported_at FROM legacy_sources ORDER BY sha256').all().map(row => validateLegacySource({ sha256: row.sha256, importedAt: row.imported_at }));
  }
  private textIndexes(): TextIndexStatus[] {
    return this.db.prepare('SELECT i.* FROM text_indexes i JOIN papers p ON p.id = i.paper_id WHERE p.deleted_at IS NULL AND p.sha256 = i.sha256 ORDER BY i.paper_id').all().map(row => ({
      paperId: id(row.paper_id), sha256: hash(row.sha256), pages: integer(row.pages, '索引页数', 1, TEXT_PAGE_LIMIT), indexedAt: timestamp(row.indexed_at),
    }));
  }
  restorePaper(paperId: string): void { this.actOnPapers([paperId], 'restore'); }
  saveTopicNote(collectionId: string, title: string, noteText: string, noteId?: string): TopicNote {
    this.ensureOpen(); const collectionKey = id(collectionId); this.collectionExists(collectionKey);
    const now = new Date().toISOString(); let createdAt = now;
    if (noteId !== undefined) {
      const row = this.db.prepare('SELECT collection_id, payload FROM topic_notes WHERE id = ?').get(id(noteId));
      if (!row || row.collection_id !== collectionKey) throw new Error('专题笔记不存在或不属于本专题');
      createdAt = validateTopicNote(JSON.parse(text(row.payload, '专题笔记记录', RECORD_JSON_LIMIT)) as unknown).createdAt;
    }
    const note = validateTopicNote({ id: noteId ?? randomUUID(), collectionId: collectionKey, title, text: noteText, createdAt, updatedAt: now });
    this.db.prepare('INSERT INTO topic_notes (id, collection_id, payload) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload').run(note.id, note.collectionId, JSON.stringify(note));
    return note;
  }
  deleteTopicNote(noteId: string): void { this.ensureOpen(); this.db.prepare('DELETE FROM topic_notes WHERE id = ?').run(id(noteId)); }
  replaceTextIndex(paperId: string, sha256: string, pages: TextPage[]): void {
    const p = this.paper(paperId);
    if (hash(sha256) !== p.sha256) throw new Error('文本索引原文哈希不匹配');
    const input = array(pages, '文本页');
    if (input.length === 0 || input.length > TEXT_PAGE_LIMIT || (p.pageCount > 0 && p.pageCount !== input.length)) throw new Error('文本索引页数不合法或与文献不匹配');
    let total = 0;
    const validated = Array.from(input, (value, offset) => {
      const page = record(value, '文本页'); keys(page, ['page', 'text'], '文本页');
      if (integer(page.page, '文本页码', 1, TEXT_PAGE_LIMIT) !== offset + 1) throw new Error('文本页必须从 1 开始连续且无重复');
      const content = text(page.text, '页面文本', TEXT_LENGTH_LIMIT); total += content.length;
      if (total > TEXT_TOTAL_LIMIT) throw new Error('文本索引总量超过 32000000 字符');
      return { page: offset + 1, text: content };
    });
    this.transaction(() => {
      this.db.prepare('DELETE FROM text_indexes WHERE paper_id = ?').run(p.id);
      this.db.prepare('INSERT INTO text_indexes (paper_id, sha256, pages, indexed_at) VALUES (?, ?, ?, ?)').run(p.id, p.sha256, validated.length, new Date().toISOString());
      const insert = this.db.prepare('INSERT INTO text_pages (paper_id, page, text, folded) VALUES (?, ?, ?, ?)');
      for (const page of validated) insert.run(p.id, page.page, page.text, page.text.toLowerCase());
    });
  }
  searchFullText(query: string): TextSearchHit[] {
    this.ensureOpen(); const term = text(query, '全文查询', SEARCH_QUERY_LIMIT).trim().toLowerCase(); if (!term) return [];
    // instr is literal (%, _, quotes and regex operators are not executable syntax).
    const rows = this.db.prepare('SELECT t.paper_id, t.page, t.text FROM text_pages t JOIN text_indexes i ON i.paper_id = t.paper_id JOIN papers p ON p.id = t.paper_id WHERE p.deleted_at IS NULL AND p.sha256 = i.sha256 AND instr(t.folded, ?) > 0 ORDER BY t.paper_id, t.page LIMIT ?').all(term, SEARCH_HIT_LIMIT);
    return rows.map(row => {
      const content = text(row.text, '页面文本', TEXT_LENGTH_LIMIT), found = content.toLowerCase().indexOf(term);
      // Map a folded offset back to source text even when Unicode casing expands (e.g. İ).
      let sourceOffset = 0, foldedOffset = 0;
      for (const character of content) { if (foldedOffset >= found) break; foldedOffset += character.toLowerCase().length; sourceOffset += character.length; }
      const start = Math.max(0, sourceOffset - 60), end = Math.min(content.length, sourceOffset + term.length + 100);
      return { paperId: id(row.paper_id), page: integer(row.page, '文本页码', 1, TEXT_PAGE_LIMIT), snippet: (start ? '…' : '') + content.slice(start, end) + (end < content.length ? '…' : '') };
    });
  }
  getIndexedPages(paperId: string, startPage: number, endPage: number): TextPage[] {
    const p = this.paper(paperId);
    const from = integer(startPage, '起始页码', 1, TEXT_PAGE_LIMIT);
    const to = integer(endPage, '结束页码', from, TEXT_PAGE_LIMIT);
    const rows = this.db.prepare(
      'SELECT t.page, t.text FROM text_pages t JOIN text_indexes i ON i.paper_id = t.paper_id WHERE t.paper_id = ? AND i.sha256 = ? AND t.page BETWEEN ? AND ? ORDER BY t.page',
    ).all(p.id, p.sha256, from, to);
    return rows.map(row => ({
      page: integer(row.page, '文本页码', 1, TEXT_PAGE_LIMIT),
      text: text(row.text, '页面文本', TEXT_LENGTH_LIMIT),
    }));
  }
  importLegacyData(raw: unknown): LegacyImportReport {
    this.ensureOpen(); const legacy = parseLegacyData(raw);
    return this.transaction(() => {
      if (this.db.prepare('SELECT sha256 FROM legacy_sources WHERE sha256 = ?').get(legacy.sha256)) return { imported: 0, duplicates: legacy.notes.length, warnings: legacy.warnings };
      const collectionMap = new Map<string, string>();
      for (const folder of legacy.folders) collectionMap.set(folder.id, this.createCollection(folder.name).id);
      for (const note of legacy.notes) {
        const collectionId = collectionMap.get(note.folderId);
        if (!collectionId) throw new Error('旧版资料引用的专题不存在');
        this.saveTopicNote(collectionId, note.title, note.text);
      }
      this.db.prepare('INSERT INTO legacy_sources (sha256, imported_at) VALUES (?, ?)').run(legacy.sha256, new Date().toISOString());
      return { imported: legacy.notes.length, duplicates: 0, warnings: legacy.warnings };
    });
  }
  importFiles(paths: string[], options?: ImportOptions): ImportReport {
    this.ensureOpen();
    if (!Array.isArray(paths) || paths.length > 10000) throw new Error('导入列表不合法');
    let collectionId: string | null = null;
    if (options !== undefined) {
      const input = record(options, '导入选项'); keys(input, ['collectionId', 'online'], '导入选项', true);
      if ('collectionId' in input) collectionId = input.collectionId === null ? null : id(input.collectionId);
      if ('online' in input) boolean(input.online, '在线补全');
      this.collectionExists(collectionId);
    }
    const report: ImportReport = { imported: 0, duplicates: 0, errors: [], ...(options === undefined ? {} : { paperIds: [] }) };
    for (const path of paths) {
      let label = '文件';
      try {
        text(path, '导入路径', 32768, true); label = basename(path);
        const bytes = readFileSync(path); validatePdf(bytes); const sha256 = digest(bytes);
        if (this.db.prepare('SELECT id FROM papers WHERE sha256 = ?').get(sha256)) { report.duplicates++; continue; }
        this.putAsset(sha256, bytes);
        const now = new Date().toISOString();
        const paper = validatePaper({ id: randomUUID(), title: basename(path, extname(path)), bibliographicTitle: '', titleSource: 'filename', authors: '', year: null, venue: '', doi: '', tags: [], collectionId,
          starred: false, status: 'unread', filename: basename(path), sha256, addedAt: now, updatedAt: now, pageCount: 0, lastPage: 1 });
        this.transaction(() => { this.collectionExists(paper.collectionId); this.insertPaper(paper); });
        report.imported++; report.paperIds?.push(paper.id);
      } catch (error) {
        // The report names only a filename, never leaks a full source path or an fs error containing it.
        const reason = error instanceof Error && !('code' in error) ? error.message : '文件读取或存储失败';
        report.errors.push(label + ': ' + reason);
      }
    }
    return report;
  }
  setMetadataStatus(paperId: string, status: MetadataStatus): void {
    const metadataStatus = validateMetadataStatus(status);
    this.transaction(() => {
      const p = this.paper(paperId);
      // Background progress must not reorder the library or masquerade as an edit.
      this.writePaper(validatePaper({ ...p, metadataStatus }));
    });
  }
  applyImportMetadata(paperId: string, metadata: BibliographicMetadata, pageCount: number): void {
    this.applyAutomaticMetadata(paperId, metadata, pageCount);
  }
  applyAutomaticMetadata(paperId: string, metadata: BibliographicMetadata, pageCount: number): void {
    const data = record(metadata, '书目元数据'); keys(data, ['title', 'authors', 'year', 'venue', 'doi'], '书目元数据', false, BIBLIOGRAPHIC_KEYS);
    integer(pageCount, '总页数', 1, 1000000);
    const { title, ...fields } = data;
    const formal = { ...fields, bibliographicTitle: title, titleSource: Object.hasOwn(data, 'titleSource') ? data.titleSource : 'pdf' };
    this.transaction(() => {
      const p = this.paper(paperId);
      // title is the user's name, including legacy names without bibliographicTitle.
      const next = validatePaper({ ...mergeMetadata(p, formal, 'pdf'), pageCount, lastPage: Math.min(p.lastPage, pageCount), updatedAt: new Date().toISOString() });
      const highestAnnotation = this.db.prepare('SELECT MAX(page) AS page FROM annotations WHERE paper_id = ?').get(p.id)?.page;
      if (typeof highestAnnotation === 'number' && highestAnnotation > pageCount) throw new Error('总页数不能小于已有标注页码');
      this.writePaper(next);
      this.db.prepare('DELETE FROM text_indexes WHERE paper_id = ? AND pages != ?').run(p.id, pageCount);
    });
  }
  updatePaper(paperId: string, patch: PaperPatch): void { this.updatePapers([paperId], patch); }
  updatePapers(ids: string[], patch: PaperPatch): void {
    const selected = paperIds(ids), data = record(patch, '文献更新'); keys(data, PATCH_KEYS, '文献更新', true);
    this.transaction(() => {
      const now = new Date().toISOString();
      const next = selected.map(paperId => validatePaper({ ...mergeMetadata(this.paper(paperId), data, 'manual'), updatedAt: now }));
      for (const p of next) this.collectionExists(p.collectionId);
      for (const p of next) this.writePaper(p);
    });
  }
  trashPaper(paperId: string): void { this.actOnPapers([paperId], 'trash'); }
  actOnPapers(ids: string[], action: PaperBatchAction): void {
    const selected = paperIds(ids), operation = enumValue(action, ['trash', 'restore', 'delete'], '批量操作');
    this.transaction(() => {
      const papers = selected.map(paperId => {
        const row = this.db.prepare('SELECT payload, deleted_at FROM papers WHERE id = ?').get(paperId);
        if (!row) throw new Error(operation === 'restore' ? '回收站文献不存在' : '文献不存在');
        if (operation === 'trash' && row.deleted_at !== null) throw new Error('文献已移入回收站');
        if (operation !== 'trash' && row.deleted_at === null) throw new Error('文献不在回收站');
        return validatePaper(JSON.parse(text(row.payload, '文献记录', RECORD_JSON_LIMIT)) as unknown);
      });
      const now = new Date().toISOString();
      for (const p of papers) {
        if (operation === 'delete') {
          // Records only: source and managed PDF assets remain available in complete backups.
          this.db.prepare('DELETE FROM notes WHERE paper_id = ?').run(p.id);
          this.db.prepare('DELETE FROM annotations WHERE paper_id = ?').run(p.id);
          this.db.prepare('DELETE FROM text_indexes WHERE paper_id = ?').run(p.id);
          this.db.prepare('DELETE FROM papers WHERE id = ?').run(p.id);
        } else {
          this.writePaper(validatePaper({ ...p, updatedAt: now }));
          this.db.prepare('UPDATE papers SET deleted_at = ? WHERE id = ?').run(operation === 'trash' ? now : null, p.id);
        }
      }
    });
  }
  createCollection(name: string): Collection {
    this.ensureOpen(); const result = validateCollection({ id: randomUUID(), name });
    const existing = this.db.prepare('SELECT id, name FROM collections WHERE name = ?').get(result.name);
    if (existing) return validateCollection(existing);
    this.db.prepare('INSERT INTO collections (id, name) VALUES (?, ?)').run(result.id, result.name); return result;
  }
  renameCollection(collectionId: string, name: string): void {
    const collection = validateCollection({ id: collectionId, name });
    this.transaction(() => {
      this.collectionExists(collection.id);
      if (this.db.prepare('SELECT id FROM collections WHERE name = ? AND id != ?').get(collection.name, collection.id)) throw new Error('专题名称已存在');
      this.db.prepare('UPDATE collections SET name = ? WHERE id = ?').run(collection.name, collection.id);
    });
  }
  deleteCollection(collectionId: string): void {
    const collectionKey = id(collectionId);
    this.transaction(() => {
      this.collectionExists(collectionKey);
      const papers = this.db.prepare('SELECT payload FROM papers WHERE collection_id = ?').all(collectionKey)
        .map(row => validatePaper(JSON.parse(text(row.payload, '文献记录', RECORD_JSON_LIMIT)) as unknown));
      const now = new Date().toISOString();
      for (const p of papers) this.writePaper(validatePaper({ ...p, collectionId: null, updatedAt: now }));
      this.db.prepare('DELETE FROM topic_notes WHERE collection_id = ?').run(collectionKey);
      this.db.prepare('DELETE FROM collections WHERE id = ?').run(collectionKey);
    });
  }
  readPdf(paperId: string): Uint8Array {
    const p = this.paper(paperId); const path = this.assetPath(p.sha256); regularFile(path);
    const bytes = readFileSync(path); validatePdf(bytes);
    if (digest(bytes) !== p.sha256) throw new Error('PDF 原文哈希校验失败');
    return new Uint8Array(bytes);
  }
  pdfFilePath(paperId: string): string {
    const p = this.paper(paperId); const path = this.assetPath(p.sha256); regularFile(path);
    return path;
  }
  savePosition(paperId: string, page: number, pageCount: number): void {
    const p = this.paper(paperId); integer(pageCount, '总页数', 1, 1000000); integer(page, '阅读页码', 1, pageCount);
    const highestAnnotation = this.db.prepare('SELECT MAX(page) AS page FROM annotations WHERE paper_id = ?').get(p.id)?.page;
    if (typeof highestAnnotation === 'number' && highestAnnotation > pageCount) throw new Error('总页数不能小于已有标注页码');
    this.transaction(() => {
      this.writePaper(validatePaper({ ...p, lastPage: page, pageCount, status: p.status === 'unread' ? 'reading' : p.status, updatedAt: new Date().toISOString() }));
      this.db.prepare('DELETE FROM text_indexes WHERE paper_id = ? AND pages != ?').run(p.id, pageCount);
    });
  }
  saveNote(paperId: string, noteText: string, noteId?: string): Note {
    const p = this.paper(paperId), now = new Date().toISOString(); let createdAt = now;
    if (noteId !== undefined) {
      const row = this.db.prepare('SELECT paper_id, payload FROM notes WHERE id = ?').get(id(noteId));
      if (!row || row.paper_id !== p.id) throw new Error('笔记不存在或不属于本文献');
      createdAt = validateNote(JSON.parse(text(row.payload, '笔记记录', RECORD_JSON_LIMIT)) as unknown).createdAt;
    }
    const note = validateNote({ id: noteId ?? randomUUID(), paperId: p.id, text: noteText, createdAt, updatedAt: now });
    this.db.prepare('INSERT INTO notes (id, paper_id, payload) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload')
      .run(note.id, note.paperId, JSON.stringify(note)); return note;
  }
  deleteNote(noteId: string): void { this.ensureOpen(); this.db.prepare('DELETE FROM notes WHERE id = ?').run(id(noteId)); }
  addAnnotation(input: AnnotationInput): Annotation {
    const data = record(input, '标注输入'); keys(data, ANNOTATION_KEYS.filter(key => !['id', 'sha256', 'createdAt'].includes(key)), '标注输入', false, ANNOTATION_OPTIONAL_KEYS);
    const p = this.paper(id(data.paperId));
    const annotation = validateAnnotation({ ...data, id: randomUUID(), sha256: p.sha256, createdAt: new Date().toISOString() });
    if (p.pageCount > 0 && annotation.page > p.pageCount) throw new Error('标注页码超出文献页数');
    this.db.prepare('INSERT INTO annotations (id, paper_id, sha256, page, payload) VALUES (?, ?, ?, ?, ?)')
      .run(annotation.id, annotation.paperId, annotation.sha256, annotation.page, JSON.stringify(annotation)); return annotation;
  }
  addAnnotationBatch(input: AnnotationBatchInput): Annotation[] {
    this.ensureOpen();
    const data = record(input, '批量标注输入'); annotationKeys(data, ['paperId', 'sha256', 'selections'], '批量标注输入');
    const paperId = id(data.paperId), sha256 = hash(data.sha256), selections = annotationArray(data.selections, '跨页选区', 20);
    const createdAt = new Date().toISOString();
    const annotations = Array.from(selections, value => {
      const selection = record(value, '选区'); annotationKeys(selection, ['page', 'kind', 'quote', 'comment', 'color', 'rects'], '选区', ANNOTATION_OPTIONAL_KEYS);
      const { hasStyle: _hasStyle, ...patch } = validateAnnotationPatch({ kind: selection.kind, color: selection.color, comment: selection.comment, ...(Object.hasOwn(selection, 'style') ? { style: selection.style } : {}) });
      return validateCheckedAnnotation({ ...selection, ...patch, id: randomUUID(), paperId, sha256, createdAt });
    });
    unique(annotations, annotation => String(annotation.page), '选区页码');
    if (annotations.reduce((total, annotation) => total + annotation.quote.length, 0) > 100000) throw new Error('跨页引用文本总长不能超过 100000');
    return this.transaction(() => {
      const p = this.paper(paperId);
      if (p.sha256 !== sha256) throw new Error('标注原文身份已发生变化');
      if (p.pageCount > 0 && annotations.some(annotation => annotation.page > p.pageCount)) throw new Error('标注页码超出文献页数');
      const insert = this.db.prepare('INSERT INTO annotations (id, paper_id, sha256, page, payload) VALUES (?, ?, ?, ?, ?)');
      for (const annotation of annotations) insert.run(annotation.id, annotation.paperId, annotation.sha256, annotation.page, JSON.stringify(annotation));
      return annotations;
    });
  }
  private checkedAnnotation(annotationId: string, expected: Annotation): Annotation {
    const row = this.db.prepare('SELECT id, paper_id, sha256, page, payload FROM annotations WHERE id = ?').get(annotationId);
    if (!row) throw new Error('标注不存在或已删除');
    const current = validateCheckedAnnotation(JSON.parse(text(row.payload, '标注记录', RECORD_JSON_LIMIT)) as unknown);
    if (current.id !== row.id || current.paperId !== row.paper_id || current.sha256 !== row.sha256 || current.page !== row.page) throw new Error('标注锚点与记录不匹配');
    const p = this.paper(current.paperId);
    if (p.sha256 !== current.sha256 || (p.pageCount > 0 && current.page > p.pageCount)) throw new Error('标注原文身份或页码已发生变化');
    // Both records are validated into the same key order; compare every field,
    // not createdAt alone (edits intentionally preserve that immutable timestamp).
    if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error('标注已发生变化，请刷新后重试');
    return current;
  }
  updateAnnotation(annotationId: string, patch: AnnotationPatch, expected: Annotation): Annotation {
    this.ensureOpen(); const annotationKey = id(annotationId), { hasStyle, style, ...changes } = validateAnnotationPatch(patch), previous = validateCheckedAnnotation(expected);
    if (previous.id !== annotationKey) throw new Error('预期标注 ID 不匹配');
    return this.transaction(() => {
      const current = this.checkedAnnotation(annotationKey, previous);
      const nextStyle = hasStyle ? (style === 'highlight' ? undefined : style) : current.style;
      const { style: _previousStyle, ...base } = current;
      const annotation: Annotation = validateAnnotation({ ...base, ...changes, ...(nextStyle ? { style: nextStyle } : {}) });
      this.db.prepare('UPDATE annotations SET payload = ? WHERE id = ?').run(JSON.stringify(annotation), annotationKey);
      return annotation;
    });
  }
  deleteAnnotationChecked(annotationId: string, expected: Annotation): void {
    this.ensureOpen(); const annotationKey = id(annotationId), previous = validateCheckedAnnotation(expected);
    if (previous.id !== annotationKey) throw new Error('预期标注 ID 不匹配');
    this.transaction(() => {
      this.checkedAnnotation(annotationKey, previous);
      this.db.prepare('DELETE FROM annotations WHERE id = ?').run(annotationKey);
    });
  }
  deleteAnnotation(annotationId: string): void { this.ensureOpen(); this.db.prepare('DELETE FROM annotations WHERE id = ?').run(id(annotationId)); }

  exportText(format: 'bibtex' | 'ris' | 'markdown', ids?: string[]): string {
    enumValue(format, ['bibtex', 'ris', 'markdown'], '导出格式');
    const selected = ids === undefined ? null : new Set(paperIds(ids));
    const snapshot = this.snapshot();
    if (selected !== null) {
      const active = new Set(snapshot.papers.map(p => p.id));
      if ([...selected].some(paperId => !active.has(paperId))) throw new Error('导出文献不存在或已移入回收站');
      snapshot.papers = snapshot.papers.filter(p => selected.has(p.id));
      snapshot.notes = snapshot.notes.filter(note => selected.has(note.paperId));
      snapshot.annotations = snapshot.annotations.filter(annotation => selected.has(annotation.paperId));
      const collectionIds = new Set(snapshot.papers.map(p => p.collectionId));
      snapshot.collections = snapshot.collections.filter(collection => collectionIds.has(collection.id));
      snapshot.topicNotes = snapshot.topicNotes.filter(note => collectionIds.has(note.collectionId));
    }
    if (format === 'bibtex') return snapshot.papers.map(exportBibtex).join('\n\n') + (snapshot.papers.length ? '\n' : '');
    if (format === 'ris') return snapshot.papers.map(exportRis).join('\n\n') + (snapshot.papers.length ? '\n' : '');
    return '# 栖读文献库\n\n' + snapshot.papers.map(p => {
      const notes = snapshot.notes.filter(n => n.paperId === p.id), annotations = snapshot.annotations.filter(a => a.paperId === p.id);
      return ['## ' + markdown(p.title), '', '**正式题名：** ' + markdown((p.bibliographicTitle ?? p.title) || '未填写'),
        '**作者：** ' + markdown(p.authors || '未填写'), '**年份：** ' + (p.year ?? '未填写'),
        '**出版物：** ' + markdown(p.venue || '未填写'), '**DOI：** ' + markdown(p.doi || '未填写'), '**标签：** ' + p.tags.map(markdown).join('、'),
        '**阅读：** ' + p.status + '，第 ' + p.lastPage + '/' + (p.pageCount || '?') + ' 页',
        ...(notes.length ? ['', '### 笔记', ...notes.map(n => '\n' + markdown(n.text))] : []),
        ...(annotations.length ? ['', '### 标注', ...annotations.map(a => '\n- 第 ' + a.page + ' 页：' + markdown(a.quote) + (a.comment ? '\n  ' + markdown(a.comment) : ''))] : []), ''].join('\n');
    }).join('\n') + (snapshot.topicNotes.length ? '\n## 研究专题笔记\n\n' + snapshot.collections.map(collection => {
      const notes = snapshot.topicNotes.filter(note => note.collectionId === collection.id);
      if (!notes.length) return '';
      return ['### ' + markdown(collection.name), '', ...notes.flatMap(note => ['#### ' + markdown(note.title), '', markdown(note.text), ''])].join('\n');
    }).filter(Boolean).join('\n') : '');
  }

  private manifest(): BackupManifest {
    const papers = this.paperRows(true); const objects: Asset[] = [];
    for (const entry of readdirSync(this.objects)) {
      if (!/^[a-f0-9]{64}\.pdf$/.test(entry)) throw new Error('原文目录存在未知文件，拒绝不完整备份');
      const sha256 = entry.slice(0, -4), path = join(this.objects, entry); regularFile(path);
      const bytes = readFileSync(path); validatePdf(bytes);
      if (digest(bytes) !== sha256) throw new Error('原文哈希不一致，备份已取消');
      objects.push({ sha256, size: bytes.length });
    }
    const manifest: BackupManifest = { format: 'qidu-library', formatVersion: 1, schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(),
      papers, collections: this.collections(), notes: this.allNotes(true), annotations: this.allAnnotations(true), objects, topicNotes: this.topicNotes(), legacySources: this.legacySources(), savedReferences: this.savedReferences() };
    this.validateManifest(manifest); return manifest;
  }
  backup(targetDirectory: string): void {
    this.ensureOpen(); const target = resolve(text(targetDirectory, '备份目录', 32768, true));
    if (inside(target, this.objects) || target === this.root || inside(this.root, target)) throw new Error('备份目录不能覆盖当前文献库');
    if (existsSync(target) && (lstatSync(target).isSymbolicLink() || !lstatSync(target).isDirectory() || readdirSync(target).length > 0)) throw new Error('备份目录必须不存在或为空');
    noSymlinks(target);
    mkdirSync(dirname(target), { recursive: true });
    if (inside(realpathSync(dirname(target)), realpathSync(this.objects))) throw new Error('备份目录不能位于原文存储中');
    const manifest = this.manifest(), stage = join(dirname(target), '.qidu-backup-' + randomUUID());
    mkdirSync(join(stage, 'objects'), { recursive: true });
    try {
      for (const asset of manifest.objects) {
        const bytes = readFileSync(this.assetPath(asset.sha256));
        if (digest(bytes) !== asset.sha256) throw new Error('备份时原文发生变化');
        writeFileSync(join(stage, 'objects', asset.sha256 + '.pdf'), bytes, { flag: 'wx' });
      }
      const encoded = JSON.stringify(manifest, null, 2) + '\n';
      if (Buffer.byteLength(encoded) > 32 * 1024 * 1024) throw new Error('备份 manifest 超过 32 MiB');
      writeFileSync(join(stage, 'manifest.json'), encoded, { flag: 'wx' });
      if (existsSync(target)) rmdirSync(target);
      renameSync(stage, target);
    } finally { if (existsSync(stage)) rmSync(stage, { recursive: true, force: true }); }
  }
  private validateManifest(value: unknown): BackupManifest {
    const m = record(value, '备份');
    if (m.format !== 'qidu-library' || m.formatVersion !== 1) throw new Error('不支持的备份格式');
    if (m.schemaVersion !== 2 && m.schemaVersion !== 3 && m.schemaVersion !== 4 && m.schemaVersion !== SCHEMA_VERSION) throw new Error('备份数据库版本不匹配，拒绝降级或未知迁移');
    const hasReferences = m.schemaVersion === 4 || m.schemaVersion === 5;
    keys(m, ['format', 'formatVersion', 'schemaVersion', 'exportedAt', 'papers', 'collections', 'notes', 'annotations', 'objects', ...(m.schemaVersion !== 2 ? ['topicNotes', 'legacySources'] : []), ...(hasReferences ? ['savedReferences'] : [])], '备份');
    const savedReferences = hasReferences ? array(m.savedReferences, '收藏书目').map(validateSavedReference) : [];
    unique(savedReferences, reference => reference.id, '收藏书目 ID');
    unique(savedReferences, reference => reference.result.id, '收藏书目结果 ID');
    const topicNotes = m.schemaVersion === 2 ? [] : array(m.topicNotes, '专题笔记').map(validateTopicNote);
    const legacySources = m.schemaVersion === 2 ? [] : array(m.legacySources, '迁移来源').map(validateLegacySource);
    const papers = array(m.papers, '文献').map(value => {
      const row = record(value, '文献备份'); keys(row, ['paper', 'deletedAt'], '文献备份');
      return { paper: validatePaper(row.paper), deletedAt: row.deletedAt === null ? null : timestamp(row.deletedAt) };
    });
    const collections = array(m.collections, '分类').map(validateCollection), notes = array(m.notes, '笔记').map(validateNote), annotations = array(m.annotations, '标注').map(validateAnnotation);
    const objects = array(m.objects, '原文').map(value => {
      const asset = record(value, '原文'); keys(asset, ['sha256', 'size'], '原文');
      return { sha256: hash(asset.sha256), size: integer(asset.size, '原文大小', 8, Number.MAX_SAFE_INTEGER) };
    });
    unique(papers, row => row.paper.id, '文献 ID'); unique(papers, row => row.paper.sha256, '文献原文');
    const collectionIds = unique(collections, c => c.id, '分类 ID'); unique(collections, c => c.name, '分类名称');
    unique(notes, n => n.id, '笔记 ID'); unique(annotations, a => a.id, '标注 ID'); const assetHashes = unique(objects, o => o.sha256, '原文哈希');
    unique(topicNotes, n => n.id, '专题笔记 ID'); unique(legacySources, s => s.sha256, '迁移来源哈希');
    for (const note of topicNotes) if (!collectionIds.has(note.collectionId)) throw new Error('专题笔记引用的专题缺失');
    const paperMap = new Map(papers.map(row => [row.paper.id, row.paper]));
    for (const { paper } of papers) {
      if (!assetHashes.has(paper.sha256)) throw new Error('文献引用的 PDF 缺失');
      if (paper.collectionId !== null && !collectionIds.has(paper.collectionId)) throw new Error('文献引用的分类缺失');
    }
    for (const note of notes) if (!paperMap.has(note.paperId)) throw new Error('笔记引用的文献缺失');
    for (const a of annotations) {
      const paper = paperMap.get(a.paperId);
      if (!paper || paper.sha256 !== a.sha256 || (paper.pageCount > 0 && a.page > paper.pageCount)) throw new Error('标注原文、页码或文献引用不匹配');
    }
    return { format: 'qidu-library', formatVersion: 1, schemaVersion: SCHEMA_VERSION, exportedAt: timestamp(m.exportedAt), papers, collections, notes, annotations, objects, topicNotes, legacySources, savedReferences };
  }
  restore(sourceDirectory: string): void {
    this.ensureOpen(); const source = resolve(text(sourceDirectory, '恢复目录', 32768, true));
    noSymlinks(source);
    if (lstatSync(source).isSymbolicLink() || !lstatSync(source).isDirectory()) throw new Error('备份源必须是普通目录');
    const manifestPath = join(source, 'manifest.json'); regularFile(manifestPath);
    if (lstatSync(manifestPath).size > 32 * 1024 * 1024) throw new Error('备份 manifest 超过 32 MiB');
    const manifest = this.validateManifest(JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown);
    const sourceObjects = join(source, 'objects');
    if (lstatSync(sourceObjects).isSymbolicLink() || !lstatSync(sourceObjects).isDirectory()) throw new Error('备份原文必须是普通目录');
    const expected = new Set(manifest.objects.map(asset => asset.sha256 + '.pdf'));
    const actual = readdirSync(sourceObjects);
    if (actual.length !== expected.size || actual.some(entry => !expected.has(entry))) throw new Error('备份原文清单不完整或存在未知文件');
    const files = new Map<string, string>();
    // Preflight ALL formats, references, PDF signatures and hashes before touching live storage.
    for (const asset of manifest.objects) {
      const path = join(sourceObjects, asset.sha256 + '.pdf'); regularFile(path); const bytes = readFileSync(path); validatePdf(bytes);
      if (bytes.length !== asset.size || digest(bytes) !== asset.sha256) throw new Error('备份 PDF 大小或哈希校验失败');
      files.set(asset.sha256, path);
    }
    const automatic = join(this.root, 'backups', 'pre-restore-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID());
    this.backup(automatic);
    const created: string[] = [];
    try {
      for (const [sha256, path] of files) {
        regularFile(path); const bytes = readFileSync(path);
        if (digest(bytes) !== sha256) throw new Error('恢复时备份原文发生变化');
        if (this.putAsset(sha256, bytes)) created.push(this.assetPath(sha256));
      }
      this.transaction(() => {
        this.db.exec('DELETE FROM saved_references; DELETE FROM text_indexes; DELETE FROM legacy_sources; DELETE FROM topic_notes; DELETE FROM annotations; DELETE FROM notes; DELETE FROM papers; DELETE FROM collections;');
        for (const reference of manifest.savedReferences) this.db.prepare('INSERT INTO saved_references (id, result_id, payload) VALUES (?, ?, ?)').run(reference.id, reference.result.id, JSON.stringify(reference));
        for (const c of manifest.collections) this.db.prepare('INSERT INTO collections (id, name) VALUES (?, ?)').run(c.id, c.name);
        for (const row of manifest.papers) this.insertPaper(row.paper, row.deletedAt);
        for (const n of manifest.topicNotes) this.db.prepare('INSERT INTO topic_notes (id, collection_id, payload) VALUES (?, ?, ?)').run(n.id, n.collectionId, JSON.stringify(n));
        for (const s of manifest.legacySources) this.db.prepare('INSERT INTO legacy_sources (sha256, imported_at) VALUES (?, ?)').run(s.sha256, s.importedAt);
        for (const n of manifest.notes) this.db.prepare('INSERT INTO notes (id, paper_id, payload) VALUES (?, ?, ?)').run(n.id, n.paperId, JSON.stringify(n));
        for (const a of manifest.annotations) this.db.prepare('INSERT INTO annotations (id, paper_id, sha256, page, payload) VALUES (?, ?, ?, ?, ?)').run(a.id, a.paperId, a.sha256, a.page, JSON.stringify(a));
      });
      // Never destroy prior originals. They remain content-addressed and the automatic backup can restore prior records.
    } catch (error) { for (const path of created) rmSync(path, { force: true }); throw error; }
  }
}
