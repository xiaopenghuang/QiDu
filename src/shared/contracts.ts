import type { CitationExportOptions, CitationExportResult } from './citation-styles';
import type { MetadataProviderOptions, MetadataProviderResult } from './metadata-provider';
import type { EmbeddedBrowserBounds, EmbeddedBrowserState } from './embedded-browser';
export type { EmbeddedBrowserBounds, EmbeddedBrowserDownload, EmbeddedBrowserState } from './embedded-browser';
import type { AcademicSearchQuery, AcademicSearchPage, SavedReference, SearchPdfImportResult } from './academic-search';
import type { CitationGraphNode, CitationGraphResult } from './citation-graph';
export type { CitationGraphNode, CitationGraphResult } from './citation-graph';
import type { WatchFolderEvent, WatchFolderPatch, WatchFolderSettings } from './watch-folder';
export type { WatchFolderEvent, WatchFolderPatch, WatchFolderSettings } from './watch-folder';
import type { TranslationRequest, TranslationResult, TranslationSettings, TranslationSettingsPatch } from './translation';
import type { AgentTranslatePageInput, DocTranslatedBlock, DocTranslationEngineId, DocTranslationRecord, ExportTranslatedPdfRequest, ExportTranslatedPdfResult, SaveDocTranslationPageInput } from './doc-translation';
export type { AgentTranslatePageBlockInput, AgentTranslatePageInput, DocTranslatedBlock, DocTranslationEngineId, DocTranslationRecord, ExportTranslatedPdfPage, ExportTranslatedPdfRequest, ExportTranslatedPdfResult, NormalizedRect, PdfBlockColumn, PdfBlockKind, SaveDocTranslationPageInput, TranslatedPdfExportMode } from './doc-translation';
import type { AiAssistantRequest, AiAssistantResult } from './ai-assistant';
import type { AgentApprovalDecision, AgentCompactResult, AgentConnectionTestResult, AgentCustomSkill, AgentCustomSkillInput, AgentFetchModelsInput, AgentMatrixCell, AgentMatrixCellInput, AgentMatrixColumn, AgentMatrixData, AgentMemoryEntry, AgentMemoryInput, AgentModelOption, AgentSendRequest, AgentSessionDetail, AgentSessionSummary, AgentSettings, AgentSettingsPatch, AgentStreamEvent, AgentUndoResult, QiduStorageInfo } from './agent';
export type { TranslationAiMode, TranslationProviderConfigInput, TranslationProviderId, TranslationRequest, TranslationResult, TranslationSettings, TranslationSettingsPatch, TranslationTargetLang } from './translation';
export type { AiAssistantKind, AiAssistantPageInput, AiAssistantRequest, AiAssistantResult } from './ai-assistant';
export type { AgentActiveRunSnapshot, AgentApiProtocol, AgentApprovalDecision, AgentChatMessage, AgentCitation, AgentCompactResult, AgentConnectionTestResult, AgentContextUsage, AgentCustomSkill, AgentCustomSkillInput, AgentFetchModelsInput, AgentImageAttachment, AgentMatrixCell, AgentMatrixCellInput, AgentMatrixColumn, AgentMatrixData, AgentMemoryCategory, AgentMemoryEntry, AgentMemoryInput, AgentMentionRef, AgentModelOption, AgentPendingApproval, AgentProtocolMeta, AgentProviderPreset, AgentReasoningEffort, AgentScope, AgentSendRequest, AgentSessionCompaction, AgentSessionDetail, AgentSessionSummary, AgentSettings, AgentSettingsPatch, AgentSkillId, AgentSkillMeta, AgentStreamEvent, AgentToolArtifact, AgentToolPermission, AgentToolStatus, AgentToolStep, AgentUndoResult, AgentWritePolicy, QiduStorageInfo } from './agent';

/** Renderer-facing data contract. Never expose disk paths or arbitrary IPC. */
export type ReadingStatus = 'unread' | 'reading' | 'read';
export type MetadataSource = 'pdf' | 'crossref' | 'openalex' | 'pmlr';
export type TitleSource = MetadataSource | 'filename' | 'manual';
export interface BibliographicAuthor { given?: string; family?: string; literal?: string }
export interface BibliographicDetails {
  type: 'unknown' | 'article-journal' | 'paper-conference' | 'preprint' | 'book' | 'chapter';
  authors: BibliographicAuthor[]; volume: string; issue: string; pages: string; publisher: string; url: string;
  version: 'unknown' | 'published' | 'preprint';
  source?: MetadataSource; sourceUrl?: string; retrievedAt?: string;
}
export interface MetadataStatus { state: 'queued' | 'processing' | 'ready' | 'partial' | 'error'; message?: string; online?: boolean }
export interface Paper {
  id: string; title: string; authors: string; year: number | null; venue: string;
  doi: string; tags: string[]; collectionId: string | null; starred: boolean;
  status: ReadingStatus; filename: string; sha256: string; addedAt: string;
  updatedAt: string; pageCount: number; lastPage: number;
  /** title is the personal display name; bibliographicTitle is the formal citation title. */
  bibliographicTitle?: string; metadataStatus?: MetadataStatus;
  titleSource?: TitleSource; bibliography?: BibliographicDetails;
}
export interface Collection { id: string; name: string }
export interface Note { id: string; paperId: string; text: string; createdAt: string; updatedAt: string }
/** Coordinates normalized to unrotated page viewport (0..1), PDF hash binds source. */
export interface AnnotationRect { x: number; y: number; width: number; height: number }
export type AnnotationStyle = 'highlight' | 'underline' | 'squiggly' | 'strikethrough' | 'area';
export interface Annotation {
  id: string; paperId: string; sha256: string; page: number;
  kind: 'highlight' | 'comment'; style?: AnnotationStyle; quote: string; comment: string;
  color: 'yellow' | 'green' | 'blue' | 'pink'; rects: AnnotationRect[]; createdAt: string;
}
export interface TopicNote { id: string; collectionId: string; title: string; text: string; createdAt: string; updatedAt: string }
export interface TrashEntry { paper: Paper; deletedAt: string }
export interface TextPage { page: number; text: string }
export interface TextIndexStatus { paperId: string; sha256: string; pages: number; indexedAt: string }
export interface TextSearchHit { paperId: string; page: number; snippet: string }
export interface LegacyImportReport { imported: number; duplicates: number; warnings: string[] }
export interface LibrarySnapshot { papers: Paper[]; collections: Collection[]; notes: Note[]; annotations: Annotation[]; topicNotes: TopicNote[]; trash: TrashEntry[]; textIndexes: TextIndexStatus[] }
export type PaperPatch = Partial<Pick<Paper, 'title' | 'authors' | 'year' | 'venue' | 'doi' | 'tags' | 'collectionId' | 'starred' | 'status' | 'titleSource' | 'bibliography' | 'bibliographicTitle'>>;
export type AnnotationInput = Omit<Annotation, 'id' | 'sha256' | 'createdAt'>;
/** Cross-page fragments share one immutable source identity and commit atomically. */
export interface AnnotationBatchInput { paperId: string; sha256: string; selections: Array<Omit<AnnotationInput, 'paperId'>> }
/** An edit never changes location, original quote or source binding. */
export interface AnnotationPatch { color: Annotation['color']; comment: string; kind: Annotation['kind']; style?: AnnotationStyle }
export interface BibliographicMetadata { title: string; authors: string; year: number | null; venue: string; doi: string; titleSource?: TitleSource; bibliography?: BibliographicDetails }
/** warnings block automatic adoption; notices explain usable but incomplete/versioned results. */
export interface MetadataLookup { candidates: BibliographicMetadata[]; query: string; source: MetadataSource; warnings?: string[]; notices?: string[] }
export interface MetadataQuery { doi?: string; title?: string; titleConfirmed?: boolean }
export interface ImportOptions { collectionId?: string | null; online?: boolean; batchId?: string }
export interface ImportReport { imported: number; duplicates: number; errors: string[]; paperIds?: string[]; recognized?: number; enriched?: number; warnings?: string[]; cancelled?: boolean; total?: number; processed?: number }
export interface ImportProgress { batchId: string; state: 'running' | 'completed' | 'cancelled'; total: number; processed: number; current: string; report: ImportReport }
export type AcademicEngine = 'google-scholar' | 'semantic-scholar' | 'pubmed' | 'arxiv' | 'cnki';
export interface AcademicSearchRequest { engine: AcademicEngine; query: string }
export interface ResearchSettings { easyScholarConfigured: boolean; secureStorageAvailable: boolean; message?: string }
export interface JournalRankMetric { key: string; label: string; value: string; edition: string | null }
export interface JournalRanking {
  venue: string; source: 'easyscholar'; sourceUrl: string; retrievedAt: string;
  identity: 'name-query-unverified'; metrics: JournalRankMetric[]; warnings: string[];
}
export interface JournalRankingResult {
  state: 'cached' | 'updated' | 'not-queried' | 'not-configured' | 'not-applicable' | 'empty' | 'error';
  ranking: JournalRanking | null; message: string;
}
export type ResearchResource = 'letpub' | 'easyscholar';
export type PaperBatchAction = 'trash' | 'restore' | 'delete';
export interface QiduAPI {
  embeddedBrowserOpen(request: AcademicSearchRequest): Promise<EmbeddedBrowserState>;
  embeddedBrowserNavigate(url: string): Promise<EmbeddedBrowserState>;
  embeddedBrowserState(): Promise<EmbeddedBrowserState>;
  embeddedBrowserSetBounds(bounds: EmbeddedBrowserBounds | null): Promise<void>;
  embeddedBrowserBack(): Promise<EmbeddedBrowserState>;
  embeddedBrowserForward(): Promise<EmbeddedBrowserState>;
  embeddedBrowserReload(): Promise<EmbeddedBrowserState>;
  embeddedBrowserClose(): Promise<EmbeddedBrowserState>;
  embeddedBrowserDownloadPdf(url: string, saveAs?: boolean): Promise<void>;
  embeddedBrowserImportDownload(downloadId: string, options?: ImportOptions): Promise<ImportReport>;
  onEmbeddedBrowserState(listener: (state: EmbeddedBrowserState) => void): () => void;
  snapshot(): Promise<LibrarySnapshot>;
  importPdfs(options?: ImportOptions): Promise<ImportReport | null>;
  /** File objects stay in preload; only validated native paths cross IPC. */
  importDroppedPdfs(files: File[], options?: ImportOptions): Promise<ImportReport>;
  importProgress(): Promise<ImportProgress | null>;
  cancelImport(batchId: string): Promise<void>;
  openAcademicSearch(request: AcademicSearchRequest): Promise<void>;
  searchAcademic(request: AcademicSearchQuery): Promise<AcademicSearchPage>;
  savedReferences(): Promise<SavedReference[]>;
  saveSearchResult(resultId: string, expectedRetrievedAt: string): Promise<SavedReference>;
  removeSavedReference(referenceId: string): Promise<void>;
  openSearchResult(resultId: string, expectedRetrievedAt: string): Promise<void>;
  importSearchResultPdf(resultId: string, expectedRetrievedAt: string): Promise<SearchPdfImportResult | null>;
  applySearchResult(paperId: string, resultId: string, expectedUpdatedAt: string, expectedRetrievedAt: string): Promise<void>;
  researchSettings(): Promise<ResearchSettings>;
  setEasyScholarKey(key: string): Promise<ResearchSettings>;
  /** Cache-only by default; refresh=true is an explicit external name query. */
  journalRanking(paperId: string, refresh?: boolean): Promise<JournalRankingResult>;
  onJournalRankingUpdated(listener: (ranking: JournalRanking) => void): () => void;
  openResearchResource(resource: ResearchResource, paperId?: string): Promise<void>;
  /** Explicit OpenAlex bidirectional citation graph (references + citedBy) with local library matching. */
  citationGraph(paperId: string, refresh?: boolean): Promise<CitationGraphResult>;
  saveCitationNode(openAlexId: string): Promise<SavedReference>;
  /** Open a validated http(s)/mailto URL (e.g. DOI link inside a PDF) in the system browser. */
  openExternalUrl(url: string): Promise<void>;
  translationSettings(): Promise<TranslationSettings>;
  updateTranslationSettings(patch: TranslationSettingsPatch): Promise<TranslationSettings>;
  clearTranslationCache(): Promise<number>;
  translateText(request: TranslationRequest): Promise<TranslationResult>;
  getDocTranslation(sha256: string, provider?: DocTranslationEngineId, targetLang?: import('./translation').TranslationTargetLang): Promise<DocTranslationRecord | null>;
  saveDocTranslationPage(input: SaveDocTranslationPageInput): Promise<void>;
  clearDocTranslation(sha256: string): Promise<number>;
  exportTranslatedPdf(request: ExportTranslatedPdfRequest): Promise<ExportTranslatedPdfResult>;
  agentTranslateDocPage(input: AgentTranslatePageInput): Promise<DocTranslatedBlock[]>;
  revealPaperPdf(paperId: string): Promise<void>;
  setWindowTheme(theme: 'light' | 'dark'): Promise<void>;
  aiAssistantQuery(request: AiAssistantRequest): Promise<AiAssistantResult>;
  agentListSessions(): Promise<AgentSessionSummary[]>;
  agentGetSession(sessionId: string): Promise<AgentSessionDetail | null>;
  agentDeleteSession(sessionId: string): Promise<void>;
  agentCompactSession(sessionId: string): Promise<AgentCompactResult>;
  agentSendMessage(request: AgentSendRequest): Promise<{ runId: string; sessionId: string }>;
  agentResolveApproval(decision: AgentApprovalDecision): Promise<void>;
  agentAbortRun(runId: string): Promise<void>;
  agentSettings(): Promise<AgentSettings>;
  updateAgentSettings(patch: AgentSettingsPatch): Promise<AgentSettings>;
  agentFetchModels(input?: AgentFetchModelsInput): Promise<AgentModelOption[]>;
  agentTestConnection(input?: AgentFetchModelsInput): Promise<AgentConnectionTestResult>;
  agentListMemories(): Promise<AgentMemoryEntry[]>;
  agentSaveMemory(input: AgentMemoryInput): Promise<AgentMemoryEntry>;
  agentDeleteMemory(memoryId: string): Promise<void>;
  agentListCustomSkills(): Promise<AgentCustomSkill[]>;
  agentSaveCustomSkill(input: AgentCustomSkillInput): Promise<AgentCustomSkill>;
  agentDeleteCustomSkill(skillId: string): Promise<void>;
  agentOpenSkillsDir(): Promise<string>;
  agentGetMatrix(scopeKey: string): Promise<AgentMatrixData>;
  agentSaveMatrixColumns(scopeKey: string, columns: AgentMatrixColumn[]): Promise<AgentMatrixData>;
  agentSaveMatrixCell(input: AgentMatrixCellInput): Promise<AgentMatrixCell>;
  agentExtractMatrixRow(scopeKey: string, paperId: string): Promise<AgentMatrixCell[]>;
  agentUndoWrite(undoId: string): Promise<AgentUndoResult>;
  agentSelectWorkspaceDir(): Promise<AgentSettings | null>;
  agentOpenWorkspaceArtifact(relPath: string, mode?: 'open' | 'reveal'): Promise<void>;
  storageInfo(): Promise<QiduStorageInfo>;
  selectDataStorageDir(): Promise<{ info: QiduStorageInfo; copiedEntries: number } | null>;
  onAgentEvent(listener: (event: AgentStreamEvent) => void): () => void;
  watchFolderSettings(): Promise<WatchFolderSettings>;
  selectWatchFolder(): Promise<string | null>;
  updateWatchFolderSettings(patch: WatchFolderPatch): Promise<WatchFolderSettings>;
  onWatchFolderEvent(listener: (event: WatchFolderEvent) => void): () => void;
  lookupMetadata(id: string, query?: MetadataQuery): Promise<MetadataLookup>;
  lookupMetadataWithProvider(id: string, query?: MetadataQuery, options?: MetadataProviderOptions): Promise<MetadataProviderResult>;
  reidentifyMetadata(id: string): Promise<MetadataLookup>;
  /** Enqueue automatic identification; returns before network work finishes. */
  refreshMetadata(id: string, useSavedCitation?: boolean): Promise<void>;
  updatePapers(ids: string[], patch: PaperPatch): Promise<void>;
  actOnPapers(ids: string[], action: PaperBatchAction): Promise<void>;
  renameCollection(id: string, name: string): Promise<void>;
  deleteCollection(id: string): Promise<void>;
  updatePaper(id: string, patch: PaperPatch): Promise<void>;
  trashPaper(id: string): Promise<void>;
  createCollection(name: string): Promise<Collection>;
  readPdf(id: string): Promise<Uint8Array>;
  savePosition(id: string, page: number, pageCount: number): Promise<void>;
  saveNote(paperId: string, text: string, noteId?: string): Promise<Note>;
  deleteNote(id: string): Promise<void>;
  addAnnotation(input: AnnotationInput): Promise<Annotation>;
  addAnnotationBatch(input: AnnotationBatchInput): Promise<Annotation[]>;
  updateAnnotation(id: string, patch: AnnotationPatch, expected: Annotation): Promise<Annotation>;
  deleteAnnotationChecked(id: string, expected: Annotation): Promise<void>;
  deleteAnnotation(id: string): Promise<void>;
  exportLibrary(format: 'bibtex' | 'ris' | 'markdown', ids?: string[]): Promise<boolean>;
  previewCitations(ids: string[], options: CitationExportOptions): Promise<CitationExportResult>;
  exportCitations(ids: string[], options: CitationExportOptions, expected: CitationExportResult): Promise<boolean>;
  backup(): Promise<boolean>;
  restore(): Promise<boolean>;
  restorePaper(id: string): Promise<void>;
  saveTopicNote(collectionId: string, title: string, text: string, noteId?: string): Promise<TopicNote>;
  deleteTopicNote(id: string): Promise<void>;
  replaceTextIndex(paperId: string, sha256: string, pages: TextPage[]): Promise<void>;
  searchFullText(query: string): Promise<TextSearchHit[]>;
  importLegacy(): Promise<LegacyImportReport | null>;
}
export interface PdfReaderProps {
  paper: Paper; annotations: Annotation[]; notes: Note[]; api: QiduAPI;
  onChanged(): Promise<void>; onClose(): void;
  jumpToPage?: { page: number; nonce: number };
  initialSearch?: string;
}
