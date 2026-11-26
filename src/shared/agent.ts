/** Shared contracts for Qidu's native Research Agent Harness (Phase 1). */

export type AgentScope =
  | { kind: 'library' }
  | { kind: 'collection'; collectionId: string }
  | { kind: 'paper'; paperId: string };

export type AgentSkillId = 'deep-read' | 'compare-matrix' | 'critique' | 'literature-review' | 'storm-review' | 'sci-polish';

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
    shortPrompt: '请结合我已积累的批注、笔记和对比矩阵梳理当前范围内的文献脉络，先给出综述结构，再起草带原文出处的 Related Work 草稿。',
    description: '优先复用个人批注/矩阵与原文证据，起草带出处综述',
    instructions: '使用“学术综述起草”工作流：先调用 search_knowledge_base 检索用户在当前范围内沉淀的高亮批注、笔记与对比矩阵，再结合 list_library_papers / read_paper_pages 补齐关键页核证；按技术演进或方法流派先列主题大纲，再撰写连贯的学术综述段落（附每条论断对应的 [paper:<id>|p.X] 真实出处，方便一键导出 LaTeX \\cite{} 或 GB/T 7714），最后可提议保存为专题笔记。',
  },
  {
    id: 'storm-review',
    label: '深度综述',
    shortPrompt: '请按 STORM 研究流程：先梳理本地文献（必要时联网补查）给出多视角综述大纲，再逐节核证原文页码与定量指标，撰写结构化深度综述报告。',
    description: 'STORM 三段式：多视角大纲规划 → 逐节原文核证 → 带对比表与出处的综述报告',
    instructions: '使用“Stanford STORM 风格多视角核证综述”工作流：\n1. 【盘点与大纲】先调用 search_knowledge_base 与 list_library_papers 盘点用户已有批注、对比矩阵与本地文献；若允许联网且本地覆盖不足，可调用 search_online_literature 补充关键代表作，先列出清晰的多视角综述大纲（研究问题演进、核心方法流派、实验工况与基线对比、现存瓶颈与未来方向）；\n2. 【逐节原文核证】针对大纲核心章节调用 read_paper_pages 核实具体公式、数据集与定量指标，禁止凭记忆编造任何数字；\n3. 【成稿与沉淀】输出结构化 Markdown 报告（含方法-数据集-指标对比表与精确 [paper:<id>|p.X] 或 [p.X] 出处），文末可提议是否批准保存为专题笔记或沉淀进对比矩阵/长期记忆。',
  },
  {
    id: 'sci-polish',
    label: 'SCI 润色',
    shortPrompt: '请按 SCI 顶刊学术英文规范润色我提供的段落，自动遵循我的写作风格卡与术语表，必要时关联库内文献证据，并说明关键修改理由。',
    description: '按顶刊 SCI 语域润色学术英文，自动对齐个人写作风格卡与术语表',
    instructions: '使用“SCI 顶刊学术写作与润色（Manchester Academic Phrasebank 风格）”工作流：\n1. 严格遵循研究者长期记忆中的「SCI 写作风格卡（preference）」与「术语约定（terminology）」，绝不篡改原实验数据、变量符号或科学结论；\n2. 从学术客观性、逻辑衔接（cohesion）、动词精准度、句式简洁度与时态规范（实验/方法用过去时、普适规律与图表指代用现在时）逐句精修，避免口语化及浮夸形容词（very / obviously / dramatically）；\n3. 若段落涉及相关工作引用或需要论据支撑，可先调用 search_knowledge_base 检索用户本地批注、对比矩阵与文献并用 [paper:<id>|p.X] 标出真实出处；\n4. 输出【1. 顶刊润色版（Clean）】【2. 关键润色对照与理由（原句 → 改写 → 学术写作要点）】【3. 审稿人视角表达风险提示】。',
  },
];

export type AgentMemoryCategory = 'profile' | 'finding' | 'preference' | 'terminology';

export const AGENT_MEMORY_CATEGORIES: readonly { id: AgentMemoryCategory; label: string; hint: string }[] = [
  { id: 'profile', label: '研究背景', hint: '学科方向、研究课题与关注重点' },
  { id: 'finding', label: '课题结论', hint: '跨论文核证过的核心结论与基线规律' },
  { id: 'preference', label: '写作偏好', hint: 'SCI 写作风格卡、目标期刊与引用规范' },
  { id: 'terminology', label: '术语约定', hint: '中英文专有名词译法与符号定义' },
];

export interface SciWritingStylePreset {
  id: string;
  badge: string;
  category: AgentMemoryCategory;
  title: string;
  summary: string;
  content: string;
}

export const SCI_WRITING_STYLE_PRESETS: readonly SciWritingStylePreset[] = [
  {
    id: 'engineering-sci',
    badge: '工程 / 能源顶刊',
    category: 'preference',
    title: 'SCI 写作风格卡 · 工程顶刊（Elsevier / IEEE / SPE）',
    summary: '客观克制、定量优先、标准时态、去除中式表达与浮夸修饰',
    content: [
      '1. 语域定位：面向 Elsevier / IEEE / SPE 工程类 SCI 一区期刊，行文客观克制、因果严密、定量优先。',
      '2. 时态规范：描述本文方法与实验过程用一般过去时；描述普适物理规律、公式定义与图表内容用一般现在时。',
      '3. 表达准则：优先使用精确学术动词（demonstrate, mitigate, outperform, capture），杜绝口语及空泛副词（obviously, very, dramatically, a lot of）；避免“With the rapid development of...”等中式开头。',
      '4. 公式与符号：严格保留原文 LaTeX 变量符号与量纲单位，不擅自更改缩写全称。',
    ].join('\n'),
  },
  {
    id: 'ai-top-conf',
    badge: 'AI / 顶会',
    category: 'preference',
    title: 'SCI 写作风格卡 · AI 顶会（NeurIPS / ICML / CVPR）',
    summary: 'Problem-Gap-Contribution 结构、强调消融与统计显著性',
    content: [
      '1. 结构规范：Introduction 遵循 Context → Research Gap → Key Insight → Contributions（3–4 条可验证贡献）；Related Work 按方法流派归纳并明确指出与本文的本质差异。',
      '2. 逻辑衔接：善用 Manchester Academic Phrasebank 转折与递进连接（However, In contrast to, Building upon, Notably），每段首句给出明确主题句（Topic Sentence）。',
      '3. 实验表述：突出基线公平性、消融增益、计算复杂度与误差棒（mean ± std），结论严格限定在实验边界内，不夸大泛化。',
    ].join('\n'),
  },
  {
    id: 'rebuttal-style',
    badge: '审稿回复',
    category: 'preference',
    title: 'SCI 写作风格卡 · 审稿意见回复（Rebuttal）',
    summary: '礼貌专业、先给结论、逐条标注修改页码与对照引文',
    content: [
      '1. 语气原则：保持专业、谦逊且不卑不亢，先感谢审稿人的建设性意见，绝不出现防御或指责性措辞。',
      '2. 回复结构：每条采用【1) 直接回应与核心结论 → 2) 补充分析或实验证据 → 3) 论文具体修改位置（Section / Page / Highlighted Revision）】。',
      '3. 对确有分歧的意见：用数据和文献依据礼貌澄清，同时在正文增加简要说明以避免读者误解。',
    ].join('\n'),
  },
  {
    id: 'domain-terminology',
    badge: '术语符号表',
    category: 'terminology',
    title: '我的学科核心术语与符号表',
    summary: '固化中英专业词译法与变量符号，翻译和润色全程统一',
    content: [
      '请按你的课题补充或修改以下示例（置顶后将在 /SCI 润色 与 全文精译 中自动生效）：',
      '- Hydraulic fracturing → 水力压裂；Sandout / Screenout → 砂堵',
      '- Wellhead pressure → 井口压力；Proppant concentration → 支撑剂浓度',
      '- State Space Model (SSM) / Transformer → 保留英文或统一中英对照，全文保持一致',
    ].join('\n'),
  },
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

export interface AgentCustomSkill {
  id: string;
  label: string;
  description: string;
  shortPrompt: string;
  instructions: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgentCustomSkillInput {
  id?: string;
  label: string;
  description: string;
  shortPrompt: string;
  instructions: string;
  enabled?: boolean;
}

export const AGENT_CUSTOM_SKILL_TEMPLATES: readonly Omit<AgentCustomSkillInput, 'id'>[] = [
  {
    label: '公式核验',
    description: '逐行拆解论文关键数学公式、变量物理含义与推导假设',
    shortPrompt: '请定位并逐行拆解本文的核心数学公式、变量含义、边界假设与潜在推导跳跃，附对应页码。',
    instructions: '先读取包含核心公式的原文页码，列出每个公式的编号与所在页码，逐项解释符号定义、物理或统计假设、推导步骤的严谨性，以及复现时容易踩坑的实现细节。',
    enabled: true,
  },
  {
    label: '实验消融设计',
    description: '基于当前文献短板设计可直接落地的对比基线与消融实验方案',
    shortPrompt: '请基于当前文献库的基线设置与局限，为我的新方法设计一份完整的对比实验与消融实验方案。',
    instructions: '先检索并查阅范围内论文的实验章节与评价指标，总结通用数据集、对比基线与核心指标，再输出【1. 推荐对比基线】【2. 关键消融变量设计】【3. 统计显著性与泛化验证】【4. 审稿人可能追问的补充实验】，每项参考均注明原文页码。',
    enabled: true,
  },
  {
    label: '投稿润色',
    description: '对照顶刊学术表达风格润色段落并核对术语一致性',
    shortPrompt: '请按顶刊学术表达标准润色我提供的段落，保留专业术语准确性并说明修改理由。',
    instructions: '结合研究者的术语约定与写作偏好，从逻辑衔接、学术措辞、时态与精炼度出发给出【润色版本】与【关键改动说明】，严禁篡改原实验数字与科学结论。',
    enabled: true,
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

/** CJK-aware lightweight token estimator (avoids external tokenizer binaries while staying realistic for CN/EN papers). */
export function estimateAgentTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let nonCjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff)
      || (code >= 0x3400 && code <= 0x4dbf)
      || (code >= 0x3000 && code <= 0x303f)
      || (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else {
      nonCjk++;
    }
  }
  return Math.ceil(cjk * 1.45 + nonCjk * 0.28);
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 100000) return `${Math.round(tokens / 1000)}k`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(tokens));
}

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
