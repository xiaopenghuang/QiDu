import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { QiduAPI } from '../shared/contracts';
const api: QiduAPI = {
  embeddedBrowserOpen: request => ipcRenderer.invoke('qidu:embeddedBrowserOpen', request),
  embeddedBrowserNavigate: url => ipcRenderer.invoke('qidu:embeddedBrowserNavigate', url),
  embeddedBrowserState: () => ipcRenderer.invoke('qidu:embeddedBrowserState'),
  embeddedBrowserSetBounds: bounds => ipcRenderer.invoke('qidu:embeddedBrowserSetBounds', bounds),
  embeddedBrowserBack: () => ipcRenderer.invoke('qidu:embeddedBrowserBack'),
  embeddedBrowserForward: () => ipcRenderer.invoke('qidu:embeddedBrowserForward'),
  embeddedBrowserReload: () => ipcRenderer.invoke('qidu:embeddedBrowserReload'),
  embeddedBrowserClose: () => ipcRenderer.invoke('qidu:embeddedBrowserClose'),
  embeddedBrowserDownloadPdf: (url, saveAs) => ipcRenderer.invoke('qidu:embeddedBrowserDownloadPdf', url, saveAs),
  embeddedBrowserImportDownload: (downloadId, options) => ipcRenderer.invoke('qidu:embeddedBrowserImportDownload', downloadId, options),
  onEmbeddedBrowserState: listener => {
    const receive = (_event: Electron.IpcRendererEvent, state: import('../shared/contracts').EmbeddedBrowserState) => listener(state);
    ipcRenderer.on('qidu:embeddedBrowserStateChanged', receive);
    return () => { ipcRenderer.removeListener('qidu:embeddedBrowserStateChanged', receive); };
  },
  snapshot: () => ipcRenderer.invoke('qidu:snapshot'),
  importPdfs: options => ipcRenderer.invoke('qidu:importPdfs', options),
  importDroppedPdfs: async (files, options) => {
    if (!Array.isArray(files) || files.length < 1 || files.length > 10000) throw new Error('请选择 1 至 10000 个 PDF 文件');
    const paths = files.map(file => {
      // webUtils performs the native File brand check across contextBridge worlds.
      // A JS-constructed File has no backing path; never accept a string/object path.
      let path: string;
      try { path = webUtils.getPathForFile(file); } catch { throw new Error('请拖入磁盘上的 PDF 文件'); }
      if (!path) throw new Error('请拖入磁盘上的 PDF 文件');
      return path;
    });
    return ipcRenderer.invoke('qidu:importDroppedPdfs', paths, options);
  },
  importProgress: () => ipcRenderer.invoke('qidu:importProgress'),
  cancelImport: batchId => ipcRenderer.invoke('qidu:cancelImport', batchId),
  openAcademicSearch: request => ipcRenderer.invoke('qidu:openAcademicSearch', request),
  searchAcademic: (request) => ipcRenderer.invoke('qidu:searchAcademic', request),
  savedReferences: () => ipcRenderer.invoke('qidu:savedReferences'),
  saveSearchResult: (resultId, expectedRetrievedAt) => ipcRenderer.invoke('qidu:saveSearchResult', resultId, expectedRetrievedAt),
  removeSavedReference: (referenceId) => ipcRenderer.invoke('qidu:removeSavedReference', referenceId),
  openSearchResult: (resultId, expectedRetrievedAt) => ipcRenderer.invoke('qidu:openSearchResult', resultId, expectedRetrievedAt),
  importSearchResultPdf: (resultId, expectedRetrievedAt) => ipcRenderer.invoke('qidu:importSearchResultPdf', resultId, expectedRetrievedAt),
  applySearchResult: (paperId, resultId, expectedUpdatedAt, expectedRetrievedAt) => ipcRenderer.invoke('qidu:applySearchResult', paperId, resultId, expectedUpdatedAt, expectedRetrievedAt),
  researchSettings: () => ipcRenderer.invoke('qidu:researchSettings'),
  setEasyScholarKey: key => ipcRenderer.invoke('qidu:setEasyScholarKey', key),
  journalRanking: (paperId, refresh) => ipcRenderer.invoke('qidu:journalRanking', paperId, refresh),
  onJournalRankingUpdated: listener => {
    const receive = (_event: Electron.IpcRendererEvent, ranking: import('../shared/contracts').JournalRanking) => listener(ranking);
    ipcRenderer.on('qidu:journalRankingUpdated', receive);
    return () => { ipcRenderer.removeListener('qidu:journalRankingUpdated', receive); };
  },
  openResearchResource: (resource, paperId) => ipcRenderer.invoke('qidu:openResearchResource', resource, paperId),
  citationGraph: (paperId, refresh) => ipcRenderer.invoke('qidu:citationGraph', paperId, refresh),
  saveCitationNode: openAlexId => ipcRenderer.invoke('qidu:saveCitationNode', openAlexId),
  openExternalUrl: url => ipcRenderer.invoke('qidu:openExternalUrl', url),
  translationSettings: () => ipcRenderer.invoke('qidu:translationSettings'),
  updateTranslationSettings: patch => ipcRenderer.invoke('qidu:updateTranslationSettings', patch),
  clearTranslationCache: () => ipcRenderer.invoke('qidu:clearTranslationCache'),
  translateText: request => ipcRenderer.invoke('qidu:translateText', request),
  getDocTranslation: (sha256, provider, targetLang) => ipcRenderer.invoke('qidu:getDocTranslation', sha256, provider, targetLang),
  saveDocTranslationPage: input => ipcRenderer.invoke('qidu:saveDocTranslationPage', input),
  clearDocTranslation: sha256 => ipcRenderer.invoke('qidu:clearDocTranslation', sha256),
  exportTranslatedPdf: request => ipcRenderer.invoke('qidu:exportTranslatedPdf', request),
  agentTranslateDocPage: input => ipcRenderer.invoke('qidu:agentTranslateDocPage', input),
  revealPaperPdf: paperId => ipcRenderer.invoke('qidu:revealPaperPdf', paperId),
  setWindowTheme: theme => ipcRenderer.invoke('qidu:setWindowTheme', theme),
  aiAssistantQuery: request => ipcRenderer.invoke('qidu:aiAssistantQuery', request),
  agentListSessions: () => ipcRenderer.invoke('qidu:agentListSessions'),
  agentGetSession: sessionId => ipcRenderer.invoke('qidu:agentGetSession', sessionId),
  agentDeleteSession: sessionId => ipcRenderer.invoke('qidu:agentDeleteSession', sessionId),
  agentCompactSession: sessionId => ipcRenderer.invoke('qidu:agentCompactSession', sessionId),
  agentSendMessage: request => ipcRenderer.invoke('qidu:agentSendMessage', request),
  agentResolveApproval: decision => ipcRenderer.invoke('qidu:agentResolveApproval', decision),
  agentAbortRun: runId => ipcRenderer.invoke('qidu:agentAbortRun', runId),
  agentSettings: () => ipcRenderer.invoke('qidu:agentSettings'),
  updateAgentSettings: patch => ipcRenderer.invoke('qidu:updateAgentSettings', patch),
  agentFetchModels: input => ipcRenderer.invoke('qidu:agentFetchModels', input),
  agentTestConnection: input => ipcRenderer.invoke('qidu:agentTestConnection', input),
  agentListMemories: () => ipcRenderer.invoke('qidu:agentListMemories'),
  agentSaveMemory: input => ipcRenderer.invoke('qidu:agentSaveMemory', input),
  agentDeleteMemory: memoryId => ipcRenderer.invoke('qidu:agentDeleteMemory', memoryId),
  agentListCustomSkills: () => ipcRenderer.invoke('qidu:agentListCustomSkills'),
  agentSaveCustomSkill: input => ipcRenderer.invoke('qidu:agentSaveCustomSkill', input),
  agentDeleteCustomSkill: skillId => ipcRenderer.invoke('qidu:agentDeleteCustomSkill', skillId),
  agentOpenSkillsDir: () => ipcRenderer.invoke('qidu:agentOpenSkillsDir'),
  agentGetMatrix: scopeKey => ipcRenderer.invoke('qidu:agentGetMatrix', scopeKey),
  agentSaveMatrixColumns: (scopeKey, columns) => ipcRenderer.invoke('qidu:agentSaveMatrixColumns', scopeKey, columns),
  agentSaveMatrixCell: input => ipcRenderer.invoke('qidu:agentSaveMatrixCell', input),
  agentExtractMatrixRow: (scopeKey, paperId) => ipcRenderer.invoke('qidu:agentExtractMatrixRow', scopeKey, paperId),
  agentUndoWrite: undoId => ipcRenderer.invoke('qidu:agentUndoWrite', undoId),
  agentSelectWorkspaceDir: () => ipcRenderer.invoke('qidu:agentSelectWorkspaceDir'),
  agentOpenWorkspaceArtifact: (relPath, mode) => ipcRenderer.invoke('qidu:agentOpenWorkspaceArtifact', relPath, mode),
  storageInfo: () => ipcRenderer.invoke('qidu:storageInfo'),
  selectDataStorageDir: () => ipcRenderer.invoke('qidu:selectDataStorageDir'),
  onAgentEvent: listener => {
    const receive = (_event: Electron.IpcRendererEvent, event: import('../shared/contracts').AgentStreamEvent) => listener(event);
    ipcRenderer.on('qidu:agentEvent', receive);
    return () => { ipcRenderer.removeListener('qidu:agentEvent', receive); };
  },
  watchFolderSettings: () => ipcRenderer.invoke('qidu:watchFolderSettings'),
  selectWatchFolder: () => ipcRenderer.invoke('qidu:selectWatchFolder'),
  updateWatchFolderSettings: patch => ipcRenderer.invoke('qidu:updateWatchFolderSettings', patch),
  onWatchFolderEvent: listener => {
    const receive = (_event: Electron.IpcRendererEvent, event: import('../shared/contracts').WatchFolderEvent) => listener(event);
    ipcRenderer.on('qidu:watchFolderEvent', receive);
    return () => { ipcRenderer.removeListener('qidu:watchFolderEvent', receive); };
  },
  lookupMetadata: (id, query) => ipcRenderer.invoke('qidu:lookupMetadata', id, query),
  lookupMetadataWithProvider: (id, query, options) => ipcRenderer.invoke('qidu:lookupMetadataWithProvider', id, query, options),
  reidentifyMetadata: id => ipcRenderer.invoke('qidu:reidentifyMetadata', id),
  refreshMetadata: (id, useSavedCitation) => ipcRenderer.invoke('qidu:refreshMetadata', id, useSavedCitation),
  updatePapers: (ids, patch) => ipcRenderer.invoke('qidu:updatePapers', ids, patch),
  actOnPapers: (ids, action) => ipcRenderer.invoke('qidu:actOnPapers', ids, action),
  renameCollection: (id, name) => ipcRenderer.invoke('qidu:renameCollection', id, name),
  deleteCollection: id => ipcRenderer.invoke('qidu:deleteCollection', id),
  updatePaper: (id, patch) => ipcRenderer.invoke('qidu:updatePaper', id, patch),
  trashPaper: id => ipcRenderer.invoke('qidu:trashPaper', id),
  createCollection: name => ipcRenderer.invoke('qidu:createCollection', name),
  readPdf: id => ipcRenderer.invoke('qidu:readPdf', id),
  savePosition: (id, page, count) => ipcRenderer.invoke('qidu:savePosition', id, page, count),
  saveNote: (paperId, text, noteId) => ipcRenderer.invoke('qidu:saveNote', paperId, text, noteId),
  deleteNote: id => ipcRenderer.invoke('qidu:deleteNote', id),
  addAnnotation: input => ipcRenderer.invoke('qidu:addAnnotation', input),
  addAnnotationBatch: input => ipcRenderer.invoke('qidu:addAnnotationBatch', input),
  updateAnnotation: (id, patch, expected) => ipcRenderer.invoke('qidu:updateAnnotation', id, patch, expected),
  deleteAnnotationChecked: (id, expected) => ipcRenderer.invoke('qidu:deleteAnnotationChecked', id, expected),
  deleteAnnotation: id => ipcRenderer.invoke('qidu:deleteAnnotation', id),
  exportLibrary: (format, ids) => ipcRenderer.invoke('qidu:exportLibrary', format, ids),
  previewCitations: (ids, options) => ipcRenderer.invoke('qidu:previewCitations', ids, options),
  exportCitations: (ids, options, expected) => ipcRenderer.invoke('qidu:exportCitations', ids, options, expected),
  backup: () => ipcRenderer.invoke('qidu:backup'),
  restore: () => ipcRenderer.invoke('qidu:restore'),
  restorePaper: id => ipcRenderer.invoke('qidu:restorePaper', id),
  saveTopicNote: (collectionId, title, text, noteId) => ipcRenderer.invoke('qidu:saveTopicNote', collectionId, title, text, noteId),
  deleteTopicNote: id => ipcRenderer.invoke('qidu:deleteTopicNote', id),
  replaceTextIndex: (paperId, sha256, pages) => ipcRenderer.invoke('qidu:replaceTextIndex', paperId, sha256, pages),
  searchFullText: query => ipcRenderer.invoke('qidu:searchFullText', query),
  importLegacy: () => ipcRenderer.invoke('qidu:importLegacy'),
};
contextBridge.exposeInMainWorld('qidu', api);
