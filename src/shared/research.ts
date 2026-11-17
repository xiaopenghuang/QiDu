import type { AcademicEngine, Paper } from './contracts';

export const academicEngines: ReadonlyArray<{ id: AcademicEngine; label: string }> = [
  { id: 'google-scholar', label: 'Google Scholar' }, { id: 'semantic-scholar', label: 'Semantic Scholar' },
  { id: 'pubmed', label: 'PubMed' }, { id: 'arxiv', label: 'arXiv' }, { id: 'cnki', label: '知网' },
];
export function publicationKind(paper: Pick<Paper, 'doi' | 'bibliography' | 'venue'>): 'preprint' | 'journal' | 'conference' | 'other' | 'unknown' {
  const details = paper.bibliography;
  // An arXiv identity wins even over inconsistent historical published metadata.
  if (details?.type === 'preprint' || details?.version === 'preprint' || /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?10\.48550\/arxiv\./i.test(paper.doi.trim())) return 'preprint';
  if (!details || details.version !== 'published') return 'unknown';
  if (details.type === 'article-journal' && paper.venue.trim()) return 'journal';
  if (details.type === 'paper-conference') return 'conference';
  return details.type === 'unknown' ? 'unknown' : 'other';
}
export function academicSearchUrl(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('学术搜索参数无效');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => key !== 'engine' && key !== 'query') || typeof input.query !== 'string' || !input.query.trim() || input.query.length > 500 || /[\u0000-\u001f\u007f]/.test(input.query)) throw new Error('请输入 1 至 500 字的检索词');
  const query = input.query.trim();
  let base: string; let param: string;
  switch (input.engine) {
    case 'google-scholar': base = 'https://scholar.google.com/scholar'; param = 'q'; break;
    case 'semantic-scholar': base = 'https://www.semanticscholar.org/search'; param = 'q'; break;
    case 'pubmed': base = 'https://pubmed.ncbi.nlm.nih.gov/'; param = 'term'; break;
    case 'arxiv': base = 'https://arxiv.org/search/'; param = 'query'; break;
    case 'cnki': base = 'https://kns.cnki.net/kns8s/defaultresult/index'; param = 'kw'; break;
    default: throw new Error('不支持的学术搜索来源');
  }
  const url = new URL(base); url.searchParams.set(param, query);
  if (input.engine === 'arxiv') url.searchParams.set('searchtype', 'all');
  return url.href;
}
