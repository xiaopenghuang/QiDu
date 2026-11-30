/** Built-in skill metadata & custom skill templates (canonical instructions live in /skills/<id>/SKILL.md). */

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

export interface AgentCustomSkill {
  id: string;
  label: string;
  description: string;
  shortPrompt: string;
  instructions: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  /** 'db' = created inside Qidu settings; 'folder' = hot-loaded SKILL.md folder from disk. */
  source?: 'db' | 'folder';
  /** Human-readable origin for folder-loaded skills (e.g. "用户技能目录 / paper-writing"). */
  location?: string;
  /** Relative paths of companion files inside the skill folder (references/, scripts/, resources/). */
  resourceFiles?: string[];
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
