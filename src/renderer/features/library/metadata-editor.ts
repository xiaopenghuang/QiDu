import type { BibliographicAuthor, BibliographicDetails, BibliographicMetadata, MetadataSource, PaperPatch } from '../../../shared/contracts';

export const metadataSourceNames: Record<MetadataSource, string> = { pdf: 'PDF 本地识别', crossref: 'Crossref', openalex: 'OpenAlex', pmlr: 'PMLR' };
export const bibliographyTypeNames: Record<BibliographicDetails['type'], string> = { unknown: '未确定', 'article-journal': '期刊论文', 'paper-conference': '会议论文', preprint: '预印本', book: '书籍', chapter: '书籍章节' };
export const bibliographyVersionNames: Record<BibliographicDetails['version'], string> = { unknown: '未确定', published: '正式发表版', preprint: '预印本' };
export function emptyBibliography(): BibliographicDetails {
  return { type: 'unknown', authors: [], volume: '', issue: '', pages: '', publisher: '', url: '', version: 'unknown' };
}
export function formatBibliographicAuthors(authors: BibliographicAuthor[]): string {
  return authors.map(author => author.literal?.trim() || [author.given?.trim(), author.family?.trim()].filter(Boolean).join(' ')).filter(Boolean).join('; ');
}
function copyBibliography(value: BibliographicDetails): BibliographicDetails {
  return { ...value, authors: value.authors.map(author => ({ ...author })) };
}
/** Manual contributor/publication edits must not pretend to be untouched provider metadata. */
export function editBibliography(current: BibliographicDetails | undefined, patch: Partial<BibliographicDetails>): BibliographicDetails {
  const { source: _source, sourceUrl: _url, retrievedAt: _time, ...value } = current ?? emptyBibliography();
  return copyBibliography({ ...value, ...patch });
}
export function plainAuthorsPatch(current: PaperPatch, authors: string): PaperPatch {
  return { authors, ...(current.bibliography ? { bibliography: editBibliography(current.bibliography, { authors: [] }) } : {}) };
}
export function structuredAuthorsPatch(current: PaperPatch, authors: BibliographicAuthor[]): PaperPatch {
  return { authors: formatBibliographicAuthors(authors), bibliography: editBibliography(current.bibliography, { authors }) };
}
/** A personal label is never evidence of a citation title. Only trusted legacy sources can bridge the absent field. */
export function formalPaperTitle(paper: PaperPatch): string {
  if (paper.bibliographicTitle !== undefined) return paper.bibliographicTitle;
  return paper.titleSource && paper.titleSource in metadataSourceNames ? paper.title ?? '' : '';
}
export function personalNamePatch(name: string): PaperPatch { return { title: name.trim() }; }
export function formalTitlePatch(title: string): PaperPatch { return { bibliographicTitle: title, titleSource: 'manual' }; }
export const managementFields = ['tags', 'collectionId', 'starred', 'status'] as const;
export const formalFields = ['bibliographicTitle', 'authors', 'year', 'venue', 'doi', 'titleSource', 'bibliography'] as const;
const editableFields = ['title', ...managementFields, ...formalFields] as const;
export function initialMetadataDraft(paper: PaperPatch): PaperPatch {
  const result: PaperPatch = {};
  for (const key of editableFields) Object.assign(result, { [key]: key === 'bibliographicTitle' ? formalPaperTitle(paper) : paper[key] });
  return result;
}
/** Polling can update clean fields without replacing a user's in-progress edits. */
export function mergeMetadataDraft(draft: PaperPatch, paper: PaperPatch, touched: ReadonlySet<keyof PaperPatch>): PaperPatch {
  const next = { ...draft };
  const latest = initialMetadataDraft(paper);
  for (const key of editableFields) if (!touched.has(key)) Object.assign(next, { [key]: latest[key] });
  return next;
}
/** Persistence may reorder JSON object keys while keeping the same bibliography values. */
export function metadataValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((value: unknown, index: number) => metadataValuesEqual(value, right[index]));
  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null || Array.isArray(left) || Array.isArray(right)) return false;
  const first = left as Record<string, unknown>, second = right as Record<string, unknown>;
  const keys = Object.keys(first);
  return keys.length === Object.keys(second).length && keys.every(key => Object.hasOwn(second, key) && metadataValuesEqual(first[key], second[key]));
}
/** Each save action persists its own fields, never an unrelated draft or a background snapshot. */
export function metadataSavePatch(draft: PaperPatch, touched: ReadonlySet<keyof PaperPatch>, fields: readonly (keyof PaperPatch)[]): PaperPatch {
  const patch: PaperPatch = {};
  for (const key of fields) if (touched.has(key) && draft[key] !== undefined) Object.assign(patch, { [key]: draft[key] });
  if (patch.tags) patch.tags = [...new Set(patch.tags)];
  return patch;
}
/** Produces a draft patch only. Persistence and confirmation remain the caller's responsibility. */
export function adoptMetadata(current: PaperPatch, candidate: BibliographicMetadata, source: MetadataSource): PaperPatch {
  const patch: PaperPatch = {};
  for (const key of ['authors', 'venue', 'doi'] as const) {
    if (candidate[key].trim()) patch[key] = candidate[key];
  }
  if (candidate.title.trim()) { patch.bibliographicTitle = candidate.title; patch.titleSource = candidate.titleSource ?? source; }
  if (candidate.year !== null) patch.year = candidate.year;
  if (candidate.bibliography) {
    if (source === 'pdf') {
      const merged = copyBibliography(current.bibliography ?? emptyBibliography());
      for (const key of ['volume', 'issue', 'pages', 'publisher', 'url'] as const) if (candidate.bibliography[key].trim()) merged[key] = candidate.bibliography[key];
      if (candidate.bibliography.type !== 'unknown') merged.type = candidate.bibliography.type;
      if (candidate.bibliography.version !== 'unknown') merged.version = candidate.bibliography.version;
      if (candidate.bibliography.authors.length) merged.authors = candidate.bibliography.authors.map(author => ({ ...author }));
      // A partial local parse must not re-label preserved publication fields as PDF-derived.
      patch.bibliography = merged;
    } else {
      patch.bibliography = copyBibliography(candidate.bibliography);
      if (candidate.bibliography.version !== 'unknown') {
        // A deliberate version choice replaces version-specific identity and publication fields,
        // including clearing an arXiv DOI when the official record has no DOI.
        patch.doi = candidate.doi; patch.year = candidate.year; patch.venue = candidate.venue;
      }
    }
    if (candidate.bibliography.authors.length) patch.authors = formatBibliographicAuthors(candidate.bibliography.authors);
    else if (source === 'pdf' && candidate.authors.trim() && candidate.authors !== current.authors && patch.bibliography) {
      // New plain names cannot keep a previous structured list that would silently win on export.
      patch.bibliography.authors = [];
    }
  } else if (candidate.authors.trim() && candidate.authors !== current.authors && current.bibliography) {
    patch.bibliography = editBibliography(current.bibliography, { authors: [] });
  }
  return patch;
}
export interface MetadataDifference { field: string; label: string; before: string; after: string }
export function metadataDifferences(current: PaperPatch, candidate: BibliographicMetadata, source: MetadataSource): MetadataDifference[] {
  const next = { ...current, ...adoptMetadata(current, candidate, source) };
  const differences: MetadataDifference[] = [];
  const add = (field: string, label: string, before: string, after: string) => { if (before !== after) differences.push({ field, label, before, after }); };
  add('bibliographicTitle', '正式题名', formalPaperTitle(current), formalPaperTitle(next));
  for (const [field, label] of [['authors', '作者'], ['year', '年份'], ['venue', '期刊 / 会议'], ['doi', 'DOI']] as const) add(field, label, String(current[field] ?? ''), String(next[field] ?? ''));
  const previous = current.bibliography ?? emptyBibliography(); const selected = next.bibliography ?? emptyBibliography();
  add('type', '文献类型', bibliographyTypeNames[previous.type], bibliographyTypeNames[selected.type]);
  add('version', '出版版本', bibliographyVersionNames[previous.version], bibliographyVersionNames[selected.version]);
  for (const [field, label] of [['volume', '卷'], ['issue', '期'], ['pages', '页码 / 文章号'], ['publisher', '出版社'], ['url', '文献链接']] as const) add(field, label, previous[field], selected[field]);
  // Equal display names can still gain structured author identity used by export.
  if (JSON.stringify(previous.authors) !== JSON.stringify(selected.authors)) add('structuredAuthors', '有序作者', formatBibliographicAuthors(previous.authors), formatBibliographicAuthors(selected.authors));
  return differences;
}
