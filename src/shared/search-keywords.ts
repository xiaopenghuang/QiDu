/** Literal evidence, not semantic relevance. The UI exposes the segmentation so
 * technical terms can be corrected by separating them with spaces. */
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const ignored = new Set(['a', 'an', 'the', 'of', 'for', 'and', 'to', 'in', 'on', 'with', 'by', 'from', '的', '与', '和', '及']);
const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
export function searchKeywords(query: string): string[] {
  const chunks = normalize(query).match(/[\p{L}\p{N}]+/gu) ?? [];
  // Explicitly separated Chinese terms are authoritative; do not split them again.
  const explicit = chunks.length > 1;
  const terms: string[] = [];
  for (const chunk of chunks) {
    if (explicit || !/\p{Script=Han}/u.test(chunk)) { terms.push(chunk); continue; }
    let singles = '';
    const flush = () => {
      // ICU may emit one character per unknown technical word (压/裂/砂/堵).
      // Pair that run, keeping a final odd character with the preceding pair.
      while (singles.length > 3) { terms.push(singles.slice(0, 2)); singles = singles.slice(2); }
      if (singles) terms.push(singles); singles = '';
    };
    for (const item of segmenter.segment(chunk)) {
      if (!item.isWordLike) { flush(); continue; }
      if (/^\p{Script=Han}$/u.test(item.segment)) singles += item.segment;
      else { flush(); terms.push(item.segment); }
    }
    flush();
  }
  return [...new Set(terms.filter(term => !ignored.has(term)))];
}
function contains(input: string, term: string): boolean {
  if (/\p{Script=Han}/u.test(term)) return input.includes(term);
  return new RegExp('(^|[^\\p{L}\\p{N}])' + term + '($|[^\\p{L}\\p{N}])', 'u').test(input);
}
export function keywordEvidence(title: string, abstract: string, terms: readonly string[]) {
  const normalizedTitle = normalize(title), normalizedAbstract = normalize(abstract);
  const titleTerms = terms.filter(term => contains(normalizedTitle, term));
  const abstractTerms = terms.filter(term => contains(normalizedAbstract, term));
  return { matches: terms.length > 0 && terms.every(term => titleTerms.includes(term) || abstractTerms.includes(term)), titleTerms, abstractTerms };
}
