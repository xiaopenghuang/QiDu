/** Shared types, port interfaces, and input helpers for Research Agent ("栖研") tools. */

import type { AcademicSearchPage, AcademicSearchSource } from '../../../shared/academic-search';
import type {
  AgentMatrixCell,
  AgentMatrixCellInput,
  AgentMatrixData,
  AgentMemoryEntry,
  AgentMemoryInput,
  AgentToolArtifact,
  AgentToolPermission,
  AgentTranslatePageInput,
  Annotation,
  AnnotationInput,
  DocTranslatedBlock,
  DocTranslationRecord,
  LibrarySnapshot,
  Paper,
  SaveDocTranslationPageInput,
  TextPage,
  TextSearchHit,
} from '../../../shared/contracts';
import type { LibraryService } from '../../library/library';
import type { extractPdfLayoutsRange, extractPdfPagesRange, locatePdfQuoteRects } from '../pdf-pages';
import type { WorkspaceRuntimeOptions } from '../workspace';

export interface AgentLibraryPort {
  snapshot(): LibrarySnapshot;
  searchFullText(query: string): TextSearchHit[];
  getIndexedPages(paperId: string, startPage: number, endPage: number): TextPage[];
  readPdf(paperId: string): Uint8Array;
  saveNote(paperId: string, text: string, noteId?: string): { id: string; paperId: string };
  deleteNote?(noteId: string): void;
  saveTopicNote(collectionId: string, title: string, text: string, noteId?: string): { id: string; collectionId: string };
  deleteTopicNote?(noteId: string): void;
  addAnnotation?(input: AnnotationInput): Annotation;
  deleteAnnotation?(annotationId: string): void;
  importPdfFile?(
    filePath: string,
    collectionId?: string | null,
  ): Promise<{ imported: number; duplicates: number; paperIds?: string[]; errors: string[] }>;
  updatePaper(paperId: string, patch: { tags?: string[]; collectionId?: string | null; status?: Paper['status'] }): void;
}

export type AgentUndoPayload =
  | { kind: 'delete_paper_note'; noteId: string; summary: string }
  | { kind: 'delete_topic_note'; topicNoteId: string; summary: string }
  | { kind: 'restore_paper_org'; paperId: string; prev: { tags: string[]; collectionId: string | null; status: Paper['status'] }; summary: string }
  | { kind: 'delete_memory'; memoryId: string; summary: string }
  | { kind: 'delete_annotation'; annotationId: string; summary: string }
  | { kind: 'restore_matrix_cells'; scopeKey: string; paperId: string; cells: Array<{ columnId: string; value: string; pages: number[] }>; summary: string };

export interface AgentMemoryPort {
  list(): AgentMemoryEntry[];
  save(input: AgentMemoryInput, source: 'user' | 'agent'): AgentMemoryEntry;
}

export interface AgentMatrixPort {
  listMatrices(): AgentMatrixData[];
  getMatrix(scopeKey: string): AgentMatrixData;
  saveCell(input: AgentMatrixCellInput, source: 'user' | 'agent'): AgentMatrixCell;
}

export interface AgentOnlineSearchPort {
  search(query: string, source: AcademicSearchSource): Promise<AcademicSearchPage>;
  saveReference(resultId: string, retrievedAt: string): { id: string; title: string };
}

export interface AgentDocTranslatorPort {
  translatePage(input: AgentTranslatePageInput): Promise<DocTranslatedBlock[]>;
  getDocTranslation(sha256: string, provider: 'agent', targetLang: 'zh' | 'en'): DocTranslationRecord | null;
  saveDocTranslationPage(input: SaveDocTranslationPageInput): void;
  extractLayoutsRange?: typeof extractPdfLayoutsRange;
  onProgress?(summary: string): void;
  signal?: AbortSignal;
}

export interface AgentSkillsPort {
  readResourceFile(
    skillId: string,
    relPath: string,
    startLine?: number,
    endLine?: number,
  ): { relPath: string; startLine: number; endLine: number; totalLines: number; content: string };
}

export interface AgentToolContext {
  library: AgentLibraryPort;
  memory?: AgentMemoryPort;
  matrix?: AgentMatrixPort;
  skills?: AgentSkillsPort;
  onlineSearch?: AgentOnlineSearchPort;
  docTranslator?: AgentDocTranslatorPort;
  workspace?: WorkspaceRuntimeOptions;
  allowOnlineSearch?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  extractPdfRange?: typeof extractPdfPagesRange;
  locatePdfQuoteRects?: typeof locatePdfQuoteRects;
}

export interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface PreparedToolCall {
  name: string;
  label: string;
  permission: AgentToolPermission;
  /** When true, `workspace_auto` permission mode may run this write/exec tool without a popup. */
  autoApproveInWorkspace?: boolean;
  /** When set, the tool is blocked before execution (e.g., library protection guard). */
  blockedReason?: string;
  argsSummary: string;
  preview?: string;
  execute(): Promise<{
    output: string;
    summary: string;
    mutatedLibrary?: boolean;
    undoAction?: AgentUndoPayload;
    translatedPaperId?: string;
    translatedPage?: number;
    artifacts?: AgentToolArtifact[];
  }>;
}

export const MAX_TOOL_OUTPUT_CHARS = 14000;
export const MAX_PAGES_PER_READ = 5;

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function asString(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function asInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export function paperDisplayTitle(paper: Paper): string {
  return paper.bibliographicTitle?.trim() || paper.title;
}

export function truncateOutput(text: string): string {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  return text.slice(0, MAX_TOOL_OUTPUT_CHARS) + '\n…（输出过长已自动截断，请缩小页码或检索范围）';
}

export function adaptLibraryForAgent(library: LibraryService): AgentLibraryPort {
  return {
    snapshot: () => library.snapshot(),
    searchFullText: query => library.searchFullText(query),
    getIndexedPages: (paperId, startPage, endPage) => library.getIndexedPages(paperId, startPage, endPage),
    readPdf: paperId => library.readPdf(paperId),
    saveNote: (paperId, text, noteId) => library.saveNote(paperId, text, noteId),
    deleteNote: noteId => library.deleteNote(noteId),
    saveTopicNote: (collectionId, title, text, noteId) => library.saveTopicNote(collectionId, title, text, noteId),
    deleteTopicNote: noteId => library.deleteTopicNote(noteId),
    addAnnotation: input => library.addAnnotation(input),
    deleteAnnotation: annotationId => library.deleteAnnotation(annotationId),
    updatePaper: (paperId, patch) => library.updatePaper(paperId, patch),
  };
}
