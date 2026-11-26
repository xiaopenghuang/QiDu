/** Pure token estimation & citation extraction helpers shared across main and renderer. */

import type { AgentCitation } from './types';

/** CJK-aware lightweight token estimator (avoids external tokenizer binaries while staying realistic for CN/EN papers). */
export function estimateAgentTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let nonCjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff)
      || (code >= 0x3400 && code <= 0x4dbf)
      || (code >= 0x3000 && code <= 0x303f)
      || (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else {
      nonCjk++;
    }
  }
  return Math.ceil(cjk * 1.45 + nonCjk * 0.28);
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 100000) return `${Math.round(tokens / 1000)}k`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(tokens));
}

/** Extract validated citations like [paper:<id>|p.3] or [p.3] (when scoped to a single paper). */
export function extractAgentCitations(
  text: string,
  papersById: ReadonlyMap<string, { id: string; title: string; pageCount: number }>,
  defaultPaperId?: string,
): AgentCitation[] {
  const seen = new Set<string>();
  const results: AgentCitation[] = [];
  const push = (paperId: string, page: number) => {
    const paper = papersById.get(paperId);
    if (!paper || !Number.isInteger(page) || page < 1) return;
    if (paper.pageCount > 0 && page > paper.pageCount) return;
    const key = `${paper.id}:${page}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ paperId: paper.id, paperTitle: paper.title, page });
  };

  // Explicit multi-paper citation format: [paper:<id>|p.3] or [paper:<id> p.3]
  const multiRe = /\[paper:([a-zA-Z0-9-]{1,100})[\s|,]+p\.?\s*(\d{1,4})\]/gi;
  let m: RegExpExecArray | null;
  while ((m = multiRe.exec(text)) !== null) {
    push(m[1], Number(m[2]));
  }

  // Single-paper shorthand [p.3], [p. 3-5], or 第 3 页 when defaultPaperId is known
  if (defaultPaperId && papersById.has(defaultPaperId)) {
    const shortPatterns = [
      /\[p\.?\s*(\d{1,4})(?:\s*[-–,]\s*(?:p\.?\s*)?(\d{1,4}))?\]/gi,
      /第\s*(\d{1,4})\s*页/g,
    ];
    for (const re of shortPatterns) {
      while ((m = re.exec(text)) !== null) {
        if (m[1]) push(defaultPaperId, Number(m[1]));
        if (m[2]) push(defaultPaperId, Number(m[2]));
      }
    }
  }
  return results.slice(0, 32);
}
