import type { BibliographicDetails, PaperPatch } from './contracts';

export interface CitationInput {
  title: string; authors: string; year: number | null; venue: string; doi: string;
  type: BibliographicDetails['type']; volume: string; issue: string; pages: string; url?: string;
}
const empty = (): CitationInput => ({ title: '', authors: '', year: null, venue: '', doi: '', type: 'unknown', volume: '', issue: '', pages: '' });
const clean = (value: string): string => value.normalize('NFKC').replace(/\s+/g, ' ').trim();
const trimStop = (value: string): string => value.replace(/[.。;,，；\s]+$/, '').trim();
function doiValue(value: string): string {
  const match = value.match(/(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)?(10\.\d{4,9}\/[^\s<>"?#]+?)(?=[。\s]|$)/i);
  let doi = match?.[1].replace(/[.,;，；]+$/, '') ?? '';
  while (doi.endsWith(')') && (doi.match(/\)/g)?.length ?? 0) > (doi.match(/\(/g)?.length ?? 0)) doi = doi.slice(0, -1);
  return doi.toLowerCase();
}
function yearValue(value: string): number | null { const match = value.match(/\b((?:18|19|20|21)\d{2})\b/); return match ? Number(match[1]) : null; }
function splitNamesTitle(value: string): { authors: string; title: string } | null {
  for (const match of value.matchAll(/[.。]\s*/g)) {
    const authors = value.slice(0, match.index).trim(); const title = value.slice(match.index + match[0].length).trim();
    if (!authors || !/^[\p{L}]/u.test(title) || title.length < 6 || /\b(?:19|20)\d{2}\b/.test(authors)) continue;
    if (authors.length <= 1000 && (/\p{Script=Han}/u.test(authors) || /[,;&]|\band\b|\bet al$/i.test(authors) || /^(?:[\p{L}'’-]+\s+){1,3}[\p{L}'’-]+$/u.test(authors))) return { authors: trimStop(authors), title: trimStop(title) };
  }
  return null;
}
function volumePages(result: CitationInput, text: string): void {
  const match = text.trim().match(/^[,;:，；\s]*([A-Za-z]?\d+[A-Za-z]?)(?:\s*\(\s*([^()]+)\s*\))?\s*[,;:]\s*(?:Article\s+)?([A-Za-z]?\d+(?:\s*[-–—]\s*[A-Za-z]?\d+)?)/i);
  if (match) { result.volume = match[1]; result.issue = match[2]?.trim() ?? ''; result.pages = match[3].replace(/\s*[-–—]\s*/g, '-'); }
}
function publicationUrl(value: string): string {
  if (!value || value.length > 4096 || /[\\\s\u0000-\u001f\u007f]/.test(value)) return '';
  try {
    const url = new URL(value);
    return /^https?:\/\//i.test(value) && !url.username && !url.password ? value : '';
  } catch { return ''; }
}
function onlineJournalPublication(result: CitationInput, text: string): void {
  // Strip citation punctuation and Markdown wrappers only from a trailing link.
  let publication = text.replace(/\\+$/, '').trim();
  const labeledDoi = publication.match(/(?:^|[.。\s])doi\s*:\s*(10\.\d{4,9}\/[^\s<>"?#]+)$/i);
  if (labeledDoi?.index !== undefined) {
    result.doi = doiValue(labeledDoi[1]);
    publication = publication.slice(0, labeledDoi.index).trim();
  }
  const link = publication.match(/\[[^\]\r\n]+\]\(([^\s<>]+)\)[.。]?$/) ?? publication.match(/(\bhttps?:\/\/[^\s<>\[\]]+?)[.。]?$/i);
  if (link?.index !== undefined) {
    const url = publicationUrl(link[1]);
    if (url) result.url = url;
    if (url && /^https?:\/\/(?:dx\.)?doi\.org\//i.test(url)) result.doi ||= doiValue(url);
    publication = publication.slice(0, link.index);
  }
  // A bracketed date is the citation/access date. Only an explicit publication year becomes `year`.
  publication = trimStop(publication).replace(/\s*\[\d{4}-\d{2}-\d{2}\]$/, '');
  const dated = publication.match(/^(.*?)\s*,\s*((?:18|19|20|21)\d{2})(?=\s*[,;:]|\s*$)(.*)$/);
  if (dated) {
    result.venue = trimStop(dated[1]); result.year = Number(dated[2]); volumePages(result, dated[3]);
    if (result.pages || !dated[3].trim()) return;
    publication = dated[1] + dated[3];
  }
  const unnumbered = trimStop(publication).match(/^([^,;]+?)(?:\s*[,;:]\s*([A-Za-z]?\d+(?:\s*[-–—]\s*[A-Za-z]?\d+)?))?$/);
  if (unnumbered) {
    result.venue = trimStop(unnumbered[1]);
    result.pages = unnumbered[2]?.replace(/\s*[-–—]\s*/g, '-') ?? '';
  }
}
/** A bounded single-entry BibTeX reader. No macro execution or external resources. */
function bibFields(text: string): Map<string, string> {
  if ((text.match(/@\w+\s*[{(]/g) ?? []).length !== 1) throw new Error('请一次粘贴一条引用。');
  const start = text.match(/^@\w+\s*[{(][^,]+,/); if (!start) throw new Error('BibTeX 格式不完整。');
  const fields = new Map<string, string>(); let position = start[0].length;
  while (position < text.length && fields.size < 60) {
    const field = text.slice(position).match(/^\s*,?\s*([\w-]+)\s*=\s*/); if (!field) break;
    position += field[0].length; const opener = text[position]; let value = '';
    if (opener === '{' || opener === '"') {
      let depth = 1; position++;
      while (position < text.length && depth) {
        const character = text[position++];
        if (character === '\\' && position < text.length) { value += character + text[position++]; continue; }
        if (opener === '{' && character === '{') depth++;
        if (opener === '{' && character === '}' || opener === '"' && character === '"') depth--;
        if (depth > 20) throw new Error('BibTeX 嵌套过深。');
        if (depth) value += character;
      }
      if (depth) throw new Error('BibTeX 括号或引号不完整。');
    } else { const literal = text.slice(position).match(/^[^,}\r\n)]+/); value = literal?.[0] ?? ''; position += value.length; }
    fields.set(field[1].toLowerCase(), clean(value.replace(/[{}]/g, '').replace(/\\([&%_#])/g, '$1')));
  }
  return fields;
}

/** Parse candidates only; the user reviews/edits the title before saving. */
export function parseCitationInput(raw: string): CitationInput {
  if (!raw.trim()) throw new Error('请粘贴一条文献引用。');
  if (raw.length > 20000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw)) throw new Error('引用内容过长或含无效字符。');
  const result = empty();
  const input = raw.trim();
  if (/^@\w+\s*[{(]/.test(input)) {
    const fields = bibFields(input);
    result.title = fields.get('title') ?? ''; result.authors = (fields.get('author') ?? '').split(/\s+and\s+/i).join('; ');
    result.venue = fields.get('journal') ?? fields.get('booktitle') ?? ''; result.year = yearValue(fields.get('year') ?? fields.get('date') ?? '');
    result.doi = doiValue(fields.get('doi') ?? fields.get('url') ?? ''); result.volume = fields.get('volume') ?? ''; result.issue = fields.get('number') ?? '';
    result.pages = (fields.get('pages') ?? fields.get('eid') ?? '').replace(/--/g, '-');
    result.type = /^@article\b/i.test(input) ? 'article-journal' : /^@inproceedings\b/i.test(input) ? 'paper-conference' : 'unknown';
  } else if (/^TY\s+-\s+/m.test(input)) {
    if ((input.match(/^TY\s+-\s+/gm) ?? []).length !== 1) throw new Error('请一次粘贴一条引用。');
    const fields = new Map<string, string[]>(); let previous = '';
    for (const line of input.split(/\r?\n/)) {
      const match = line.match(/^([A-Z0-9]{2})\s+-\s?(.*)$/);
      if (match) { previous = match[1]; fields.set(previous, [...fields.get(previous) ?? [], match[2].trim()]); }
      else if (previous && line.trim()) { const values = fields.get(previous)!; values[values.length - 1] += ' ' + line.trim(); }
    }
    const get = (...keys: string[]): string => keys.map(key => fields.get(key)?.[0]).find(Boolean) ?? '';
    result.title = get('TI', 'T1'); result.authors = (fields.get('AU') ?? fields.get('A1') ?? []).join('; ');
    result.venue = get('JO', 'JF', 'T2'); result.year = yearValue(get('PY', 'Y1')); result.doi = doiValue(get('DO', 'UR'));
    result.volume = get('VL'); result.issue = get('IS'); result.pages = [get('SP'), get('EP')].filter(Boolean).join('-');
    result.type = get('TY') === 'JOUR' ? 'article-journal' : get('TY') === 'CONF' ? 'paper-conference' : 'unknown';
  } else {
    if (/\n\s*\[\d+\]/.test(input)) throw new Error('请一次粘贴一条引用。');
    const text = clean(input).replace(/^(?:\[\d+\]|\d+[.、])\s*/, '');
    result.doi = doiValue(text);
    const withoutDoi = text.replace(/(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)?10\.\d{4,9}\/\S+/gi, '').trim();
    const marker = /^(.*?)\[(J|C|M|D)(\/OL)?\]\s*[.。]?\s*(.*)$/i;
    const originalMarked = text.match(marker);
    const marked = originalMarked?.[2].toUpperCase() === 'J' && originalMarked[3] ? originalMarked : withoutDoi.match(marker);
    const apa = withoutDoi.match(/^(.+?)\(((?:18|19|20|21)\d{2})[a-z]?\)\s*[.。]\s*(.+)$/i);
    if (marked) {
      const split = splitNamesTitle(marked[1]);
      if (split) Object.assign(result, split);
      result.type = marked[2].toUpperCase() === 'J' ? 'article-journal' : marked[2].toUpperCase() === 'C' ? 'paper-conference' : 'unknown';
      if (result.type === 'article-journal' && marked[3]) {
        result.doi = '';
        onlineJournalPublication(result, marked[4]);
      } else {
        const publication = marked[4].match(/^(.*?)\s*[,，]\s*((?:18|19|20|21)\d{2})(.*)$/);
        if (publication) { result.venue = trimStop(publication[1]); result.year = Number(publication[2]); volumePages(result, publication[3]); }
      }
    } else if (apa) {
      result.authors = trimStop(apa[1]); result.year = Number(apa[2]);
      const publication = apa[3].match(/^(.+?)\.\s+([^.!?]+?),\s*(\d+.*)$/);
      if (publication) { result.title = trimStop(publication[1]); result.venue = trimStop(publication[2]); result.type = 'article-journal'; volumePages(result, publication[3]); }
      else result.title = trimStop(apa[3]);
    } else {
      const numeric = withoutDoi.match(/^(.+?)\.\s+([^.!?]+?)\.\s*((?:18|19|20|21)\d{2})\s*;\s*(.*)$/);
      if (numeric) {
        const split = splitNamesTitle(numeric[1]); if (split) Object.assign(result, split);
        result.venue = numeric[2]; result.year = Number(numeric[3]); result.type = 'article-journal'; volumePages(result, numeric[4]);
      } else if (!/\b(?:18|19|20|21)\d{2}\b/.test(withoutDoi) && !/[\r\n]/.test(input) && withoutDoi.length <= 1000) result.title = trimStop(withoutDoi);
    }
  }
  for (const field of ['title', 'authors', 'venue', 'volume', 'issue', 'pages'] as const) result[field] = clean(result[field]);
  return result;
}

/** Replace citation fields as a unit: old DOI/structured authors must not survive a new citation. */
export function citationInputPatch(value: CitationInput): PaperPatch {
  if (!value.title.trim() || value.title.length > 1000) throw new Error('请核对并填写论文题名。');
  if (value.doi && !/^10\.\d{4,9}\/[^\s<>"?#]+$/i.test(value.doi)) throw new Error('DOI 格式不正确。');
  return { bibliographicTitle: value.title.trim(), authors: value.authors, year: value.year, venue: value.venue, doi: value.doi.trim(), titleSource: 'manual',
    bibliography: { type: value.type, version: value.type === 'article-journal' || value.type === 'paper-conference' ? 'published' : 'unknown', authors: [], volume: value.volume, issue: value.issue, pages: value.pages, publisher: '', url: publicationUrl(value.url ?? '') || (value.doi ? 'https://doi.org/' + value.doi.trim() : '') } };
}
