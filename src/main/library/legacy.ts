import { createHash } from 'node:crypto';

type RecordValue = Record<string, unknown>;
export interface LegacyMigration {
  sha256: string; folders: { id: string; name: string }[];
  notes: { folderId: string; title: string; text: string }[]; warnings: string[];
}
function record(value: unknown, label: string): RecordValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null)) throw new Error(label + ' 必须是 JSON 对象');
  return value as RecordValue;
}
function fields(value: RecordValue, required: string[], optional: string[], label: string): void {
  if (required.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) throw new Error(label + ' 字段不合法');
}
function text(value: unknown, label: string, max = 1000000, nonempty = false): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (nonempty && !value.trim())) throw new Error(label + ' 不合法');
  return value;
}
function list(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value) || value.length > 10000) throw new Error(label + ' 必须是最多 10000 项的数组');
  return value;
}
function number(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(label + ' 不合法');
  return value;
}
function unique(values: string[], label: string): void { if (new Set(values).size !== values.length) throw new Error(label + ' 存在重复'); }
/** Strictly JSON-only; canonical key order makes source dedupe independent of export formatting. */
function canonical(value: unknown, depth = 0, budget = { bytes: 0, nodes: 0 }): string {
  if (depth > 20) throw new Error('旧版 JSON 嵌套过深');
  if (++budget.nodes > 200000) throw new Error('旧版 JSON 项目过多');
  const count = (encoded: string): string => { budget.bytes += Buffer.byteLength(encoded); if (budget.bytes > 32 * 1024 * 1024) throw new Error('旧版 JSON 超过 32 MiB'); return encoded; };
  if (value === null || typeof value === 'boolean') return count(JSON.stringify(value));
  if (typeof value === 'number' && Number.isFinite(value)) return count(JSON.stringify(value));
  if (typeof value === 'string') return count(JSON.stringify(text(value, '旧版文本')));
  if (Array.isArray(value)) { list(value, '旧版数组'); count('[]' + ','.repeat(Math.max(0, value.length - 1))); return '[' + Array.from(value, item => canonical(item, depth + 1, budget)).join(',') + ']'; }
  const object = record(value, '旧版数据');
  if (Object.keys(object).length > 10000) throw new Error('旧版对象字段过多');
  count('{}' + ','.repeat(Math.max(0, Object.keys(object).length - 1)));
  return '{' + Object.keys(object).sort().map(key => count(JSON.stringify(text(key, '旧版键', 1000)) + ':') + canonical(object[key], depth + 1, budget)).join(',') + '}';
}
/** Parses explicit qidu.reader.v1 exports only. Never reads browser storage or invents a PDF. */
export function parseLegacyData(raw: unknown): LegacyMigration {
  const root = record(raw, '旧版数据');
  fields(root, ['version', 'papers', 'folders', 'notes'], ['pages', 'highlights', 'theme', 'layout', 'lastPaper'], '旧版数据');
  if (root.version !== 1) throw new Error('不支持的旧版数据版本');
  const encoded = canonical(root);
  if (Buffer.byteLength(encoded) > 32 * 1024 * 1024) throw new Error('旧版 JSON 超过 32 MiB');
  for (const [key, allowed] of [['theme', ['light', 'dark']], ['layout', ['grid', 'list']]] as const) if (key in root && !allowed.some(value => value === text(root[key], key, 20))) throw new Error('旧版显示设置不合法');
  if ('lastPaper' in root && root.lastPaper !== null) text(root.lastPaper, '旧版最后文献', 200);
  const folders = list(root.folders, '旧版专题').map(value => {
    const f = record(value, '旧版专题'); fields(f, ['id', 'name'], ['color', 'tag', 'ink'], '旧版专题');
    for (const key of ['color', 'tag', 'ink']) if (key in f) text(f[key], '专题颜色', 100);
    return { id: text(f.id, '旧版专题 ID', 200, true), name: text(f.name, '旧版专题名称', 120, true).trim() };
  });
  unique(folders.map(f => f.id), '旧版专题 ID'); unique(folders.map(f => f.name), '旧版专题名');
  const folderIds = new Set(folders.map(f => f.id));
  const papers = list(root.papers, '旧版文献').map(value => {
    const p = record(value, '旧版文献');
    fields(p, ['id', 'title', 'folder'], ['author', 'year', 'venue', 'status', 'progress', 'starred', 'color', 'rotate', 'added', 'arxiv', 'local', 'filename', 'content', 'metadata', 'doi', 'tags', 'type', 'pages'], '旧版文献');
    const paperId = text(p.id, '旧版文献 ID', 200, true), folderId = text(p.folder, '旧版文献专题', 200, true);
    text(p.title, '旧版文献标题', 9000, true);
    if (!folderIds.has(folderId)) throw new Error('旧版文献引用的专题缺失');
    for (const key of ['author', 'venue', 'arxiv', 'filename', 'content', 'doi', 'color', 'rotate']) if (key in p) text(p[key], '旧版文献 ' + key);
    if ('year' in p && p.year !== null) number(p.year, '旧版年份', 1, 9999);
    if ('added' in p) number(p.added, '旧版排序时间', 0, Number.MAX_SAFE_INTEGER);
    if ('progress' in p) number(p.progress, '旧版进度', 0, 100);
    if ('status' in p && !['unread', 'reading', 'read'].includes(text(p.status, '旧版阅读状态', 20))) throw new Error('旧版阅读状态不合法');
    for (const key of ['starred', 'local']) if (key in p && typeof p[key] !== 'boolean') throw new Error('旧版 ' + key + ' 不合法');
    if ('tags' in p) list(p.tags, '旧版标签').forEach(tag => text(tag, '旧版标签', 120, true));
    if ('metadata' in p) record(p.metadata, '旧版元数据');
    if ('type' in p && !['pdf', 'guide'].includes(text(p.type, '旧版文献类型', 20))) throw new Error('旧版文献类型不合法');
    if ('pages' in p) number(p.pages, '旧版文献页数记录', 1, 1000000);
    return { id: paperId, folderId, raw: p };
  });
  unique(papers.map(p => p.id), '旧版文献 ID'); const paperIds = new Set(papers.map(p => p.id));
  const notes = list(root.notes, '旧版笔记').map(value => {
    const n = record(value, '旧版笔记'); fields(n, ['id', 'paper', 'text', 'created', 'page'], ['demo'], '旧版笔记');
    const noteId = text(n.id, '旧版笔记 ID', 200, true), paperId = text(n.paper, '旧版笔记文献', 200, true);
    if (!paperIds.has(paperId)) throw new Error('旧版笔记引用的文献缺失');
    text(n.text, '旧版笔记'); const created = text(n.created, '旧版笔记时间', 100, true);
    if (!Number.isFinite(new Date(created).getTime())) throw new Error('旧版笔记时间不合法');
    number(n.page, '旧版笔记节号', 1, 1000000);
    if ('demo' in n && typeof n.demo !== 'boolean') throw new Error('旧版示例标记不合法');
    return { id: noteId, paperId, raw: n };
  });
  unique(notes.map(n => n.id), '旧版笔记 ID');
  const pages = record('pages' in root ? root.pages : {}, '旧版阅读位置');
  for (const [paperId, page] of Object.entries(pages)) { if (!paperIds.has(paperId)) throw new Error('旧版位置引用的文献缺失'); number(page, '旧版阅读节号', 1, 1000000); }
  const highlights = record('highlights' in root ? root.highlights : {}, '旧版划线');
  const highlightsByPaper = new Map<string, RecordValue>();
  for (const [key, value] of Object.entries(highlights)) {
    const split = key.lastIndexOf(':'), paperId = key.slice(0, split), page = key.slice(split + 1);
    if (split < 1 || !paperIds.has(paperId) || !/^[1-9][0-9]*$/.test(page)) throw new Error('旧版划线位置不合法');
    number(Number(page), '旧版划线节号', 1, 1000000); list(value, '旧版划线文本').forEach(item => text(item, '旧版划线文本', 100000, true));
    const group = highlightsByPaper.get(paperId) ?? {}; group[page] = value; highlightsByPaper.set(paperId, group);
  }
  return {
    sha256: createHash('sha256').update(encoded).digest('hex'), folders,
    notes: papers.map(p => {
      const body = ['旧版资料归档（不是 PDF 文献）', '原始书目、正文及附加元数据：', JSON.stringify(p.raw, null, 2), '旧版笔记（page 为旧版节号）：', JSON.stringify(notes.filter(n => n.paperId === p.id).map(n => n.raw), null, 2), '旧版文本划线（仅保留文字，不转换为坐标标注）：', JSON.stringify(highlightsByPaper.get(p.id) ?? {}, null, 2), '旧版阅读节号（不转换为 PDF 阅读位置）：', JSON.stringify(pages[p.id] ?? null)].join('\n\n');
      return { folderId: p.folderId, title: '旧版资料 · ' + text(p.raw.title, '旧版标题', 9000, true), text: text(body, '旧版归档笔记') };
    }),
    warnings: ['旧版导出不含可迁移的 PDF 原文；资料已归档为专题笔记，请显式重新导入原始 PDF。', '旧版节号、阅读进度与文本划线仅作资料保留，未转换为 PDF 页码、阅读位置或坐标标注。'],
  };
}
