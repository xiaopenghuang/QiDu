import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchPersonalKnowledgeBase, tokenizeKnowledgeQuery } from '../src/main/agent/knowledge';
import { ResearchAgentService } from '../src/main/agent/harness';
import type { AgentLibraryPort } from '../src/main/agent/tools';
import { SCI_WRITING_STYLE_PRESETS } from '../src/shared/agent';
import type { AgentMatrixData, AgentMemoryEntry, AgentStreamEvent, LibrarySnapshot, Paper } from '../src/shared/contracts';

function makePaper(id: string, title: string, collectionId: string | null = 'col-1'): Paper {
  return {
    id,
    title,
    bibliographicTitle: title,
    authors: 'Zhang Wei, Li Ming',
    year: 2025,
    venue: 'SPE Journal',
    doi: `10.2118/${id}`,
    tags: ['fracturing'],
    collectionId,
    starred: false,
    status: 'reading',
    filename: `${id}.pdf`,
    sha256: 'c'.repeat(64),
    addedAt: '2026-11-25T00:00:00.000Z',
    updatedAt: '2026-11-25T00:00:00.000Z',
    pageCount: 12,
    lastPage: 1,
  };
}

test('searchPersonalKnowledgeBase queries across annotations, notes, matrix, and memories with color & scope filters', () => {
  const p1 = makePaper('p-1', 'ECformer Cross-Dimensional Forecasting', 'col-1');
  const p2 = makePaper('p-2', 'LSTM Sandout Detection', 'col-2');
  const snapshot: LibrarySnapshot = {
    papers: [p1, p2],
    collections: [{ id: 'col-1', name: '时序压力预测' }, { id: 'col-2', name: '砂堵预警' }],
    annotations: [
      {
        id: 'a-1', paperId: 'p-1', sha256: p1.sha256, page: 9, kind: 'comment', color: 'pink',
        quote: 'Cross-well distribution shift degrades 120s forecast accuracy.',
        comment: '核心局限：跨井区迁移泛化能力不足',
        rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.03 }],
        createdAt: '2026-11-26T08:00:00.000Z',
      },
      {
        id: 'a-2', paperId: 'p-2', sha256: p2.sha256, page: 4, kind: 'highlight', color: 'green',
        quote: 'F1-score reaches 0.91 across 12 fracturing stages.',
        comment: '',
        rects: [{ x: 0.1, y: 0.3, width: 0.5, height: 0.03 }],
        createdAt: '2026-11-26T09:00:00.000Z',
      },
    ],
    notes: [
      { id: 'n-1', paperId: 'p-1', text: 'ECformer 优点在于跨变量 MLP 替代自注意力，降低计算开销。', createdAt: '2026-11-26T07:00:00.000Z', updatedAt: '2026-11-26T07:30:00.000Z' },
    ],
    topicNotes: [
      { id: 'tn-1', collectionId: 'col-1', title: '压裂预测综述草稿', text: '现有模型在多井迁移上存在明显分布漂移问题。', createdAt: '2026-11-26T07:00:00.000Z', updatedAt: '2026-11-26T08:30:00.000Z' },
    ],
    trash: [],
    textIndexes: [],
  };
  const matrices: AgentMatrixData[] = [{
    scopeKey: 'collection:col-1',
    columns: [{ id: 'method', label: '核心方法', promptHint: '' }, { id: 'limitations', label: '局限与启发', promptHint: '' }],
    cells: [{
      paperId: 'p-1', columnId: 'limitations',
      value: '跨井区分布偏移导致 120s 预测退化',
      pages: [9], source: 'agent', updatedAt: '2026-11-26T08:15:00.000Z',
    }],
  }];
  const memories: AgentMemoryEntry[] = [{
    id: 'm-1', category: 'finding', title: '跨井迁移瓶颈',
    content: '多篇压裂论文均证实跨井分布偏移是上线部署最大难题。',
    pinned: true, source: 'user', createdAt: '2026-11-26T06:00:00.000Z', updatedAt: '2026-11-26T06:00:00.000Z',
  }];

  assert.ok(tokenizeKnowledgeQuery('跨井迁移 分布偏移').includes('跨井'));

  // 1. Unified semantic query across all 4 sources
  const unified = searchPersonalKnowledgeBase({ query: '跨井 分布偏移' }, { snapshot, memories, matrices });
  assert.equal(unified.countsBySource.annotations, 1);
  assert.equal(unified.countsBySource.matrix, 1);
  assert.equal(unified.countsBySource.memories, 1);
  assert.ok(unified.hits.some(h => h.citation === '[paper:p-1|p.9]'));

  // 2. Empty query + pink color filter aggregates all limitations highlights
  const pinkOnly = searchPersonalKnowledgeBase({ sources: ['annotations'], color: 'pink' }, { snapshot, memories, matrices });
  assert.equal(pinkOnly.totalMatched, 1);
  assert.equal(pinkOnly.hits[0].color, 'pink');
  assert.equal(pinkOnly.hits[0].paperId, 'p-1');

  // 3. Collection scoping excludes p-2
  const col1 = searchPersonalKnowledgeBase({ collectionId: 'col-1' }, { snapshot, memories, matrices });
  assert.ok(col1.hits.every(h => h.paperId !== 'p-2'));
});

test('ResearchAgentService updates comparison matrix with undo, queries unified knowledge base, and prioritizes SCI style cards', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-kb-e2e-'));
  const p1 = makePaper('paper-1', 'ECformer Pressure Forecasting', 'col-1');
  const library: AgentLibraryPort = {
    snapshot(): LibrarySnapshot {
      return {
        papers: [p1],
        collections: [{ id: 'col-1', name: '压裂预测' }],
        annotations: [{
          id: 'ann-1', paperId: 'paper-1', sha256: p1.sha256, page: 4, kind: 'comment', color: 'blue',
          quote: 'Dual MLP blocks capture temporal and cross-variable dependencies.',
          comment: '双 MLP 替代自注意力降低复杂度',
          rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.03 }],
          createdAt: '2026-11-26T08:00:00.000Z',
        }],
        notes: [],
        topicNotes: [],
        trash: [],
        textIndexes: [],
      };
    },
    searchFullText: () => [],
    getIndexedPages: () => [{ page: 4, text: 'Dual MLP blocks capture temporal and cross-variable dependencies.' }],
    readPdf: () => new Uint8Array(),
    saveNote: (paperId) => ({ id: 'n-1', paperId }),
    saveTopicNote: (collectionId) => ({ id: 'tn-1', collectionId }),
    updatePaper: () => undefined,
  };

  let callCount = 0;
  const seenPrompts: string[] = [];
  let onDone: ((event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;
  const service = new ResearchAgentService(dir, {
    library,
    getAiCredentials: async () => ({ baseUrl: 'https://relay.example.com/v1', model: 'gpt-5', apiKey: 'sk-kb' }),
    vault: {
      available: async () => true,
      encrypt: async v => Buffer.from('enc:' + v, 'utf8'),
      decrypt: async b => Buffer.from(b).toString('utf8').replace(/^enc:/, ''),
    },
    emit: event => {
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async (_url, init) => {
      callCount++;
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: string }> };
      seenPrompts.push(body.messages?.find(m => m.role === 'system')?.content ?? '');
      if (callCount === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'tc-mat',
                type: 'function',
                function: {
                  name: 'update_comparison_matrix',
                  arguments: JSON.stringify({
                    paperId: 'paper-1',
                    entries: [{ column: '核心方法', value: '双 MLP 跨时间/跨变量建模 [p.4]', pages: [4] }],
                  }),
                },
              }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (callCount === 2) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'tc-kb',
                type: 'function',
                function: {
                  name: 'search_knowledge_base',
                  arguments: JSON.stringify({ query: 'MLP', collectionId: 'col-1' }),
                },
              }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '已沉淀核心方法至对比矩阵，并结合知识库批注与 SCI 风格卡完成润色 [paper:paper-1|p.4]。' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  try {
    // Enable Engineering SCI Writing Style Card preset
    const preset = SCI_WRITING_STYLE_PRESETS[0];
    service.saveMemory({ category: preset.category, title: preset.title, content: preset.content, pinned: true }, 'user');
    await service.updateSettings({ writePolicy: 'workspace_auto' });

    const doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({
      scope: { kind: 'collection', collectionId: 'col-1' },
      skillId: 'sci-polish',
      message: '把 paper-1 的方法沉淀到对比矩阵，再查知识库帮我润色',
    });
    const finished = await doneP;

    // 1. Style card injected into system prompt
    assert.match(seenPrompts[0], /SCI 写作风格卡/);
    // 2. Matrix cell persisted cleanly into collection:col-1
    const mat = service.getMatrix('collection:col-1');
    const methodCell = mat.cells.find(c => c.paperId === 'paper-1' && c.columnId === 'method');
    assert.ok(methodCell);
    assert.match(methodCell!.value, /双 MLP/);
    assert.deepEqual(methodCell!.pages, [4]);

    // 3. search_knowledge_base found both annotation and newly written matrix cell
    const kbStep = finished.message.toolCalls?.[1];
    assert.equal(kbStep?.status, 'done');
    assert.match(kbStep?.resultSummary ?? '', /批注 1/);
    assert.match(kbStep?.resultSummary ?? '', /矩阵 1/);

    // 4. Undo matrix write restores empty cell cleanly
    const matStep = finished.message.toolCalls?.[0];
    assert.ok(matStep?.undoId);
    const undone = service.undoWrite(matStep!.undoId!);
    assert.equal(undone.mutatedLibrary, true);
    const matAfterUndo = service.getMatrix('collection:col-1');
    assert.equal(matAfterUndo.cells.find(c => c.paperId === 'paper-1' && c.columnId === 'method'), undefined);
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
