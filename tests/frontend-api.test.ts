import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  EmbeddedBrowserState, AcademicSearchRequest, ResearchSettings, ResearchResource, JournalRanking, JournalRankingResult, ImportProgress, Annotation, AnnotationInput, Collection, ImportReport, LegacyImportReport,
  LibrarySnapshot, Note, PaperPatch, QiduAPI, TextPage, TextSearchHit, TopicNote, ImportOptions, MetadataLookup, PaperBatchAction,
} from '../src/shared/contracts';
import type { AcademicSearchQuery, AcademicSearchPage, SavedReference, SearchPdfImportResult } from '../src/shared/academic-search';
import { createDesktopAPI } from '../src/renderer/services/desktop-api';

const snapshot: LibrarySnapshot = {
  papers: [], collections: [], notes: [], annotations: [], topicNotes: [], trash: [], textIndexes: [],
};
const importReport: ImportReport = { imported: 2, duplicates: 1, errors: ['Unreadable PDF'] };
const legacyReport: LegacyImportReport = { imported: 1, duplicates: 2, warnings: ['Text-only legacy note'] };
const collection: Collection = { id: 'collection-1', name: '专题研究' };
const bytes = new Uint8Array([37, 80, 68, 70]);
const lookup: MetadataLookup = { candidates: [], query: '10.1000/test', source: 'crossref' };
const settings: ResearchSettings = { easyScholarConfigured: false, secureStorageAvailable: true };
const translationSettings: import('../src/shared/contracts').TranslationSettings = {
  defaultProvider: 'deepl', targetLang: 'auto', aiMode: 'translate', secureStorageAvailable: true, cacheCount: 2,
  providers: {
    deepl: { configured: true },
    google: { configured: true },
    microsoft: { configured: false },
    youdao: { configured: false },
    baidu: { configured: false },
    'openai-compatible': { configured: false, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', usePaperContext: true },
  },
};
const translationPatch: import('../src/shared/contracts').TranslationSettingsPatch = { defaultProvider: 'deepl', targetLang: 'zh' };
const translationRequest: import('../src/shared/contracts').TranslationRequest = { text: 'hydraulic fracturing', provider: 'deepl' };
const translationResult: import('../src/shared/contracts').TranslationResult = {
  provider: 'deepl', providerLabel: 'DeepL', sourceText: 'hydraulic fracturing', translatedText: '水力压裂', targetLang: 'zh', cached: false, durationMs: 120,
};
const docTranslatedBlock: import('../src/shared/contracts').DocTranslatedBlock = {
  blockId: 'p1-b1', page: 1, kind: 'paragraph', column: 'left', rect: { x: 0.08, y: 0.2, width: 0.38, height: 0.06 },
  fontSizeRatio: 0.013, lineCount: 2, sourceText: 'Abstract text', translatedText: '摘要译文',
};
const docTranslationRecord: import('../src/shared/contracts').DocTranslationRecord = {
  sha256: 'a'.repeat(64), provider: 'microsoft', targetLang: 'zh', pages: { 1: [docTranslatedBlock] }, updatedAt: '2026-11-25T00:00:00.000Z',
};
const saveDocPageInput: import('../src/shared/contracts').SaveDocTranslationPageInput = {
  sha256: 'a'.repeat(64), provider: 'microsoft', targetLang: 'zh', page: 1, blocks: [docTranslatedBlock],
};
const exportTranslatedPdfReq: import('../src/shared/contracts').ExportTranslatedPdfRequest = {
  paperTitle: 'Test Paper', mode: 'bilingual-side-by-side', pages: [{ page: 1, widthPt: 600, heightPt: 800, imageDataUrl: 'data:image/png;base64,AA==', blocks: [docTranslatedBlock] }],
};
const exportTranslatedPdfRes: import('../src/shared/contracts').ExportTranslatedPdfResult = { exported: true, pageCount: 1 };
const agentTranslatePageInput: import('../src/shared/contracts').AgentTranslatePageInput = {
  paperTitle: 'Test Paper', page: 1, targetLang: 'zh',
  blocks: [{ blockId: 'p1-b1', kind: 'paragraph', column: 'left', rect: { x: 0.08, y: 0.2, width: 0.38, height: 0.06 }, fontSizeRatio: 0.013, lineCount: 2, text: 'Abstract text' }],
};
const agentTranslatePageRes: import('../src/shared/contracts').DocTranslatedBlock[] = [docTranslatedBlock];
const aiRequest: import('../src/shared/contracts').AiAssistantRequest = {
  paperId: 'paper-1', sha256: 'a'.repeat(64), paperTitle: 'Test Paper', kind: 'overview', pages: [{ page: 1, text: 'Abstract text' }],
};
const aiResult: import('../src/shared/contracts').AiAssistantResult = {
  kind: 'overview', answer: '要点 [p.1]', citedPages: [1], model: 'deepseek-chat', cached: false, durationMs: 220, pagesUsed: 1,
};
const agentSessionSummary: import('../src/shared/contracts').AgentSessionSummary = {
  id: 'session-1', title: '科研对话', scope: { kind: 'library' }, createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z', messageCount: 2,
};
const agentSessions = [agentSessionSummary];
const agentSessionDetail: import('../src/shared/contracts').AgentSessionDetail = { ...agentSessionSummary, messages: [] };
const agentSendReq: import('../src/shared/contracts').AgentSendRequest = { scope: { kind: 'library' }, message: '总结专题论文' };
const agentSendRes = { runId: 'run-1', sessionId: 'session-1' };
const agentDecision: import('../src/shared/contracts').AgentApprovalDecision = { runId: 'run-1', approvalId: 'app-1', approved: true };
const agentSettingsObj: import('../src/shared/contracts').AgentSettings = {
  baseUrl: 'https://api.deepseek.com/v1', protocol: 'openai-chat', model: 'deepseek-chat', availableModels: ['deepseek-chat', 'deepseek-reasoner'], reasoningEffort: 'auto', configured: true, apiKeySet: true,
  inheritedFromTranslation: false, temperature: 0.2, maxToolRounds: 8, writePolicy: 'ask', workspaceDir: 'D:/QiduWorkspace', protectLibrary: true, commandTimeoutSec: 60, allowOnlineSearch: true, contextWindowTokens: 128000, autoCompactThreshold: 0.75, researchProfile: '', secureStorageAvailable: true,
};
const storageInfoObj: import('../src/shared/contracts').QiduStorageInfo = {
  pointerDir: 'C:/Users/demo/AppData/Roaming/qidu', activeDataDir: 'D:/QiduData', configuredDataDir: 'D:/QiduData', isSystemDrive: false, restartRequired: false,
};
const selectDataStorageRes = { info: storageInfoObj, copiedEntries: 3 };
const agentSettingsPatch: import('../src/shared/contracts').AgentSettingsPatch = { protocol: 'openai-responses', model: 'deepseek-reasoner', availableModels: ['deepseek-chat', 'deepseek-reasoner'], reasoningEffort: 'high', temperature: 0.1, allowOnlineSearch: false, contextWindowTokens: 64000, autoCompactThreshold: 0.85 };
const agentCompactRes: import('../src/shared/contracts').AgentCompactResult = {
  sessionId: 'session-1',
  compacted: true,
  message: '已压缩 4 条早期消息',
  compaction: { summary: '压缩摘要', compactedThroughSeq: 4, compactedMessageCount: 4, updatedAt: '2026-11-25T00:00:00.000Z', model: 'deepseek-chat' },
  contextUsage: { estimatedTokens: 1200, maxTokens: 128000, ratio: 0.009, systemTokens: 600, summaryTokens: 200, historyTokens: 400, activeMessagesCount: 4, compactedMessagesCount: 4, totalMessagesCount: 8, autoCompactThreshold: 0.75 },
};
const agentFetchInput: import('../src/shared/contracts').AgentFetchModelsInput = { baseUrl: 'https://api.deepseek.com/v1' };
const agentModels: import('../src/shared/contracts').AgentModelOption[] = [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }];
const agentTestRes: import('../src/shared/contracts').AgentConnectionTestResult = { ok: true, model: 'deepseek-chat', durationMs: 180, message: 'ok' };
const agentMemoryInput: import('../src/shared/contracts').AgentMemoryInput = { title: '核心假设', category: 'finding', content: '统一 5 折交叉验证', pinned: true };
const agentMemoryEntry: import('../src/shared/contracts').AgentMemoryEntry = { id: 'mem-1', title: '核心假设', category: 'finding', content: '统一 5 折交叉验证', pinned: true, source: 'user', createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z' };
const agentMemories = [agentMemoryEntry];
const agentCustomSkillInput: import('../src/shared/contracts').AgentCustomSkillInput = { label: '公式核验', description: '核对公式符号', shortPrompt: '核查公式', instructions: '按符号表与假设核查', enabled: true };
const agentCustomSkill: import('../src/shared/contracts').AgentCustomSkill = { id: 'skill-1', label: '公式核验', description: '核对公式符号', shortPrompt: '核查公式', instructions: '按符号表与假设核查', enabled: true, createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z' };
const agentCustomSkills = [agentCustomSkill];
const agentMatrixColumn: import('../src/shared/contracts').AgentMatrixColumn = { id: 'method', label: '核心方法', promptHint: '提炼算法架构' };
const agentMatrixColumns = [agentMatrixColumn];
const agentMatrixCellInput: import('../src/shared/contracts').AgentMatrixCellInput = { scopeKey: 'library', paperId: 'paper-1', columnId: 'method', value: 'PINN 约束求解 [p.3]', pages: [3] };
const agentMatrixCell: import('../src/shared/contracts').AgentMatrixCell = { paperId: 'paper-1', columnId: 'method', value: 'PINN 约束求解 [p.3]', pages: [3], source: 'agent', updatedAt: '2026-11-25T00:00:00.000Z' };
const agentMatrixCells = [agentMatrixCell];
const agentMatrixData: import('../src/shared/contracts').AgentMatrixData = { scopeKey: 'library', columns: agentMatrixColumns, cells: agentMatrixCells };
const agentUndoRes: import('../src/shared/contracts').AgentUndoResult = { undoId: 'undo-1234', undone: true, summary: '已撤销', mutatedLibrary: true };
const watchFolderSettingsObj: import('../src/shared/contracts').WatchFolderSettings = { enabled: false, folderPath: '', collectionId: null, autoImportedCount: 0, lastImportedAt: null, lastError: null };
const watchFolderPatch: import('../src/shared/contracts').WatchFolderPatch = { enabled: true, folderPath: 'D:/Papers', collectionId: 'collection-1' };
const ranking: JournalRankingResult = { state: 'not-queried', ranking: null, message: '未查询' };
const citationGraphRes: import('../src/shared/contracts').CitationGraphResult = {
  paperId: 'paper-1', seedOpenAlexId: 'W123', seedTitle: 'Test Paper', seedDoi: '10.1000/test',
  seedCitedByCount: 12, seedReferenceCount: 20, references: [], citedBy: [], fetchedAt: '2026-11-25T00:00:00.000Z', cached: false,
};
const search: AcademicSearchRequest = { engine: 'arxiv', query: 'attention' };
const browserState: EmbeddedBrowserState = { open: false, engine: null, url: '', title: '', loading: false, canGoBack: false, canGoForward: false, error: null, downloads: [] };
const browserBounds = { x: 200, y: 240, width: 800, height: 400 };
const academicQuery: AcademicSearchQuery = { query: 'fracturing', page: 2 };
const academicPage: AcademicSearchPage = { query: 'fracturing', page: 2, pageSize: 20, total: 0, items: [] };
const reference: SavedReference = { id: 'reference-1', savedAt: '2026-11-16T00:00:00.000Z', result: { id: '10.1000/test', source: 'crossref', metadata: { title: 'Title', authors: '', year: null, venue: '', doi: '10.1000/test' }, abstract: '', url: 'https://doi.org/10.1000/test', retrievedAt: '2026-11-16T00:00:00.000Z' } };
const references: SavedReference[] = [reference];
const pdfImport: SearchPdfImportResult = { paperId: 'paper-1', duplicate: false };
const dropped: File[] = [];
const selectedIds = ['paper-1'];
const lookupQuery = { doi: '10.1000/test', titleConfirmed: true };
const providerOptions = { provider: 'crossref' as const, online: false };
const providerLookup = { ...lookup, provider: 'crossref' as const, cache: 'fresh' as const, online: false };
const citationOptions = { style: 'apa' as const, locale: 'en-US' as const };
const citationPreview = { text: 'References', entryIds: [['paper-1']], warnings: [] };
const note: Note = {
  id: 'note-1', paperId: 'paper-1', text: '论文笔记', createdAt: '2026-11-13', updatedAt: '2026-11-13',
};
const topicNote: TopicNote = {
  id: 'topic-note-1', collectionId: collection.id, title: '综述提纲', text: '研究问题',
  createdAt: '2026-11-13', updatedAt: '2026-11-13',
};
const annotationInput: AnnotationInput = {
  paperId: 'paper-1', page: 3, kind: 'comment', quote: 'Evidence', comment: '待复核', color: 'green',
  rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }],
};
const annotation: Annotation = {
  ...annotationInput, id: 'annotation-1', sha256: 'a'.repeat(64), createdAt: '2026-11-13',
};
const annotationBatch = [annotation];
const batchInput = { paperId: annotation.paperId, sha256: annotation.sha256, selections: [{ page: annotationInput.page, kind: annotationInput.kind, quote: annotationInput.quote, comment: annotationInput.comment, color: annotationInput.color, rects: annotationInput.rects }] };
const annotationPatch = { kind: annotation.kind, color: annotation.color, comment: '修订评论' };
const patch: PaperPatch = { title: 'Updated paper', tags: ['中文', 'reader'], collectionId: collection.id };
const pages: TextPage[] = [{ page: 1, text: '跨页检索 Evidence' }, { page: 2, text: 'Text index' }];
const hits: TextSearchHit[] = [{ paperId: 'paper-1', page: 3, snippet: 'Evidence for the hypothesis' }];

test('desktop adapter forwards import options and selected export ids without alteration', async () => {
  const bridge = new FakeBridge(); const api = createDesktopAPI(bridge);
  const options: ImportOptions = { online: true, collectionId: collection.id };
  await api.importPdfs(options); assert.strictEqual(bridge.calls[0].args[0], options);
  await api.exportLibrary('ris', selectedIds); assert.strictEqual(bridge.calls[1].args[1], selectedIds);
});
type BridgeCall = { method: keyof QiduAPI; args: unknown[] };

/** Every method uses instance state, so an unbound forwarding call fails. */
class FakeBridge implements QiduAPI {
  rankingListener: ((ranking: JournalRanking) => void) | null = null;
  unsubscribeRanking = () => { this.rankingListener = null; };
  onJournalRankingUpdated(listener: (ranking: JournalRanking) => void): () => void {
    this.calls.push({ method: 'onJournalRankingUpdated', args: [listener] });
    this.rankingListener = listener; return this.unsubscribeRanking;
  }
  agentListener: ((event: import('../src/shared/contracts').AgentStreamEvent) => void) | null = null;
  unsubscribeAgent = () => { this.agentListener = null; };
  onAgentEvent(listener: (event: import('../src/shared/contracts').AgentStreamEvent) => void): () => void {
    this.calls.push({ method: 'onAgentEvent', args: [listener] });
    this.agentListener = listener; return this.unsubscribeAgent;
  }
  watchFolderListener: ((event: import('../src/shared/contracts').WatchFolderEvent) => void) | null = null;
  unsubscribeWatchFolder = () => { this.watchFolderListener = null; };
  onWatchFolderEvent(listener: (event: import('../src/shared/contracts').WatchFolderEvent) => void): () => void {
    this.calls.push({ method: 'onWatchFolderEvent', args: [listener] });
    this.watchFolderListener = listener; return this.unsubscribeWatchFolder;
  }
  readonly calls: BridgeCall[] = [];
  failure: Error | null = null;
  lastPromise: Promise<unknown> | null = null;
  cancelled = false;
  browserListener: ((state: EmbeddedBrowserState) => void) | null = null;
  readonly unsubscribeBrowser = () => { this.browserListener = null; };
  onEmbeddedBrowserState(listener: (state: EmbeddedBrowserState) => void): () => void {
    this.calls.push({ method: 'onEmbeddedBrowserState', args: [listener] });
    this.browserListener = listener;
    return this.unsubscribeBrowser;
  }
  embeddedBrowserOpen(request: AcademicSearchRequest): Promise<EmbeddedBrowserState> { return this.result('embeddedBrowserOpen', [request], browserState); }
  embeddedBrowserNavigate(url: string): Promise<EmbeddedBrowserState> { return this.result('embeddedBrowserNavigate', [url], browserState); }
  embeddedBrowserBack(): Promise<EmbeddedBrowserState> { return this.result('embeddedBrowserBack', [], browserState); }
  embeddedBrowserForward(): Promise<EmbeddedBrowserState> { return this.result('embeddedBrowserForward', [], browserState); }
  embeddedBrowserReload(): Promise<EmbeddedBrowserState> { return this.result('embeddedBrowserReload', [], browserState); }
  embeddedBrowserClose(): Promise<EmbeddedBrowserState> { return this.result('embeddedBrowserClose', [], browserState); }
  embeddedBrowserState(): Promise<EmbeddedBrowserState> { return this.result('embeddedBrowserState', [], browserState); }
  embeddedBrowserSetBounds(bounds: { x: number; y: number; width: number; height: number } | null): Promise<void> { return this.result('embeddedBrowserSetBounds', [bounds], undefined); }
  embeddedBrowserDownloadPdf(url: string, saveAs?: boolean): Promise<void> { return this.result('embeddedBrowserDownloadPdf', [url, saveAs], undefined); }
  embeddedBrowserImportDownload(id: string, options?: ImportOptions): Promise<ImportReport> { return this.result('embeddedBrowserImportDownload', [id, options], importReport); }

  private result<T>(method: keyof QiduAPI, args: unknown[], value: T): Promise<T> {
    this.calls.push({ method, args });
    const promise = this.failure === null ? Promise.resolve(value) : Promise.reject<T>(this.failure);
    this.lastPromise = promise;
    return promise;
  }

  snapshot(): Promise<LibrarySnapshot> { return this.result('snapshot', [], snapshot); }
  importPdfs(options?: ImportOptions): Promise<ImportReport | null> {
    return this.result('importPdfs', options === undefined ? [] : [options], this.cancelled ? null : importReport);
  }
  importDroppedPdfs(files: File[], options?: ImportOptions): Promise<ImportReport> { return this.result('importDroppedPdfs', [files, options], importReport); }
  importProgress(): Promise<ImportProgress | null> { return this.result('importProgress', [], null); }
  cancelImport(batchId: string): Promise<void> { return this.result('cancelImport', [batchId], undefined); }
  openAcademicSearch(request: AcademicSearchRequest): Promise<void> { return this.result('openAcademicSearch', [request], undefined); }
  searchAcademic(request: AcademicSearchQuery): Promise<AcademicSearchPage> { return this.result('searchAcademic', [request], academicPage); }
  savedReferences(): Promise<SavedReference[]> { return this.result('savedReferences', [], references); }
  saveSearchResult(resultId: string, expectedRetrievedAt: string): Promise<SavedReference> { return this.result('saveSearchResult', [resultId, expectedRetrievedAt], reference); }
  removeSavedReference(referenceId: string): Promise<void> { return this.result('removeSavedReference', [referenceId], undefined); }
  openSearchResult(resultId: string, expectedRetrievedAt: string): Promise<void> { return this.result('openSearchResult', [resultId, expectedRetrievedAt], undefined); }
  importSearchResultPdf(resultId: string, expectedRetrievedAt: string): Promise<SearchPdfImportResult | null> { return this.result('importSearchResultPdf', [resultId, expectedRetrievedAt], this.cancelled ? null : pdfImport); }
  applySearchResult(paperId: string, resultId: string, expectedUpdatedAt: string, expectedRetrievedAt: string): Promise<void> { return this.result('applySearchResult', [paperId, resultId, expectedUpdatedAt, expectedRetrievedAt], undefined); }
  researchSettings(): Promise<ResearchSettings> { return this.result('researchSettings', [], settings); }
  setEasyScholarKey(key: string): Promise<ResearchSettings> { return this.result('setEasyScholarKey', [key], settings); }
  journalRanking(id: string, refresh?: boolean): Promise<JournalRankingResult> { return this.result('journalRanking', [id, refresh], ranking); }
  openResearchResource(resource: ResearchResource, id?: string): Promise<void> { return this.result('openResearchResource', [resource, id], undefined); }
  citationGraph(paperId: string, refresh?: boolean): Promise<import('../src/shared/contracts').CitationGraphResult> { return this.result('citationGraph', refresh === undefined ? [paperId] : [paperId, refresh], citationGraphRes); }
  saveCitationNode(openAlexId: string): Promise<SavedReference> { return this.result('saveCitationNode', [openAlexId], reference); }
  openExternalUrl(url: string): Promise<void> { return this.result('openExternalUrl', [url], undefined); }
  translationSettings(): Promise<import('../src/shared/contracts').TranslationSettings> { return this.result('translationSettings', [], translationSettings); }
  updateTranslationSettings(patch: import('../src/shared/contracts').TranslationSettingsPatch): Promise<import('../src/shared/contracts').TranslationSettings> { return this.result('updateTranslationSettings', [patch], translationSettings); }
  clearTranslationCache(): Promise<number> { return this.result('clearTranslationCache', [], 2); }
  translateText(request: import('../src/shared/contracts').TranslationRequest): Promise<import('../src/shared/contracts').TranslationResult> { return this.result('translateText', [request], translationResult); }
  getDocTranslation(sha256: string, provider?: import('../src/shared/contracts').TranslationProviderId, targetLang?: import('../src/shared/contracts').TranslationTargetLang): Promise<import('../src/shared/contracts').DocTranslationRecord | null> { return this.result('getDocTranslation', provider === undefined && targetLang === undefined ? [sha256] : targetLang === undefined ? [sha256, provider] : [sha256, provider, targetLang], docTranslationRecord); }
  saveDocTranslationPage(input: import('../src/shared/contracts').SaveDocTranslationPageInput): Promise<void> { return this.result('saveDocTranslationPage', [input], undefined); }
  clearDocTranslation(sha256: string): Promise<number> { return this.result('clearDocTranslation', [sha256], 1); }
  exportTranslatedPdf(request: import('../src/shared/contracts').ExportTranslatedPdfRequest): Promise<import('../src/shared/contracts').ExportTranslatedPdfResult> { return this.result('exportTranslatedPdf', [request], exportTranslatedPdfRes); }
  agentTranslateDocPage(input: import('../src/shared/contracts').AgentTranslatePageInput): Promise<import('../src/shared/contracts').DocTranslatedBlock[]> { return this.result('agentTranslateDocPage', [input], agentTranslatePageRes); }
  revealPaperPdf(paperId: string): Promise<void> { return this.result('revealPaperPdf', [paperId], undefined); }
  setWindowTheme(theme: 'light' | 'dark'): Promise<void> { return this.result('setWindowTheme', [theme], undefined); }
  aiAssistantQuery(request: import('../src/shared/contracts').AiAssistantRequest): Promise<import('../src/shared/contracts').AiAssistantResult> { return this.result('aiAssistantQuery', [request], aiResult); }
  agentListSessions(): Promise<import('../src/shared/contracts').AgentSessionSummary[]> { return this.result('agentListSessions', [], agentSessions); }
  agentGetSession(sessionId: string): Promise<import('../src/shared/contracts').AgentSessionDetail | null> { return this.result('agentGetSession', [sessionId], agentSessionDetail); }
  agentDeleteSession(sessionId: string): Promise<void> { return this.result('agentDeleteSession', [sessionId], undefined); }
  agentCompactSession(sessionId: string): Promise<import('../src/shared/contracts').AgentCompactResult> { return this.result('agentCompactSession', [sessionId], agentCompactRes); }
  agentSendMessage(request: import('../src/shared/contracts').AgentSendRequest): Promise<{ runId: string; sessionId: string }> { return this.result('agentSendMessage', [request], agentSendRes); }
  agentResolveApproval(decision: import('../src/shared/contracts').AgentApprovalDecision): Promise<void> { return this.result('agentResolveApproval', [decision], undefined); }
  agentAbortRun(runId: string): Promise<void> { return this.result('agentAbortRun', [runId], undefined); }
  agentSettings(): Promise<import('../src/shared/contracts').AgentSettings> { return this.result('agentSettings', [], agentSettingsObj); }
  updateAgentSettings(patch: import('../src/shared/contracts').AgentSettingsPatch): Promise<import('../src/shared/contracts').AgentSettings> { return this.result('updateAgentSettings', [patch], agentSettingsObj); }
  agentFetchModels(input?: import('../src/shared/contracts').AgentFetchModelsInput): Promise<import('../src/shared/contracts').AgentModelOption[]> { return this.result('agentFetchModels', input === undefined ? [] : [input], agentModels); }
  agentTestConnection(input?: import('../src/shared/contracts').AgentFetchModelsInput): Promise<import('../src/shared/contracts').AgentConnectionTestResult> { return this.result('agentTestConnection', input === undefined ? [] : [input], agentTestRes); }
  agentListMemories(): Promise<import('../src/shared/contracts').AgentMemoryEntry[]> { return this.result('agentListMemories', [], agentMemories); }
  agentSaveMemory(input: import('../src/shared/contracts').AgentMemoryInput): Promise<import('../src/shared/contracts').AgentMemoryEntry> { return this.result('agentSaveMemory', [input], agentMemoryEntry); }
  agentDeleteMemory(memoryId: string): Promise<void> { return this.result('agentDeleteMemory', [memoryId], undefined); }
  agentListCustomSkills(): Promise<import('../src/shared/contracts').AgentCustomSkill[]> { return this.result('agentListCustomSkills', [], agentCustomSkills); }
  agentSaveCustomSkill(input: import('../src/shared/contracts').AgentCustomSkillInput): Promise<import('../src/shared/contracts').AgentCustomSkill> { return this.result('agentSaveCustomSkill', [input], agentCustomSkill); }
  agentDeleteCustomSkill(skillId: string): Promise<void> { return this.result('agentDeleteCustomSkill', [skillId], undefined); }
  agentOpenSkillsDir(): Promise<string> { return this.result('agentOpenSkillsDir', [], 'D:/QiduData/skills'); }
  agentGetMatrix(scopeKey: string): Promise<import('../src/shared/contracts').AgentMatrixData> { return this.result('agentGetMatrix', [scopeKey], agentMatrixData); }
  agentSaveMatrixColumns(scopeKey: string, columns: import('../src/shared/contracts').AgentMatrixColumn[]): Promise<import('../src/shared/contracts').AgentMatrixData> { return this.result('agentSaveMatrixColumns', [scopeKey, columns], agentMatrixData); }
  agentSaveMatrixCell(input: import('../src/shared/contracts').AgentMatrixCellInput): Promise<import('../src/shared/contracts').AgentMatrixCell> { return this.result('agentSaveMatrixCell', [input], agentMatrixCell); }
  agentExtractMatrixRow(scopeKey: string, paperId: string): Promise<import('../src/shared/contracts').AgentMatrixCell[]> { return this.result('agentExtractMatrixRow', [scopeKey, paperId], agentMatrixCells); }
  agentUndoWrite(undoId: string): Promise<import('../src/shared/contracts').AgentUndoResult> { return this.result('agentUndoWrite', [undoId], agentUndoRes); }
  agentSelectWorkspaceDir(): Promise<import('../src/shared/contracts').AgentSettings | null> { return this.result('agentSelectWorkspaceDir', [], agentSettingsObj); }
  agentOpenWorkspaceArtifact(relPath: string, mode?: 'open' | 'reveal'): Promise<void> { return this.result('agentOpenWorkspaceArtifact', mode === undefined ? [relPath] : [relPath, mode], undefined); }
  storageInfo(): Promise<import('../src/shared/contracts').QiduStorageInfo> { return this.result('storageInfo', [], storageInfoObj); }
  selectDataStorageDir(): Promise<{ info: import('../src/shared/contracts').QiduStorageInfo; copiedEntries: number } | null> { return this.result('selectDataStorageDir', [], selectDataStorageRes); }
  watchFolderSettings(): Promise<import('../src/shared/contracts').WatchFolderSettings> { return this.result('watchFolderSettings', [], watchFolderSettingsObj); }
  selectWatchFolder(): Promise<string | null> { return this.result('selectWatchFolder', [], 'D:/Papers'); }
  updateWatchFolderSettings(patch: import('../src/shared/contracts').WatchFolderPatch): Promise<import('../src/shared/contracts').WatchFolderSettings> { return this.result('updateWatchFolderSettings', [patch], watchFolderSettingsObj); }
  lookupMetadata(id: string, query?: { doi?: string; title?: string }): Promise<MetadataLookup> { return this.result('lookupMetadata', [id, query], lookup); }
  lookupMetadataWithProvider(id: string, query?: import('../src/shared/contracts').MetadataQuery, options?: import('../src/shared/metadata-provider').MetadataProviderOptions): Promise<import('../src/shared/metadata-provider').MetadataProviderResult> { return this.result('lookupMetadataWithProvider', [id, query, options], providerLookup); }
  reidentifyMetadata(id: string): Promise<MetadataLookup> { return this.result('reidentifyMetadata', [id], lookup); }
  refreshMetadata(id: string, useSavedCitation?: boolean): Promise<void> { return this.result('refreshMetadata', useSavedCitation === undefined ? [id] : [id, useSavedCitation], undefined); }
  updatePapers(ids: string[], patch: PaperPatch): Promise<void> { return this.result('updatePapers', [ids, patch], undefined); }
  actOnPapers(ids: string[], action: PaperBatchAction): Promise<void> { return this.result('actOnPapers', [ids, action], undefined); }
  renameCollection(id: string, name: string): Promise<void> { return this.result('renameCollection', [id, name], undefined); }
  deleteCollection(id: string): Promise<void> { return this.result('deleteCollection', [id], undefined); }
  updatePaper(id: string, value: PaperPatch): Promise<void> {
    return this.result('updatePaper', [id, value], undefined);
  }
  trashPaper(id: string): Promise<void> { return this.result('trashPaper', [id], undefined); }
  createCollection(name: string): Promise<Collection> { return this.result('createCollection', [name], collection); }
  readPdf(id: string): Promise<Uint8Array> { return this.result('readPdf', [id], bytes); }
  savePosition(id: string, page: number, pageCount: number): Promise<void> {
    return this.result('savePosition', [id, page, pageCount], undefined);
  }
  saveNote(paperId: string, text: string, noteId?: string): Promise<Note> {
    return this.result('saveNote', [paperId, text, noteId], note);
  }
  deleteNote(id: string): Promise<void> { return this.result('deleteNote', [id], undefined); }
  addAnnotation(input: AnnotationInput): Promise<Annotation> { return this.result('addAnnotation', [input], annotation); }
  addAnnotationBatch(input: import('../src/shared/contracts').AnnotationBatchInput): Promise<Annotation[]> { return this.result('addAnnotationBatch', [input], annotationBatch); }
  updateAnnotation(id: string, patch: import('../src/shared/contracts').AnnotationPatch, expected: Annotation): Promise<Annotation> { return this.result('updateAnnotation', [id, patch, expected], annotation); }
  deleteAnnotationChecked(id: string, expected: Annotation): Promise<void> { return this.result('deleteAnnotationChecked', [id, expected], undefined); }
  deleteAnnotation(id: string): Promise<void> { return this.result('deleteAnnotation', [id], undefined); }
  exportLibrary(format: 'bibtex' | 'ris' | 'markdown', ids?: string[]): Promise<boolean> {
    return this.result('exportLibrary', ids === undefined ? [format] : [format, ids], !this.cancelled);
  }
  previewCitations(ids: string[], options: import('../src/shared/citation-styles').CitationExportOptions): Promise<import('../src/shared/citation-styles').CitationExportResult> { return this.result('previewCitations', [ids, options], citationPreview); }
  exportCitations(ids: string[], options: import('../src/shared/citation-styles').CitationExportOptions, expected: import('../src/shared/citation-styles').CitationExportResult): Promise<boolean> { return this.result('exportCitations', [ids, options, expected], !this.cancelled); }
  backup(): Promise<boolean> { return this.result('backup', [], !this.cancelled); }
  restore(): Promise<boolean> { return this.result('restore', [], !this.cancelled); }
  restorePaper(id: string): Promise<void> { return this.result('restorePaper', [id], undefined); }
  saveTopicNote(collectionId: string, title: string, text: string, noteId?: string): Promise<TopicNote> {
    return this.result('saveTopicNote', [collectionId, title, text, noteId], topicNote);
  }
  deleteTopicNote(id: string): Promise<void> { return this.result('deleteTopicNote', [id], undefined); }
  replaceTextIndex(paperId: string, sha256: string, value: TextPage[]): Promise<void> {
    return this.result('replaceTextIndex', [paperId, sha256, value], undefined);
  }
  searchFullText(query: string): Promise<TextSearchHit[]> { return this.result('searchFullText', [query], hits); }
  importLegacy(): Promise<LegacyImportReport | null> {
    return this.result('importLegacy', [], this.cancelled ? null : legacyReport);
  }
}

type ForwardingCase = { args: unknown[]; value: unknown; invoke(api: QiduAPI): Promise<unknown> };
// Adding a contract method requires adding its fake implementation and forwarding case.
const cases = {
  embeddedBrowserOpen: { args: [search], value: browserState, invoke: api => api.embeddedBrowserOpen(search) },
  embeddedBrowserNavigate: { args: ['https://arxiv.org'], value: browserState, invoke: api => api.embeddedBrowserNavigate('https://arxiv.org') },
  embeddedBrowserBack: { args: [], value: browserState, invoke: api => api.embeddedBrowserBack() },
  embeddedBrowserForward: { args: [], value: browserState, invoke: api => api.embeddedBrowserForward() },
  embeddedBrowserReload: { args: [], value: browserState, invoke: api => api.embeddedBrowserReload() },
  embeddedBrowserClose: { args: [], value: browserState, invoke: api => api.embeddedBrowserClose() },
  embeddedBrowserState: { args: [], value: browserState, invoke: api => api.embeddedBrowserState() },
  embeddedBrowserSetBounds: { args: [browserBounds], value: undefined, invoke: api => api.embeddedBrowserSetBounds(browserBounds) },
  embeddedBrowserDownloadPdf: { args: ['https://arxiv.org/pdf/1706.03762', true], value: undefined, invoke: api => api.embeddedBrowserDownloadPdf('https://arxiv.org/pdf/1706.03762', true) },
  embeddedBrowserImportDownload: { args: ['download-1', undefined], value: importReport, invoke: api => api.embeddedBrowserImportDownload('download-1') },
  snapshot: { args: [], value: snapshot, invoke: api => api.snapshot() },
  importPdfs: { args: [], value: importReport, invoke: api => api.importPdfs() },
  importDroppedPdfs: { args: [dropped, undefined], value: importReport, invoke: api => api.importDroppedPdfs(dropped) },
  importProgress: { args: [], value: null, invoke: api => api.importProgress() },
  cancelImport: { args: ['batch-1'], value: undefined, invoke: api => api.cancelImport('batch-1') },
  openAcademicSearch: { args: [search], value: undefined, invoke: api => api.openAcademicSearch(search) },
  searchAcademic: { args: [academicQuery], value: academicPage, invoke: api => api.searchAcademic(academicQuery) },
  savedReferences: { args: [], value: references, invoke: api => api.savedReferences() },
  saveSearchResult: { args: ['10.1000/test', reference.result.retrievedAt], value: reference, invoke: api => api.saveSearchResult('10.1000/test', reference.result.retrievedAt) },
  removeSavedReference: { args: ['reference-1'], value: undefined, invoke: api => api.removeSavedReference('reference-1') },
  openSearchResult: { args: ['10.1000/test', reference.result.retrievedAt], value: undefined, invoke: api => api.openSearchResult('10.1000/test', reference.result.retrievedAt) },
  importSearchResultPdf: { args: ['10.1000/test', reference.result.retrievedAt], value: pdfImport, invoke: api => api.importSearchResultPdf('10.1000/test', reference.result.retrievedAt) },
  applySearchResult: { args: ['paper-1', '10.1000/test', 'time', reference.result.retrievedAt], value: undefined, invoke: api => api.applySearchResult('paper-1', '10.1000/test', 'time', reference.result.retrievedAt) },
  researchSettings: { args: [], value: settings, invoke: api => api.researchSettings() },
  setEasyScholarKey: { args: ['key'], value: settings, invoke: api => api.setEasyScholarKey('key') },
  journalRanking: { args: ['paper-1', true], value: ranking, invoke: api => api.journalRanking('paper-1', true) },
  openResearchResource: { args: ['letpub', 'paper-1'], value: undefined, invoke: api => api.openResearchResource('letpub', 'paper-1') },
  citationGraph: { args: ['paper-1', true], value: citationGraphRes, invoke: api => api.citationGraph('paper-1', true) },
  saveCitationNode: { args: ['W12345'], value: reference, invoke: api => api.saveCitationNode('W12345') },
  openExternalUrl: { args: ['https://doi.org/10.1016/j.ress.2025.111309'], value: undefined, invoke: api => api.openExternalUrl('https://doi.org/10.1016/j.ress.2025.111309') },
  translationSettings: { args: [], value: translationSettings, invoke: api => api.translationSettings() },
  updateTranslationSettings: { args: [translationPatch], value: translationSettings, invoke: api => api.updateTranslationSettings(translationPatch) },
  clearTranslationCache: { args: [], value: 2, invoke: api => api.clearTranslationCache() },
  translateText: { args: [translationRequest], value: translationResult, invoke: api => api.translateText(translationRequest) },
  getDocTranslation: { args: ['a'.repeat(64), 'microsoft', 'zh'], value: docTranslationRecord, invoke: api => api.getDocTranslation('a'.repeat(64), 'microsoft', 'zh') },
  saveDocTranslationPage: { args: [saveDocPageInput], value: undefined, invoke: api => api.saveDocTranslationPage(saveDocPageInput) },
  clearDocTranslation: { args: ['a'.repeat(64)], value: 1, invoke: api => api.clearDocTranslation('a'.repeat(64)) },
  exportTranslatedPdf: { args: [exportTranslatedPdfReq], value: exportTranslatedPdfRes, invoke: api => api.exportTranslatedPdf(exportTranslatedPdfReq) },
  agentTranslateDocPage: { args: [agentTranslatePageInput], value: agentTranslatePageRes, invoke: api => api.agentTranslateDocPage(agentTranslatePageInput) },
  revealPaperPdf: { args: ['paper-1'], value: undefined, invoke: api => api.revealPaperPdf('paper-1') },
  setWindowTheme: { args: ['dark'], value: undefined, invoke: api => api.setWindowTheme('dark') },
  aiAssistantQuery: { args: [aiRequest], value: aiResult, invoke: api => api.aiAssistantQuery(aiRequest) },
  agentListSessions: { args: [], value: agentSessions, invoke: api => api.agentListSessions() },
  agentGetSession: { args: ['session-1'], value: agentSessionDetail, invoke: api => api.agentGetSession('session-1') },
  agentDeleteSession: { args: ['session-1'], value: undefined, invoke: api => api.agentDeleteSession('session-1') },
  agentCompactSession: { args: ['session-1'], value: agentCompactRes, invoke: api => api.agentCompactSession('session-1') },
  agentSendMessage: { args: [agentSendReq], value: agentSendRes, invoke: api => api.agentSendMessage(agentSendReq) },
  agentResolveApproval: { args: [agentDecision], value: undefined, invoke: api => api.agentResolveApproval(agentDecision) },
  agentAbortRun: { args: ['run-1'], value: undefined, invoke: api => api.agentAbortRun('run-1') },
  agentSettings: { args: [], value: agentSettingsObj, invoke: api => api.agentSettings() },
  updateAgentSettings: { args: [agentSettingsPatch], value: agentSettingsObj, invoke: api => api.updateAgentSettings(agentSettingsPatch) },
  agentFetchModels: { args: [agentFetchInput], value: agentModels, invoke: api => api.agentFetchModels(agentFetchInput) },
  agentTestConnection: { args: [agentFetchInput], value: agentTestRes, invoke: api => api.agentTestConnection(agentFetchInput) },
  agentListMemories: { args: [], value: agentMemories, invoke: api => api.agentListMemories() },
  agentSaveMemory: { args: [agentMemoryInput], value: agentMemoryEntry, invoke: api => api.agentSaveMemory(agentMemoryInput) },
  agentDeleteMemory: { args: ['mem-1'], value: undefined, invoke: api => api.agentDeleteMemory('mem-1') },
  agentListCustomSkills: { args: [], value: agentCustomSkills, invoke: api => api.agentListCustomSkills() },
  agentSaveCustomSkill: { args: [agentCustomSkillInput], value: agentCustomSkill, invoke: api => api.agentSaveCustomSkill(agentCustomSkillInput) },
  agentDeleteCustomSkill: { args: ['skill-1'], value: undefined, invoke: api => api.agentDeleteCustomSkill('skill-1') },
  agentOpenSkillsDir: { args: [], value: 'D:/QiduData/skills', invoke: api => api.agentOpenSkillsDir() },
  agentGetMatrix: { args: ['library'], value: agentMatrixData, invoke: api => api.agentGetMatrix('library') },
  agentSaveMatrixColumns: { args: ['library', agentMatrixColumns], value: agentMatrixData, invoke: api => api.agentSaveMatrixColumns('library', agentMatrixColumns) },
  agentSaveMatrixCell: { args: [agentMatrixCellInput], value: agentMatrixCell, invoke: api => api.agentSaveMatrixCell(agentMatrixCellInput) },
  agentExtractMatrixRow: { args: ['library', 'paper-1'], value: agentMatrixCells, invoke: api => api.agentExtractMatrixRow('library', 'paper-1') },
  agentUndoWrite: { args: ['undo-1234'], value: agentUndoRes, invoke: api => api.agentUndoWrite('undo-1234') },
  agentSelectWorkspaceDir: { args: [], value: agentSettingsObj, invoke: api => api.agentSelectWorkspaceDir() },
  agentOpenWorkspaceArtifact: { args: ['plot.png', 'open'], value: undefined, invoke: api => api.agentOpenWorkspaceArtifact('plot.png', 'open') },
  storageInfo: { args: [], value: storageInfoObj, invoke: api => api.storageInfo() },
  selectDataStorageDir: { args: [], value: selectDataStorageRes, invoke: api => api.selectDataStorageDir() },
  watchFolderSettings: { args: [], value: watchFolderSettingsObj, invoke: api => api.watchFolderSettings() },
  selectWatchFolder: { args: [], value: 'D:/Papers', invoke: api => api.selectWatchFolder() },
  updateWatchFolderSettings: { args: [watchFolderPatch], value: watchFolderSettingsObj, invoke: api => api.updateWatchFolderSettings(watchFolderPatch) },
  lookupMetadata: { args: ['paper-1', lookupQuery], value: lookup, invoke: api => api.lookupMetadata('paper-1', lookupQuery) },
  lookupMetadataWithProvider: { args: ['paper-1', lookupQuery, providerOptions], value: providerLookup, invoke: api => api.lookupMetadataWithProvider('paper-1', lookupQuery, providerOptions) },
  reidentifyMetadata: { args: ['paper-1'], value: lookup, invoke: api => api.reidentifyMetadata('paper-1') },
  refreshMetadata: { args: ['paper-1'], value: undefined, invoke: api => api.refreshMetadata('paper-1') },
  updatePapers: { args: [selectedIds, patch], value: undefined, invoke: api => api.updatePapers(selectedIds, patch) },
  actOnPapers: { args: [selectedIds, 'trash'], value: undefined, invoke: api => api.actOnPapers(selectedIds, 'trash') },
  renameCollection: { args: ['collection-1', 'New topic'], value: undefined, invoke: api => api.renameCollection('collection-1', 'New topic') },
  deleteCollection: { args: ['collection-1'], value: undefined, invoke: api => api.deleteCollection('collection-1') },
  updatePaper: { args: ['paper-1', patch], value: undefined, invoke: api => api.updatePaper('paper-1', patch) },
  trashPaper: { args: ['paper-1'], value: undefined, invoke: api => api.trashPaper('paper-1') },
  createCollection: { args: ['专题研究'], value: collection, invoke: api => api.createCollection('专题研究') },
  readPdf: { args: ['paper-1'], value: bytes, invoke: api => api.readPdf('paper-1') },
  savePosition: { args: ['paper-1', 3, 12], value: undefined, invoke: api => api.savePosition('paper-1', 3, 12) },
  saveNote: { args: ['paper-1', '论文笔记', 'note-1'], value: note, invoke: api => api.saveNote('paper-1', '论文笔记', 'note-1') },
  deleteNote: { args: ['note-1'], value: undefined, invoke: api => api.deleteNote('note-1') },
  addAnnotation: { args: [annotationInput], value: annotation, invoke: api => api.addAnnotation(annotationInput) },
  addAnnotationBatch: { args: [batchInput], value: annotationBatch, invoke: api => api.addAnnotationBatch(batchInput) },
  updateAnnotation: { args: ['annotation-1', annotationPatch, annotation], value: annotation, invoke: api => api.updateAnnotation('annotation-1', annotationPatch, annotation) },
  deleteAnnotationChecked: { args: ['annotation-1', annotation], value: undefined, invoke: api => api.deleteAnnotationChecked('annotation-1', annotation) },
  deleteAnnotation: { args: ['annotation-1'], value: undefined, invoke: api => api.deleteAnnotation('annotation-1') },
  exportLibrary: { args: ['bibtex'], value: true, invoke: api => api.exportLibrary('bibtex') },
  previewCitations: { args: [selectedIds, citationOptions], value: citationPreview, invoke: api => api.previewCitations(selectedIds, citationOptions) },
  exportCitations: { args: [selectedIds, citationOptions, citationPreview], value: true, invoke: api => api.exportCitations(selectedIds, citationOptions, citationPreview) },
  backup: { args: [], value: true, invoke: api => api.backup() },
  restore: { args: [], value: true, invoke: api => api.restore() },
  restorePaper: { args: ['paper-1'], value: undefined, invoke: api => api.restorePaper('paper-1') },
  saveTopicNote: {
    args: ['collection-1', '综述提纲', '研究问题', 'topic-note-1'], value: topicNote,
    invoke: api => api.saveTopicNote('collection-1', '综述提纲', '研究问题', 'topic-note-1'),
  },
  deleteTopicNote: { args: ['topic-note-1'], value: undefined, invoke: api => api.deleteTopicNote('topic-note-1') },
  replaceTextIndex: {
    args: ['paper-1', annotation.sha256, pages], value: undefined,
    invoke: api => api.replaceTextIndex('paper-1', annotation.sha256, pages),
  },
  searchFullText: { args: ['中文 Evidence'], value: hits, invoke: api => api.searchFullText('中文 Evidence') },
  importLegacy: { args: [], value: legacyReport, invoke: api => api.importLegacy() },
} satisfies Record<Exclude<keyof QiduAPI, 'onEmbeddedBrowserState' | 'onJournalRankingUpdated' | 'onAgentEvent' | 'onWatchFolderEvent'>, ForwardingCase>;

function assertSingleCall(bridge: FakeBridge, method: string, expectedArgs: unknown[]): void {
  assert.equal(bridge.calls.length, 1);
  const call = bridge.calls[0];
  assert.equal(call.method, method);
  assert.equal(call.args.length, expectedArgs.length);
  expectedArgs.forEach((argument, index) => assert.strictEqual(call.args[index], argument));
}

for (const [method, entry] of Object.entries(cases)) {
  test(`desktop adapter forwards ${method} arguments, Promise and result unchanged`, async () => {
    const bridge = new FakeBridge();
    const promise = entry.invoke(createDesktopAPI(bridge));
    assert.strictEqual(promise, bridge.lastPromise);
    assert.strictEqual(await promise, entry.value);
    assertSingleCall(bridge, method, entry.args);
  });

  test(`desktop adapter forwards ${method} rejection unchanged`, async () => {
    const bridge = new FakeBridge();
    const failure = new Error(`${method}: bridge rejected`);
    bridge.failure = failure;
    const promise = entry.invoke(createDesktopAPI(bridge));
    assert.strictEqual(promise, bridge.lastPromise);
    await assert.rejects(promise, (reason: unknown) => reason === failure);
    assertSingleCall(bridge, method, entry.args);
  });
}

test('desktop adapter forwards browser subscription and cleanup without changing the receiver', () => {
  const bridge = new FakeBridge(), api = createDesktopAPI(bridge);
  let observed: EmbeddedBrowserState | null = null;
  const listener = (state: EmbeddedBrowserState) => { observed = state; };
  const { onEmbeddedBrowserState } = api;
  const unsubscribe = onEmbeddedBrowserState(listener);
  assert.strictEqual(unsubscribe, bridge.unsubscribeBrowser);
  assertSingleCall(bridge, 'onEmbeddedBrowserState', [listener]);
  bridge.browserListener?.(browserState);
  assert.strictEqual(observed, browserState);
  unsubscribe(); assert.equal(bridge.browserListener, null);
});

test('desktop adapter exposes only the contract methods, not bridge instance details', () => {
  const bridge = new FakeBridge();
  const api = createDesktopAPI(bridge);
  assert.notStrictEqual(api, bridge);
  assert.deepEqual(Object.keys(api).sort(), [...Object.keys(cases), 'onEmbeddedBrowserState', 'onJournalRankingUpdated', 'onAgentEvent', 'onWatchFolderEvent'].sort());
});

test('desktop adapter forwards background journal updates and removes the listener', () => {
  const bridge = new FakeBridge(), api = createDesktopAPI(bridge);
  const value: JournalRanking = { venue: 'Journal', source: 'easyscholar', sourceUrl: '', retrievedAt: '', metrics: [], identity: 'name-query-unverified', warnings: [] };
  let observed: JournalRanking | null = null;
  const listener = (next: JournalRanking) => { observed = next; };
  const unsubscribe = api.onJournalRankingUpdated(listener);
  assertSingleCall(bridge, 'onJournalRankingUpdated', [listener]);
  bridge.rankingListener?.(value); assert.equal(observed, value);
  assert.equal(unsubscribe, bridge.unsubscribeRanking); unsubscribe(); assert.equal(bridge.rankingListener, null);
});

test('desktop adapter retains bridge receiver for detached methods and foreign callers', async () => {
  const bridge = new FakeBridge();
  const foreignBridge = new FakeBridge();
  const { saveNote } = createDesktopAPI(bridge);
  assert.strictEqual(await saveNote('paper-1', '论文笔记'), note);
  assert.strictEqual(await saveNote.call(foreignBridge, 'paper-1', '修改笔记', 'note-1'), note);
  assert.deepEqual(bridge.calls, [
    { method: 'saveNote', args: ['paper-1', '论文笔记', undefined] },
    { method: 'saveNote', args: ['paper-1', '修改笔记', 'note-1'] },
  ]);
  assert.deepEqual(foreignBridge.calls, []);
});
test('desktop adapter forwards explicit saved-citation updates without changing ordinary retries', async () => {
  const bridge = new FakeBridge(); const api = createDesktopAPI(bridge);
  await api.refreshMetadata('paper-1', true); await api.refreshMetadata('paper-1');
  assert.deepEqual(bridge.calls, [{ method: 'refreshMetadata', args: ['paper-1', true] }, { method: 'refreshMetadata', args: ['paper-1'] }]);
});

test('desktop adapter preserves omitted note IDs', async () => {
  const bridge = new FakeBridge();
  const api = createDesktopAPI(bridge);
  await api.saveNote('paper-1', '新笔记');
  await api.saveTopicNote('collection-1', '新专题', '草稿');
  assert.deepEqual(bridge.calls, [
    { method: 'saveNote', args: ['paper-1', '新笔记', undefined] },
    { method: 'saveTopicNote', args: ['collection-1', '新专题', '草稿', undefined] },
  ]);
});

test('desktop adapter preserves dialog cancellation null and false results', async () => {
  const bridge = new FakeBridge();
  bridge.cancelled = true;
  const api = createDesktopAPI(bridge);
  assert.strictEqual(await api.importPdfs(), null);
  assert.strictEqual(await api.importLegacy(), null);
  assert.strictEqual(await api.exportLibrary('markdown'), false);
  assert.strictEqual(await api.backup(), false);
  assert.strictEqual(await api.restore(), false);
});

test('desktop adapter forwards every export format unchanged', async () => {
  const bridge = new FakeBridge();
  const api = createDesktopAPI(bridge);
  for (const format of ['bibtex', 'ris', 'markdown'] as const) await api.exportLibrary(format);
  assert.deepEqual(bridge.calls, [
    { method: 'exportLibrary', args: ['bibtex'] },
    { method: 'exportLibrary', args: ['ris'] },
    { method: 'exportLibrary', args: ['markdown'] },
  ]);
});
