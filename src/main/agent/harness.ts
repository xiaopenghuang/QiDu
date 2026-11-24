import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AGENT_SKILLS,
  extractAgentCitations,
  type AgentApprovalDecision,
  type AgentChatMessage,
  type AgentConnectionTestResult,
  type AgentFetchModelsInput,
  type AgentModelOption,
  type AgentScope,
  type AgentSendRequest,
  type AgentSessionDetail,
  type AgentSessionSummary,
  type AgentSettings,
  type AgentSettingsPatch,
  type AgentSkillId,
  type AgentStreamEvent,
  type AgentToolStep,
  type AgentWritePolicy,
} from '../../shared/agent';
import type { TranslationVault } from '../translation';
import { validateAiBaseUrl, type ProviderCredentials } from '../translation-providers';
import { AGENT_TOOL_DEFINITIONS, prepareAgentToolCall, type AgentLibraryPort } from './tools';
import type { extractPdfPagesRange } from './pdf-pages';

const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const WRITE_TOOL_NAMES = new Set(['save_paper_note', 'save_topic_note', 'update_paper_organization']);
const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';
const DEFAULT_MODEL = 'deepseek-chat';
const DEFAULT_TEMPERATURE = 0.2;
const DEFAULT_MAX_TOOL_ROUNDS = 8;
const MAX_REJECTIONS_PER_RUN = 2;
const REQUEST_TIMEOUT_MS = 60000;
const MODELS_TIMEOUT_MS = 15000;
const HISTORY_WINDOW = 16;

interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

interface ActiveRun {
  controller: AbortController;
  aborted: boolean;
  pendingApproval: { approvalId: string; resolve(approved: boolean): void } | null;
}

export interface ResearchAgentDeps {
  library: AgentLibraryPort;
  getAiCredentials(): Promise<ProviderCredentials>;
  vault?: TranslationVault;
  emit(event: AgentStreamEvent): void;
  fetchImpl?: typeof fetch;
  extractPdfRange?: typeof extractPdfPagesRange;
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

function validateSkillId(raw: unknown): AgentSkillId | undefined {
  if (typeof raw !== 'string') return undefined;
  return AGENT_SKILLS.some(skill => skill.id === raw) ? (raw as AgentSkillId) : undefined;
}

function safeJsonParse(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export class ResearchAgentService {
  private readonly db: DatabaseSync;
  private readonly deps: ResearchAgentDeps;
  private readonly runs = new Map<string, ActiveRun>();
  private closed = false;

  constructor(userDataDir: string, deps: ResearchAgentDeps) {
    mkdirSync(userDataDir, { recursive: true });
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
    `);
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

  private async resolveRuntimeConfig(): Promise<{
    baseUrl: string;
    model: string;
    apiKey: string;
    inheritedFromTranslation: boolean;
    temperature: number;
    maxToolRounds: number;
    writePolicy: AgentWritePolicy;
    researchProfile: string;
  }> {
    const tempRaw = Number(this.readSetting('temperature'));
    const temperature = Number.isFinite(tempRaw) ? Math.max(0, Math.min(1, Math.round(tempRaw * 100) / 100)) : DEFAULT_TEMPERATURE;
    const roundsRaw = Number(this.readSetting('maxToolRounds'));
    const maxToolRounds = Number.isInteger(roundsRaw) && roundsRaw >= 1 && roundsRaw <= 16 ? roundsRaw : DEFAULT_MAX_TOOL_ROUNDS;
    const policyRaw = this.readSetting('writePolicy');
    const writePolicy: AgentWritePolicy = policyRaw === 'readonly' ? 'readonly' : 'ask';
    const researchProfile = this.readSetting('researchProfile') ?? '';

    if (this.hasDedicatedAgentConfig()) {
      const baseUrl = validateAiBaseUrl(this.readSetting('baseUrl') || DEFAULT_BASE_URL);
      const model = this.readSetting('model') || DEFAULT_MODEL;
      const apiKey = await this.readSecretKey();
      return { baseUrl, model, apiKey, inheritedFromTranslation: false, temperature, maxToolRounds, writePolicy, researchProfile };
    }

    const fallback = await this.deps.getAiCredentials();
    const baseUrl = validateAiBaseUrl(fallback.baseUrl?.trim() || DEFAULT_BASE_URL);
    const model = fallback.model?.trim() || DEFAULT_MODEL;
    const apiKey = fallback.apiKey?.trim() ?? '';
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(baseUrl).hostname.toLowerCase());
    const inherited = Boolean(apiKey || (fallback.baseUrl && isLocal));
    return { baseUrl, model, apiKey, inheritedFromTranslation: inherited, temperature, maxToolRounds, writePolicy, researchProfile };
  }

  async getSettings(): Promise<AgentSettings> {
    const resolved = await this.resolveRuntimeConfig();
    const secureStorageAvailable = this.deps.vault ? await this.deps.vault.available().catch(() => false) : false;
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(resolved.baseUrl).hostname.toLowerCase());
    return {
      baseUrl: resolved.baseUrl,
      model: resolved.model,
      configured: Boolean(resolved.apiKey || isLocal),
      apiKeySet: Boolean(resolved.apiKey),
      inheritedFromTranslation: resolved.inheritedFromTranslation,
      temperature: resolved.temperature,
      maxToolRounds: resolved.maxToolRounds,
      writePolicy: resolved.writePolicy,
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
    if (typeof rawPatch.model === 'string') {
      const model = rawPatch.model.trim().slice(0, 160);
      if (!model) throw new Error('模型名称不能为空');
      this.writeSetting('model', model);
      this.writeSetting('dedicated', '1');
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
      const clamped = Math.max(1, Math.min(16, rawPatch.maxToolRounds));
      this.writeSetting('maxToolRounds', String(clamped));
    }
    if (rawPatch.writePolicy === 'ask' || rawPatch.writePolicy === 'readonly') {
      this.writeSetting('writePolicy', rawPatch.writePolicy);
    }
    if (typeof rawPatch.researchProfile === 'string') {
      this.writeSetting('researchProfile', rawPatch.researchProfile.trim().slice(0, 1500));
    }
    return this.getSettings();
  }

  async fetchModels(input?: AgentFetchModelsInput): Promise<AgentModelOption[]> {
    const resolved = await this.resolveRuntimeConfig();
    const baseUrl = input?.baseUrl?.trim() ? validateAiBaseUrl(input.baseUrl) : resolved.baseUrl;
    const apiKey = input?.apiKey?.trim() || resolved.apiKey;
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(baseUrl).hostname.toLowerCase());
    if (!apiKey && !isLocal) {
      throw new Error('请先填写 API Key（或切换至本机 Ollama）后再获取模型列表');
    }

    const endpoint = baseUrl.replace(/\/chat\/completions\/?$/i, '').replace(/\/+$/, '') + '/models';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;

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
    const model = input?.model?.trim() || resolved.model;
    const apiKey = input?.apiKey?.trim() || resolved.apiKey;
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(baseUrl).hostname.toLowerCase());
    if (!apiKey && !isLocal) {
      throw new Error('请先填写 API Key 再测试连接');
    }
    const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : baseUrl + '/chat/completions';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODELS_TIMEOUT_MS);
    const fetchFn = this.deps.fetchImpl ?? fetch;
    const started = Date.now();
    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          max_tokens: 12,
          temperature: 0,
          messages: [{ role: 'user', content: 'Reply OK.' }],
        }),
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

  getSession(sessionId: string): AgentSessionDetail | null {
    if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(sessionId)) return null;
    const row = this.db.prepare('SELECT id, title, scope_json, created_at, updated_at FROM agent_sessions WHERE id = ?').get(sessionId);
    if (!row) return null;
    const msgRows = this.db.prepare('SELECT payload FROM agent_messages WHERE session_id = ? ORDER BY seq ASC').all(sessionId);
    const messages = msgRows
      .map(r => safeJsonParse(String(r.payload)) as AgentChatMessage)
      .filter(m => m && typeof m.id === 'string' && (m.role === 'user' || m.role === 'assistant'));
    return {
      id: String(row.id),
      title: String(row.title),
      scope: validateScope(safeJsonParse(String(row.scope_json))),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      messageCount: messages.length,
      messages,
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
    if (!messageText) throw new Error('请输入你想让科研助手执行的任务或问题');
    const scope = validateScope(rawRequest.scope);
    const skillId = validateSkillId(rawRequest.skillId);

    const runtime = await this.resolveRuntimeConfig();
    const { baseUrl, model, apiKey, temperature, maxToolRounds, writePolicy, researchProfile } = runtime;
    const isLocal = LOCAL_HTTP_HOSTS.has(new URL(baseUrl).hostname.toLowerCase());
    if (!apiKey && !isLocal) {
      throw new Error('尚未配置科研 Agent 模型密钥，请点击右上角「Agent 设置」配置 DeepSeek / OpenAI / 硅基流动或本机 Ollama');
    }

    const now = new Date().toISOString();
    let sessionId = typeof rawRequest.sessionId === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(rawRequest.sessionId)
      ? rawRequest.sessionId
      : '';
    let session = sessionId ? this.getSession(sessionId) : null;
    if (!session) {
      sessionId = randomUUID();
      const title = messageText.replace(/\s+/g, ' ').slice(0, 38) || '科研对话';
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
      content: messageText,
      createdAt: now,
      ...(skillId ? { skillId } : {}),
    };
    this.appendMessage(sessionId, userMessage);

    const runId = randomUUID();
    const runState: ActiveRun = { controller: new AbortController(), aborted: false, pendingApproval: null };
    this.runs.set(runId, runState);

    this.deps.emit({ type: 'run_started', runId, sessionId, model, userMessage });

    // Execute loop asynchronously so invoke returns { runId, sessionId } immediately while events stream.
    void this.executeLoop(runId, sessionId, scope, skillId, { baseUrl, model, apiKey, temperature, maxToolRounds, writePolicy, researchProfile }, runState);
    return { runId, sessionId };
  }

  private appendMessage(sessionId: string, message: AgentChatMessage): void {
    const seqRow = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM agent_messages WHERE session_id = ?').get(sessionId);
    const nextSeq = (Number(seqRow?.max_seq) || 0) + 1;
    this.db.prepare('INSERT INTO agent_messages (id, session_id, seq, payload, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(message.id, sessionId, nextSeq, JSON.stringify(message), message.createdAt);
    this.db.prepare('UPDATE agent_sessions SET updated_at = ? WHERE id = ?').run(message.createdAt, sessionId);
  }

  private buildSystemPrompt(scope: AgentScope, skillId: AgentSkillId | undefined, researchProfile: string, writePolicy: AgentWritePolicy): string {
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
    const skillBlock = skillId
      ? `\n\n【已启用科研技能：${AGENT_SKILLS.find(s => s.id === skillId)?.label ?? skillId}】\n${AGENT_SKILLS.find(s => s.id === skillId)?.instructions ?? ''}`
      : '';
    const writeRule = writePolicy === 'readonly'
      ? '3. 当前为【纯只读模式】：禁止调用任何写入工具，仅以高质量 Markdown 文本呈现结果。'
      : '3. 写入操作最小化且尊重审批：save_paper_note、save_topic_note、update_paper_organization 会弹窗请用户批准；仅在用户明确要求保存/整理，或完成高质量综述后合理提议时调用。若用户拒绝某次写入，不要反复重试，直接给出文字结果即可。';

    return [
      '你是「栖读（Qidu）」内置的本地专属科研智能体（Research Agent）。',
      '你的核心职责是帮助科研工作者深入阅读、检索、对比和整理本地 PDF 文献库。',
      scopeContext,
      '【严格学术与工具准则】',
      '1. 先查证再作答：不要凭记忆猜测论文内容。需要事实、公式、数据、基线对比或引用时，先调用工具读取原文或检索全文索引。',
      '2. 原文出处溯源：回答中凡是涉及具体论文的论断、数字或方法细节，必须标注出处：聚焦单篇时用 [p.页码]（例如 [p.3]），涉及多篇或跨库检索时用 [paper:<paperId>|p.页码]（例如 [paper:abc-123|p.4]）。严禁编造页码或未在原文中出现的指标。',
      writeRule,
      '4. 语言清晰严谨：默认用简体中文作答，保留关键英文学术术语与符号，善用分点与 Markdown 表格。',
    ].join('\n') + profileBlock + skillBlock;
  }

  private async executeLoop(
    runId: string,
    sessionId: string,
    scope: AgentScope,
    skillId: AgentSkillId | undefined,
    cfg: {
      baseUrl: string;
      model: string;
      apiKey: string;
      temperature: number;
      maxToolRounds: number;
      writePolicy: AgentWritePolicy;
      researchProfile: string;
    },
    runState: ActiveRun,
  ): Promise<void> {
    const { baseUrl, model, apiKey, temperature, maxToolRounds, writePolicy, researchProfile } = cfg;
    const toolSteps: AgentToolStep[] = [];
    let accumulatedText = '';
    let mutatedLibrary = false;
    let rejectionCount = 0;

    try {
      const session = this.getSession(sessionId);
      const historyMessages = (session?.messages ?? []).slice(-HISTORY_WINDOW);
      const llmMessages: LlmMessage[] = [
        { role: 'system', content: this.buildSystemPrompt(scope, skillId, researchProfile, writePolicy) },
        ...historyMessages.map<LlmMessage>(m => ({
          role: m.role,
          content: m.content.slice(0, 12000),
        })),
      ];

      const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : baseUrl + '/chat/completions';
      const activeTools = writePolicy === 'readonly'
        ? AGENT_TOOL_DEFINITIONS.filter(t => !WRITE_TOOL_NAMES.has(t.function.name))
        : AGENT_TOOL_DEFINITIONS;

      for (let round = 0; round < maxToolRounds; round++) {
        if (runState.aborted) break;

        const turn = await this.callModelStreaming(endpoint, model, apiKey, temperature, llmMessages, runState, delta => {
          accumulatedText += delta;
          this.deps.emit({ type: 'text_delta', runId, sessionId, delta });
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
          this.deps.emit({ type: 'text_delta', runId, sessionId, delta: '\n\n' });
        }

        for (const call of turn.toolCalls) {
          if (runState.aborted) break;
          const parsedArgs = safeJsonParse(call.arguments);
          const prepared = prepareAgentToolCall(call.name, parsedArgs, {
            library: this.deps.library,
            extractPdfRange: this.deps.extractPdfRange,
          });

          const step: AgentToolStep = {
            id: call.id,
            name: prepared.name,
            label: prepared.label,
            permission: prepared.permission,
            argsSummary: prepared.argsSummary,
            status: prepared.permission === 'write' ? 'awaiting_approval' : 'running',
            ...(prepared.preview ? { preview: prepared.preview } : {}),
          };
          toolSteps.push(step);
          this.deps.emit({ type: 'tool_start', runId, sessionId, step: { ...step } });

          let toolOutput = '';
          if (prepared.permission === 'write') {
            if (writePolicy === 'readonly') {
              step.status = 'rejected';
              step.resultSummary = '当前为纯只读模式，已拦截写入';
              toolOutput = '当前 Agent 处于纯只读模式，禁止执行写入工具，请直接输出文字内容。';
              this.deps.emit({ type: 'tool_result', runId, sessionId, step: { ...step } });
              llmMessages.push({ role: 'tool', tool_call_id: call.id, content: toolOutput });
              continue;
            }
            if (rejectionCount >= MAX_REJECTIONS_PER_RUN) {
              step.status = 'rejected';
              step.resultSummary = '本轮已触发写入拒绝熔断';
              toolOutput = '用户本轮已多次拒绝写入操作，请停止调用任何写入工具，直接以文本形式总结结果。';
              this.deps.emit({ type: 'tool_result', runId, sessionId, step: { ...step } });
              llmMessages.push({ role: 'tool', tool_call_id: call.id, content: toolOutput });
              continue;
            }

            const approvalId = randomUUID();
            const approvalPromise = new Promise<boolean>(resolve => {
              runState.pendingApproval = { approvalId, resolve };
            });
            this.deps.emit({
              type: 'tool_approval_required',
              runId,
              sessionId,
              approval: {
                runId,
                approvalId,
                sessionId,
                toolCallId: call.id,
                toolName: prepared.name,
                label: prepared.label,
                summary: prepared.argsSummary,
                preview: prepared.preview ?? prepared.argsSummary,
              },
            });

            const approved = await approvalPromise;

            if (runState.aborted) break;

            if (!approved) {
              rejectionCount++;
              step.status = 'rejected';
              step.resultSummary = '用户已拒绝本次写入';
              toolOutput = '用户拒绝了本次写入操作。请尊重用户决定，不要重复发起相同的写入请求，直接在回复中展示内容即可。';
              this.deps.emit({ type: 'tool_result', runId, sessionId, step: { ...step } });
              llmMessages.push({ role: 'tool', tool_call_id: call.id, content: toolOutput });
              continue;
            }
            step.status = 'approved';
          }

          try {
            const res = await prepared.execute();
            if (res.mutatedLibrary) mutatedLibrary = true;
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
          await this.callModelStreaming(endpoint, model, apiKey, temperature, llmMessages, runState, delta => {
            accumulatedText += delta;
            this.deps.emit({ type: 'text_delta', runId, sessionId, delta });
          }, null);
        }
      }

      if (runState.aborted) {
        this.deps.emit({ type: 'run_error', runId, sessionId, error: '已停止生成', aborted: true });
        return;
      }

      const finalText = accumulatedText.trim() || '（智能体已完成工具步骤，未输出额外文字）';
      const snap = this.deps.library.snapshot();
      const papersById = new Map(
        snap.papers.map(p => [p.id, { id: p.id, title: p.bibliographicTitle?.trim() || p.title, pageCount: p.pageCount }]),
      );
      const citations = extractAgentCitations(finalText, papersById, scope.kind === 'paper' ? scope.paperId : undefined);

      const assistantMessage: AgentChatMessage = {
        id: randomUUID(),
        role: 'assistant',
        content: finalText,
        createdAt: new Date().toISOString(),
        model,
        ...(toolSteps.length ? { toolCalls: toolSteps } : {}),
        ...(citations.length ? { citations } : {}),
      };
      this.appendMessage(sessionId, assistantMessage);
      this.deps.emit({ type: 'run_finished', runId, sessionId, message: assistantMessage, mutatedLibrary });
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
    endpoint: string,
    model: string,
    apiKey: string,
    temperature: number,
    messages: LlmMessage[],
    runState: ActiveRun,
    onDelta: (delta: string) => void,
    tools: readonly unknown[] | null = AGENT_TOOL_DEFINITIONS,
  ): Promise<{ text: string; toolCalls: Array<{ id: string; name: string; arguments: string }> }> {
    const fetchFn = this.deps.fetchImpl ?? fetch;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;

    const perCallController = new AbortController();
    const onParentAbort = () => perCallController.abort();
    runState.controller.signal.addEventListener('abort', onParentAbort, { once: true });
    const timer = setTimeout(() => perCallController.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          temperature,
          stream: true,
          messages,
          ...(tools && tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
        }),
        signal: perCallController.signal,
      });

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new Error(`AI 服务鉴权失败（HTTP ${response.status}），请检查 AI API Key 是否正确`);
        }
        if (response.status === 429) {
          throw new Error('AI 服务请求频率超限或余额不足（HTTP 429），请稍后重试');
        }
        throw new Error(`AI 模型请求失败（HTTP ${response.status}）`);
      }

      const contentType = response.headers.get('content-type') ?? '';
      // Fallback: non-streaming JSON response (some proxies or unit tests return plain JSON)
      if (contentType.includes('application/json') || !response.body) {
        const raw = await response.text();
        const parsed = safeJsonParse(raw) as {
          choices?: Array<{
            message?: {
              content?: string | null;
              tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
            };
          }>;
        };
        const msg = parsed.choices?.[0]?.message;
        const text = typeof msg?.content === 'string' ? msg.content : '';
        if (text) onDelta(text);
        const toolCalls = (msg?.tool_calls ?? [])
          .filter(tc => tc.function?.name)
          .map((tc, idx) => ({
            id: tc.id || `call_${idx}_${randomUUID().slice(0, 8)}`,
            name: tc.function!.name!,
            arguments: tc.function?.arguments ?? '{}',
          }));
        return { text, toolCalls };
      }

      // SSE streaming parser
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let text = '';
      const toolMap = new Map<number, { id: string; name: string; arguments: string }>();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          const chunk = safeJsonParse(payload) as {
            choices?: Array<{
              delta?: {
                content?: string | null;
                tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
              };
            }>;
          };
          const delta = chunk.choices?.[0]?.delta;
          if (!delta) continue;
          if (typeof delta.content === 'string' && delta.content.length > 0) {
            text += delta.content;
            onDelta(delta.content);
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const index = typeof tc.index === 'number' ? tc.index : 0;
              const entry = toolMap.get(index) ?? {
                id: tc.id || `call_${index}_${randomUUID().slice(0, 8)}`,
                name: '',
                arguments: '',
              };
              if (tc.id) entry.id = tc.id;
              if (tc.function?.name) entry.name += tc.function.name;
              if (tc.function?.arguments) entry.arguments += tc.function.arguments;
              toolMap.set(index, entry);
            }
          }
        }
      }

      const toolCalls = [...toolMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v)
        .filter(v => v.name.length > 0);
      return { text, toolCalls };
    } catch (cause) {
      if (perCallController.signal.aborted && !runState.aborted) {
        throw new Error(`AI 模型响应超时（>${Math.round(REQUEST_TIMEOUT_MS / 1000)}s），请重试或更换更快的模型`);
      }
      throw cause;
    } finally {
      clearTimeout(timer);
      runState.controller.signal.removeEventListener('abort', onParentAbort);
    }
  }

  private formatError(cause: unknown): string {
    if (cause instanceof Error && /AI|密钥|HTTP|配置|超时|地址|模型|参数/.test(cause.message)) {
      return cause.message;
    }
    return '科研智能体连接失败，请检查网络、代理或 AI 接口地址后重试';
  }
}
