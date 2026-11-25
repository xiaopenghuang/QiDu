/** Bidirectional citation graph node resolved via OpenAlex and cross-matched against the local library. */
export interface CitationGraphNode {
  openAlexId: string;
  doi: string;
  title: string;
  authors: string;
  year: number | null;
  venue: string;
  citedByCount: number;
  url: string;
  oaPdfUrl: string;
  localPaperId: string | null;
  savedReferenceId: string | null;
}

export interface CitationGraphResult {
  paperId: string;
  seedOpenAlexId: string | null;
  seedTitle: string;
  seedDoi: string;
  seedCitedByCount: number;
  seedReferenceCount: number;
  references: CitationGraphNode[];
  citedBy: CitationGraphNode[];
  fetchedAt: string;
  cached: boolean;
  message?: string;
}
