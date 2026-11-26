/** Local PDF library, full-text, note, organization, and PDF annotation tools. */

import type { Annotation, AnnotationStyle, Paper } from '../../../shared/contracts';
import { extractPdfPagesRange, locatePdfQuoteRects } from '../pdf-pages';
import {
  asInt,
  asString,
  MAX_PAGES_PER_READ,
  paperDisplayTitle,
  truncateOutput,
  type AgentToolContext,
  type OpenAiToolDefinition,
  type PreparedToolCall,
} from './types';

export const LIBRARY_TOOL_DEFINITIONS: readonly OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'list_library_papers',
      description: '列出或筛选用户本地文献库中的论文和研究专题，返回论文 ID、题名、作者、年份、期刊、标签、页数及笔记/批注数量。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '可选关键词，匹配题名、作者、期刊、标签或 DOI' },
          collectionId: { type: 'string', description: '可选研究专题 ID，仅列出该专题下的论文' },
          tag: { type: 'string', description: '可选标签名' },
          status: { type: 'string', enum: ['unread', 'reading', 'read'], description: '可选阅读状态筛选' },
          starredOnly: { type: 'boolean', description: '仅列出已收藏文献' },
          limit: { type: 'integer', description: '返回上限（1-40，默认 20）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_fulltext',
      description: '在本地已建立全文索引的 PDF 正文中按关键词跨论文或单篇检索，返回命中的 paperId、页码和上下文片段。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要检索的中文或英文术语/短语' },
          paperId: { type: 'string', description: '可选，仅限定在该论文内检索' },
          collectionId: { type: 'string', description: '可选，仅限定在该专题内检索' },
          limit: { type: 'integer', description: '返回条数上限（1-30，默认 15）' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_paper_pages',
      description: '按 1-based 页码范围读取本地指定 PDF 论文的原文文本（单次最多连续 5 页），优先读全文索引，未索引时自动在本地直接解析原文。',
      parameters: {
        type: 'object',
        properties: {
          paperId: { type: 'string', description: '目标论文 ID' },
          startPage: { type: 'integer', description: '起始页码（从 1 开始）' },
          endPage: { type: 'integer', description: '结束页码（含，单次最多 startPage+4）' },
        },
        required: ['paperId', 'startPage'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_paper_notes_and_annotations',
      description: '读取指定论文的用户批注（高亮/评论及页码）和论文笔记，或读取指定研究专题的专题笔记。',
      parameters: {
        type: 'object',
        properties: {
          paperId: { type: 'string', description: '目标论文 ID（与 collectionId 二选一或同时提供）' },
          collectionId: { type: 'string', description: '可选研究专题 ID，读取该专题下的专题笔记' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_paper_note',
      description: '【写入操作·需用户批准】为指定论文创建一条新的结构化论文笔记，或追加到已有笔记。',
      parameters: {
        type: 'object',
        properties: {
          paperId: { type: 'string', description: '目标论文 ID' },
          text: { type: 'string', description: 'Markdown 格式的笔记正文（建议包含 [p.X] 原文出处）' },
        },
        required: ['paperId', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_topic_note',
      description: '【写入操作·需用户批准】在指定研究专题下创建一篇专题综述或对比矩阵笔记。',
      parameters: {
        type: 'object',
        properties: {
          collectionId: { type: 'string', description: '目标研究专题 ID' },
          title: { type: 'string', description: '专题笔记标题' },
          text: { type: 'string', description: 'Markdown 格式的专题笔记正文' },
        },
        required: ['collectionId', 'title', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_paper_organization',
      description: '【写入操作·需用户批准】更新指定论文的标签、所属研究专题或阅读状态（不修改原始 PDF）。',
      parameters: {
        type: 'object',
        properties: {
          paperId: { type: 'string', description: '目标论文 ID' },
          addTags: { type: 'array', items: { type: 'string' }, description: '要追加合并的标签列表' },
          collectionId: { type: ['string', 'null'], description: '可选，归入指定专题 ID，或传 null 移出专题' },
          status: { type: 'string', enum: ['unread', 'reading', 'read'], description: '可选阅读状态' },
        },
        required: ['paperId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'annotate_paper',
      description: '【写入·直接操作 PDF 批注】在指定本地 PDF 论文的指定页码上，精确定位原文句子的真实页面坐标并添加彩色高亮/下划线/波浪线批注（绑定 sha256+页码+坐标，不修改原始 PDF，支持一键撤销）。推荐配色语义：yellow=核心结论/创新点，blue=方法架构/公式，green=数据集/实验基线，pink=局限性/审稿质疑。',
      parameters: {
        type: 'object',
        properties: {
          paperId: { type: 'string', description: '目标论文 paperId' },
          page: { type: 'integer', description: '1-based 页码（必须与原文所在页完全一致）' },
          quote: { type: 'string', description: '必须从该页原文精确摘取的连续词句（建议 20–240 字符，便于精准定位页面坐标）' },
          color: { type: 'string', enum: ['yellow', 'green', 'blue', 'pink'], description: '高亮颜色：yellow（核心/创新）、blue（方法/公式）、green（数据/基线）、pink（局限/质疑）' },
          style: { type: 'string', enum: ['highlight', 'underline', 'squiggly'], description: '标注样式（默认 highlight 高亮）' },
          comment: { type: 'string', description: '可选精炼批注评论（中文，说明为何划出此句）' },
        },
        required: ['paperId', 'page', 'quote'],
      },
    },
  },
];

export function prepareLibraryToolCall(
  toolName: string,
  args: Record<string, unknown>,
  ctx: AgentToolContext,
): PreparedToolCall | null {
  const extractRange = ctx.extractPdfRange ?? extractPdfPagesRange;

  switch (toolName) {
    case 'list_library_papers': {
      const query = asString(args.query, 200).toLowerCase();
      const collectionId = asString(args.collectionId, 100);
      const tag = asString(args.tag, 120);
      const status = asString(args.status, 20);
      const starredOnly = args.starredOnly === true;
      const limit = asInt(args.limit, 20, 1, 40);
      const summaryParts = [query && `关键词“${query}”`, collectionId && `专题`, tag && `标签#${tag}`, status && `状态:${status}`, starredOnly && '仅收藏'].filter(Boolean);
      return {
        name: toolName,
        label: '查询本地文献库',
        permission: 'read',
        argsSummary: summaryParts.length ? summaryParts.join(' · ') : `列出前 ${limit} 篇文献`,
        async execute() {
          const snap = ctx.library.snapshot();
          const colNames = new Map(snap.collections.map(c => [c.id, c.name]));
          const indexedIds = new Set(snap.textIndexes.map(i => i.paperId));
          const annCount = new Map<string, number>();
          for (const a of snap.annotations) annCount.set(a.paperId, (annCount.get(a.paperId) ?? 0) + 1);
          const noteCount = new Map<string, number>();
          for (const n of snap.notes) noteCount.set(n.paperId, (noteCount.get(n.paperId) ?? 0) + 1);

          const matched = snap.papers.filter(p => {
            if (collectionId && p.collectionId !== collectionId) return false;
            if (tag && !p.tags.includes(tag)) return false;
            if ((status === 'unread' || status === 'reading' || status === 'read') && p.status !== status) return false;
            if (starredOnly && !p.starred) return false;
            if (query) {
              const hay = [p.title, p.bibliographicTitle ?? '', p.authors, p.venue, p.doi, String(p.year ?? ''), ...p.tags].join(' ').toLowerCase();
              if (!query.split(/\s+/).every(t => hay.includes(t))) return false;
            }
            return true;
          });

          const items = matched.slice(0, limit).map(p => ({
            paperId: p.id,
            title: paperDisplayTitle(p),
            authors: p.authors,
            year: p.year,
            venue: p.venue,
            doi: p.doi,
            tags: p.tags,
            status: p.status,
            collectionId: p.collectionId,
            collectionName: p.collectionId ? colNames.get(p.collectionId) ?? '' : '',
            pageCount: p.pageCount,
            fullTextIndexed: indexedIds.has(p.id),
            annotations: annCount.get(p.id) ?? 0,
            notes: noteCount.get(p.id) ?? 0,
          }));
          const payload = {
            totalMatched: matched.length,
            returned: items.length,
            collections: snap.collections.map(c => ({ id: c.id, name: c.name })),
            papers: items,
          };
          return {
            output: truncateOutput(JSON.stringify(payload, null, 2)),
            summary: `命中 ${matched.length} 篇文献（返回 ${items.length} 篇）`,
          };
        },
      };
    }

    case 'search_fulltext': {
      const query = asString(args.query, 200);
      const paperId = asString(args.paperId, 100);
      const collectionId = asString(args.collectionId, 100);
      const limit = asInt(args.limit, 15, 1, 30);
      return {
        name: toolName,
        label: '全文索引检索',
        permission: 'read',
        argsSummary: query ? `“${query}”` : '（空查询）',
        async execute() {
          if (!query) return { output: '请提供非空的检索词 query。', summary: '查询词为空' };
          const snap = ctx.library.snapshot();
          const paperMap = new Map(snap.papers.map(p => [p.id, p]));
          const hits = ctx.library.searchFullText(query).filter(hit => {
            if (paperId && hit.paperId !== paperId) return false;
            if (collectionId && paperMap.get(hit.paperId)?.collectionId !== collectionId) return false;
            return true;
          });
          const sliced = hits.slice(0, limit).map(hit => {
            const p = paperMap.get(hit.paperId);
            return {
              paperId: hit.paperId,
              paperTitle: p ? paperDisplayTitle(p) : hit.paperId,
              page: hit.page,
              snippet: hit.snippet,
            };
          });
          const indexedCount = snap.textIndexes.length;
          return {
            output: truncateOutput(JSON.stringify({
              query,
              totalHits: hits.length,
              indexedPaperCount: indexedCount,
              totalPaperCount: snap.papers.length,
              hits: sliced,
              hint: hits.length === 0 && indexedCount < snap.papers.length
                ? '部分文献尚未建立全文索引；如需查看特定论文原文，可直接调用 read_paper_pages(paperId, startPage, endPage)。'
                : undefined,
            }, null, 2)),
            summary: hits.length ? `找到 ${hits.length} 处页内匹配` : '全文索引无匹配（可直接按页读取原文）',
          };
        },
      };
    }

    case 'read_paper_pages': {
      const paperId = asString(args.paperId, 100);
      const startPage = asInt(args.startPage, 1, 1, 10000);
      const endPage = asInt(args.endPage, startPage + 2, startPage, startPage + MAX_PAGES_PER_READ - 1);
      return {
        name: toolName,
        label: '读取论文原文页',
        permission: 'read',
        argsSummary: `第 ${startPage}${endPage > startPage ? `–${endPage}` : ''} 页`,
        async execute() {
          if (!paperId) return { output: '缺少 paperId 参数。', summary: '缺少论文 ID' };
          const snap = ctx.library.snapshot();
          const paper = snap.papers.find(p => p.id === paperId);
          if (!paper) return { output: `未找到论文 ID: ${paperId}`, summary: '论文不存在' };

          let pages = ctx.library.getIndexedPages(paper.id, startPage, endPage);
          let totalPages = paper.pageCount;
          let source = 'text_index';

          if (pages.length === 0) {
            const bytes = ctx.library.readPdf(paper.id);
            const extracted = await extractRange(bytes, startPage, endPage);
            pages = extracted.pages;
            totalPages = extracted.totalPages;
            source = 'pdf_direct';
          }

          const hasText = pages.some(p => p.text.trim().length > 0);
          const body = hasText
            ? pages.map(p => `[paper:${paper.id}|p.${p.page}]\n${p.text || '（本页无可提取文本）'}`).join('\n\n')
            : '（所选页码未提取到可读文本，该 PDF 可能是扫描件，当前不提供 OCR）';
          const header = `论文：${paperDisplayTitle(paper)}\npaperId: ${paper.id}\n作者：${paper.authors || '未知'}\n年份：${paper.year ?? '未知'}\n总页数：${totalPages || '未知'}\n来源：${source === 'text_index' ? '本地全文索引' : '本地 PDF 直读'}\n\n`;
          return {
            output: truncateOutput(header + body),
            summary: `已读取《${paperDisplayTitle(paper).slice(0, 28)}》第 ${startPage}${endPage > startPage ? `–${endPage}` : ''} 页`,
          };
        },
      };
    }

    case 'read_paper_notes_and_annotations': {
      const paperId = asString(args.paperId, 100);
      const collectionId = asString(args.collectionId, 100);
      return {
        name: toolName,
        label: '读取批注与笔记',
        permission: 'read',
        argsSummary: paperId ? '读取论文批注与笔记' : collectionId ? '读取专题笔记' : '读取概览',
        async execute() {
          const snap = ctx.library.snapshot();
          const result: Record<string, unknown> = {};
          if (paperId) {
            const paper = snap.papers.find(p => p.id === paperId);
            if (!paper) return { output: `未找到论文 ID: ${paperId}`, summary: '论文不存在' };
            const annotations = snap.annotations
              .filter(a => a.paperId === paperId)
              .sort((a, b) => a.page - b.page)
              .slice(0, 60)
              .map(a => ({ page: a.page, kind: a.kind, color: a.color, quote: a.quote.slice(0, 600), comment: a.comment.slice(0, 800) }));
            const notes = snap.notes
              .filter(n => n.paperId === paperId)
              .map(n => ({ id: n.id, updatedAt: n.updatedAt, text: n.text.slice(0, 4000) }));
            result.paper = { id: paper.id, title: paperDisplayTitle(paper) };
            result.annotations = annotations;
            result.notes = notes;
          }
          if (collectionId) {
            const col = snap.collections.find(c => c.id === collectionId);
            result.collection = col ?? null;
            result.topicNotes = snap.topicNotes
              .filter(t => t.collectionId === collectionId)
              .map(t => ({ id: t.id, title: t.title, updatedAt: t.updatedAt, text: t.text.slice(0, 4000) }));
          }
          if (!paperId && !collectionId) {
            result.hint = '请提供 paperId 或 collectionId。';
          }
          const annN = Array.isArray(result.annotations) ? result.annotations.length : 0;
          const noteN = Array.isArray(result.notes) ? result.notes.length : 0;
          const topicN = Array.isArray(result.topicNotes) ? result.topicNotes.length : 0;
          return {
            output: truncateOutput(JSON.stringify(result, null, 2)),
            summary: `读取到 ${annN} 条批注、${noteN} 篇论文笔记${topicN ? `、${topicN} 篇专题笔记` : ''}`,
          };
        },
      };
    }

    case 'save_paper_note': {
      const paperId = asString(args.paperId, 100);
      const noteText = typeof args.text === 'string' ? args.text.trim().slice(0, 50000) : '';
      const snap = ctx.library.snapshot();
      const paper = snap.papers.find(p => p.id === paperId);
      const targetTitle = paper ? paperDisplayTitle(paper) : paperId || '未知论文';
      return {
        name: toolName,
        label: '保存论文笔记',
        permission: 'write',
        autoApproveInWorkspace: true,
        argsSummary: `写入《${targetTitle.slice(0, 32)}》`,
        preview: `目标文献：${targetTitle}\n\n拟保存笔记内容：\n${noteText.slice(0, 1200)}${noteText.length > 1200 ? '\n…（共 ' + noteText.length + ' 字）' : ''}`,
        async execute() {
          if (!paperId || !noteText) throw new Error('保存论文笔记需要有效的 paperId 和非空 text');
          const saved = ctx.library.saveNote(paperId, noteText);
          return {
            output: JSON.stringify({ saved: true, noteId: saved.id, paperId: saved.paperId }),
            summary: `已写入《${targetTitle.slice(0, 26)}》论文笔记`,
            mutatedLibrary: true,
            undoAction: { kind: 'delete_paper_note', noteId: saved.id, summary: `已撤销写入《${targetTitle.slice(0, 24)}》论文笔记` },
          };
        },
      };
    }

    case 'save_topic_note': {
      const collectionId = asString(args.collectionId, 100);
      const title = asString(args.title, 200);
      const noteText = typeof args.text === 'string' ? args.text.trim().slice(0, 50000) : '';
      const snap = ctx.library.snapshot();
      const col = snap.collections.find(c => c.id === collectionId);
      const colName = col?.name ?? (collectionId || '未知专题');
      return {
        name: toolName,
        label: '保存专题综述笔记',
        permission: 'write',
        autoApproveInWorkspace: true,
        argsSummary: `专题「${colName}」· ${title.slice(0, 28)}`,
        preview: `目标专题：${colName}\n标题：${title}\n\n拟保存正文：\n${noteText.slice(0, 1200)}${noteText.length > 1200 ? '\n…（共 ' + noteText.length + ' 字）' : ''}`,
        async execute() {
          if (!collectionId || !title || !noteText) throw new Error('保存专题笔记需要有效的 collectionId、title 和 text');
          const saved = ctx.library.saveTopicNote(collectionId, title, noteText);
          return {
            output: JSON.stringify({ saved: true, topicNoteId: saved.id, collectionId: saved.collectionId }),
            summary: `已保存专题笔记「${title.slice(0, 26)}」`,
            mutatedLibrary: true,
            undoAction: { kind: 'delete_topic_note', topicNoteId: saved.id, summary: `已撤销保存专题笔记「${title.slice(0, 24)}」` },
          };
        },
      };
    }

    case 'update_paper_organization': {
      const paperId = asString(args.paperId, 100);
      const addTags = Array.isArray(args.addTags)
        ? args.addTags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map(t => t.trim().slice(0, 60)).slice(0, 20)
        : [];
      const hasCollection = Object.hasOwn(args, 'collectionId') && (args.collectionId === null || typeof args.collectionId === 'string');
      const collectionId = hasCollection ? (args.collectionId === null ? null : asString(args.collectionId, 100)) : undefined;
      const statusRaw = asString(args.status, 20);
      const status = statusRaw === 'unread' || statusRaw === 'reading' || statusRaw === 'read' ? statusRaw : undefined;

      const snap = ctx.library.snapshot();
      const paper = snap.papers.find(p => p.id === paperId);
      const targetTitle = paper ? paperDisplayTitle(paper) : paperId || '未知论文';
      const colMap = new Map(snap.collections.map(c => [c.id, c.name]));
      const diffLines: string[] = [`目标文献：${targetTitle}`];
      if (addTags.length) diffLines.push(`追加标签：${addTags.join('、')}`);
      if (collectionId !== undefined) diffLines.push(`归入专题：${collectionId === null ? '（移出专题）' : colMap.get(collectionId) ?? collectionId}`);
      if (status) diffLines.push(`阅读状态：${status}`);

      return {
        name: toolName,
        label: '整理文献标签/专题',
        permission: 'write',
        argsSummary: `更新《${targetTitle.slice(0, 28)}》`,
        preview: diffLines.join('\n'),
        async execute() {
          const latest = ctx.library.snapshot().papers.find(p => p.id === paperId);
          if (!latest) throw new Error('目标文献不存在');
          const patch: { tags?: string[]; collectionId?: string | null; status?: Paper['status'] } = {};
          if (addTags.length) patch.tags = [...new Set([...latest.tags, ...addTags])];
          if (collectionId !== undefined) patch.collectionId = collectionId;
          if (status) patch.status = status;
          if (!Object.keys(patch).length) return { output: '未指定任何变更字段。', summary: '无变更' };
          const prev = { tags: [...latest.tags], collectionId: latest.collectionId, status: latest.status };
          ctx.library.updatePaper(paperId, patch);
          return {
            output: JSON.stringify({ updated: true, paperId, patch }),
            summary: `已更新《${targetTitle.slice(0, 24)}》归类信息`,
            mutatedLibrary: true,
            undoAction: { kind: 'restore_paper_org', paperId, prev, summary: `已恢复《${targetTitle.slice(0, 22)}》原有标签与专题归类` },
          };
        },
      };
    }

    case 'annotate_paper': {
      const paperId = asString(args.paperId, 100);
      const page = asInt(args.page, 1, 1, 10000);
      const quote = typeof args.quote === 'string' ? args.quote.trim().slice(0, 1200) : '';
      const colorRaw = asString(args.color, 20);
      const color: Annotation['color'] =
        colorRaw === 'green' || colorRaw === 'blue' || colorRaw === 'pink' ? colorRaw : 'yellow';
      const styleRaw = asString(args.style, 20);
      const style: AnnotationStyle =
        styleRaw === 'underline' || styleRaw === 'squiggly' ? styleRaw : 'highlight';
      const comment = typeof args.comment === 'string' ? args.comment.trim().slice(0, 4000) : '';
      const colorLabels: Record<Annotation['color'], string> = {
        yellow: '黄色',
        blue: '蓝色',
        green: '绿色',
        pink: '粉色',
      };
      const snap = ctx.library.snapshot();
      const paper = snap.papers.find(p => p.id === paperId);
      const targetTitle = paper ? paperDisplayTitle(paper) : paperId || '未知论文';
      return {
        name: toolName,
        label: '在 PDF 添加高亮批注',
        permission: 'write',
        autoApproveInWorkspace: true,
        argsSummary: `《${targetTitle.slice(0, 20)}》p.${page} · ${colorLabels[color]}${comment ? '批注' : '高亮'}`,
        preview: [
          `目标论文：${targetTitle}（第 ${page} 页）`,
          `样式配色：${colorLabels[color]} · ${style === 'underline' ? '下划线' : style === 'squiggly' ? '波浪线' : '荧光高亮'}`,
          `原文摘句：“${quote.slice(0, 260)}${quote.length > 260 ? '…' : ''}”`,
          comment ? `批注评论：${comment.slice(0, 400)}` : '',
        ].filter(Boolean).join('\n'),
        async execute() {
          if (!ctx.library.addAnnotation) throw new Error('当前环境不支持自动写入 PDF 批注');
          if (!paper) throw new Error(`找不到本地论文（paperId: ${paperId}）`);
          if (!quote || quote.length < 3) throw new Error('quote 摘录内容过短，请提供该页上的原文句子');

          const bytes = ctx.library.readPdf(paper.id);
          const locator = ctx.locatePdfQuoteRects ?? locatePdfQuoteRects;
          const located = await locator(bytes, page, quote);
          if (!located || located.rects.length === 0) {
            return {
              output: JSON.stringify({
                annotated: false,
                reason: `未能在第 ${page} 页的 PDF 文本坐标中定位到该句，请先调用 read_paper_pages 核对精确原文或缩短摘句重试。`,
              }),
              summary: `第 ${page} 页未定位到该句`,
            };
          }

          const created = ctx.library.addAnnotation({
            paperId: paper.id,
            page,
            kind: comment ? 'comment' : 'highlight',
            style,
            color,
            quote: located.matchedQuote,
            comment,
            rects: located.rects,
          });
          return {
            output: JSON.stringify({
              annotated: true,
              annotationId: created.id,
              paperId: paper.id,
              page: created.page,
              color: created.color,
              rectCount: created.rects.length,
              matchedQuote: created.quote.slice(0, 200),
            }),
            summary: `已在第 ${page} 页标${colorLabels[color]}（${created.rects.length} 行）`,
            mutatedLibrary: true,
            undoAction: {
              kind: 'delete_annotation',
              annotationId: created.id,
              summary: `已撤销第 ${page} 页的${colorLabels[color]}批注`,
            },
          };
        },
      };
    }

    default:
      return null;
  }
}
