import type { AgentScope, AgentSkillId, Collection, Paper } from '../../../shared/contracts';

export interface DynamicAgentSuggestion {
  id: string;
  tag: string;
  label: string;
  prompt: string;
  scope?: AgentScope;
  skillId?: AgentSkillId;
}

function shortTitle(paper: Paper, max = 22): string {
  const raw = (paper.bibliographicTitle || paper.title || paper.filename).trim();
  return raw.length > max ? raw.slice(0, max) + '…' : raw;
}

/** Build library-aware dynamic starter prompts for the Research Agent home screen. */
export function buildAgentSuggestions(
  papers: readonly Paper[],
  collections: readonly Collection[],
  scope: AgentScope,
): DynamicAgentSuggestion[] {
  const activePapers = papers;
  const items: DynamicAgentSuggestion[] = [];

  // 1. Scoped single-paper suggestions when user already focused a paper
  if (scope.kind === 'paper') {
    const target = activePapers.find(p => p.id === scope.paperId);
    if (target) {
      const name = shortTitle(target, 20);
      items.push(
        {
          id: `paper-method-${target.id}`,
          tag: '核心方法',
          label: `拆解《${name}》的方法创新与公式逻辑`,
          prompt: `请阅读《${target.bibliographicTitle || target.title}》的方法章节，拆解其核心创新、关键假设与实验验证，并附页码出处。`,
          skillId: 'deep-read',
        },
        {
          id: `paper-critique-${target.id}`,
          tag: '审稿视角',
          label: `找出《${name}》的实验局限与可改进点`,
          prompt: `请以审稿人视角检视《${target.bibliographicTitle || target.title}》的基线对比、消融实验和泛化边界，列出主要不足与原文页码。`,
          skillId: 'critique',
        },
        {
          id: `paper-notes-${target.id}`,
          tag: '整理入库',
          label: `汇总我的批注并整理《${name}》精读笔记`,
          prompt: `请结合我已有的划词批注与原文关键页，帮我整理一份结构化精读笔记并请求批准保存到本篇笔记。`,
          skillId: 'deep-read',
        },
      );
    }
  }

  // 2. Collection-specific suggestions
  const scopedCollection = scope.kind === 'collection'
    ? collections.find(c => c.id === scope.collectionId)
    : collections[0];
  if (scopedCollection) {
    const colPapers = activePapers.filter(p => p.collectionId === scopedCollection.id);
    items.push(
      {
        id: `col-review-${scopedCollection.id}`,
        tag: `专题 · ${scopedCollection.name}`,
        label: `梳理「${scopedCollection.name}」的技术演进与相关工作`,
        prompt: `请梳理「${scopedCollection.name}」专题下本地文献的技术演进脉络与主要流派，并起草一段带原文页码出处的 Related Work 综述。`,
        scope: { kind: 'collection', collectionId: scopedCollection.id },
        skillId: 'literature-review',
      },
      {
        id: `col-matrix-${scopedCollection.id}`,
        tag: '专题对比',
        label: colPapers.length > 1
          ? `对比「${scopedCollection.name}」中 ${colPapers.length} 篇论文的方法与指标`
          : `提取「${scopedCollection.name}」专题的核心方法与实验维度`,
        prompt: `请对比「${scopedCollection.name}」专题内论文的研究问题、方法架构、数据集/工况与关键定量指标，输出 Markdown 对比表。`,
        scope: { kind: 'collection', collectionId: scopedCollection.id },
        skillId: 'compare-matrix',
      },
    );
  }

  // 3. Recent & reading papers from library
  const readingPapers = activePapers
    .filter(p => p.status === 'reading')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const recentPapers = [...activePapers].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const featured = readingPapers[0] ?? recentPapers[0];
  const second = readingPapers[1] ?? recentPapers.find(p => p.id !== featured?.id);

  if (featured && scope.kind !== 'paper') {
    const name = shortTitle(featured, 20);
    items.push({
      id: `featured-read-${featured.id}`,
      tag: featured.status === 'reading' ? '在读精解' : '单篇深挖',
      label: `精读《${name}》的核心方法与局限`,
      prompt: `请精读《${featured.bibliographicTitle || featured.title}》，按「研究痛点 → 核心方法 → 实验结果 → 局限与启发」拆解并附页码出处。`,
      scope: { kind: 'paper', paperId: featured.id },
      skillId: 'deep-read',
    });
  }

  if (featured && second) {
    items.push({
      id: `pair-compare-${featured.id}-${second.id}`,
      tag: '双篇对照',
      label: `对比《${shortTitle(featured, 12)}》与《${shortTitle(second, 12)}》的异同`,
      prompt: `请查阅并对比《${featured.bibliographicTitle || featured.title}》与《${second.bibliographicTitle || second.title}》在方法设计、实验条件和核心结论上的异同，生成对比表并附页码出处。`,
      scope: { kind: 'library' },
      skillId: 'compare-matrix',
    });
  }

  // 4. General high-value scholarly research workflows
  items.push(
    {
      id: 'lib-landscape',
      tag: '全库脉络',
      label: activePapers.length > 0
        ? `盘点本地 ${activePapers.length} 篇文献的研究主题与空白`
        : '梳理我的文献库研究主题与阅读顺序',
      prompt: '请先检索本地文献库概览，按研究方向与方法路线帮我分类盘点，并指出当前文献覆盖中值得补读的空白方向。',
      scope: { kind: 'library' },
      skillId: 'literature-review',
    },
    {
      id: 'lib-benchmarks',
      tag: '实验基准',
      label: '汇总各篇论文用到的数据集、评估指标与基线模型',
      prompt: '请检索当前范围内论文的实验章节，汇总各篇使用的数据集/工况、评估指标与对比基线，整理成 Markdown 表格并附页码出处。',
      skillId: 'compare-matrix',
    },
    {
      id: 'lib-critique',
      tag: '审稿挑战',
      label: '提炼当前文献中最易被审稿人质疑的 3 个共性短板',
      prompt: '请以顶刊审稿人视角横向审视当前范围的论文，提炼它们在实验设计、假设条件或泛化性上最容易被质疑的 3 个共性短板，并给出原文页码依据。',
      skillId: 'critique',
    },
    {
      id: 'lib-organize',
      tag: '文献整理',
      label: '结合内容为库中论文建议主题标签与专题归类',
      prompt: '请先查阅当前文献库的论文标题与摘要，为尚未整理的论文建议统一的中文主题标签与分类方案，确认后再申请批准写入。',
    },
  );

  // Deduplicate by id
  const seen = new Set<string>();
  return items.filter(item => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function buildCyclingPlaceholders(
  papers: readonly Paper[],
  collections: readonly Collection[],
): string[] {
  const active = papers;
  const lines: string[] = [];
  if (collections[0]) {
    lines.push(`对比「${collections[0].name}」专题的方法与指标，键入 @ 可指定多篇论文…`);
  }
  if (active[0]) {
    lines.push(`深挖《${shortTitle(active[0], 20)}》的方法与局限，键入 @ 对比论文、/ 选技能…`);
  }
  lines.push(
    '键入 @ 指定多篇论文对比，键入 / 唤出科研技能或 /compact 压缩上下文…',
    '让 Agent 跨文献查证原文页码，再决定是否落库笔记…',
  );
  return lines;
}

/** Concise kinetic phrases for the Antigravity-style typewriter hero headline. */
export function buildKineticHeadlines(
  papers: readonly Paper[],
  collections: readonly Collection[],
  scope: AgentScope,
): string[] {
  const lines: string[] = [];
  if (scope.kind === 'paper') {
    const target = papers.find(p => p.id === scope.paperId);
    if (target) {
      lines.push(`精读《${shortTitle(target, 16)}》`);
    }
  } else if (scope.kind === 'collection') {
    const col = collections.find(c => c.id === scope.collectionId);
    if (col) {
      lines.push(`梳理「${col.name}」专题脉络`);
    }
  }
  lines.push('今天想深挖哪篇论文？');
  if (collections[0] && scope.kind !== 'collection') {
    lines.push(`对比「${collections[0].name}」的核心方法`);
  }
  lines.push(
    '用审稿人视角挑出实验短板',
    '基于原文页码起草一段综述',
  );
  return [...new Set(lines)];
}
