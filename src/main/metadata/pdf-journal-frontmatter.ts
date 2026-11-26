export interface PdfLayoutLine { text: string; x: number; y: number; size: number; width: number }
export interface PdfJournalHeader { venue: string; year: number; volume: string; issue: string; pages: string }
const key = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const pages = (start: string, end: string): string => Number(start) + '-' + Number(end);

/** Unlabelled self citations require the exact title, independent running header and author prefix. */
export function articleSelfCitation(lines: PdfLayoutLine[], height: number, titleEnd: number, title: string, authors: string): { header: PdfJournalHeader; dois: string[] } | undefined {
  if (titleEnd < 0 || !title || !authors) return;
  const running = lines.slice(0, titleEnd).filter(line => line.y >= height * 0.85);
  const dates = running.map(line => line.text.normalize('NFKC').match(/((?:19|20)\d{2})\s*年\s*第\s*([1-9]\d{0,3})\s*卷\s*第\s*(0?[1-9]|[1-9]\d)\s*期\s*(?:[—–-]\s*\d[\d\s]*[—–-])?\s*$/)).filter(match => match !== null);
  const venues = running.filter(line => /^[\p{Script=Han}\s·・]{2,40}$/u.test(line.text));
  if (dates.length !== 1 || venues.length !== 1) return;
  const [date] = dates, venue = venues[0].text.replace(/\s+/g, '');
  const abstract = lines.findIndex((line, index) => index > titleEnd && /^(?:摘\s*要|abstract)\s*[:：]/i.test(line.text));
  if (abstract < 0) return;
  const names = authors.split(/[，,;；、]/).map(name => key(name));
  const found: PdfJournalHeader[] = [];
  for (let index = titleEnd + 1; index < abstract; index++) {
    let text = '';
    for (let next = index; next < Math.min(index + 3, abstract); next++) {
      if (next > index && (lines[next - 1].y - lines[next].y > lines[index].size * 2 || Math.abs(lines[next].size - lines[index].size) > 1)) break;
      text += lines[next].text.normalize('NFKC');
      const match = text.match(/^([\p{Script=Han}\s,、;]+)\.\s*(.+?)\s*\[\s*J\s*\]\s*\.\s*([\p{Script=Han}\s·・]+),\s*((?:19|20)\d{2})\s*,\s*([1-9]\d{0,3})\s*\(\s*(0?[1-9]|[1-9]\d)\s*\)\s*:\s*(\d+)\s*[-–—]\s*(\d+)\s*\.?$/iu);
      if (!match) continue;
      const citationNames = match[1].split(/[,、;]/).map(name => key(name));
      const truncated = citationNames.at(-1) === '等'; if (truncated) citationNames.pop();
      if (!citationNames.length || (!truncated && citationNames.length !== names.length) || citationNames.some((name, i) => name !== names[i])) break;
      if (key(match[2]) !== key(title) || key(match[3]) !== key(venue) || match[4] !== date[1] || Number(match[5]) !== Number(date[2]) || Number(match[6]) !== Number(date[3]) || Number(match[7]) > Number(match[8])) break;
      found.push({ venue, year: Number(match[4]), volume: String(Number(match[5])), issue: String(Number(match[6])), pages: pages(match[7], match[8]) }); break;
    }
  }
  if (found.length !== 1) return;
  const bodyStart = lines.findIndex((line, index) => index > abstract && /^(?:\d+(?:\.\d+)*[.、]?\s*)?(?:引\s*言|绪\s*论|参\s*考\s*文\s*献|introduction\b|references\b)/i.test(line.text));
  const dois = lines.slice(abstract + 1, bodyStart < 0 ? undefined : bodyStart).filter(line => line.y >= height * 0.35).flatMap(line => {
    const match = line.text.normalize('NFKC').match(/^中图分类号\s*:\s*[A-Z]{1,3}[\d.]+\s*文献标识码\s*:\s*[A-Z]\s*DOI\s*:\s*(10\s*\.\s*\d{4,9}\s*\/\s*[A-Za-z0-9][A-Za-z0-9.()/:;_+\-\s]*)$/i);
    const doi = match?.[1].replace(/\s*([./()_-])\s*/g, '$1').trim().toLowerCase();
    return doi && /^10\.\d{4,9}\/\S+$/.test(doi) ? [doi] : [];
  });
  return { header: found[0], dois };
}

/** Publisher mastheads repeat the running journal name above a journal-homepage line. */
export function publisherMasthead(lines: PdfLayoutLine[], height: number, subject = ''): { header: PdfJournalHeader; end: number } | undefined {
  const candidates: { header: PdfJournalHeader; end: number }[] = [];
  for (const running of lines.filter(line => line.y >= height * 0.9)) {
    const match = running.text.match(/^([\p{L}][\p{L}\s&:,.()'’\-]{4,180}?)\s+([1-9]\d{0,3})\s*\(((?:19|20)\d{2})\)\s+([1-9]\d{0,6}(?:\s*[-–—]\s*[1-9]\d{0,6})?)$/u);
    if (!match) continue;
    // Some publisher fonts map a running-header ligature to the wrong Unicode
    // glyph. An exact Subject citation + masthead + volume/year/pages is an
    // independent corroboration; never fuzzy-match or globally rewrite glyphs.
    const citation = subject.match(/^(.+?),\s*([1-9]\d{0,3})\s*\(((?:19|20)\d{2})\)\s+([1-9]\d{0,6}(?:\s*[-–—]\s*[1-9]\d{0,6})?)\.\s*doi\s*:\s*10\.\d{4,9}\/\S+$/i);
    const subjectVenue = citation && citation[2] === match[2] && citation[3] === match[3] && citation[4].replace(/\s*[-–—]\s*/g, '-') === match[4].replace(/\s*[-–—]\s*/g, '-') ? citation[1] : '';
    const masthead = lines.findIndex(line => line !== running && line.y < running.y && line.y >= height * 0.75 && (key(line.text) === key(match[1]) || subjectVenue && key(line.text) === key(subjectVenue)));
    if (masthead < 0) continue;
    const end = lines.findIndex((line, index) => index > masthead && index <= masthead + 3 && line.y >= height * 0.7 && /^journal\s+homepage\s*:/i.test(line.text));
    if (end < 0) continue;
    candidates.push({ header: { venue: lines[masthead].text.trim(), volume: match[2], year: Number(match[3]), issue: '', pages: match[4].replace(/\s*[-–—]\s*/g, '-') }, end });
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** A footer DOI must agree with the embedded journal citation and publication-history block. */
export function publisherFooterDoi(lines: PdfLayoutLine[], height: number, subject: string, header: PdfJournalHeader): string {
  const citation = subject.match(/^(.+?),\s*([1-9]\d{0,3})\s*\(((?:19|20)\d{2})\)\s+([1-9]\d{0,6}(?:\s*[-–—]\s*[1-9]\d{0,6})?)\.\s*doi\s*:\s*(10\.\d{4,9}\/[^\s]+)$/i);
  if (!citation || key(citation[1]) !== key(header.venue) || citation[2] !== header.volume || Number(citation[3]) !== header.year || citation[4].replace(/\s*[-–—]\s*/g, '-') !== header.pages) return '';
  const expected = citation[5].toLowerCase();
  const matching = lines.filter((line, index) => {
    if (line.y >= height * 0.2 || !/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)10\.\d{4,9}\/\S+$/i.test(line.text)) return false;
    const doi = line.text.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)/i, '').toLowerCase();
    const next = lines[index + 1];
    return doi === expected && next && line.y > next.y && line.y - next.y < 24 && /^(?:Received\s+\d|Accepted\s+\d|Available\s+online\s+\d)/i.test(next.text);
  });
  return matching.length === 1 ? expected : '';
}
function hasTranslationTitle(lines: PdfLayoutLine[], title: string, citationSize: number): boolean {
  for (let index = 0; index < lines.length; index++) {
    const first = lines[index];
    if (first.size < 13 || first.size <= citationSize * 1.2 || !/^[A-Za-z]/.test(first.text)) continue;
    let candidate = first.text;
    let next = index + 1;
    while (next < Math.min(index + 4, lines.length)) {
      const line = lines[next]; const prior = lines[next - 1];
      if (Math.abs(first.size - line.size) > first.size * 0.15 || prior.y - line.y > first.size * 2 || !/^[A-Za-z]/.test(line.text)) break;
      candidate += ' ' + line.text; next++;
    }
    if (key(candidate) === key(title)) return true;
    index = next - 1;
  }
  return false;
}

/** A complete running publication header above the title, never a body mention. */
export function journalHeader(lines: PdfLayoutLine[], height: number, titleEnd: number): PdfJournalHeader | undefined {
  if (titleEnd < 0) return undefined;
  const found: PdfJournalHeader[] = [];
  for (const line of lines.slice(0, titleEnd)) {
    if (line.y < height * 0.75) continue;
    const match = line.text.match(/^([\p{Script=Han}][\p{Script=Han}\s·・()（）]{1,59}?)\s*((?:19|20)\d{2})\s*年\s*(?:(\d{1,2})\s*月\s*)?第\s*([1-9]\d{0,3})\s*卷\s*第\s*(0?[1-9]|[1-9]\d)\s*期\s*[:：]\s*([1-9]\d{0,5})\s*[-–—]\s*([1-9]\d{0,5})\s*$/u);
    if (!match || (match[3] && (Number(match[3]) < 1 || Number(match[3]) > 12)) || Number(match[6]) > Number(match[7])) continue;
    const venue = match[1].replace(/\s+/g, '');
    if (!/(?:学报|通报|杂志|科学|研究|技术|工程|进展|学刊|论坛)$/.test(venue)) continue;
    found.push({ venue, year: Number(match[2]), volume: String(Number(match[4])), issue: String(Number(match[5])), pages: pages(match[6], match[7]) });
  }
  return found.length === 1 ? found[0] : undefined;
}

/** A split running header only supplies fields when an exact, labelled self citation corroborates it. */
export function selfCitationJournal(lines: PdfLayoutLine[], height: number, titleEnd: number, title: string): { header: PdfJournalHeader; doi: string } | undefined {
  if (titleEnd < 0 || !title) return undefined;
  const headings = /^(?:(?:\d+(?:\.\d+)*\.?|[IVX]+|[一二三四五六七八九十]+[、.])\s*)?(?:introduction\b|background\b|related\s+work\b|references\b|引\s*言|绪\s*论|背\s*景|相\s*关\s*工\s*作|参\s*考\s*文\s*献)/i;
  const bodyStart = lines.findIndex(line => headings.test(line.text));
  const front = bodyStart < 0 ? lines : lines.slice(0, bodyStart);
  const running = lines.slice(0, titleEnd).filter(line => line.y >= height * 0.75);
  const headers: Pick<PdfJournalHeader, 'venue' | 'volume' | 'issue'>[] = [];
  for (const line of running) {
    // Column fragments on one baseline have already been merged by layoutLines.
    const match = line.text.match(/^\s*(?:([\p{Script=Han}\s·・]{2,60}?)\s*)?第\s*([1-9]\d{0,3})\s*卷\s*第\s*(0?[1-9]|[1-9]\d)\s*期\s*([\p{Script=Han}\s·・]{2,60})?\s*$/u);
    if (!match || (match[1] && match[4])) continue;
    let venue = (match[1] || match[4] || '').replace(/\s+/g, '');
    if (!venue) {
      const adjacent = running.filter(row => row !== line && Math.abs(row.y - line.y) <= Math.max(18, line.size * 2) && /^[\p{Script=Han}\s·・]{2,60}$/u.test(row.text));
      if (adjacent.length !== 1) continue;
      venue = adjacent[0].text.replace(/\s+/g, '');
    }
    if (key(venue).length < 2) continue;
    headers.push({ venue, volume: String(Number(match[2])), issue: String(Number(match[3])) });
  }
  if (headers.length !== 1) return undefined;
  const runningHeader = headers[0];
  const candidates: { header: PdfJournalHeader; doi: string }[] = [];
  for (let index = titleEnd + 1; index < front.length; index++) {
    const first = front[index];
    if (!/^引用格式\s*[:：]/.test(first.text)) continue;
    let text = '';
    // A maximum of four contiguous, similarly sized lines can make one citation.
    for (let next = index; next < Math.min(index + 4, front.length); next++) {
      const row = front[next]; const previous = front[next - 1];
      if (next > index && (previous.y - row.y <= 0 || previous.y - row.y > Math.max(18, first.size * 2) || Math.abs(row.size - first.size) > 1 || /^(?:引用格式|doi\b|[A-Za-z]|\[?\d+[\].、])/i.test(row.text))) break;
      text += ' ' + row.text;
      const citation = text.normalize('NFKC').trim().match(/^引用格式\s*:\s*([\p{Script=Han}\s,、;]+)[.。]\s*(.+?)\s*\[\s*J\s*\]\s*[.。]\s*([\p{Script=Han}\s·・()]+)\s*,\s*((?:19|20)\d{2})\s*,\s*([1-9]\d{0,3})\s*\(\s*(0?[1-9]|[1-9]\d)\s*\)\s*:\s*([1-9]\d{0,5})\s*[-–—]\s*([1-9]\d{0,5})\s*[.。]?\s*$/iu);
      if (!citation) continue;
      if (key(citation[2]) !== key(title) || key(citation[3]) !== key(runningHeader.venue) || Number(citation[5]) !== Number(runningHeader.volume) || Number(citation[6]) !== Number(runningHeader.issue) || Number(citation[7]) > Number(citation[8])) break;
      const before = front[index - 1];
      let doi = '';
      if (before && before.y - first.y > 0 && before.y - first.y <= Math.max(18, first.size * 2) && Math.abs(before.size - first.size) <= 2) {
        // Whitespace repair is local to the adjacent labelled field, never general body scanning.
        const field = before.text.normalize('NFKC').match(/^doi\s*:\s*(10\s*\.\s*\d(?:[\d\s]*\d)?\s*\/\s*[A-Za-z0-9][A-Za-z0-9.()/:;_+\-\s]*)$/i);
        const compact = field?.[1].trim().replace(/\s*([./()_-])\s*/g, '$1') ?? '';
        if (/^10\.\d{4,9}\/\S+$/.test(compact)) doi = compact;
      }
      candidates.push({ header: { ...runningHeader, year: Number(citation[4]), pages: pages(citation[7], citation[8]) }, doi });
      break;
    }
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** Footer exception: exact current title and journal fields, with a bounded bilingual citation. */
export function selfCitationDoi(lines: PdfLayoutLine[], title: string, header: PdfJournalHeader | undefined): string {
  if (!title || !header) return '';
  const candidates: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!/^引用格式\s*[:：]/.test(line.text)) continue;
    // The Chinese citation itself must be complete; do not scan arbitrary following prose.
    const citation = line.text.match(/^引用格式\s*[:：]\s*([\p{Script=Han}\s,，、;；]+)[.。]\s*(.+?)\s*[.。]\s*([\p{Script=Han}\s·・()（）]+)\s*[,，]\s*((?:19|20)\d{2})\s*[,，]\s*(?:(\d+)\s*[(（]\s*(\d+)\s*[)）]|(\d+))\s*[:：]\s*(\d+)\s*[-–—]\s*(\d+)\s*[.。]?\s*(?:(?:doi\s*[:：]\s*)(10\.\d{4,9}\/[^\s]+))?\s*$/iu);
    if (!citation || key(citation[2]) !== key(title) || key(citation[3]) !== key(header.venue) || Number(citation[4]) !== header.year || (citation[5] && Number(citation[5]) !== Number(header.volume)) || Number(citation[6] || citation[7]) !== Number(header.issue) || pages(citation[8], citation[9]) !== header.pages) continue;
    if (citation[10]) { candidates.push(citation[10]); continue; }
    // A translation must repeat a separately typeset English title on this page.
    let continuation = '';
    for (let next = index + 1; next < Math.min(index + 4, lines.length); next++) {
      const row = lines[next]; const previous = lines[next - 1];
      if (previous.y - row.y > Math.max(18, line.size * 2) || Math.abs(row.size - line.size) > 1 || /^(?:引用格式|参考文献|references\b|\[?\d+[\].、]|©|copyright)/i.test(row.text)) break;
      continuation += ' ' + row.text;
      if (!/10\.\d{4,9}\//.test(row.text)) continue;
      const translated = continuation.trim().match(/^([A-Z][A-Za-z\s,;’'-]+)\.\s*(.+?)\.\s*([A-Za-z][A-Za-z\s&:()-]+),\s*((?:19|20)\d{2}),\s*(?:(\d+)\s*\(\s*(\d+)\s*\)|(\d+))\s*:\s*(\d+)\s*[-–—]\s*(\d+)\.\s*doi\s*:\s*(10\.\d{4,9}\/[^\s]+)\s*$/i);
      if (translated && key(translated[2]).length >= 12 && hasTranslationTitle(lines.slice(0, index), translated[2], line.size) && Number(translated[4]) === header.year && (!translated[5] || Number(translated[5]) === Number(header.volume)) && Number(translated[6] || translated[7]) === Number(header.issue) && pages(translated[8], translated[9]) === header.pages) candidates.push(translated[10]);
      break;
    }
  }
  return candidates.length === 1 ? candidates[0] : '';
}
