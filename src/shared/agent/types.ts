/** Shared contracts, presets, and stream event types for Qidu's Research Agent ("栖研"). */

export type AgentScope =
  | { kind: 'library' }
  | { kind: 'collection'; collectionId: string }
  | { kind: 'paper'; paperId: string };

export type AgentMemoryCategory = 'profile' | 'finding' | 'preference' | 'terminology';

export const AGENT_MEMORY_CATEGORIES: readonly { id: AgentMemoryCategory; label: string; hint: string }[] = [
  { id: 'profile', label: '研究背景', hint: '学科方向、研究课题与关注重点' },
  { id: 'finding', label: '课题结论', hint: '跨论文核证过的核心结论与基线规律' },
  { id: 'preference', label: '写作偏好', hint: 'SCI 写作风格卡、目标期刊与引用规范' },
  { id: 'terminology', label: '术语约定', hint: '中英文专有名词译法与符号定义' },
];

export interface AgentMemoryEntry {
  id: string;
  category: AgentMemoryCategory;
  title: string;
  content: string;
  pinned: boolean;
  source: 'user' | 'agent';
  createdAt: string;
  updatedAt: string;
}

export interface AgentMemoryInput {
  id?: string;
  category: AgentMemoryCategory;
  title: string;
  content: string;
  pinned?: boolean;
}

export type AgentToolPermission = 'read' | 'write';

export type AgentToolStatus =
  | 'running'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'done'
  | 'error';

export interface AgentToolArtifact {
  kind: 'image' | 'pdf' | 'file';
  name: string;
  relPath: string;
  sizeBytes: number;
  /** Inline data URL for generated PNG/JPEG/WebP/SVG plots (<= 1.2 MB). */
  previewDataUrl?: string;
}

export interface AgentToolStep {
  id: string;
  name: string;
  label: string;
  permission: AgentToolPermission;
  argsSummary: string;
  status: AgentToolStatus;
  resultSummary?: string;
  preview?: string;
  undoId?: string;
  undone?: boolean;
  translatedPaperId?: string;
  translatedPage?: number;
  artifacts?: AgentToolArtifact[];
}

export interface AgentUndoResult {
  undoId: string;
  undone: boolean;
  summary: string;
  mutatedLibrary: boolean;
}

export interface AgentCitation {
  paperId: string;
  paperTitle: string;
  page: number;
}

export interface AgentMentionRef {
  kind: 'paper' | 'collection';
  id: string;
  label: string;
}

export interface AgentImageAttachment {
  id: string;
  dataUrl: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  label?: string;
  paperId?: string;
  page?: number;
}

export interface AgentChatMessage {
  id: string;
  seq?: number;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  createdAt: string;
  skillId?: string;
  mentions?: AgentMentionRef[];
  images?: AgentImageAttachment[];
  toolCalls?: AgentToolStep[];
  citations?: AgentCitation[];
  model?: string;
  error?: string;
}

export interface AgentContextUsage {
  estimatedTokens: number;
  maxTokens: number;
  ratio: number;
  systemTokens: number;
  summaryTokens: number;
  historyTokens: number;
  activeMessagesCount: number;
  compactedMessagesCount: number;
  totalMessagesCount: number;
  autoCompactThreshold: number;
}

export interface AgentSessionCompaction {
  summary: string;
  compactedThroughSeq: number;
  compactedMessageCount: number;
  updatedAt: string;
  model?: string;
}

export interface AgentCompactResult {
  sessionId: string;
  compacted: boolean;
  message: string;
  compaction: AgentSessionCompaction | null;
  contextUsage: AgentContextUsage;
}

export interface AgentMatrixColumn {
  id: string;
  label: string;
  promptHint: string;
}

export interface AgentMatrixCell {
  paperId: string;
  columnId: string;
  value: string;
  pages: number[];
  source: 'user' | 'agent';
  updatedAt: string;
}

export interface AgentMatrixData {
  scopeKey: string;
  columns: AgentMatrixColumn[];
  cells: AgentMatrixCell[];
}

export interface AgentMatrixCellInput {
  scopeKey: string;
  paperId: string;
  columnId: string;
  value: string;
  pages?: number[];
}

export const DEFAULT_AGENT_MATRIX_COLUMNS: readonly AgentMatrixColumn[] = [
  { id: 'problem', label: '研究问题', promptHint: '核心研究痛点、任务定义与应用场景' },
  { id: 'method', label: '核心方法', promptHint: '核心模型架构、算法机制或关键公式思想' },
  { id: 'dataset', label: '数据集 / 工况', promptHint: '实验数据集、井区或样本规模与验证切分方式' },
  { id: 'metrics', label: '基线与核心指标', promptHint: '主要对比基线及关键定量提升数值' },
  { id: 'limitation', label: '局限与启发', promptHint: '方法假设边界、主要短板与可改进方向' },
];

export interface AgentSessionSummary {
  id: string;
  title: string;
  scope: AgentScope;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface AgentActiveRunSnapshot {
  runId: string;
  sessionId: string;
  model: string;
  streamingText: string;
  streamingReasoning: string;
  toolCalls: AgentToolStep[];
  pendingApproval: AgentPendingApproval | null;
}

export interface AgentSessionDetail extends AgentSessionSummary {
  messages: AgentChatMessage[];
  compaction?: AgentSessionCompaction | null;
  contextUsage?: AgentContextUsage;
  activeRun?: AgentActiveRunSnapshot | null;
}

export interface AgentSendRequest {
  sessionId?: string;
  scope: AgentScope;
  message: string;
  skillId?: string;
  mentions?: AgentMentionRef[];
  images?: AgentImageAttachment[];
}

export interface AgentPendingApproval {
  runId: string;
  approvalId: string;
  sessionId: string;
  toolCallId: string;
  toolName: string;
  label: string;
  summary: string;
  preview: string;
}

export interface AgentApprovalDecision {
  runId: string;
  approvalId: string;
  approved: boolean;
}

export type AgentWritePolicy = 'readonly' | 'ask' | 'workspace_auto' | 'full';

export const AGENT_PERMISSION_MODES: readonly {
  id: AgentWritePolicy;
  label: string;
  shortLabel: string;
  hint: string;
  tone: 'neutral' | 'safe' | 'auto' | 'danger';
}[] = [
  {
    id: 'readonly',
    label: '纯只读模式',
    shortLabel: '纯只读',
    hint: '仅允许检索文献、读工作区文件与搜索，禁止任何写入与命令执行',
    tone: 'neutral',
  },
  {
    id: 'ask',
    label: '审批模式（默认）',
    shortLabel: '审批模式',
    hint: '只读自动放行；写笔记、改文件、运行 Python/LaTeX/终端命令前均弹窗确认',
    tone: 'safe',
  },
  {
    id: 'workspace_auto',
    label: '工作区自动',
    shortLabel: '工作区自动',
    hint: '工作区内文件读写、写笔记及常规科研命令（Python/LaTeX等）自动放行；越界或删除/安装类命令仍弹窗确认',
    tone: 'auto',
  },
  {
    id: 'full',
    label: '完全开放',
    shortLabel: '完全开放',
    hint: '所有工具与本机命令免审批直接运行（顶部醒目提醒，可随时一键终止）',
    tone: 'danger',
  },
];

export interface QiduStorageInfo {
  /** Tiny pointer folder on default OS userData path (e.g., C:\Users\...\AppData\Roaming\qidu). */
  pointerDir: string;
  /** Currently active data root where library/, agent.sqlite, translation.sqlite live. */
  activeDataDir: string;
  /** Configured custom data root stored in storage-config.json (null if using default). */
  configuredDataDir: string | null;
  /** Whether activeDataDir currently resides on Windows system drive (C:\). */
  isSystemDrive: boolean;
  /** Whether a restart is needed to switch to configuredDataDir. */
  restartRequired: boolean;
}

export type AgentReasoningEffort = 'auto' | 'low' | 'medium' | 'high';

export const AGENT_REASONING_LEVELS: readonly { id: AgentReasoningEffort; label: string; shortLabel: string; hint: string }[] = [
  { id: 'auto', label: '默认（由模型决定）', shortLabel: '默认', hint: '不额外限制推理强度' },
  { id: 'low', label: '低强度 · 快速响应', shortLabel: '低', hint: '适合速览、检索与轻量整理' },
  { id: 'medium', label: '中强度 · 均衡深度', shortLabel: '中', hint: '适合精读拆解与多篇对比' },
  { id: 'high', label: '高强度 · 深度推理', shortLabel: '高', hint: '适合审稿挑刺、公式推演与综述' },
];

export type AgentApiProtocol = 'openai-chat' | 'openai-responses' | 'anthropic-messages';

export interface AgentProtocolMeta {
  id: AgentApiProtocol;
  label: string;
  pathHint: string;
  description: string;
}

export const AGENT_API_PROTOCOLS: readonly AgentProtocolMeta[] = [
  {
    id: 'openai-chat',
    label: 'OpenAI Chat',
    pathHint: '/chat/completions',
    description: '最通用协议，适用于 DeepSeek、OpenAI 及绝大多数中转站',
  },
  {
    id: 'openai-responses',
    label: 'OpenAI Responses',
    pathHint: '/responses',
    description: '新版 Responses 协议，适用于 GPT-5 / Codex 及支持 /responses 的中转',
  },
  {
    id: 'anthropic-messages',
    label: 'Anthropic Messages',
    pathHint: '/messages',
    description: 'Claude 原生消息协议，适用于 Anthropic 官方及 Claude 中转接口',
  },
];

export interface AgentProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  protocol?: AgentApiProtocol;
  local?: boolean;
  custom?: boolean;
}

export const AGENT_PROVIDER_PRESETS: readonly AgentProviderPreset[] = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat', protocol: 'openai-chat' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', protocol: 'openai-chat' },
  { id: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', defaultModel: 'Qwen/Qwen2.5-72B-Instruct', protocol: 'openai-chat' },
  { id: 'moonshot', label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'moonshot-v1-32k', protocol: 'openai-chat' },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4-plus', protocol: 'openai-chat' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'anthropic/claude-3.7-sonnet', protocol: 'openai-chat' },
  { id: 'ollama', label: '本机 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'qwen2.5:7b', protocol: 'openai-chat', local: true },
  { id: 'custom', label: '自定义中转', baseUrl: '', defaultModel: '', custom: true },
];

export const AGENT_CONTEXT_WINDOW_PRESETS: readonly { tokens: number; label: string }[] = [
  { tokens: 32000, label: '32K' },
  { tokens: 64000, label: '64K' },
  { tokens: 128000, label: '128K' },
  { tokens: 200000, label: '200K' },
];

export const AGENT_AUTO_COMPACT_PRESETS: readonly { ratio: number; label: string }[] = [
  { ratio: 0.65, label: '65%' },
  { ratio: 0.75, label: '75%（推荐）' },
  { ratio: 0.85, label: '85%' },
  { ratio: 0, label: '仅手动' },
];

export interface AgentSettings {
  baseUrl: string;
  protocol: AgentApiProtocol;
  model: string;
  availableModels: string[];
  reasoningEffort: AgentReasoningEffort;
  allowOnlineSearch: boolean;
  contextWindowTokens: number;
  autoCompactThreshold: number;
  configured: boolean;
  apiKeySet: boolean;
  inheritedFromTranslation: boolean;
  temperature: number;
  maxToolRounds: number;
  writePolicy: AgentWritePolicy;
  workspaceDir: string;
  protectLibrary: boolean;
  commandTimeoutSec: number;
  researchProfile: string;
  secureStorageAvailable: boolean;
}

export interface AgentSettingsPatch {
  baseUrl?: string;
  protocol?: AgentApiProtocol;
  model?: string;
  availableModels?: string[];
  reasoningEffort?: AgentReasoningEffort;
  allowOnlineSearch?: boolean;
  contextWindowTokens?: number;
  autoCompactThreshold?: number;
  apiKey?: string;
  clearApiKey?: boolean;
  temperature?: number;
  maxToolRounds?: number;
  writePolicy?: AgentWritePolicy;
  workspaceDir?: string;
  protectLibrary?: boolean;
  commandTimeoutSec?: number;
  researchProfile?: string;
}

export interface AgentFetchModelsInput {
  baseUrl?: string;
  protocol?: AgentApiProtocol;
  apiKey?: string;
  model?: string;
}

export interface AgentModelOption {
  id: string;
  ownedBy?: string;
}

export interface AgentConnectionTestResult {
  ok: boolean;
  model: string;
  durationMs: number;
  message: string;
}

export type AgentStreamEvent =
  | { type: 'run_started'; runId: string; sessionId: string; model: string; userMessage: AgentChatMessage }
  | { type: 'context_compacted'; runId: string; sessionId: string; compaction: AgentSessionCompaction; contextUsage: AgentContextUsage }
  | { type: 'reasoning_delta'; runId: string; sessionId: string; delta: string }
  | { type: 'text_delta'; runId: string; sessionId: string; delta: string }
  | { type: 'tool_start'; runId: string; sessionId: string; step: AgentToolStep }
  | { type: 'tool_approval_required'; runId: string; sessionId: string; approval: AgentPendingApproval }
  | { type: 'tool_result'; runId: string; sessionId: string; step: AgentToolStep }
  | { type: 'run_finished'; runId: string; sessionId: string; message: AgentChatMessage; mutatedLibrary: boolean; contextUsage?: AgentContextUsage }
  | { type: 'run_error'; runId: string; sessionId: string; error: string; aborted?: boolean };
