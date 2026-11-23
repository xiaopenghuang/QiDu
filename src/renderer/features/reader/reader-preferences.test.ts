import assert from 'node:assert/strict';
import test from 'node:test';
import type { Annotation, Note, Paper } from '../../../shared/contracts';
import { createPageHistory, formatNoteExcerpt, formatPaperMarkdownSummary, formatQuickBibtex, formatSelectionCitation, hitTestPageAnnotation, nextRotation, normalizeAreaRect, pushPageHistory, resolveEffectiveAppTheme, stepPageHistory, zoomByWheelDelta } from './reader-preferences';

const baseAnnotation: Annotation = {
  id: 'a-1',
  paperId: 'p-1',
  sha256: 'a'.repeat(64),
  page: 2,
  kind: 'highlight',
  style: 'underline',
  quote: 'Physics-informed deep learning',
  comment: '',
  color: 'blue',
  rects: [{ x: 0.2, y: 0.3, width: 0.4, height: 0.05 }],
  createdAt: '2026-11-23T00:00:00.000Z',
};

test('nextRotation wraps cleanly across 0/90/180/270', () => {
  assert.equal(nextRotation(0, 90), 90);
  assert.equal(nextRotation(270, 90), 0);
  assert.equal(nextRotation(0, -90), 270);
  assert.equal(nextRotation(90, -90), 0);
});

test('formatSelectionCitation uses formal title when present and falls back to display title', () => {
  assert.equal(
    formatSelectionCitation({ title: 'local-name', bibliographicTitle: 'Domain Adaptation Framework', authors: 'Kavianpour et al.', year: 2026 }, 4, '  key finding  '),
    '「key finding」—— Kavianpour et al., 2026, Domain Adaptation Framework, p. 4',
  );
  assert.equal(
    formatSelectionCitation({ title: '压裂泵压预测', authors: '', year: null }, 1, '机理模型'),
    '「机理模型」—— 压裂泵压预测, p. 1',
  );
});

test('formatNoteExcerpt formats multiline quotes cleanly with page marker', () => {
  assert.equal(formatNoteExcerpt(7, 'line one\nline two'), '> line one\n> line two\n（第 7 页）');
});

test('normalizeAreaRect clamps drag box to 0..1 and rejects tiny accidental clicks', () => {
  const bounds = { left: 100, top: 50, width: 500, height: 1000 };
  assert.equal(normalizeAreaRect({ x: 150, y: 100 }, { x: 154, y: 104 }, bounds), null);
  const rect = normalizeAreaRect({ x: 400, y: 550 }, { x: 200, y: 150 }, bounds);
  assert.deepEqual(rect, { x: 0.2, y: 0.1, width: 0.4, height: 0.4 });
  const clamped = normalizeAreaRect({ x: 50, y: 10 }, { x: 700, y: 1200 }, bounds);
  assert.deepEqual(clamped, { x: 0, y: 0, width: 1, height: 1 });
});

test('hitTestPageAnnotation prefers smaller text annotation inside larger area box', () => {
  const area: Annotation = {
    ...baseAnnotation,
    id: 'a-area',
    style: 'area',
    rects: [{ x: 0.1, y: 0.1, width: 0.8, height: 0.6 }],
  };
  const bounds = { left: 0, top: 0, width: 1000, height: 1000 };
  assert.equal(hitTestPageAnnotation([area, baseAnnotation], 300, 320, bounds)?.id, 'a-1');
  assert.equal(hitTestPageAnnotation([area, baseAnnotation], 150, 150, bounds)?.id, 'a-area');
  assert.equal(hitTestPageAnnotation([area, baseAnnotation], 950, 950, bounds), null);
});

test('zoomByWheelDelta steps smoothly within 0.1..4 bounds', () => {
  assert.ok(zoomByWheelDelta(1, -100) > 1);
  assert.ok(zoomByWheelDelta(1, 100) < 1);
  assert.equal(zoomByWheelDelta(4, -100), 4);
  assert.equal(zoomByWheelDelta(0.1, 100), 0.1);
});

test('page jump history supports back, forward, branching, and 30-entry cap', () => {
  let history = createPageHistory(1);
  history = pushPageHistory(history, 1);
  assert.deepEqual(history, { entries: [1], index: 0 });
  history = pushPageHistory(history, 18);
  history = pushPageHistory(history, 5);
  const back1 = stepPageHistory(history, -1);
  assert.equal(back1.page, 18);
  const back2 = stepPageHistory(back1.state, -1);
  assert.equal(back2.page, 1);
  assert.equal(stepPageHistory(back2.state, -1).page, null);
  const fwd = stepPageHistory(back2.state, 1);
  assert.equal(fwd.page, 18);
  const branched = pushPageHistory(fwd.state, 9);
  assert.deepEqual(branched, { entries: [1, 18, 9], index: 2 });
  let capped = createPageHistory(1);
  for (let p = 2; p <= 40; p++) capped = pushPageHistory(capped, p);
  assert.equal(capped.entries.length, 30);
  assert.equal(capped.entries[0], 11);
  assert.equal(capped.entries.at(-1), 40);
});

test('resolveEffectiveAppTheme, formatQuickBibtex, and formatPaperMarkdownSummary produce clean scholarly outputs', () => {
  assert.equal(resolveEffectiveAppTheme('light', true), 'light');
  assert.equal(resolveEffectiveAppTheme('dark', false), 'dark');
  assert.equal(resolveEffectiveAppTheme('system', true), 'dark');
  assert.equal(resolveEffectiveAppTheme('system', false), 'light');

  const paper: Paper = {
    id: 'p-1',
    title: 'Local Paper',
    bibliographicTitle: 'Physics-Informed Fracturing Model',
    authors: 'Zhang Wei, Li Ming',
    year: 2026,
    venue: 'SPE Journal',
    doi: '10.2118/123456',
    tags: ['fracturing'],
    status: 'reading',
    starred: false,
    collectionId: null,
    filename: 'paper.pdf',
    sha256: 'a'.repeat(64),
    pageCount: 10,
    lastPage: 4,
    addedAt: '2026-11-23T00:00:00.000Z',
    updatedAt: '2026-11-23T00:00:00.000Z',
  };
  const bib = formatQuickBibtex(paper);
  assert.match(bib, /^@article\{zhangwei2026,/);
  assert.match(bib, /title = \{Physics-Informed Fracturing Model\}/);
  assert.match(bib, /doi = \{10\.2118\/123456\}/);

  const note: Note = { id: 'n-1', paperId: 'p-1', text: '重点关注第 4 页公式推导。', createdAt: '2026-11-23T00:30:00.000Z', updatedAt: '2026-11-23T01:00:00.000Z' };
  const md = formatPaperMarkdownSummary(paper, [baseAnnotation], [note]);
  assert.match(md, /# Physics-Informed Fracturing Model/);
  assert.match(md, /## 阅读批注（1 条）/);
  assert.match(md, /## 论文笔记（1 条）/);
  assert.match(md, /重点关注第 4 页公式推导/);
});
