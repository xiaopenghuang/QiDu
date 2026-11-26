import type { BibliographicMetadata, MetadataLookup, MetadataStatus, Paper } from '../../shared/contracts';
import { isCnkiOnlineFirstUrl } from './pdf-cnki-online-first';
import { normalizeDoi, normalizedTitle, pickAutomaticMetadata, usefulTitle, type PdfMetadataResult } from './metadata';

export interface AutomaticMetadataPorts {
  paper(id: string): Paper | undefined;
  extract(paper: Paper): Promise<PdfMetadataResult>;
  lookup(query: { doi?: string; title?: string }): Promise<MetadataLookup>;
  apply(id: string, metadata: BibliographicMetadata, pages: number): void;
  status(id: string, status: MetadataStatus): void;
}
/** Personal names, reading position and filing changes never invalidate bibliography work. */
export function bibliographyFingerprint(paper: Paper): string {
  return JSON.stringify([paper.sha256, paper.bibliographicTitle, paper.authors, paper.year, paper.venue, paper.doi, paper.titleSource, paper.bibliography]);
}
function storedMetadata(paper: Paper): BibliographicMetadata {
  return { title: paper.bibliographicTitle ?? (paper.titleSource && !['filename', 'manual'].includes(paper.titleSource) ? paper.title : ''),
    authors: paper.authors, year: paper.year, venue: paper.venue, doi: paper.doi,
    ...(paper.titleSource ? { titleSource: paper.titleSource } : {}), ...(paper.bibliography ? { bibliography: paper.bibliography } : {}) };
}
/** Fill an unversioned PDF record; correct legacy artifacts only with exact source evidence. */
function recoverPdfFields(prior: BibliographicMetadata, local: PdfMetadataResult): BibliographicMetadata | undefined {
  const extracted = local.metadata; const details = prior.bibliography;
  if (prior.titleSource !== 'pdf' || extracted.titleSource !== 'pdf'
    || (details && (details.version !== 'unknown' || details.type !== 'unknown'
      || (details.source && details.source !== 'pdf') || details.volume || details.issue || details.pages || details.publisher || details.url))) return;
  const repairTitle = Boolean(local.supersededPdfFields?.title && prior.title === local.supersededPdfFields.title
    && !prior.authors && !prior.year && !prior.venue && !prior.doi && !details?.authors.length);
  if (!usefulTitle(extracted.title) || (prior.title && normalizedTitle(prior.title) !== normalizedTitle(extracted.title) && !repairTitle)) return;
  const authors = (value: BibliographicMetadata): string => value.bibliography?.authors.length
    ? value.bibliography.authors.map(author => author.literal || [author.given, author.family].filter(Boolean).join(' ')).join('; ') : value.authors;
  const priorAuthors = authors(prior); const extractedAuthors = authors(extracted);
  const evidence = local.supersededPdfFields;
  const repairAuthors = Boolean(prior.title && extractedAuthors && evidence?.authors && prior.authors === evidence.authors
    && !details?.authors.length);
  const repairYear = Boolean(prior.title && extracted.year && evidence?.year && prior.year === evidence.year);
  // Do not attach a newly recovered preprint identity to saved publication fields.
  if (!prior.doi && normalizeDoi(extracted.doi).startsWith('10.48550/arxiv.') && prior.venue) return;
  if ((prior.doi && extracted.doi && normalizeDoi(prior.doi) !== normalizeDoi(extracted.doi))
    || (prior.year && extracted.year && prior.year !== extracted.year && !repairYear)
    || (priorAuthors && extractedAuthors && normalizedTitle(priorAuthors) !== normalizedTitle(extractedAuthors) && !repairAuthors)
    || (prior.venue && extracted.venue && normalizedTitle(prior.venue) !== normalizedTitle(extracted.venue))) return;
  const journal = extracted.bibliography?.source === 'pdf' && extracted.bibliography.type === 'article-journal'
    && extracted.bibliography.version === 'published' && extracted.venue && extracted.year;
  const next = { ...prior, title: repairTitle ? extracted.title : prior.title || extracted.title, doi: prior.doi || normalizeDoi(extracted.doi),
    authors: repairAuthors ? extracted.authors : prior.authors || extracted.authors,
    year: repairYear ? extracted.year : prior.year ?? extracted.year,
    ...(journal ? { venue: prior.venue || extracted.venue, bibliography: extracted.bibliography } : {}) };
  return JSON.stringify(next) !== JSON.stringify(prior) ? next : undefined;
}
/** Fill gaps only when the CNKI cover confirms the saved citation. */
function completeManualOnlineFirst(prior: BibliographicMetadata, local: PdfMetadataResult): BibliographicMetadata | undefined {
  const extracted = local.metadata; const details = extracted.bibliography; const saved = prior.bibliography;
  if (local.documentKind !== 'cnki-online-first' || local.identityConflict || !details || !normalizedTitle(prior.title)
    || normalizedTitle(prior.title) !== normalizedTitle(extracted.title)
    || (prior.year && prior.year !== extracted.year) || (prior.venue && normalizedTitle(prior.venue) !== normalizedTitle(extracted.venue))
    || (prior.doi && extracted.doi && normalizeDoi(prior.doi) !== normalizeDoi(extracted.doi))
    || (saved?.url && isCnkiOnlineFirstUrl(saved.url) && details.url && saved.url.toLowerCase() !== details.url.toLowerCase())
    || (saved && ((saved.type !== 'unknown' && saved.type !== 'article-journal') || saved.version === 'preprint'))) return;
  const displayNames = prior.authors.split(/[,;，；、]/).map(normalizedTitle).filter(Boolean);
  const abbreviated = displayNames.at(-1) === '等';
  if (abbreviated) displayNames.pop();
  const pdfNames = details.authors.map(author => normalizedTitle(author.literal ?? ''));
  const savedNames = saved?.authors.map(author => normalizedTitle(author.literal || [author.given, author.family].filter(Boolean).join(' '))) ?? [];
  if ((prior.authors && (!displayNames.length || (!abbreviated && displayNames.length !== pdfNames.length)
    || displayNames.some((name, index) => name !== pdfNames[index])))
    || (savedNames.length && (savedNames.length !== pdfNames.length || savedNames.some((name, index) => name !== pdfNames[index])))) return;
  return { ...prior, authors: prior.authors || extracted.authors, year: prior.year ?? extracted.year, venue: prior.venue || extracted.venue,
    doi: prior.doi || extracted.doi, bibliography: saved ? { ...saved, authors: saved.authors.length ? saved.authors : details.authors,
      url: saved.url || (saved.volume || saved.issue || saved.pages ? '' : details.url) } : details };
}
/** Single-flight background queue: no file-dialog lock, no renderer approval loop. */
export class AutomaticMetadataQueue {
  private pending = new Map<string, { online: boolean; useSavedCitation: boolean; retryPdf: boolean; expectedFingerprint?: string }>();
  private active: string | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  private stopped = false;
  constructor(private readonly ports: AutomaticMetadataPorts) {}
  enqueue(id: string, online = true, useSavedCitation = false, retryPdf = false): void {
    if (this.stopped || (!useSavedCitation && (this.pending.has(id) || this.active === id))) return;
    const paper = this.ports.paper(id);
    if (!paper) throw new Error('文献不存在或已移入回收站');
    if (useSavedCitation && !usefulTitle(paper.bibliographicTitle)) throw new Error('请先保存正确的论文题名');
    this.ports.status(id, { state: 'queued', online, message: '论文信息将在后台自动获取，可以直接阅读' });
    this.pending.set(id, { online, useSavedCitation, retryPdf, ...(useSavedCitation ? { expectedFingerprint: bibliographyFingerprint(paper) } : {}) }); this.schedule();
  }
  /** Invalidate callbacks before restore or shutdown; never write into a replaced database. */
  reset(): void {
    this.generation++; this.pending.clear(); this.active = null;
    if (this.timer) clearTimeout(this.timer); this.timer = undefined;
  }
  stop(): void { this.stopped = true; this.reset(); }
  private schedule(): void {
    if (this.stopped || this.active || this.timer || !this.pending.size) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.next(); }, 0);
  }
  private async next(): Promise<void> {
    const next = this.pending.entries().next().value; if (!next) return;
    const [id, options] = next; this.pending.delete(id); this.active = id;
    const generation = this.generation;
    try { await this.identify(id, options.online, generation, options.useSavedCitation, options.retryPdf, options.expectedFingerprint); }
    catch (error) {
      if (generation === this.generation && !this.stopped && this.ports.paper(id)) {
        this.ports.status(id, { state: 'error', message: error instanceof Error ? error.message.slice(0, 500) : '论文信息暂未获取，仍可正常阅读' });
      }
    } finally { if (generation === this.generation) { this.active = null; this.schedule(); } }
  }
  private async identify(id: string, online: boolean, generation: number, useSavedCitation: boolean, retryPdf: boolean, expectedFingerprint?: string): Promise<void> {
    const original = this.ports.paper(id); if (!original) return;
    if (useSavedCitation && expectedFingerprint !== bibliographyFingerprint(original)) {
      this.ports.status(id, { state: 'partial', message: '已保留你修改的论文信息' }); return;
    }
    let fingerprint = bibliographyFingerprint(original);
    const current = (): Paper | undefined => {
      if (this.stopped || generation !== this.generation) return;
      const paper = this.ports.paper(id); if (!paper) return;
      if (bibliographyFingerprint(paper) !== fingerprint) {
        this.ports.status(id, { state: 'partial', message: '已保留你修改的论文信息' }); return;
      }
      return paper;
    };
    this.ports.status(id, { state: 'processing', online, message: '正在自动获取论文信息，可以直接阅读' });
    // Background work never touches a manual citation. An explicit PDF retry may fill confirmed gaps.
    if (!useSavedCitation && original.bibliographicTitle !== undefined && original.titleSource === 'manual') {
      if (retryPdf) {
        const local = await this.ports.extract(original); if (!current()) return;
        const prior = storedMetadata(original);
        const completed = completeManualOnlineFirst(prior, local);
        if (completed && JSON.stringify(completed) !== JSON.stringify(prior)) {
          this.ports.apply(id, completed, local.pageCount);
          this.ports.status(id, { state: completed.doi ? 'ready' : 'partial', message: '已从 PDF 补全论文信息' }); return;
        }
      }
      this.ports.status(id, { state: 'ready', message: '已保留手动修正的论文信息' }); return;
    }
    const prior = storedMetadata(original);
    if (useSavedCitation && prior.titleSource === 'manual' && isCnkiOnlineFirstUrl(prior.bibliography?.url ?? '')) {
      // This citation gives a stable CNKI link; look for the missing DOI in the attached PDF before asking a provider.
      const pdf = await this.ports.extract(original).catch(() => undefined); if (!current()) return;
      if (pdf?.metadata.doi && pdf.metadata.bibliography?.url?.toLowerCase() === prior.bibliography?.url.toLowerCase()) {
        const completed = completeManualOnlineFirst(prior, pdf);
        if (completed) {
          if (JSON.stringify(completed) !== JSON.stringify(prior)) this.ports.apply(id, completed, pdf.pageCount);
          this.ports.status(id, { state: 'ready', message: '已从 PDF 补全论文信息' }); return;
        }
      }
    }
    const local: PdfMetadataResult = useSavedCitation ? { metadata: prior, pageCount: original.pageCount || 1, warnings: [] } : await this.ports.extract(original); if (!current()) return;
    if (local.identityConflict) {
      this.ports.status(id, { state: 'partial', message: 'PDF 中存在相互冲突的身份信息，已保留现有信息，请核对' }); return;
    }
    const hasPrior = Boolean(prior.title || prior.authors || prior.year || prior.venue || prior.doi || prior.bibliography);
    const recovered = hasPrior ? recoverPdfFields(prior, local) : undefined;
    const metadata = hasPrior ? recovered ?? prior : local.metadata;
    // Persist recovered identity before lookup, so an offline retry can still make progress.
    if (!hasPrior || recovered) {
      this.ports.apply(id, metadata, local.pageCount);
      const saved = this.ports.paper(id); if (!saved) return; fingerprint = bibliographyFingerprint(saved);
    }
    if (!online || !(metadata.title || metadata.doi)) {
      this.ports.status(id, { state: 'partial', message: hasPrior || metadata.title ? '已保留现有论文信息' : 'PDF 中暂未识别出论文信息，不影响阅读' }); return;
    }
    let lookup: MetadataLookup;
    try { lookup = await this.ports.lookup({ doi: metadata.doi, title: metadata.title }); }
    catch (error) {
      if (current()) {
        const localPublication = metadata.title && metadata.authors && metadata.year && metadata.venue && metadata.bibliography?.version === 'published';
        const localThesis = local.documentKind === 'thesis' && metadata.authors && metadata.year
          && normalizedTitle(metadata.title) === normalizedTitle(local.metadata.title);
        const usableLocal = localPublication || localThesis;
        this.ports.status(id, { state: usableLocal ? 'partial' : 'error', message: (usableLocal ? '已获取论文信息，在线补全暂不可用；' : '已保留本地信息；') + (error instanceof Error ? error.message.slice(0, 400) : '联网暂不可用') });
      }
      return;
    }
    if (!current()) return;
    // Explicit citation correction uses the user's saved identity. Abbreviated
    // citation author lists/year variants must not prevent an exact title match.
    const match = useSavedCitation
      ? pickAutomaticMetadata({ title: metadata.title, doi: metadata.doi, authors: '', year: null, venue: '', titleSource: 'manual' }, lookup, true)
      : pickAutomaticMetadata(metadata, lookup);
    if (match) {
      this.ports.apply(id, { ...match, titleSource: match.titleSource ?? lookup.source }, local.pageCount);
      const preprint = match.bibliography?.version === 'preprint';
      const incomplete = !(match.authors || match.bibliography?.authors.length) || match.year === null;
      const notices = lookup.notices ?? [];
      this.ports.status(id, { state: preprint || incomplete || notices.length ? 'partial' : 'ready',
        message: [preprint ? '已自动获取预印本信息；正式发表版本暂未核实' : incomplete ? '已自动获取部分论文信息' : '论文信息已自动获取', ...notices].join('；').slice(0, 500) });
    } else {
      this.ports.status(id, { state: 'partial', message: ['已保留现有论文信息', ...(lookup.warnings?.length ? lookup.warnings : ['暂未找到可安全采用的唯一匹配记录'])].join('；').slice(0, 500) });
    }
  }
}
