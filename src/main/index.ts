import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, Menu, net, safeStorage, shell } from 'electron';
import { join, extname } from 'node:path';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { writeExportFile } from './library/export-file';
import { EmbeddedAcademicBrowser } from './browser/embedded-browser';
import { LibraryService } from './library/library';
import { FileOperationGate, ImportBatchRunner } from './library/import-batch';
import { ResearchService } from './academic/research';
import { CitationGraphService } from './academic/citation-graph';
import { TranslationService } from './translation/translation';
import { renderTranslatedPdfBuffer } from './translation/doc-pdf-export';
import { runGroundedAiAssistant } from './translation/ai-assistant';
import { ResearchAgentService } from './agent/harness';
import { adaptLibraryForAgent } from './agent/tools';
import { resolveWorkspaceFilePath } from './agent/workspace';
import { extractAllPdfTextPages } from './agent/pdf-pages';
import { buildStorageInfo, configureDataStorageDir, resolveStartupDataDir } from './library/storage-config';
import { AutomaticTextIndexQueue } from './library/automatic-text-index';
import { WatchFolderService } from './library/watch-folder';
import type { AgentApprovalDecision, AgentCustomSkillInput, AgentFetchModelsInput, AgentMatrixCellInput, AgentMatrixColumn, AgentMemoryInput, AgentSendRequest, AgentSettingsPatch, AgentTranslatePageInput, DocTranslationEngineId, ExportTranslatedPdfRequest, SaveDocTranslationPageInput, TranslationTargetLang, WatchFolderPatch } from '../shared/contracts';
import { AcademicDiscoveryService as AcademicSearchService } from './academic/academic-discovery';
import { AcademicSearchWorkflow } from './academic/academic-search-workflow';
import type { AcademicSearchResult } from '../shared/academic-search';
import type { Annotation, AnnotationBatchInput, AnnotationInput, AnnotationPatch, ImportOptions, MetadataQuery, PaperPatch, TextPage } from '../shared/contracts';
import { extractPdfMetadata } from './metadata/metadata';
import { AutomaticMetadataQueue } from './metadata/automatic-metadata';
import { MetadataProviderService, validateMetadataProviderOptions } from './metadata/metadata-provider';
import { formatCslBibliography, validateCitationExportOptions } from './academic/csl-export';
import { selectCitationPapers } from './academic/citation-selection';
import { assertCitationPreviewCurrent } from './academic/citation-preview';
import { validateBibliographicDetails, validateTitleSource } from './metadata/bibliography';
import { resolveMetadataQuery, resolveMetadataProviderQuery } from './metadata/metadata-query-policy';

// An explicit isolated directory is reserved for desktop tests / portable development.
if (process.env.QIDU_DATA_DIR) app.setPath('userData', process.env.QIDU_DATA_DIR);
let storagePointerDir = '';
let activeDataDir = '';
let library: LibraryService;
let metadataQueue: AutomaticMetadataQueue;
let textIndexQueue: AutomaticTextIndexQueue;
let watchFolder: WatchFolderService;
let metadataProviders: MetadataProviderService;
let window: BrowserWindow | null = null;
let embeddedBrowser: EmbeddedAcademicBrowser | null = null;
function browser(): EmbeddedAcademicBrowser {
  if (!embeddedBrowser) throw new Error('学术浏览器窗口尚未就绪');
  return embeddedBrowser;
}
const fileOperations = new FileOperationGate();
let importBatch: ImportBatchRunner;
let research: ResearchService;
let citationGraphService: CitationGraphService;
let translation: TranslationService;
let researchAgent: ResearchAgentService;
let academicSearch: AcademicSearchService;
let searchWorkflow: AcademicSearchWorkflow;
function resolveSearchResult(value: unknown, expected: unknown): AcademicSearchResult {
  const resultId = text(value, 300), retrievedAt = text(expected, 40);
  if (!retrievedAt) throw new Error('缺少搜索结果来源时间，请重新搜索');
  const saved = library.savedReferences().find(reference => reference.result.id === resultId && reference.result.retrievedAt === retrievedAt);
  if (saved) return saved.result;
  const result = academicSearch.resolve(resultId);
  if (result.retrievedAt !== retrievedAt) throw new Error('搜索结果已更新，请重新核对后操作');
  return result;
}
const entryPath = join(__dirname, '../renderer/index.html');
const entryUrl = pathToFileURL(entryPath).href;
function trusted(event: IpcMainInvokeEvent) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== entryUrl) throw new Error('拒绝非栖读窗口的请求');
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(value)) throw new Error('无效的记录标识');
  return value;
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw new Error('文本格式或长度无效');
  return value;
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1000000) throw new Error('页码范围无效');
  return value;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('字段格式无效');
  return value as Record<string, unknown>;
}
function paperPatch(value: unknown): PaperPatch {
  const patch = object(value);
  for (const [key, val] of Object.entries(patch)) {
    if (['title', 'bibliographicTitle', 'authors', 'venue', 'doi'].includes(key)) text(val, 4000);
    else if (key === 'year') { if (val !== null && (typeof val !== 'number' || !Number.isInteger(val) || val < 1 || val > 9999)) throw new Error('年份无效'); }
    else if (key === 'tags') { if (!Array.isArray(val) || val.length > 100) throw new Error('标签无效'); val.forEach(tag => text(tag, 120)); }
    else if (key === 'collectionId') { if (val !== null) id(val); }
    else if (key === 'starred') { if (typeof val !== 'boolean') throw new Error('收藏状态无效'); }
    else if (key === 'status') { if (!['unread', 'reading', 'read'].includes(String(val))) throw new Error('阅读状态无效'); }
    else if (key === 'titleSource') validateTitleSource(val);
    else if (key === 'bibliography') validateBibliographicDetails(val);
    else throw new Error('不允许的元数据字段');
  }
  return patch as PaperPatch;
}
function annotation(value: unknown): AnnotationInput {
  const item = object(value); id(item.paperId); integer(item.page);
  if (!['highlight', 'comment'].includes(String(item.kind)) || !['yellow', 'green', 'blue', 'pink'].includes(String(item.color))) throw new Error('批注类型无效');
  if (Object.hasOwn(item, 'style') && !['highlight', 'underline', 'squiggly', 'strikethrough', 'area'].includes(String(item.style))) throw new Error('批注样式无效');
  text(item.quote, 100000); text(item.comment, 1000000);
  if (!Array.isArray(item.rects) || item.rects.length < 1 || item.rects.length > 500) throw new Error('批注坐标无效');
  for (const rect of item.rects) {
    const r = object(rect);
    for (const key of ['x', 'y', 'width', 'height']) if (typeof r[key] !== 'number' || !Number.isFinite(r[key]) || r[key] < 0 || r[key] > 1) throw new Error('批注坐标无效');
    if (Number(r.width) === 0 || Number(r.height) === 0 || Number(r.x) + Number(r.width) > 1.00001 || Number(r.y) + Number(r.height) > 1.00001) throw new Error('批注超出页面');
  }
  return item as unknown as AnnotationInput;
}
function textPages(value: unknown): TextPage[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10000) throw new Error('全文索引页数无效');
  let total = 0;
  return value.map((item, index) => {
    const row = object(item);
    if (Object.keys(row).some(key => !['page', 'text'].includes(key)) || row.page !== index + 1) throw new Error('全文索引页码必须连续');
    const pageText = text(row.text, 1000000); total += pageText.length;
    if (total > 32000000) throw new Error('全文索引超过单文档容量限制');
    return { page: index + 1, text: pageText };
  });
}
function ids(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10000) throw new Error('请选择 1 至 10000 篇文献');
  const result = value.map(id); if (new Set(result).size !== result.length) throw new Error('文献列表不能重复'); return result;
}
function importOptions(value: unknown): ImportOptions {
  if (value === undefined) return { online: true };
  const options = object(value);
  if (Object.keys(options).some(key => !['online', 'collectionId', 'batchId'].includes(key))) throw new Error('导入选项无效');
  if (options.online !== undefined && typeof options.online !== 'boolean') throw new Error('联网选项无效');
  return { online: options.online !== false, collectionId: options.collectionId === undefined || options.collectionId === null ? null : id(options.collectionId), batchId: options.batchId === undefined ? undefined : id(options.batchId) };
}
function metadataQuery(value: unknown): MetadataQuery {
  const query = object(value); if (Object.keys(query).some(key => !['doi', 'title', 'titleConfirmed'].includes(key))) throw new Error('书目查询字段无效');
  if (query.titleConfirmed !== undefined && typeof query.titleConfirmed !== 'boolean') throw new Error('题名确认无效');
  return { doi: query.doi === undefined ? undefined : text(query.doi, 4000), title: query.title === undefined ? undefined : text(query.title, 4000), titleConfirmed: query.titleConfirmed === true };
}
async function fileOperation<T>(work: () => Promise<T>): Promise<T> {
  return fileOperations.run(work);
}
function registerIPC() {
  function handle(name: string, operation: (...args: unknown[]) => unknown) {
    ipcMain.handle('qidu:' + name, async (event, ...args: unknown[]) => { trusted(event); return operation(...args); });
  }
  function mutate(name: string, operation: (...args: unknown[]) => unknown) {
    handle(name, (...args) => { if (fileOperations.busy) throw new Error('导入、备份、恢复或文件对话框处理中，请稍后保存。'); return operation(...args); });
  }
  handle('embeddedBrowserOpen', request => browser().open(request));
  handle('embeddedBrowserNavigate', url => browser().navigate(url));
  handle('embeddedBrowserState', () => browser().state());
  handle('embeddedBrowserSetBounds', bounds => browser().setBounds(bounds));
  handle('embeddedBrowserBack', () => browser().back());
  handle('embeddedBrowserForward', () => browser().forward());
  handle('embeddedBrowserReload', () => browser().reload());
  handle('embeddedBrowserClose', () => browser().close());
  handle('embeddedBrowserDownloadPdf', (url, saveAs) => browser().downloadPdf(url, saveAs));
  handle('embeddedBrowserImportDownload', (downloadId, options) => fileOperation(() => browser().importDownload(downloadId, importOptions(options), (path, settings) => importBatch.run([path], settings))));
  handle('snapshot', () => library.snapshot());
  handle('openAcademicSearch', request => research.openAcademicSearch(request));
  handle('searchAcademic', request => academicSearch.search(request));
  handle('savedReferences', () => library.savedReferences());
  mutate('saveSearchResult', (resultId, expectedRetrievedAt) => library.saveReference(resolveSearchResult(resultId, expectedRetrievedAt)));
  mutate('removeSavedReference', referenceId => library.removeReference(id(referenceId)));
  handle('openSearchResult', (resultId, expectedRetrievedAt) => { browser().navigate(resolveSearchResult(resultId, expectedRetrievedAt).url); });
  mutate('applySearchResult', (paperId, resultId, expectedUpdatedAt, expectedRetrievedAt) => {
    const key = id(paperId); searchWorkflow.apply(key, resolveSearchResult(resultId, expectedRetrievedAt), text(expectedUpdatedAt, 40)); research.enqueueRanking(key);
  });
  handle('importSearchResultPdf', (resultId, expectedRetrievedAt) => fileOperation(async () => {
    const result = resolveSearchResult(resultId, expectedRetrievedAt);
    const selected = await dialog.showOpenDialog(window!, { title: '关联本地 PDF', filters: [{ name: 'PDF 文献', extensions: ['pdf'] }], properties: ['openFile'] });
    if (selected.canceled || !selected.filePaths[0]) return null;
    const imported = await searchWorkflow.importPdf(selected.filePaths[0], result);
    research.enqueueRanking(imported.paperId); return imported;
  }));
  handle('researchSettings', () => research.settings());
  handle('setEasyScholarKey', async key => { const settings = await research.setKey(key); resumeRankings(); return settings; });
  handle('journalRanking', (paperId, refresh) => research.ranking(paperId, refresh));
  handle('openResearchResource', (resource, paperId) => research.openResource(resource, paperId));
  handle('citationGraph', (paperId, refresh) => {
    if (refresh !== undefined && typeof refresh !== 'boolean') throw new Error('引文刷新参数无效');
    return citationGraphService.getCitationGraph(id(paperId), refresh === true);
  });
  mutate('saveCitationNode', openAlexId => citationGraphService.saveCitationNode(text(openAlexId, 80)));
  handle('openExternalUrl', raw => {
    const value = text(raw, 2048).trim();
    if (!value || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('外部链接格式无效');
    let parsed: URL;
    try { parsed = new URL(value); } catch { throw new Error('外部链接格式无效'); }
    if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) throw new Error('仅允许打开 http、https 或 mailto 链接');
    return shell.openExternal(parsed.href);
  });
  handle('translationSettings', () => translation.settings());
  handle('updateTranslationSettings', patch => translation.updateSettings(patch));
  handle('clearTranslationCache', () => translation.clearCache());
  handle('translateText', request => translation.translate(request));
  handle('getDocTranslation', (sha256, provider, targetLang) => translation.getDocTranslation(
    text(sha256, 64),
    provider === undefined ? undefined : text(provider, 40) as DocTranslationEngineId,
    targetLang === undefined ? undefined : text(targetLang, 10) as TranslationTargetLang,
  ));
  handle('saveDocTranslationPage', input => translation.saveDocTranslationPage(object(input) as unknown as SaveDocTranslationPageInput));
  handle('clearDocTranslation', sha256 => translation.clearDocTranslation(text(sha256, 64)));
  handle('agentTranslateDocPage', input => researchAgent.translateDocPage(object(input) as unknown as AgentTranslatePageInput));
  handle('exportTranslatedPdf', rawReq => fileOperation(async () => {
    const req = object(rawReq) as unknown as ExportTranslatedPdfRequest;
    const mode = req.mode === 'translated-only' || req.mode === 'bilingual-side-by-side' || req.mode === 'bilingual-interleaved'
      ? req.mode
      : 'bilingual-side-by-side';
    if (!Array.isArray(req.pages) || req.pages.length === 0 || req.pages.length > 200) {
      throw new Error('可导出的译文页面数量无效（需 1–200 页）');
    }
    const cleanTitle = (typeof req.paperTitle === 'string' ? req.paperTitle : '论文译文')
      .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || '论文译文';
    const suffix = mode === 'bilingual-side-by-side'
      ? '双语对照'
      : mode === 'bilingual-interleaved'
        ? '交替双语'
        : '中文译文';
    const chosen = await dialog.showSaveDialog(window!, {
      title: `导出${suffix} PDF`,
      defaultPath: `${cleanTitle}-${suffix}.pdf`,
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
    });
    if (chosen.canceled || !chosen.filePath) {
      return { exported: false, pageCount: 0 };
    }
    const pdfBuffer = await renderTranslatedPdfBuffer({ paperTitle: cleanTitle, mode, pages: req.pages });
    writeFileSync(chosen.filePath, pdfBuffer);
    return { exported: true, pageCount: req.pages.length };
  }));
  handle('revealPaperPdf', paperId => {
    const filePath = library.pdfFilePath(id(paperId));
    shell.showItemInFolder(filePath);
  });
  handle('setWindowTheme', theme => {
    if (theme !== 'light' && theme !== 'dark') throw new Error('窗口主题无效');
    if (window && !window.isDestroyed()) {
      window.setBackgroundColor(theme === 'dark' ? '#181816' : '#f4f3ef');
      if (process.platform !== 'darwin' && typeof window.setTitleBarOverlay === 'function') {
        window.setTitleBarOverlay({
          color: '#00000000',
          symbolColor: theme === 'dark' ? '#d8d5cc' : '#4a4842',
          height: 34,
        });
      }
    }
  });
  handle('aiAssistantQuery', request => runGroundedAiAssistant(request, {
    getAiCredentials: () => translation.getAiCredentialsForAssistant(),
    getCache: key => translation.getAssistantCache(key),
    setCache: (key, value) => translation.setAssistantCache(key, value),
    fetchImpl: (input, init) => net.fetch(input as Parameters<typeof net.fetch>[0], init as Parameters<typeof net.fetch>[1]),
  }));
  handle('agentListSessions', () => researchAgent.listSessions());
  handle('agentGetSession', sessionId => researchAgent.getSession(id(sessionId)));
  handle('agentDeleteSession', sessionId => researchAgent.deleteSession(id(sessionId)));
  handle('agentCompactSession', sessionId => researchAgent.compactSession(id(sessionId)));
  handle('agentSendMessage', request => researchAgent.startRun(object(request) as unknown as AgentSendRequest));
  handle('agentResolveApproval', decision => researchAgent.resolveApproval(object(decision) as unknown as AgentApprovalDecision));
  handle('agentAbortRun', runId => researchAgent.abortRun(id(runId)));
  handle('agentSettings', () => researchAgent.getSettings());
  handle('updateAgentSettings', patch => researchAgent.updateSettings(object(patch) as unknown as AgentSettingsPatch));
  handle('agentFetchModels', input => researchAgent.fetchModels(input === undefined ? undefined : object(input) as unknown as AgentFetchModelsInput));
  handle('agentTestConnection', input => researchAgent.testConnection(input === undefined ? undefined : object(input) as unknown as AgentFetchModelsInput));
  handle('agentListMemories', () => researchAgent.listMemories());
  handle('agentSaveMemory', input => researchAgent.saveMemory(object(input) as unknown as AgentMemoryInput, 'user'));
  handle('agentDeleteMemory', memoryId => researchAgent.deleteMemory(id(memoryId)));
  handle('agentListCustomSkills', () => researchAgent.listCustomSkills());
  handle('agentSaveCustomSkill', input => researchAgent.saveCustomSkill(object(input) as unknown as AgentCustomSkillInput));
  handle('agentDeleteCustomSkill', skillId => researchAgent.deleteCustomSkill(id(skillId)));
  handle('agentOpenSkillsDir', async () => {
    const dir = researchAgent.getUserSkillsDir();
    const openError = await shell.openPath(dir);
    if (openError) throw new Error('无法打开技能文件夹：' + openError);
    return dir;
  });
  handle('agentGetMatrix', scopeKey => researchAgent.getMatrix(text(scopeKey, 120)));
  handle('agentSaveMatrixColumns', (scopeKey, columns) => {
    if (!Array.isArray(columns)) throw new Error('矩阵列配置格式无效');
    return researchAgent.saveMatrixColumns(text(scopeKey, 120), columns as AgentMatrixColumn[]);
  });
  handle('agentSaveMatrixCell', input => researchAgent.saveMatrixCell(object(input) as unknown as AgentMatrixCellInput, 'user'));
  handle('agentExtractMatrixRow', (scopeKey, paperId) => researchAgent.extractMatrixRow(text(scopeKey, 120), id(paperId)));
  handle('agentUndoWrite', undoId => researchAgent.undoWrite(text(undoId, 80)));
  handle('agentSelectWorkspaceDir', async () => {
    const current = await researchAgent.getSettings();
    const result = await dialog.showOpenDialog(window!, {
      title: '选择实验工作区目录',
      ...(current.workspaceDir ? { defaultPath: current.workspaceDir } : {}),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return researchAgent.updateSettings({ workspaceDir: result.filePaths[0] });
  });
  handle('agentOpenWorkspaceArtifact', async (rawRelPath, rawMode) => {
    const relPath = text(rawRelPath, 500);
    const mode = rawMode === 'reveal' ? 'reveal' : 'open';
    const settings = await researchAgent.getSettings();
    const resolved = resolveWorkspaceFilePath(
      {
        workspaceDir: settings.workspaceDir,
        writePolicy: 'ask',
        protectLibrary: settings.protectLibrary,
        protectedDirs: [activeDataDir],
      },
      relPath,
      'read',
    );
    if (mode === 'reveal') {
      shell.showItemInFolder(resolved.absPath);
      return;
    }
    const ext = extname(resolved.absPath).toLowerCase();
    const safeOpenExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.pdf', '.csv', '.tsv', '.txt', '.md', '.tex', '.bib', '.html', '.json', '.xlsx']);
    if (!safeOpenExts.has(ext)) {
      shell.showItemInFolder(resolved.absPath);
      return;
    }
    const openErr = await shell.openPath(resolved.absPath);
    if (openErr) throw new Error(`无法打开产物文件：${openErr}`);
  });
  handle('storageInfo', () => buildStorageInfo(storagePointerDir, activeDataDir, process.env.QIDU_DATA_DIR));
  handle('selectDataStorageDir', () => fileOperation(async () => {
    if (process.env.QIDU_DATA_DIR) {
      throw new Error('当前由环境变量 QIDU_DATA_DIR 固定数据目录，无法在界面修改');
    }
    const result = await dialog.showOpenDialog(window!, {
      title: '选择数据存储位置',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return configureDataStorageDir(storagePointerDir, activeDataDir, result.filePaths[0]);
  }));
  handle('watchFolderSettings', () => watchFolder.settings());
  handle('selectWatchFolder', async () => {
    const result = await dialog.showOpenDialog(window!, {
      title: '选择自动监听导入的本地 PDF 文件夹',
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });
  handle('updateWatchFolderSettings', patch => watchFolder.updateSettings(object(patch) as unknown as WatchFolderPatch));
  handle('importPdfs', value => fileOperation(async () => {
    const options = importOptions(value);
    const result = await dialog.showOpenDialog(window!, { title: '导入 PDF 文献', filters: [{ name: 'PDF 文献', extensions: ['pdf'] }], properties: ['openFile', 'multiSelections'] });
    if (result.canceled) return null;
    return importBatch.run(result.filePaths, options);
  }));
  handle('importDroppedPdfs', (paths, value) => fileOperation(async () => importBatch.run(paths, importOptions(value))));
  handle('importProgress', () => importBatch.snapshot());
  handle('cancelImport', batchId => importBatch.cancel(id(batchId)));
  mutate('refreshMetadata', (paperId, useSavedCitation) => {
    if (useSavedCitation !== undefined && typeof useSavedCitation !== 'boolean') throw new Error('引用更新选项无效');
    metadataQueue.enqueue(id(paperId), true, useSavedCitation === true, useSavedCitation === false);
  });
  handle('lookupMetadata', (paperId, value) => fileOperation(async () => {
    const paper = library.snapshot().papers.find(item => item.id === id(paperId)); if (!paper) throw new Error('文献不存在或已移入回收站');
    const query = await resolveMetadataQuery(paper, value === undefined ? undefined : metadataQuery(value), async () =>
      (await extractPdfMetadata(new Uint8Array(library.readPdf(paper.id)), paper.filename)).metadata);
    return metadataProviders.lookup(query);
  }));
  handle('lookupMetadataWithProvider', (paperId, value, settings) => fileOperation(async () => {
    const options = validateMetadataProviderOptions(settings);
    const paper = library.snapshot().papers.find(item => item.id === id(paperId)); if (!paper) throw new Error('文献不存在或已移入回收站');
    const query = await resolveMetadataProviderQuery(paper, value === undefined ? undefined : metadataQuery(value), async () =>
      (await extractPdfMetadata(new Uint8Array(library.readPdf(paper.id)), paper.filename)).metadata, options.provider);
    return metadataProviders.lookup(query, options);
  }));
  handle('reidentifyMetadata', paperId => fileOperation(async () => {
    const paper = library.snapshot().papers.find(item => item.id === id(paperId)); if (!paper) throw new Error('文献不存在或已移入回收站');
    const local = await extractPdfMetadata(new Uint8Array(library.readPdf(paper.id)), paper.filename);
    const hasMetadata = Boolean(local.metadata.title || local.metadata.authors || local.metadata.doi);
    return { candidates: hasMetadata ? [local.metadata] : [], query: '从 PDF 本地识别', source: 'pdf', warnings: local.warnings };
  }));
  mutate('updatePapers', (values, patch) => {
    const keys = ids(values), validated = paperPatch(patch); library.updatePapers(keys, validated);
    if (['venue', 'doi', 'bibliography'].some(field => Object.hasOwn(validated, field))) keys.forEach(key => research.enqueueRanking(key));
  });
  mutate('actOnPapers', (values, action) => {
    if (action !== 'trash' && action !== 'restore' && action !== 'delete') throw new Error('文献操作无效');
    const result = library.actOnPapers(ids(values), action); if (action === 'restore') resumeMetadata(); return result;
  });
  mutate('renameCollection', (collectionId, name) => library.renameCollection(id(collectionId), text(name, 200)));
  mutate('deleteCollection', collectionId => library.deleteCollection(id(collectionId)));
  mutate('updatePaper', (paperId, patch) => {
    const key = id(paperId), validated = paperPatch(patch); library.updatePaper(key, validated);
    if (['venue', 'doi', 'bibliography'].some(field => Object.hasOwn(validated, field))) research.enqueueRanking(key);
  });
  mutate('trashPaper', paperId => library.trashPaper(id(paperId)));
  mutate('restorePaper', paperId => { library.restorePaper(id(paperId)); resumeMetadata(); });
  mutate('saveTopicNote', (collectionId, title, noteText, noteId) => library.saveTopicNote(id(collectionId), text(title, 10000), text(noteText, 1000000), noteId === undefined ? undefined : id(noteId)));
  mutate('deleteTopicNote', noteId => library.deleteTopicNote(id(noteId)));
  mutate('replaceTextIndex', (paperId, sha256, pages) => {
    const hash = text(sha256, 64); if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('全文索引源哈希无效');
    return library.replaceTextIndex(id(paperId), hash, textPages(pages));
  });
  handle('searchFullText', query => library.searchFullText(text(query, 200)));
  handle('importLegacy', () => fileOperation(async () => {
    const selected = await dialog.showOpenDialog(window!, { title: '选择原型导出的 JSON（不自动读取浏览器）', properties: ['openFile'], filters: [{ name: '栖读原型备份', extensions: ['json'] }] });
    if (selected.canceled || !selected.filePaths[0]) return null;
    const source = selected.filePaths[0]; const stat = lstatSync(source);
    if (extname(source).toLowerCase() !== '.json' || !stat.isFile() || stat.isSymbolicLink() || stat.size > 32 * 1024 * 1024) throw new Error('请选择不超过 32 MiB 的常规 JSON 文件');
    let payload: unknown;
    try { payload = JSON.parse(readFileSync(source, 'utf8')) as unknown; } catch { throw new Error('原型 JSON 无法解析，当前文献库未更改'); }
    const choice = await dialog.showMessageBox(window!, { type: 'question', buttons: ['取消', '导入为专题笔记'], defaultId: 0, cancelId: 0, title: '显式迁移原型数据', message: '旧原型没有可迁移的 PDF 原文和坐标。', detail: '将保存原有专题、书目信息、笔记和文本划线为专题笔记；不会创建伪 PDF，也不会读取或修改浏览器存储。相同备份重复导入会跳过。' });
    if (choice.response !== 1) return null;
    return library.importLegacyData(payload);
  }));
  mutate('createCollection', name => library.createCollection(text(name, 200)));
  handle('readPdf', paperId => new Uint8Array(library.readPdf(id(paperId))));
  mutate('savePosition', (paperId, page, count) => library.savePosition(id(paperId), integer(page), integer(count)));
  mutate('saveNote', (paperId, body, noteId) => library.saveNote(id(paperId), text(body, 1000000), noteId === undefined ? undefined : id(noteId)));
  mutate('deleteNote', noteId => library.deleteNote(id(noteId)));
  mutate('addAnnotation', item => library.addAnnotation(annotation(item)));
  // LibraryService validates every key, source binding and optimistic snapshot before writes.
  mutate('addAnnotationBatch', item => library.addAnnotationBatch(object(item) as unknown as AnnotationBatchInput));
  mutate('updateAnnotation', (annotationId, patch, expected) => library.updateAnnotation(id(annotationId), object(patch) as unknown as AnnotationPatch, object(expected) as unknown as Annotation));
  mutate('deleteAnnotationChecked', (annotationId, expected) => library.deleteAnnotationChecked(id(annotationId), object(expected) as unknown as Annotation));
  mutate('deleteAnnotation', annotationId => library.deleteAnnotation(id(annotationId)));
  handle('exportLibrary', (format, values) => fileOperation(async () => {
    const selectedIds = values === undefined ? undefined : ids(values);
    if (format !== 'bibtex' && format !== 'ris' && format !== 'markdown') throw new Error('导出格式无效');
    const ext = { bibtex: 'bib', ris: 'ris', markdown: 'md' }[format];
    const result = await dialog.showSaveDialog(window!, { title: '导出文献库（请选择新的文件名，不覆盖已有文件）', defaultPath: 'qidu-library.' + ext, filters: [{ name: format, extensions: [ext] }] });
    if (result.canceled || !result.filePath) return false;
    writeExportFile(result.filePath, library.exportText(format, selectedIds), format, join(app.getPath('userData'), 'library')); return true;
  }));
  handle('previewCitations', (values, settings) => {
    const papers = selectCitationPapers(library.snapshot().papers, values);
    return formatCslBibliography(papers, validateCitationExportOptions(settings));
  });
  handle('exportCitations', (values, settings, expected) => fileOperation(async () => {
    const selectedIds = selectCitationPapers(library.snapshot().papers, values).map(paper => paper.id);
    const options = validateCitationExportOptions(settings);
    const current = () => formatCslBibliography(selectCitationPapers(library.snapshot().papers, selectedIds), options);
    assertCitationPreviewCurrent(expected, current());
    const result = await dialog.showSaveDialog(window!, { title: '导出已核对的 CSL 引用（不覆盖已有文件）', defaultPath: 'qidu-references.txt', filters: [{ name: 'UTF-8 文本', extensions: ['txt'] }] });
    if (result.canceled || !result.filePath) return false;
    const bibliography = current(); assertCitationPreviewCurrent(expected, bibliography);
    writeExportFile(result.filePath, bibliography.text, 'text', join(app.getPath('userData'), 'library')); return true;
  }));
  handle('backup', () => fileOperation(async () => {
    const result = await dialog.showOpenDialog(window!, { title: '选择备份存放位置（将新建备份文件夹）', properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled) return false;
    const target = join(result.filePaths[0], 'qidu-backup-' + new Date().toISOString().replace(/[:.]/g, '-'));
    library.backup(target);
    dialog.showMessageBox(window!, { type: 'info', title: '备份已完成', message: '文献库和原始 PDF 已备份', detail: target });
    return true;
  }));
  handle('restore', () => fileOperation(async () => {
    const result = await dialog.showOpenDialog(window!, { title: '选择包含 manifest.json 的栖读备份目录', properties: ['openDirectory'] });
    if (result.canceled) return false;
    const confirm = await dialog.showMessageBox(window!, { type: 'warning', title: '恢复文献库', message: '恢复将替换当前文献库，不会合并。', detail: '先校验备份与 PDF；当前库会自动保留一份恢复前备份。', buttons: ['取消', '恢复'], defaultId: 0, cancelId: 0 });
    if (confirm.response !== 1) return false;
    metadataQueue.reset(); textIndexQueue.reset(); metadataProviders.reset(); research.resetAutomatic();
    try { library.restore(result.filePaths[0]); } finally { resumeMetadata(); }
    return true;
  }));
}
function resumeMetadata() {
  for (const paper of library.snapshot().papers) if (paper.metadataStatus?.state === 'queued' || paper.metadataStatus?.state === 'processing') metadataQueue.enqueue(paper.id, paper.metadataStatus.online !== false);
  resumeRankings();
  textIndexQueue.enqueueMissing(1800);
}
function resumeRankings() {
  for (const paper of library.snapshot().papers) {
    if (paper.metadataStatus?.online !== false && !['queued', 'processing'].includes(paper.metadataStatus?.state ?? '')) research.enqueueRanking(paper.id);
  }
}
const startupLogEnabled = process.env.QIDU_STARTUP_LOG === '1';
function startupLog(message: string) {
  if (startupLogEnabled) console.log('[qidu] ' + message);
}
function revealWindow(reason: string) {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
  const bounds = window.getBounds();
  startupLog(`主窗口已显示（${reason}，位置 ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}）`);
}
function createWindow() {
  const iconPath = join(__dirname, '../assets/icons/' + (process.platform === 'win32' ? 'qidu-icon.ico' : 'qidu-icon-256.png'));
  window = new BrowserWindow({
    title: '栖读 · 文献工作台',
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    width: 1440,
    height: 920,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#f4f3ef',
    titleBarStyle: 'hidden',
    ...(process.platform !== 'darwin'
      ? { titleBarOverlay: { color: '#00000000', symbolColor: '#4a4842', height: 34 } }
      : { trafficLightPosition: { x: 12, y: 10 } }),
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== entryUrl) event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  const fallbackShow = setTimeout(() => revealWindow('timeout-fallback'), 2500);
  fallbackShow.unref();
  window.once('show', () => clearTimeout(fallbackShow));
  window.once('ready-to-show', () => revealWindow('ready-to-show'));
  window.webContents.once('did-finish-load', () => {
    if (window && !window.isDestroyed() && !window.isVisible()) revealWindow('did-finish-load');
  });
  window.webContents.on('did-fail-load', (_event, code, description, validatedUrl) => {
    console.error('[qidu] 页面加载失败:', code, description, validatedUrl);
    revealWindow('did-fail-load');
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('[qidu] 渲染进程异常退出:', details.reason, details.exitCode);
  });
  embeddedBrowser = new EmbeddedAcademicBrowser(window, join(app.getPath('userData'), 'library'));
  window.on('closed', () => { clearTimeout(fallbackShow); embeddedBrowser?.dispose(); embeddedBrowser = null; window = null; });
  void window.loadFile(entryPath).catch(error => {
    console.error('[qidu] 无法加载界面入口:', error instanceof Error ? error.message : String(error));
    revealWindow('load-error');
  });
}
if (!app.requestSingleInstanceLock()) {
  startupLog('检测到已有栖读实例正在运行，已发送唤起信号并退出当前进程。');
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window && !window.isDestroyed()) revealWindow('second-instance');
  });
  app.whenReady().then(() => {
    try {
      startupLog('应用已就绪，正在初始化本地文献库与服务...');
      const storageResolved = resolveStartupDataDir(app.getPath('userData'), process.env.QIDU_DATA_DIR);
      storagePointerDir = storageResolved.pointerDir;
      activeDataDir = storageResolved.activeDataDir;
      library = new LibraryService(join(activeDataDir, 'library'));
      metadataProviders = new MetadataProviderService(join(activeDataDir, 'metadata-provider-cache.sqlite'));
      academicSearch = new AcademicSearchService();
      searchWorkflow = new AcademicSearchWorkflow(library);
      const vault = {
        available: async () => await safeStorage.isAsyncEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
        encrypt: (value: string) => safeStorage.encryptStringAsync(value),
        decrypt: async (bytes: Uint8Array) => (await safeStorage.decryptStringAsync(Buffer.from(bytes))).result,
      };
      research = new ResearchService(activeDataDir, {
        onRankingUpdated: ranking => { if (window && !window.isDestroyed()) window.webContents.send('qidu:journalRankingUpdated', ranking); },
        paper: paperId => {
          const paper = library.snapshot().papers.find(item => item.id === id(paperId));
          if (!paper) throw new Error('文献不存在或已移入回收站');
          return paper;
        },
        openExternal: url => shell.openExternal(url),
        vault,
      });
      citationGraphService = new CitationGraphService({
        library,
        fetchImpl: (input, init) => net.fetch(input as Parameters<typeof net.fetch>[0], init as Parameters<typeof net.fetch>[1]),
      });
      translation = new TranslationService(activeDataDir, {
        vault,
        // Use Electron Chromium's net.fetch so Windows system proxy / PAC / VPN work automatically.
        fetchImpl: (input, init) => net.fetch(input as Parameters<typeof net.fetch>[0], init as Parameters<typeof net.fetch>[1]),
      });
      researchAgent = new ResearchAgentService(activeDataDir, {
        library: {
          ...adaptLibraryForAgent(library),
          importPdfFile: (filePath, collectionId) => fileOperation(() => importBatch.run([filePath], { collectionId: collectionId ?? null, online: true })),
        },
        protectedDirs: [activeDataDir, join(activeDataDir, 'library')],
        docTranslation: {
          getDocTranslation: (sha, prov, lang) => translation.getDocTranslation(sha, prov, lang),
          saveDocTranslationPage: input => translation.saveDocTranslationPage(input),
        },
        onlineSearch: {
          search: (query, source) => academicSearch.search({ query, source, page: 1 }),
          saveReference: (resultId, retrievedAt) => {
            const resolved = resolveSearchResult(resultId, retrievedAt);
            const saved = library.saveReference(resolved);
            return { id: saved.id, title: saved.result.metadata.title };
          },
        },
        getAiCredentials: () => translation.getAiCredentialsForAssistant(),
        vault,
        emit: event => { if (window && !window.isDestroyed()) window.webContents.send('qidu:agentEvent', event); },
        fetchImpl: (input, init) => net.fetch(input as Parameters<typeof net.fetch>[0], init as Parameters<typeof net.fetch>[1]),
      });
      metadataQueue = new AutomaticMetadataQueue({
        paper: paperId => library.snapshot().papers.find(paper => paper.id === paperId),
        extract: paper => extractPdfMetadata(new Uint8Array(library.readPdf(paper.id)), paper.filename),
        lookup: query => metadataProviders.lookup(query),
        apply: (paperId, metadata, pages) => library.applyAutomaticMetadata(paperId, metadata, pages),
        status: (paperId, status) => {
          const online = status.online ?? library.snapshot().papers.find(paper => paper.id === paperId)?.metadataStatus?.online;
          library.setMetadataStatus(paperId, { ...status, ...(online !== undefined ? { online } : {}) });
          if (online !== false && status.state !== 'queued' && status.state !== 'processing') research.enqueueRanking(paperId);
        },
      });
      textIndexQueue = new AutomaticTextIndexQueue({
        snapshot: () => library.snapshot(),
        readPdf: paperId => new Uint8Array(library.readPdf(paperId)),
        extractPages: bytes => extractAllPdfTextPages(bytes),
        replaceTextIndex: (paperId, sha256, pages) => library.replaceTextIndex(paperId, sha256, pages),
      });
      importBatch = new ImportBatchRunner({
        validateOptions: options => { library.importFiles([], options); },
        importOne: (path, options) => library.importFiles([path], options),
        enqueue: (paperId, online) => {
          metadataQueue.enqueue(paperId, online);
          textIndexQueue.enqueue(paperId, 200);
        },
      });
      watchFolder = new WatchFolderService(activeDataDir, {
        importFiles: (paths, collectionId) => fileOperation(() => importBatch.run(paths, { collectionId, online: true })),
        onImported: event => {
          if (window && !window.isDestroyed()) window.webContents.send('qidu:watchFolderEvent', event);
        },
      });
      registerIPC(); Menu.setApplicationMenu(null); createWindow(); resumeMetadata(); watchFolder.start();
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[qidu] 启动失败:', message);
      dialog.showErrorBox('文献库无法打开', message);
      app.quit();
    }
  });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0 && library) createWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  // before-quit can still be cancelled by a dirty renderer's beforeunload handler.
  app.on('will-quit', () => { watchFolder?.stop(); metadataQueue?.stop(); textIndexQueue?.stop(); metadataProviders?.close(); academicSearch?.close(); research?.close(); researchAgent?.close(); translation?.close(); library?.close(); });
}
