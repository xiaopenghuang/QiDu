import type { PdfLayoutLine } from './pdf-journal-frontmatter';

const key = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const banner = /^《\s*(.{2,60}?)\s*》\s*网络首发论文$/u;
const namedField = /^(题目|作者|收稿日期|网络首发日期|引用格式)\s*:\s*(.*)$/u;
export const isCnkiOnlineFirstBanner = (title: string): boolean => banner.test(title);
export const isCnkiOnlineFirstUrl = (url: string): boolean => /^https:\/\/link\.cnki\.net\/urlid\/[\d.a-z]{10,80}$/i.test(url);

export interface CnkiOnlineFirstCover { title: string; authors: string[]; year: number; venue: string; url: string; banner: string }

/** Use the labelled fields only when the cover masthead and recommended citation agree. */
export function cnkiOnlineFirstCover(lines: PdfLayoutLine[], height: number): CnkiOnlineFirstCover | undefined {
  const front = lines.filter(line => line.y >= height * 0.4);
  const bannerIndex = front.findIndex(line => isCnkiOnlineFirstBanner(line.text));
  const heading = front[bannerIndex];
  const venue = heading?.text.match(banner)?.[1];
  if (!venue || !front.slice(0, bannerIndex).some(line => key(line.text) === key(venue))) return;
  const fields = new Map<string, string>();
  let active: { label: string; last: PdfLayoutLine; count: number } | undefined;
  for (const line of front.slice(bannerIndex + 1)) {
    const match = line.text.match(namedField);
    if (match) {
      if (fields.has(match[1])) return;
      fields.set(match[1], match[2]); active = { label: match[1], last: line, count: 1 };
    } else if (active && active.count < 6 && line.y < active.last.y && active.last.y - line.y <= Math.max(18, line.size * 2)
      && Math.abs(line.size - active.last.size) <= 1 && !/^[^:]{1,12}:/.test(line.text.replace(/^https:\/\//, ''))) {
      fields.set(active.label, fields.get(active.label) + '\n' + line.text); active.last = line; active.count++;
    } else if (active?.label === '引用格式') break;
    else active = undefined;
  }
  const order = [...fields.keys()].filter(label => label !== '收稿日期').join(',');
  if (order !== '题目,作者,网络首发日期,引用格式') return;
  const title = (fields.get('题目') ?? '').replace(/\s+/g, ' ')
    .replace(/([\p{Script=Han}—–])\s+(?=[\p{Script=Han}—–])/gu, '$1').trim();
  const authors = (fields.get('作者') ?? '').replace(/\s+/g, '').split(/[,、;]/);
  const date = fields.get('网络首发日期') ?? '';
  if (title.length < 8 || title.length > 500 || !authors.every(name => /^[\p{Script=Han}·]{2,12}$/u.test(name))
    || !/^(?:19|20)\d{2}-\d{2}-\d{2}$/.test(date)) return;
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return;
  const citationLines = (fields.get('引用格式') ?? '').split('\n');
  const link = citationLines.at(-1) ?? '';
  const url = isCnkiOnlineFirstUrl(link) ? citationLines.pop()! : '';
  const citation = citationLines.join(' ').match(/^([\p{Script=Han}·\s,、;]+)[.。]\s*(.+?)\s*\[J\s*\/\s*OL\]\s*[.。]\s*(.+?)\s*[.。]?$/iu);
  if (!citation || key(citation[2]) !== key(title) || key(citation[3]) !== key(venue)) return;
  const citedAuthors = citation[1].replace(/\s+/g, '').split(/[,、;]/);
  const abbreviated = citedAuthors.at(-1) === '等';
  if (abbreviated) citedAuthors.pop();
  if (!citedAuthors.length || (!abbreviated && citedAuthors.length !== authors.length) || citedAuthors.some((name, index) => name !== authors[index])) return;
  return { title, authors, year: Number(date.slice(0, 4)), venue, url, banner: heading.text };
}

/** DOI fields before the repeated article title, bounded by the article masthead. */
export function cnkiArticleDois(lines: PdfLayoutLine[], venue: string): string[] {
  const masthead = lines.findIndex(line => key(line.text) === key(venue));
  if (masthead < 0) return [];
  return lines.slice(masthead + 1).flatMap(line => {
    const doi = line.text.match(/^doi\s*:\s*(10\.\d{4,9}\/[a-z0-9][a-z0-9./()_+;:–−\-\s]+)$/i)?.[1];
    // Some PDFs typeset the separator of an ISSN in a DOI as a typographic dash.
    const compact = doi?.replace(/\b(issn\.\d{4})\s*[-–−]\s*(\d{3}[\dX])(?=\.)/i, '$1-$2').replace(/\s*([./_-])\s*/g, '$1');
    return compact && /^10\.\d{4,9}\/[a-z0-9./()_+;:\-]+$/i.test(compact) ? [compact] : [];
  });
}
