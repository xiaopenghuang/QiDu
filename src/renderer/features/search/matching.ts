export const MAX_TEXT_PAGES = 10000;
export const MAX_PAGE_TEXT = 1000000;
export const MAX_DOCUMENT_TEXT = 32000000;
export const MAX_SEARCH_MATCHES = 5000;
export const MAX_SEARCH_QUERY = 1000;
export interface PdfTextItem { str: string; hasEOL?: boolean }
export interface TextRun { item: number; start: number; end: number }
export interface TextMatch { start: number; end: number }
export interface PdfSearchMatch extends TextMatch { page: number }
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** PDF.js already emits word spaces. Never insert spaces between arbitrary text runs.
 * EOL becomes a searchable space, except wrapped CJK text where no word separator exists.
 * Runs retain original UTF-16 offsets for DOM Range highlighting, including empty items. */
export function assemblePdfText(items: readonly PdfTextItem[]): { text: string; runs: TextRun[] } {
  const parts: string[] = []; const runs: TextRun[] = []; let length = 0;
  for (let item = 0; item < items.length; item++) {
    const value = items[item]; const start = length;
    length += value.str.length;
    if (length > MAX_PAGE_TEXT) throw new Error('PDF 单页文本超过 1,000,000 字符，未建立索引。');
    parts.push(value.str); runs.push({ item, start, end: length });
    if (!value.hasEOL || /\s$/u.test(value.str)) continue;
    const next = items[item + 1]?.str ?? '';
    const last = Array.from(value.str.slice(-2)).at(-1) ?? '';
    const first = Array.from(next.slice(0, 2))[0] ?? '';
    if (next && !/^\s/u.test(next) && !(cjk.test(last) && cjk.test(first))) {
      parts.push(' '); length++;
      if (length > MAX_PAGE_TEXT) throw new Error('PDF 单页文本超过 1,000,000 字符，未建立索引。');
    }
  }
  return { text: parts.join(''), runs };
}

/** Literal, locale-independent, case-insensitive matches; never execute a query as regex.
 * Preserve source offsets when Unicode lowercasing expands a code point (e.g. İ). */
export function findTextMatches(text: string, query: string, limit = MAX_SEARCH_MATCHES): TextMatch[] {
  if (!query || query.length > MAX_SEARCH_QUERY || limit < 1) return [];
  const source = text.toLowerCase(); const needle = query.toLowerCase();
  let starts: number[] | undefined; let ends: number[] | undefined;
  if (source.length !== text.length) {
    starts = []; ends = []; let offset = 0;
    for (const char of text) {
      const folded = char.toLowerCase();
      for (let i = 0; i < folded.length; i++) { starts.push(offset); ends.push(offset + char.length); }
      offset += char.length;
    }
  }
  const result: TextMatch[] = []; let from = 0;
  while (result.length < Math.min(MAX_SEARCH_MATCHES, Math.trunc(limit))) {
    const start = source.indexOf(needle, from);
    if (start < 0) break;
    const end = start + needle.length;
    result.push({ start: starts?.[start] ?? start, end: ends?.[end - 1] ?? end });
    from = end;
  }
  return result;
}
