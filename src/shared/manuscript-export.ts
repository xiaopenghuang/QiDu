import type { AgentMatrixCell, AgentMatrixColumn } from './agent';
import type { Paper } from './contracts';

export interface ManuscriptExportResult {
  body: string;
  references: string;
  combined: string;
  citedPaperIds: string[];
  citeKeys: Record<string, string>;
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'in', 'on', 'for', 'to', 'and', 'or', 'by', 'with', 'from', 'via',
  'towards', 'toward', 'using', 'based', 'study', 'analysis', 'method', 'approach', 'model',
  'novel', 'new', 'improved', 'deep', 'learning',
]);

function extractSurnameAscii(paper: Paper): string {
  const firstAuthor = paper.bibliography?.authors?.[0];
  let raw = '';
  if (firstAuthor?.family) {
    raw = firstAuthor.family;
  } else if (firstAuthor?.literal) {
    const lit = firstAuthor.literal.trim();
    raw = lit.includes(',') ? lit.split(',')[0] : (lit.split(/\s+/).pop() ?? lit);
  } else if (paper.authors.trim()) {
    const first = paper.authors.split(/[;；、]|,(?=\s*[A-Z\u4e00-\u9fff])/)[0]?.trim() ?? '';
    raw = first.includes(',') ? first.split(',')[0] : (first.split(/\s+/).pop() ?? first);
  }
  const ascii = raw.normalize('NFKD').replace(/[^\x00-\x7F]/g, '').replace(/[^a-zA-Z]/g, '');
  if (ascii.length >= 2) {
    return ascii.charAt(0).toUpperCase() + ascii.slice(1).toLowerCase();
  }
  return 'Ref';
}

function extractTitleKeywordAscii(paper: Paper): string {
  const title = (paper.bibliographicTitle?.trim() || paper.title).normalize('NFKD');
  const words = title.replace(/[^\x00-\x7F]/g, ' ').split(/[^a-zA-Z0-9]+/).filter(Boolean);
  for (const word of words) {
    if (word.length >= 3 && !STOP_WORDS.has(word.toLowerCase())) {
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    }
  }
  if (words[0]) {
    return words[0].charAt(0).toUpperCase() + words[0].slice(1).toLowerCase();
  }
  const idSlug = paper.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6);
  return idSlug ? idSlug.toUpperCase() : 'Work';
}

/** Deterministic, collision-free BibTeX citation keys for a library paper list. */
export function buildCiteKeyMap(papers: readonly Paper[]): Map<string, string> {
  const result = new Map<string, string>();
  const used = new Set<string>();
  for (const paper of papers) {
    const surname = extractSurnameAscii(paper);
    const year = paper.year ? String(paper.year) : 'nd';
    const keyword = extractTitleKeywordAscii(paper);
    const base = `${surname}${year}${keyword}`.replace(/[^a-zA-Z0-9]/g, '').slice(0, 42) || 'Ref';
    let candidate = base;
    let suffix = 0;
    while (used.has(candidate.toLowerCase())) {
      const letter = suffix < 26 ? String.fromCharCode(97 + suffix) : String(suffix - 24);
      candidate = `${base}${letter}`;
      suffix++;
    }
    used.add(candidate.toLowerCase());
    result.set(paper.id, candidate);
  }
  return result;
}

function bibEscape(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').replace(/[{}]/g, '').trim();
}

function formatBibtexAuthors(paper: Paper): string {
  const structured = paper.bibliography?.authors;
  if (structured && structured.length > 0) {
    return structured
      .map(a => {
        if (a.family && a.given) return `${a.family}, ${a.given}`;
        return (a.literal || a.family || a.given || '').trim();
      })
      .filter(Boolean)
      .join(' and ');
  }
  return paper.authors
    .split(/[;；、]/)
    .map(s => s.trim())
    .filter(Boolean)
    .join(' and ');
}

export function formatPaperBibtex(paper: Paper, citeKey: string): string {
  const title = bibEscape(paper.bibliographicTitle?.trim() || paper.title);
  const bib = paper.bibliography;
  const entryType = bib?.type === 'paper-conference'
    ? 'inproceedings'
    : bib?.type === 'book'
      ? 'book'
      : bib?.type === 'chapter'
        ? 'incollection'
        : bib?.type === 'preprint'
          ? 'misc'
          : 'article';
  const venueField = entryType === 'inproceedings' || entryType === 'incollection' ? 'booktitle' : 'journal';
  const authors = bibEscape(formatBibtexAuthors(paper));
  const venue = bibEscape(paper.venue);

  const fields: Array<[string, string]> = [
    ['title', `{${title}}`],
    ...(authors ? [['author', authors] as [string, string]] : []),
    ...(venue ? [[venueField, venue] as [string, string]] : []),
    ...(paper.year ? [['year', String(paper.year)] as [string, string]] : []),
    ...(bib?.volume?.trim() ? [['volume', bibEscape(bib.volume)] as [string, string]] : []),
    ...(bib?.issue?.trim() ? [['number', bibEscape(bib.issue)] as [string, string]] : []),
    ...(bib?.pages?.trim() ? [['pages', bibEscape(bib.pages)] as [string, string]] : []),
    ...(bib?.publisher?.trim() ? [['publisher', bibEscape(bib.publisher)] as [string, string]] : []),
    ...(paper.doi.trim() ? [['doi', bibEscape(paper.doi)] as [string, string]] : []),
    ...(bib?.url?.trim() && !paper.doi.trim() ? [['url', bibEscape(bib.url)] as [string, string]] : []),
  ];

  return `@${entryType}{${citeKey},\n` + fields.map(([k, v]) => `  ${k} = {${v}}`).join(',\n') + '\n}';
}

function formatGbtAuthors(paper: Paper): string {
  const list = paper.bibliography?.authors?.length
    ? paper.bibliography.authors
      .map(a => (a.literal || [a.family, a.given].filter(Boolean).join(' ')).trim())
      .filter(Boolean)
    : paper.authors.split(/[;；、]/).map(s => s.trim()).filter(Boolean);
  if (list.length === 0) return '佚名';
  const hasCjk = list.some(name => /[\u4e00-\u9fff]/.test(name));
  if (list.length <= 3) return list.join(', ');
  return `${list.slice(0, 3).join(', ')}, ${hasCjk ? '等' : 'et al'}`;
}

export function formatPaperGbt7714(paper: Paper, index: number): string {
  const authors = formatGbtAuthors(paper);
  const title = (paper.bibliographicTitle?.trim() || paper.title).replace(/\s+/g, ' ').trim();
  const bib = paper.bibliography;
  const docCode = bib?.type === 'paper-conference'
    ? 'C'
    : bib?.type === 'book'
      ? 'M'
      : bib?.type === 'preprint'
        ? 'EB/OL'
        : 'J';
  const venue = paper.venue.trim();
  const year = paper.year ? String(paper.year) : '';
  const volIssue = bib?.volume?.trim()
    ? `${bib.volume.trim()}${bib.issue?.trim() ? `(${bib.issue.trim()})` : ''}`
    : '';
  const pages = bib?.pages?.trim() ? `: ${bib.pages.trim()}` : '';

  let pubPart = '';
  if (venue) {
    pubPart = venue;
    if (year) pubPart += `, ${year}`;
    if (volIssue) pubPart += `, ${volIssue}`;
    if (pages) pubPart += pages;
  } else if (year) {
    pubPart = year;
  }

  const doiPart = paper.doi.trim() ? ` DOI:${paper.doi.trim()}.` : '';
  const tail = pubPart ? ` ${pubPart}.` : '';
  return `[${index}] ${authors}. ${title}[${docCode}].${tail}${doiPart}`.replace(/\.\./g, '.');
}

const CITATION_GROUP_RE = /(?:\[(?:paper:([a-zA-Z0-9-]{1,100})\|)?p\.(\d{1,4})(?:\s*[-–,，]\s*p?\.?\d{1,4})*\](?:\s*[,，;；、]?\s*)?)+/gi;
const SINGLE_CITATION_TOKEN_RE = /\[(?:paper:([a-zA-Z0-9-]{1,100})\|)?p\.(\d{1,4})(?:\s*[-–,，]\s*p?\.?\d{1,4})*\]/gi;

function extractGroupPaperIds(groupText: string, paperMap: Map<string, Paper>, defaultPaperId?: string): string[] {
  const ids: string[] = [];
  let match: RegExpExecArray | null;
  SINGLE_CITATION_TOKEN_RE.lastIndex = 0;
  while ((match = SINGLE_CITATION_TOKEN_RE.exec(groupText)) !== null) {
    const resolvedId = match[1] || defaultPaperId || '';
    if (resolvedId && paperMap.has(resolvedId) && !ids.includes(resolvedId)) {
      ids.push(resolvedId);
    }
  }
  return ids;
}

/** Convert Agent Markdown/text with `[paper:id|p.X]` or `[p.X]` into LaTeX `\cite{...}` + `.bib`. */
export function convertTextToLatexManuscript(
  text: string,
  papers: readonly Paper[],
  options?: { defaultPaperId?: string; includeBibSection?: boolean },
): ManuscriptExportResult {
  const paperMap = new Map(papers.map(p => [p.id, p]));
  const allKeys = buildCiteKeyMap(papers);
  const citedOrder: string[] = [];
  const usedKeys: Record<string, string> = {};

  const body = text.replace(CITATION_GROUP_RE, fullMatch => {
    const trailingSpace = /\s+$/.exec(fullMatch)?.[0] ?? '';
    const trimmed = fullMatch.trimEnd();
    const ids = extractGroupPaperIds(trimmed, paperMap, options?.defaultPaperId);
    if (ids.length === 0) return fullMatch;
    const keys: string[] = [];
    for (const pid of ids) {
      const key = allKeys.get(pid);
      if (!key) continue;
      if (!citedOrder.includes(pid)) citedOrder.push(pid);
      usedKeys[pid] = key;
      if (!keys.includes(key)) keys.push(key);
    }
    return keys.length ? `\\cite{${keys.join(',')}}${trailingSpace}` : fullMatch;
  });

  const bibEntries = citedOrder
    .map(pid => {
      const p = paperMap.get(pid);
      const key = usedKeys[pid];
      return p && key ? formatPaperBibtex(p, key) : '';
    })
    .filter(Boolean);
  const references = bibEntries.join('\n\n');
  const includeBib = options?.includeBibSection !== false;
  const combined = includeBib && references
    ? `${body.trim()}\n\n% ====== References (.bib) ======\n${references}\n`
    : `${body.trim()}\n`;

  return {
    body: body.trim(),
    references,
    combined,
    citedPaperIds: citedOrder,
    citeKeys: usedKeys,
  };
}

/** Convert Agent Markdown/text with `[paper:id|p.X]` or `[p.X]` into GB/T 7714—2015 numbered citations + bibliography. */
export function convertTextToGbt7714Manuscript(
  text: string,
  papers: readonly Paper[],
  options?: { defaultPaperId?: string },
): ManuscriptExportResult {
  const paperMap = new Map(papers.map(p => [p.id, p]));
  const citedOrder: string[] = [];
  const numberByPaper = new Map<string, number>();

  const body = text.replace(CITATION_GROUP_RE, fullMatch => {
    const trailingSpace = /\s+$/.exec(fullMatch)?.[0] ?? '';
    const trimmed = fullMatch.trimEnd();
    const ids = extractGroupPaperIds(trimmed, paperMap, options?.defaultPaperId);
    if (ids.length === 0) return fullMatch;
    const nums: number[] = [];
    for (const pid of ids) {
      let num = numberByPaper.get(pid);
      if (num === undefined) {
        citedOrder.push(pid);
        num = citedOrder.length;
        numberByPaper.set(pid, num);
      }
      if (!nums.includes(num)) nums.push(num);
    }
    nums.sort((a, b) => a - b);
    return `[${nums.join(', ')}]${trailingSpace}`;
  });

  const refs = citedOrder
    .map((pid, idx) => {
      const p = paperMap.get(pid);
      return p ? formatPaperGbt7714(p, idx + 1) : '';
    })
    .filter(Boolean);
  const references = refs.join('\n');
  const combined = references
    ? `${body.trim()}\n\n## 参考文献\n\n${references}\n`
    : `${body.trim()}\n`;

  const citeKeys: Record<string, string> = {};
  for (const [pid, num] of numberByPaper) citeKeys[pid] = `[${num}]`;

  return {
    body: body.trim(),
    references,
    combined,
    citedPaperIds: citedOrder,
    citeKeys,
  };
}

function escapeLatexCell(value: string): string {
  return value
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%$#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Export a persistent Literature Comparison Matrix into a publication-ready LaTeX booktabs table + `.bib`. */
export function exportMatrixToLatex(
  columns: readonly AgentMatrixColumn[],
  papers: readonly Paper[],
  cells: readonly AgentMatrixCell[],
  caption = 'Literature Comparison Matrix',
): ManuscriptExportResult {
  const citeKeyMap = buildCiteKeyMap(papers);
  const cellMap = new Map<string, AgentMatrixCell>();
  for (const cell of cells) {
    cellMap.set(`${cell.paperId}::${cell.columnId}`, cell);
  }

  const colSpec = 'l' + columns.map(() => 'p{3.2cm}').join('');
  const headerCells = ['Literature', ...columns.map(c => escapeLatexCell(c.label))];
  const rows: string[] = [];
  const citedPaperIds: string[] = [];
  const usedKeys: Record<string, string> = {};

  for (const paper of papers) {
    const citeKey = citeKeyMap.get(paper.id) ?? 'Ref';
    citedPaperIds.push(paper.id);
    usedKeys[paper.id] = citeKey;
    const shortAuthor = (paper.authors.split(/[;；、,]/)[0]?.trim() || paper.title.slice(0, 18)).slice(0, 20);
    const paperCol = `${escapeLatexCell(shortAuthor)}${paper.year ? ` (${paper.year})` : ''}~\\cite{${citeKey}}`;
    const dataCols = columns.map(col => {
      const cell = cellMap.get(`${paper.id}::${col.id}`);
      if (!cell?.value.trim()) return '---';
      // Strip raw [p.X] tags inside LaTeX table cells for cleaner academic table typography
      const cleaned = cell.value.replace(/\s*\[p\.\d+(?:\s*[-–,，]\s*p?\.?\d+)*\]/gi, '').trim();
      return escapeLatexCell(cleaned || cell.value);
    });
    rows.push(`    ${[paperCol, ...dataCols].join(' & ')} \\\\`);
  }

  const body = [
    '\\begin{table*}[htbp]',
    '  \\centering',
    `  \\caption{${escapeLatexCell(caption)}}`,
    '  \\label{tab:literature-comparison}',
    `  \\begin{tabular}{${colSpec}}`,
    '    \\toprule',
    `    ${headerCells.join(' & ')} \\\\`,
    '    \\midrule',
    ...rows,
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table*}',
  ].join('\n');

  const references = papers
    .map(p => formatPaperBibtex(p, usedKeys[p.id] ?? 'Ref'))
    .join('\n\n');

  const combined = `${body}\n\n% ====== References (.bib) ======\n${references}\n`;

  return { body, references, combined, citedPaperIds, citeKeys: usedKeys };
}
