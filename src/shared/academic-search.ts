import type { BibliographicMetadata } from './contracts';

/** Search returns source metadata, not a claim that a full text is available. */
export type AcademicSearchSource = 'crossref' | 'openalex';
export const academicSourceLabels: Record<AcademicSearchSource, string> = { crossref: 'Crossref', openalex: 'OpenAlex' };
export interface AcademicSearchQuery { query: string; page?: number; mode?: 'title' | 'keyword'; source?: AcademicSearchSource }
export interface AcademicSearchResult {
  id: string; source: AcademicSearchSource; metadata: BibliographicMetadata;
  abstract: string; url: string; retrievedAt: string;
}
export interface AcademicSearchPage {
  query: string; page: number; pageSize: number; total: number; items: AcademicSearchResult[];
  mode?: 'title' | 'keyword'; checkedCandidates?: number;
  source?: AcademicSearchSource; sourceTotal?: number; keywords?: string[];
}
/** Saved bibliography has no invented PDF asset or reading coordinates. */
export interface SavedReference { id: string; result: AcademicSearchResult; savedAt: string }
export interface SearchPdfImportResult { paperId: string; duplicate: boolean }
