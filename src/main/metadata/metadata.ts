import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { articleSelfCitation, journalHeader, publisherMasthead, publisherFooterDoi, selfCitationDoi, selfCitationJournal, type PdfJournalHeader } from './pdf-journal-frontmatter';
import { cnkiArticleDois, cnkiOnlineFirstCover, isCnkiOnlineFirstBanner } from './pdf-cnki-online-first';
import { confirmsThesisTitle, thesisCover } from './pdf-thesis-frontmatter';
import type { BibliographicAuthor, BibliographicDetails, BibliographicMetadata, MetadataLookup } from '../../shared/contracts';

export interface PdfMetadataResult { metadata: BibliographicMetadata; pageCount: number; warnings: string[]; documentKind?: 'thesis' | 'cnki-online-first'; identityConflict?: boolean; supersededPdfFields?: { title?: string; authors?: string; year?: number } }
export type CrossrefFetch = (input: string, init: RequestInit) => Promise<Response>;
const MAX_PDF_BYTES = 200 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 8000;
const PDF_TIMEOUT_MS = 15000;
const emptyMetadata = (): BibliographicMetadata => ({ title: '', authors: '', year: null, venue: '', doi: '' });
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function clean(value: unknown, max = 1000): string {
  return typeof value === 'string' ? value.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}
export function normalizedTitle(title: string): string { return clean(title).toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]/gu, ''); }
export function usefulTitle(value: unknown): string {
  const title = clean(value, 500);
  if ((title.length < 8 && !/^[\p{Script=Han}\p{P}\p{N}\s]{2,}$/u.test(title)) || !/[\p{L}]/u.test(title) || /^(untitled|document|title|unknown|pdf|manuscript|article|paper|full text|scan|扫描件)(\s*\d*)?$/i.test(title) || /(?:microsoft\s*(?:word|powerpoint)|acrobat|adobe|latex|pdftex|ghostscript|scanner|扫描仪)/i.test(title) || /\.(?:pdf|docx?|tex)$/i.test(title)) return '';
  return title;
}
function platformAuthor(value: string): boolean {
  return /^(?:cnki|中国知网|知网|中国学术期刊(?:电子版)?(?:杂志社)?|ttkn|wanfang(?:\s*data)?|万方(?:数据)?|维普(?:资讯)?|cqvip)$/i.test(value);
}
function usefulAuthors(value: unknown): string {
  const authors = clean(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').join('; ') : value, 1000);
  return !platformAuthor(authors) && /[\p{L}]/u.test(authors) && !/(?:microsoft|adobe|acrobat|unknown|administrator|scanner|latex|ghostscript|university|department|institute|@|https?:)/i.test(authors) ? authors : '';
}
export function normalizeDoi(value: unknown): string {
  const doi = clean(value, 300).replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)/i, '');
  return /^10\.\d{4,9}\/[^\s<>"?#]+$/i.test(doi) ? doi.toLowerCase() : '';
}
function doiInText(text: string): string {
  const matches = text.match(/10\.\d{4,9}\/[^\s<>"']+/gi) ?? [];
  const dois = matches.map(value => {
    let doi = value.replace(/[.,;:]+$/, '');
    while (doi.endsWith(')') && (doi.match(/\)/g)?.length ?? 0) > (doi.match(/\(/g)?.length ?? 0)) doi = doi.slice(0, -1);
    return normalizeDoi(doi);
  }).filter(Boolean);
  return new Set(dois).size === 1 ? dois[0] : '';
}
function publicationYear(value: unknown): number | null {
  const match = clean(value).match(/\b(18\d{2}|19\d{2}|20\d{2}|21\d{2})\b/);
  return match ? Number(match[1]) : null;
}
interface LayoutItem { text: string; x: number; y: number; size: number; width: number }
interface LayoutLine { text: string; x: number; y: number; size: number; width: number }
// Only explicit identity fields are accepted, never filenames or arbitrary mentions.
function arxivIdentity(text: string, banner = false): string {
  const match = text.match(/^arxiv:\s*((?:\d{4}\.\d{4,5}|[a-z][a-z.-]*\/\d{7}))(?:v[1-9]\d*)?(?:\s+\[([a-z][a-z.-]*)\])?(?:\s+(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4}))?$/i);
  if (!match || (banner && (!match[2] || !match[3]))) return '';
  const id = match[1].toLowerCase(); const serial = id.slice(id.lastIndexOf('/') + 1);
  const month = Number(serial.slice(2, 4));
  if (month < 1 || month > 12 || (match[3] && (Number(match[3]) < 1 || Number(match[3]) > 31))) return '';
  return normalizeDoi('10.48550/arxiv.' + id);
}
function frontMatterLines(lines: LayoutLine[]): LayoutLine[] {
  const bodyStart = lines.findIndex(line => /^(?:(?:\d+(?:\.\d+)*\.?|[IVX]+|[一二三四五六七八九十]+[、.])\s*)?(?:abstract\b|introduction\b|background\b|related\s+work\b|references\b|摘\s*要|引\s*言|绪\s*论|背\s*景|相\s*关\s*工\s*作|参\s*考\s*文\s*献)/i.test(line.text));
  return bodyStart >= 0 ? lines.slice(0, bodyStart) : lines;
}
function doiFieldsFromLayout(lines: LayoutLine[], height: number): string[] {
  // PDF prose wraps: even an entire DOI/link line in the body can cite another paper.
  // Only upper-page front matter before the first body heading is trusted. Prefer gaps
  // to false identities; unlabelled links and explicit DOI fields in the body are ignored.
  const frontMatter = frontMatterLines(lines);
  const fields = frontMatter.filter(line => line.y >= height * 0.55 && /^(?:(?:doi|digital object identifier)\s*:?\s*(?:https?:\/\/(?:dx\.)?doi\.org\/)?|https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/[^\s<>"']+$/i.test(line.text));
  return fields.map(line => doiInText(line.text)).filter(Boolean);
}
function doiFromLayout(lines: LayoutLine[], height: number): string {
  const dois = new Set(doiFieldsFromLayout(lines, height));
  return dois.size === 1 ? [...dois][0] : '';
}
function layoutLines(items: LayoutItem[]): LayoutLine[] {
  const lines: LayoutLine[] = [];
  for (const item of items.sort((a, b) => b.y - a.y || a.x - b.x)) {
    let line = lines.find(row => Math.abs(row.y - item.y) <= Math.max(2, Math.min(row.size, item.size) * 0.25));
    if (!line) { line = { text: '', x: item.x, y: item.y, size: item.size, width: 0 }; lines.push(line); }
    line.text += (line.text && !/[\p{Script=Han}]$/u.test(line.text) ? ' ' : '') + item.text;
    line.size = Math.max(line.size, item.size); line.width = Math.max(line.width, item.x + item.width - line.x);
  }
  return lines.map(line => ({ ...line, text: clean(line.text) }));
}
function titleFromLayout(lines: LayoutLine[], height: number, mastheadEnd = -1): { title: string; end: number; start?: number } {
  const eligible = lines.map((line, index) => ({ line, index })).filter(({ line, index }) => index > mastheadEnd && line.y >= height * 0.45 && usefulTitle(line.text) && !isCnkiOnlineFirstBanner(line.text) && !/^(?:abstract|摘要|keywords|关键词|references|参考文献|doi\b|https?:|arxiv:)/i.test(line.text) && !/(?:journal of|proceedings of|copyright|©|volume\s*\d|vol\.\s*\d|issn)/i.test(line.text));
  const sorted = eligible.sort((a, b) => b.line.size - a.line.size || b.line.y - a.line.y);
  const first = sorted[0];
  if (!first || first.line.size < 13) return { title: '', end: -1 };
  // A title must stand above body-sized text; never guess from an all-body-text page.
  const bodySizes = lines.filter(line => line.y < height * 0.55).map(line => line.size).sort((a, b) => a - b);
  const bodySize = bodySizes[Math.floor(bodySizes.length / 2)] ?? 10;
  if (first.line.size < bodySize * 1.2) return { title: '', end: -1 };
  let title = first.line.text; let end = first.index;
  for (let index = first.index + 1; index < Math.min(lines.length, first.index + 4); index++) {
    const line = lines[index]; const previous = lines[index - 1];
    if (Math.abs(line.size - first.line.size) > first.line.size * 0.15 || previous.y - line.y > first.line.size * 2 || !usefulTitle(line.text) || /^(?:abstract|摘要|doi\b|arxiv\s*:)/i.test(line.text)) break;
    title += ' ' + line.text; end = index;
  }
  // Remove only CJK layout gaps; English words and mixed-script boundaries retain spaces.
  title = title.replace(/([\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu, '$1')
    .replace(/([\p{Script=Han}])\s*([-–—])\s*(?=[\p{Script=Han}])/gu, '$1$2');
  return { title: usefulTitle(title), end, start: first.index };
}
function authorsFromLayout(lines: LayoutLine[], titleEnd: number, items: LayoutItem[] = []): string {
  if (titleEnd < 0) return '';
  // Superscript affiliation markers can form their own row above the name baseline.
  let next = titleEnd + 1;
  while (next < Math.min(lines.length, titleEnd + 4) && /^[a-z\d\s,，;；*∗†‡]+$/.test(lines[next].text) && lines[next].size < lines[titleEnd].size * 0.6) next++;
  const line = lines[next];
  if (!line || lines[titleEnd].y - line.y > 70 || line.text.length > 180 || /[.!?。]/.test(line.text)) return '';
  // Preserve the geometric gaps between names; spaces inside a two-character name
  // are typography, while affiliation superscripts live on another baseline.
  const fragments = items.filter(item => Math.abs(item.y - line.y) < 2 && Math.abs(item.size - line.size) < 1).sort((a, b) => a.x - b.x);
  if (fragments.length > 1 && fragments.every((item, i) => /^[\p{Script=Han}]{2,4}$/u.test(item.text.replace(/\s/g, ''))
    && (!i || item.x - fragments[i - 1].x - fragments[i - 1].width > line.size * 0.6))
    && normalizedTitle(fragments.map(item => item.text).join('')) === normalizedTitle(line.text)) {
    return fragments.map(item => item.text.replace(/\s/g, '')).join('，');
  }
  const value = line.text.replace(/[\d*†‡]+/g, '').trim();
  const nameList = /[,;，、]|\s+and\s+/i.test(value) || /^(?:[A-Z][\p{L}'’-]+\s+){1,3}[A-Z][\p{L}'’-]+$/u.test(value) || /^[\p{Script=Han}]{2,4}(?:\s+[\p{Script=Han}]{2,4})*$/u.test(value);
  if (/^[\p{Script=Han}\s,，;；、]+$/u.test(value)) {
    const names = value.split(/[\s,，;；、]+/).filter(Boolean);
    return names.length && names.every(name => /^[\p{Script=Han}]{2,4}$/u.test(name)) ? names.join('，') : '';
  }
  return nameList ? usefulAuthors(value) : '';
}

/**
 * Offline only: embedded metadata and first-page text, with at most three extra
 * front-matter pages for labelled covers; never renders images or runs OCR.
 * The 200MB input cap and 15s asynchronous wait timeout are not CPU/memory isolation:
 * PDF.js uses a fake worker in Node, so synchronous parsing cannot be timer-preempted.
 */
export async function extractPdfMetadata(bytes: Uint8Array, filename?: string): Promise<PdfMetadataResult> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 || bytes.byteLength > MAX_PDF_BYTES) throw new Error('PDF数据无效或超过200MB');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // __filename supports the CJS main bundle; import.meta.url supports source ESM tests.
  const require = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);
  const packageRoot = dirname(require.resolve('pdfjs-dist/package.json'));
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(join(packageRoot, 'legacy/build/pdf.worker.mjs')).href;
  const loading = pdfjs.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useWorkerFetch: false, useSystemFonts: false, cMapUrl: join(packageRoot, 'cmaps') + '/', cMapPacked: true, standardFontDataUrl: join(packageRoot, 'standard_fonts') + '/', verbosity: 0 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const warnings: string[] = [];
  const work = async (): Promise<PdfMetadataResult> => {
    const pdf = await loading.promise;
    const metadata = emptyMetadata(); let identityConflict = false; let identifiedThesis = false;
    let structuredAuthors: BibliographicAuthor[] = [];
    let header: PdfJournalHeader | undefined; let rejectedPlatformAuthor = ''; let embeddedSubject = '';
    const supersededPdfFields: NonNullable<PdfMetadataResult['supersededPdfFields']> = {};
    const fileTitle = normalizedTitle(clean(filename).split(/[\\/]/).pop()?.replace(/\.pdf$/i, '') ?? '');
    try {
      const embedded = await pdf.getMetadata(); const info = record(embedded.info); const xmp = embedded.metadata;
      embeddedSubject = clean(info?.Subject, 2000);
      const get = (key: string): unknown => xmp?.get(key);
      metadata.title = usefulTitle(get('dc:title')) || usefulTitle(info?.Title);
      const creators = get('dc:creator');
      const rawCreator = clean(Array.isArray(creators) ? creators.filter((name): name is string => typeof name === 'string').join('; ') : creators);
      const rawAuthor = rawCreator && (usefulAuthors(rawCreator) || platformAuthor(rawCreator)) ? rawCreator : clean(info?.Author);
      if (platformAuthor(rawAuthor)) rejectedPlatformAuthor = rawAuthor;
      metadata.authors = usefulAuthors(creators) || usefulAuthors(info?.Author);
      const names = Array.isArray(creators) ? creators : metadata.authors.includes(';') ? metadata.authors.split(';') : [];
      structuredAuthors = names.slice(0, 100).map(name => usefulAuthors(name)).filter(Boolean).map(literal => ({ literal }));
      metadata.doi = normalizeDoi(get('prism:doi')) || doiInText(clean(get('dc:identifier'))) || normalizeDoi(info?.DOI) || normalizeDoi(info?.Custom instanceof Map ? info.Custom.get('DOI') : record(info?.Custom)?.DOI);
      metadata.year = publicationYear(get('prism:publicationdate')) || publicationYear(get('dc:date'));
      metadata.venue = clean(get('prism:publicationname'), 500);
    } catch { warnings.push('PDF内嵌元数据无法读取'); }
    async function readFrontPage(number: number): Promise<{ lines: LayoutLine[]; height: number }> {
      const page = await pdf.getPage(number);
      try {
        const content = await page.getTextContent(); const items: LayoutItem[] = [];
        for (const item of content.items.slice(0, 20000)) {
          if (!('str' in item)) continue;
          const [a, b, , , x, y] = item.transform; const size = Math.hypot(a, b);
          if (![a, b, x, y, item.width].every(Number.isFinite) || a <= 0 || Math.abs(b) > size * 0.02 || !size) continue;
          const text = clean(item.str, 2000); if (text) items.push({ text, x, y, size, width: item.width });
        }
        return { lines: layoutLines(items), height: page.getViewport({ scale: 1, rotation: 0 }).height };
      } finally { page.cleanup(); }
    }
    try {
      const page = await pdf.getPage(1); const content = await page.getTextContent();
      const items: LayoutItem[] = []; const arxivBanners: string[] = [];
      const viewport = page.getViewport({ scale: 1, rotation: 0 });
      for (const item of content.items.slice(0, 20000)) {
        if (!('str' in item)) continue;
        const transform: unknown[] = item.transform; const [a, b, , , x, y] = transform;
        if (typeof a !== 'number' || typeof b !== 'number' || typeof x !== 'number' || typeof y !== 'number' || ![a, b, x, y].every(Number.isFinite)) continue;
        const text = clean(item.str, 2000); const size = Math.hypot(a, b);
        if (!text || !size || !Number.isFinite(item.width)) continue;
        // PDF.js exposes the baseline in [a,b]. A rotated sidebar is not a title
        // line: folding it by its anchor y can contaminate both title and authors.
        if (a > 0 && Math.abs(b) <= size * 0.02) items.push({ text, x, y, size, width: item.width });
        else if (Math.abs(a) <= size * 0.02 && Math.abs(b) > 0 && size >= 12
          && (x >= 0 && x <= viewport.width * 0.08 || x >= viewport.width * 0.92 && x <= viewport.width)
          && item.width >= viewport.height * 0.25 && y >= 0 && y <= viewport.height
          && y + Math.sign(b) * item.width >= 0 && y + Math.sign(b) * item.width <= viewport.height) {
          const identity = arxivIdentity(text, true); if (identity) arxivBanners.push(identity);
        }
      }
      const lines = layoutLines(items);
      const references = lines.findIndex(line => /^(?:references\b|参考文献(?:\s|$))/i.test(line.text));
      const articleLines = references >= 0 ? lines.slice(0, references) : lines;
      const firstPage = articleLines.map(line => line.text).join('\n').slice(0, 50000);
      if (!items.length) warnings.push('首页没有可提取文字，未执行OCR');
      const onlineFirst = cnkiOnlineFirstCover(articleLines, viewport.height);
      if (isCnkiOnlineFirstBanner(metadata.title)) metadata.title = '';
      if (onlineFirst) {
        const articleDois = new Set<string>();
        if (pdf.numPages > 1) {
          try {
            const next = await readFrontPage(2);
            const front = frontMatterLines(next.lines);
            const printedTitle = titleFromLayout(front, next.height);
            if (printedTitle.start !== undefined && normalizedTitle(printedTitle.title) === normalizedTitle(onlineFirst.title)) {
              for (const doi of cnkiArticleDois(front.slice(0, printedTitle.start), onlineFirst.venue)) articleDois.add(normalizeDoi(doi));
            }
          } catch { warnings.push('正文首页文字无法提取'); }
        }
        const conflictingTitle = metadata.title && normalizedTitle(metadata.title) !== normalizedTitle(onlineFirst.title);
        const conflictingDoi = articleDois.size > 1 || (metadata.doi && [...articleDois].some(doi => doi !== metadata.doi));
        if (conflictingTitle || conflictingDoi) warnings.push('网络首发封面与PDF书目身份冲突，请核对');
        page.cleanup();
        return { metadata: { title: onlineFirst.title, authors: onlineFirst.authors.join('，'), year: onlineFirst.year,
          venue: onlineFirst.venue, doi: conflictingDoi ? '' : [...articleDois][0] || (metadata.title && !conflictingTitle ? metadata.doi : ''), titleSource: 'pdf',
          bibliography: { type: 'article-journal', authors: onlineFirst.authors.map(literal => ({ literal })), volume: '', issue: '',
            pages: '', publisher: '', url: onlineFirst.url, version: 'published', source: 'pdf' } }, pageCount: pdf.numPages, warnings,
          documentKind: 'cnki-online-first', ...(conflictingTitle || conflictingDoi ? { identityConflict: true } : { supersededPdfFields: { title: onlineFirst.banner } }) };
      }
      const masthead = publisherMasthead(articleLines, viewport.height, embeddedSubject);
      let title = titleFromLayout(articleLines, viewport.height, masthead?.end);
      const cover = thesisCover(items, articleLines);
      let confirmedCover = false;
      if (cover) {
        for (let number = 2; number <= Math.min(pdf.numPages, 4); number++) {
          const frontPage = await readFrontPage(number);
          if (confirmsThesisTitle(frontPage.lines, frontPage.height, cover.title)) { confirmedCover = true; break; }
        }
        if (confirmedCover) {
          identifiedThesis = true;
          if (/(?:university|大学)$/i.test(title.title)) supersededPdfFields.title = title.title;
          title = { title: cover.title, end: -1 };
        } else if (/(?:university|大学)$/i.test(title.title)) title = { title: '', end: -1 };
        if (!confirmedCover && /(?:university|大学)$/i.test(metadata.title)) metadata.title = '';
      }
      const embeddedTitle = metadata.title;
      if (masthead && title.title && normalizedTitle(title.title) === normalizedTitle(embeddedTitle)) {
        const previousTitle = titleFromLayout(articleLines, viewport.height).title;
        if (normalizedTitle(previousTitle) === normalizedTitle(masthead.header.venue)) supersededPdfFields.title = previousTitle;
      }
      const conflict = title.title && embeddedTitle && normalizedTitle(embeddedTitle) !== normalizedTitle(title.title);
      if (conflict) {
        warnings.push('内嵌题名与首页排版题名冲突，已优先采用首页题名，请核对');
        metadata.title = title.title; metadata.authors = authorsFromLayout(articleLines, title.end, items); structuredAuthors = [];
        // Other embedded fields may belong to the same stale template as its title.
        metadata.doi = ''; metadata.venue = ''; metadata.year = null;
      } else metadata.title ||= title.title;
      if (embeddedTitle && normalizedTitle(embeddedTitle) === fileTitle && !title.title) {
        metadata.title = ''; warnings.push('内嵌题名与文件名相同且无首页证据，未用作正式题名');
      }
      if (confirmedCover && cover) { metadata.authors = cover.authors; metadata.year = cover.year; structuredAuthors = cover.authors ? [{ literal: cover.authors }] : []; }
      const layoutAuthors = authorsFromLayout(articleLines, title.end, items);
      metadata.authors ||= layoutAuthors;
      const layoutNames = layoutAuthors.split(/\s*[,;]\s*/).filter(Boolean);
      if (masthead && !conflict && layoutNames.length > 1 && normalizedTitle(metadata.authors) === normalizedTitle(layoutNames[0]) && structuredAuthors.length <= 1) {
        metadata.authors = layoutNames.join('; ');
        structuredAuthors = layoutNames.map(literal => ({ literal }));
      }
      if (layoutAuthors && metadata.authors === layoutAuthors) {
        if (rejectedPlatformAuthor && !conflict) supersededPdfFields.authors = rejectedPlatformAuthor;
        if (/^[\p{Script=Han}]{2,4}(?:，[\p{Script=Han}]{2,4})*$/u.test(layoutAuthors)) structuredAuthors = layoutAuthors.split('，').map(literal => ({ literal }));
      }
      const needsLayoutYear = !metadata.year;
      const selfJournal = selfCitationJournal(articleLines, viewport.height, title.end, metadata.title);
      const articleCitation = articleSelfCitation(articleLines, viewport.height, title.end, metadata.title, metadata.authors);
      const parsedHeader = journalHeader(articleLines, viewport.height, title.end) ?? selfJournal?.header ?? articleCitation?.header ?? (masthead && title.end > masthead.end ? masthead.header : undefined);
      // Embedded publication fields may identify another edition; do not mix editions.
      if (parsedHeader && (!metadata.year || metadata.year === parsedHeader.year) && (!metadata.venue || normalizedTitle(metadata.venue) === normalizedTitle(parsedHeader.venue))) header = parsedHeader;
      if (header) { metadata.year ||= header.year; metadata.venue ||= header.venue; }
      const selfDoi = doiInText(selfCitationDoi(articleLines, metadata.title, header));
      const adjacentDoi = header === selfJournal?.header ? doiInText(selfJournal?.doi ?? '') : '';
      const footerDoi = masthead && header && embeddedTitle && normalizedTitle(embeddedTitle) === normalizedTitle(title.title)
        ? publisherFooterDoi(articleLines, viewport.height, embeddedSubject, header) : '';
      const citationDois = header === articleCitation?.header ? articleCitation?.dois ?? [] : [];
      const layoutDois = new Set([...doiFieldsFromLayout(articleLines, viewport.height), selfDoi, adjacentDoi, footerDoi, ...citationDois].filter(Boolean));
      if (layoutDois.size > 1 || (metadata.doi && [...layoutDois].some(doi => doi !== metadata.doi))) { identityConflict = true; warnings.push('首页存在冲突DOI，未合并身份'); }
      else metadata.doi ||= adjacentDoi || selfDoi || footerDoi || citationDois[0] || doiFromLayout(articleLines, viewport.height);
      const arxivIds = new Set([...arxivBanners, ...frontMatterLines(articleLines)
        .filter(line => line.y >= viewport.height * 0.55).map(line => arxivIdentity(line.text))].filter(Boolean));
      if (arxivIds.size > 1) { identityConflict = true; warnings.push('首页存在多个arXiv身份，未采用arXiv编号'); }
      else if (arxivIds.size === 1) {
        const [arxivDoi] = arxivIds;
        const knownDois = [metadata.doi, ...layoutDois].filter(Boolean);
        if (knownDois.some(known => known !== arxivDoi)) { identityConflict = true; warnings.push('首页arXiv身份与已有DOI冲突，已保留DOI'); }
        else if (metadata.title) metadata.doi ||= arxivDoi;
      }
      const legacyYear = firstPage.match(/(?:published(?:\s+online)?|publication\s+date|copyright|©|出版|发表)[^\n]{0,60}?(18\d{2}|19\d{2}|20\d{2}|21\d{2})/i);
      if (needsLayoutYear && header && legacyYear && /^(?:copyright|©)/i.test(legacyYear[0]) && Number(legacyYear[1]) !== header.year) supersededPdfFields.year = Number(legacyYear[1]);
      if (!metadata.year) {
        const published = frontMatterLines(articleLines).map(line => line.text).join('\n').match(/^(?:published(?:\s+online)?|publication\s+date|出版日期|发表日期)\s*[:：]?\s*(18\d{2}|19\d{2}|20\d{2}|21\d{2})\b/im);
        metadata.year = published ? Number(published[1]) : null;
      }
      page.cleanup();
    } catch { warnings.push('首页文字无法提取'); }
    // Text extraction failure must not let a filename-shaped Info title bypass the guard.
    if (metadata.title && normalizedTitle(metadata.title) === fileTitle && warnings.includes('首页文字无法提取')) metadata.title = '';
    if (!metadata.title) warnings.push('未识别可靠题名，保留文件名');
    else {
      metadata.titleSource = 'pdf';
      metadata.bibliography = { type: header ? 'article-journal' : 'unknown', authors: structuredAuthors, volume: header?.volume ?? '', issue: header?.issue ?? '', pages: header?.pages ?? '', publisher: '', url: '', version: header ? 'published' : 'unknown', source: 'pdf' };
    }
    return { metadata, pageCount: pdf.numPages, warnings, ...(identifiedThesis ? { documentKind: 'thesis' as const } : {}), ...(identityConflict ? { identityConflict } : {}), ...(Object.keys(supersededPdfFields).length ? { supersededPdfFields } : {}) };
  };
  try {
    return await Promise.race([work(), new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error('PDF元数据解析超时')); void loading.destroy().catch(() => undefined); }, PDF_TIMEOUT_MS); })]);
  } finally { if (timer) clearTimeout(timer); await loading.destroy(); }
}

function firstString(value: unknown): string { return clean(Array.isArray(value) ? value[0] : value, 500); }
function crossrefYear(work: Record<string, unknown>): number | null {
  for (const key of ['published-print', 'published-online', 'published', 'issued']) {
    const parts = record(work[key])?.['date-parts'];
    const year: unknown = Array.isArray(parts) && Array.isArray(parts[0]) ? parts[0][0] : null;
    if (typeof year === 'number' && Number.isInteger(year) && year >= 1800 && year <= 2199) return year;
  }
  return null;
}
/** Preprints are one versioned record, never a carrier for aggregated publication fields. */
export function sanitizePreprintMetadata(metadata: BibliographicMetadata): BibliographicMetadata {
  const copy = structuredClone(metadata);
  if (copy.bibliography?.version === 'preprint' || copy.bibliography?.type === 'preprint' || /^10\.48550\/arxiv\./i.test(normalizeDoi(copy.doi))) {
    copy.venue = '';
    if (copy.bibliography) {
      const doi = normalizeDoi(copy.doi); let url = doi ? 'https://doi.org/' + doi : '';
      if (!url) {
        try {
          const parsed = new URL(copy.bibliography.url);
          if (parsed.protocol === 'https:' && parsed.hostname === 'arxiv.org' && !parsed.port && !parsed.username && !parsed.password && !parsed.search && !parsed.hash && /^\/(?:abs|pdf)\/(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?(?:\.pdf)?$/i.test(parsed.pathname)) url = parsed.href;
        } catch { /* No verified preprint URL. */ }
      }
      Object.assign(copy.bibliography, { type: 'preprint', version: 'preprint', volume: '', issue: '', pages: '', publisher: '', url });
    }
  }
  return copy;
}
function crossrefMetadata(value: unknown): BibliographicMetadata | null {
  const work = record(value); if (!work) return null;
  const title = usefulTitle(firstString(work.title)); const doi = normalizeDoi(work.DOI);
  if (!title || !doi) return null;
  const names: BibliographicAuthor[] = [];
  for (const value of Array.isArray(work.author) ? work.author.slice(0, 100) : []) {
    const author = record(value); if (!author) continue;
    const literal = clean(author.name, 200); const given = clean(author.given, 200); const family = clean(author.family, 200);
    if (literal) names.push({ literal }); else if (given || family) names.push({ ...(given ? { given } : {}), ...(family ? { family } : {}) });
  }
  const authors = names.map(author => author.literal || [author.given, author.family].filter(Boolean).join(' ')).join('; ').slice(0, 1000);
  const type: BibliographicDetails['type'] = work.type === 'journal-article' ? 'article-journal' : work.type === 'proceedings-article' ? 'paper-conference' : work.type === 'posted-content' ? 'preprint' : work.type === 'book' || work.type === 'monograph' ? 'book' : work.type === 'book-chapter' ? 'chapter' : 'unknown';
  const sourceUrl = 'https://api.crossref.org/works/' + encodeURIComponent(doi);
  return sanitizePreprintMetadata({ title, doi, authors, year: crossrefYear(work), venue: firstString(work['container-title']), titleSource: 'crossref', bibliography: { type, authors: names, volume: clean(work.volume, 100), issue: clean(work.issue, 100), pages: clean(work.page, 100), publisher: clean(work.publisher, 500), url: 'https://doi.org/' + doi, version: type === 'preprint' ? 'preprint' : type === 'unknown' ? 'unknown' : 'published', source: 'crossref', sourceUrl, retrievedAt: new Date().toISOString() } });
}
async function boundedJson(response: Response): Promise<unknown> {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) { await response.body?.cancel(); throw new Error('Crossref响应超过1MB'); }
  if (!response.body) throw new Error('Crossref响应为空');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength; if (size > MAX_RESPONSE_BYTES) throw new Error('Crossref响应超过1MB'); chunks.push(next.value);
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown; } catch { throw new Error('Crossref响应不是有效JSON'); }
}
/** Sends only a DOI or title to one fixed HTTPS origin. Caller must obtain online consent. */
export async function lookupCrossref(query: { doi?: string; title?: string }, fetchImpl: CrossrefFetch = fetch): Promise<MetadataLookup> {
  const input = record(query); if (!input || Object.keys(input).some(key => key !== 'doi' && key !== 'title')) throw new Error('书目查询参数无效');
  if ((input.doi !== undefined && typeof input.doi !== 'string') || (input.title !== undefined && typeof input.title !== 'string')) throw new Error('书目查询参数无效');
  const rawDoi = clean(input.doi, 2000); const doi = normalizeDoi(rawDoi); const title = clean(input.title, 2000);
  if (rawDoi && (!doi || rawDoi.length > 300)) throw new Error('DOI格式无效');
  if (!doi && (!usefulTitle(title) || title.length > 500 || /^https?:\/\//i.test(title))) throw new Error('题名需要可靠的2至500个字符（英文至少8个）');
  const url = new URL(doi ? '/works/' + encodeURIComponent(doi) : '/works', 'https://api.crossref.org');
  if (!doi) { url.searchParams.set('query.bibliographic', title); url.searchParams.set('rows', '5'); url.searchParams.set('select', 'DOI,title,author,published-print,published-online,published,issued,container-title,type,volume,issue,page,publisher'); }
  const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
  const work = async (): Promise<MetadataLookup> => {
    const response = await fetchImpl(url.href, { method: 'GET', redirect: 'error', signal: controller.signal, credentials: 'omit', headers: { Accept: 'application/json', 'User-Agent': 'Qidu/0.1 (local bibliographic lookup)' } });
    if (response.redirected || (response.url && new URL(response.url).origin !== url.origin) || (response.status >= 300 && response.status < 400)) { await response.body?.cancel(); throw new Error('Crossref重定向已拒绝'); }
    if (response.status === 404 && doi) { await response.body?.cancel(); return { candidates: [], query: doi, source: 'crossref' }; }
    if (response.redirected || (response.url && response.url !== url.href)) { await response.body?.cancel(); throw new Error('Crossref重定向已拒绝'); }
    if (response.status !== 200) { await response.body?.cancel(); throw new Error(response.status === 429 ? 'Crossref请求受限（HTTP 429），请稍后重试' : 'Crossref暂不可用（HTTP ' + response.status + '）'); }
    if (!/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) { await response.body?.cancel(); throw new Error('Crossref响应类型无效'); }
    const payload = record(await boundedJson(response)); const message = record(payload?.message);
    if (payload?.status !== 'ok' || !message) throw new Error('Crossref响应结构无效');
    if (doi && normalizeDoi(message.DOI) !== doi) throw new Error('Crossref返回DOI与查询不符');
    if (!doi && !Array.isArray(message.items)) throw new Error('Crossref响应结构无效');
    const raw = doi ? [message] : Array.isArray(message.items) ? message.items.slice(0, 5) : [];
    const candidates = raw.map(crossrefMetadata).filter((value): value is BibliographicMetadata => value !== null && (Boolean(doi) || normalizedTitle(value.title) === normalizedTitle(title)));
    if (doi && candidates.some(candidate => candidate.doi !== doi)) throw new Error('Crossref返回DOI与查询不符');
    return { candidates, query: doi || title, source: 'crossref', ...(candidates.some(candidate => candidate.bibliography?.version === 'preprint') ? { notices: ['已找到预印本信息，未混入正式出版卷页'] } : {}) };
  };
  try { return await Promise.race([work(), new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('Crossref查询超时')); }, REQUEST_TIMEOUT_MS); })]); }
  finally { if (timer) clearTimeout(timer); controller.abort(); }
}

function authorKey(author: BibliographicAuthor): string {
  return (author.literal || [author.given, author.family].filter(Boolean).join(' ')).normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en-US').split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');
}
function sameOrderedAuthors(left: BibliographicAuthor[], right: BibliographicAuthor[]): boolean {
  return left.length > 0 && left.length === right.length && left.every((author, index) => Boolean(authorKey(author)) && authorKey(author) === authorKey(right[index]));
}
function sameDisplayAuthors(left: string, right: string): boolean {
  const list = (value: string): string[] => value.split(/;|\s+and\s+|\s*&\s*/i).map(literal => authorKey({ literal })).filter(Boolean);
  const a = list(left); const b = list(right);
  let cursor = 0;
  for (const name of b) if (name === a[cursor]) cursor++;
  // Local PDF extraction may contain only some authors; every known full name must match in order.
  if (a.length > 0 && cursor === a.length) return true;
  // Comma-separated full names are ambiguous to parse; accept only the same token order.
  const ordered = (value: string): string => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en-US').split(/[^\p{L}\p{N}]+/u).filter(word => word && word !== 'and').join(' ');
  return Boolean(ordered(left)) && ordered(left) === ordered(right);
}
function metadataVersion(metadata: BibliographicMetadata): BibliographicDetails['version'] | undefined {
  return /^10\.48550\/arxiv\./i.test(normalizeDoi(metadata.doi)) || metadata.bibliography?.type === 'preprint' ? 'preprint' : metadata.bibliography?.version;
}
/** Only the verified publisher record may replace an existing preprint as a whole. */
function verifiedPmlrUpgrade(local: BibliographicMetadata, candidate: BibliographicMetadata): boolean {
  const bibliography = candidate.bibliography;
  return metadataVersion(local) === 'preprint' && bibliography?.version === 'published' && bibliography.type === 'paper-conference'
    && candidate.titleSource === 'pmlr' && bibliography.source === 'pmlr'
    && /^https:\/\/proceedings\.mlr\.press\/v\d{1,5}\/[a-zA-Z0-9_-]{1,100}\.html$/.test(bibliography.sourceUrl ?? '')
    && bibliography.sourceUrl === bibliography.url && Boolean(candidate.venue && bibliography.volume && bibliography.pages)
    && Boolean(usefulTitle(local.title)) && normalizedTitle(local.title) === normalizedTitle(candidate.title)
    && local.year !== null && local.year === candidate.year
    && sameOrderedAuthors(local.bibliography?.authors ?? [], bibliography.authors)
    && !/^10\.48550\/arxiv\./i.test(normalizeDoi(candidate.doi));
}

/** No score-based or fuzzy automatic overwrite: only an exact DOI or one exact normalized title. */
export function pickAutomaticMetadata(local: BibliographicMetadata, result: MetadataLookup, confirmedCitation = false): BibliographicMetadata | null {
  if (!['crossref', 'openalex', 'pmlr'].includes(result.source) || result.warnings?.length || local.titleSource === 'filename' || (local.titleSource === 'manual' && !confirmedCitation)) return null;
  const doi = normalizeDoi(local.doi); const queryDoi = normalizeDoi(result.query);
  const matches = doi && queryDoi === doi ? result.candidates.filter(candidate => normalizeDoi(candidate.doi) === doi)
    : usefulTitle(local.title) && normalizedTitle(result.query) === normalizedTitle(local.title)
      ? result.candidates.filter(candidate => normalizedTitle(candidate.title) === normalizedTitle(local.title)
        && (!doi || normalizeDoi(candidate.doi) === doi || (/^10\.48550\/arxiv\./i.test(doi) && verifiedPmlrUpgrade(local, candidate)))) : [];
  if (matches.length !== 1) return null;
  const chosen = matches[0];
  // A DOI may belong to cited work: a reliable local title conflict always needs review.
  if (usefulTitle(local.title) && normalizedTitle(chosen.title) !== normalizedTitle(local.title)) return null;
  const currentVersion = metadataVersion(local); const nextVersion = metadataVersion(chosen);
  // A historically inconsistent published record is not permission to downgrade or repair it silently.
  if (local.bibliography?.version === 'published' && currentVersion !== 'published') return null;
  const upgrade = verifiedPmlrUpgrade(local, chosen);
  if (chosen.bibliography?.version === 'unknown' || nextVersion === 'unknown' || (currentVersion && currentVersion !== 'unknown' && currentVersion !== nextVersion && !upgrade)) return null;
  if (local.year && chosen.year && local.year !== chosen.year) return null;
  const localAuthors = local.bibliography?.authors ?? []; const chosenAuthors = chosen.bibliography?.authors ?? [];
  if (localAuthors.length && chosenAuthors.length && !sameOrderedAuthors(localAuthors, chosenAuthors)) return null;
  // PDF Info/layout often contains only a display author line. Do not ignore that identity evidence.
  const display = (metadata: BibliographicMetadata): string => metadata.bibliography?.authors.length ? metadata.bibliography.authors.map(author => author.literal || [author.given, author.family].filter(Boolean).join(' ')).join('; ') : clean(metadata.authors);
  const priorDisplay = display(local); const nextDisplay = display(chosen);
  if ((!localAuthors.length || !chosenAuthors.length) && priorDisplay && nextDisplay && !sameDisplayAuthors(priorDisplay, nextDisplay)) return null;
  // An upgrade is atomic: never carry preprint identifiers or fields into the publisher record.
  if (upgrade) return structuredClone(chosen);
  const merged = sanitizePreprintMetadata(chosen);
  merged.authors = clean(chosen.authors) || local.authors;
  merged.year = chosen.year ?? local.year;
  if (merged.bibliography && !chosenAuthors.length && localAuthors.length) merged.bibliography.authors = structuredClone(localAuthors);
  const sameVersion = currentVersion !== undefined && currentVersion !== 'unknown' && currentVersion === nextVersion;
  if (sameVersion && local.bibliography && merged.bibliography) {
    const prior = sanitizePreprintMetadata(local);
    const priorDetails = prior.bibliography!;
    if (priorDetails.type !== 'unknown' && merged.bibliography.type !== 'unknown' && priorDetails.type !== merged.bibliography.type) return null;
    // Conflicting publication fields can signal another edition even with the same title.
    for (const key of ['volume', 'issue', 'pages', 'publisher'] as const) {
      if (priorDetails[key] && merged.bibliography[key] && clean(priorDetails[key]) !== clean(merged.bibliography[key])) return null;
      merged.bibliography[key] ||= priorDetails[key];
    }
    if (prior.venue && merged.venue && normalizedTitle(prior.venue) !== normalizedTitle(merged.venue)) return null;
    merged.venue ||= prior.venue;
    merged.bibliography.url ||= priorDetails.url;
    // Keep structured name parts when the newer response only repeats display names.
    if (localAuthors.length && chosenAuthors.length) merged.bibliography.authors = chosenAuthors.map((author, index) => author.literal && (localAuthors[index].family || localAuthors[index].given) ? structuredClone(localAuthors[index]) : structuredClone(author));
  }
  if (!merged.bibliography) {
    merged.venue = clean(chosen.venue, 500) || local.venue;
    merged.doi = normalizeDoi(chosen.doi) || doi;
  }
  return merged;
}
