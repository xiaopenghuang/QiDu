/** Curated SCI academic writing style cards & terminology templates for Research Agent ("栖研"). */

import type { AgentMemoryCategory } from './types';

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
