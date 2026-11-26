/** Pure System Prompt, Pinned Memory, and @-Mention context builders for Research Agent ("栖研"). */

import type {
  AgentMemoryCategory,
  AgentMemoryEntry,
  AgentMentionRef,
  AgentScope,
  AgentWritePolicy,
  LibrarySnapshot,
} from '../../shared/contracts';

export function buildPinnedMemoriesBlock(
  allMemories: readonly AgentMemoryEntry[],
  skillId?: string,
): string {
  if (!allMemories.length) return '';
  const writingFocused = skillId === 'sci-polish' || skillId === 'literature-review' || skillId === 'storm-review';
  const pinned = allMemories.filter(m => m.pinned);
  if (writingFocused) {
    const rank = (cat: AgentMemoryCategory) => (cat === 'preference' ? 0 : cat === 'terminology' ? 1 : cat === 'finding' ? 2 : 3);
    pinned.sort((a, b) => rank(a.category) - rank(b.category));
  }
  const archivedCount = allMemories.length - pinned.length;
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

export function buildMentionsBlock(
  snap: LibrarySnapshot,
  mentions: readonly AgentMentionRef[] | undefined,
): string {
  if (!mentions || mentions.length === 0) return '';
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

export interface AgentSystemPromptInput {
  snapshot: LibrarySnapshot;
  scope: AgentScope;
  skillId?: string;
  resolvedSkill: { label: string; instructions: string } | null;
  memories: readonly AgentMemoryEntry[];
  researchProfile: string;
  writePolicy: AgentWritePolicy;
  allowOnlineSearch: boolean;
  workspaceDir?: string;
  mentions?: readonly AgentMentionRef[];
}

export function buildAgentSystemPrompt(input: AgentSystemPromptInput): string {
  const {
    snapshot: snap,
    scope,
    skillId,
    resolvedSkill,
    memories,
    researchProfile,
    writePolicy,
    allowOnlineSearch,
    workspaceDir = '',
    mentions,
  } = input;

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
  const memoryBlock = buildPinnedMemoriesBlock(memories, skillId);
  const mentionsBlock = buildMentionsBlock(snap, mentions);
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
