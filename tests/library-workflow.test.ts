import test from 'node:test';
import assert from 'node:assert/strict';
import { contextSelection, decodePaperDrag, EMPTY_SELECTION, encodePaperDrag, isTextInteraction, nextMenuIndex, pruneSelection, selectPaper, visibleSelection } from '../src/renderer/features/library/library-selection';

const rows = ['paper-a', 'paper-b', 'paper-c', 'paper-d'];
test('normal click, Ctrl toggle, Shift range and Ctrl+Shift union use visible order', () => {
  let selection = selectPaper(EMPTY_SELECTION, rows, 'paper-b');
  assert.deepEqual(selection, { ids: ['paper-b'], anchor: 'paper-b' });
  selection = selectPaper(selection, rows, 'paper-d', { range: true });
  assert.deepEqual(selection.ids, rows.slice(1));
  assert.equal(selection.anchor, 'paper-b');
  selection = selectPaper(selection, rows, 'paper-a', { toggle: true });
  assert.deepEqual(selection.ids, rows);
  selection = selectPaper(selection, rows, 'paper-b', { toggle: true });
  assert.deepEqual(selection.ids, ['paper-a', 'paper-c', 'paper-d']);
  selection = selectPaper(selection, rows, 'paper-d', { range: true, toggle: true });
  assert.deepEqual(selection.ids, rows);
});
test('invisible selection cannot be batched even before effect pruning; focused detail is unrelated', () => {
  const selection = { ids: ['paper-a', 'paper-b', 'paper-c'], anchor: 'paper-b' };
  const visible = ['paper-c', 'paper-d'];
  assert.deepEqual(visibleSelection(selection.ids, visible), ['paper-c']);
  assert.deepEqual(pruneSelection(selection, visible), { ids: ['paper-c'], anchor: null });
  assert.deepEqual(selectPaper(selection, visible, 'paper-d', { range: true }).ids, ['paper-d']);
  assert.deepEqual(selectPaper(selection, visible, 'hidden-paper').ids, ['paper-c']);
  assert.deepEqual(visibleSelection([], rows), []);
});
test('right click preserves a selected group but selects an unselected row alone', () => {
  const selection = { ids: ['paper-a', 'paper-c'], anchor: 'paper-a' };
  assert.deepEqual(contextSelection(selection, rows, 'paper-c'), selection);
  assert.deepEqual(contextSelection(selection, rows, 'paper-b'), { ids: ['paper-b'], anchor: 'paper-b' });
});
test('Ctrl+A and Delete must not intercept text editing, selects or modal/menu interactions', () => {
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) assert.equal(isTextInteraction({ tagName }), true);
  assert.equal(isTextInteraction({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTextInteraction({ tagName: 'BUTTON', closest: () => ({ role: 'menu' }) }), true);
  assert.equal(isTextInteraction({ tagName: 'BUTTON', closest: () => null }), false);
  assert.equal(isTextInteraction({ tagName: 'INPUT', type: 'checkbox' }), false);
  assert.equal(isTextInteraction({ tagName: 'INPUT', type: 'radio' }), false);
  assert.equal(isTextInteraction({ tagName: 'INPUT', type: 'search' }), true);
  assert.equal(isTextInteraction(null), false);
});
test('drag payload contains unique IDs only and rejects paths, objects and unbounded data', () => {
  assert.equal(encodePaperDrag(['paper-a', 'paper-b', 'paper-a']), '["paper-a","paper-b"]');
  assert.deepEqual(decodePaperDrag(encodePaperDrag(rows)), rows);
  for (const text of ['not-json', '{}', '[]', '[123]', '[null]', '["../paper"]', '["I:/private.pdf"]', '[{"id":"paper-a"}]', JSON.stringify(Array(5001).fill('paper-a')), 'x'.repeat(520001)]) assert.deepEqual(decodePaperDrag(text), []);
  assert.deepEqual(decodePaperDrag('["paper-a","paper-a"]'), ['paper-a']);
});
test('menu arrows wrap and Home/End select bounds without disabled items', () => {
  assert.equal(nextMenuIndex(2, 'ArrowDown', 3), 0);
  assert.equal(nextMenuIndex(0, 'ArrowUp', 3), 2);
  assert.equal(nextMenuIndex(-1, 'ArrowDown', 3), 0);
  assert.equal(nextMenuIndex(1, 'Home', 3), 0);
  assert.equal(nextMenuIndex(0, 'End', 3), 2);
  assert.equal(nextMenuIndex(0, 'ArrowDown', 0), -1);
});
