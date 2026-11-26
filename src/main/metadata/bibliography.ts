import type { BibliographicAuthor, BibliographicDetails, MetadataSource, Paper, TitleSource } from '../../shared/contracts';

const SOURCES: readonly MetadataSource[] = ['pdf', 'crossref', 'openalex', 'pmlr'];
function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(label + ' 必须是对象');
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, required: readonly string[], optional: readonly string[], label: string): void {
  if (Object.keys(value).some(key => !required.includes(key) && !optional.includes(key)) || required.some(key => !Object.hasOwn(value, key))) throw new Error(label + ' 字段不合法');
}
function text(value: unknown, label: string, limit: number, nonempty = false): string {
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f]/.test(value) || (nonempty && !value.trim())) throw new Error(label + ' 不合法');
  return value;
}
function choice<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new Error(label + ' 不合法');
  return value as T;
}
function url(value: unknown, label: string): string {
  const result = text(value, label, 4096);
  if (!result) return result;
  let parsed: URL;
  try { parsed = new URL(result); } catch { throw new Error(label + ' 不合法'); }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || /\s/.test(result)) throw new Error(label + ' 必须是无凭据的 HTTP(S) 地址');
  return result;
}
export function validateTitleSource(value: unknown): TitleSource {
  return choice(value, [...SOURCES, 'filename', 'manual'], '题名来源');
}
function author(value: unknown): BibliographicAuthor {
  const a = object(value, '结构化作者'); fields(a, [], ['given', 'family', 'literal'], '结构化作者');
  if (Object.hasOwn(a, 'literal')) {
    if (Object.hasOwn(a, 'given') || Object.hasOwn(a, 'family')) throw new Error('机构作者不能混合个人姓名');
    return { literal: text(a.literal, '机构作者', 1000, true) };
  }
  const given = Object.hasOwn(a, 'given') ? text(a.given, '作者名', 500) : undefined;
  const family = Object.hasOwn(a, 'family') ? text(a.family, '作者姓', 500) : undefined;
  if (!given?.trim() && !family?.trim()) throw new Error('结构化作者姓名不能为空');
  return { ...(given === undefined ? {} : { given }), ...(family === undefined ? {} : { family }) };
}
export function validateBibliographicDetails(value: unknown): BibliographicDetails {
  const b = object(value, '引用书目');
  fields(b, ['type', 'authors', 'volume', 'issue', 'pages', 'publisher', 'url', 'version'], ['source', 'sourceUrl', 'retrievedAt'], '引用书目');
  if (!Array.isArray(b.authors) || b.authors.length > 500) throw new Error('结构化作者必须是最多 500 项的数组');
  let retrievedAt: string | undefined;
  if (Object.hasOwn(b, 'retrievedAt')) {
    retrievedAt = text(b.retrievedAt, '书目获取时间', 40, true);
    const date = new Date(retrievedAt);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== retrievedAt) throw new Error('书目获取时间不合法');
  }
  return {
    type: choice(b.type, ['unknown', 'article-journal', 'paper-conference', 'preprint', 'book', 'chapter'], '文献类型'),
    authors: Array.from(b.authors, author), volume: text(b.volume, '卷', 200), issue: text(b.issue, '期', 200),
    pages: text(b.pages, '页码', 200), publisher: text(b.publisher, '出版社', 10000), url: url(b.url, '文献网址'),
    version: choice(b.version, ['unknown', 'published', 'preprint'], '出版版本'),
    ...(Object.hasOwn(b, 'source') ? { source: choice(b.source, SOURCES, '书目来源') } : {}),
    ...(Object.hasOwn(b, 'sourceUrl') ? { sourceUrl: url(b.sourceUrl, '书目来源网址') } : {}),
    ...(retrievedAt === undefined ? {} : { retrievedAt }),
  };
}

function singleLine(value: string): string { return value.replace(/[\r\n]+/g, ' '); }
function escapeBib(value: string): string {
  const escapes: Record<string, string> = { '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '%': '\\%', '&': '\\&', '#': '\\#', '_': '\\_', '$': '\\$', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}' };
  return singleLine(value.replace(/[\\{}%&#_$^~]/g, char => escapes[char] ?? char));
}
function authors(paper: Paper): BibliographicAuthor[] {
  if (paper.bibliography?.authors.length) return paper.bibliography.authors;
  // Legacy text has only a semicolon convention. A comma can be part of one name.
  return paper.authors.split(/\s*;\s*/).filter(name => name.trim()).map(literal => ({ literal }));
}
function personalName(a: BibliographicAuthor): string {
  return a.family && a.given ? a.family + ', ' + a.given : a.family || a.given || '';
}
function bibAuthors(paper: Paper): string {
  if (!paper.bibliography?.authors.length) return paper.authors.split(/\s*;\s*/).filter(name => name.trim()).map(escapeBib).join(' and ');
  return authors(paper).map(a => a.literal ? '{' + escapeBib(a.literal) + '}' : personalName({ family: a.family && escapeBib(a.family), given: a.given && escapeBib(a.given) })).join(' and ');
}
const BIB_TYPES: Record<BibliographicDetails['type'], string> = { unknown: 'misc', 'article-journal': 'article', 'paper-conference': 'inproceedings', preprint: 'misc', book: 'book', chapter: 'incollection' };
const RIS_TYPES: Record<BibliographicDetails['type'], string> = { unknown: 'GEN', 'article-journal': 'JOUR', 'paper-conference': 'CPAPER', preprint: 'UNPB', book: 'BOOK', chapter: 'CHAP' };
function paperType(p: Paper): BibliographicDetails['type'] {
  // A preprint version must not be exported as an already published journal/conference item.
  return p.bibliography?.version === 'preprint' ? 'preprint' : p.bibliography?.type ?? 'unknown';
}
export function exportBibtex(p: Paper): string {
  const b = p.bibliography, type = paperType(p);
  const containerKey = type === 'article-journal' ? 'journal' : type === 'paper-conference' || type === 'chapter' ? 'booktitle' : 'howpublished';
  const fields: [string, string][] = [['title', p.bibliographicTitle ?? p.title], ['year', p.year === null ? '' : String(p.year)], [containerKey, p.venue],
    ['volume', b?.volume ?? ''], ['number', b?.issue ?? ''], ['pages', (b?.pages ?? '').replace(/(\d)\s*[-–—]+\s*(?=\d)/g, '$1--')],
    ['publisher', b?.publisher ?? ''], ['doi', p.doi], ['url', b?.url ?? ''], ['keywords', p.tags.join(', ')], ['note', type === 'preprint' ? 'Preprint' : '']];
  const lines = fields.filter(([, value]) => value).map(([key, value]) => '  ' + key + ' = {' + escapeBib(value) + '}');
  const names = bibAuthors(p); if (names) lines.splice(1, 0, '  author = {' + names + '}');
  return '@' + BIB_TYPES[type] + '{qidu_' + p.id.replace(/[^a-zA-Z0-9]/g, '') + ',\n' + lines.join(',\n') + '\n}';
}
export function exportRis(p: Paper): string {
  const b = p.bibliography, type = paperType(p), lines = ['TY  - ' + RIS_TYPES[type], 'ID  - ' + singleLine(p.id), 'TI  - ' + singleLine(p.bibliographicTitle ?? p.title)];
  for (const a of authors(p)) lines.push('AU  - ' + singleLine(a.literal ?? personalName(a)));
  const fields: [string, string][] = [['PY', p.year === null ? '' : String(p.year)], [type === 'article-journal' ? 'JO' : 'T2', p.venue],
    ['VL', b?.volume ?? ''], ['IS', b?.issue ?? ''], ['PB', b?.publisher ?? ''], ['DO', p.doi], ['UR', b?.url ?? '']];
  const pages = b?.pages ?? '', range = pages.match(/^\s*([^,;\s]+?)\s*[-–—]+\s*([^,;\s]+)\s*$/);
  if (pages) fields.push(['SP', range?.[1] ?? pages]);
  if (range) fields.push(['EP', range[2]]);
  for (const [key, value] of fields) if (value) lines.push(key + '  - ' + singleLine(value));
  for (const tag of p.tags) lines.push('KW  - ' + singleLine(tag));
  lines.push('ER  - '); return lines.join('\n');
}

