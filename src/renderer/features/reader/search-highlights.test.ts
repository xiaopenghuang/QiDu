import test from 'node:test';
import assert from 'node:assert/strict';
import { measureSearchHighlights } from './search-highlights';

test('Range geometry maps split/empty TextLayer runs without touching browser selection or annotation data', () => {
  const previous = globalThis.Node;
  globalThis.Node = { TEXT_NODE: 3 } as unknown as typeof Node;
  const nodes = [{ nodeType: 3, textContent: 'read', left: 10 }, null, { nodeType: 3, textContent: 'ing', left: 50 }];
  const ranges: number[][] = [];
  const ownerDocument = { createRange() {
    let start = 0; let end = 0; let left = 0;
    return { setStart(node: { left: number }, offset: number) { start = offset; left = node.left; }, setEnd(_node: unknown, offset: number) { end = offset; }, getClientRects() {
      ranges.push([start, end]); return [{ left: left + start * 10, right: left + end * 10, top: 20, bottom: 30 }];
    } };
  } };
  const stage = { ownerDocument, getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; } } as unknown as HTMLElement;
  const layer = { textDivs: nodes.map(firstChild => ({ firstChild })) as unknown as HTMLElement[] };
  try {
    assert.deepEqual(measureSearchHighlights({ layer, items: [{ str: 'read' }, { str: '' }, { str: 'ing' }] }, [{ start: 2, end: 7 }], stage), [
      { match: 0, rect: { x: 0.3, y: 0.2, width: 0.2, height: 0.09999999999999998 } },
      { match: 0, rect: { x: 0.5, y: 0.2, width: 0.30000000000000004, height: 0.09999999999999998 } }
    ]);
    assert.deepEqual(ranges, [[2, 4], [0, 3]]);
    assert.deepEqual(measureSearchHighlights({ layer, items: [{ str: 'read' }, { str: '' }, { str: 'ing' }] }, [], stage), []);
    assert.equal(nodes[0]?.textContent, 'read'); assert.equal(nodes[2]?.textContent, 'ing');
  } finally { globalThis.Node = previous; }
});
