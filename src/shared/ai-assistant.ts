/** Shared contracts and local page-selection helpers for P3 grounded AI paper assistance. */

export type AiAssistantKind = 'overview' | 'qa';

export interface AiAssistantPageInput {
  page: number;
  text: string;
}

export interface AiAssistantRequest {
  paperId: string;
  sha256: string;
  paperTitle: string;
  kind: AiAssistantKind;
  question?: string;
  pages: AiAssistantPageInput[];
  forceRefresh?: boolean;
}

export interface AiAssistantResult {
  kind: AiAssistantKind;
  answer: string;
  /** Distinct 1-based page numbers cited in the answer via [p.X] or 第 X 页. */
  citedPages: number[];
  model: string;
  cached: boolean;
  durationMs: number;
  pagesUsed: number;
}

/** Extract distinct 1-based page numbers cited in an AI answer (e.g. [p.3], [p. 10], 第 5 页). */
export function extractCitedPages(answer: string, maxPage: number): number[] {
  const found = new Set<number>();
  const patterns = [
    /\[p\.?\s*(\d{1,4})(?:\s*[-–,]\s*(?:p\.?\s*)?(\d{1,4}))?\]/gi,
    /第\s*(\d{1,4})\s*页/g,
  ];
  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(answer)) !== null) {
      for (const group of [match[1], match[2]]) {
        if (!group) continue;
        const n = Number(group);
        if (Number.isInteger(n) && n >= 1 && n <= maxPage) found.add(n);
      }
    }
  }
  return [...found].sort((a, b) => a - b);
}

function tokenizeQuery(query: string): string[] {
  const raw = query.toLowerCase().trim();
  if (!raw) return [];
  const words = raw.match(/[a-z0-9]{2,}|[\u4e00-\u9fff]{2,}/g) ?? [];
  const cjkChars = raw.match(/[\u4e00-\u9fff]/g) ?? [];
  const bigrams: string[] = [];
  for (let i = 0; i + 1 < cjkChars.length; i++) bigrams.push(cjkChars[i] + cjkChars[i + 1]);
  return [...new Set([...words, ...bigrams])].slice(0, 24);
}

/**
 * Select the most informative pages within a bounded character budget so the model
 * receives grounded, page-labeled excerpts without uploading unbounded text.
 */
export function selectGroundedPages(
  pages: readonly AiAssistantPageInput[],
  kind: AiAssistantKind,
  question = '',
  charBudget = 16000,
): AiAssistantPageInput[] {
  const clean = pages
    .filter(p => Number.isInteger(p.page) && p.page >= 1 && typeof p.text === 'string' && p.text.trim().length > 0)
    .map(p => ({ page: p.page, text: p.text.replace(/\s+/g, ' ').trim() }));
  if (!clean.length) return [];

  let ordered: AiAssistantPageInput[];
  if (kind === 'overview') {
    // Interleave intro (first 3 pages) and conclusion (last 2 pages) so tight budgets retain both abstract and conclusions.
    const first = clean[0];
    const last = clean.length > 1 ? clean[clean.length - 1] : undefined;
    const priority = [first, last, clean[1], clean.length > 3 ? clean[clean.length - 2] : undefined, clean[2]]
      .filter((item): item is AiAssistantPageInput => Boolean(item));
    const seen = new Set<number>();
    ordered = [];
    for (const item of [...priority, ...clean]) {
      if (seen.has(item.page)) continue;
      seen.add(item.page);
      ordered.push(item);
    }
  } else {
    const terms = tokenizeQuery(question);
    const scored = clean.map(p => {
      const lower = p.text.toLowerCase();
      let score = 0;
      for (const term of terms) {
        let idx = lower.indexOf(term);
        let hits = 0;
        while (idx !== -1 && hits < 5) {
          hits++;
          idx = lower.indexOf(term, idx + term.length);
        }
        score += hits * (term.length >= 4 ? 3 : 2);
      }
      // Small boost for Page 1 (title/abstract) so global context is preserved.
      if (p.page === 1) score += 1;
      return { page: p, score };
    });
    scored.sort((a, b) => b.score - a.score || a.page.page - b.page.page);
    ordered = scored.map(item => item.page);
  }

  const chosen: AiAssistantPageInput[] = [];
  const minRemainder = Math.min(240, Math.floor(charBudget * 0.2));
  let used = 0;
  for (const item of ordered) {
    if (used >= charBudget) break;
    const remaining = charBudget - used;
    if (remaining < minRemainder && chosen.length > 0) break;
    const slice = item.text.length > remaining ? item.text.slice(0, remaining) + '…' : item.text;
    chosen.push({ page: item.page, text: slice });
    used += slice.length;
  }
  return chosen.sort((a, b) => a.page - b.page);
}
