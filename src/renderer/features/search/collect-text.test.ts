import test from 'node:test';
import assert from 'node:assert/strict';
import { collectPdfText, MAX_PAGE_TEXT_ITEMS, MAX_PAGE_TEXT_CHUNKS, type PdfTextSource, type PdfTextChunk } from './collect-text';
import { assemblePdfText, MAX_DOCUMENT_TEXT, MAX_PAGE_TEXT, type PdfTextItem } from './matching';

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

interface StreamFixture {
  pdf: PdfTextSource;
  stream: ReadableStream<PdfTextChunk>;
  pulls(): number;
  cancels(): number;
  cleanups(): number;
  fallbackCalls(): number;
}
function streamed(chunks: readonly PdfTextChunk[], onPull?: (index: number) => void, rejectCancel = false): StreamFixture {
  let pulls = 0; let cancels = 0; let cleanups = 0; let fallbackCalls = 0;
  const stream = new ReadableStream<PdfTextChunk>({
    pull(controller) {
      const index = pulls++; onPull?.(index);
      if (index < chunks.length) controller.enqueue(chunks[index]); else controller.close();
    },
    cancel() { cancels++; if (rejectCancel) throw new Error('cancel rejected'); },
  }, { highWaterMark: 0 });
  return { stream, pulls: () => pulls, cancels: () => cancels, cleanups: () => cleanups, fallbackCalls: () => fallbackCalls,
    pdf: { numPages: 1, async getPage() { return {
      streamTextContent() { return stream; },
      async getTextContent() { fallbackCalls++; throw new Error('must use production stream'); },
      cleanup() { cleanups++; },
    }; } },
  };
}

test('production stream preserves every chunk split with CJK EOL marked content and empty text items', async () => {
  const items: PdfTextChunk['items'] = [
    { str: 'Qidu', hasEOL: true }, { type: 'endMarkedContent' }, { str: 'reading' },
    { str: '科研', hasEOL: true }, { type: 'beginMarkedContent' }, { str: '阅读' },
    { str: '𠮷', hasEOL: true }, { str: '科研' }, { str: 'line', hasEOL: true },
    { str: '' }, { str: 'next' }, { str: ' spaced', hasEOL: true }, { str: ' word' },
  ];
  const expected = assemblePdfText(items.filter((item): item is PdfTextItem => 'str' in item)).text;
  for (let split = 0; split <= items.length; split++) {
    const fixture = streamed([{ items: items.slice(0, split) }, { items: [] }, { items: items.slice(split) }]);
    assert.deepEqual(await collectPdfText(fixture.pdf, { cleanupPages: true }), [{ page: 1, text: expected }]);
    assert.equal(fixture.fallbackCalls(), 0); assert.equal(fixture.cancels(), 0); assert.equal(fixture.cleanups(), 1); assert.equal(fixture.stream.locked, false);
  }
  const perItem = streamed(items.flatMap(item => [{ items: [item] }, { items: [] }]));
  assert.deepEqual(await collectPdfText(perItem.pdf), [{ page: 1, text: expected }]); assert.equal(perItem.cleanups(), 0);
});

test('streaming page budget cancels before later chunks and never publishes the failing page', async () => {
  const fixture = streamed([{ items: [{ str: 'x'.repeat(MAX_PAGE_TEXT) }] }, { items: [{ str: 'y' }] }, { items: [{ str: 'must not read' }] }]);
  const progress: number[] = [];
  await assert.rejects(collectPdfText(fixture.pdf, { cleanupPages: true, onProgress: page => progress.push(page) }), /单页文本/);
  assert.equal(fixture.pulls(), 2); assert.equal(fixture.cancels(), 1); assert.equal(fixture.cleanups(), 1); assert.equal(fixture.stream.locked, false); assert.deepEqual(progress, []);
  const eol = streamed([{ items: [{ str: 'x'.repeat(MAX_PAGE_TEXT), hasEOL: true }] }, { items: [{ str: 'next' }] }]);
  await assert.rejects(collectPdfText(eol.pdf), /单页文本/); assert.equal(eol.cancels(), 1); assert.equal(eol.stream.locked, false);
});

test('streaming document budget cancels the first offending chunk without returning partial pages', async () => {
  const progress: number[] = []; const fixtures: StreamFixture[] = [];
  const count = MAX_DOCUMENT_TEXT / MAX_PAGE_TEXT + 1;
  const fullPage = 'x'.repeat(MAX_PAGE_TEXT);
  const pdf: PdfTextSource = { numPages: count, async getPage(page) {
    // Valid pages contain exactly the full-page chunk and EOF.
    const normal = page < count ? streamed([{ items: [{ str: fullPage }] }]) : streamed([{ items: [{ str: 'overflow' }] }, { items: [{ str: 'must not read' }] }]);
    fixtures.push(normal); return normal.pdf.getPage(1);
  } };
  await assert.rejects(collectPdfText(pdf, { cleanupPages: true, onProgress: page => progress.push(page) }), /32,000,000/);
  assert.equal(progress.length, count - 1); assert.equal(fixtures.at(-1)?.pulls(), 1); assert.equal(fixtures.at(-1)?.cancels(), 1);
  assert.equal(fixtures.every(fixture => !fixture.stream.locked && fixture.cleanups() === 1), true);
});

test('empty and marked text items have a separate finite cap in production and compatibility fixtures', async () => {
  for (const item of [{ str: '' }, { type: 'endMarkedContent' }]) {
    const fixture = streamed([{ items: Array.from({ length: MAX_PAGE_TEXT_ITEMS + 1 }, () => item) }, { items: [{ str: 'later' }] }]);
    await assert.rejects(collectPdfText(fixture.pdf, { cleanupPages: true }), /100,000 项/);
    assert.equal(fixture.pulls(), 1); assert.equal(fixture.cancels(), 1); assert.equal(fixture.stream.locked, false); assert.equal(fixture.cleanups(), 1);
  }
  const compatibility: PdfTextSource = { numPages: 1, async getPage() { return { async getTextContent() { return { items: Array.from({ length: MAX_PAGE_TEXT_ITEMS + 1 }, () => ({ str: '' })) }; }, cleanup() {} }; } };
  await assert.rejects(collectPdfText(compatibility), /100,000 项/);
});

test('empty streams cannot bypass budgets by producing infinitely many zero-item chunks', async () => {
  const fixture = streamed(Array.from({ length: MAX_PAGE_TEXT_CHUNKS + 1 }, () => ({ items: [] })));
  await assert.rejects(collectPdfText(fixture.pdf), /10,000 块/);
  assert.equal(fixture.pulls(), MAX_PAGE_TEXT_CHUNKS + 1); assert.equal(fixture.cancels(), 1); assert.equal(fixture.stream.locked, false);
});

test('cancellation after a chunk aborts once and releases the reader without a partial result', async () => {
  let cancelled = false;
  const fixture = streamed([{ items: [{ str: 'first' }] }, { items: [{ str: 'second' }] }], index => { if (index === 1) cancelled = true; }, true);
  const progress: number[] = [];
  await assert.rejects(collectPdfText(fixture.pdf, { shouldCancel: () => cancelled, cleanupPages: true, onProgress: page => progress.push(page) }), /已取消/);
  assert.equal(fixture.cancels(), 1); assert.equal(fixture.cleanups(), 1); assert.equal(fixture.stream.locked, false); assert.deepEqual(progress, []);
});

test('pending read cancellation does not wait for another PDF chunk', { timeout: 1000 }, async () => {
  let cancelled = false; let cancels = 0; let cleanups = 0;
  const stream = new ReadableStream<PdfTextChunk>({ pull() {}, cancel() { cancels++; } }, { highWaterMark: 0 });
  const pdf: PdfTextSource = { numPages: 1, async getPage() { return { streamTextContent() { return stream; }, async getTextContent() { throw new Error('must not fall back'); }, cleanup() { cleanups++; } }; } };
  const timer = setTimeout(() => { cancelled = true; }, 20);
  try { await assert.rejects(collectPdfText(pdf, { shouldCancel: () => cancelled, cleanupPages: true }), /已取消/); }
  finally { clearTimeout(timer); }
  assert.equal(cancels, 1); assert.equal(cleanups, 1); assert.equal(stream.locked, false);
});

test('stream rejection releases locks and preserves cleanup policy without falling back', async () => {
  let cancelCalls = 0; let cleanups = 0; let fallback = 0;
  const stream = new ReadableStream<PdfTextChunk>({ pull(controller) { controller.error(new Error('broken stream')); }, cancel() { cancelCalls++; } }, { highWaterMark: 0 });
  const pdf: PdfTextSource = { numPages: 1, async getPage() { return { streamTextContent() { return stream; }, async getTextContent() { fallback++; return { items: [{ str: 'wrong fallback' }] }; }, cleanup() { cleanups++; } }; } };
  await assert.rejects(collectPdfText(pdf, { cleanupPages: true }), /broken stream/);
  assert.equal(fallback, 0); assert.equal(cleanups, 1); assert.equal(stream.locked, false);
  // Native ReadableStream.cancel rejects an already errored stream before calling its source.
  assert.equal(cancelCalls, 0);
});

test('streamed scanned pages and exact item-limit pages remain complete empty text pages', async () => {
  const scanned = streamed([{ items: [] }, { items: [{ type: 'endMarkedContent' }] }, { items: [{ str: '' }] }]);
  assert.deepEqual(await collectPdfText(scanned.pdf), [{ page: 1, text: '' }]);
  assert.equal(scanned.cancels(), 0); assert.equal(scanned.stream.locked, false);
  const limit = streamed([{ items: Array.from({ length: MAX_PAGE_TEXT_ITEMS }, () => ({ str: '' })) }]);
  assert.deepEqual(await collectPdfText(limit.pdf), [{ page: 1, text: '' }]);
  assert.equal(limit.cancels(), 0); assert.equal(limit.stream.locked, false);
});
