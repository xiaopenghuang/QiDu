import type { Paper } from '../../shared/contracts';

export const MAX_CITATION_PAPERS = 1000;
/** Keep explicit selection order for numeric styles; CSL may reorder author-date styles. */
export function selectCitationPapers(papers: readonly Paper[], value: unknown): Paper[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_CITATION_PAPERS) throw new Error('CSL 引用导出请选择 1 至 1000 篇文献');
  const requested = Array.from(value, item => {
    if (typeof item !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(item)) throw new Error('无效的记录标识');
    return item;
  });
  if (new Set(requested).size !== requested.length) throw new Error('文献列表不能重复');
  const active = new Map(papers.map(paper => [paper.id, paper]));
  return requested.map(key => {
    const paper = active.get(key);
    if (!paper) throw new Error('导出文献不存在或已移入回收站');
    return paper;
  });
}
