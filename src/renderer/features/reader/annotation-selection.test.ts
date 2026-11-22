import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Annotation, AnnotationBatchInput, AnnotationInput } from '../../../shared/contracts';
import { annotationBatchInput, annotationFragments, captureAnnotationSelection, annotationPageLabel, annotationSelectionError, retainedAnnotationRange, extendRetainedAnnotationRange, sameAnnotationSelection, saveAnnotationSelection, type TextSelection } from './annotation-selection';

const one: TextSelection = { page: 1, quote: 'End of first page', rects: [{ x: 0.1, y: 0.8, width: 0.7, height: 0.03 }] };
const two: TextSelection = { page: 2, quote: 'Start of second page', rects: [{ x: 0.1, y: 0.1, width: 0.6, height: 0.04 }] };
const cross: TextSelection = { ...one, pages: [one, two] };
const makeAnnotation = (input: AnnotationInput): Annotation => ({ ...input, id: 'annotation-' + input.page, sha256: 'hash', createdAt: '2026-01-01' });

test('single-page TextSelection and labels remain backward compatible; cross-page quote is per page', () => {
  assert.deepEqual(annotationFragments(one), [one]); assert.equal(annotationPageLabel(one), '第 1 页');
  assert.equal(annotationPageLabel(cross), '第 1–2 页（2 页）'); assert.equal(annotationSelectionError(cross, 2), '');
  const input = annotationBatchInput('paper', 'hash', cross, 'comment', 'green', '  why  ');
  assert.equal(input.sha256, 'hash'); assert.deepEqual(input.selections.map(item => [item.page, item.quote, item.comment]), [[1, one.quote, 'why'], [2, two.quote, 'why']]);
  input.selections[0].rects[0].x = 0.9; assert.equal(one.rects[0].x, 0.1, 'IPC payload snapshots do not mutate the selection');
  assert.equal(sameAnnotationSelection(cross, structuredClone(cross)), true); assert.equal(sameAnnotationSelection(one, two), false); assert.equal(sameAnnotationSelection(null, null), true);
});

test('legacy single-page addAnnotation is still used exactly once', async () => {
  let legacy = 0; let batch = 0;
  const saved = await saveAnnotationSelection({ addAnnotation: async input => { legacy++; return makeAnnotation(input); }, addAnnotationBatch: async () => { batch++; return []; } }, 'paper', 'hash', one, 'highlight', 'yellow', '', 2);
  assert.equal(legacy, 1); assert.equal(batch, 0); assert.equal(saved[0].page, 1);
});

test('cross-page create uses one atomic batch and zero single-page writes', async () => {
  let legacy = 0; const batches: AnnotationBatchInput[] = [];
  const saved = await saveAnnotationSelection({ addAnnotation: async input => { legacy++; return makeAnnotation(input); }, addAnnotationBatch: async input => { batches.push(input); return input.selections.map(fragment => makeAnnotation({ ...fragment, paperId: input.paperId })); } }, 'paper', 'hash', cross, 'comment', 'pink', 'draft', 2);
  assert.equal(legacy, 0); assert.equal(batches.length, 1); assert.equal(saved.length, 2);
  assert.deepEqual(batches[0].selections.map(item => item.rects), [one.rects, two.rects]);
});

test('batch rejection has no fallback, leaves selection and comment source untouched', async () => {
  const original = structuredClone(cross); let calls = 0; let legacy = 0;
  await assert.rejects(saveAnnotationSelection({ addAnnotation: async input => { legacy++; return makeAnnotation(input); }, addAnnotationBatch: async () => { calls++; throw new Error('sha256 mismatch / transaction rollback'); } }, 'paper', 'hash', cross, 'comment', 'blue', 'draft', 2), /sha256 mismatch/);
  assert.equal(calls, 1); assert.equal(legacy, 0); assert.deepEqual(cross, original);
});

test('limits are whole-batch limits: 20 pages, 500 rects per page, total quote 100000', () => {
  const pages = Array.from({ length: 20 }, (_, index) => ({ ...one, page: index + 1 }));
  assert.equal(annotationSelectionError({ ...one, pages }, 20), '');
  assert.match(annotationSelectionError({ ...one, pages: [...pages, { ...one, page: 21 }] }, 21), /20 页/);
  assert.equal(annotationSelectionError({ ...one, rects: Array.from({ length: 500 }, () => one.rects[0]) }, 1), '');
  assert.match(annotationSelectionError({ ...one, rects: Array.from({ length: 501 }, () => one.rects[0]) }, 1), /500/);
  assert.equal(annotationSelectionError({ ...one, pages: [{ ...one, quote: 'a'.repeat(50000) }, { ...two, quote: 'b'.repeat(50000) }] }, 2), '');
  assert.match(annotationSelectionError({ ...one, pages: [{ ...one, quote: 'a'.repeat(50001) }, { ...two, quote: 'b'.repeat(50000) }] }, 2), /100,000/);
  assert.match(annotationSelectionError({ ...one, pages: [one, one] }, 2), /重复/);
  assert.match(annotationSelectionError({ ...one, page: 3 }, 2), /页码/);
  assert.match(annotationSelectionError({ ...one, rects: [{ x: -0.1, y: 0, width: 0.2, height: 0.1 }] }, 1), /坐标/);
  assert.match(annotationSelectionError({ ...one, rects: [{ x: 0.9, y: 0, width: 0.2, height: 0.1 }] }, 1), /坐标/);
  assert.match(annotationSelectionError({ ...one, rects: [{ x: 0, y: 0, width: Number.NaN, height: 0.1 }] }, 1), /坐标/);
});

test('invalid selection and empty comments reject before either IPC', async () => {
  const api = { addAnnotation: async () => { throw new Error('must not call legacy'); }, addAnnotationBatch: async () => { throw new Error('must not call batch'); } };
  await assert.rejects(saveAnnotationSelection(api, 'paper', 'hash', { ...one, page: 0 }, 'highlight', 'yellow', '', 2), /页码/);
  await assert.rejects(saveAnnotationSelection(api, 'paper', 'hash', cross, 'comment', 'yellow', '  ', 2), /填写评论/);
});

test('retained gesture text range is bounded to 20, preserves origin and direction', () => {
  assert.deepEqual(retainedAnnotationRange(10, { first: 10, last: 14 }), { first: 10, last: 14 });
  assert.deepEqual(retainedAnnotationRange(20, { first: 1, last: 12 }), { first: 1, last: 20 });
  assert.deepEqual(retainedAnnotationRange(20, { first: 1, last: 39 }), { first: 1, last: 20 });
  assert.deepEqual(retainedAnnotationRange(1, { first: 25, last: 30 }), { first: 1, last: 20 });
  assert.deepEqual(retainedAnnotationRange(40, { first: 1, last: 8 }), { first: 21, last: 40 });
});

test('scrolling back preserves selected endpoint text, retention remains bounded for bidirectional cap crossings', () => {
  const forward = extendRetainedAnnotationRange(1, { first: 2, last: 4 }, null);
  assert.deepEqual(extendRetainedAnnotationRange(1, { first: 1, last: 2 }, forward), { first: 1, last: 4 });
  const backward = extendRetainedAnnotationRange(8, { first: 4, last: 5 }, null);
  assert.deepEqual(extendRetainedAnnotationRange(8, { first: 7, last: 9 }, backward), { first: 4, last: 9 });
  const capped = extendRetainedAnnotationRange(20, { first: 21, last: 39 }, { first: 1, last: 20 });
  assert.deepEqual(capped, { first: 20, last: 39 }); assert.equal(capped.last - capped.first + 1, 20);
});

// A structural DOM-Range fixture, not a browser substitute: native drag/Shift rendering is verified by desktop acceptance.
class RangeText {
  readonly nodeType = 3; parentElement!: RangeElement;
  constructor(readonly textContent: string, readonly start: number, readonly x: number, readonly y: number) {}
  get end() { return this.start + this.textContent.length; }
}
class RangeElement {
  readonly nodeType = 1; parentElement: RangeElement | null = null; childNodes: (RangeElement | RangeText)[] = [];
  dataset: { annotationPage?: string; annotationTextState?: string } = {};
  ownerDocument!: { createRange(): RangeFixture; createTreeWalker(layer: RangeElement): { currentNode: RangeText | null; nextNode(): boolean } };
  constructor(readonly kind: 'root' | 'stage' | 'layer', readonly bounds = { left: 0, top: 0, width: 100, height: 100 }) {}
  add(child: RangeElement | RangeText) { child.parentElement = this; this.childNodes.push(child); return child; }
  contains(node: RangeElement | RangeText): boolean { return node === this || this.childNodes.some(child => child === node || child instanceof RangeElement && child.contains(node)); }
  closest(selector: string): RangeElement | null { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  matches(selector: string) { return selector === '[data-annotation-page]' ? this.kind === 'stage' : this.kind === 'layer'; }
  querySelectorAll(selector: string): RangeElement[] { return this.childNodes.flatMap(child => child instanceof RangeElement ? [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)] : []); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  getBoundingClientRect() { return this.bounds; }
}
function leafTexts(node: RangeElement | RangeText): RangeText[] { return node instanceof RangeText ? [node] : node.childNodes.flatMap(leafTexts); }
function boundary(node: RangeElement | RangeText, offset: number): number {
  if (node instanceof RangeText) return node.start + offset;
  const child = node.childNodes[offset];
  if (child) return leafTexts(child)[0]?.start ?? 0;
  return leafTexts(node).at(-1)?.end ?? 0;
}
class RangeFixture {
  constructor(public startContainer: RangeElement | RangeText, public startOffset: number, public endContainer: RangeElement | RangeText, public endOffset: number) {}
  get start() { return boundary(this.startContainer, this.startOffset); } get end() { return boundary(this.endContainer, this.endOffset); }
  get collapsed() { return this.start >= this.end; }
  cloneRange() { return new RangeFixture(this.startContainer, this.startOffset, this.endContainer, this.endOffset); }
  setStart(node: RangeElement | RangeText, offset: number) { this.startContainer = node; this.startOffset = offset; }
  setEnd(node: RangeElement | RangeText, offset: number) { this.endContainer = node; this.endOffset = offset; }
  selectNodeContents(node: RangeElement | RangeText) { this.setStart(node, 0); this.setEnd(node, node instanceof RangeText ? node.textContent.length : node.childNodes.length); }
  intersectsNode(node: RangeElement | RangeText) { const texts = leafTexts(node); return this.end > (texts[0]?.start ?? Infinity) && this.start < (texts.at(-1)?.end ?? -Infinity); }
  compareBoundaryPoints(how: number, other: RangeFixture) { return how === 0 ? this.start - other.start : this.end - other.end; }
  toString() {
    const nodes = this.startContainer instanceof RangeText ? [this.startContainer] : leafTexts(this.startContainer);
    return nodes.map(node => node.textContent.slice(Math.max(0, this.start - node.start), Math.min(node.textContent.length, this.end - node.start))).join('');
  }
  getClientRects() {
    const node = this.startContainer instanceof RangeText ? this.startContainer : leafTexts(this.startContainer)[0];
    if (!node || this.collapsed) return [];
    const left = node.x + Math.max(0, this.start - node.start) * 2;
    return [{ left, top: node.y, right: left + (this.end - this.start) * 2, bottom: node.y + 4 }];
  }
}
function rangeFixture(pages: { page: number; text: string[]; state?: string }[]) {
  const root = new RangeElement('root'); const stages: RangeElement[] = []; const nodes: RangeText[][] = []; let position = 0;
  const doc = { createRange: () => new RangeFixture(root, 0, root, 0), createTreeWalker: (layer: RangeElement) => {
    const texts = leafTexts(layer); let index = -1; return { currentNode: null as RangeText | null, nextNode() { this.currentNode = texts[++index] ?? null; return this.currentNode !== null; } };
  } };
  root.ownerDocument = doc;
  for (const input of pages) {
    const stage = new RangeElement('stage', { left: 0, top: (input.page - 1) * 200, width: 100, height: 100 }); stage.dataset = { annotationPage: String(input.page), annotationTextState: input.state ?? 'ready' }; stage.ownerDocument = doc; root.add(stage); stages.push(stage);
    const layer = new RangeElement('layer'); stage.add(layer); layer.ownerDocument = doc;
    nodes.push(input.text.map((text, index) => { const node = new RangeText(text, position, 10, stage.bounds.top + 10 + index * 10); layer.add(node); position += text.length; return node; })); position += 20;
  }
  const select = (range: RangeFixture, reverse = false) => ({ rangeCount: 1, isCollapsed: range.collapsed, anchorNode: reverse ? range.endContainer : range.startContainer, focusNode: reverse ? range.startContainer : range.endContainer, getRangeAt: () => range, toString: () => { throw new Error('Do not use the whole native selection quote'); } }) as unknown as Selection;
  return { root: root as unknown as HTMLElement, stages, nodes, select };
}

test('native per-TextLayer slices preserve each page quote and its independent normalized geometry, forward and reverse', () => {
  const fixture = rangeFixture([{ page: 1, text: ['ignore', 'first tail'] }, { page: 2, text: ['second head', 'ignore'] }]);
  const range = new RangeFixture(fixture.nodes[0][1], 6, fixture.nodes[1][0], 6);
  for (const reverse of [false, true]) {
    const captured = captureAnnotationSelection(fixture.root, fixture.select(range, reverse)); assert.equal(captured.error, ''); assert.ok(captured.selection);
    const fragments = annotationFragments(captured.selection); assert.deepEqual(fragments.map(item => [item.page, item.quote]), [[1, 'tail'], [2, 'second']]);
    assert.equal(fragments[0].rects.length, 1); assert.equal(fragments[1].rects.length, 1);
    assert.equal(fragments[0].rects[0].x, 0.22); assert.equal(fragments[0].rects[0].y, 0.2);
    assert.equal(fragments[1].rects[0].x, 0.1); assert.equal(fragments[1].rects[0].y, 0.1); assert.notEqual(fragments[0].rects[0].width, fragments[1].rects[0].width);
  }
});

test('DOM parent-offset boundary does not include preceding or following text siblings', () => {
  const fixture = rangeFixture([{ page: 1, text: ['before', 'selected', 'after'] }]); const layer = fixture.nodes[0][0].parentElement;
  const range = new RangeFixture(layer, 1, layer, 2); const captured = captureAnnotationSelection(fixture.root, fixture.select(range));
  assert.equal(captured.error, ''); assert.equal(captured.selection?.quote, 'selected'); assert.equal(captured.selection?.rects.length, 1);
});

test('missing/unready intervening page rejects the entire capture; empty scanned page is not invented', () => {
  const fixture = rangeFixture([{ page: 1, text: ['first'] }, { page: 2, text: ['middle'], state: 'loading' }, { page: 3, text: ['last'] }]);
  const range = new RangeFixture(fixture.nodes[0][0], 0, fixture.nodes[2][0], 4); const native = fixture.select(range);
  assert.match(captureAnnotationSelection(fixture.root, native).error, /第 2 页文本尚未就绪/); assert.equal(captureAnnotationSelection(fixture.root, native).selection, null);
  fixture.stages[1].dataset.annotationTextState = 'empty'; const captured = captureAnnotationSelection(fixture.root, native);
  assert.equal(captured.error, ''); assert.ok(captured.selection); assert.deepEqual(annotationFragments(captured.selection).map(item => [item.page, item.quote]), [[1, 'first'], [3, 'last']]);
  fixture.stages[1].dataset.annotationPage = '4'; assert.match(captureAnnotationSelection(fixture.root, native).error, /第 2 页文本尚未就绪/);
});

test('capture rejects mixed UI endpoints and multi-range selection, ignores collapsed selection', () => {
  const fixture = rangeFixture([{ page: 1, text: ['text'] }]); const range = new RangeFixture(fixture.nodes[0][0], 0, fixture.nodes[0][0], 4);
  const native = fixture.select(range);
  assert.match(captureAnnotationSelection(fixture.root, { ...native, focusNode: null } as unknown as Selection).error, /起点和终点/);
  assert.match(captureAnnotationSelection(fixture.root, { ...native, rangeCount: 2 } as unknown as Selection).error, /一个连续选区/);
  assert.deepEqual(captureAnnotationSelection(fixture.root, { ...native, isCollapsed: true } as unknown as Selection), { selection: null, error: '' });
});

