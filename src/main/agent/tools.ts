import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcademicSearchPage, AcademicSearchSource } from '../../shared/academic-search';
import type {
  AgentMatrixCell,
  AgentMatrixCellInput,
  AgentMatrixData,
  AgentMemoryCategory,
  AgentMemoryEntry,
  AgentMemoryInput,
  AgentToolArtifact,
  AgentToolPermission,
  AgentTranslatePageInput,
  Annotation,
  AnnotationInput,
  AnnotationStyle,
  DocTranslatedBlock,
  DocTranslationRecord,
  LibrarySnapshot,
  Paper,
  SaveDocTranslationPageInput,
  TextPage,
  TextSearchHit,
} from '../../shared/contracts';
import type { LibraryService } from '../library';
import { searchPersonalKnowledgeBase, type KnowledgeSourceKind } from './knowledge';
import { extractPdfLayoutsRange, extractPdfPagesRange, locatePdfQuoteRects } from './pdf-pages';
import {
  assertSafePublicHttpUrl,
  downloadOpenAccessPdfBytes,
  fetchWebpageContent,
  searchArxivPapers,
  searchWebPages,
} from './web';
import {
  classifyCommandRisk,
  editWorkspaceTextFile,
  grepWorkspaceFiles,
  listWorkspaceFiles,
  readWorkspaceTextFile,
  resolveWorkspaceFilePath,
  runWorkspaceCommand,
  writeWorkspaceTextFile,
  type WorkspaceRuntimeOptions,
} from './workspace';

export interface AgentLibraryPort {
  snapshot(): LibrarySnapshot;
  searchFullText(query: string): TextSearchHit[];
  getIndexedPages(paperId: string, startPage: number, endPage: number): TextPage[];
  readPdf(paperId: string): Uint8Array;
  saveNote(paperId: string, text: string, noteId?: string): { id: string; paperId: string };
  deleteNote?(noteId: string): void;
  saveTopicNote(collectionId: string, title: string, text: string, noteId?: string): { id: string; collectionId: string };
  deleteTopicNote?(noteId: string): void;
  addAnnotation?(input: AnnotationInput): Annotation;
  deleteAnnotation?(annotationId: string): void;
  importPdfFile?(
    filePath: string,
    collectionId?: string | null,
  ): Promise<{ imported: number; duplicates: number; paperIds?: string[]; errors: string[] }>;
  updatePaper(paperId: string, patch: { tags?: string[]; collectionId?: string | null; status?: Paper['status'] }): void;
}

export type AgentUndoPayload =
  | { kind: 'delete_paper_note'; noteId: string; summary: string }
  | { kind: 'delete_topic_note'; topicNoteId: string; summary: string }
  | { kind: 'restore_paper_org'; paperId: string; prev: { tags: string[]; collectionId: string | null; status: Paper['status'] }; summary: string }
  | { kind: 'delete_memory'; memoryId: string; summary: string }
  | { kind: 'delete_annotation'; annotationId: string; summary: string }
  | { kind: 'restore_matrix_cells'; scopeKey: string; paperId: string; cells: Array<{ columnId: string; value: string; pages: number[] }>; summary: string };

export interface AgentMemoryPort {
  list(): AgentMemoryEntry[];
  save(input: AgentMemoryInput, source: 'user' | 'agent'): AgentMemoryEntry;
}

export interface AgentMatrixPort {
  listMatrices(): AgentMatrixData[];
  getMatrix(scopeKey: string): AgentMatrixData;
  saveCell(input: AgentMatrixCellInput, source: 'user' | 'agent'): AgentMatrixCell;
}

export interface AgentOnlineSearchPort {
  search(query: string, source: AcademicSearchSource): Promise<AcademicSearchPage>;
  saveReference(resultId: string, retrievedAt: string): { id: string; title: string };
}

export interface AgentDocTranslatorPort {
  translatePage(input: AgentTranslatePageInput): Promise<DocTranslatedBlock[]>;
  getDocTranslation(sha256: string, provider: 'agent', targetLang: 'zh' | 'en'): DocTranslationRecord | null;
  saveDocTranslationPage(input: SaveDocTranslationPageInput): void;
  extractLayoutsRange?: typeof extractPdfLayoutsRange;
  onProgress?(summary: string): void;
  signal?: AbortSignal;
}

export interface AgentToolContext {
  library: AgentLibraryPort;
  memory?: AgentMemoryPort;
  matrix?: AgentMatrixPort;
  onlineSearch?: AgentOnlineSearchPort;
  docTranslator?: AgentDocTranslatorPort;
  workspace?: WorkspaceRuntimeOptions;
  allowOnlineSearch?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  extractPdfRange?: typeof extractPdfPagesRange;
  locatePdfQuoteRects?: typeof locatePdfQuoteRects;
}

export interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface PreparedToolCall {
  name: string;
  label: string;
  permission: AgentToolPermission;
  /** When true, `workspace_auto` permission mode may run this write/exec tool without a popup. */
  autoApproveInWorkspace?: boolean;
  /** When set, the tool is blocked before execution (e.g., library protection guard). */
  blockedReason?: string;
  argsSummary: string;
  preview?: string;
  execute(): Promise<{
    output: string;
    summary: string;
    mutatedLibrary?: boolean;
    undoAction?: AgentUndoPayload;
    translatedPaperId?: string;
    translatedPage?: number;
    artifacts?: AgentToolArtifact[];
  }>;
}

const MAX_TOOL_OUTPUT_CHARS = 14000;
const MAX_PAGES_PER_READ = 5;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function asInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function paperDisplayTitle(paper: Paper): string {
  return paper.bibliographicTitle?.trim() || paper.title;
}

function truncateOutput(text: string): string {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  return text.slice(0, MAX_TOOL_OUTPUT_CHARS) + '\n…（输出过长已自动截断，请缩小页码或检索范围）';
}

export const AGENT_TOOL_DEFINITIONS: readonly OpenAiToolDefinition[] = [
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
  {
    type: 'function',
    function: {
      name: 'translate_paper_layout',
      description: '【写入操作·需用户批准】对指定本地 PDF 文献执行版面还原、公式与图表无损的全文或指定页码范围翻译。自动识别双栏、保护数学公式/图表/表格，按页使用当前科研大模型与术语记忆高质量精译，并直接存入栖读本地双语对照库（译完用户可一键进入双语对照阅读或导出双语 PDF）。',
      parameters: {
        type: 'object',
        properties: {
          paperId: { type: 'string', description: '要翻译的本地论文 paperId' },
          startPage: { type: 'integer', description: '起始页码（从 1 开始，默认 1）' },
          endPage: { type: 'integer', description: '结束页码（默认至末页，单次上限 40 页）' },
          skipReferences: { type: 'boolean', description: '是否自动跳过 References / 参考文献页（默认 true）' },
          targetLang: { type: 'string', enum: ['zh', 'en'], description: '目标语言（默认 zh 中文）' },
        },
        required: ['paperId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_workspace_files',
      description: '【只读·实验工作区】列出科研实验工作区（如非 C 盘项目目录）中的文件与子目录结构，用于了解已有脚本、数据集、LaTeX 模板与实验输出。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的子目录路径（默认 "." 表示工作区根目录）' },
          maxDepth: { type: 'integer', description: '遍历深度上限（1-6，默认 3）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_workspace_file',
      description: '【只读·实验工作区】按行范围读取科研实验工作区内的代码、LaTeX 源码、CSV 数据或日志文本。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '目标文件相对路径（如 "reproduce.py" 或 "paper/main.tex"）' },
          startLine: { type: 'integer', description: '起始行号（从 1 开始，默认 1）' },
          endLine: { type: 'integer', description: '结束行号（含，单次最多 400 行）' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep_workspace',
      description: '【只读·实验工作区】在科研实验工作区文件中按关键词或正则表达式精确搜索（类似 grep/ripgrep），返回命中文件、行号与代码行。',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: '要搜索的文本或正则表达式' },
          path: { type: 'string', description: '可选相对目录或文件（默认 "."）' },
          isRegex: { type: 'boolean', description: '是否按正则表达式匹配（默认 false）' },
          ignoreCase: { type: 'boolean', description: '是否忽略大小写（默认 true）' },
          extensions: { type: 'array', items: { type: 'string' }, description: '可选扩展名筛选（如 [".py", ".tex", ".csv"]）' },
          maxMatches: { type: 'integer', description: '最多返回匹配条数（1-100，默认 60）' },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_workspace_file',
      description: '【写入·实验工作区】在科研实验工作区创建或覆盖文本文件（如 Python 复现脚本、LaTeX 排版源码 .tex、.bib、实验配置文件）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '目标相对路径（如 "exp1/reproduce.py" 或 "latex/paper.tex"）' },
          content: { type: 'string', description: '完整 UTF-8 文件内容' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_workspace_file',
      description: '【写入·实验工作区】对已有工作区文件执行精准文本替换（用于修复 Python 报错、调整 LaTeX 排版参数或超参）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '目标文件路径' },
          target: { type: 'string', description: '原文件中精确匹配的待替换片段' },
          replacement: { type: 'string', description: '替换后的新片段' },
          replaceAll: { type: 'boolean', description: '是否替换全部匹配项（默认 false，要求唯一匹配）' },
        },
        required: ['path', 'target', 'replacement'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: '【执行·本地工具链】在科研实验工作区目录中运行本地命令（Windows PowerShell / POSIX sh），可用于运行 python/pytest 复现代码画图、调用 xelatex/pdflatex 编译 LaTeX、执行 Java/R/Node/grep 等脚本。运行后会自动收集新生成的图片（PNG/SVG）与 PDF 产物并在对话卡片内联预览。',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的完整命令（例如 "python reproduce.py" 或 "xelatex -interaction=nonstopmode paper.tex"）' },
          cwd: { type: 'string', description: '可选相对工作区的子目录（默认工作区根目录）' },
          timeoutSec: { type: 'integer', description: '超时秒数（10-600，默认按设置）' },
        },
        required: ['command'],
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
];

export function prepareAgentToolCall(
  toolName: string,
  rawArgs: unknown,
  ctx: AgentToolContext,
): PreparedToolCall {
  const args = asRecord(rawArgs);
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

    case 'translate_paper_layout': {
      const paperId = asString(args.paperId, 100);
      const snap = ctx.library.snapshot();
      const paper = snap.papers.find(p => p.id === paperId);
      const targetTitle = paper ? paperDisplayTitle(paper) : paperId || '未知论文';
      const totalPagesHint = paper && paper.pageCount > 0 ? paper.pageCount : 40;
      const startPage = asInt(args.startPage, 1, 1, 500);
      const endPage = asInt(args.endPage, Math.min(totalPagesHint, startPage + 39), startPage, startPage + 39);
      const skipReferences = args.skipReferences !== false;
      const targetLang: 'zh' | 'en' = args.targetLang === 'en' ? 'en' : 'zh';
      return {
        name: toolName,
        label: '版面级全文翻译',
        permission: 'write',
        argsSummary: `《${targetTitle.slice(0, 24)}》第 ${startPage}–${endPage} 页`,
        preview: [
          `目标文献：${targetTitle}`,
          `翻译范围：第 ${startPage} 页至第 ${endPage} 页（${skipReferences ? '自动跳过参考文献' : '包含参考文献'}）`,
          `目标语言：${targetLang === 'en' ? '英文' : '学术中文'}（自动应用已置顶术语记忆，保留全部公式与图表）`,
          '说明：按页批量调用当前栖研大模型并写入本地双语对照缓存，译完可一键打开左右双语对照阅读或导出双语 PDF。',
        ].join('\n'),
        async execute() {
          if (!ctx.docTranslator) throw new Error('当前环境未挂载版面翻译引擎');
          if (!paper) throw new Error(`找不到本地文献（paperId: ${paperId}）`);

          const bytes = ctx.library.readPdf(paper.id);
          const layoutExtractor = ctx.docTranslator.extractLayoutsRange ?? extractPdfLayoutsRange;
          const extracted = await layoutExtractor(bytes, startPage, endPage);
          const cachedRecord = ctx.docTranslator.getDocTranslation(paper.sha256, 'agent', targetLang);
          const cachedPages = cachedRecord?.pages ?? {};

          let translatedPages = 0;
          let reusedCachedPages = 0;
          let skippedFormulaLines = 0;
          let firstTranslatedPage = startPage;
          let hasFirst = false;

          for (const analysis of extracted.pages) {
            if (ctx.docTranslator.signal?.aborted) break;
            skippedFormulaLines += analysis.skippedFormulaLines;
            if (cachedPages[analysis.page] && cachedPages[analysis.page].length > 0) {
              reusedCachedPages++;
              if (!hasFirst) { firstTranslatedPage = analysis.page; hasFirst = true; }
              continue;
            }
            const candidates = skipReferences
              ? analysis.blocks.filter(b => !b.isReference)
              : analysis.blocks;
            if (candidates.length === 0) continue;

            ctx.docTranslator.onProgress?.(`正在精译第 ${analysis.page} / ${Math.min(endPage, extracted.totalPages)} 页（${candidates.length} 段）…`);
            const translated = await ctx.docTranslator.translatePage({
              paperTitle: targetTitle,
              page: analysis.page,
              targetLang,
              blocks: candidates.map(b => ({
                blockId: b.blockId,
                kind: b.kind,
                column: b.column,
                rect: b.rect,
                fontSizeRatio: b.fontSizeRatio,
                lineCount: b.lineCount,
                text: b.text,
                ...(b.isReference ? { isReference: true } : {}),
              })),
            });
            if (translated.length > 0) {
              ctx.docTranslator.saveDocTranslationPage({
                sha256: paper.sha256,
                provider: 'agent',
                targetLang,
                page: analysis.page,
                blocks: translated,
              });
              translatedPages++;
              if (!hasFirst) { firstTranslatedPage = analysis.page; hasFirst = true; }
            }
          }

          const totalReady = translatedPages + reusedCachedPages;
          const summary = `已完成《${targetTitle.slice(0, 20)}》${totalReady} 页版面翻译（保护 ${skippedFormulaLines} 处公式）`;
          return {
            output: JSON.stringify({
              paperId: paper.id,
              title: targetTitle,
              totalPages: extracted.totalPages,
              translatedPages,
              reusedCachedPages,
              skippedFormulaLines,
              firstPage: firstTranslatedPage,
              hint: '译文已自动存入本地双语对照库，用户可直接点击下方「打开双语对照阅读」按钮查看左原右译版面或导出双语 PDF。',
            }),
            summary,
            translatedPaperId: paper.id,
            translatedPage: firstTranslatedPage,
          };
        },
      };
    }

    case 'list_workspace_files': {
      const subPath = asString(args.path, 300) || '.';
      const maxDepth = asInt(args.maxDepth, 3, 1, 6);
      return {
        name: toolName,
        label: '浏览实验工作区',
        permission: 'read',
        argsSummary: subPath === '.' ? `工作区根目录（深度 ${maxDepth}）` : `${subPath}（深度 ${maxDepth}）`,
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            return {
              output: '尚未配置科研实验工作区目录。请提示用户点击顶部「选择工作区」按钮（建议选择非 C 盘目录）。',
              summary: '未配置工作区',
            };
          }
          const res = listWorkspaceFiles(ctx.workspace, subPath, maxDepth);
          return {
            output: truncateOutput(JSON.stringify({
              workspaceDir: ctx.workspace.workspaceDir,
              root: res.root,
              count: res.entries.length,
              truncated: res.truncated,
              entries: res.entries,
            }, null, 2)),
            summary: `列出 ${res.entries.length} 项${res.truncated ? '（已截断）' : ''}`,
          };
        },
      };
    }

    case 'read_workspace_file': {
      const filePath = asString(args.path, 400);
      const startLine = asInt(args.startLine, 1, 1, 100000);
      const endLine = args.endLine !== undefined ? asInt(args.endLine, startLine + 299, startLine, 100000) : undefined;
      return {
        name: toolName,
        label: '读取工作区文件',
        permission: 'read',
        argsSummary: `${filePath || '未指定'}（L${startLine}${endLine ? `-L${endLine}` : ''}）`,
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            return { output: '尚未配置科研实验工作区目录，请先在顶部选择工作区。', summary: '未配置工作区' };
          }
          if (!filePath) return { output: '缺少 path 参数。', summary: '参数缺失' };
          const res = readWorkspaceTextFile(ctx.workspace, filePath, startLine, endLine);
          return {
            output: truncateOutput(`【${res.relPath} | 第 ${res.startLine}-${res.endLine} 行 / 共 ${res.totalLines} 行】\n${res.content}`),
            summary: `已读 ${res.relPath}（L${res.startLine}-${res.endLine}）`,
          };
        },
      };
    }

    case 'grep_workspace': {
      const pattern = asString(args.pattern, 240);
      const subPath = asString(args.path, 300) || '.';
      const isRegex = args.isRegex === true;
      const ignoreCase = args.ignoreCase !== false;
      const extensions = Array.isArray(args.extensions)
        ? args.extensions.filter((e): e is string => typeof e === 'string' && e.trim().length > 0).slice(0, 12)
        : undefined;
      const maxMatches = asInt(args.maxMatches, 60, 1, 100);
      return {
        name: toolName,
        label: '工作区 Grep 搜索',
        permission: 'read',
        argsSummary: `“${pattern}”${subPath !== '.' ? ` @ ${subPath}` : ''}${isRegex ? ' (正则)' : ''}`,
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            return { output: '尚未配置科研实验工作区目录，请先在顶部选择工作区。', summary: '未配置工作区' };
          }
          if (!pattern) return { output: '搜索词不能为空。', summary: '参数缺失' };
          const res = grepWorkspaceFiles(ctx.workspace, pattern, subPath, { isRegex, ignoreCase, extensions, maxMatches });
          if (!res.matches.length) {
            return {
              output: `在工作区检索了 ${res.filesSearched} 个文本文件，未找到“${pattern}”。`,
              summary: `搜索 ${res.filesSearched} 个文件，无命中`,
            };
          }
          const lines = res.matches.map(m => `${m.relPath}:${m.line}: ${m.text}`);
          return {
            output: truncateOutput(`命中 ${res.matches.length} 处（已检索 ${res.filesSearched} 个文件${res.truncated ? '，已达上限' : ''}）：\n${lines.join('\n')}`),
            summary: `命中 ${res.matches.length} 处（${res.filesSearched} 文件）`,
          };
        },
      };
    }

    case 'write_workspace_file': {
      const filePath = asString(args.path, 400);
      const content = typeof args.content === 'string' ? args.content.slice(0, 400_000) : '';
      let insideWs = false;
      let blockedReason: string | undefined;
      if (ctx.workspace?.workspaceDir.trim() && filePath) {
        try {
          const check = resolveWorkspaceFilePath(ctx.workspace, filePath, 'write');
          insideWs = check.insideWorkspace;
        } catch (cause) {
          blockedReason = cause instanceof Error ? cause.message : String(cause);
        }
      }
      const lineCount = content ? content.split(/\r?\n/).length : 0;
      return {
        name: toolName,
        label: '写入工作区文件',
        permission: 'write',
        autoApproveInWorkspace: insideWs && !blockedReason,
        ...(blockedReason ? { blockedReason } : {}),
        argsSummary: `${filePath || '未指定'}（${lineCount} 行）`,
        preview: `目标文件：${filePath || '(未指定)'}\n行数：${lineCount} 行 · ${Buffer.byteLength(content, 'utf8')} 字节\n---\n${content.slice(0, 700)}${content.length > 700 ? '\n…' : ''}`,
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            throw new Error('尚未设置科研实验工作区目录，请先在顶部点击「选择工作区」（建议选择非 C 盘目录）');
          }
          if (!filePath) throw new Error('缺少文件路径 path');
          const res = writeWorkspaceTextFile(ctx.workspace, filePath, content);
          return {
            output: JSON.stringify({
              status: 'written',
              path: res.relPath,
              bytesWritten: res.bytesWritten,
              lineCount,
            }),
            summary: `已写入 ${res.relPath}（${lineCount} 行）`,
            ...(res.artifact ? { artifacts: [res.artifact] } : {}),
          };
        },
      };
    }

    case 'edit_workspace_file': {
      const filePath = asString(args.path, 400);
      const target = typeof args.target === 'string' ? args.target.slice(0, 120_000) : '';
      const replacement = typeof args.replacement === 'string' ? args.replacement.slice(0, 120_000) : '';
      const replaceAll = args.replaceAll === true;
      let insideWs = false;
      let blockedReason: string | undefined;
      if (ctx.workspace?.workspaceDir.trim() && filePath) {
        try {
          const check = resolveWorkspaceFilePath(ctx.workspace, filePath, 'write');
          insideWs = check.insideWorkspace;
        } catch (cause) {
          blockedReason = cause instanceof Error ? cause.message : String(cause);
        }
      }
      return {
        name: toolName,
        label: '局部修改工作区文件',
        permission: 'write',
        autoApproveInWorkspace: insideWs && !blockedReason,
        ...(blockedReason ? { blockedReason } : {}),
        argsSummary: `${filePath || '未指定'}${replaceAll ? ' (全部替换)' : ''}`,
        preview: `目标文件：${filePath || '(未指定)'}\n--- 原片段 ---\n${target.slice(0, 320)}\n+++ 新片段 +++\n${replacement.slice(0, 320)}`,
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            throw new Error('尚未设置科研实验工作区目录，请先在顶部点击「选择工作区」');
          }
          if (!filePath) throw new Error('缺少文件路径 path');
          const res = editWorkspaceTextFile(ctx.workspace, filePath, target, replacement, replaceAll);
          return {
            output: JSON.stringify({ status: 'edited', path: res.relPath, occurrences: res.occurrences }),
            summary: `已修改 ${res.relPath}（替换 ${res.occurrences} 处）`,
          };
        },
      };
    }

    case 'run_command': {
      const command = typeof args.command === 'string' ? args.command.trim().slice(0, 4000) : '';
      const subCwd = asString(args.cwd, 300);
      const timeoutSec = args.timeoutSec !== undefined ? asInt(args.timeoutSec, 60, 5, 600) : undefined;
      let risk = { level: 'requires_approval' as 'safe_workspace' | 'requires_approval' | 'blocked', reason: undefined as string | undefined };
      if (ctx.workspace?.workspaceDir.trim() && command) {
        const assessed = classifyCommandRisk(command, ctx.workspace);
        risk = { level: assessed.level, reason: assessed.reason };
      }
      const blockedReason = risk.level === 'blocked' ? risk.reason : undefined;
      return {
        name: toolName,
        label: '执行本地命令',
        permission: 'write',
        autoApproveInWorkspace: risk.level === 'safe_workspace',
        ...(blockedReason ? { blockedReason } : {}),
        argsSummary: command.slice(0, 120) + (command.length > 120 ? '…' : ''),
        preview: [
          `工作目录：${ctx.workspace?.workspaceDir || '(未设置工作区)'}${subCwd ? ` / ${subCwd}` : ''}`,
          `命令：${command || '(空命令)'}`,
          risk.reason ? `风险提示：${risk.reason}` : '',
        ].filter(Boolean).join('\n'),
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            throw new Error('尚未设置科研实验工作区目录，请先在顶部点击「选择工作区」（建议选择非 C 盘目录）');
          }
          if (!command) throw new Error('command 命令不能为空');
          const res = await runWorkspaceCommand(ctx.workspace, command, subCwd || undefined, timeoutSec);
          const statusLabel = res.aborted
            ? '已中止'
            : res.timedOut
              ? '执行超时'
              : res.exitCode === 0
                ? '成功'
                : `退出码 ${res.exitCode ?? '?'}`;
          const artSummary = res.artifacts.length > 0 ? ` · 产出 ${res.artifacts.length} 个文件` : '';
          return {
            output: truncateOutput(JSON.stringify({
              exitCode: res.exitCode,
              timedOut: res.timedOut,
              aborted: res.aborted,
              durationMs: res.durationMs,
              stdout: res.stdout,
              stderr: res.stderr,
              artifacts: res.artifacts.map(a => ({ kind: a.kind, name: a.name, relPath: a.relPath, sizeBytes: a.sizeBytes })),
            }, null, 2)),
            summary: `${statusLabel}（${(res.durationMs / 1000).toFixed(1)}s${artSummary}）`,
            ...(res.artifacts.length > 0 ? { artifacts: res.artifacts } : {}),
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

    default:
      return {
        name: toolName,
        label: '未知工具',
        permission: 'read',
        argsSummary: toolName,
        async execute() {
          return { output: `未知工具名称：${toolName}，请仅调用已声明的工具。`, summary: '工具不存在' };
        },
      };
  }
}

export function adaptLibraryForAgent(library: LibraryService): AgentLibraryPort {
  return {
    snapshot: () => library.snapshot(),
    searchFullText: query => library.searchFullText(query),
    getIndexedPages: (paperId, startPage, endPage) => library.getIndexedPages(paperId, startPage, endPage),
    readPdf: paperId => library.readPdf(paperId),
    saveNote: (paperId, text, noteId) => library.saveNote(paperId, text, noteId),
    deleteNote: noteId => library.deleteNote(noteId),
    saveTopicNote: (collectionId, title, text, noteId) => library.saveTopicNote(collectionId, title, text, noteId),
    deleteTopicNote: noteId => library.deleteTopicNote(noteId),
    addAnnotation: input => library.addAnnotation(input),
    deleteAnnotation: annotationId => library.deleteAnnotation(annotationId),
    updatePaper: (paperId, patch) => library.updatePaper(paperId, patch),
  };
}
