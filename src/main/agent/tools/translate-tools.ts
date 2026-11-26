/** Layout-preserving full-document translation tool for Research Agent ("栖研"). */

import { extractPdfLayoutsRange } from '../pdf-pages';
import {
  asInt,
  asString,
  paperDisplayTitle,
  type AgentToolContext,
  type OpenAiToolDefinition,
  type PreparedToolCall,
} from './types';

export const TRANSLATE_TOOL_DEFINITIONS: readonly OpenAiToolDefinition[] = [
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
];

export function prepareTranslateToolCall(
  toolName: string,
  args: Record<string, unknown>,
  ctx: AgentToolContext,
): PreparedToolCall | null {
  if (toolName !== 'translate_paper_layout') return null;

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
