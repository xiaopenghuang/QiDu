/** Shared contracts for Qidu's native Research Agent Harness (Phase 1). */

export type AgentScope =
  | { kind: 'library' }
  | { kind: 'collection'; collectionId: string }
  | { kind: 'paper'; paperId: string };

export type AgentSkillId = 'deep-read' | 'compare-matrix' | 'critique' | 'literature-review';

export interface AgentSkillMeta {
  id: AgentSkillId;
  label: string;
  shortPrompt: string;
  description: string;
  instructions: string;
}

export const AGENT_SKILLS: readonly AgentSkillMeta[] = [
  {
    id: 'deep-read',
    label: '精读拆解',
    shortPrompt: '请结合原文对这篇论文进行结构化精读拆解，重点分析研究动机、核心方法、实验设计与局限性。',
    description: '按问题-方法-实验-局限逐层深挖单篇论文并附页码出处',
    instructions: '使用“顶刊精读拆解”工作流：先读取论文首页摘要/引言及方法/实验关键页，再结合用户已有批注，按【1. 研究问题与痛点】【2. 核心方法与数学/架构创新】【3. 实验设置、基线与定量提升】【4. 局限性与可借鉴思路】输出严谨中文分析，每项关键结论必须附带出处标记。',
  },
  {
    id: 'compare-matrix',
    label: '方法对比',
    shortPrompt: '请检索当前范围内的相关论文，整理一份 Markdown 对比表（研究问题、核心方法、数据集/工况、主要指标与局限）。',
    description: '跨多篇本地论文提取核心维度并生成 Markdown 对比矩阵',
    instructions: '使用“多篇论文对比矩阵”工作流：先列出范围内的候选论文，再逐篇查阅关键页或检索核心词，提取统一维度（论文/年份、研究问题、核心方法、数据集或实验条件、核心指标结果、主要局限），输出清晰的 Markdown 表格，并在表后给出综合研判与出处标注。',
  },
  {
    id: 'critique',
    label: '审稿挑刺',
    shortPrompt: '请以顶刊审稿人视角审视这篇论文的方法假设、实验充分性与潜在漏洞，并指出原文依据。',
    description: '从方法论、基线公平性、消融与泛化边界提出尖锐学术质疑',
    instructions: '使用“顶刊审稿人批判性分析”工作流：先核查论文方法假设、实验对比基线、消融实验和结论边界，从【Major Concerns】【Minor Issues】【值得肯定的亮点】【可改进/可延伸方向】给出有理有据的审稿意见，所有批评必须引用原文具体页码证据，禁止空泛套话。',
  },
  {
    id: 'literature-review',
    label: '综述起草',
    shortPrompt: '请梳理当前范围内的文献脉络，先给出综述结构，再结合原文证据起草一段学术 Related Work 综述草稿。',
    description: '先梳理演进脉络与技术分支，再基于本地原文起草带出处综述',
    instructions: '使用“学术综述起草”工作流：先检索并阅读范围内论文，按技术演进或方法流派归类，先列清晰的主题大纲，再撰写连贯的学术中文综述段落（附每条论断对应的论文与页码出处），最后可询问用户是否批准保存为专题笔记。',
  },
];

export type AgentToolPermission = 'read' | 'write';

export type AgentToolStatus =
  | 'running'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'done'
  | 'error';

export interface AgentToolStep {
  id: string;
  name: string;
  label: string;
  permission: AgentToolPermission;
  argsSummary: string;
  status: AgentToolStatus;
  resultSummary?: string;
  preview?: string;
}

export interface AgentCitation {
  paperId: string;
  paperTitle: string;
  page: number;
}

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  skillId?: AgentSkillId;
  toolCalls?: AgentToolStep[];
  citations?: AgentCitation[];
  model?: string;
  error?: string;
}

export interface AgentSessionSummary {
  id: string;
  title: string;
  scope: AgentScope;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface AgentSessionDetail extends AgentSessionSummary {
  messages: AgentChatMessage[];
}

export interface AgentSendRequest {
  sessionId?: string;
  scope: AgentScope;
  message: string;
  skillId?: AgentSkillId;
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

export type AgentWritePolicy = 'ask' | 'readonly';

export interface AgentProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  local?: boolean;
}

export const AGENT_PROVIDER_PRESETS: readonly AgentProviderPreset[] = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' },
  { id: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', defaultModel: 'Qwen/Qwen2.5-72B-Instruct' },
  { id: 'moonshot', label: 'Kimi (Moonshot)', baseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'moonshot-v1-32k' },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4-plus' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'anthropic/claude-3.7-sonnet' },
  { id: 'ollama', label: '本机 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'qwen2.5:7b', local: true },
];

export interface AgentSettings {
  baseUrl: string;
  model: string;
  configured: boolean;
  apiKeySet: boolean;
  inheritedFromTranslation: boolean;
  temperature: number;
  maxToolRounds: number;
  writePolicy: AgentWritePolicy;
  researchProfile: string;
  secureStorageAvailable: boolean;
}

export interface AgentSettingsPatch {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  temperature?: number;
  maxToolRounds?: number;
  writePolicy?: AgentWritePolicy;
  researchProfile?: string;
}

export interface AgentFetchModelsInput {
  baseUrl?: string;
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
  | { type: 'text_delta'; runId: string; sessionId: string; delta: string }
  | { type: 'tool_start'; runId: string; sessionId: string; step: AgentToolStep }
  | { type: 'tool_approval_required'; runId: string; sessionId: string; approval: AgentPendingApproval }
  | { type: 'tool_result'; runId: string; sessionId: string; step: AgentToolStep }
  | { type: 'run_finished'; runId: string; sessionId: string; message: AgentChatMessage; mutatedLibrary: boolean }
  | { type: 'run_error'; runId: string; sessionId: string; error: string; aborted?: boolean };

/** Extract validated citations like [paper:<id>|p.3] or [p.3] (when scoped to a single paper). */
export function extractAgentCitations(
  text: string,
  papersById: ReadonlyMap<string, { id: string; title: string; pageCount: number }>,
  defaultPaperId?: string,
): AgentCitation[] {
  const seen = new Set<string>();
  const results: AgentCitation[] = [];
  const push = (paperId: string, page: number) => {
    const paper = papersById.get(paperId);
    if (!paper || !Number.isInteger(page) || page < 1) return;
    if (paper.pageCount > 0 && page > paper.pageCount) return;
    const key = `${paper.id}:${page}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ paperId: paper.id, paperTitle: paper.title, page });
  };

  // Explicit multi-paper citation format: [paper:<id>|p.3] or [paper:<id> p.3]
  const multiRe = /\[paper:([a-zA-Z0-9-]{1,100})[\s|,]+p\.?\s*(\d{1,4})\]/gi;
  let m: RegExpExecArray | null;
  while ((m = multiRe.exec(text)) !== null) {
    push(m[1], Number(m[2]));
  }

  // Single-paper shorthand [p.3], [p. 3-5], or 第 3 页 when defaultPaperId is known
  if (defaultPaperId && papersById.has(defaultPaperId)) {
    const shortPatterns = [
      /\[p\.?\s*(\d{1,4})(?:\s*[-–,]\s*(?:p\.?\s*)?(\d{1,4}))?\]/gi,
      /第\s*(\d{1,4})\s*页/g,
    ];
    for (const re of shortPatterns) {
      while ((m = re.exec(text)) !== null) {
        if (m[1]) push(defaultPaperId, Number(m[1]));
        if (m[2]) push(defaultPaperId, Number(m[2]));
      }
    }
  }
  return results.slice(0, 32);
}
