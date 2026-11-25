import type { NormalizedRect, PdfBlockColumn, PdfBlockKind } from './doc-translation';

export interface PdfTextRunInput {
  str: string;
  /** Normalized 0..1 coordinates in top-left viewport space. */
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName?: string;
  fontFamily?: string;
}

export interface PdfLayoutBlock {
  blockId: string;
  page: number;
  kind: PdfBlockKind;
  column: PdfBlockColumn;
  rect: NormalizedRect;
  fontSizeRatio: number;
  lineCount: number;
  text: string;
  isReference: boolean;
}

export interface PageLayoutAnalysis {
  page: number;
  twoColumn: boolean;
  gutterX: number | null;
  bodyFontSize: number;
  startsReferences: boolean;
  blocks: PdfLayoutBlock[];
  skippedFormulaLines: number;
}

const MATH_FONT_RE = /(?:cmmi|cmsy|cmex|msbm|msam|mtmi|mtsyn|mtsy|mtex|symbol|math|stix|cambria\s*math|eusm|eufm|rsfs|wasy|stmary|txsy|pxsy|lasy|fourier-ms)/i;
const MATH_CHAR_RE = /[∑∏∫∮∂∇∞≤≥≠≈≡≢∈∉∋⊂⊃⊆⊇∪∩∀∃∧∨¬⇒⇔→←↔↦±×÷·⋅⊗⊕⊥‖∠△√∝∼≃≅α-ωΑ-Ωℝℕℤℚℂℓℏ\u2212\u2215\u0300-\u036f\u{1D400}-\u{1D7FF}]/gu;
const MATH_FUNC_RE = /\b(?:exp|log|ln|sin|cos|tan|sim|arg\s*max|arg\s*min|softmax|sigmoid|relu|norm)\s*\(/gi;
const CAPTION_RE = /^(?:fig(?:ure)?\.?\s*\d+|table\s*\d+|tab\.?\s*\d+|algorithm\s*\d+|表\s*\d+|图\s*\d+|算法\s*\d+)/i;
const REFERENCES_HEADING_RE = /^(?:\d+(?:\.\d+)?\.?\s*)?(?:references|bibliography|acknowledg(?:e)?ments?|参考文献|致谢)\s*$/i;
const NUMBERED_HEADING_RE = /^(?:(?:\d+(?:\.\d+){0,2}|[IVX]{1,4})\.?\s+[A-Z\u4e00-\u9fff]|abstract|introduction|related\s+work|methodology|method|experiments?|results?|discussion|conclusions?|appendix|摘\s*要|引\s*言|结\s*论)\b/i;
const EQ_NUMBER_RE = /(?:\(\s*\d+(?:\.\d+)?[a-z]?\s*\)|\[\s*\d+\s*\])$/;

interface LayoutLine {
  runs: PdfTextRunInput[];
  text: string;
  x: number;
  y: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  fontSize: number;
  mathCharRatio: number;
  column: PdfBlockColumn;
  classification: 'prose' | 'heading' | 'caption' | 'formula' | 'skip' | 'ref_heading';
}

function isMathFont(run: PdfTextRunInput): boolean {
  return MATH_FONT_RE.test(run.fontName ?? '') || MATH_FONT_RE.test(run.fontFamily ?? '');
}

function computeMathCharRatio(runs: readonly PdfTextRunInput[]): number {
  let totalChars = 0;
  let mathChars = 0;
  for (const run of runs) {
    const compact = run.str.replace(/\s+/g, '');
    if (!compact) continue;
    totalChars += compact.length;
    if (isMathFont(run)) {
      mathChars += compact.length;
    } else {
      const symMatches = compact.match(MATH_CHAR_RE);
      if (symMatches) mathChars += symMatches.length;
      const opMatches = compact.match(/[=<>^_|\\{}~+()[\]/]/g);
      if (opMatches) mathChars += opMatches.length * 0.65;
      const fnMatches = compact.match(MATH_FUNC_RE);
      if (fnMatches) mathChars += fnMatches.length * 3;
    }
  }
  return totalChars > 0 ? mathChars / totalChars : 0;
}

function countNaturalWords(text: string): number {
  const enWords = text.match(/[A-Za-z]{2,}/g)?.length ?? 0;
  const cjkChars = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  return enWords + Math.floor(cjkChars / 2);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function joinLineRuns(runs: readonly PdfTextRunInput[]): string {
  const sorted = [...runs].sort((a, b) => a.x - b.x);
  let out = '';
  let prevRight = -1;
  for (const run of sorted) {
    const str = run.str;
    if (!str) continue;
    if (out && prevRight >= 0) {
      const gap = run.x - prevRight;
      const spaceThreshold = Math.max(0.0022, run.height * 0.14);
      if (gap > spaceThreshold && !out.endsWith(' ') && !str.startsWith(' ')) {
        out += ' ';
      }
    }
    out += str;
    prevRight = Math.max(prevRight, run.x + run.width);
  }
  return out.replace(/\s+/g, ' ').trim();
}

function isLikelyTabularNumericRow(runs: readonly PdfTextRunInput[], text: string): boolean {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return false;
  let numericTokens = 0;
  for (const t of tokens) {
    if (/^[+-]?\d+(?:[.,]\d+)?%?$/.test(t) || /^\d+(?:\.\d+)?±\d+(?:\.\d+)?$/.test(t) || /^[-–—]+$/.test(t)) {
      numericTokens++;
    }
  }
  if (numericTokens >= 3 && numericTokens / tokens.length >= 0.45) return true;
  // Wide internal horizontal gaps between short runs indicate table columns
  if (runs.length >= 3) {
    const sorted = [...runs].sort((a, b) => a.x - b.x);
    let largeGaps = 0;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].x - (sorted[i - 1].x + sorted[i - 1].width) > 0.032) largeGaps++;
    }
    if (largeGaps >= 2 && numericTokens >= 2) return true;
  }
  return false;
}

function isLikelyFormulaLine(runs: readonly PdfTextRunInput[], text: string, mathRatio: number, lineWidth: number): boolean {
  if (!text) return true;
  if (mathRatio >= 0.36) return true;
  const words = countNaturalWords(text);
  // Display equation with equation number on right like "h_t = A h_{t-1} + B x_t   (1)"
  if (EQ_NUMBER_RE.test(text) && (mathRatio >= 0.14 || /[=∑∫∂∇≤≥≈]/.test(text)) && words <= 8) {
    return true;
  }
  // Short math expression line with operators and very few natural prose words
  const hasEquationOp = /[=≤≥≠≈∑∫∂∇→←⇒⇔]/.test(text);
  if (hasEquationOp && words <= 3 && lineWidth < 0.72) return true;
  // Pure variable/index/symbol fragments (e.g., "x_i, y_j, N=100")
  if (words <= 1 && text.length <= 28 && !CAPTION_RE.test(text) && !REFERENCES_HEADING_RE.test(text)) {
    const hasAlphaWord = /[A-Za-z]{4,}|[\u4e00-\u9fff]{2,}/.test(text);
    if (!hasAlphaWord) return true;
  }
  return false;
}

/** Detect whether an academic page uses a two-column layout and locate the vertical gutter. */
function detectTwoColumnSplit(runs: readonly PdfTextRunInput[]): { twoColumn: boolean; gutterX: number | null } {
  const bodyRuns = runs.filter(r => r.y >= 0.09 && r.y <= 0.91 && r.width > 0.004 && r.width < 0.46 && r.str.trim().length > 0);
  if (bodyRuns.length < 18) return { twoColumn: false, gutterX: null };

  const leftCount = bodyRuns.filter(r => r.x + r.width <= 0.505).length;
  const rightCount = bodyRuns.filter(r => r.x >= 0.495).length;
  if (leftCount < 8 || rightCount < 8) return { twoColumn: false, gutterX: null };

  // Check horizontal occupancy across [0.43, 0.57] in 0.005 increments
  let bestX = 0.5;
  let minCrossings = Infinity;
  for (let gx = 0.44; gx <= 0.56; gx += 0.005) {
    let crossings = 0;
    for (const r of bodyRuns) {
      if (r.x < gx - 0.003 && r.x + r.width > gx + 0.003) crossings++;
    }
    if (crossings < minCrossings || (crossings === minCrossings && Math.abs(gx - 0.5) < Math.abs(bestX - 0.5))) {
      minCrossings = crossings;
      bestX = gx;
    }
  }

  const crossingRatio = minCrossings / bodyRuns.length;
  if (crossingRatio <= 0.06) {
    return { twoColumn: true, gutterX: Math.round(bestX * 1000) / 1000 };
  }
  return { twoColumn: false, gutterX: null };
}

function buildLinesForRuns(
  runs: readonly PdfTextRunInput[],
  column: PdfBlockColumn,
  bodyFontSize: number,
  pageHeight: number,
): LayoutLine[] {
  if (!runs.length) return [];
  const sorted = [...runs].sort((a, b) => a.y - b.y || a.x - b.x);
  const rawLines: PdfTextRunInput[][] = [];

  for (const run of sorted) {
    let placed = false;
    // Compare against the last few lines to tolerate small superscript/subscript y jitter
    for (let i = rawLines.length - 1; i >= Math.max(0, rawLines.length - 4); i--) {
      const group = rawLines[i];
      const refY = median(group.map(g => g.y + g.height * 0.5));
      const refH = Math.max(0.008, median(group.map(g => g.height)));
      const runMidY = run.y + run.height * 0.5;
      if (Math.abs(runMidY - refY) <= refH * 0.62) {
        group.push(run);
        placed = true;
        break;
      }
    }
    if (!placed) rawLines.push([run]);
  }

  const lines: LayoutLine[] = [];
  for (const group of rawLines) {
    const text = joinLineRuns(group);
    if (!text) continue;
    const x = Math.min(...group.map(r => r.x));
    const y = Math.min(...group.map(r => r.y));
    const right = Math.max(...group.map(r => r.x + r.width));
    const bottom = Math.max(...group.map(r => r.y + r.height));
    const width = Math.max(0, right - x);
    const height = Math.max(0.005, bottom - y);
    const fontSize = median(group.map(r => r.fontSize)) || height * pageHeight;
    const mathCharRatio = computeMathCharRatio(group);

    let classification: LayoutLine['classification'] = 'prose';
    if (REFERENCES_HEADING_RE.test(text)) {
      classification = 'ref_heading';
    } else if (isLikelyTabularNumericRow(group, text)) {
      classification = 'skip';
    } else if (isLikelyFormulaLine(group, text, mathCharRatio, width)) {
      classification = 'formula';
    } else if (CAPTION_RE.test(text)) {
      classification = 'caption';
    } else if (
      (fontSize >= bodyFontSize * 1.13 && text.length <= 160)
      || (NUMBERED_HEADING_RE.test(text) && text.length <= 110 && !/[.;]$/.test(text))
    ) {
      classification = 'heading';
    } else if (width < 0.13 && countNaturalWords(text) <= 2 && text.length < 18) {
      // Isolated figure axis label or chart legend token
      classification = 'skip';
    }

    lines.push({
      runs: group,
      text,
      x,
      y,
      right,
      bottom,
      width,
      height,
      fontSize,
      mathCharRatio,
      column,
      classification,
    });
  }

  return lines.sort((a, b) => a.y - b.y || a.x - b.x);
}

function mergeHyphenatedLines(lines: readonly LayoutLine[]): string {
  let out = '';
  for (const line of lines) {
    const t = line.text.trim();
    if (!t) continue;
    if (!out) {
      out = t;
    } else if (out.endsWith('-') && /^[a-z]/.test(t)) {
      out = out.slice(0, -1) + t;
    } else if (/[\u4e00-\u9fff]$/.test(out) && /^[\u4e00-\u9fff]/.test(t)) {
      out += t;
    } else {
      out += ' ' + t;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Analyze a PDF page's text runs into clean, formula-safe, column-aware layout blocks
 * suitable for layout-preserving Chinese overlay rendering and bilingual PDF export.
 */
export function analyzePdfPageLayout(
  page: number,
  pageWidth: number,
  pageHeight: number,
  rawRuns: readonly PdfTextRunInput[],
  inReferencesAlready = false,
): PageLayoutAnalysis {
  const safeH = Math.max(1, pageHeight);
  // Filter empty runs and top/bottom running headers & page numbers
  const validRuns = rawRuns.filter(r => {
    const trimmed = r.str.trim();
    if (!trimmed) return false;
    if (r.y < 0.056 || r.y + r.height > 0.944) return false;
    if (r.x < -0.02 || r.x > 1.02) return false;
    return true;
  });

  if (validRuns.length === 0) {
    return { page, twoColumn: false, gutterX: null, bodyFontSize: 10, startsReferences: false, blocks: [], skippedFormulaLines: 0 };
  }

  const nonMathFontSizes = validRuns.filter(r => !isMathFont(r) && r.fontSize > 4).map(r => r.fontSize);
  const bodyFontSize = median(nonMathFontSizes) || median(validRuns.map(r => r.fontSize)) || 10;

  const { twoColumn, gutterX } = detectTwoColumnSplit(validRuns);

  // Partition runs into full-width vs left vs right column
  const fullRuns: PdfTextRunInput[] = [];
  const leftRuns: PdfTextRunInput[] = [];
  const rightRuns: PdfTextRunInput[] = [];

  if (twoColumn && gutterX !== null) {
    // First group roughly by y to detect full-width title/abstract lines that cross the gutter
    const sortedByY = [...validRuns].sort((a, b) => a.y - b.y || a.x - b.x);
    const yBuckets: PdfTextRunInput[][] = [];
    for (const r of sortedByY) {
      const last = yBuckets[yBuckets.length - 1];
      if (last && Math.abs((r.y + r.height * 0.5) - (last[0].y + last[0].height * 0.5)) <= Math.max(0.008, last[0].height * 0.65)) {
        last.push(r);
      } else {
        yBuckets.push([r]);
      }
    }
    for (const bucket of yBuckets) {
      const sortedBucket = [...bucket].sort((a, b) => a.x - b.x);
      const minX = sortedBucket[0].x;
      const maxR = Math.max(...sortedBucket.map(b => b.x + b.width));
      const crossesGutterDirectly = sortedBucket.some(b => b.x < gutterX - 0.005 && b.x + b.width > gutterX + 0.005);
      // Detect continuous full-width lines (e.g. 2-line figure captions / abstracts) whose words cross gutterX with only a normal space gap
      let maxGapNearGutter = 0;
      for (let i = 1; i < sortedBucket.length; i++) {
        const prevR = sortedBucket[i - 1].x + sortedBucket[i - 1].width;
        const curX = sortedBucket[i].x;
        if (prevR <= gutterX + 0.03 && curX >= gutterX - 0.03) {
          maxGapNearGutter = Math.max(maxGapNearGutter, curX - prevR);
        }
      }
      const spansContinuouslyAcrossGutter = minX < gutterX - 0.04 && maxR > gutterX + 0.04 && maxGapNearGutter <= 0.022;
      const avgFs = median(sortedBucket.map(b => b.fontSize));
      const isTopTitleSpan = sortedBucket[0].y < 0.28 && avgFs >= bodyFontSize * 1.18 && minX < gutterX && maxR > gutterX;
      if (crossesGutterDirectly || spansContinuouslyAcrossGutter || isTopTitleSpan) {
        fullRuns.push(...sortedBucket);
      } else {
        for (const r of sortedBucket) {
          if (r.x + r.width * 0.5 < gutterX) leftRuns.push(r);
          else rightRuns.push(r);
        }
      }
    }
  } else {
    fullRuns.push(...validRuns);
  }

  const fullLines = buildLinesForRuns(fullRuns, 'full', bodyFontSize, safeH);
  const leftLines = buildLinesForRuns(leftRuns, 'left', bodyFontSize, safeH);
  const rightLines = buildLinesForRuns(rightRuns, 'right', bodyFontSize, safeH);

  // Reading order: full-width top (above column content) -> left column -> right column -> full-width bottom
  const colMinY = Math.min(
    leftLines[0]?.y ?? Infinity,
    rightLines[0]?.y ?? Infinity,
  );
  const fullTop = twoColumn ? fullLines.filter(l => l.y < colMinY) : fullLines;
  const fullBottom = twoColumn ? fullLines.filter(l => l.y >= colMinY) : [];
  const orderedSegments: Array<{ col: PdfBlockColumn; lines: LayoutLine[] }> = twoColumn
    ? [
        { col: 'full', lines: fullTop },
        { col: 'left', lines: leftLines },
        { col: 'right', lines: rightLines },
        { col: 'full', lines: fullBottom },
      ]
    : [{ col: 'full', lines: fullLines }];

  const blocks: PdfLayoutBlock[] = [];
  let inRef = inReferencesAlready;
  let startsReferences = false;
  let skippedFormulaLines = 0;
  let blockSeq = 0;

  for (const segment of orderedSegments) {
    const lines = segment.lines;
    if (!lines.length) continue;

    // Estimate typical line height in this column
    const proseHeights = lines.filter(l => l.classification === 'prose').map(l => l.height);
    const baseLineH = median(proseHeights) || median(lines.map(l => l.height)) || 0.014;
    const colLeftEdge = Math.min(...lines.filter(l => l.classification === 'prose' || l.classification === 'heading').map(l => l.x));

    let curLines: LayoutLine[] = [];
    let curKind: PdfBlockKind = 'paragraph';

    const flush = () => {
      if (curLines.length === 0) return;
      const text = mergeHyphenatedLines(curLines);
      const words = countNaturalWords(text);
      const avgMath = curLines.reduce((acc, l) => acc + l.mathCharRatio, 0) / curLines.length;
      const minWords = curKind === 'heading' ? 1 : 3;
      if (text.length >= 6 && words >= minWords && avgMath < 0.32) {
        const padX = 0.0025;
        const padY = 0.0018;
        const x = Math.max(0, Math.min(...curLines.map(l => l.x)) - padX);
        const y = Math.max(0, Math.min(...curLines.map(l => l.y)) - padY);
        const right = Math.min(1, Math.max(...curLines.map(l => l.right)) + padX);
        const bottom = Math.min(1, Math.max(...curLines.map(l => l.bottom)) + padY);
        const avgFontSize = median(curLines.map(l => l.fontSize)) || bodyFontSize;

        blockSeq++;
        blocks.push({
          blockId: `p${page}-b${blockSeq}`,
          page,
          kind: curKind,
          column: segment.col,
          rect: {
            x: Math.round(x * 10000) / 10000,
            y: Math.round(y * 10000) / 10000,
            width: Math.round(Math.max(0.02, right - x) * 10000) / 10000,
            height: Math.round(Math.max(0.01, bottom - y) * 10000) / 10000,
          },
          fontSizeRatio: Math.round((avgFontSize / safeH) * 100000) / 100000,
          lineCount: curLines.length,
          text,
          isReference: inRef,
        });
      }
      curLines = [];
    };

    for (const line of lines) {
      if (line.classification === 'ref_heading') {
        flush();
        inRef = true;
        startsReferences = true;
        continue;
      }
      if (line.classification === 'formula') {
        skippedFormulaLines++;
        flush();
        continue;
      }
      if (line.classification === 'skip') {
        flush();
        continue;
      }

      const nextKind: PdfBlockKind = line.classification === 'heading'
        ? 'heading'
        : line.classification === 'caption'
          ? 'caption'
          : 'paragraph';

      if (curLines.length === 0) {
        curKind = nextKind;
        curLines.push(line);
        continue;
      }

      const prev = curLines[curLines.length - 1];
      const verticalGap = line.y - prev.bottom;
      const lineStep = line.y - prev.y;
      const indentedNewPara = nextKind === 'paragraph'
        && curKind === 'paragraph'
        && Number.isFinite(colLeftEdge)
        && line.x - colLeftEdge > 0.014
        && prev.x - colLeftEdge <= 0.01
        && /[.!?。！？:]$/.test(prev.text);

      // Caption continues on subsequent prose lines immediately below the caption header
      const continueCaption = curKind === 'caption'
        && nextKind === 'paragraph'
        && verticalGap <= Math.max(baseLineH * 1.25, prev.height * 1.25)
        && Math.abs(line.fontSize - prev.fontSize) <= 1.5;

      const sameGroupKind = continueCaption || (nextKind === curKind && curKind !== 'heading');
      const headingContinue = curKind === 'heading' && nextKind === 'heading' && verticalGap <= prev.height * 0.75;
      const reasonableGap = verticalGap <= Math.max(baseLineH * 1.15, prev.height * 1.1) && lineStep <= Math.max(baseLineH * 2.3, prev.height * 2.3);
      const underCharCap = mergeHyphenatedLines(curLines).length < 1800;

      if ((sameGroupKind || headingContinue) && reasonableGap && !indentedNewPara && underCharCap) {
        curLines.push(line);
      } else {
        flush();
        curKind = nextKind;
        curLines.push(line);
      }
    }
    flush();
  }

  return {
    page,
    twoColumn,
    gutterX,
    bodyFontSize,
    startsReferences,
    blocks,
    skippedFormulaLines,
  };
}
