import type { BibliographicMetadata, MetadataQuery, Paper } from '../shared/contracts';

/** Filename placeholders are never a silent network query. Unknown legacy titles are
 * verified against the PDF first; explicit user confirmation is a separate decision. */
export async function resolveMetadataQuery(
  paper: Paper, query: MetadataQuery | undefined,
  extract: () => Promise<BibliographicMetadata>,
): Promise<{ doi?: string; title?: string }> {
  const doi = query?.doi ?? (query === undefined ? paper.doi : '');
  const storedTitle = paper.bibliographicTitle ?? paper.title;
  const title = query?.title ?? storedTitle;
  if (doi.trim()) return { doi };
  const titleKey = (value: string): string => value.normalize('NFKC').toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]/gu, '');
  const matchesFilename = titleKey(title) === titleKey(paper.filename.replace(/\.pdf$/i, ''));
  const storedTitleTrusted = paper.titleSource !== undefined && paper.titleSource !== 'filename' &&
    (paper.titleSource !== 'manual' || (!matchesFilename && query?.titleConfirmed !== false));
  if (query?.titleConfirmed === true || (storedTitleTrusted && title.trim() === storedTitle.trim())) {
    if (!title.trim()) throw new Error('请填写论文正式题名，或从 PDF 重新识别');
    return { title };
  }
  const local = await extract();
  if (local.doi.trim()) return { doi: local.doi };
  if (local.title.trim() && local.titleSource !== 'filename') return { title: local.title };
  throw new Error('未从 PDF 识别出可靠题名；请填写并确认论文正式题名后再联网匹配，文件名不会用于检索');
}
