/**
 * Unified Personal Research Knowledge Base retrieval engine for Qidu ("栖研").
 *
 * Bridges Qidu's four existing local knowledge stores without duplicating data:
 * 1. PDF Highlights & Comments (annotations bound to sha256 + page + rects)
 * 2. Paper Notes & Topic Notes (notes / topicNotes)
 * 3. Structured Comparison Matrix cells (agent_matrix_schemas / agent_matrix_cells)
 * 4. Long-term Research Memories (profile / finding / preference / terminology)
 */

import type {
  AgentMatrixData,
  AgentMemoryEntry,
  Annotation,
  LibrarySnapshot,
  Paper,
} from '../../shared/contracts';

export type KnowledgeSourceKind = 'annotations' | 'notes' | 'matrix' | 'memories';

export interface KnowledgeSearchQuery {
  query?: string;
  sources?: readonly KnowledgeSourceKind[];
  paperId?: string;
  collectionId?: string;
  color?: Annotation['color'];
  limit?: number;
}

export interface KnowledgeHit {
  source: KnowledgeSourceKind;
  score: number;
  citation?: string;
  paperId?: string;
  paperTitle?: string;
  collectionId?: string;
  collectionName?: string;
  page?: number;
  pages?: number[];
  color?: Annotation['color'];
  category?: string;
  columnLabel?: string;
  title?: string;
  quote?: string;
  content: string;
  updatedAt: string;
}

export interface KnowledgeSearchResult {
  query: string;
  totalMatched: number;
  countsBySource: Record<KnowledgeSourceKind, number>;
  hits: KnowledgeHit[];
}

const ALL_SOURCES: readonly KnowledgeSourceKind[] = ['annotations', 'notes', 'matrix', 'memories'];

function paperTitle(paper: Paper | undefined, fallbackId: string): string {
  if (!paper) return fallbackId;
  return paper.bibliographicTitle?.trim() || paper.title;
}

/**
 * Splits a bilingual query into searchable tokens (supports English words & CJK substrings).
 */
export function tokenizeKnowledgeQuery(raw: string): string[] {
  const clean = raw.trim().toLowerCase();
  if (!clean) return [];
  const pieces = clean.split(/[\s,，。；;、/|]+/).filter(Boolean);
  const tokens: string[] = [];
  for (const part of pieces) {
    if (part.length === 0) continue;
    tokens.push(part);
    // For longer unspaced CJK phrases (>= 4 chars), also add 2-char bigrams for soft recall
    if (/^[\u4e00-\u9fff]{4,}$/.test(part)) {
      for (let i = 0; i < part.length - 1 && tokens.length < 18; i++) {
        tokens.push(part.slice(i, i + 2));
      }
    }
  }
  return [...new Set(tokens)].slice(0, 20);
}

function scoreFields(
  queryLower: string,
  tokens: readonly string[],
  primaryText: string,
  secondaryText = '',
  bonus = 0,
): number {
  if (!queryLower) return 1 + bonus;
  const p = primaryText.toLowerCase();
  const s = secondaryText.toLowerCase();
  const combined = `${p}\n${s}`;
  let score = 0;
  if (p.includes(queryLower)) score += 12;
  else if (s.includes(queryLower)) score += 8;

  let matchedTokens = 0;
  for (const token of tokens) {
    if (p.includes(token)) {
      score += 4;
      matchedTokens++;
    } else if (s.includes(token)) {
      score += 2;
      matchedTokens++;
    }
  }
  if (score === 0) return 0;
  // Boost when all main tokens match
  if (tokens.length > 1 && matchedTokens === tokens.length) score += 4;
  // Require meaningful coverage for multi-token queries unless exact phrase matched
  if (!combined.includes(queryLower) && tokens.length >= 2 && matchedTokens === 0) return 0;
  return score + bonus;
}

export function searchPersonalKnowledgeBase(
  params: KnowledgeSearchQuery,
  stores: {
    snapshot: LibrarySnapshot;
    memories: readonly AgentMemoryEntry[];
    matrices: readonly AgentMatrixData[];
  },
): KnowledgeSearchResult {
  const query = (params.query ?? '').trim();
  const queryLower = query.toLowerCase();
  const tokens = tokenizeKnowledgeQuery(query);
  const activeSources = new Set<KnowledgeSourceKind>(
    params.sources && params.sources.length > 0 ? params.sources : ALL_SOURCES,
  );
  const limit = Math.max(1, Math.min(40, params.limit ?? 18));

  const paperMap = new Map(stores.snapshot.papers.map(p => [p.id, p]));
  const colMap = new Map(stores.snapshot.collections.map(c => [c.id, c.name]));
  const matchesPaperScope = (pid: string | undefined): boolean => {
    if (params.paperId && pid !== params.paperId) return false;
    if (params.collectionId) {
      const p = pid ? paperMap.get(pid) : undefined;
      if (!p || p.collectionId !== params.collectionId) return false;
    }
    return true;
  };

  const hits: KnowledgeHit[] = [];
  const counts: Record<KnowledgeSourceKind, number> = {
    annotations: 0,
    notes: 0,
    matrix: 0,
    memories: 0,
  };

  // 1. PDF Annotations (highlights & comments bound to sha256 + page + rects)
  if (activeSources.has('annotations')) {
    for (const ann of stores.snapshot.annotations) {
      if (!matchesPaperScope(ann.paperId)) continue;
      if (params.color && ann.color !== params.color) continue;
      const p = paperMap.get(ann.paperId);
      const pTitle = paperTitle(p, ann.paperId);
      const commentBonus = ann.comment?.trim() ? 1.5 : 0;
      const score = scoreFields(
        queryLower,
        tokens,
        ann.comment ?? '',
        `${ann.quote} ${pTitle}`,
        commentBonus,
      );
      if (score <= 0) continue;
      counts.annotations++;
      hits.push({
        source: 'annotations',
        score,
        citation: `[paper:${ann.paperId}|p.${ann.page}]`,
        paperId: ann.paperId,
        paperTitle: pTitle,
        page: ann.page,
        color: ann.color,
        quote: ann.quote.slice(0, 320),
        content: (ann.comment?.trim() ? `批注：${ann.comment.trim()}\n原文：「${ann.quote.slice(0, 260)}」` : `高亮原文：「${ann.quote.slice(0, 300)}」`),
        updatedAt: ann.createdAt,
      });
    }
  }

  // 2. Paper Notes & Topic Notes
  if (activeSources.has('notes') && !params.color) {
    for (const note of stores.snapshot.notes) {
      if (!matchesPaperScope(note.paperId)) continue;
      const p = paperMap.get(note.paperId);
      const pTitle = paperTitle(p, note.paperId);
      const score = scoreFields(queryLower, tokens, note.text, pTitle, 1);
      if (score <= 0) continue;
      counts.notes++;
      hits.push({
        source: 'notes',
        score,
        paperId: note.paperId,
        paperTitle: pTitle,
        title: `论文笔记 · ${pTitle.slice(0, 40)}`,
        content: note.text.slice(0, 600),
        updatedAt: note.updatedAt,
      });
    }
    if (!params.paperId) {
      for (const tn of stores.snapshot.topicNotes) {
        if (params.collectionId && tn.collectionId !== params.collectionId) continue;
        const colName = colMap.get(tn.collectionId) ?? tn.collectionId;
        const score = scoreFields(queryLower, tokens, `${tn.title}\n${tn.text}`, colName, 1.5);
        if (score <= 0) continue;
        counts.notes++;
        hits.push({
          source: 'notes',
          score,
          collectionId: tn.collectionId,
          collectionName: colName,
          title: `专题笔记 · ${tn.title}`,
          content: tn.text.slice(0, 650),
          updatedAt: tn.updatedAt,
        });
      }
    }
  }

  // 3. Structured Comparison Matrix cells
  if (activeSources.has('matrix') && !params.color) {
    const seenCellKeys = new Set<string>();
    for (const matrix of stores.matrices) {
      const colLabelMap = new Map(matrix.columns.map(c => [c.id, c.label]));
      for (const cell of matrix.cells) {
        if (!cell.value.trim()) continue;
        if (!matchesPaperScope(cell.paperId)) continue;
        const dedupKey = `${cell.paperId}::${cell.columnId}::${cell.value}`;
        if (seenCellKeys.has(dedupKey)) continue;
        const p = paperMap.get(cell.paperId);
        const pTitle = paperTitle(p, cell.paperId);
        const colLabel = colLabelMap.get(cell.columnId) ?? cell.columnId;
        const score = scoreFields(queryLower, tokens, `${colLabel}: ${cell.value}`, pTitle, 1.2);
        if (score <= 0) continue;
        seenCellKeys.add(dedupKey);
        counts.matrix++;
        const firstPage = cell.pages[0];
        hits.push({
          source: 'matrix',
          score,
          ...(firstPage ? { citation: `[paper:${cell.paperId}|p.${firstPage}]`, page: firstPage } : {}),
          pages: cell.pages,
          paperId: cell.paperId,
          paperTitle: pTitle,
          columnLabel: colLabel,
          content: `【${colLabel}】${cell.value.slice(0, 480)}`,
          updatedAt: cell.updatedAt,
        });
      }
    }
  }

  // 4. Long-term Research Memories
  if (activeSources.has('memories') && !params.paperId && !params.color) {
    for (const mem of stores.memories) {
      const pinBonus = mem.pinned ? 2 : 0;
      const score = scoreFields(queryLower, tokens, mem.title, mem.content, pinBonus);
      if (score <= 0) continue;
      counts.memories++;
      hits.push({
        source: 'memories',
        score,
        category: mem.category,
        title: mem.title,
        content: mem.content.slice(0, 500),
        updatedAt: mem.updatedAt,
      });
    }
  }

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return {
    query,
    totalMatched: hits.length,
    countsBySource: counts,
    hits: hits.slice(0, limit),
  };
}
