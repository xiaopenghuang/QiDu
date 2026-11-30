/** Personal research memory, unified knowledge base search, and comparison matrix tools. */

import type { AgentMemoryCategory, Annotation } from '../../../shared/contracts';
import { searchPersonalKnowledgeBase, type KnowledgeSourceKind } from '../knowledge';
import {
  asInt,
  asString,
  paperDisplayTitle,
  truncateOutput,
  type AgentToolContext,
  type OpenAiToolDefinition,
  type PreparedToolCall,
} from './types';

export const KNOWLEDGE_TOOL_DEFINITIONS: readonly OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'search_research_memory',
      description: '检索用户已保存的长期科研记忆（研究背景、课题核证结论、写作偏好、术语约定），避免遗忘跨会话沉淀的知识。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '可选关键词，留空则返回全部记忆条目的摘要' },
          category: { type: 'string', enum: ['profile', 'finding', 'preference', 'terminology'], description: '可选分类筛选' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_research_memory',
      description: '【写入操作·需用户批准】将值得跨会话长期沉淀的课题结论、研究方向、写作偏好或术语约定写入本地记忆库。',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', enum: ['profile', 'finding', 'preference', 'terminology'], description: '记忆分类' },
          title: { type: 'string', description: '简短记忆标题（不超过 60 字）' },
          content: { type: 'string', description: '精炼可复用的记忆内容（建议附关键依据或指标）' },
          pinned: { type: 'boolean', description: '是否置顶为常驻核心记忆（默认 true）' },
        },
        required: ['category', 'title', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_knowledge_base',
      description: '统一检索用户个人科研知识库（跨论文 PDF 高亮批注、论文/专题笔记、结构化对比矩阵与长期科研记忆）。撰写综述、SCI 润色引证、汇总某类颜色批注（如所有标粉的局限性）或盘点已有研究积累时优先调用。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索关键词（留空则按过滤条件汇总全部条目，如汇总某专题对比矩阵或某颜色批注）' },
          sources: {
            type: 'array',
            items: { type: 'string', enum: ['annotations', 'notes', 'matrix', 'memories'] },
            description: '限定知识来源子集（默认全查：annotations 批注、notes 笔记、matrix 对比矩阵、memories 长期记忆）',
          },
          paperId: { type: 'string', description: '可选：仅查指定论文' },
          collectionId: { type: 'string', description: '可选：仅查指定专题' },
          color: { type: 'string', enum: ['yellow', 'green', 'blue', 'pink'], description: '可选：仅查指定颜色的 PDF 高亮批注（如 pink=局限性、green=实验数据）' },
          limit: { type: 'integer', description: '返回条数上限（1-40，默认 18）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_comparison_matrix',
      description: '【写入·沉淀进个人对比矩阵】将精读核证后的论文核心维度（如研究问题、核心方法、数据集与工况、基线与核心指标、局限与启发）结构化写入栖读持久化对比矩阵，支持一键撤销。读完或批注完一篇论文后，可将要点直接沉淀进矩阵供后续综述与 SCI 写作复用。',
      parameters: {
        type: 'object',
        properties: {
          paperId: { type: 'string', description: '目标论文 paperId' },
          scopeKey: { type: 'string', description: '可选矩阵范围："library" 或 "collection:<collectionId>"（默认优先写入该论文所属专题矩阵，未归类则写入 "library"）' },
          entries: {
            type: 'array',
            description: '要写入的维度列表（可传列 ID 或中文列名，如“核心方法”“基线与核心指标”）',
            items: {
              type: 'object',
              properties: {
                column: { type: 'string', description: '列 ID 或列名（例如 problem / method / 核心方法 / 基线与核心指标）' },
                value: { type: 'string', description: '精炼要点文本（可含 [p.X]）' },
                pages: { type: 'array', items: { type: 'integer' }, description: '依据页码数组（例如 [2, 5]）' },
              },
              required: ['column', 'value'],
            },
          },
        },
        required: ['paperId', 'entries'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_skill_file',
      description: '【只读·技能扩展资源】读取指定科研技能文件夹内附带的参考文档或脚本（如 references/*.md、templates/*、scripts/*.py），用于配合 GitHub 导入的技能包按需查阅详细规范与模板。',
      parameters: {
        type: 'object',
        properties: {
          skillId: { type: 'string', description: '技能 ID（即提示词中给出的 skillId）' },
          path: { type: 'string', description: '相对于该技能文件夹的资源路径（如 "references/gb7714.md"）' },
          startLine: { type: 'integer', description: '起始行号（从 1 开始，默认 1）' },
          endLine: { type: 'integer', description: '结束行号（含，单次最多 300 行）' },
        },
        required: ['skillId', 'path'],
      },
    },
  },
];

export function prepareKnowledgeToolCall(
  toolName: string,
  args: Record<string, unknown>,
  ctx: AgentToolContext,
): PreparedToolCall | null {
  switch (toolName) {
    case 'search_research_memory': {
      const query = asString(args.query, 200).toLowerCase();
      const catRaw = asString(args.category, 30);
      const category = catRaw === 'profile' || catRaw === 'finding' || catRaw === 'preference' || catRaw === 'terminology' ? catRaw : undefined;
      return {
        name: toolName,
        label: '检索科研长期记忆',
        permission: 'read',
        argsSummary: query ? `检索“${query}”` : category ? `分类：${category}` : '列出全部长期记忆',
        async execute() {
          if (!ctx.memory) return { output: '长期记忆库尚未启用。', summary: '无记忆' };
          const all = ctx.memory.list();
          const matched = all.filter(item => {
            if (category && item.category !== category) return false;
            if (!query) return true;
            const hay = `${item.title} ${item.content}`.toLowerCase();
            return query.split(/\s+/).every(token => hay.includes(token));
          });
          return {
            output: truncateOutput(JSON.stringify({
              total: matched.length,
              memories: matched.slice(0, 20).map(m => ({
                id: m.id,
                category: m.category,
                title: m.title,
                content: m.content,
                pinned: m.pinned,
                updatedAt: m.updatedAt,
              })),
            }, null, 2)),
            summary: `命中 ${matched.length} 条长期记忆`,
          };
        },
      };
    }

    case 'save_research_memory': {
      const catRaw = asString(args.category, 30);
      const category: AgentMemoryCategory =
        catRaw === 'profile' || catRaw === 'finding' || catRaw === 'preference' || catRaw === 'terminology'
          ? catRaw
          : 'finding';
      const title = asString(args.title, 80);
      const content = asString(args.content, 2000);
      const pinned = args.pinned !== false;
      const catNames: Record<AgentMemoryCategory, string> = {
        profile: '研究背景',
        finding: '课题结论',
        preference: '写作偏好',
        terminology: '术语约定',
      };
      return {
        name: toolName,
        label: '写入科研长期记忆',
        permission: 'write',
        autoApproveInWorkspace: true,
        argsSummary: `[${catNames[category]}] ${title || '新记忆'}`,
        preview: `分类：${catNames[category]}${pinned ? '（置顶为常驻记忆）' : '（归档按需检索）'}\n标题：${title}\n\n内容：\n${content}`,
        async execute() {
          if (!ctx.memory) throw new Error('长期记忆服务未就绪');
          if (!title || !content) throw new Error('保存记忆需要有效的 title 和 content');
          const saved = ctx.memory.save({ category, title, content, pinned }, 'agent');
          return {
            output: JSON.stringify({ saved: true, memoryId: saved.id, title: saved.title, pinned: saved.pinned }),
            summary: `已记入长期记忆「${saved.title.slice(0, 22)}」`,
            undoAction: { kind: 'delete_memory', memoryId: saved.id, summary: `已撤销写入长期记忆「${saved.title.slice(0, 20)}」` },
          };
        },
      };
    }

    case 'search_knowledge_base': {
      const query = asString(args.query, 240);
      const paperId = asString(args.paperId, 100) || undefined;
      const collectionId = asString(args.collectionId, 100) || undefined;
      const colorRaw = asString(args.color, 16).toLowerCase();
      const color: Annotation['color'] | undefined =
        colorRaw === 'yellow' || colorRaw === 'green' || colorRaw === 'blue' || colorRaw === 'pink' ? colorRaw : undefined;
      const limit = asInt(args.limit, 18, 1, 40);
      const sources: KnowledgeSourceKind[] = Array.isArray(args.sources)
        ? args.sources.filter(
            (s): s is KnowledgeSourceKind => s === 'annotations' || s === 'notes' || s === 'matrix' || s === 'memories',
          )
        : [];
      return {
        name: toolName,
        label: '检索个人科研知识库',
        permission: 'read',
        argsSummary: query
          ? `“${query.slice(0, 28)}”${color ? ` · ${color}` : ''}`
          : color
            ? `汇总 ${color} 颜色批注`
            : sources.length
              ? `汇总 ${sources.join('/')}`
              : '汇总个人知识库',
        async execute() {
          const snapshot = ctx.library.snapshot();
          const memories = ctx.memory?.list() ?? [];
          const matrices = ctx.matrix?.listMatrices() ?? [];
          const result = searchPersonalKnowledgeBase(
            { query, sources: sources.length ? sources : undefined, paperId, collectionId, color, limit },
            { snapshot, memories, matrices },
          );
          return {
            output: truncateOutput(JSON.stringify(result, null, 2)),
            summary: `命中 ${result.totalMatched} 条（批注 ${result.countsBySource.annotations} · 笔记 ${result.countsBySource.notes} · 矩阵 ${result.countsBySource.matrix} · 记忆 ${result.countsBySource.memories}）`,
          };
        },
      };
    }

    case 'update_comparison_matrix': {
      const paperId = asString(args.paperId, 100);
      const rawScopeKey = asString(args.scopeKey, 120);
      const rawEntries = Array.isArray(args.entries) ? args.entries : [];
      const entries: Array<{ column: string; value: string; pages: number[] }> = [];
      for (const item of rawEntries.slice(0, 12)) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const column = asString(rec.column, 80);
        const value = asString(rec.value, 2000);
        const pages = Array.isArray(rec.pages)
          ? rec.pages.filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1 && p <= 9999)
          : [];
        if (column && value) entries.push({ column, value, pages });
      }
      const snap = ctx.library.snapshot();
      const paper = snap.papers.find(p => p.id === paperId);
      const targetTitle = paper ? paperDisplayTitle(paper) : paperId || '未知论文';
      const resolvedScopeKey = rawScopeKey === 'library' || /^collection:[a-zA-Z0-9-]{1,100}$/.test(rawScopeKey)
        ? rawScopeKey
        : paper?.collectionId
          ? `collection:${paper.collectionId}`
          : 'library';
      const previewLines = [
        `目标论文：${targetTitle}`,
        `矩阵范围：${resolvedScopeKey === 'library' ? '全库对比矩阵' : resolvedScopeKey}`,
        ...entries.map(e => `- 【${e.column}】${e.value.slice(0, 140)}${e.pages.length ? ` (p.${e.pages.join(',')})` : ''}`),
      ];
      return {
        name: toolName,
        label: '沉淀要点进对比矩阵',
        permission: 'write',
        autoApproveInWorkspace: true,
        argsSummary: `《${targetTitle.slice(0, 22)}》(${entries.length} 列)`,
        preview: previewLines.join('\n'),
        async execute() {
          if (!ctx.matrix) throw new Error('对比矩阵服务未就绪');
          if (!paper) throw new Error(`未找到 paperId="${paperId}" 对应的本地文献`);
          if (entries.length === 0) throw new Error('请至少提供 1 条有效的 entries（column 与 value）');

          const matrix = ctx.matrix.getMatrix(resolvedScopeKey);
          const prevCells: Array<{ columnId: string; value: string; pages: number[] }> = [];
          const updatedColumns: string[] = [];
          const unmatchedColumns: string[] = [];

          for (const entry of entries) {
            const needle = entry.column.toLowerCase();
            const matchedCol = matrix.columns.find(
              c => c.id.toLowerCase() === needle || c.label.toLowerCase() === needle || c.label.toLowerCase().includes(needle),
            );
            if (!matchedCol) {
              unmatchedColumns.push(entry.column);
              continue;
            }
            const existing = matrix.cells.find(c => c.paperId === paper.id && c.columnId === matchedCol.id);
            prevCells.push({
              columnId: matchedCol.id,
              value: existing?.value ?? '',
              pages: existing?.pages ? [...existing.pages] : [],
            });
            ctx.matrix.saveCell(
              { scopeKey: resolvedScopeKey, paperId: paper.id, columnId: matchedCol.id, value: entry.value, pages: entry.pages },
              'agent',
            );
            updatedColumns.push(matchedCol.label);
          }

          if (updatedColumns.length === 0) {
            throw new Error(`未匹配到有效矩阵列（可用列：${matrix.columns.map(c => `${c.id}/${c.label}`).join('、')}）`);
          }

          return {
            output: JSON.stringify({
              updated: true,
              scopeKey: resolvedScopeKey,
              paperId: paper.id,
              updatedColumns,
              ...(unmatchedColumns.length ? { unmatchedColumns } : {}),
            }),
            summary: `已沉淀 ${updatedColumns.length} 项维度进对比矩阵`,
            mutatedLibrary: true,
            undoAction: {
              kind: 'restore_matrix_cells',
              scopeKey: resolvedScopeKey,
              paperId: paper.id,
              cells: prevCells,
              summary: `已撤销《${targetTitle.slice(0, 20)}》的 ${updatedColumns.length} 项对比矩阵写入`,
            },
          };
        },
      };
    }

    case 'read_skill_file': {
      const skillId = asString(args.skillId, 100);
      const relPath = asString(args.path, 300);
      const startLine = asInt(args.startLine, 1, 1, 100000);
      const endLine = args.endLine !== undefined ? asInt(args.endLine, startLine + 299, startLine, 100000) : undefined;
      return {
        name: toolName,
        label: '查阅技能参考文档',
        permission: 'read',
        argsSummary: `${skillId || 'skill'} / ${relPath || '未指定'}`,
        async execute() {
          if (!ctx.skills) return { output: '技能资源读取服务未就绪。', summary: '服务不可用' };
          if (!skillId || !relPath) return { output: '请提供有效的 skillId 与 path 参数。', summary: '参数缺失' };
          const res = ctx.skills.readResourceFile(skillId, relPath, startLine, endLine);
          return {
            output: truncateOutput(`【技能 ${skillId} · ${res.relPath} | 第 ${res.startLine}-${res.endLine} 行 / 共 ${res.totalLines} 行】\n${res.content}`),
            summary: `已读 ${res.relPath}（L${res.startLine}-${res.endLine}）`,
          };
        },
      };
    }

    default:
      return null;
  }
}
