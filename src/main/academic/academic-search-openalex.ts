import type { BibliographicAuthor, BibliographicDetails, BibliographicMetadata } from '../../shared/contracts';
import type { AcademicSearchResult } from '../../shared/academic-search';
import { normalizeDoi, normalizedTitle, sanitizePreprintMetadata } from '../metadata/metadata';
import { academicDoiUrl, validateAcademicSearchResult } from './academic-search-validation';
import { academicText as text } from './academic-search-text';
type Obj = Record<string, unknown>;
const object = (value: unknown): Obj | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Obj : null;

export function openAlexAbstract(value: unknown): string {
  const index = object(value); if (!index) return '';
  const words = new Map<number, string>(); let size = 0;
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions) || word.length > 100_000) return '';
    for (const position of positions) {
      if (typeof position !== 'number' || !Number.isSafeInteger(position) || position < 0 || position > 50000 || words.has(position)) return '';
      size += word.length + 1; if (size > 100_000 || words.size >= 50000) return '';
      words.set(position, word);
    }
  }
  return text([...words].sort(([a], [b]) => a - b).map(([, word]) => word).join(' '), 100_000);
}
export function parseOpenAlexResult(raw: unknown, retrievedAt: string, expectedTitle?: string): AcademicSearchResult | null {
  const work = object(raw); if (!work) return null;
  const doi = normalizeDoi(work.doi); const title = text(work.title, 501);
  if (!doi || doi.length > 300 || !title || title.length > 500 || (expectedTitle !== undefined && normalizedTitle(title) !== expectedTitle)) return null;
  if (typeof work.id !== 'string' || !/^https:\/\/openalex\.org\/W\d+$/.test(work.id)) return null;
  let url: string; try { url = academicDoiUrl(doi); } catch { return null; }
  const authors: BibliographicAuthor[] = [];
  for (const value of Array.isArray(work.authorships) ? work.authorships.slice(0, 100) : []) {
    const literal = text(object(object(value)?.author)?.display_name, 200); if (literal) authors.push({ literal });
  }
  const location = object(work.primary_location), source = object(location?.source), biblio = object(work.biblio);
  const type: BibliographicDetails['type'] = work.type === 'preprint' || /^10\.48550\/arxiv\./.test(doi) ? 'preprint'
    : work.type === 'article' ? 'article-journal' : work.type === 'conference-paper' ? 'paper-conference' : work.type === 'book' ? 'book' : work.type === 'book-chapter' ? 'chapter' : 'unknown';
  const first = text(biblio?.first_page, 40), last = text(biblio?.last_page, 40);
  const metadata: BibliographicMetadata = sanitizePreprintMetadata({
    title, doi, authors: authors.map(author => author.literal).join('; ').slice(0, 1000),
    year: typeof work.publication_year === 'number' && Number.isInteger(work.publication_year) && work.publication_year >= 1800 && work.publication_year <= 2199 ? work.publication_year : null,
    venue: text(source?.display_name, 500), titleSource: 'openalex', bibliography: {
      type, authors, volume: text(biblio?.volume, 100), issue: text(biblio?.issue, 100), pages: first && last && first !== last ? first + '-' + last : first,
      publisher: text(source?.host_organization_name, 500), url,
      version: type === 'preprint' ? 'preprint' : location?.version === 'publishedVersion' && type !== 'unknown' ? 'published' : 'unknown',
      source: 'openalex', sourceUrl: work.id, retrievedAt,
    },
  });
  if (metadata.bibliography) metadata.bibliography.url = url;
  return validateAcademicSearchResult({ id: doi, source: 'openalex', metadata, abstract: openAlexAbstract(work.abstract_inverted_index), url, retrievedAt });
}
