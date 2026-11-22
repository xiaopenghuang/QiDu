import assert from 'node:assert/strict';
import test from 'node:test';
import type { Annotation } from '../../../shared/contracts';
import { formatNoteExcerpt, formatSelectionCitation, hitTestPageAnnotation, nextRotation, normalizeAreaRect } from './reader-preferences';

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
