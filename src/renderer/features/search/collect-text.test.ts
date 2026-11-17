import test from 'node:test';
import assert from 'node:assert/strict';
import { collectPdfText, type PdfTextSource } from './collect-text';

test('explicit extraction retains every consecutive page including scanned and empty pages', async () => {
  const cleanups: number[] = []; const progress: number[] = [];
  const pdf: PdfTextSource = { numPages: 3, async getPage(page) {
    return { async getTextContent() { return { items: page === 1 ? [{ str: 'Qidu ' }, { str: 'research', hasEOL: true }, { str: 'reading' }, { type: 'endMarkedContent' }] : page === 2 ? [] : [{ str: '' }] }; }, cleanup() { cleanups.push(page); } };
  } };
  assert.deepEqual(await collectPdfText(pdf, { cleanupPages: true, onProgress: page => progress.push(page) }), [{ page: 1, text: 'Qidu research reading' }, { page: 2, text: '' }, { page: 3, text: '' }]);
  assert.deepEqual(cleanups, [1, 2, 3]); assert.deepEqual(progress, [1, 2, 3]);
});

test('reader collection never cleans up a shared rendering page', async () => {
  let cleaned = false;
  await collectPdfText({ numPages: 1, async getPage() { return { async getTextContent() { return { items: [{ str: 'text' }] }; }, cleanup() { cleaned = true; } }; } });
  assert.equal(cleaned, false);
});

test('extraction validates page count and rejects oversized per-page and aggregate text', async () => {
  const source: PdfTextSource = { numPages: 0, async getPage() { throw new Error('must not load'); } };
  for (const numPages of [0, -1, 1.5, 10001]) await assert.rejects(collectPdfText({ ...source, numPages }), /1 到 10,000 页/);
  let cleaned = 0;
  const pdf: PdfTextSource = { numPages: 1, async getPage() { return { async getTextContent() { return { items: [{ str: 'x'.repeat(1000001) }] }; }, cleanup() { cleaned++; } }; } };
  await assert.rejects(collectPdfText(pdf, { cleanupPages: true }), /单页文本/); assert.equal(cleaned, 1);
  const longPage = 'x'.repeat(1000000);
  const manyPages: PdfTextSource = { numPages: 33, async getPage() { return { async getTextContent() { return { items: [{ str: longPage }] }; }, cleanup() {} }; } };
  await assert.rejects(collectPdfText(manyPages, { cleanupPages: true }), /32,000,000/);
});

test('cancellation and content errors release extraction pages without publishing partial data', async () => {
  let cleaned = false; let cancelled = false;
  const pdf: PdfTextSource = { numPages: 2, async getPage() { return { async getTextContent() { cancelled = true; return { items: [{ str: 'text' }] }; }, cleanup() { cleaned = true; } }; } };
  await assert.rejects(collectPdfText(pdf, { cleanupPages: true, shouldCancel: () => cancelled }), /已取消/); assert.equal(cleaned, true);
  cleaned = false;
  await assert.rejects(collectPdfText({ numPages: 1, async getPage() { return { async getTextContent() { throw new Error('broken page'); }, cleanup() { cleaned = true; } }; } }, { cleanupPages: true }), /broken page/);
  assert.equal(cleaned, true);
});
