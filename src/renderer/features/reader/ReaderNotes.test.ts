import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReaderNotes from './ReaderNotes';
import { createNoteDraft } from './note-draft';

const noop = () => {};
const props = { notes: [], draft: createNoteDraft(), busy: false, blocked: false, message: '', error: '', onText: noop, onSave: noop, onEdit: noop, onDelete: noop, onNew: noop, onCancel: noop };
test('notes panel exposes paper note labels, local persistence guidance and an empty save lock', () => {
  const html = renderToStaticMarkup(createElement(ReaderNotes, props));
  assert.match(html, /aria-label="论文笔记正文"/);
  assert.ok(html.includes('<button type="submit" disabled="">保存笔记</button>'));
  assert.match(html, /新建笔记/);
  assert.match(html, /笔记随论文保存在本地文献库/);
});
test('busy notes lock inputs and mutations, and render existing notes as plain escaped text', () => {
  const note = { id: 'n1', paperId: 'p1', text: '<script>研究问题</script>', createdAt: '2026-11-13T00:00:00Z', updatedAt: '2026-11-13T00:00:00Z' };
  const html = renderToStaticMarkup(createElement(ReaderNotes, { ...props, notes: [note], draft: { ...createNoteDraft(note), text: '修改' }, busy: true, blocked: true }));
  assert.match(html, /aria-label="论文笔记正文"[^>]*disabled=""/);
  assert.ok(html.includes('<button type="submit" disabled="">正在保存…</button>'));
  assert.match(html, /aria-label="编辑笔记：/);
  assert.match(html, /aria-label="删除笔记：/);
  assert.ok(html.includes('&lt;script&gt;研究问题&lt;/script&gt;'));
  assert.doesNotMatch(html, /<script>/);
});
