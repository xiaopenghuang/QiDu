import type { PdfLayoutLine } from './pdf-journal-frontmatter';

const compact = (text: string): string => text.normalize('NFKC').replace(/\s+/g, '');
export interface ThesisCover { title: string; authors: string; year: number | null }

/** Only a labelled degree cover may use a title below the normal article title area. */
export function thesisCover(items: PdfLayoutLine[], lines: PdfLayoutLine[]): ThesisCover | undefined {
  const texts = lines.map(line => compact(line.text));
  if (!texts.some(text => /^(?:学科专业|专业名称)/.test(text))
    || !texts.some(text => /^(?:指导教师|导师)/.test(text))
    || !texts.some(text => /^(?:硕士生|博士生|研究生|作者姓名)/.test(text))) return;
  // The label may be emitted as separate, widely spaced glyphs.
  const label = items.find(item => compact(item.text) === '题目');
  const first = items.find(item => compact(item.text) === '题');
  const last = first && items.find(item => compact(item.text) === '目' && Math.abs(item.y - first.y) < 3 && item.x > first.x && item.x - first.x < first.size * 4);
  const anchor = label ?? (first && last ? { ...first, width: last.x + last.width - first.x } : undefined);
  if (!anchor) return;
  const bottom = lines.find(line => line.y < anchor.y && /^(?:学科专业|专业名称|研究方向)/.test(compact(line.text)))?.y ?? anchor.y - anchor.size * 6;
  const parts = items.filter(item => item.x >= anchor.x + anchor.width + 4 && item.y <= anchor.y + anchor.size * 0.4
    && item.y > bottom + anchor.size * 0.5 && Math.abs(item.size - anchor.size) <= anchor.size * 0.2
    && /^[\p{Script=Han}\p{N}\p{P}\sA-Za-z]+$/u.test(item.text)).sort((a, b) => b.y - a.y || a.x - b.x);
  // Some covers retain an overlapping text-layer fragment under the visible replacement.
  // Drop it only if a neighbouring longer fragment contains exactly those characters.
  const visible = parts.filter(item => !parts.some(other => other !== item && Math.abs(other.x - item.x) < 2
    && Math.abs(other.y - item.y) < item.size * 0.6 && compact(other.text).length > compact(item.text).length && compact(other.text).includes(compact(item.text))));
  const title = compact(visible.map(item => item.text).join(''));
  if (title.length < 8 || title.length > 300 || !/\p{Script=Han}/u.test(title)) return;
  const author = texts.map(text => text.match(/^(?:硕士生|博士生|研究生|作者姓名)[:：]?([\p{Script=Han}]{2,5})$/u)?.[1]).filter((value): value is string => !!value);
  const years = texts.map(text => {
    const match = text.match(/^([二〇○零一二三四五六七八九\d]{4})年(?:[一二三四五六七八九十\d]{1,3})月$/);
    if (!match) return null;
    const digits = '零一二三四五六七八九';
    const year = Number([...match[1]].map(char => /\d/.test(char) ? char : /[〇○]/.test(char) ? '0' : String(digits.indexOf(char))).join(''));
    return year >= 1900 && year <= 2199 ? year : null;
  }).filter((year): year is number => year !== null);
  return { title, authors: author.length === 1 ? author[0] : '', year: new Set(years).size === 1 ? years[0] : null };
}

/** A separate front-matter page must repeat the complete cover title above its abstract. */
export function confirmsThesisTitle(lines: PdfLayoutLine[], height: number, title: string): boolean {
  const abstract = lines.findIndex(line => /^(?:摘\s*要|abstract)$/i.test(line.text) && line.y < height * 0.88);
  if (abstract < 0) return false;
  const candidates = lines.slice(0, abstract).filter(line => line.y >= height * 0.55 && line.size >= 13 && !/^(?:摘\s*要|abstract)$/i.test(line.text));
  for (let start = 0; start < candidates.length; start++) {
    let joined = '';
    for (let next = start; next < Math.min(start + 3, candidates.length); next++) {
      if (next > start && (candidates[next - 1].y - candidates[next].y > candidates[start].size * 2 || Math.abs(candidates[next].size - candidates[start].size) > 1)) break;
      joined += candidates[next].text;
      if (compact(joined) === compact(title)) return true;
    }
  }
  return false;
}
