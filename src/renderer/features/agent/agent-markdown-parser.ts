export type MarkdownAlign = 'left' | 'center' | 'right';

export type MarkdownInline =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: MarkdownInline[] }
  | { type: 'em'; children: MarkdownInline[] }
  | { type: 'strike'; children: MarkdownInline[] }
  | { type: 'code'; code: string }
  | { type: 'citation'; raw: string; paperId?: string; page: number; label: string }
  | { type: 'link'; label: string; href: string };

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; inlines: MarkdownInline[] }
  | { type: 'paragraph'; lines: MarkdownInline[][] }
  | { type: 'code'; language: string; code: string }
  | { type: 'blockquote'; lines: MarkdownInline[][] }
  | { type: 'list'; ordered: boolean; start: number; items: MarkdownInline[][] }
  | { type: 'table'; headers: MarkdownInline[][]; alignments: MarkdownAlign[]; rows: MarkdownInline[][][] }
  | { type: 'hr' };

const SAFE_URL_RE = /^https?:\/\/[^\s<>"]+$/i;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  let escaped = false;
  let inCode = false;
  let bracketDepth = 0;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (!inCode) {
      if (ch === '[') bracketDepth++;
      else if (ch === ']' && bracketDepth > 0) bracketDepth--;
    }
    if (ch === '|' && !inCode && bracketDepth === 0) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string, expectedCols: number): MarkdownAlign[] | null {
  if (!line.includes('|') && expectedCols > 1) return null;
  const cells = splitTableRow(line);
  if (cells.length < 2 || cells.length !== expectedCols) return null;
  const aligns: MarkdownAlign[] = [];
  for (const cell of cells) {
    const trimmed = cell.trim();
    if (!/^:?-{2,}:?$/.test(trimmed)) return null;
    if (trimmed.startsWith(':') && trimmed.endsWith(':')) aligns.push('center');
    else if (trimmed.endsWith(':')) aligns.push('right');
    else aligns.push('left');
  }
  return aligns;
}

function isHeadingLine(line: string): RegExpExecArray | null {
  return /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
}

function isHrLine(line: string): boolean {
  return /^(?:[-*_]\s*){3,}$/.test(line.trim());
}

function isFenceStart(line: string): RegExpExecArray | null {
  return /^```([a-zA-Z0-9_+-]*)\s*$/.exec(line.trim());
}

function isUnorderedItem(line: string): RegExpExecArray | null {
  return /^\s*[-*+]\s+(.+)$/.exec(line);
}

function isOrderedItem(line: string): RegExpExecArray | null {
  return /^\s*(\d+)[.)]\s+(.+)$/.exec(line);
}

function isBlockquoteLine(line: string): boolean {
  return /^\s*>\s?/.test(line);
}

function isTableStart(lines: readonly string[], index: number): MarkdownAlign[] | null {
  if (index + 1 >= lines.length) return null;
  const headerLine = lines[index];
  if (!headerLine.includes('|')) return null;
  const headerCells = splitTableRow(headerLine);
  if (headerCells.length < 2) return null;
  return parseTableSeparator(lines[index + 1], headerCells.length);
}

export function parseInlineMarkdown(input: string, depth = 0): MarkdownInline[] {
  if (!input) return [];
  if (depth > 4) return [{ type: 'text', text: input }];

  const tokens: MarkdownInline[] = [];
  let cursor = 0;

  const pushText = (text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === 'text') prev.text += text;
    else tokens.push({ type: 'text', text });
  };

  while (cursor < input.length) {
    const rest = input.slice(cursor);

    // Inline code `...`
    if (rest[0] === '`') {
      const end = rest.indexOf('`', 1);
      if (end > 1) {
        tokens.push({ type: 'code', code: rest.slice(1, end) });
        cursor += end + 1;
        continue;
      }
    }

    // Inline scholarly citations: [paper:<id>|p.<n>] or [p.<n>] / [p.<n>-<m>] / [第<n>页]
    if (rest[0] === '[') {
      const paperCite = /^\[paper:([A-Za-z0-9_-]+)\|p\.?\s*(\d{1,5})(?:\s*[-–]\s*(\d{1,5}))?\]/i.exec(rest);
      if (paperCite) {
        const page = Number(paperCite[2]);
        if (Number.isInteger(page) && page >= 1) {
          const rangeSuffix = paperCite[3] ? `-${paperCite[3]}` : '';
          tokens.push({
            type: 'citation',
            raw: paperCite[0],
            paperId: paperCite[1],
            page,
            label: `p.${page}${rangeSuffix}`,
          });
          cursor += paperCite[0].length;
          continue;
        }
      }

      const pageCite = /^\[(?:p\.?\s*(\d{1,5})(?:\s*[-–]\s*(\d{1,5}))?|第\s*(\d{1,5})\s*页)\]/i.exec(rest);
      if (pageCite) {
        const page = Number(pageCite[1] ?? pageCite[3]);
        if (Number.isInteger(page) && page >= 1) {
          const rangeSuffix = pageCite[2] ? `-${pageCite[2]}` : '';
          tokens.push({
            type: 'citation',
            raw: pageCite[0],
            page,
            label: `p.${page}${rangeSuffix}`,
          });
          cursor += pageCite[0].length;
          continue;
        }
      }

      // Safe http/https markdown links: [label](https://...)
      const linkMatch = /^\[([^\]\n]{1,160})\]\((https?:\/\/[^\s)<>"]+)\)/i.exec(rest);
      if (linkMatch && SAFE_URL_RE.test(linkMatch[2])) {
        tokens.push({ type: 'link', label: linkMatch[1], href: linkMatch[2] });
        cursor += linkMatch[0].length;
        continue;
      }
    }

    // Strong **...**
    if (rest.startsWith('**')) {
      const strongMatch = /^\*\*([^\n*](?:[^\n]*?[^\n*])?)\*\*/.exec(rest);
      if (strongMatch) {
        tokens.push({ type: 'strong', children: parseInlineMarkdown(strongMatch[1], depth + 1) });
        cursor += strongMatch[0].length;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (rest.startsWith('~~')) {
      const strikeMatch = /^~~([^\n~](?:[^\n]*?[^\n~])?)~~/.exec(rest);
      if (strikeMatch) {
        tokens.push({ type: 'strike', children: parseInlineMarkdown(strikeMatch[1], depth + 1) });
        cursor += strikeMatch[0].length;
        continue;
      }
    }

    // Emphasis *...* (avoid matching ** or math spaces)
    if (rest[0] === '*' && rest[1] !== '*' && rest[1] !== ' ') {
      const emMatch = /^\*([^\n*](?:[^\n*]*?[^\n* ])?)\*/.exec(rest);
      if (emMatch) {
        tokens.push({ type: 'em', children: parseInlineMarkdown(emMatch[1], depth + 1) });
        cursor += emMatch[0].length;
        continue;
      }
    }

    // Advance to next potential special character
    const nextSpecial = rest.slice(1).search(/[`[*~]/);
    if (nextSpecial === -1) {
      pushText(rest);
      break;
    }
    pushText(rest.slice(0, nextSpecial + 1));
    cursor += nextSpecial + 1;
  }

  return tokens;
}

export function parseScholarlyMarkdown(source: string): MarkdownBlock[] {
  const normalized = source.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = isFenceStart(line);
    if (fence) {
      const language = fence[1] ?? '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing ```
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (isHrLine(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Heading
    const heading = isHeadingLine(line);
    if (heading) {
      const level = Math.min(4, Math.max(1, heading[1].length)) as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, inlines: parseInlineMarkdown(heading[2]) });
      i++;
      continue;
    }

    // GFM Table
    const tableAligns = isTableStart(lines, i);
    if (tableAligns) {
      const headers = splitTableRow(lines[i]).map(cell => parseInlineMarkdown(cell));
      i += 2;
      const rows: MarkdownInline[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (isFenceStart(lines[i]) || isHeadingLine(lines[i])) break;
        const cells = splitTableRow(lines[i]);
        const padded: MarkdownInline[][] = [];
        for (let col = 0; col < headers.length; col++) {
          padded.push(parseInlineMarkdown(cells[col] ?? ''));
        }
        rows.push(padded);
        i++;
      }
      blocks.push({ type: 'table', headers, alignments: tableAligns, rows });
      continue;
    }

    // Blockquote
    if (isBlockquoteLine(line)) {
      const quoteLines: MarkdownInline[][] = [];
      while (i < lines.length && isBlockquoteLine(lines[i])) {
        const text = lines[i].replace(/^\s*>\s?/, '');
        quoteLines.push(parseInlineMarkdown(text));
        i++;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered list
    const ulMatch = isUnorderedItem(line);
    if (ulMatch) {
      const items: MarkdownInline[][] = [];
      while (i < lines.length) {
        const m = isUnorderedItem(lines[i]);
        if (!m) break;
        items.push(parseInlineMarkdown(m[1]));
        i++;
      }
      blocks.push({ type: 'list', ordered: false, start: 1, items });
      continue;
    }

    // Ordered list
    const olMatch = isOrderedItem(line);
    if (olMatch) {
      const start = Math.max(1, Number(olMatch[1]) || 1);
      const items: MarkdownInline[][] = [];
      while (i < lines.length) {
        const m = isOrderedItem(lines[i]);
        if (!m) break;
        items.push(parseInlineMarkdown(m[2]));
        i++;
      }
      blocks.push({ type: 'list', ordered: true, start, items });
      continue;
    }

    // Paragraph (collect until blank line or next block construct)
    const paraLines: MarkdownInline[][] = [];
    while (i < lines.length && lines[i].trim()) {
      if (
        paraLines.length > 0
        && (
          isFenceStart(lines[i])
          || isHrLine(lines[i])
          || isHeadingLine(lines[i])
          || isBlockquoteLine(lines[i])
          || isUnorderedItem(lines[i])
          || isOrderedItem(lines[i])
          || isTableStart(lines, i) !== null
        )
      ) {
        break;
      }
      paraLines.push(parseInlineMarkdown(lines[i]));
      i++;
    }
    blocks.push({ type: 'paragraph', lines: paraLines });
  }

  return blocks;
}
