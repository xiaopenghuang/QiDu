import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentSuggestions, buildCyclingPlaceholders } from '../src/renderer/features/agent/agent-suggestions';
import type { Collection, Paper } from '../src/shared/contracts';

function makePaper(id: string, title: string, overrides: Partial<Paper> = {}): Paper {
  return {
    id,
    title,
    bibliographicTitle: title,
    authors: 'Alex Chen',
    year: 2025,
    venue: 'Nature',
    doi: '',
    tags: [],
    collectionId: null,
    starred: false,
    status: 'reading',
    filename: `${id}.pdf`,
    sha256: 'a'.repeat(64),
    addedAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-24T00:00:00.000Z',
    pageCount: 10,
    lastPage: 1,
    ...overrides,
  };
}

test('buildAgentSuggestions tailors prompts to collections and reading papers', () => {
  const collections: Collection[] = [{ id: 'col-1', name: 'Mamba' }];
  const papers: Paper[] = [
    makePaper('p1', 'Mamba: Linear-Time Sequence Modeling', { collectionId: 'col-1', updatedAt: '2026-11-25T01:00:00.000Z' }),
    makePaper('p2', 'Vision Mamba for Medical Imaging', { collectionId: 'col-1', updatedAt: '2026-11-24T01:00:00.000Z' }),
  ];

  const suggestions = buildAgentSuggestions(papers, collections, { kind: 'library' });
  assert.ok(suggestions.length >= 6);
  assert.ok(suggestions.some(item => item.label.includes('Mamba') && item.scope?.kind === 'collection'));
  assert.ok(suggestions.some(item => item.tag === '双篇对照'));

  const singlePaper = buildAgentSuggestions(papers, collections, { kind: 'paper', paperId: 'p1' });
  assert.ok(singlePaper[0].label.includes('Mamba'));
  assert.equal(singlePaper[0].skillId, 'deep-read');
});

test('buildCyclingPlaceholders references real library items and keeps fallback guidance', () => {
  const collections: Collection[] = [{ id: 'col-1', name: 'Mamba' }];
  const papers: Paper[] = [makePaper('p1', 'State Space Models Survey')];
  const placeholders = buildCyclingPlaceholders(papers, collections);
  assert.ok(placeholders.some(line => line.includes('Mamba')));
  assert.ok(placeholders.some(line => line.includes('State Space Models')));
  assert.ok(placeholders.some(line => line.includes('/')));
});
