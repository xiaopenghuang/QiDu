import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BibliographicMetadata, Paper, PaperPatch } from '../../shared/contracts';
import type { AcademicSearchResult, SearchPdfImportResult } from '../../shared/academic-search';
import { academicSourceLabels } from '../../shared/academic-search';
import { LibraryService } from '../library/library';
import { extractPdfMetadata, normalizeDoi, normalizedTitle, type PdfMetadataResult } from '../metadata/metadata';

/** Identity must agree before a search result can change a PDF-backed record. */
export function assertSearchIdentity(local: BibliographicMetadata, result: AcademicSearchResult): void {
  const target = result.metadata;
  const localDoi = normalizeDoi(local.doi), targetDoi = normalizeDoi(target.doi);
  if (!targetDoi || !target.title) throw new Error('搜索结果缺少可靠的题名或 DOI');
  if (localDoi) {
    if (localDoi !== targetDoi) throw new Error('DOI 与搜索结果不一致，未更改文献');
    return;
  }
  if (!local.title || normalizedTitle(local.title) !== normalizedTitle(target.title)) throw new Error('无法确认该 PDF 与搜索结果为同一篇论文，请核对题名和 DOI');
}
export function searchMetadataPatch(paper: Paper, result: AcademicSearchResult): PaperPatch {
  const incoming = result.metadata, old = paper.bibliography, next = incoming.bibliography;
  // Never mix a preprint with publication fields from another version.
  if (old && next && old.version !== 'unknown' && next.version !== 'unknown' && old.version !== next.version) throw new Error('论文版本不一致，请先核对预印本与正式出版版本');
  const patch: PaperPatch = { bibliographicTitle: incoming.title, titleSource: result.source, doi: incoming.doi };
  if (incoming.authors) patch.authors = incoming.authors;
  if (incoming.year !== null) patch.year = incoming.year;
  if (incoming.venue) patch.venue = incoming.venue;
  if (next) patch.bibliography = { ...next,
    authors: next.authors.length ? next.authors : incoming.authors ? [] : old?.authors ?? [],
    volume: next.volume || old?.volume || '', issue: next.issue || old?.issue || '',
    pages: next.pages || old?.pages || '', publisher: next.publisher || old?.publisher || '',
    url: next.url || old?.url || '',
    type: next.type === 'unknown' ? old?.type ?? 'unknown' : next.type,
    version: next.version === 'unknown' ? old?.version ?? 'unknown' : next.version,
  };
  const mergedDetails = patch.bibliography ?? old;
  if (mergedDetails?.version === 'preprint' && ((patch.venue ?? paper.venue) || mergedDetails.volume || mergedDetails.issue || mergedDetails.pages || mergedDetails.publisher)) throw new Error('预印本与现有出版字段不能混用，请先核对论文版本');
  return patch;
}
export class AcademicSearchWorkflow {
  constructor(private readonly library: LibraryService, private readonly extract: (bytes: Uint8Array, filename?: string) => Promise<PdfMetadataResult> = extractPdfMetadata) {}
  apply(paperId: string, result: AcademicSearchResult, expectedUpdatedAt: string): void {
    const paper = this.library.snapshot().papers.find(item => item.id === paperId);
    if (!paper) throw new Error('文献不存在或已移入回收站');
    if (paper.updatedAt !== expectedUpdatedAt) throw new Error('文献信息已变化，请重新查看对照后再确认');
    assertSearchIdentity({ title: paper.bibliographicTitle || (paper.titleSource && !['manual', 'filename'].includes(paper.titleSource) ? paper.title : ''), authors: paper.authors, year: paper.year, venue: paper.venue, doi: paper.doi }, result);
    this.library.updatePaper(paper.id, searchMetadataPatch(paper, result));
    this.library.setMetadataStatus(paper.id, { state: 'ready', message: '已采用你确认的 ' + academicSourceLabels[result.source] + ' 书目信息' });
  }
  async importPdf(path: string, result: AcademicSearchResult): Promise<SearchPdfImportResult> {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || extname(path).toLowerCase() !== '.pdf' || stat.size > 256 * 1024 * 1024) throw new Error('请选择不超过 256 MiB 的常规 PDF 文件');
    const bytes = readFileSync(path);
    const local = await this.extract(new Uint8Array(bytes), basename(path));
    if (local.identityConflict) throw new Error('PDF 身份信息冲突，未关联搜索结果');
    assertSearchIdentity(local.metadata, result);
    const localVersion = local.metadata.bibliography?.version, resultVersion = result.metadata.bibliography?.version;
    if (localVersion && resultVersion && localVersion !== 'unknown' && resultVersion !== 'unknown' && localVersion !== resultVersion) throw new Error('论文版本不一致，请先核对预印本与正式出版版本');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const snapshot = this.library.snapshot();
    const existing = snapshot.papers.find(paper => paper.sha256 === sha256);
    if (existing) return { paperId: existing.id, duplicate: true };
    if (snapshot.trash.some(entry => entry.paper.sha256 === sha256)) throw new Error('该 PDF 已在回收站，请先恢复文献');
    // Import exactly the bytes that were identified, even if the source file changes meanwhile.
    const directory = mkdtempSync(join(tmpdir(), 'qidu-search-pdf-'));
    try {
      const staged = join(directory, basename(path)); writeFileSync(staged, bytes, { flag: 'wx' });
      const report = this.library.importFiles([staged], { online: false });
      const paperId = report.paperIds?.[0];
      if (!paperId) throw new Error(report.errors[0] || 'PDF 导入未完成');
      this.library.applyImportMetadata(paperId, result.metadata, local.pageCount);
      this.library.setMetadataStatus(paperId, { state: 'ready', message: 'PDF 身份已核对，已采用 ' + academicSourceLabels[result.source] + ' 书目信息' });
      return { paperId, duplicate: false };
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }
}
