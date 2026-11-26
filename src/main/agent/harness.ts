import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AGENT_SKILLS,
  DEFAULT_AGENT_MATRIX_COLUMNS,
  estimateAgentTokens,
  extractAgentCitations,
  formatTokenCount,
  type AgentActiveRunSnapshot,
  type AgentApiProtocol,
  type AgentApprovalDecision,
  type AgentChatMessage,
  type AgentCompactResult,
  type AgentConnectionTestResult,
  type AgentContextUsage,
  type AgentCustomSkill,
  type AgentCustomSkillInput,
  type AgentFetchModelsInput,
  type AgentImageAttachment,
  type AgentMatrixCell,
  type AgentMatrixCellInput,
  type AgentMatrixColumn,
  type AgentMatrixData,
  type AgentMemoryCategory,
  type AgentMemoryEntry,
  type AgentMemoryInput,
  type AgentMentionRef,
  type AgentModelOption,
  type AgentPendingApproval,
  type AgentReasoningEffort,
  type AgentScope,
  type AgentSendRequest,
  type AgentSessionCompaction,
  type AgentSessionDetail,
  type AgentSessionSummary,
  type AgentSettings,
  type AgentSettingsPatch,
  type AgentStreamEvent,
  type AgentToolStep,
  type AgentUndoResult,
  type AgentWritePolicy,
} from '../../shared/agent';
import type { AgentTranslatePageInput, DocTranslatedBlock, DocTranslationRecord, SaveDocTranslationPageInput } from '../../shared/doc-translation';
import type { TranslationVault } from '../translation';
import { validateAiBaseUrl, type ProviderCredentials } from '../translation-providers';
import {
  AGENT_TOOL_DEFINITIONS,
  prepareAgentToolCall,
  type AgentLibraryPort,
  type AgentOnlineSearchPort,
  type AgentUndoPayload,
} from './tools';
import { extractPdfLayoutsRange, extractPdfPagesRange, locatePdfQuoteRects } from './pdf-pages';
import {
  buildConnectionTestRequest,
  buildStreamingRequest,
  normalizeAgentProtocol,
  normalizeReasoningEffort,
  readProtocolResponse,
  resolveModelsEndpoint,
  type LlmMessage,
  type LlmToolCall,
  type LlmToolDefinition,
} from './protocols';

const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const WRITE_TOOL_NAMES = new Set([
  'save_paper_note',
  'save_topic_note',
  'update_paper_organization',
  'save_research_memory',
  'save_online_reference',
  'download_open_access_pdf',
  'translate_paper_layout',
  'annotate_paper',
  'update_comparison_matrix',
  'write_workspace_file',
  'edit_workspace_file',
  'run_command',
]);
const ONLINE_TOOL_NAMES = new Set([
  'search_online_literature',
  'save_online_reference',
  'web_search',
  'fetch_webpage',
  'download_open_access_pdf',
]);
const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';
const DEFAULT_MODEL = 'deepseek-chat';
const DEFAULT_TEMPERATURE = 0.2;
const DEFAULT_MAX_TOOL_ROUNDS = 8;
const DEFAULT_COMMAND_TIMEOUT_SEC = 60;
const DEFAULT_CONTEXT_WINDOW_TOKENS = 128000;
const MIN_CONTEXT_WINDOW_TOKENS = 8000;
const MAX_CONTEXT_WINDOW_TOKENS = 1000000;
const DEFAULT_AUTO_COMPACT_THRESHOLD = 0.75;
const KEEP_RECENT_MESSAGES = 4;
const MAX_REJECTIONS_PER_RUN = 2;
const STREAM_IDLE_TIMEOUT_MS = 90_000;
const STREAM_HARD_CAP_MS = 300_000;
const MODELS_TIMEOUT_MS = 15000;
const DOC_TRANSLATE_BATCH_MAX_BLOCKS = 10;
const DOC_TRANSLATE_BATCH_MAX_CHARS = 3600;
const MAX_HISTORY_MESSAGES_HARD_CAP = 60;

const MAX_IMAGE_DATA_URL_CHARS = 2_800_000;
const MAX_IMAGES_PER_MESSAGE = 3;
const IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const TOKENS_PER_IMAGE_ESTIMATE = 765;

function validateAgentImages(raw: unknown): AgentImageAttachment[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: AgentImageAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as { id?: unknown; dataUrl?: unknown; label?: unknown; paperId?: unknown; page?: unknown };
    if (typeof obj.dataUrl !== 'string') continue;
    const dataUrl = obj.dataUrl.trim();
    if (dataUrl.length < 32 || dataUrl.length > MAX_IMAGE_DATA_URL_CHARS) continue;
    const match = IMAGE_DATA_URL_RE.exec(dataUrl);
    if (!match) continue;
    const mimeType = `image/${match[1]}` as 'image/png' | 'image/jpeg' | 'image/webp';
    const id = typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(obj.id) ? obj.id : randomUUID();
    const label = typeof obj.label === 'string' ? obj.label.trim().slice(0, 120) : undefined;
    const paperId = typeof obj.paperId === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(obj.paperId) ? obj.paperId : undefined;
    const page = typeof obj.page === 'number' && Number.isInteger(obj.page) && obj.page >= 1 && obj.page <= 9999 ? obj.page : undefined;
    out.push({
      id,
      dataUrl,
      mimeType,
      ...(label ? { label } : {}),
      ...(paperId ? { paperId } : {}),
      ...(page !== undefined ? { page } : {}),
    });
    if (out.length >= MAX_IMAGES_PER_MESSAGE) break;
  }
  return out;
}

function normalizeMatrixScopeKey(raw: unknown): string {
  if (typeof raw !== 'string') return 'library';
  const trimmed = raw.trim();
  if (trimmed === 'library') return 'library';
  if (/^collection:[a-zA-Z0-9-]{1,100}$/.test(trimmed)) return trimmed;
  throw new Error('对比矩阵范围标识无效');
}

function normalizeMatrixPages(raw: unknown, maxPage = 9999): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    const n = Number(item);
    if (!Number.isInteger(n) || n < 1 || n > maxPage || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
    if (out.length >= 12) break;
  }
  return out.sort((a, b) => a - b);
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = (fenced ? fenced[1] : raw).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const parsed = safeJsonParse(candidate.slice(start, end + 1));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

function normalizeContextWindowTokens(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_CONTEXT_WINDOW_TOKENS;
  return Math.max(MIN_CONTEXT_WINDOW_TOKENS, Math.min(MAX_CONTEXT_WINDOW_TOKENS, Math.round(n)));
}

function normalizeAutoCompactThreshold(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_AUTO_COMPACT_THRESHOLD;
  if (n <= 0) return 0;
  return Math.max(0.5, Math.min(0.95, Math.round(n * 100) / 100));
}

function foldOlderToolOutputs(messages: LlmMessage[], maxContextTokens: number): void {
  const toolIndices: number[] = [];
  let totalTokens = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'tool') toolIndices.push(i);
    if (typeof m.content === 'string') totalTokens += estimateAgentTokens(m.content);
  }
  const pressureHigh = totalTokens > maxContextTokens * 0.6;
  if (toolIndices.length <= 2 && !pressureHigh) return;

  const keepLastCount = pressureHigh ? 1 : 2;
  const foldableIndices = toolIndices.slice(0, Math.max(0, toolIndices.length - keepLastCount));
  for (const idx of foldableIndices) {
    const msg = messages[idx];
    if (msg.role !== 'tool' || typeof msg.content !== 'string') continue;
    if (msg.content.startsWith('[已折叠早期工具输出')) continue;
    if (msg.content.length <= 900) continue;
    const head = msg.content.slice(0, 420).trim();
    const tail = msg.content.slice(-180).trim();
    messages[idx] = {
      role: 'tool',
      tool_call_id: msg.tool_call_id,
      content: `[已折叠早期工具输出 · 原长 ${msg.content.length} 字，如需重查可再调用对应工具]\n${head}\n…\n${tail}`,
    };
  }
}

interface ActiveRun {
  runId: string;
  sessionId: string;
  model: string;
  controller: AbortController;
  aborted: boolean;
  streamingText: string;
  streamingReasoning: string;
  toolSteps: AgentToolStep[];
  pendingApproval: { approvalId: string; meta: AgentPendingApproval; resolve(approved: boolean): void } | null;
}

export interface ResearchAgentDeps {
  library: AgentLibraryPort;
  onlineSearch?: AgentOnlineSearchPort;
  docTranslation?: {
    getDocTranslation(sha256: string, provider: 'agent', targetLang: 'zh' | 'en'): DocTranslationRecord | null;
    saveDocTranslationPage(input: SaveDocTranslationPageInput): void;
  };
  /** Directories protected from direct modification by workspace tools when protectLibrary is true. */
  protectedDirs?: readonly string[];
  getAiCredentials(): Promise<ProviderCredentials>;
  vault?: TranslationVault;
  emit(event: AgentStreamEvent): void;
  fetchImpl?: typeof fetch;
  extractPdfRange?: typeof extractPdfPagesRange;
  extractPdfLayoutsRange?: typeof extractPdfLayoutsRange;
  locatePdfQuoteRects?: typeof locatePdfQuoteRects;
}

function validateScope(raw: unknown): AgentScope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'library' };
  const s = raw as Record<string, unknown>;
  if (s.kind === 'paper' && typeof s.paperId === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(s.paperId)) {
    return { kind: 'paper', paperId: s.paperId };
  }
  if (s.kind === 'collection' && typeof s.collectionId === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(s.collectionId)) {
    return { kind: 'collection', collectionId: s.collectionId };
  }
  return { kind: 'library' };
}

function validateSkillId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim();
  return /^[a-zA-Z0-9-]{1,100}$/.test(clean) ? clean : undefined;
}

function normalizeMemoryCategory(raw: unknown): AgentMemoryCategory {
  if (raw === 'profile' || raw === 'finding' || raw === 'preference' || raw === 'terminology') {
    return raw;
  }
  return 'finding';
}

function safeJsonParse(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function sanitizeModelList(raw: unknown, activeModel: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const push = (value: unknown) => {
    if (typeof value !== 'string') return;
    const clean = value.trim().slice(0, 160);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    result.push(clean);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      push(item);
      if (result.length >= 60) break;
    }
  }
  const active = activeModel.trim().slice(0, 160);
  if (active && !seen.has(active)) {
    result.unshift(active);
  }
  return result.slice(0, 60);
}

export class ResearchAgentService {
  private readonly db: DatabaseSync;
  private readonly dataDir: string;
  private readonly deps: ResearchAgentDeps;
  private readonly runs = new Map<string, ActiveRun>();
  private closed = false;

  constructor(userDataDir: string, deps: ResearchAgentDeps) {
    mkdirSync(userDataDir, { recursive: true });
    this.dataDir = userDataDir;
    this.deps = deps;
    this.db = new DatabaseSync(join(userDataDir, 'agent.sqlite'));
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        scope_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS agent_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_agent_messages_session ON agent_messages(session_id, seq);
      CREATE TABLE IF NOT EXISTS agent_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS agent_secrets (
        key TEXT PRIMARY KEY,
        value BLOB NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS agent_memories (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 1,
        source TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_agent_memories_pinned ON agent_memories(pinned DESC, updated_at DESC);
      CREATE TABLE IF NOT EXISTS agent_skills (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        description TEXT NOT NULL,
        short_prompt TEXT NOT NULL,
        instructions TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS agent_session_compactions (
        session_id TEXT PRIMARY KEY REFERENCES agent_sessions(id) ON DELETE CASCADE,
        summary TEXT NOT NULL,
        compacted_through_seq INTEGER NOT NULL,
        compacted_count INTEGER NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS agent_matrix_schemas (
        scope_key TEXT PRIMARY KEY,
        columns_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS agent_matrix_cells (
        scope_key TEXT NOT NULL,
        paper_id TEXT NOT NULL,
        column_id TEXT NOT NULL,
        value TEXT NOT NULL,
        pages_json TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'user',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (scope_key, paper_id, column_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_agent_matrix_cells_scope ON agent_matrix_cells(scope_key, paper_id);
      CREATE TABLE IF NOT EXISTS agent_write_undos (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        undone INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      ) STRICT;
    `);
  }

  listMemories(): AgentMemoryEntry[] {
    const rows = this.db.prepare(`
      SELECT id, category, title, content, pinned, source, created_at, updated_at
      FROM agent_memories
      ORDER BY pinned DESC, updated_at DESC
      LIMIT 120
    `).all();
    return rows.map(row => ({
      id: String(row.id),
      category: normalizeMemoryCategory(row.category),
      title: String(row.title),
      content: String(row.content),
      pinned: Number(row.pinned) === 1,
      source: row.source === 'agent' ? 'agent' : 'user',
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  saveMemory(raw: AgentMemoryInput, source: 'user' | 'agent' = 'user'): AgentMemoryEntry {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('记忆参数无效');
    const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 80) : '';
    const content = typeof raw.content === 'string' ? raw.content.trim().slice(0, 2000) : '';
    if (!title) throw new Error('记忆标题不能为空');
    if (!content) throw new Error('记忆内容不能为空');
    const category = normalizeMemoryCategory(raw.category);
    const pinned = raw.pinned !== false ? 1 : 0;
    const now = new Date().toISOString();
    const existingId = typeof raw.id === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(raw.id) ? raw.id : '';
    const existing = existingId
      ? this.db.prepare('SELECT id, source, created_at FROM agent_memories WHERE id = ?').get(existingId)
      : undefined;
    if (existing) {
      this.db.prepare('UPDATE agent_memories SET category = ?, title = ?, content = ?, pinned = ?, updated_at = ? WHERE id = ?')
        .run(category, title, content, pinned, now, existingId);
      return {
        id: existingId,
        category,
        title,
        content,
        pinned: pinned === 1,
        source: existing.source === 'agent' ? 'agent' : 'user',
        createdAt: String(existing.created_at),
        updatedAt: now,
      };
    }
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO agent_memories (id, category, title, content, pinned, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, category, title, content, pinned, source, now, now);
    return { id, category, title, content, pinned: pinned === 1, source, createdAt: now, updatedAt: now };
  }

  deleteMemory(memoryId: string): void {
    if (typeof memoryId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(memoryId)) return;
    this.db.prepare('DELETE FROM agent_memories WHERE id = ?').run(memoryId);
  }

  listCustomSkills(): AgentCustomSkill[] {
    const rows = this.db.prepare(`
      SELECT id, label, description, short_prompt, instructions, enabled, created_at, updated_at
      FROM agent_skills
      ORDER BY updated_at DESC
      LIMIT 40
    `).all();
    return rows.map(row => ({
      id: String(row.id),
      label: String(row.label),
      description: String(row.description),
      shortPrompt: String(row.short_prompt),
      instructions: String(row.instructions),
      enabled: Number(row.enabled) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  saveCustomSkill(raw: AgentCustomSkillInput): AgentCustomSkill {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('技能参数无效');
    const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 32) : '';
    const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 140) : '';
    const shortPrompt = typeof raw.shortPrompt === 'string' ? raw.shortPrompt.trim().slice(0, 1200) : '';
    const instructions = typeof raw.instructions === 'string' ? raw.instructions.trim().slice(0, 3000) : '';
    if (!label) throw new Error('技能名称不能为空');
    if (!instructions) throw new Error('技能工作流指令不能为空');
    const enabled = raw.enabled !== false ? 1 : 0;
    const now = new Date().toISOString();
    const existingId = typeof raw.id === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(raw.id) ? raw.id : '';
    const existing = existingId
      ? this.db.prepare('SELECT id, created_at FROM agent_skills WHERE id = ?').get(existingId)
      : undefined;
    const effectiveShortPrompt = shortPrompt || `请按「${label}」科研工作流处理当前任务。`;
    const effectiveDesc = description || effectiveShortPrompt.slice(0, 60);
    if (existing) {
      this.db.prepare(`
        UPDATE agent_skills
        SET label = ?, description = ?, short_prompt = ?, instructions = ?, enabled = ?, updated_at = ?
        WHERE id = ?
      `).run(label, effectiveDesc, effectiveShortPrompt, instructions, enabled, now, existingId);
      return {
        id: existingId,
        label,
        description: effectiveDesc,
        shortPrompt: effectiveShortPrompt,
        instructions,
        enabled: enabled === 1,
        createdAt: String(existing.created_at),
        updatedAt: now,
      };
    }
    const id = 'skill-' + randomUUID().slice(0, 12);
    this.db.prepare(`
      INSERT INTO agent_skills (id, label, description, short_prompt, instructions, enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, label, effectiveDesc, effectiveShortPrompt, instructions, enabled, now, now);
    return {
      id,
      label,
      description: effectiveDesc,
      shortPrompt: effectiveShortPrompt,
      instructions,
      enabled: enabled === 1,
      createdAt: now,
      updatedAt: now,
    };
  }

  deleteCustomSkill(skillId: string): void {
    if (typeof skillId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(skillId)) return;
    this.db.prepare('DELETE FROM agent_skills WHERE id = ?').run(skillId);
  }

  getMatrix(rawScopeKey: string): AgentMatrixData {
    const scopeKey = normalizeMatrixScopeKey(rawScopeKey);
    const schemaRow = this.db.prepare('SELECT columns_json FROM agent_matrix_schemas WHERE scope_key = ?').get(scopeKey);
    let columns: AgentMatrixColumn[] = DEFAULT_AGENT_MATRIX_COLUMNS.map(c => ({ ...c }));
    if (schemaRow && typeof schemaRow.columns_json === 'string') {
      const parsed = safeJsonParse(schemaRow.columns_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const sanitized = parsed
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
          .map(item => ({
            id: typeof item.id === 'string' && /^[a-zA-Z0-9_-]{1,60}$/.test(item.id) ? item.id : '',
            label: typeof item.label === 'string' ? item.label.trim().slice(0, 40) : '',
            promptHint: typeof item.promptHint === 'string' ? item.promptHint.trim().slice(0, 240) : '',
          }))
          .filter(c => c.id.length > 0 && c.label.length > 0)
          .slice(0, 12);
        if (sanitized.length > 0) columns = sanitized;
      }
    }

    const cellRows = this.db.prepare(`
      SELECT paper_id, column_id, value, pages_json, source, updated_at
      FROM agent_matrix_cells
      WHERE scope_key = ?
      ORDER BY updated_at DESC
    `).all(scopeKey);

    const cells: AgentMatrixCell[] = cellRows.map(row => {
      const parsedPages = typeof row.pages_json === 'string' ? safeJsonParse(row.pages_json) : [];
      return {
        paperId: String(row.paper_id),
        columnId: String(row.column_id),
        value: String(row.value),
        pages: normalizeMatrixPages(parsedPages),
        source: row.source === 'agent' ? 'agent' : 'user',
        updatedAt: String(row.updated_at ?? ''),
      };
    });

    return { scopeKey, columns, cells };
  }

  listAllMatrices(): AgentMatrixData[] {
    const scopeKeys = new Set<string>(['library']);
    const schemaRows = this.db.prepare('SELECT DISTINCT scope_key FROM agent_matrix_schemas').all();
    for (const row of schemaRows) {
      if (typeof row.scope_key === 'string' && row.scope_key) scopeKeys.add(row.scope_key);
    }
    const cellRows = this.db.prepare('SELECT DISTINCT scope_key FROM agent_matrix_cells').all();
    for (const row of cellRows) {
      if (typeof row.scope_key === 'string' && row.scope_key) scopeKeys.add(row.scope_key);
    }
    return [...scopeKeys].map(key => this.getMatrix(key));
  }

  saveMatrixColumns(rawScopeKey: string, rawColumns: AgentMatrixColumn[]): AgentMatrixData {
    const scopeKey = normalizeMatrixScopeKey(rawScopeKey);
    if (!Array.isArray(rawColumns) || rawColumns.length === 0) {
      throw new Error('对比矩阵至少需要保留 1 列');
    }
    const seen = new Set<string>();
    const cleaned: AgentMatrixColumn[] = [];
    for (const item of rawColumns) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const label = typeof item.label === 'string' ? item.label.trim().slice(0, 40) : '';
      if (!label) continue;
      const rawId = typeof item.id === 'string' && /^[a-zA-Z0-9_-]{1,60}$/.test(item.id)
        ? item.id
        : 'col_' + randomUUID().slice(0, 8);
      if (seen.has(rawId)) continue;
      seen.add(rawId);
      const promptHint = typeof item.promptHint === 'string' && item.promptHint.trim()
        ? item.promptHint.trim().slice(0, 240)
        : `提炼该论文在「${label}」维度的关键信息与原文依据`;
      cleaned.push({ id: rawId, label, promptHint });
      if (cleaned.length >= 12) break;
    }
    if (cleaned.length === 0) {
      throw new Error('请至少提供 1 个有效的列名');
    }
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO agent_matrix_schemas (scope_key, columns_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(scope_key) DO UPDATE SET columns_json = excluded.columns_json, updated_at = excluded.updated_at
    `).run(scopeKey, JSON.stringify(cleaned), now);

    // Clean up orphaned cells whose column_id was removed
    const placeholders = cleaned.map(() => '?').join(', ');
    this.db.prepare(
      `DELETE FROM agent_matrix_cells WHERE scope_key = ? AND column_id NOT IN (${placeholders})`,
    ).run(scopeKey, ...cleaned.map(c => c.id));

    return this.getMatrix(scopeKey);
  }

  saveMatrixCell(rawInput: AgentMatrixCellInput, source: 'user' | 'agent' = 'user'): AgentMatrixCell {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw new Error('矩阵单元格参数无效');
    }
    const scopeKey = normalizeMatrixScopeKey(rawInput.scopeKey);
    const paperId = typeof rawInput.paperId === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(rawInput.paperId) ? rawInput.paperId : '';
    const columnId = typeof rawInput.columnId === 'string' && /^[a-zA-Z0-9_-]{1,60}$/.test(rawInput.columnId) ? rawInput.columnId : '';
    if (!paperId || !columnId) throw new Error('矩阵单元格缺少文献或列标识');

    const now = new Date().toISOString();
    const value = typeof rawInput.value === 'string' ? rawInput.value.trim().slice(0, 2000) : '';
    if (!value) {
      this.db.prepare('DELETE FROM agent_matrix_cells WHERE scope_key = ? AND paper_id = ? AND column_id = ?').run(scopeKey, paperId, columnId);
      return { paperId, columnId, value: '', pages: [], source, updatedAt: now };
    }

    const snap = this.deps.library.snapshot();
    const paper = snap.papers.find(p => p.id === paperId);
    const maxPage = paper && paper.pageCount > 0 ? paper.pageCount : 9999;
    const inlinePages: number[] = [];
    const pageRe = /\bp\.(\d{1,4})\b/gi;
    let pm: RegExpExecArray | null;
    while ((pm = pageRe.exec(value)) !== null) {
      inlinePages.push(Number(pm[1]));
    }
    const pages = normalizeMatrixPages([...(Array.isArray(rawInput.pages) ? rawInput.pages : []), ...inlinePages], maxPage);
    this.db.prepare(`
      INSERT INTO agent_matrix_cells (scope_key, paper_id, column_id, value, pages_json, source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(scope_key, paper_id, column_id) DO UPDATE SET
        value = excluded.value,
        pages_json = excluded.pages_json,
        source = excluded.source,
        updated_at = excluded.updated_at
    `).run(scopeKey, paperId, columnId, value, JSON.stringify(pages), source, now);

    return {
      paperId,
      columnId,
      value,
      pages,
      source,
      updatedAt: now,
    };
  }

  async extractMatrixRow(rawScopeKey: string, paperId: string): Promise<AgentMatrixCell[]> {
    const scopeKey = normalizeMatrixScopeKey(rawScopeKey);
    if (typeof paperId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(paperId)) {
      throw new Error('文献标识无效');
    }
    const snap = this.deps.library.snapshot();
    const paper = snap.papers.find(p => p.id === paperId);
    if (!paper) throw new Error('找不到指定的文献');

    const matrix = this.getMatrix(scopeKey);
    const columns = matrix.columns;
    if (columns.length === 0) throw new Error('对比矩阵未配置任何列');

    const resolved = await this.resolveRuntimeConfig();
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(resolved.baseUrl).hostname.toLowerCase());
    if (!resolved.apiKey && !isLocal) {
      throw new Error('请先在「栖研设置」中配置 API 密钥或本机 Ollama 接口');
    }

    const totalPages = paper.pageCount > 0 ? paper.pageCount : 16;
    const maxIndexedPage = Math.min(totalPages, 16);
    let pages = this.deps.library.getIndexedPages(paper.id, 1, maxIndexedPage);
    if (pages.length === 0) {
      try {
        const bytes = this.deps.library.readPdf(paper.id);
        const extracted = await extractPdfPagesRange(bytes, 1, Math.min(totalPages, 8));
        pages = extracted.pages;
      } catch {
        pages = [];
      }
    }

    // Build bounded evidence excerpt (front pages + tail conclusions if long)
    let pageBudget = 16000;
    const excerptParts: string[] = [];
    for (const pg of pages) {
      const cleaned = pg.text.replace(/\s+/g, ' ').trim();
      if (!cleaned) continue;
      const chunk = cleaned.slice(0, Math.min(2200, pageBudget));
      excerptParts.push(`[第 ${pg.page} 页]\n${chunk}`);
      pageBudget -= chunk.length;
      if (pageBudget <= 0) break;
    }

    const paperNotes = snap.notes.filter(n => n.paperId === paper.id).slice(0, 6);
    const paperAnnotations = snap.annotations.filter(a => a.paperId === paper.id).slice(0, 12);
    const notesBlock = [
      ...paperNotes.map(n => `- [笔记] ${n.text.trim().slice(0, 360)}`),
      ...paperAnnotations.map(a => `- [批注 p.${a.page}] ${a.quote.trim().slice(0, 180)}${a.comment ? `（评注：${a.comment.trim().slice(0, 120)}）` : ''}`),
    ].join('\n');

    const title = paper.bibliographicTitle?.trim() || paper.title;
    const colSpec = columns.map(c => `- "${c.id}"（${c.label}）：${c.promptHint}`).join('\n');

    const llmMessages: LlmMessage[] = [
      {
        role: 'system',
        content: [
          '你是严谨的学术文献结构化提炼引擎。请严格依据提供的论文原文与笔记，按指定列提取对比矩阵信息。',
          '要求：',
          '1. 仅输出一个合法的 JSON 对象，不要输出任何额外解释、前缀或后缀。',
          '2. JSON 的顶层键必须精确对应下方列 id，每个键的值为对象：{"value": "精炼中文学术要点（≤120字，保留关键英文术语与具体数值，可在句末附 [p.页码]）", "pages": [页码整数数组]}。',
          '3. 严禁编造原文中不存在的数据或页码；若原文未提及某列内容，请填写 {"value": "原文未明确提及", "pages": []}。',
        ].join('\n'),
      },
      {
        role: 'user',
        content: [
          `【论文信息】`,
          `题名：${title}`,
          `作者：${paper.authors || '未知'}`,
          `年份/期刊：${paper.year ?? '未知'} / ${paper.venue || '未知'}`,
          `页数：${paper.pageCount || '未知'}`,
          '',
          `【需要提炼的列定义】`,
          colSpec,
          '',
          excerptParts.length > 0 ? `【论文原文摘录】\n${excerptParts.join('\n\n')}` : '【论文原文摘录】暂无可读正文（仅可依据题录与用户笔记谨慎填写，未提及项写「原文未明确提及」）。',
          notesBlock ? `\n【用户已有笔记与批注】\n${notesBlock}` : '',
        ].join('\n'),
      },
    ];

    const runState: ActiveRun = {
      runId: 'matrix-' + randomUUID().slice(0, 8),
      sessionId: '',
      model: resolved.model,
      controller: new AbortController(),
      aborted: false,
      streamingText: '',
      streamingReasoning: '',
      toolSteps: [],
      pendingApproval: null,
    };

    const res = await this.callModelStreaming(
      resolved.baseUrl,
      resolved.protocol,
      resolved.model,
      'low',
      resolved.apiKey,
      0.1,
      llmMessages,
      runState,
      () => {},
      () => {},
      null,
    );

    const parsed = extractJsonObject(res.text);
    if (!parsed) {
      throw new Error('模型未能返回可解析的 JSON 矩阵结构，请重试或切换支持结构化输出的模型');
    }

    const savedCells: AgentMatrixCell[] = [];
    for (const col of columns) {
      const rawEntry = parsed[col.id];
      let value = '';
      let rawPages: unknown = [];
      if (typeof rawEntry === 'string') {
        value = rawEntry.trim();
      } else if (rawEntry && typeof rawEntry === 'object' && !Array.isArray(rawEntry)) {
        const rec = rawEntry as { value?: unknown; pages?: unknown };
        value = typeof rec.value === 'string' ? rec.value.trim() : '';
        rawPages = rec.pages;
      }
      if (!value) continue;
      const saved = this.saveMatrixCell({
        scopeKey,
        paperId: paper.id,
        columnId: col.id,
        value,
        pages: Array.isArray(rawPages) ? rawPages.map(Number) : [],
      }, 'agent');
      if (saved) savedCells.push(saved);
    }

    return savedCells;
  }

  private recordWriteUndo(sessionId: string, payload: AgentUndoPayload): string {
    const id = 'undo-' + randomUUID().slice(0, 12);
    this.db.prepare(`
      INSERT INTO agent_write_undos (id, session_id, payload_json, undone, created_at)
      VALUES (?, ?, ?, 0, ?)
    `).run(id, sessionId, JSON.stringify(payload), new Date().toISOString());
    return id;
  }

  undoWrite(undoId: string): AgentUndoResult {
    if (typeof undoId !== 'string' || !/^undo-[a-zA-Z0-9-]{4,40}$/.test(undoId)) {
      throw new Error('撤销标识无效');
    }
    const row = this.db.prepare('SELECT id, session_id, payload_json, undone FROM agent_write_undos WHERE id = ?').get(undoId);
    if (!row) throw new Error('找不到对应的写入记录，无法撤销');
    if (Number(row.undone) === 1) {
      return { undoId, undone: true, summary: '该写入此前已撤销', mutatedLibrary: false };
    }
    const parsed = safeJsonParse(String(row.payload_json)) as Partial<AgentUndoPayload>;
    let mutatedLibrary = false;
    let summary = typeof parsed.summary === 'string' && parsed.summary ? parsed.summary : '已撤销写入操作';

    if (parsed.kind === 'delete_paper_note' && typeof parsed.noteId === 'string') {
      if (!this.deps.library.deleteNote) throw new Error('当前环境不支持撤销删除论文笔记');
      this.deps.library.deleteNote(parsed.noteId);
      mutatedLibrary = true;
    } else if (parsed.kind === 'delete_topic_note' && typeof parsed.topicNoteId === 'string') {
      if (!this.deps.library.deleteTopicNote) throw new Error('当前环境不支持撤销删除专题笔记');
      this.deps.library.deleteTopicNote(parsed.topicNoteId);
      mutatedLibrary = true;
    } else if (parsed.kind === 'restore_paper_org' && typeof parsed.paperId === 'string' && parsed.prev) {
      this.deps.library.updatePaper(parsed.paperId, {
        tags: Array.isArray(parsed.prev.tags) ? parsed.prev.tags : [],
        collectionId: parsed.prev.collectionId ?? null,
        status: parsed.prev.status,
      });
      mutatedLibrary = true;
    } else if (parsed.kind === 'delete_memory' && typeof parsed.memoryId === 'string') {
      this.deleteMemory(parsed.memoryId);
      mutatedLibrary = false;
    } else if (parsed.kind === 'delete_annotation' && typeof parsed.annotationId === 'string') {
      if (!this.deps.library.deleteAnnotation) throw new Error('当前环境不支持撤销 PDF 批注');
      this.deps.library.deleteAnnotation(parsed.annotationId);
      mutatedLibrary = true;
    } else if (
      parsed.kind === 'restore_matrix_cells'
      && typeof parsed.scopeKey === 'string'
      && typeof parsed.paperId === 'string'
      && Array.isArray(parsed.cells)
    ) {
      for (const cell of parsed.cells) {
        if (!cell || typeof cell.columnId !== 'string') continue;
        this.saveMatrixCell(
          { scopeKey: parsed.scopeKey, paperId: parsed.paperId, columnId: cell.columnId, value: cell.value ?? '', pages: Array.isArray(cell.pages) ? cell.pages : [] },
          'user',
        );
      }
      mutatedLibrary = true;
    } else {
      throw new Error('不支持撤销该类型的写入记录');
    }

    this.db.prepare('UPDATE agent_write_undos SET undone = 1 WHERE id = ?').run(undoId);

    // Mark step.undone = true in persisted agent_messages payload for this session
    const sessionId = String(row.session_id);
    const msgRows = this.db.prepare('SELECT id, payload FROM agent_messages WHERE session_id = ?').all(sessionId);
    for (const mRow of msgRows) {
      const msg = safeJsonParse(String(mRow.payload)) as Partial<AgentChatMessage>;
      if (!Array.isArray(msg.toolCalls)) continue;
      let changed = false;
      for (const s of msg.toolCalls) {
        if (s && typeof s === 'object' && s.undoId === undoId) {
          s.undone = true;
          s.resultSummary = summary;
          changed = true;
        }
      }
      if (changed) {
        this.db.prepare('UPDATE agent_messages SET payload = ? WHERE id = ?').run(JSON.stringify(msg), String(mRow.id));
      }
    }

    return { undoId, undone: true, summary, mutatedLibrary };
  }

  /**
   * Whole-page academic layout translator powered by the Research Agent's configured 3-protocol LLM
   * and pinned terminology/preference memories. Translates an entire page in a single structured JSON call.
   */
  async translateDocPage(rawInput: AgentTranslatePageInput, parentRunState?: ActiveRun): Promise<DocTranslatedBlock[]> {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw new Error('整页翻译参数无效');
    }
    const page = Number(rawInput.page);
    if (!Number.isInteger(page) || page < 1 || page > 10000) throw new Error('翻译页码无效');
    if (!Array.isArray(rawInput.blocks) || rawInput.blocks.length === 0) return [];
    const blocks = rawInput.blocks.slice(0, 80);
    const targetLang: 'zh' | 'en' = rawInput.targetLang === 'en' ? 'en' : 'zh';
    const paperTitle = typeof rawInput.paperTitle === 'string' ? rawInput.paperTitle.trim().slice(0, 240) : '';

    const resolved = await this.resolveRuntimeConfig();
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(resolved.baseUrl).hostname.toLowerCase());
    if (!resolved.apiKey && !isLocal) {
      throw new Error('请先在「栖研 → 栖研设置」中配置 API 密钥或本机 Ollama 接口');
    }

    // Inject pinned terminology & writing preference memories for consistent domain translation
    const termMemories = this.listMemories()
      .filter(m => m.pinned && (m.category === 'terminology' || m.category === 'preference'))
      .slice(0, 12);
    const glossaryBlock = termMemories.length > 0
      ? '\n【研究者专业术语与表达约定（请严格遵守）】\n' + termMemories.map(m => `- ${m.title}：${m.content.slice(0, 220)}`).join('\n')
      : '';

    const systemContent = [
      targetLang === 'en'
        ? '你是严谨的顶刊学术论文翻译引擎，负责将科研论文版面文本块精准译为地道学术英文。'
        : '你是严谨的顶刊学术论文翻译引擎，负责将科研论文版面文本块精准译为流畅、专业、精炼的学术简体中文。',
      '【严格版面与学术规范】',
      '1. 仅输出一个合法的 JSON 对象，键为每个输入块的 "id"，值为对应的纯文本译文字符串，严禁输出额外解释或 Markdown 包装以外的文字。',
      '2. 原样保留所有行内数学符号、变量名、缩写与文献编号（如 x_i, f(x), O(N²), [12], Fig. 1→图 1, Table 2→表 2），严禁编造或改写公式含义。',
      '3. 译文需精炼紧凑，自然适配原双栏排版宽度，保持同一页上下文连贯与术语高度一致。',
    ].join('\n') + glossaryBlock;

    // Split dense pages into bounded sub-batches so each LLM request stays fast (<25s) and avoids relay gateway timeouts.
    const batches: Array<typeof blocks> = [];
    let currentBatch: typeof blocks = [];
    let currentChars = 0;
    for (const blk of blocks) {
      const len = Math.min(blk.text.length, 2200);
      if (
        currentBatch.length > 0
        && (currentBatch.length >= DOC_TRANSLATE_BATCH_MAX_BLOCKS || currentChars + len > DOC_TRANSLATE_BATCH_MAX_CHARS)
      ) {
        batches.push(currentBatch);
        currentBatch = [];
        currentChars = 0;
      }
      currentBatch.push(blk);
      currentChars += len;
    }
    if (currentBatch.length > 0) batches.push(currentBatch);

    const runState: ActiveRun = parentRunState ?? {
      runId: 'translate-' + randomUUID().slice(0, 8),
      sessionId: '',
      model: resolved.model,
      controller: new AbortController(),
      aborted: false,
      streamingText: '',
      streamingReasoning: '',
      toolSteps: [],
      pendingApproval: null,
    };

    const translateBatch = async (batch: typeof blocks): Promise<Record<string, unknown>> => {
      const payloadItems = batch.map(b => ({
        id: b.blockId,
        kind: b.kind,
        text: b.text.slice(0, 2200),
      }));
      const llmMessages: LlmMessage[] = [
        { role: 'system', content: systemContent },
        {
          role: 'user',
          content: [
            paperTitle ? `论文题名：${paperTitle}` : '',
            `当前页码：第 ${page} 页（本批 ${payloadItems.length} 个文本块）`,
            '请翻译以下 JSON 数组中的每一个块，并返回 {"<id>": "<译文>"} 格式的 JSON 对象：',
            JSON.stringify(payloadItems),
          ].filter(Boolean).join('\n\n'),
        },
      ];

      const res = await this.callModelStreaming(
        resolved.baseUrl,
        resolved.protocol,
        resolved.model,
        'auto',
        resolved.apiKey,
        0.1,
        llmMessages,
        runState,
        () => {},
        () => {},
        null,
      );
      const parsed = extractJsonObject(res.text);
      if (!parsed) {
        throw new Error('栖研模型未能返回合法的整页 JSON 译文，请重试或切换更稳定的模型');
      }
      return parsed;
    };

    const out: DocTranslatedBlock[] = [];
    for (const batch of batches) {
      if (runState.aborted || runState.controller.signal.aborted) break;
      let parsed: Record<string, unknown>;
      try {
        parsed = await translateBatch(batch);
      } catch (firstErr) {
        if (runState.aborted || runState.controller.signal.aborted) throw firstErr;
        // One automatic retry: if a larger batch timed out or returned truncated JSON, split in half when possible.
        if (batch.length > 3) {
          const mid = Math.ceil(batch.length / 2);
          const left = await translateBatch(batch.slice(0, mid));
          const right = await translateBatch(batch.slice(mid));
          parsed = { ...left, ...right };
        } else {
          parsed = await translateBatch(batch);
        }
      }
      for (const blk of batch) {
        const rawVal = parsed[blk.blockId];
        const translatedText = typeof rawVal === 'string' ? rawVal.trim().slice(0, 4000) : '';
        if (!translatedText) continue;
        out.push({
          blockId: blk.blockId,
          page,
          kind: blk.kind,
          column: blk.column,
          rect: blk.rect,
          fontSizeRatio: blk.fontSizeRatio,
          lineCount: blk.lineCount,
          sourceText: blk.text,
          translatedText,
          ...(blk.isReference ? { isReference: true } : {}),
        });
      }
    }
    return out;
  }

  private readSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM agent_settings WHERE key = ?').get(key);
    return row && typeof row.value === 'string' ? row.value : null;
  }

  private writeSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO agent_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  private async readSecretKey(): Promise<string> {
    if (!this.deps.vault) return '';
    const row = this.db.prepare('SELECT value FROM agent_secrets WHERE key = ?').get('apiKey');
    if (!row || !(row.value instanceof Uint8Array)) return '';
    try {
      return (await this.deps.vault.decrypt(row.value)).trim();
    } catch {
      return '';
    }
  }

  private hasStoredSecretKey(): boolean {
    const row = this.db.prepare('SELECT 1 AS ok FROM agent_secrets WHERE key = ?').get('apiKey');
    return Boolean(row);
  }

  private hasDedicatedAgentConfig(): boolean {
    return this.readSetting('dedicated') === '1' || this.hasStoredSecretKey() || this.readSetting('baseUrl') !== null;
  }

  private readContextPolicy(): {
    contextWindowTokens: number;
    autoCompactThreshold: number;
    writePolicy: AgentWritePolicy;
    workspaceDir: string;
    protectLibrary: boolean;
    commandTimeoutSec: number;
    allowOnlineSearch: boolean;
    researchProfile: string;
  } {
    const windowRaw = this.readSetting('contextWindowTokens');
    const contextWindowTokens = windowRaw !== null ? normalizeContextWindowTokens(windowRaw) : DEFAULT_CONTEXT_WINDOW_TOKENS;
    const thresholdRaw = this.readSetting('autoCompactThreshold');
    const autoCompactThreshold = thresholdRaw !== null ? normalizeAutoCompactThreshold(thresholdRaw) : DEFAULT_AUTO_COMPACT_THRESHOLD;
    const policyRaw = this.readSetting('writePolicy');
    const writePolicy: AgentWritePolicy =
      policyRaw === 'readonly' || policyRaw === 'workspace_auto' || policyRaw === 'full'
        ? policyRaw
        : 'ask';
    const workspaceDir = (this.readSetting('workspaceDir') ?? '').trim();
    const protectLibrary = this.readSetting('protectLibrary') !== '0';
    const timeoutRaw = Number(this.readSetting('commandTimeoutSec'));
    const commandTimeoutSec = Number.isInteger(timeoutRaw) && timeoutRaw >= 10 && timeoutRaw <= 600
      ? timeoutRaw
      : DEFAULT_COMMAND_TIMEOUT_SEC;
    const allowOnlineSearch = this.readSetting('allowOnlineSearch') !== '0';
    const researchProfile = this.readSetting('researchProfile') ?? '';
    return { contextWindowTokens, autoCompactThreshold, writePolicy, workspaceDir, protectLibrary, commandTimeoutSec, allowOnlineSearch, researchProfile };
  }

  private async resolveRuntimeConfig(): Promise<{
    baseUrl: string;
    protocol: AgentApiProtocol;
    model: string;
    reasoningEffort: AgentReasoningEffort;
    allowOnlineSearch: boolean;
    contextWindowTokens: number;
    autoCompactThreshold: number;
    apiKey: string;
    inheritedFromTranslation: boolean;
    temperature: number;
    maxToolRounds: number;
    writePolicy: AgentWritePolicy;
    workspaceDir: string;
    protectLibrary: boolean;
    commandTimeoutSec: number;
    researchProfile: string;
  }> {
    const tempRaw = Number(this.readSetting('temperature'));
    const temperature = Number.isFinite(tempRaw) ? Math.max(0, Math.min(1, Math.round(tempRaw * 100) / 100)) : DEFAULT_TEMPERATURE;
    const roundsRaw = Number(this.readSetting('maxToolRounds'));
    const maxToolRounds = Number.isInteger(roundsRaw) && roundsRaw >= 1 && roundsRaw <= 24 ? roundsRaw : DEFAULT_MAX_TOOL_ROUNDS;
    const {
      contextWindowTokens, autoCompactThreshold, writePolicy, workspaceDir,
      protectLibrary, commandTimeoutSec, allowOnlineSearch, researchProfile,
    } = this.readContextPolicy();
    const protocol = normalizeAgentProtocol(this.readSetting('protocol'));
    const reasoningEffort = normalizeReasoningEffort(this.readSetting('reasoningEffort'));

    if (this.hasDedicatedAgentConfig()) {
      const baseUrl = validateAiBaseUrl(this.readSetting('baseUrl') || DEFAULT_BASE_URL);
      const model = this.readSetting('model') || DEFAULT_MODEL;
      const apiKey = await this.readSecretKey();
      return {
        baseUrl, protocol, model, reasoningEffort, allowOnlineSearch, contextWindowTokens, autoCompactThreshold,
        apiKey, inheritedFromTranslation: false, temperature, maxToolRounds, writePolicy, workspaceDir,
        protectLibrary, commandTimeoutSec, researchProfile,
      };
    }

    const fallback = await this.deps.getAiCredentials();
    const baseUrl = validateAiBaseUrl(fallback.baseUrl?.trim() || DEFAULT_BASE_URL);
    const model = fallback.model?.trim() || DEFAULT_MODEL;
    const apiKey = fallback.apiKey?.trim() ?? '';
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(baseUrl).hostname.toLowerCase());
    const inherited = Boolean(apiKey || (fallback.baseUrl && isLocal));
    return {
      baseUrl, protocol, model, reasoningEffort, allowOnlineSearch, contextWindowTokens, autoCompactThreshold,
      apiKey, inheritedFromTranslation: inherited, temperature, maxToolRounds, writePolicy, workspaceDir,
      protectLibrary, commandTimeoutSec, researchProfile,
    };
  }

  private readAvailableModels(activeModel: string): string[] {
    const raw = this.readSetting('availableModels');
    const parsed = raw ? safeJsonParse(raw) : null;
    const list = sanitizeModelList(parsed, activeModel);
    return list;
  }

  async getSettings(): Promise<AgentSettings> {
    const resolved = await this.resolveRuntimeConfig();
    const secureStorageAvailable = this.deps.vault ? await this.deps.vault.available().catch(() => false) : false;
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(resolved.baseUrl).hostname.toLowerCase());
    const availableModels = this.readAvailableModels(resolved.model);
    return {
      baseUrl: resolved.baseUrl,
      protocol: resolved.protocol,
      model: resolved.model,
      availableModels,
      reasoningEffort: resolved.reasoningEffort,
      allowOnlineSearch: resolved.allowOnlineSearch,
      contextWindowTokens: resolved.contextWindowTokens,
      autoCompactThreshold: resolved.autoCompactThreshold,
      configured: Boolean(resolved.apiKey || isLocal),
      apiKeySet: Boolean(resolved.apiKey),
      inheritedFromTranslation: resolved.inheritedFromTranslation,
      temperature: resolved.temperature,
      maxToolRounds: resolved.maxToolRounds,
      writePolicy: resolved.writePolicy,
      workspaceDir: resolved.workspaceDir,
      protectLibrary: resolved.protectLibrary,
      commandTimeoutSec: resolved.commandTimeoutSec,
      researchProfile: resolved.researchProfile,
      secureStorageAvailable,
    };
  }

  async updateSettings(rawPatch: AgentSettingsPatch): Promise<AgentSettings> {
    if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
      throw new Error('Agent 设置参数无效');
    }
    if (typeof rawPatch.baseUrl === 'string') {
      const normalized = validateAiBaseUrl(rawPatch.baseUrl);
      this.writeSetting('baseUrl', normalized);
      this.writeSetting('dedicated', '1');
    }
    if (rawPatch.protocol !== undefined) {
      if (rawPatch.protocol !== 'openai-chat' && rawPatch.protocol !== 'openai-responses' && rawPatch.protocol !== 'anthropic-messages') {
        throw new Error('不支持的 API 协议类型');
      }
      this.writeSetting('protocol', rawPatch.protocol);
      this.writeSetting('dedicated', '1');
    }
    if (rawPatch.reasoningEffort !== undefined) {
      if (rawPatch.reasoningEffort !== 'auto' && rawPatch.reasoningEffort !== 'low' && rawPatch.reasoningEffort !== 'medium' && rawPatch.reasoningEffort !== 'high') {
        throw new Error('不支持的思考强度等级');
      }
      this.writeSetting('reasoningEffort', rawPatch.reasoningEffort);
    }
    if (typeof rawPatch.allowOnlineSearch === 'boolean') {
      this.writeSetting('allowOnlineSearch', rawPatch.allowOnlineSearch ? '1' : '0');
    }
    if (typeof rawPatch.contextWindowTokens === 'number' && Number.isFinite(rawPatch.contextWindowTokens)) {
      this.writeSetting('contextWindowTokens', String(normalizeContextWindowTokens(rawPatch.contextWindowTokens)));
    }
    if (typeof rawPatch.autoCompactThreshold === 'number' && Number.isFinite(rawPatch.autoCompactThreshold)) {
      this.writeSetting('autoCompactThreshold', String(normalizeAutoCompactThreshold(rawPatch.autoCompactThreshold)));
    }
    let nextActiveModel: string | null = null;
    if (typeof rawPatch.model === 'string') {
      const model = rawPatch.model.trim().slice(0, 160);
      if (!model) throw new Error('模型名称不能为空');
      nextActiveModel = model;
      this.writeSetting('model', model);
      this.writeSetting('dedicated', '1');
    }
    if (Array.isArray(rawPatch.availableModels)) {
      const currentActive = nextActiveModel ?? this.readSetting('model') ?? DEFAULT_MODEL;
      const cleaned = sanitizeModelList(rawPatch.availableModels, currentActive);
      this.writeSetting('availableModels', JSON.stringify(cleaned));
      this.writeSetting('dedicated', '1');
    } else if (nextActiveModel) {
      const existingRaw = this.readSetting('availableModels');
      if (existingRaw) {
        const merged = sanitizeModelList(safeJsonParse(existingRaw), nextActiveModel);
        this.writeSetting('availableModels', JSON.stringify(merged));
      }
    }
    if (rawPatch.clearApiKey === true) {
      this.db.prepare('DELETE FROM agent_secrets WHERE key = ?').run('apiKey');
      this.writeSetting('dedicated', '1');
    } else if (typeof rawPatch.apiKey === 'string' && rawPatch.apiKey.trim()) {
      const key = rawPatch.apiKey.trim();
      if (key.length > 512) throw new Error('API Key 长度超出限制');
      if (!this.deps.vault || !(await this.deps.vault.available().catch(() => false))) {
        throw new Error('当前系统安全存储不可用，无法加密保存 Agent API Key');
      }
      const encrypted = await this.deps.vault.encrypt(key);
      this.db.prepare('INSERT INTO agent_secrets (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('apiKey', encrypted);
      this.writeSetting('dedicated', '1');
    }
    if (typeof rawPatch.temperature === 'number' && Number.isFinite(rawPatch.temperature)) {
      const clamped = Math.max(0, Math.min(1, Math.round(rawPatch.temperature * 100) / 100));
      this.writeSetting('temperature', String(clamped));
    }
    if (typeof rawPatch.maxToolRounds === 'number' && Number.isInteger(rawPatch.maxToolRounds)) {
      const clamped = Math.max(1, Math.min(24, rawPatch.maxToolRounds));
      this.writeSetting('maxToolRounds', String(clamped));
    }
    if (
      rawPatch.writePolicy === 'ask'
      || rawPatch.writePolicy === 'readonly'
      || rawPatch.writePolicy === 'workspace_auto'
      || rawPatch.writePolicy === 'full'
    ) {
      this.writeSetting('writePolicy', rawPatch.writePolicy);
    }
    if (typeof rawPatch.workspaceDir === 'string') {
      const cleaned = rawPatch.workspaceDir.trim().slice(0, 600);
      if (cleaned.includes('\0') || /[\r\n]/.test(cleaned)) {
        throw new Error('工作区路径包含非法字符');
      }
      this.writeSetting('workspaceDir', cleaned);
    }
    if (typeof rawPatch.protectLibrary === 'boolean') {
      this.writeSetting('protectLibrary', rawPatch.protectLibrary ? '1' : '0');
    }
    if (typeof rawPatch.commandTimeoutSec === 'number' && Number.isInteger(rawPatch.commandTimeoutSec)) {
      const clamped = Math.max(10, Math.min(600, rawPatch.commandTimeoutSec));
      this.writeSetting('commandTimeoutSec', String(clamped));
    }
    if (typeof rawPatch.researchProfile === 'string') {
      this.writeSetting('researchProfile', rawPatch.researchProfile.trim().slice(0, 1500));
    }
    return this.getSettings();
  }

  async fetchModels(input?: AgentFetchModelsInput): Promise<AgentModelOption[]> {
    const resolved = await this.resolveRuntimeConfig();
    const baseUrl = input?.baseUrl?.trim() ? validateAiBaseUrl(input.baseUrl) : resolved.baseUrl;
    const protocol = input?.protocol ? normalizeAgentProtocol(input.protocol) : resolved.protocol;
    const apiKey = input?.apiKey?.trim() || resolved.apiKey;
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(baseUrl).hostname.toLowerCase());
    if (!apiKey && !isLocal) {
      throw new Error('请先填写 API Key（或切换至本机 Ollama）后再获取模型列表');
    }

    const endpoint = resolveModelsEndpoint(baseUrl);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (protocol === 'anthropic-messages') {
      headers['anthropic-version'] = '2023-06-01';
      if (apiKey) {
        headers['x-api-key'] = apiKey;
        headers['Authorization'] = 'Bearer ' + apiKey;
      }
    } else if (apiKey) {
      headers['Authorization'] = 'Bearer ' + apiKey;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODELS_TIMEOUT_MS);
    const fetchFn = this.deps.fetchImpl ?? fetch;
    try {
      const response = await fetchFn(endpoint, { method: 'GET', headers, signal: controller.signal });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new Error(`鉴权失败（HTTP ${response.status}），请检查 API Key 是否正确`);
        }
        throw new Error(`获取模型列表失败（HTTP ${response.status}），该服务商可能不支持 /models，请直接手动输入模型名`);
      }
      const raw = await response.text();
      const parsed = safeJsonParse(raw) as {
        data?: Array<{ id?: unknown; owned_by?: unknown }>;
        models?: Array<{ id?: unknown; name?: unknown }>;
      };
      const options: AgentModelOption[] = [];
      const seen = new Set<string>();
      const push = (id: unknown, ownedBy?: unknown) => {
        if (typeof id !== 'string') return;
        const clean = id.trim();
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        options.push({
          id: clean,
          ...(typeof ownedBy === 'string' && ownedBy.trim() ? { ownedBy: ownedBy.trim() } : {}),
        });
      };
      if (Array.isArray(parsed.data)) {
        for (const item of parsed.data) push(item?.id, item?.owned_by);
      } else if (Array.isArray(parsed.models)) {
        for (const item of parsed.models) push(item?.id ?? item?.name);
      }
      options.sort((a, b) => a.id.localeCompare(b.id));
      if (!options.length) {
        throw new Error('接口返回成功但未列出可用模型，请直接手动输入模型名称');
      }
      return options.slice(0, 300);
    } catch (cause) {
      if (controller.signal.aborted) throw new Error('获取模型列表超时（>15s），请检查网络或代理');
      if (cause instanceof Error && /鉴权|HTTP|模型|API Key|超时|地址/.test(cause.message)) throw cause;
      throw new Error('无法连接到模型接口，请检查 Base URL、网络或系统代理');
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(input?: AgentFetchModelsInput): Promise<AgentConnectionTestResult> {
    const resolved = await this.resolveRuntimeConfig();
    const baseUrl = input?.baseUrl?.trim() ? validateAiBaseUrl(input.baseUrl) : resolved.baseUrl;
    const protocol = input?.protocol ? normalizeAgentProtocol(input.protocol) : resolved.protocol;
    const model = input?.model?.trim() || resolved.model;
    const apiKey = input?.apiKey?.trim() || resolved.apiKey;
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(baseUrl).hostname.toLowerCase());
    if (!apiKey && !isLocal) {
      throw new Error('请先填写 API Key 再测试连接');
    }
    const req = buildConnectionTestRequest(baseUrl, protocol, model, apiKey);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODELS_TIMEOUT_MS);
    const fetchFn = this.deps.fetchImpl ?? fetch;
    const started = Date.now();
    try {
      const response = await fetchFn(req.endpoint, {
        method: 'POST',
        headers: req.headers,
        body: req.body,
        signal: controller.signal,
      });
      const durationMs = Date.now() - started;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new Error(`鉴权失败（HTTP ${response.status}），请检查 API Key`);
        }
        if (response.status === 404) {
          throw new Error(`模型或接口不存在（HTTP 404），请确认模型名“${model}”与 Base URL`);
        }
        throw new Error(`连接测试失败（HTTP ${response.status}）`);
      }
      return {
        ok: true,
        model,
        durationMs,
        message: `连通成功 · 模型 ${model} · 响应 ${durationMs}ms`,
      };
    } catch (cause) {
      if (controller.signal.aborted) throw new Error('测试连接超时（>15s），请检查网络或代理');
      if (cause instanceof Error && /鉴权|HTTP|模型|API Key|超时|地址/.test(cause.message)) throw cause;
      throw new Error('无法连接到该 AI 接口，请检查 Base URL 与网络代理');
    } finally {
      clearTimeout(timer);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const run of this.runs.values()) {
      run.aborted = true;
      run.controller.abort();
      run.pendingApproval?.resolve(false);
    }
    this.runs.clear();
    this.db.close();
  }

  listSessions(): AgentSessionSummary[] {
    const rows = this.db.prepare(`
      SELECT s.id, s.title, s.scope_json, s.created_at, s.updated_at,
        (SELECT COUNT(*) FROM agent_messages m WHERE m.session_id = s.id) AS message_count
      FROM agent_sessions s
      ORDER BY s.updated_at DESC
      LIMIT 60
    `).all();
    return rows.map(row => ({
      id: String(row.id),
      title: String(row.title),
      scope: validateScope(safeJsonParse(String(row.scope_json))),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      messageCount: Number(row.message_count) || 0,
    }));
  }

  private readSessionCompaction(sessionId: string): AgentSessionCompaction | null {
    const row = this.db.prepare(
      'SELECT summary, compacted_through_seq, compacted_count, model, updated_at FROM agent_session_compactions WHERE session_id = ?',
    ).get(sessionId);
    if (!row) return null;
    const summary = String(row.summary ?? '').trim();
    if (!summary) return null;
    return {
      summary,
      compactedThroughSeq: Number(row.compacted_through_seq) || 0,
      compactedMessageCount: Number(row.compacted_count) || 0,
      updatedAt: String(row.updated_at ?? ''),
      ...(row.model ? { model: String(row.model) } : {}),
    };
  }

  private computeSessionContextUsage(
    scope: AgentScope,
    messages: readonly AgentChatMessage[],
    compaction: AgentSessionCompaction | null,
    skillId?: string,
  ): AgentContextUsage {
    const policy = this.readContextPolicy();
    const systemPrompt = this.buildSystemPrompt(
      scope,
      skillId,
      policy.researchProfile,
      policy.writePolicy,
      policy.allowOnlineSearch,
      policy.workspaceDir,
    );
    const systemTokens = estimateAgentTokens(systemPrompt) + 380; // reserve modest overhead for tool schemas
    const summaryTokens = compaction?.summary ? estimateAgentTokens(compaction.summary) + 40 : 0;
    const compactedThroughSeq = compaction?.compactedThroughSeq ?? 0;

    let historyTokens = 0;
    let activeMessagesCount = 0;
    let compactedMessagesCount = 0;
    for (const msg of messages) {
      const seq = msg.seq ?? 0;
      if (compactedThroughSeq > 0 && seq > 0 && seq <= compactedThroughSeq) {
        compactedMessagesCount++;
      } else {
        activeMessagesCount++;
        const imgTokens = (msg.images?.length ?? 0) * TOKENS_PER_IMAGE_ESTIMATE;
        historyTokens += estimateAgentTokens(msg.content.slice(0, 12000)) + imgTokens + 16;
      }
    }
    const estimatedTokens = systemTokens + summaryTokens + historyTokens;
    const maxTokens = policy.contextWindowTokens;
    const ratio = maxTokens > 0 ? Math.round((estimatedTokens / maxTokens) * 1000) / 1000 : 0;

    return {
      estimatedTokens,
      maxTokens,
      ratio,
      systemTokens,
      summaryTokens,
      historyTokens,
      activeMessagesCount,
      compactedMessagesCount,
      totalMessagesCount: messages.length,
      autoCompactThreshold: policy.autoCompactThreshold,
    };
  }

  getSession(sessionId: string): AgentSessionDetail | null {
    if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(sessionId)) return null;
    const row = this.db.prepare('SELECT id, title, scope_json, created_at, updated_at FROM agent_sessions WHERE id = ?').get(sessionId);
    if (!row) return null;
    const msgRows = this.db.prepare('SELECT seq, payload FROM agent_messages WHERE session_id = ? ORDER BY seq ASC').all(sessionId);
    const messages: AgentChatMessage[] = [];
    for (const r of msgRows) {
      const parsed = safeJsonParse(String(r.payload)) as AgentChatMessage | null;
      if (!parsed || typeof parsed.id !== 'string' || (parsed.role !== 'user' && parsed.role !== 'assistant')) continue;
      messages.push({ ...parsed, seq: Number(r.seq) });
    }
    const scope = validateScope(safeJsonParse(String(row.scope_json)));
    const compaction = this.readSessionCompaction(sessionId);
    const contextUsage = this.computeSessionContextUsage(scope, messages, compaction);
    let activeRun: AgentActiveRunSnapshot | null = null;
    for (const run of this.runs.values()) {
      if (run.sessionId === sessionId && !run.aborted) {
        activeRun = {
          runId: run.runId,
          sessionId: run.sessionId,
          model: run.model,
          streamingText: run.streamingText,
          streamingReasoning: run.streamingReasoning,
          toolCalls: run.toolSteps.map(s => ({ ...s })),
          pendingApproval: run.pendingApproval?.meta ?? null,
        };
        break;
      }
    }
    return {
      id: String(row.id),
      title: String(row.title),
      scope,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      messageCount: messages.length,
      messages,
      compaction,
      contextUsage,
      activeRun,
    };
  }

  async compactSession(sessionId: string, opts?: { runState?: ActiveRun }): Promise<AgentCompactResult> {
    if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(sessionId)) {
      throw new Error('会话 ID 无效');
    }
    const session = this.getSession(sessionId);
    if (!session) throw new Error('目标会话不存在');

    const prevCompaction = session.compaction ?? null;
    const prevThroughSeq = prevCompaction?.compactedThroughSeq ?? 0;
    const beforeUsage = session.contextUsage ?? this.computeSessionContextUsage(session.scope, session.messages, prevCompaction);

    const activeMessages = session.messages.filter(m => (m.seq ?? 0) > prevThroughSeq);
    if (activeMessages.length <= KEEP_RECENT_MESSAGES + 1) {
      return {
        sessionId,
        compacted: false,
        message: `当前活跃对话仅 ${activeMessages.length} 条（至少保留最近 ${KEEP_RECENT_MESSAGES} 条完整原文），暂无需压缩`,
        compaction: prevCompaction,
        contextUsage: beforeUsage,
      };
    }

    const runtime = await this.resolveRuntimeConfig();
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(runtime.baseUrl).hostname.toLowerCase());
    if (!runtime.apiKey && !isLocal) {
      throw new Error('尚未配置栖研模型密钥，无法调用模型压缩上下文');
    }

    const toFold = activeMessages.slice(0, activeMessages.length - KEEP_RECENT_MESSAGES);
    const newThroughSeq = toFold[toFold.length - 1]?.seq ?? prevThroughSeq;
    const totalCompactedCount = session.messages.filter(m => (m.seq ?? 0) <= newThroughSeq).length;

    const transcriptParts: string[] = [];
    let budgetChars = 36000;
    if (prevCompaction?.summary) {
      const prevBlock = `【此前已压缩摘要】\n${prevCompaction.summary.slice(0, 8000)}`;
      transcriptParts.push(prevBlock);
      budgetChars -= prevBlock.length;
    }
    for (const msg of toFold) {
      const roleLabel = msg.role === 'user' ? '研究者' : '科研助手';
      const body = msg.content.slice(0, 4500);
      const piece = `[#${msg.seq ?? '?'} ${roleLabel}]\n${body}`;
      if (piece.length > budgetChars && transcriptParts.length > 0) break;
      transcriptParts.push(piece);
      budgetChars -= piece.length;
    }

    const compactMessages: LlmMessage[] = [
      {
        role: 'system',
        content: [
          '你是科研对话上下文压缩器。请将历史科研对话提炼为结构化、高保真的中文研究摘要，供后续多轮科研分析无缝接续。',
          '必须严格保留：',
          '1) 当前研究目标、限定范围与已确定的关键约束；',
          '2) 已查证过的论文（尽量保留 paperId 与题名）及所有重要的 [p.X] / [paper:<id>|p.X] 原文页码出处；',
          '3) 核心实验指标、基线对比结论、公式/方法要点与审稿质疑；',
          '4) 已落库的笔记/记忆操作结果，以及尚未完成或待继续追问的问题。',
          '输出控制在 600–1400 字以内，条理清晰、禁止编造原文未出现的数据。',
        ].join('\n'),
      },
      {
        role: 'user',
        content: `请压缩以下早期科研对话内容：\n\n${transcriptParts.join('\n\n---\n\n')}`,
      },
    ];

    const runState: ActiveRun = opts?.runState ?? {
      runId: 'compact-' + randomUUID().slice(0, 8),
      sessionId,
      model: runtime.model,
      controller: new AbortController(),
      aborted: false,
      streamingText: '',
      streamingReasoning: '',
      toolSteps: [],
      pendingApproval: null,
    };
    const turn = await this.callModelStreaming(
      runtime.baseUrl,
      runtime.protocol,
      runtime.model,
      'low',
      runtime.apiKey,
      0.1,
      compactMessages,
      runState,
      () => undefined,
      () => undefined,
      null,
    );

    const summary = turn.text.trim().slice(0, 6000);
    if (!summary) throw new Error('模型未返回有效的压缩摘要');

    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO agent_session_compactions (session_id, summary, compacted_through_seq, compacted_count, model, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        summary = excluded.summary,
        compacted_through_seq = excluded.compacted_through_seq,
        compacted_count = excluded.compacted_count,
        model = excluded.model,
        updated_at = excluded.updated_at
    `).run(sessionId, summary, newThroughSeq, totalCompactedCount, runtime.model, now);

    const compaction: AgentSessionCompaction = {
      summary,
      compactedThroughSeq: newThroughSeq,
      compactedMessageCount: totalCompactedCount,
      updatedAt: now,
      model: runtime.model,
    };
    const afterUsage = this.computeSessionContextUsage(session.scope, session.messages, compaction);
    const savedTokens = Math.max(0, beforeUsage.estimatedTokens - afterUsage.estimatedTokens);
    return {
      sessionId,
      compacted: true,
      message: `已压缩 ${toFold.length} 条早期消息（累计折叠 ${totalCompactedCount} 条），释放约 ${formatTokenCount(savedTokens)} tokens`,
      compaction,
      contextUsage: afterUsage,
    };
  }

  deleteSession(sessionId: string): void {
    if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(sessionId)) return;
    this.db.prepare('DELETE FROM agent_sessions WHERE id = ?').run(sessionId);
  }

  resolveApproval(decision: AgentApprovalDecision): void {
    if (!decision || typeof decision !== 'object') return;
    const run = this.runs.get(decision.runId);
    if (!run?.pendingApproval || run.pendingApproval.approvalId !== decision.approvalId) return;
    const pending = run.pendingApproval;
    run.pendingApproval = null;
    pending.resolve(Boolean(decision.approved));
  }

  abortRun(runId: string): void {
    const run = this.runs.get(runId);
    if (!run) return;
    run.aborted = true;
    run.controller.abort();
    if (run.pendingApproval) {
      const pending = run.pendingApproval;
      run.pendingApproval = null;
      pending.resolve(false);
    }
  }

  async startRun(rawRequest: AgentSendRequest): Promise<{ runId: string; sessionId: string }> {
    if (!rawRequest || typeof rawRequest !== 'object') throw new Error('智能体请求参数无效');
    const messageText = typeof rawRequest.message === 'string' ? rawRequest.message.trim().slice(0, 6000) : '';
    const msgImages = validateAgentImages(rawRequest.images);
    if (!messageText && msgImages.length === 0) throw new Error('请输入你想让栖研执行的任务或问题');
    const effectiveMessage = messageText || '请结合附带的图片进行专业科研解读并指出关键信息。';
    const scope = validateScope(rawRequest.scope);
    const skillId = validateSkillId(rawRequest.skillId);
    const mentions = this.validateMentions(rawRequest.mentions);

    const runtime = await this.resolveRuntimeConfig();
    const {
      baseUrl, protocol, model, reasoningEffort, allowOnlineSearch,
      contextWindowTokens, autoCompactThreshold, apiKey, temperature, maxToolRounds,
      writePolicy, workspaceDir, protectLibrary, commandTimeoutSec, researchProfile,
    } = runtime;
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(baseUrl).hostname.toLowerCase());
    if (!apiKey && !isLocal) {
      throw new Error('尚未配置栖研模型密钥，请点击右上角「栖研设置」配置接口与密钥');
    }

    const now = new Date().toISOString();
    let sessionId = typeof rawRequest.sessionId === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(rawRequest.sessionId)
      ? rawRequest.sessionId
      : '';
    let session = sessionId ? this.getSession(sessionId) : null;
    if (!session) {
      sessionId = randomUUID();
      const title = effectiveMessage.replace(/\s+/g, ' ').slice(0, 38) || '科研对话';
      this.db.prepare('INSERT INTO agent_sessions (id, title, scope_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(sessionId, title, JSON.stringify(scope), now, now);
      session = this.getSession(sessionId)!;
    } else {
      this.db.prepare('UPDATE agent_sessions SET scope_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(scope), now, sessionId);
    }

    const userMessage: AgentChatMessage = {
      id: randomUUID(),
      role: 'user',
      content: effectiveMessage,
      createdAt: now,
      ...(skillId ? { skillId } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(msgImages.length > 0 ? { images: msgImages } : {}),
    };
    this.appendMessage(sessionId, userMessage);

    const runId = randomUUID();
    const runState: ActiveRun = {
      runId,
      sessionId,
      model,
      controller: new AbortController(),
      aborted: false,
      streamingText: '',
      streamingReasoning: '',
      toolSteps: [],
      pendingApproval: null,
    };
    this.runs.set(runId, runState);

    this.deps.emit({ type: 'run_started', runId, sessionId, model, userMessage });

    // Execute loop asynchronously so invoke returns { runId, sessionId } immediately while events stream.
    void this.executeLoop(runId, sessionId, scope, skillId, mentions, {
      baseUrl, protocol, model, reasoningEffort, allowOnlineSearch,
      contextWindowTokens, autoCompactThreshold, apiKey, temperature, maxToolRounds,
      writePolicy, workspaceDir, protectLibrary, commandTimeoutSec, researchProfile,
    }, runState);
    return { runId, sessionId };
  }

  private validateMentions(raw: unknown): AgentMentionRef[] {
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const snap = this.deps.library.snapshot();
    const papersById = new Map(snap.papers.map(p => [p.id, p]));
    const colsById = new Map(snap.collections.map(c => [c.id, c]));
    const out: AgentMentionRef[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { kind?: unknown; id?: unknown };
      if (typeof obj.id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(obj.id)) continue;
      if (obj.kind === 'paper') {
        const paper = papersById.get(obj.id);
        if (!paper) continue;
        const key = `paper:${paper.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind: 'paper', id: paper.id, label: (paper.bibliographicTitle?.trim() || paper.title).slice(0, 120) });
      } else if (obj.kind === 'collection') {
        const col = colsById.get(obj.id);
        if (!col) continue;
        const key = `collection:${col.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind: 'collection', id: col.id, label: col.name.slice(0, 80) });
      }
      if (out.length >= 12) break;
    }
    return out;
  }

  private appendMessage(sessionId: string, message: AgentChatMessage): void {
    const seqRow = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM agent_messages WHERE session_id = ?').get(sessionId);
    const nextSeq = (Number(seqRow?.max_seq) || 0) + 1;
    message.seq = nextSeq;
    this.db.prepare('INSERT INTO agent_messages (id, session_id, seq, payload, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(message.id, sessionId, nextSeq, JSON.stringify(message), message.createdAt);
    this.db.prepare('UPDATE agent_sessions SET updated_at = ? WHERE id = ?').run(message.createdAt, sessionId);
  }

  private resolveSkillInstructions(skillId: string | undefined): { label: string; instructions: string } | null {
    if (!skillId) return null;
    const builtIn = AGENT_SKILLS.find(s => s.id === skillId);
    if (builtIn) return { label: builtIn.label, instructions: builtIn.instructions };
    const custom = this.listCustomSkills().find(s => s.id === skillId && s.enabled);
    if (custom) return { label: custom.label, instructions: custom.instructions };
    return null;
  }

  private buildPinnedMemoriesBlock(skillId?: string): string {
    const all = this.listMemories();
    if (!all.length) return '';
    const writingFocused = skillId === 'sci-polish' || skillId === 'literature-review' || skillId === 'storm-review';
    const pinned = all.filter(m => m.pinned);
    if (writingFocused) {
      const rank = (cat: AgentMemoryCategory) => (cat === 'preference' ? 0 : cat === 'terminology' ? 1 : cat === 'finding' ? 2 : 3);
      pinned.sort((a, b) => rank(a.category) - rank(b.category));
    }
    const archivedCount = all.length - pinned.length;
    const catNames: Record<AgentMemoryCategory, string> = {
      profile: '研究背景',
      finding: '课题结论',
      preference: '写作偏好',
      terminology: '术语约定',
    };
    const lines: string[] = [];
    let budget = 3600;
    for (const mem of pinned.slice(0, 14)) {
      const entry = `- [${catNames[mem.category]}] ${mem.title}：${mem.content}`;
      if (entry.length > budget) break;
      lines.push(entry);
      budget -= entry.length;
    }
    if (!lines.length && archivedCount === 0) return '';
    const suffix = archivedCount > 0
      ? `\n（另有 ${archivedCount} 条归档记忆可按需调用 search_research_memory 检索，或调用 search_knowledge_base 跨源检索）`
      : '';
    return `\n\n【长期科研记忆与写作风格规范（用户核准置顶）】\n${lines.join('\n')}${suffix}`;
  }

  private buildMentionsBlock(mentions: readonly AgentMentionRef[] | undefined): string {
    if (!mentions || mentions.length === 0) return '';
    const snap = this.deps.library.snapshot();
    const lines: string[] = [];
    for (const m of mentions) {
      if (m.kind === 'paper') {
        const p = snap.papers.find(item => item.id === m.id);
        if (!p) continue;
        const title = p.bibliographicTitle?.trim() || p.title;
        lines.push(`- [论文] paperId=${p.id} | 《${title}》 | 作者：${p.authors || '未知'} | 年份：${p.year ?? '未知'} | 页数：${p.pageCount || '未知'}`);
      } else {
        const col = snap.collections.find(c => c.id === m.id);
        if (!col) continue;
        const members = snap.papers.filter(p => p.collectionId === col.id);
        const preview = members.slice(0, 8).map(p => `${p.id}(《${(p.bibliographicTitle?.trim() || p.title).slice(0, 32)}》)`).join('、');
        lines.push(`- [专题] collectionId=${col.id} | 「${col.name}」（共 ${members.length} 篇${preview ? `：${preview}` : ''}）`);
      }
    }
    if (lines.length === 0) return '';
    return `\n\n【本轮 @ 明确指定的对比/研读对象】\n用户在提问中明确 @ 指定了以下对象，请优先围绕这些文献直接调用 read_paper_pages(paperId=...)、read_paper_notes_and_annotations 或 search_fulltext 进行横向对比或精读查证，每条结论务必附 [paper:<paperId>|p.页码]：\n${lines.join('\n')}`;
  }

  private buildSystemPrompt(
    scope: AgentScope,
    skillId: string | undefined,
    researchProfile: string,
    writePolicy: AgentWritePolicy,
    allowOnlineSearch: boolean,
    workspaceDir = '',
    mentions?: readonly AgentMentionRef[],
  ): string {
    const snap = this.deps.library.snapshot();
    let scopeContext = `当前工作范围：全部本地文献库（共 ${snap.papers.length} 篇论文，${snap.collections.length} 个研究专题）。`;
    if (scope.kind === 'paper') {
      const p = snap.papers.find(item => item.id === scope.paperId);
      if (p) {
        const title = p.bibliographicTitle?.trim() || p.title;
        scopeContext = `当前聚焦单篇论文：\n- paperId: ${p.id}\n- 题名：${title}\n- 作者：${p.authors || '未知'}\n- 年份/来源：${p.year ?? '未知'} / ${p.venue || '未知'}\n- 页数：${p.pageCount || '未知'}\n请优先针对该论文调用 read_paper_pages(paperId="${p.id}", ...) 或 read_paper_notes_and_annotations(paperId="${p.id}") 查证原文。`;
      }
    } else if (scope.kind === 'collection') {
      const col = snap.collections.find(c => c.id === scope.collectionId);
      const count = snap.papers.filter(p => p.collectionId === scope.collectionId).length;
      if (col) {
        scopeContext = `当前聚焦研究专题：「${col.name}」（collectionId: ${col.id}，共 ${count} 篇论文）。请优先在该专题内检索与阅读文献。`;
      }
    }

    const profileBlock = researchProfile.trim()
      ? `\n\n【研究者画像与偏好】\n${researchProfile.trim()}`
      : '';
    const memoryBlock = this.buildPinnedMemoriesBlock(skillId);
    const mentionsBlock = this.buildMentionsBlock(mentions);
    const resolvedSkill = this.resolveSkillInstructions(skillId);
    const skillBlock = resolvedSkill
      ? `\n\n【已启用科研技能：${resolvedSkill.label}】\n${resolvedSkill.instructions}`
      : '';
    const writeRule =
      writePolicy === 'readonly'
        ? '3. 当前为【纯只读模式】：禁止调用任何写入或命令执行工具，仅以高质量 Markdown 文本呈现结果。'
        : writePolicy === 'workspace_auto'
          ? '3. 当前为【工作区自动模式】：工作区内文件读写、写笔记及常规科研命令（python/xelatex/pdflatex/node/java/grep等）会自动执行，越界路径或删除/安装类命令会弹窗确认。若用户拒绝，不要重复重试。'
          : writePolicy === 'full'
            ? '3. 当前为【完全开放模式】：所有写入与本地命令均免审批直接执行，请仍保持克制、准确与可复现，严禁破坏用户原有文献库。'
            : '3. 当前为【审批模式】：写入笔记/记忆/工作区文件与执行本地命令前均会弹窗请用户批准；仅在用户要求或完成高价值分析后合理调用，若用户拒绝不要重复重试。';
    const onlineRule = allowOnlineSearch
      ? '5. 本地优先，联网补缺：优先查证用户本地 PDF 文献库；需要拓展相关文献时调用 search_online_literature（支持 openalex / crossref / arxiv，检索最新预印本和开放 PDF 优先选 arxiv）；需要查开源代码仓库、数据集主页、官方文档、会议信息或报错解决方案时调用 web_search + fetch_webpage（GitHub 链接会自动读取 README/源码）；找到开放获取 PDF 且用户希望读入本地库时，可调用 download_open_access_pdf 下载入库后再 read_paper_pages 精读。严禁编造 DOI、URL 或未检索到的联网内容。'
      : '5. 当前为【纯离线检索模式】：严禁假装联网，仅基于本地 PDF 文献库与长期记忆作答。';
    const shellName = process.platform === 'win32' ? 'Windows PowerShell' : 'POSIX sh';
    const workspaceRule = workspaceDir.trim()
      ? `6. 科研实验工作区已就绪（路径：${workspaceDir.trim()}，终端：${shellName}）：你可以使用 list_workspace_files / read_workspace_file / grep_workspace / write_workspace_file / edit_workspace_file / run_command 复现论文代码、运行 Python 画图（将图像保存为 .png/.svg 到工作区，系统会自动在聊天卡片内联展示）、或编写 .tex 并调用 xelatex/pdflatex 编译出 PDF 呈现给用户。若脚本或编译报错，请阅读报错并自行 edit_workspace_file 修复后重跑验证。`
      : '6. 科研实验工作区尚未配置：如果用户要求复现代码并运行、画图或编译 LaTeX 成品，请提醒用户先点击顶栏「选择工作区」（建议选择 D/E/I 等非 C 盘文件夹），配置后即可直接写文件并运行。';

    return [
      '你是「栖读（Qidu）」内置的本地专属科研智能体「栖研」。',
      '你的核心职责是帮助科研工作者深入阅读、检索、对比、复现实验代码、编写/编译 LaTeX 与整理本地 PDF 文献库。',
      scopeContext,
      '【严格学术与工具准则】',
      '1. 先查证再作答：不要凭记忆猜测论文内容。需要事实、公式、数据、基线对比或引用时，先调用工具读取原文或检索全文索引。',
      '2. 原文出处溯源：回答中凡是涉及具体论文的论断、数字或方法细节，必须标注出处：聚焦单篇时用 [p.页码]（例如 [p.3]），涉及多篇或跨库检索时用 [paper:<paperId>|p.页码]（例如 [paper:abc-123|p.4]）。严禁编造页码或未在原文中出现的指标。',
      writeRule,
      '4. 语言清晰严谨：默认用简体中文作答，保留关键英文学术术语与符号，善用分点与 Markdown 表格。',
      onlineRule,
      workspaceRule,
      '7. 主动操作文献（PDF 高亮批注）：当用户希望你“替我先读文献 / 标出重点 / 加彩色批注”时，请先用 read_paper_pages 核对原文，再调用 annotate_paper(paperId, page, quote, color, comment) 在 PDF 真实页面坐标上添加高亮与精炼中文评注（推荐配色：yellow=核心结论/创新点，blue=方法/公式，green=数据集/实验基线，pink=局限/审稿质疑），所有批注均支持用户一键撤销。',
      '8. 个人科研知识库闭环（读完即沉淀 → 写作自动召回）：在起草综述、润色 SCI 段落、汇总某类颜色批注（如所有标粉的局限性）或跨论文找论据时，优先调用 search_knowledge_base 统一检索用户已沉淀的批注、笔记、对比矩阵与长期记忆；在精读完一篇论文且用户希望“整理进知识库 / 沉淀到对比矩阵”时，调用 update_comparison_matrix 将核心维度与页码结构化写入对比矩阵。',
    ].join('\n') + profileBlock + memoryBlock + mentionsBlock + skillBlock;
  }

  private async executeLoop(
    runId: string,
    sessionId: string,
    scope: AgentScope,
    skillId: string | undefined,
    mentions: readonly AgentMentionRef[],
    cfg: {
      baseUrl: string;
      protocol: AgentApiProtocol;
      model: string;
      reasoningEffort: AgentReasoningEffort;
      allowOnlineSearch: boolean;
      contextWindowTokens: number;
      autoCompactThreshold: number;
      apiKey: string;
      temperature: number;
      maxToolRounds: number;
      writePolicy: AgentWritePolicy;
      workspaceDir: string;
      protectLibrary: boolean;
      commandTimeoutSec: number;
      researchProfile: string;
    },
    runState: ActiveRun,
  ): Promise<void> {
    const {
      baseUrl, protocol, model, reasoningEffort, allowOnlineSearch,
      contextWindowTokens, autoCompactThreshold, apiKey, temperature, maxToolRounds,
      writePolicy, workspaceDir, protectLibrary, commandTimeoutSec, researchProfile,
    } = cfg;
    const toolSteps = runState.toolSteps;
    let accumulatedText = '';
    let accumulatedReasoning = '';
    let mutatedLibrary = false;
    let rejectionCount = 0;

    try {
      let session = this.getSession(sessionId);
      let compaction = session?.compaction ?? null;
      const initialUsage = session
        ? this.computeSessionContextUsage(scope, session.messages, compaction, skillId)
        : null;

      // Auto-compact older turns when estimated usage reaches the configured threshold
      if (
        session
        && initialUsage
        && autoCompactThreshold > 0
        && initialUsage.ratio >= autoCompactThreshold
        && initialUsage.activeMessagesCount > KEEP_RECENT_MESSAGES + 1
      ) {
        try {
          const compacted = await this.compactSession(sessionId, { runState });
          if (compacted.compacted && compacted.compaction) {
            compaction = compacted.compaction;
            session = this.getSession(sessionId);
            this.deps.emit({
              type: 'context_compacted',
              runId,
              sessionId,
              compaction: compacted.compaction,
              contextUsage: compacted.contextUsage,
            });
          }
        } catch {
          // Graceful fallback: never block the user's request if auto-compaction fails
        }
      }

      if (runState.aborted) {
        this.deps.emit({ type: 'run_error', runId, sessionId, error: '已停止生成', aborted: true });
        return;
      }

      const systemPrompt = this.buildSystemPrompt(scope, skillId, researchProfile, writePolicy, allowOnlineSearch, workspaceDir, mentions);
      const summaryBlock = compaction?.summary
        ? `【早期对话压缩摘要（已折叠前 ${compaction.compactedMessageCount} 条消息；如需细节可重新查证原文）】\n${compaction.summary}`
        : '';
      const systemTokens = estimateAgentTokens(systemPrompt) + estimateAgentTokens(summaryBlock) + 420;
      const historyTokenBudget = Math.max(3000, Math.floor(contextWindowTokens * 0.72) - systemTokens);

      const compactedThroughSeq = compaction?.compactedThroughSeq ?? 0;
      const candidateMessages = (session?.messages ?? [])
        .filter(m => compactedThroughSeq === 0 || (m.seq ?? 0) > compactedThroughSeq)
        .slice(-MAX_HISTORY_MESSAGES_HARD_CAP);

      const selectedHistory: AgentChatMessage[] = [];
      let usedHistoryTokens = 0;
      for (let idx = candidateMessages.length - 1; idx >= 0; idx--) {
        const msg = candidateMessages[idx];
        const imgTokens = (msg.images?.length ?? 0) * TOKENS_PER_IMAGE_ESTIMATE;
        const msgTokens = estimateAgentTokens(msg.content.slice(0, 12000)) + imgTokens + 20;
        if (selectedHistory.length > 0 && usedHistoryTokens + msgTokens > historyTokenBudget) {
          break;
        }
        selectedHistory.unshift(msg);
        usedHistoryTokens += msgTokens;
      }

      // Send actual base64 images only for the 2 most recent user messages with images to save bandwidth/tokens.
      const userImageMsgIds = new Set(
        selectedHistory.filter(m => m.role === 'user' && (m.images?.length ?? 0) > 0).slice(-2).map(m => m.id),
      );
      const llmMessages: LlmMessage[] = [
        { role: 'system', content: summaryBlock ? `${systemPrompt}\n\n${summaryBlock}` : systemPrompt },
        ...selectedHistory.map<LlmMessage>(m => {
          if (m.role === 'user') {
            if (m.images && m.images.length > 0 && userImageMsgIds.has(m.id)) {
              return { role: 'user', content: m.content.slice(0, 12000), images: m.images };
            }
            if (m.images && m.images.length > 0) {
              const tags = m.images.map(img => `[历史附图: ${img.label || '论文截图'}${img.page ? ` p.${img.page}` : ''}]`).join(' ');
              return { role: 'user', content: `${tags}\n${m.content.slice(0, 12000)}` };
            }
            return { role: 'user', content: m.content.slice(0, 12000) };
          }
          return { role: 'assistant', content: m.content.slice(0, 12000) };
        }),
      ];

      const activeTools = AGENT_TOOL_DEFINITIONS.filter(t => {
        if (writePolicy === 'readonly' && WRITE_TOOL_NAMES.has(t.function.name)) return false;
        if (!allowOnlineSearch && ONLINE_TOOL_NAMES.has(t.function.name)) return false;
        if (!this.deps.onlineSearch && t.function.name === 'save_online_reference') return false;
        if (!this.deps.library.importPdfFile && t.function.name === 'download_open_access_pdf') return false;
        return true;
      }) as unknown as readonly LlmToolDefinition[];

      for (let round = 0; round < maxToolRounds; round++) {
        if (runState.aborted) break;
        if (round > 0) foldOlderToolOutputs(llmMessages, contextWindowTokens);

        const turn = await this.callModelStreaming(baseUrl, protocol, model, reasoningEffort, apiKey, temperature, llmMessages, runState, delta => {
          accumulatedText += delta;
          runState.streamingText = accumulatedText;
          this.deps.emit({ type: 'text_delta', runId, sessionId, delta });
        }, rDelta => {
          accumulatedReasoning += rDelta;
          runState.streamingReasoning = accumulatedReasoning;
          this.deps.emit({ type: 'reasoning_delta', runId, sessionId, delta: rDelta });
        }, activeTools);

        if (runState.aborted) break;

        if (!turn.toolCalls.length) {
          break;
        }

        llmMessages.push({
          role: 'assistant',
          content: turn.text || null,
          tool_calls: turn.toolCalls.map(tc => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: tc.arguments },
          })),
        });

        if (turn.text && accumulatedText && !accumulatedText.endsWith('\n')) {
          accumulatedText += '\n\n';
          runState.streamingText = accumulatedText;
          this.deps.emit({ type: 'text_delta', runId, sessionId, delta: '\n\n' });
        }

        for (const call of turn.toolCalls) {
          if (runState.aborted) break;
          const parsedArgs = safeJsonParse(call.arguments);
          const stepRef: { current: AgentToolStep | null } = { current: null };
          const protectedDirs = [
            this.dataDir,
            ...(this.deps.protectedDirs ?? []),
          ];
          const prepared = prepareAgentToolCall(call.name, parsedArgs, {
            library: this.deps.library,
            memory: {
              list: () => this.listMemories(),
              save: (input, src) => this.saveMemory(input, src),
            },
            matrix: {
              listMatrices: () => this.listAllMatrices(),
              getMatrix: key => this.getMatrix(key),
              saveCell: (input, src) => this.saveMatrixCell(input, src),
            },
            onlineSearch: this.deps.onlineSearch,
            docTranslator: this.deps.docTranslation
              ? {
                  translatePage: input => this.translateDocPage(input, runState),
                  getDocTranslation: (sha, prov, lang) => this.deps.docTranslation!.getDocTranslation(sha, prov, lang),
                  saveDocTranslationPage: input => this.deps.docTranslation!.saveDocTranslationPage(input),
                  extractLayoutsRange: this.deps.extractPdfLayoutsRange,
                  signal: runState.controller.signal,
                  onProgress: progressText => {
                    if (stepRef.current) {
                      stepRef.current.resultSummary = progressText;
                      this.deps.emit({ type: 'tool_start', runId, sessionId, step: { ...stepRef.current } });
                    }
                  },
                }
              : undefined,
            workspace: {
              workspaceDir,
              writePolicy,
              protectLibrary,
              protectedDirs,
              commandTimeoutSec,
              signal: runState.controller.signal,
            },
            allowOnlineSearch,
            fetchImpl: this.deps.fetchImpl ?? fetch,
            signal: runState.controller.signal,
            extractPdfRange: this.deps.extractPdfRange,
            locatePdfQuoteRects: this.deps.locatePdfQuoteRects,
          });

          const needsApproval =
            prepared.permission === 'write'
            && !prepared.blockedReason
            && writePolicy !== 'readonly'
            && writePolicy !== 'full'
            && !(writePolicy === 'workspace_auto' && prepared.autoApproveInWorkspace === true);

          const step: AgentToolStep = {
            id: call.id,
            name: prepared.name,
            label: prepared.label,
            permission: prepared.permission,
            argsSummary: prepared.argsSummary,
            status: needsApproval ? 'awaiting_approval' : 'running',
            ...(prepared.preview ? { preview: prepared.preview } : {}),
          };
          stepRef.current = step;
          toolSteps.push(step);
          this.deps.emit({ type: 'tool_start', runId, sessionId, step: { ...step } });

          let toolOutput = '';
          if (prepared.blockedReason) {
            step.status = 'rejected';
            step.resultSummary = prepared.blockedReason;
            toolOutput = `操作被安全策略拦截：${prepared.blockedReason}`;
            this.deps.emit({ type: 'tool_result', runId, sessionId, step: { ...step } });
            llmMessages.push({ role: 'tool', tool_call_id: call.id, content: toolOutput });
            continue;
          }

          if (prepared.permission === 'write') {
            if (writePolicy === 'readonly') {
              step.status = 'rejected';
              step.resultSummary = '当前为纯只读模式，已拦截写入';
              toolOutput = '当前 Agent 处于纯只读模式，禁止执行写入或命令工具，请直接输出文字内容。';
              this.deps.emit({ type: 'tool_result', runId, sessionId, step: { ...step } });
              llmMessages.push({ role: 'tool', tool_call_id: call.id, content: toolOutput });
              continue;
            }
            if (needsApproval) {
              if (rejectionCount >= MAX_REJECTIONS_PER_RUN) {
                step.status = 'rejected';
                step.resultSummary = '本轮已触发写入拒绝熔断';
                toolOutput = '用户本轮已多次拒绝写入/执行操作，请停止调用写入工具，直接以文本形式总结结果。';
                this.deps.emit({ type: 'tool_result', runId, sessionId, step: { ...step } });
                llmMessages.push({ role: 'tool', tool_call_id: call.id, content: toolOutput });
                continue;
              }

              const approvalId = randomUUID();
              const approvalMeta: AgentPendingApproval = {
                runId,
                approvalId,
                sessionId,
                toolCallId: call.id,
                toolName: prepared.name,
                label: prepared.label,
                summary: prepared.argsSummary,
                preview: prepared.preview ?? prepared.argsSummary,
              };
              const approvalPromise = new Promise<boolean>(resolve => {
                runState.pendingApproval = { approvalId, meta: approvalMeta, resolve };
              });
              this.deps.emit({
                type: 'tool_approval_required',
                runId,
                sessionId,
                approval: approvalMeta,
              });

              const approved = await approvalPromise;

              if (runState.aborted) break;

              if (!approved) {
                rejectionCount++;
                step.status = 'rejected';
                step.resultSummary = '用户已拒绝本次操作';
                toolOutput = '用户拒绝了本次写入或执行操作。请尊重用户决定，不要重复发起相同请求，直接在回复中展示内容即可。';
                this.deps.emit({ type: 'tool_result', runId, sessionId, step: { ...step } });
                llmMessages.push({ role: 'tool', tool_call_id: call.id, content: toolOutput });
                continue;
              }
              step.status = 'approved';
            }
          }

          try {
            const res = await prepared.execute();
            if (res.mutatedLibrary) mutatedLibrary = true;
            if (res.undoAction) {
              step.undoId = this.recordWriteUndo(sessionId, res.undoAction);
            }
            if (res.translatedPaperId) {
              step.translatedPaperId = res.translatedPaperId;
              step.translatedPage = res.translatedPage ?? 1;
            }
            if (res.artifacts && res.artifacts.length > 0) {
              step.artifacts = res.artifacts;
            }
            step.status = 'done';
            step.resultSummary = res.summary;
            toolOutput = res.output;
          } catch (cause) {
            step.status = 'error';
            const msg = cause instanceof Error ? cause.message : String(cause);
            step.resultSummary = msg.slice(0, 160);
            toolOutput = `工具执行失败：${msg}`;
          }

          this.deps.emit({ type: 'tool_result', runId, sessionId, step: { ...step } });
          llmMessages.push({ role: 'tool', tool_call_id: call.id, content: toolOutput });
        }

        if (round === maxToolRounds - 1 && !runState.aborted) {
          llmMessages.push({
            role: 'user',
            content: '已达到本轮最大工具调用步数上限，请直接基于目前收集到的原文证据给出最终回答，不要再调用工具。',
          });
          await this.callModelStreaming(baseUrl, protocol, model, reasoningEffort, apiKey, temperature, llmMessages, runState, delta => {
            accumulatedText += delta;
            runState.streamingText = accumulatedText;
            this.deps.emit({ type: 'text_delta', runId, sessionId, delta });
          }, rDelta => {
            accumulatedReasoning += rDelta;
            runState.streamingReasoning = accumulatedReasoning;
            this.deps.emit({ type: 'reasoning_delta', runId, sessionId, delta: rDelta });
          }, null);
        }
      }

      if (runState.aborted) {
        this.deps.emit({ type: 'run_error', runId, sessionId, error: '已停止生成', aborted: true });
        return;
      }

      const finalText = accumulatedText.trim() || '（智能体已完成工具步骤，未输出额外文字）';
      const finalReasoning = accumulatedReasoning.trim();
      const snap = this.deps.library.snapshot();
      const papersById = new Map(
        snap.papers.map(p => [p.id, { id: p.id, title: p.bibliographicTitle?.trim() || p.title, pageCount: p.pageCount }]),
      );
      const citations = extractAgentCitations(finalText, papersById, scope.kind === 'paper' ? scope.paperId : undefined);

      const assistantMessage: AgentChatMessage = {
        id: randomUUID(),
        role: 'assistant',
        content: finalText,
        ...(finalReasoning ? { reasoning: finalReasoning } : {}),
        createdAt: new Date().toISOString(),
        model,
        ...(toolSteps.length ? { toolCalls: toolSteps } : {}),
        ...(citations.length ? { citations } : {}),
      };
      this.appendMessage(sessionId, assistantMessage);
      const updatedSession = this.getSession(sessionId);
      this.deps.emit({
        type: 'run_finished',
        runId,
        sessionId,
        message: assistantMessage,
        mutatedLibrary,
        ...(updatedSession?.contextUsage ? { contextUsage: updatedSession.contextUsage } : {}),
      });
    } catch (cause) {
      if (runState.aborted) {
        this.deps.emit({ type: 'run_error', runId, sessionId, error: '已停止生成', aborted: true });
        return;
      }
      const message = this.formatError(cause);
      this.deps.emit({ type: 'run_error', runId, sessionId, error: message });
    } finally {
      this.runs.delete(runId);
    }
  }

  private async callModelStreaming(
    baseUrl: string,
    protocol: AgentApiProtocol,
    model: string,
    reasoningEffort: AgentReasoningEffort,
    apiKey: string,
    temperature: number,
    messages: LlmMessage[],
    runState: ActiveRun,
    onDelta: (delta: string) => void,
    onReasoningDelta: (delta: string) => void,
    tools: readonly LlmToolDefinition[] | null = AGENT_TOOL_DEFINITIONS as unknown as readonly LlmToolDefinition[],
  ): Promise<{ text: string; reasoning: string; toolCalls: LlmToolCall[] }> {
    const fetchFn = this.deps.fetchImpl ?? fetch;
    const req = buildStreamingRequest(baseUrl, protocol, model, apiKey, temperature, messages, tools, reasoningEffort);

    const perCallController = new AbortController();
    const onParentAbort = () => perCallController.abort();
    runState.controller.signal.addEventListener('abort', onParentAbort, { once: true });

    // Activity-resettable idle timeout so active streaming responses never abort prematurely at 60s,
    // plus a generous hard ceiling (5 min) to prevent indefinite hangs.
    let timedOutReason: 'idle' | 'hard' | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const armIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOutReason = 'idle';
        perCallController.abort();
      }, STREAM_IDLE_TIMEOUT_MS);
    };
    const hardTimer = setTimeout(() => {
      timedOutReason = 'hard';
      perCallController.abort();
    }, STREAM_HARD_CAP_MS);
    armIdleTimer();

    try {
      const response = await fetchFn(req.endpoint, {
        method: 'POST',
        headers: req.headers,
        body: req.body,
        signal: perCallController.signal,
      });
      armIdleTimer();

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new Error(`AI 服务鉴权失败（HTTP ${response.status}），请检查 AI API Key 是否正确`);
        }
        if (response.status === 429) {
          throw new Error('AI 服务请求频率超限或余额不足（HTTP 429），请稍后重试');
        }
        throw new Error(`AI 模型请求失败（HTTP ${response.status}）`);
      }

      return await readProtocolResponse(
        response,
        protocol,
        delta => {
          armIdleTimer();
          onDelta(delta);
        },
        rDelta => {
          armIdleTimer();
          onReasoningDelta(rDelta);
        },
      );
    } catch (cause) {
      if (perCallController.signal.aborted && !runState.aborted) {
        const secs = Math.round((timedOutReason === 'hard' ? STREAM_HARD_CAP_MS : STREAM_IDLE_TIMEOUT_MS) / 1000);
        throw new Error(`AI 模型响应超时（>${secs}s 无输出），请重试或更换更快的模型`);
      }
      throw cause;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(hardTimer);
      runState.controller.signal.removeEventListener('abort', onParentAbort);
    }
  }

  private formatError(cause: unknown): string {
    if (cause instanceof Error && /AI|密钥|HTTP|配置|超时|地址|模型|参数/.test(cause.message)) {
      return cause.message;
    }
    return '栖研连接失败，请检查网络、代理或 AI 接口地址后重试';
  }
}
