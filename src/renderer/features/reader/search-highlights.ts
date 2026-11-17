import type { AnnotationRect } from '../../../shared/contracts';
import type { TextLayer } from 'pdfjs-dist';
import { assemblePdfText, type PdfTextItem, type TextMatch } from '../search/matching';
import { normalizeSelectionRects } from './geometry';
export interface SearchTextLayer { layer: Pick<TextLayer, 'textDivs'>; items: PdfTextItem[] }
export interface SearchHighlight { match: number; rect: AnnotationRect }

/** Measure original TextLayer nodes with DOM Range, never replace text/spans or browser selection. */
export function measureSearchHighlights(source: SearchTextLayer, matches: readonly TextMatch[], stage: HTMLElement): SearchHighlight[] {
  const runs = assemblePdfText(source.items).runs;
  const divs = source.layer.textDivs; const bounds = stage.getBoundingClientRect();
  return matches.flatMap((match, matchIndex) => {
    const rectangles: DOMRect[] = [];
    // Runs are ordered: binary-search the first intersection, then visit only matched runs.
    let low = 0; let high = runs.length;
    while (low < high) { const middle = (low + high) >>> 1; if (runs[middle].end <= match.start) low = middle + 1; else high = middle; }
    for (let index = low; index < runs.length && runs[index].start < match.end; index++) {
      const run = runs[index];
      if (run.end <= match.start) continue;
      const div = divs[run.item]; if (!div) continue;
      const node = div.firstChild;
      if (!node || node.nodeType !== Node.TEXT_NODE) continue;
      const start = Math.max(0, match.start - run.start);
      const end = Math.min(run.end - run.start, match.end - run.start);
      if (end <= start || end > (node.textContent?.length ?? 0)) continue;
      const range = stage.ownerDocument.createRange();
      range.setStart(node, start); range.setEnd(node, end);
      rectangles.push(...Array.from(range.getClientRects()));
    }
    return normalizeSelectionRects(rectangles, bounds).map(rect => ({ match: matchIndex, rect }));
  });
}
