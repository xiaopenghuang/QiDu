import CSL, { type CslItem, type CslName } from 'citeproc';
import type { Paper } from '../../shared/contracts';
import { CITATION_STYLES, type CitationExportOptions, type CitationExportResult } from '../../shared/citation-styles';
import { CSL_LOCALES, CSL_STYLES } from './csl-assets';
import { validateBibliographicDetails } from '../metadata/bibliography';
import { normalizeDoi, sanitizePreprintMetadata } from '../metadata/metadata';
export type { CitationExportOptions, CitationExportResult } from '../../shared/citation-styles';

export function validateCitationExportOptions(value: unknown): CitationExportOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('CSL选项必须是对象');
  const o = value as Record<string, unknown>;
  if (Object.keys(o).some(key => key !== 'style' && key !== 'locale')) throw new Error('CSL选项字段不合法');
  const style = CITATION_STYLES.find(s => s.id === o.style);
  if (!style) throw new Error('不支持的CSL样式');
  if (o.locale !== undefined && o.locale !== 'en-US' && o.locale !== 'zh-CN') throw new Error('不支持的CSL语言');
  return { style: style.id, locale: o.locale ?? style.defaultLocale };
}
function plain(value: string): string {
  // citeproc accepts a small HTML-like formatting vocabulary. Library fields are plain text.
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim();
}
function cslItem(paper: Paper, warnings: string[]): CslItem {
  const validated = paper.bibliography ? validateBibliographicDetails(paper.bibliography) : undefined;
  const clean = sanitizePreprintMetadata({ ...paper, bibliography: validated });
  const b = clean.bibliography;
  const title = (paper.bibliographicTitle ?? (paper.titleSource !== undefined && paper.titleSource !== 'filename' ? paper.title : '')).trim();
  const warn = (message: string): void => { warnings.push(paper.id + '：' + message); };
  if (!title) warn('缺少正式题名；未使用个人昵称或文件名代替');
  const preprint = b?.version === 'preprint' || b?.type === 'preprint' || /^10\.48550\/arxiv\./i.test(normalizeDoi(paper.doi));
  const type: CslItem['type'] = preprint || !b || b.type === 'preprint' || b.type === 'unknown' ? 'article' : b.type;
  if (!b || b.type === 'unknown') warn('文献类型未核实，按通用文献处理');
  if (!b || b.version === 'unknown') warn('出版版本未核实，请人工确认');
  if (preprint) warn('预印本：未混用正式出版刊名、卷期页和出版社');
  const author: CslName[] = b?.authors.length
    ? b.authors.map(a => a.literal !== undefined ? { literal: plain(a.literal) } : { ...(a.given ? { given: plain(a.given) } : {}), ...(a.family ? { family: plain(a.family) } : {}) })
    : paper.authors.split(/\s*;\s*/).filter(s => s.trim()).map(s => ({ literal: plain(s) }));
  if (!author.length) warn('缺少作者');
  else if (!b?.authors.length) warn('作者仅有旧文本，按分号保留整体姓名，未猜测姓/名');
  const year = paper.year;
  const validYear = year !== null && Number.isInteger(year) && year >= 1800 && year <= 2199;
  if (!validYear) warn('缺少有效出版年份；未使用导入时间或检索时间代替');
  if (!preprint && (type === 'article-journal' || type === 'paper-conference' || type === 'chapter') && !paper.venue.trim()) warn('缺少刊名或会议/书籍名称');
  const doi = normalizeDoi(paper.doi);
  if (paper.doi && !doi) warn('DOI格式无效，未写入引用');
  return { id: paper.id, type, title: plain(title), ...(author.length ? { author } : {}),
    ...(validYear ? { issued: { 'date-parts': [[year]] } } : {}),
    ...(!preprint && paper.venue ? { 'container-title': plain(paper.venue) } : {}),
    ...(!preprint && b?.volume ? { volume: plain(b.volume) } : {}), ...(!preprint && b?.issue ? { issue: plain(b.issue) } : {}),
    ...(!preprint && b?.pages ? { page: plain(b.pages) } : {}), ...(!preprint && b?.publisher ? { publisher: plain(b.publisher) } : {}),
    ...(doi ? { DOI: doi } : {}), ...(b?.url ? { URL: b.url } : {}), ...(preprint ? { genre: 'Preprint' } : {}),
  };
}
/** Real citeproc-js + unchanged upstream CSL XML; fully synchronous and offline. */
export function formatCslBibliography(papers: readonly Paper[], options: CitationExportOptions): CitationExportResult {
  const selected = validateCitationExportOptions(options);
  if (!Array.isArray(papers) || papers.length < 1 || papers.length > 1000) throw new Error('CSL引用一次需要1至1000篇文献');
  const items = new Map<string, CslItem>(); const warnings: string[] = [];
  for (const paper of papers) {
    if (!paper || typeof paper.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(paper.id) || items.has(paper.id)) throw new Error('CSL文献ID不合法或重复');
    items.set(paper.id, cslItem(paper, warnings));
  }
  const engine = new CSL.Engine({ retrieveItem(id) { const item = items.get(id); if (!item) throw new Error('CSL请求了未知文献'); return item; },
    retrieveLocale(language) { return language === 'zh-CN' || language === 'zh' ? CSL_LOCALES['zh-CN'] : CSL_LOCALES['en-US']; },
  }, CSL_STYLES[selected.style], selected.locale, true);
  engine.setOutputFormat('text'); engine.updateItems([...items.keys()]);
  const bibliography = engine.makeBibliography();
  if (!bibliography) throw new Error('CSL样式没有生成参考文献');
  const [params, entries] = bibliography;
  // Restore exactly our input escapes once, after CSL processing. The contract is text only;
  // renderer must render it as text and never as HTML. Single-pass preserves literal '&lt;' data.
  const text = entries.map(entry => entry.replace(/&(amp|lt|gt);/gi, (_, entity: string) => entity.toLowerCase() === 'amp' ? '&' : entity.toLowerCase() === 'lt' ? '<' : '>').trimEnd()).join('\n') + '\n';
  return { text, entryIds: params.entry_ids.map(ids => [...ids]), warnings };
}
