/** Online academic search (OpenAlex/Crossref/arXiv), web search, webpage reader, and OA PDF import tools. */

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcademicSearchSource } from '../../../shared/academic-search';
import {
  assertSafePublicHttpUrl,
  downloadOpenAccessPdfBytes,
  fetchWebpageContent,
  searchArxivPapers,
  searchWebPages,
} from '../web';
import {
  asInt,
  asString,
  paperDisplayTitle,
  truncateOutput,
  type AgentToolContext,
  type OpenAiToolDefinition,
  type PreparedToolCall,
} from './types';

export const ONLINE_TOOL_DEFINITIONS: readonly OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'search_online_literature',
      description: '联网检索 OpenAlex、Crossref 或 arXiv 学术文献库，返回真实带 DOI/arXiv ID 的题名、作者、年份、期刊/分类、摘要及开放 PDF 链接，用于补充本地文献库未涵盖的相关研究。检索最新预印本或带代码论文推荐选 arxiv（并可直接配合 download_open_access_pdf 下载入库）。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '中英文学术检索关键词（arXiv 也支持 ti:/au:/cat: 前缀）' },
          source: { type: 'string', enum: ['openalex', 'crossref', 'arxiv'], description: '数据源：openalex（默认，综合学术）、crossref（正式出版物 DOI）、arxiv（最新预印本，含开放 PDF 链接）' },
          sortBy: { type: 'string', enum: ['relevance', 'submittedDate', 'lastUpdatedDate'], description: '仅 arXiv 生效：按相关性或最新提交时间排序（默认 relevance）' },
          limit: { type: 'integer', description: '返回条数上限（1-10，默认 6）' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: '联网进行通用网页搜索（用于查找 GitHub 开源代码仓库、公开数据集主页、框架官方文档、报错解决方案、会议官网、技术博客等非论文信息）。返回网页标题、URL 与摘要，可进一步调用 fetch_webpage 读取正文。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词（可带 site:github.com 等限定词）' },
          limit: { type: 'integer', description: '返回结果数量（1-10，默认 6）' },
          engine: { type: 'string', enum: ['auto', 'bing', 'duckduckgo'], description: '搜索引擎偏好（默认 auto 自动回退）' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_webpage',
      description: '抓取并清洗指定公网 URL 的正文内容（自动去除导航/脚本噪声；传入 GitHub 仓库或文件链接时会自动读取 README.md 或源码原文）。支持 startOffset 分段翻页阅读长文档。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '目标公网 http/https 网址' },
          maxChars: { type: 'integer', description: '单次返回最大字符数（500-24000，默认 12000）' },
          startOffset: { type: 'integer', description: '正文起始字符偏移（用于续读超长网页，默认 0）' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'download_open_access_pdf',
      description: '【写入·需批准】下载开放获取论文 PDF（如 arXiv PDF、OpenReview、PMC 或开放获取期刊直链）并直接导入栖读本地文献库（自动按 sha256 去重并触发后台元数据与全文索引）。导入成功后即可立刻调用 read_paper_pages / annotate_paper 精读并划重点。',
      parameters: {
        type: 'object',
        properties: {
          pdfUrl: { type: 'string', description: '开放获取 PDF 直链（也支持传入 https://arxiv.org/abs/<id> 自动转为 PDF 链接）' },
          title: { type: 'string', description: '建议的论文标题/文件名（可选，便于导入展示）' },
          collectionId: { type: 'string', description: '可选：归入指定本地专题 ID' },
        },
        required: ['pdfUrl'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_online_reference',
      description: '【写入操作·需用户批准】将 search_online_literature 查到的指定在线文献书目保存到栖读本地「已保存书目」库中。',
      parameters: {
        type: 'object',
        properties: {
          resultId: { type: 'string', description: 'search_online_literature 返回的 resultId' },
          retrievedAt: { type: 'string', description: '对应的 retrievedAt 时间戳' },
          title: { type: 'string', description: '文献题名（用于在审批卡片中清晰展示）' },
        },
        required: ['resultId', 'retrievedAt'],
      },
    },
  },
];

export function prepareOnlineToolCall(
  toolName: string,
  args: Record<string, unknown>,
  ctx: AgentToolContext,
): PreparedToolCall | null {
  switch (toolName) {
    case 'search_online_literature': {
      const query = asString(args.query, 200);
      const sourceRaw = asString(args.source, 20).toLowerCase();
      const source: AcademicSearchSource | 'arxiv' =
        sourceRaw === 'crossref' ? 'crossref' : sourceRaw === 'arxiv' ? 'arxiv' : 'openalex';
      const sortRaw = asString(args.sortBy, 30);
      const sortBy: 'relevance' | 'submittedDate' | 'lastUpdatedDate' =
        sortRaw === 'submittedDate' || sortRaw === 'lastUpdatedDate' ? sortRaw : 'relevance';
      const limit = asInt(args.limit, 6, 1, 10);
      const sourceLabel = source === 'crossref' ? 'Crossref' : source === 'arxiv' ? 'arXiv' : 'OpenAlex';
      return {
        name: toolName,
        label: `联网检索 (${sourceLabel})`,
        permission: 'read',
        argsSummary: `检索“${query}”`,
        async execute() {
          if (!ctx.allowOnlineSearch) {
            return {
              output: '当前栖研已关闭联网检索权限（纯离线模式）。请仅基于本地文献库作答，或提示用户在「栖研设置 → 行为与画像」开启联网检索。',
              summary: '离线模式已拦截联网',
            };
          }
          if (!query) return { output: '请提供检索关键词。', summary: '空检索词' };
          if (source === 'arxiv') {
            const res = await searchArxivPapers(query, {
              limit,
              sortBy,
              fetchImpl: ctx.fetchImpl,
              signal: ctx.signal,
            });
            return {
              output: truncateOutput(JSON.stringify({
                source: 'arxiv',
                query: res.query,
                matchedCount: res.total,
                returned: res.items.length,
                items: res.items,
              }, null, 2)),
              summary: `arXiv 命中 ${res.total} 篇（返回 ${res.items.length} 篇）`,
            };
          }
          if (!ctx.onlineSearch) {
            return { output: '当前环境未挂载 OpenAlex/Crossref 检索服务，可改用 source="arxiv" 检索 arXiv 预印本。', summary: '服务不可用' };
          }
          const page = await ctx.onlineSearch.search(query, source);
          const items = page.items.slice(0, limit).map(item => ({
            resultId: item.id,
            retrievedAt: item.retrievedAt,
            source: item.source,
            title: item.metadata.title,
            authors: item.metadata.authors,
            year: item.metadata.year,
            venue: item.metadata.venue,
            doi: item.metadata.doi,
            url: item.url,
            abstract: item.abstract.slice(0, 500),
          }));
          return {
            output: truncateOutput(JSON.stringify({
              source: page.source,
              query: page.query,
              matchedCount: page.total,
              returned: items.length,
              items,
            }, null, 2)),
            summary: `联网命中 ${page.total} 篇（返回 ${items.length} 篇）`,
          };
        },
      };
    }

    case 'web_search': {
      const query = asString(args.query, 240);
      const limit = asInt(args.limit, 6, 1, 10);
      const engineRaw = asString(args.engine, 20).toLowerCase();
      const engine: 'auto' | 'bing' | 'duckduckgo' =
        engineRaw === 'bing' || engineRaw === 'duckduckgo' ? engineRaw : 'auto';
      return {
        name: toolName,
        label: '联网搜索网页',
        permission: 'read',
        argsSummary: `搜索“${query}”`,
        async execute() {
          if (!ctx.allowOnlineSearch) {
            return {
              output: '当前栖研已关闭联网权限（纯离线模式）。请在「栖研设置 → 行为与画像」开启联网检索后再试。',
              summary: '离线模式已拦截',
            };
          }
          if (!query) return { output: '请提供搜索关键词。', summary: '空搜索词' };
          const res = await searchWebPages(query, {
            limit,
            engine,
            fetchImpl: ctx.fetchImpl,
            signal: ctx.signal,
          });
          return {
            output: truncateOutput(JSON.stringify({
              engine: res.engine,
              query: res.query,
              returned: res.items.length,
              items: res.items,
            }, null, 2)),
            summary: `通过 ${res.engine} 返回 ${res.items.length} 条网页`,
          };
        },
      };
    }

    case 'fetch_webpage': {
      const rawUrl = asString(args.url, 2048);
      const maxChars = asInt(args.maxChars, 12000, 500, 24000);
      const startOffset = asInt(args.startOffset, 0, 0, 500000);
      let displayHost = rawUrl.slice(0, 48);
      try { displayHost = new URL(rawUrl).hostname; } catch { /* validated on execute */ }
      return {
        name: toolName,
        label: '读取网页正文',
        permission: 'read',
        argsSummary: displayHost || '未知网址',
        async execute() {
          if (!ctx.allowOnlineSearch) {
            return {
              output: '当前栖研已关闭联网权限（纯离线模式）。请在「栖研设置 → 行为与画像」开启联网检索后再试。',
              summary: '离线模式已拦截',
            };
          }
          if (!rawUrl) return { output: '请提供有效的公网 URL。', summary: '空网址' };
          const res = await fetchWebpageContent(rawUrl, {
            maxChars,
            startOffset,
            fetchImpl: ctx.fetchImpl,
            signal: ctx.signal,
          });
          return {
            output: truncateOutput(JSON.stringify({
              url: res.url,
              finalUrl: res.finalUrl,
              title: res.title,
              contentType: res.contentType,
              totalChars: res.totalChars,
              startOffset: res.startOffset,
              truncated: res.truncated,
              content: res.content,
            }, null, 2)),
            summary: `已读取《${res.title.slice(0, 24)}》（${res.content.length} 字）`,
          };
        },
      };
    }

    case 'download_open_access_pdf': {
      const pdfUrl = asString(args.pdfUrl, 2048);
      const titleHint = asString(args.title, 200);
      const collectionId = typeof args.collectionId === 'string' && args.collectionId.trim() ? args.collectionId.trim() : null;
      let validatedHref = pdfUrl;
      let blockedReason: string | undefined;
      if (!ctx.allowOnlineSearch) {
        blockedReason = '当前栖研已关闭联网权限（纯离线模式），禁止下载外部 PDF。';
      } else if (!pdfUrl) {
        blockedReason = '请提供有效的开放获取 PDF 链接。';
      } else {
        try {
          validatedHref = assertSafePublicHttpUrl(pdfUrl).href;
        } catch (err) {
          blockedReason = err instanceof Error ? err.message : 'PDF 链接不合法';
        }
      }
      const snap = ctx.library.snapshot();
      const colName = collectionId ? snap.collections.find(c => c.id === collectionId)?.name ?? collectionId : '未归类';
      return {
        name: toolName,
        label: '下载开放 PDF 入库',
        permission: 'write',
        autoApproveInWorkspace: false,
        blockedReason,
        argsSummary: titleHint ? `《${titleHint.slice(0, 26)}》` : validatedHref.slice(0, 38),
        preview: [
          `来源链接：${validatedHref}`,
          `建议标题：${titleHint || '按文件名自动命名'}`,
          `归入专题：${colName}`,
          '说明：下载开放获取 PDF（≤40 MB）并校验 %PDF- 文件头后导入栖读本地文献库，自动按 sha256 去重并建立全文索引。',
        ].join('\n'),
        async execute() {
          if (!ctx.library.importPdfFile) {
            throw new Error('当前环境不支持自动下载导入 PDF');
          }
          const downloaded = await downloadOpenAccessPdfBytes(validatedHref, {
            titleHint: titleHint || undefined,
            fetchImpl: ctx.fetchImpl,
            signal: ctx.signal,
          });
          const sha256 = createHash('sha256').update(downloaded.bytes).digest('hex');
          const existing = ctx.library.snapshot().papers.find(p => p.sha256 === sha256);
          if (existing) {
            const existingTitle = paperDisplayTitle(existing);
            return {
              output: JSON.stringify({
                imported: false,
                alreadyExisted: true,
                paperId: existing.id,
                title: existingTitle,
                finalUrl: downloaded.finalUrl,
              }),
              summary: `库中已存在《${existingTitle.slice(0, 22)}》`,
            };
          }
          const tempDir = mkdtempSync(join(tmpdir(), 'qidu-oa-pdf-'));
          try {
            const tempPath = join(tempDir, downloaded.suggestedFilename);
            writeFileSync(tempPath, downloaded.bytes);
            const report = await ctx.library.importPdfFile(tempPath, collectionId);
            if (report.errors.length > 0 && report.imported === 0 && report.duplicates === 0) {
              throw new Error(report.errors.join('；'));
            }
            const importedId = report.paperIds?.[0];
            const latestPaper = importedId
              ? ctx.library.snapshot().papers.find(p => p.id === importedId)
              : ctx.library.snapshot().papers.find(p => p.sha256 === sha256);
            const finalTitle = latestPaper ? paperDisplayTitle(latestPaper) : (titleHint || downloaded.suggestedFilename);
            return {
              output: JSON.stringify({
                imported: report.imported > 0,
                alreadyExisted: report.duplicates > 0,
                paperId: latestPaper?.id ?? importedId ?? null,
                title: finalTitle,
                sizeKB: Math.max(1, Math.round(downloaded.bytes.byteLength / 1024)),
                finalUrl: downloaded.finalUrl,
              }),
              summary: report.imported > 0
                ? `已下载并入库《${finalTitle.slice(0, 22)}》`
                : `库中已存在《${finalTitle.slice(0, 22)}》`,
              mutatedLibrary: report.imported > 0,
            };
          } finally {
            rmSync(tempDir, { recursive: true, force: true });
          }
        },
      };
    }

    case 'save_online_reference': {
      const resultId = asString(args.resultId, 300);
      const retrievedAt = asString(args.retrievedAt, 40);
      const titleHint = asString(args.title, 200);
      return {
        name: toolName,
        label: '保存联网书目到本地库',
        permission: 'write',
        argsSummary: titleHint ? `《${titleHint.slice(0, 28)}》` : resultId.slice(0, 32),
        preview: `目标操作：保存至栖读「已保存书目」列表（不下载或伪造 PDF）\n题名：${titleHint || resultId}\nresultId：${resultId}`,
        async execute() {
          if (!ctx.onlineSearch) throw new Error('联网书目保存服务未就绪');
          if (!resultId || !retrievedAt) throw new Error('缺少 resultId 或 retrievedAt，请先执行联网检索');
          const saved = ctx.onlineSearch.saveReference(resultId, retrievedAt);
          return {
            output: JSON.stringify({ saved: true, referenceId: saved.id, title: saved.title }),
            summary: `已保存书目《${saved.title.slice(0, 24)}》`,
            mutatedLibrary: true,
          };
        },
      };
    }

    default:
      return null;
  }
}
