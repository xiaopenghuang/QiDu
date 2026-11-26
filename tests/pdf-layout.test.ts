import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzePdfPageLayout, type PdfTextRunInput } from '../src/shared/pdf-layout';
import { buildTranslatedPdfHtml } from '../src/shared/doc-translation';
import { TranslationService } from '../src/main/translation/translation';

test('analyzePdfPageLayout detects two-column academic layout, preserves equations/tables, and splits references', () => {
  const runs: PdfTextRunInput[] = [
    // Running header (should be ignored)
    { str: 'IEEE Transactions on Neural Networks · Page 1', x: 0.1, y: 0.02, width: 0.5, height: 0.012, fontSize: 8 },
    // Full-width title
    { str: 'Structured State Space Duality for Long Sequences', x: 0.12, y: 0.08, width: 0.76, height: 0.022, fontSize: 16 },
    // Left column: heading + prose + display equation + prose
    { str: '1. Introduction', x: 0.08, y: 0.16, width: 0.18, height: 0.016, fontSize: 12 },
    { str: 'Transformers suffer from quadratic memory com-', x: 0.08, y: 0.19, width: 0.38, height: 0.013, fontSize: 10 },
    { str: 'plexity when modeling very long sequences.', x: 0.08, y: 0.21, width: 0.36, height: 0.013, fontSize: 10 },
    // Display equation with math font (MUST be preserved & NOT overlaid!)
    { str: 'h_t = A h_{t-1} + B x_t   (1)', x: 0.14, y: 0.26, width: 0.24, height: 0.015, fontSize: 10, fontName: 'CMMI10' },
    // Unicode Mathematical Alphanumeric denominator line (Elsevier/Springer style — MUST also be preserved!)
    { str: 'exp(sim(𝑓(𝑥𝑖), 𝑓(𝑥̃𝑖))∕𝜏) + 𝑗=1 exp(sim(𝑓(𝑥𝑖), 𝑓(𝑥𝑗))∕𝜏)', x: 0.11, y: 0.285, width: 0.34, height: 0.014, fontSize: 9 },
    // More left column prose lines so two-column histogram clearly sees left & right columns
    { str: 'In this paper we introduce selective state space', x: 0.08, y: 0.31, width: 0.38, height: 0.013, fontSize: 10 },
    { str: 'layers that achieve linear-time scaling.', x: 0.08, y: 0.33, width: 0.35, height: 0.013, fontSize: 10 },
    { str: 'Our hardware-aware parallel scan eliminates IO', x: 0.08, y: 0.38, width: 0.38, height: 0.013, fontSize: 10 },
    { str: 'bottlenecks on modern GPU architectures.', x: 0.08, y: 0.40, width: 0.35, height: 0.013, fontSize: 10 },
    { str: 'Extensive benchmarks confirm strong perplexity', x: 0.08, y: 0.45, width: 0.38, height: 0.013, fontSize: 10 },
    { str: 'gains across language and genomics tasks.', x: 0.08, y: 0.47, width: 0.36, height: 0.013, fontSize: 10 },
    { str: 'Fig. 1. Overview of the selective SSM block.', x: 0.08, y: 0.54, width: 0.36, height: 0.012, fontSize: 9 },
    // Numeric table row (MUST be skipped!)
    { str: 'Mamba-3B', x: 0.08, y: 0.62, width: 0.08, height: 0.012, fontSize: 9 },
    { str: '12.4', x: 0.20, y: 0.62, width: 0.04, height: 0.012, fontSize: 9 },
    { str: '91.8%', x: 0.29, y: 0.62, width: 0.05, height: 0.012, fontSize: 9 },
    { str: '2.45', x: 0.39, y: 0.62, width: 0.04, height: 0.012, fontSize: 9 },

    // Right column: prose + equation + references section
    { str: '2. Methodology', x: 0.54, y: 0.16, width: 0.20, height: 0.016, fontSize: 12 },
    { str: 'We parameterize the discretization step delta', x: 0.54, y: 0.19, width: 0.38, height: 0.013, fontSize: 10 },
    { str: 'as an input-dependent projection function.', x: 0.54, y: 0.21, width: 0.36, height: 0.013, fontSize: 10 },
    { str: 'y_t = C h_t + D x_t   (2)', x: 0.59, y: 0.26, width: 0.24, height: 0.015, fontSize: 10, fontName: 'CMSY10' },
    { str: 'This selective gating enables the recurrent state', x: 0.54, y: 0.31, width: 0.38, height: 0.013, fontSize: 10 },
    { str: 'to filter irrelevant tokens efficiently.', x: 0.54, y: 0.33, width: 0.35, height: 0.013, fontSize: 10 },
    { str: 'Training throughput scales linearly with context', x: 0.54, y: 0.38, width: 0.38, height: 0.013, fontSize: 10 },
    { str: 'length up to one million tokens.', x: 0.54, y: 0.40, width: 0.32, height: 0.013, fontSize: 10 },
    { str: 'References', x: 0.54, y: 0.55, width: 0.14, height: 0.015, fontSize: 11 },
    { str: '[1] Vaswani et al. Attention is all you need.', x: 0.54, y: 0.58, width: 0.38, height: 0.012, fontSize: 9 },
  ];

  const analysis = analyzePdfPageLayout(1, 612, 792, runs, false);
  assert.equal(analysis.twoColumn, true);
  assert.ok(analysis.gutterX !== null && analysis.gutterX >= 0.44 && analysis.gutterX <= 0.56);
  assert.equal(analysis.startsReferences, true);
  assert.ok(analysis.skippedFormulaLines >= 2, 'Both math equations must be skipped');

  // Verify hyphenated word was cleanly rejoined
  assert.ok(analysis.blocks.some(b => b.text.includes('complexity when modeling')));
  // Verify NO equation or numeric table leaked into translatable blocks
  assert.ok(!analysis.blocks.some(b => b.text.includes('h_{t-1}')));
  assert.ok(!analysis.blocks.some(b => b.text.includes('91.8%')));
  // Verify caption recognized
  assert.ok(analysis.blocks.some(b => b.kind === 'caption' && b.text.includes('Fig. 1')));
  // Verify reference block flagged with isReference: true
  assert.ok(analysis.blocks.some(b => b.isReference && b.text.includes('Vaswani')));
});

test('buildTranslatedPdfHtml generates valid side-by-side, translated-only, and interleaved print sheets', () => {
  const sampleImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const blocks = [
    {
      blockId: 'p1-b1',
      page: 1,
      kind: 'paragraph' as const,
      column: 'left' as const,
      rect: { x: 0.08, y: 0.19, width: 0.38, height: 0.05 },
      fontSizeRatio: 0.013,
      lineCount: 2,
      sourceText: 'Transformers suffer from quadratic complexity.',
      translatedText: 'Transformer 在长序列建模中面临二次复杂度瓶颈。',
    },
  ];

  const dualHtml = buildTranslatedPdfHtml({
    paperTitle: 'Mamba <Test>',
    mode: 'bilingual-side-by-side',
    pages: [{ page: 1, widthPt: 600, heightPt: 800, imageDataUrl: sampleImg, blocks }],
  });
  assert.match(dualHtml, /size:\s*1200pt 800pt/);
  assert.match(dualHtml, /is-dual/);
  assert.match(dualHtml, /Mamba &lt;Test&gt;/);
  assert.match(dualHtml, /Transformer 在长序列建模中面临二次复杂度瓶颈/);

  const interleavedHtml = buildTranslatedPdfHtml({
    paperTitle: 'Mamba',
    mode: 'bilingual-interleaved',
    pages: [{ page: 1, widthPt: 600, heightPt: 800, imageDataUrl: sampleImg, blocks }],
  });
  assert.equal((interleavedHtml.match(/<section class="sheet"/g) ?? []).length, 2);
});

test('TranslationService persists, reloads, and clears full-document layout translation pages in SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-doc-tr-'));
  const service = new TranslationService(dir, {
    vault: {
      available: async () => true,
      encrypt: async v => Buffer.from(v, 'utf8'),
      decrypt: async b => Buffer.from(b).toString('utf8'),
    },
  });
  try {
    const sha = 'b'.repeat(64);
    assert.equal(service.getDocTranslation(sha), null);
    service.saveDocTranslationPage({
      sha256: sha,
      provider: 'microsoft',
      targetLang: 'zh',
      page: 1,
      blocks: [
        {
          blockId: 'p1-b1',
          page: 1,
          kind: 'paragraph',
          column: 'left',
          rect: { x: 0.08, y: 0.2, width: 0.38, height: 0.08 },
          fontSizeRatio: 0.013,
          lineCount: 4,
          sourceText: 'Selective state spaces achieve linear complexity.',
          translatedText: '选择性状态空间实现了线性复杂度。',
        },
      ],
    });
    const loaded = service.getDocTranslation(sha);
    assert.ok(loaded);
    assert.equal(loaded?.provider, 'microsoft');
    assert.equal(loaded?.pages[1]?.length, 1);
    assert.equal(loaded?.pages[1]?.[0].translatedText, '选择性状态空间实现了线性复杂度。');

    const cleared = service.clearDocTranslation(sha);
    assert.equal(cleared, 1);
    assert.equal(service.getDocTranslation(sha), null);
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
