import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { estimateAgentTokens, extractAgentCitations, type AgentStreamEvent } from '../src/shared/agent';
import { ResearchAgentService } from '../src/main/agent/harness';
import type { AgentLibraryPort } from '../src/main/agent/tools';
import type { LibrarySnapshot, Paper } from '../src/shared/contracts';

function makePaper(id: string, title: string, pageCount = 8): Paper {
  return {
    id,
    title,
    bibliographicTitle: title,
    authors: 'Zhang Wei, Li Ming',
    year: 2026,
    venue: 'SPE Journal',
    doi: '10.2118/test',
    tags: ['fracturing'],
    collectionId: 'col-1',
    starred: false,
    status: 'reading',
    filename: `${id}.pdf`,
    sha256: 'a'.repeat(64),
    addedAt: '2026-11-24T00:00:00.000Z',
    updatedAt: '2026-11-24T00:00:00.000Z',
    pageCount,
    lastPage: 1,
  };
}

function makeFakeLibrary(): {
  port: AgentLibraryPort;
  savedNotes: Array<{ paperId: string; text: string }>;
  savedTopicNotes: Array<{ collectionId: string; title: string; text: string }>;
  patchedPapers: Array<{ paperId: string; patch: Record<string, unknown> }>;
} {
  const p1 = makePaper('paper-1', 'Physics-Informed Fracturing Pressure Model', 6);
  const p2 = makePaper('paper-2', 'Shale Gas Sandout Early Warning', 10);
  const savedNotes: Array<{ paperId: string; text: string }> = [];
  const savedTopicNotes: Array<{ collectionId: string; title: string; text: string }> = [];
  const patchedPapers: Array<{ paperId: string; patch: Record<string, unknown> }> = [];

  const port: AgentLibraryPort = {
    snapshot(): LibrarySnapshot {
      return {
        papers: [p1, p2],
        collections: [{ id: 'col-1', name: '页岩气压裂' }],
        notes: [{ id: 'n-1', paperId: 'paper-1', text: '已有笔记：关注第 2 页守恒方程', createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z' }],
        annotations: [{
          id: 'a-1', paperId: 'paper-1', sha256: p1.sha256, page: 2, kind: 'comment',
          quote: 'RMSE drops by 18%', comment: '核心指标', color: 'yellow',
          rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }], createdAt: '2026-11-24T00:00:00.000Z',
        }],
        topicNotes: [],
        trash: [],
        textIndexes: [{ paperId: 'paper-1', sha256: p1.sha256, pages: 6, indexedAt: '2026-11-24T00:00:00.000Z' }],
      };
    },
    searchFullText(query) {
      if (query.toLowerCase().includes('rmse')) {
        return [{ paperId: 'paper-1', page: 2, snippet: 'Our PINN model achieves RMSE drops by 18% over baseline.' }];
      }
      return [];
    },
    getIndexedPages(paperId, startPage, endPage) {
      if (paperId !== 'paper-1') return [];
      const pages = [];
      for (let p = startPage; p <= Math.min(endPage, 6); p++) {
        pages.push({ page: p, text: `Indexed page ${p} content of paper-1: RMSE drops by 18%.` });
      }
      return pages;
    },
    readPdf() {
      return new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    },
    saveNote(paperId, text) {
      savedNotes.push({ paperId, text });
      return { id: 'saved-note-' + savedNotes.length, paperId };
    },
    saveTopicNote(collectionId, title, text) {
      savedTopicNotes.push({ collectionId, title, text });
      return { id: 'saved-topic-' + savedTopicNotes.length, collectionId };
    },
    updatePaper(paperId, patch) {
      patchedPapers.push({ paperId, patch: patch as Record<string, unknown> });
    },
  };
  return { port, savedNotes, savedTopicNotes, patchedPapers };
}

function sseResponse(frames: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

test('extractAgentCitations parses multi-paper and single-paper citations within page bounds', () => {
  const papers = new Map([
    ['paper-1', { id: 'paper-1', title: 'Fracturing Model', pageCount: 6 }],
    ['paper-2', { id: 'paper-2', title: 'Sandout Warning', pageCount: 10 }],
  ]);
  const multi = extractAgentCitations('对比可见 [paper:paper-1|p.2] 优于 [paper:paper-2|p.9]，忽略越界 [paper:paper-1|p.99]。', papers);
  assert.deepEqual(multi, [
    { paperId: 'paper-1', paperTitle: 'Fracturing Model', page: 2 },
    { paperId: 'paper-2', paperTitle: 'Sandout Warning', page: 9 },
  ]);

  const single = extractAgentCitations('核心实验见 [p.2] 和第 5 页。', papers, 'paper-1');
  assert.deepEqual(single, [
    { paperId: 'paper-1', paperTitle: 'Fracturing Model', page: 2 },
    { paperId: 'paper-1', paperTitle: 'Fracturing Model', page: 5 },
  ]);
});

test('ResearchAgentService streams SSE tool-calling loop, persists sessions, and extracts clickable citations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-'));
  const events: AgentStreamEvent[] = [];
  const fake = makeFakeLibrary();
  let callIndex = 0;

  let finishedResolve!: (event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void;
  const finished = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { finishedResolve = resolve; });

  const service = new ResearchAgentService(dir, {
    library: fake.port,
    getAiCredentials: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-test' }),
    emit: event => {
      events.push(event);
      if (event.type === 'run_finished') finishedResolve(event);
    },
    fetchImpl: async () => {
      callIndex++;
      if (callIndex === 1) {
        // Chunked SSE tool call for read_paper_pages
        return sseResponse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_paper_pages', arguments: '{"paperId":"pap' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'er-1","startPage":1,"endPage":2}' } }] } }] },
        ]);
      }
      return sseResponse([
        { choices: [{ delta: { content: '根据原文查证，' } }] },
        { choices: [{ delta: { content: '该模型 RMSE 下降了 18% [paper:paper-1|p.2]。' } }] },
      ]);
    },
  });

  try {
    const started = await service.startRun({ scope: { kind: 'library' }, message: '查一下 paper-1 的核心指标', skillId: 'deep-read' });
    const done = await finished;

    assert.equal(done.sessionId, started.sessionId);
    assert.equal(done.mutatedLibrary, false);
    assert.equal(done.message.toolCalls?.length, 1);
    assert.equal(done.message.toolCalls?.[0].name, 'read_paper_pages');
    assert.equal(done.message.toolCalls?.[0].status, 'done');
    assert.deepEqual(done.message.citations, [{ paperId: 'paper-1', paperTitle: 'Physics-Informed Fracturing Pressure Model', page: 2 }]);
    assert.ok(events.some(e => e.type === 'text_delta' && e.delta.includes('RMSE')));

    const sessions = service.listSessions();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].messageCount, 2);
    const detail = service.getSession(started.sessionId);
    assert.equal(detail?.messages.length, 2);
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResearchAgentService enforces human-in-the-loop approval for write tools and blocks rejected writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-approval-'));
  const fake = makeFakeLibrary();
  let service!: ResearchAgentService;
  let callIndex = 0;

  // Test 1: Approved write
  let approvedDone!: (event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void;
  let donePromise = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { approvedDone = resolve; });
  let shouldApprove = true;

  service = new ResearchAgentService(dir, {
    library: fake.port,
    getAiCredentials: async () => ({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', apiKey: '' }),
    emit: event => {
      if (event.type === 'tool_approval_required') {
        assert.equal(event.approval.toolName, 'save_paper_note');
        assert.match(event.approval.preview, /Physics-Informed Fracturing Pressure Model/);
        service.resolveApproval({ runId: event.runId, approvalId: event.approval.approvalId, approved: shouldApprove });
      }
      if (event.type === 'run_finished') approvedDone(event);
    },
    fetchImpl: async () => {
      callIndex++;
      if (callIndex === 1 || callIndex === 3) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{ id: `tc_${callIndex}`, function: { name: 'save_paper_note', arguments: JSON.stringify({ paperId: 'paper-1', text: '总结：RMSE 降低 18% [p.2]' }) } }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: shouldApprove ? '已按批准保存笔记。' : '尊重你的决定，未写入文献库。' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  try {
    await service.startRun({ scope: { kind: 'paper', paperId: 'paper-1' }, message: '帮我把核心结论存为笔记' });
    const res1 = await donePromise;
    assert.equal(res1.mutatedLibrary, true);
    assert.equal(fake.savedNotes.length, 1);
    assert.equal(res1.message.toolCalls?.[0].status, 'done');

    // Test 2: Rejected write leaves library untouched
    shouldApprove = false;
    donePromise = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { approvedDone = resolve; });
    await service.startRun({ scope: { kind: 'paper', paperId: 'paper-1' }, message: '再存一次笔记' });
    const res2 = await donePromise;
    assert.equal(res2.mutatedLibrary, false);
    assert.equal(fake.savedNotes.length, 1);
    assert.equal(res2.message.toolCalls?.[0].status, 'rejected');
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResearchAgentService supports dedicated encrypted settings, /models discovery, connection test, and readonly mode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-settings-'));
  const fake = makeFakeLibrary();
  const seenUrls: string[] = [];
  const seenAuth: string[] = [];
  let savedPrompt = '';

  const service = new ResearchAgentService(dir, {
    library: fake.port,
    getAiCredentials: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '' }),
    vault: {
      available: async () => true,
      encrypt: async value => Buffer.from('enc:' + value, 'utf8'),
      decrypt: async bytes => Buffer.from(bytes).toString('utf8').replace(/^enc:/, ''),
    },
    emit: () => undefined,
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seenUrls.push(url);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenAuth.push(headers.Authorization ?? '');
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({
          data: [{ id: 'gpt-4o', owned_by: 'openai' }, { id: 'deepseek-reasoner', owned_by: 'deepseek' }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: string }>; tools?: Array<{ function: { name: string } }> };
      if (body.messages?.[0]?.role === 'system') savedPrompt = body.messages[0].content;
      if (body.tools) {
        assert.ok(!body.tools.some(t => t.function.name === 'save_paper_note'));
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  try {
    const updated = await service.updateSettings({
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o',
      availableModels: ['gpt-4o', 'deepseek-reasoner', 'glm-5.2', 'gpt-4o'],
      apiKey: 'sk-dedicated-agent-key',
      temperature: 0.1,
      maxToolRounds: 4,
      writePolicy: 'readonly',
      researchProfile: '主攻页岩气压裂数值模拟，偏好精炼对比表格。',
    });
    assert.equal(updated.configured, true);
    assert.equal(updated.apiKeySet, true);
    assert.equal(updated.inheritedFromTranslation, false);
    assert.equal(updated.writePolicy, 'readonly');
    assert.equal(updated.maxToolRounds, 4);
    assert.deepEqual(updated.availableModels, ['gpt-4o', 'deepseek-reasoner', 'glm-5.2']);

    // Quick-switching model preserves the saved model list
    const switched = await service.updateSettings({ model: 'glm-5.2' });
    assert.equal(switched.model, 'glm-5.2');
    assert.deepEqual(switched.availableModels, ['gpt-4o', 'deepseek-reasoner', 'glm-5.2']);
    await service.updateSettings({ model: 'gpt-4o' });

    const models = await service.fetchModels();
    assert.deepEqual(models.map(m => m.id), ['deepseek-reasoner', 'gpt-4o']);
    assert.equal(seenUrls[0], 'https://api.openai.com/v1/models');
    assert.equal(seenAuth[0], 'Bearer sk-dedicated-agent-key');

    const conn = await service.testConnection();
    assert.equal(conn.ok, true);
    assert.equal(conn.model, 'gpt-4o');

    // Start a run in readonly mode and confirm researchProfile is injected & write tools omitted
    await service.startRun({ scope: { kind: 'library' }, message: '只读总结' });
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.match(savedPrompt, /主攻页岩气压裂数值模拟/);
    assert.match(savedPrompt, /纯只读模式/);
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function rawSseResponse(blocks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const block of blocks) {
        controller.enqueue(encoder.encode(block + '\n\n'));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

test('ResearchAgentService supports openai-responses and anthropic-messages protocols with streaming tool loops', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-proto-'));
  const fake = makeFakeLibrary();
  const seenRequests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  let respRound = 0;
  let claudeRound = 0;

  let onDone: ((event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;
  const service = new ResearchAgentService(dir, {
    library: fake.port,
    getAiCredentials: async () => ({ baseUrl: 'https://relay.example.com/v1', model: 'gpt-5', apiKey: 'sk-relay' }),
    vault: {
      available: async () => true,
      encrypt: async value => Buffer.from('enc:' + value, 'utf8'),
      decrypt: async bytes => Buffer.from(bytes).toString('utf8').replace(/^enc:/, ''),
    },
    emit: event => {
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenRequests.push({ url, headers, body });

      if (url.endsWith('/responses')) {
        if (body.max_output_tokens) {
          return new Response(JSON.stringify({ output_text: 'OK' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        respRound++;
        if (respRound === 1) {
          return rawSseResponse([
            'event: response.output_item.added\ndata: ' + JSON.stringify({
              type: 'response.output_item.added',
              output_index: 0,
              item: { id: 'fc_1', type: 'function_call', call_id: 'call_resp_1', name: 'read_paper_pages', arguments: '' },
            }),
            'event: response.function_call_arguments.delta\ndata: ' + JSON.stringify({
              type: 'response.function_call_arguments.delta',
              item_id: 'fc_1',
              delta: '{"paperId":"paper-1","startPage":2}',
            }),
            'event: response.output_item.done\ndata: ' + JSON.stringify({
              type: 'response.output_item.done',
              output_index: 0,
              item: { id: 'fc_1', type: 'function_call', call_id: 'call_resp_1', name: 'read_paper_pages', arguments: '{"paperId":"paper-1","startPage":2}' },
            }),
          ]);
        }
        return rawSseResponse([
          'event: response.reasoning_summary_text.delta\ndata: ' + JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: '先比对第2页实验数据。' }),
          'event: response.output_text.delta\ndata: ' + JSON.stringify({ type: 'response.output_text.delta', delta: 'Responses 协议核查：准确率 94.2% [p.2]。' }),
        ]);
      }

      if (url.endsWith('/messages')) {
        if (body.max_tokens === 16) {
          return new Response(JSON.stringify({ content: [{ type: 'text', text: 'OK' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        claudeRound++;
        if (claudeRound === 1) {
          return rawSseResponse([
            'event: content_block_start\ndata: ' + JSON.stringify({
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_paper_pages', input: {} },
            }),
            'event: content_block_delta\ndata: ' + JSON.stringify({
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'input_json_delta', partial_json: '{"paperId":"paper-1","startPage":2}' },
            }),
          ]);
        }
        return rawSseResponse([
          'event: content_block_delta\ndata: ' + JSON.stringify({
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'Anthropic 协议核查：准确率 94.2% [p.2]。' },
          }),
        ]);
      }

      throw new Error('Unexpected URL: ' + url);
    },
  });

  try {
    // 1. OpenAI Responses protocol with high reasoning effort
    const s1 = await service.updateSettings({
      baseUrl: 'https://relay.example.com/v1',
      protocol: 'openai-responses',
      model: 'gpt-5',
      reasoningEffort: 'high',
      apiKey: 'sk-relay',
    });
    assert.equal(s1.protocol, 'openai-responses');
    assert.equal(s1.reasoningEffort, 'high');
    const conn1 = await service.testConnection();
    assert.equal(conn1.ok, true);

    let doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({ scope: { kind: 'paper', paperId: 'paper-1' }, message: '查第2页指标' });
    const r1 = await doneP;
    assert.match(r1.message.content, /Responses 协议核查.*94\.2%/);
    assert.match(r1.message.reasoning ?? '', /先比对第2页实验数据/);
    assert.equal(r1.message.citations?.[0]?.page, 2);
    const respReq = seenRequests.find(r => r.url.endsWith('/responses') && r.body.stream === true);
    assert.deepEqual(respReq?.body.reasoning, { effort: 'high', summary: 'auto' });

    // 2. Anthropic Messages protocol
    const s2 = await service.updateSettings({
      baseUrl: 'https://relay.example.com/v1',
      protocol: 'anthropic-messages',
      model: 'claude-sonnet-4',
    });
    assert.equal(s2.protocol, 'anthropic-messages');
    const conn2 = await service.testConnection();
    assert.equal(conn2.ok, true);

    doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({ scope: { kind: 'paper', paperId: 'paper-1' }, message: '用 Claude 协议查第2页' });
    const r2 = await doneP;
    assert.match(r2.message.content, /Anthropic 协议核查.*94\.2%/);
    assert.equal(r2.message.citations?.[0]?.page, 2);
    const claudeReq = seenRequests.find(r => r.url.endsWith('/messages') && r.body.stream === true);
    assert.equal(claudeReq?.headers['x-api-key'], 'sk-relay');
    assert.equal(claudeReq?.headers['anthropic-version'], '2023-06-01');
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResearchAgentService Phase 2: layered research memory, custom skills progressive disclosure, and online literature tools', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-phase2-'));
  const fake = makeFakeLibrary();
  const savedRefs: Array<{ resultId: string; retrievedAt: string }> = [];
  const seenSystems: string[] = [];
  const seenToolSets: string[][] = [];
  let service!: ResearchAgentService;
  let onDone: ((event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;
  let fetchRound = 0;

  service = new ResearchAgentService(dir, {
    library: fake.port,
    onlineSearch: {
      async search(query, source) {
        return {
          query,
          page: 1,
          pageSize: 8,
          total: 1,
          items: [{
            id: 'openalex:W12345',
            source: source === 'crossref' ? 'crossref' : 'openalex',
            metadata: {
              title: 'Mamba-based Selective State Space Models for Seismic Inversion',
              authors: 'Chen Lin, Wang Hao',
              year: 2025,
              venue: 'Geophysics',
              doi: '10.1190/geo-2025-001',
            },
            abstract: 'Selective state space models reduce long-sequence complexity to linear time.',
            url: 'https://doi.org/10.1190/geo-2025-001',
            retrievedAt: '2026-11-25T10:00:00.000Z',
          }],
        };
      },
      saveReference(resultId, expectedRetrievedAt) {
        savedRefs.push({ resultId, retrievedAt: expectedRetrievedAt });
        return {
          id: 'ref-saved-1',
          title: 'Mamba-based Selective State Space Models for Seismic Inversion',
        };
      },
    },
    getAiCredentials: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-phase2' }),
    emit: event => {
      if (event.type === 'tool_approval_required') {
        service.resolveApproval({ runId: event.runId, approvalId: event.approval.approvalId, approved: true });
      }
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async (_input, init) => {
      fetchRound++;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: string }>;
        tools?: Array<{ function: { name: string } }>;
      };
      const sys = body.messages?.find(m => m.role === 'system')?.content ?? '';
      seenSystems.push(sys);
      seenToolSets.push((body.tools ?? []).map(t => t.function.name));

      // Run 1: search archival memory -> save new memory (approved) -> final text
      if (fetchRound === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{ id: 'tc_mem_1', function: { name: 'search_research_memory', arguments: JSON.stringify({ query: '跨井验证' }) } }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (fetchRound === 2) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: 'tc_mem_2',
                function: {
                  name: 'save_research_memory',
                  arguments: JSON.stringify({
                    title: '新沉淀实验结论',
                    category: 'finding',
                    content: 'Mamba 变体在长序列测井任务上比 Transformer 提速 2.4x。',
                    pinned: false,
                  }),
                },
              }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (fetchRound === 3) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: '已检索归档记忆并沉淀新结论。' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      // Run 2 (online enabled): search_online_literature -> save_online_reference (approved) -> final text
      if (fetchRound === 4) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{ id: 'tc_online_1', function: { name: 'search_online_literature', arguments: JSON.stringify({ query: 'Mamba seismic', source: 'openalex' }) } }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (fetchRound === 5) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: 'tc_online_2',
                function: {
                  name: 'save_online_reference',
                  arguments: JSON.stringify({ resultId: 'openalex:W12345', retrievedAt: '2026-11-25T10:00:00.000Z' }),
                },
              }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '已完成在线查漏补缺并保存书目。' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  try {
    // 1. Seed 1 pinned core memory + 1 archival memory + 1 custom skill
    const coreMem = service.saveMemory({
      title: '统一评估口径',
      category: 'preference',
      content: '所有实验必须报告 Macro-F1 与 95% 置信区间。',
      pinned: true,
    });
    const archivalMem = service.saveMemory({
      title: '跨井验证切分',
      category: 'finding',
      content: '按区块做 5 折跨井验证避免数据泄漏。',
      pinned: false,
    });
    assert.equal(service.listMemories().length, 2);

    const customSkill = service.saveCustomSkill({
      label: '公式核验',
      description: '核对论文核心公式与边界条件',
      shortPrompt: '核查本文数学公式',
      instructions: 'CUSTOM_FORMULA_SKILL_RULE: 必须逐项核对符号表与假设前提。',
      enabled: true,
    });
    assert.equal(service.listCustomSkills().length, 1);

    // Run 1: Trigger custom skill + verify core memory auto-injected & archival count hinted
    let doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({ scope: { kind: 'library' }, message: '核对跨井验证并沉淀结论', skillId: customSkill.id });
    const run1 = await doneP;
    assert.match(seenSystems[0], /统一评估口径/);
    assert.match(seenSystems[0], /Macro-F1/);
    assert.match(seenSystems[0], /另有 1 条归档记忆可按需调用 search_research_memory 检索/);
    assert.match(seenSystems[0], /CUSTOM_FORMULA_SKILL_RULE/);
    assert.equal(run1.message.toolCalls?.length, 2);
    assert.equal(run1.message.toolCalls?.[0].name, 'search_research_memory');
    assert.equal(run1.message.toolCalls?.[1].name, 'save_research_memory');
    assert.equal(run1.message.toolCalls?.[1].status, 'done');
    assert.equal(service.listMemories().length, 3);
    assert.ok(service.listMemories().some(m => m.title === '新沉淀实验结论' && m.source === 'agent'));

    // Run 2: No skill invoked (progressive disclosure: custom skill instructions NOT injected), online search & save reference
    doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({ scope: { kind: 'library' }, message: '联网查一下 Mamba 地震反演论文并存书目' });
    const run2 = await doneP;
    assert.doesNotMatch(seenSystems[3], /CUSTOM_FORMULA_SKILL_RULE/);
    assert.ok(seenToolSets[3].includes('search_online_literature'));
    assert.ok(seenToolSets[3].includes('save_online_reference'));
    assert.equal(run2.mutatedLibrary, true);
    assert.equal(savedRefs.length, 1);
    assert.equal(savedRefs[0].resultId, 'openalex:W12345');

    // Run 3: Turn off allowOnlineSearch -> online tools must be completely omitted
    const offlineSettings = await service.updateSettings({ allowOnlineSearch: false });
    assert.equal(offlineSettings.allowOnlineSearch, false);
    doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({ scope: { kind: 'library' }, message: '纯离线总结' });
    await doneP;
    const lastTools = seenToolSets[seenToolSets.length - 1];
    assert.ok(!lastTools.includes('search_online_literature'));
    assert.ok(!lastTools.includes('save_online_reference'));

    // Cleanup delete operations
    service.deleteMemory(coreMem.id);
    service.deleteMemory(archivalMem.id);
    service.deleteCustomSkill(customSkill.id);
    assert.equal(service.listMemories().length, 1);
    assert.equal(service.listCustomSkills().length, 0);
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResearchAgentService supports configurable context window, manual & auto compaction, and tool-output folding', async () => {
  assert.ok(estimateAgentTokens('压裂压力预测 RMSE 下降 18%') > 10);

  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-compact-'));
  const fake = makeFakeLibrary();
  const seenPayloads: Array<{ system: string; messages: Array<{ role: string; content: string | null }> }> = [];
  const compactEvents: Extract<AgentStreamEvent, { type: 'context_compacted' }>[] = [];
  let onDone: ((event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;
  let toolTestActive = false;
  let toolRound = 0;

  const service = new ResearchAgentService(dir, {
    library: {
      ...fake.port,
      getIndexedPages(paperId, startPage, endPage) {
        const pages = [];
        for (let p = startPage; p <= Math.min(endPage, 6); p++) {
          pages.push({ page: p, text: `Page ${p} detailed text of ${paperId}: ` + 'A'.repeat(1600) });
        }
        return pages;
      },
    },
    getAiCredentials: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-compact' }),
    emit: event => {
      if (event.type === 'context_compacted') compactEvents.push(event);
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: string | null }>;
      };
      const msgs = body.messages ?? [];
      const sys = msgs.find(m => m.role === 'system')?.content ?? '';
      seenPayloads.push({ system: sys, messages: msgs });

      if (sys.includes('你是科研对话上下文压缩器')) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: '## 压缩摘要\n- 已确认 paper-1 核心结论 RMSE 下降 18% [paper:paper-1|p.2]。' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (toolTestActive) {
        toolRound++;
        if (toolRound <= 3) {
          return new Response(JSON.stringify({
            choices: [{
              message: {
                content: null,
                tool_calls: [{ id: `tc_fold_${toolRound}`, function: { name: 'read_paper_pages', arguments: JSON.stringify({ paperId: 'paper-1', startPage: toolRound, endPage: toolRound }) } }],
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          choices: [{ message: { content: '已完成多轮读取并核验 [paper:paper-1|p.3]。' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      return new Response(JSON.stringify({
        choices: [{ message: { content: '回复内容：' + '科研分析详情。'.repeat(180) } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  try {
    // 1. Configure tight 8K window and manual-only first to test manual compactSession
    const cfg1 = await service.updateSettings({ contextWindowTokens: 8000, autoCompactThreshold: 0 });
    assert.equal(cfg1.contextWindowTokens, 8000);
    assert.equal(cfg1.autoCompactThreshold, 0);

    // Run 3 turns (6 messages)
    let sessionId: string | undefined;
    for (let i = 1; i <= 3; i++) {
      const doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
      const started = await service.startRun({ sessionId, scope: { kind: 'library' }, message: `第 ${i} 轮提问：` + '文献背景描述。'.repeat(90) });
      sessionId = started.sessionId;
      await doneP;
    }
    assert.ok(sessionId);

    const before = service.getSession(sessionId);
    assert.equal(before?.messages.length, 6);
    assert.ok((before?.contextUsage?.estimatedTokens ?? 0) > 2000);

    // Manual compaction folds early messages while keeping full messages intact in UI
    const compacted = await service.compactSession(sessionId);
    assert.equal(compacted.compacted, true);
    assert.equal(compacted.compaction?.compactedMessageCount, 2);
    assert.equal(compacted.compaction?.compactedThroughSeq, 2);
    assert.ok(compacted.contextUsage.estimatedTokens < (before?.contextUsage?.estimatedTokens ?? 0));

    const after = service.getSession(sessionId);
    assert.equal(after?.messages.length, 6); // UI history preserved!
    assert.equal(after?.compaction?.compactedMessageCount, 2);

    // Next turn injects the compacted summary into system prompt and skips compacted seq <= 2
    let doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({ sessionId, scope: { kind: 'library' }, message: '基于前面结论继续追问' });
    await doneP;
    const lastReq = seenPayloads[seenPayloads.length - 1];
    assert.match(lastReq.system, /早期对话压缩摘要/);
    assert.match(lastReq.system, /RMSE 下降 18%/);
    assert.ok(!lastReq.messages.some(m => typeof m.content === 'string' && m.content.includes('第 1 轮提问')));

    // 2. Enable low auto-compact threshold (0.5) and send another long turn -> auto-compaction fires
    await service.updateSettings({ contextWindowTokens: 8000, autoCompactThreshold: 0.5 });
    for (let i = 0; i < 2; i++) {
      doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
      await service.startRun({ sessionId, scope: { kind: 'library' }, message: `超长追问 ${i}：` + '详细实验数据与讨论。'.repeat(180) });
      await doneP;
    }
    assert.ok(compactEvents.length >= 1, 'Expected auto-compaction event to fire');
    assert.ok((compactEvents[compactEvents.length - 1].compaction.compactedMessageCount) > 2);

    // 3. Multi-round tool output folding compresses oldest long tool outputs
    toolTestActive = true;
    await service.updateSettings({ contextWindowTokens: 16000, autoCompactThreshold: 0 });
    doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({
      scope: { kind: 'library' },
      message: '横向对比这两篇论文的方法',
      mentions: [
        { kind: 'paper', id: 'paper-1', label: 'Physics-Informed Fracturing Pressure Model' },
        { kind: 'paper', id: 'paper-2', label: 'Shale Gas Sandout Early Warning' },
        { kind: 'paper', id: 'nonexistent-id', label: 'Fake Paper' },
      ],
    });
    await doneP;
    const finalToolReq = seenPayloads[seenPayloads.length - 1];
    assert.match(finalToolReq.system, /本轮 @ 明确指定的对比\/研读对象/);
    assert.match(finalToolReq.system, /paperId=paper-1/);
    assert.match(finalToolReq.system, /paperId=paper-2/);
    assert.doesNotMatch(finalToolReq.system, /nonexistent-id/);
    const toolMsgs = finalToolReq.messages.filter(m => m.role === 'tool');
    assert.equal(toolMsgs.length, 3);
    assert.match(String(toolMsgs[0].content), /^\[已折叠早期工具输出/);
    assert.doesNotMatch(String(toolMsgs[2].content), /^\[已折叠早期工具输出/);
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResearchAgentService Phase 3A: multimodal Vision images work across openai-chat, openai-responses, and anthropic-messages', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-vision-'));
  const fake = makeFakeLibrary();
  const capturedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
  let onDone: ((event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;

  const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  const service = new ResearchAgentService(dir, {
    library: fake.port,
    getAiCredentials: async () => ({ baseUrl: 'https://relay.example.com/v1', model: 'gpt-4o', apiKey: 'sk-vision' }),
    vault: {
      available: async () => true,
      encrypt: async value => Buffer.from('enc:' + value, 'utf8'),
      decrypt: async bytes => Buffer.from(bytes).toString('utf8').replace(/^enc:/, ''),
    },
    emit: event => {
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      capturedBodies.push({ url, body });
      if (url.endsWith('/responses')) {
        return new Response(JSON.stringify({ output_text: 'Responses 已识别公式 [p.2]' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/messages')) {
        return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Anthropic 已识别表格 [p.2]' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Chat 已识别图表 [p.2]' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  try {
    // 1. OpenAI Chat protocol + invalid SVG rejected
    await service.updateSettings({ baseUrl: 'https://relay.example.com/v1', protocol: 'openai-chat', model: 'gpt-4o', apiKey: 'sk-vision' });
    let doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    const s1 = await service.startRun({
      scope: { kind: 'paper', paperId: 'paper-1' },
      message: '解读这张曲线图',
      images: [
        { id: 'img-ok', dataUrl: samplePng, mimeType: 'image/png', label: '第 2 页图表', page: 2 },
        { id: 'img-bad', dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', mimeType: 'image/png', label: 'unsafe' },
      ],
    });
    await doneP;
    const savedSession = service.getSession(s1.sessionId);
    assert.equal(savedSession?.messages[0].images?.length, 1);
    assert.equal(savedSession?.messages[0].images?.[0].id, 'img-ok');
    const chatMsgs = capturedBodies[0].body.messages as Array<{ role: string; content: unknown }>;
    const chatUserContent = chatMsgs.find(m => m.role === 'user')?.content as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(chatUserContent));
    assert.equal(chatUserContent[1].type, 'image_url');

    // 2. OpenAI Responses protocol
    await service.updateSettings({ protocol: 'openai-responses', model: 'gpt-5' });
    doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({
      scope: { kind: 'paper', paperId: 'paper-1' },
      message: '转写这个公式为 LaTeX',
      images: [{ id: 'img-eq', dataUrl: samplePng, mimeType: 'image/png', label: '第 2 页公式', page: 2 }],
    });
    await doneP;
    const respInput = capturedBodies[1].body.input as Array<{ role?: string; content?: unknown }>;
    const respUserContent = respInput.find(m => m.role === 'user')?.content as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(respUserContent));
    assert.equal(respUserContent[1].type, 'input_image');

    // 3. Anthropic Messages protocol
    await service.updateSettings({ protocol: 'anthropic-messages', model: 'claude-sonnet-4' });
    doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({
      scope: { kind: 'paper', paperId: 'paper-1' },
      message: '把这张表转成 Markdown',
      images: [{ id: 'img-tbl', dataUrl: samplePng, mimeType: 'image/png', label: '第 2 页表格', page: 2 }],
    });
    await doneP;
    const claudeMsgs = capturedBodies[2].body.messages as Array<{ role: string; content: unknown }>;
    const claudeUserContent = claudeMsgs.find(m => m.role === 'user')?.content as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(claudeUserContent));
    assert.equal(claudeUserContent[0].type, 'image');
    const src = claudeUserContent[0].source as { type: string; media_type: string; data: string };
    assert.equal(src.type, 'base64');
    assert.equal(src.media_type, 'image/png');
    assert.ok(!src.data.startsWith('data:'));
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResearchAgentService Phase 3B: persistent literature comparison matrix schema, manual edits, and AI row extraction', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-matrix-'));
  const fake = makeFakeLibrary();

  const service = new ResearchAgentService(dir, {
    library: fake.port,
    getAiCredentials: async () => ({ baseUrl: 'https://relay.example.com/v1', model: 'deepseek-chat', apiKey: 'sk-matrix' }),
    vault: {
      available: async () => true,
      encrypt: async value => Buffer.from('enc:' + value, 'utf8'),
      decrypt: async bytes => Buffer.from(bytes).toString('utf8').replace(/^enc:/, ''),
    },
    emit: () => {},
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: '```json\n' + JSON.stringify({
            problem: { value: '页岩气水力压裂井口压力预测漂移 [p.1]', pages: [1, 999] },
            method: { value: 'PINN 物理约束神经网络耦合微震监测 [p.2]', pages: [2] },
            metrics: { value: '压裂压力 RMSE 降至 1.2 MPa [p.2]', pages: [2] },
          }) + '\n```',
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });

  try {
    // 1. Default 5 columns on fresh scope
    const initial = service.getMatrix('collection:col-1');
    assert.equal(initial.scopeKey, 'collection:col-1');
    assert.equal(initial.columns.length, 5);
    assert.equal(initial.cells.length, 0);

    // 2. Customize columns (and verify empty list rejected)
    assert.throws(() => service.saveMatrixColumns('collection:col-1', []), /至少需要保留 1 列/);
    const custom = service.saveMatrixColumns('collection:col-1', [
      { id: 'problem', label: '研究问题', promptHint: '核心科学问题' },
      { id: 'method', label: '核心方法', promptHint: '物理约束或模型架构' },
      { id: 'metrics', label: '核心指标', promptHint: '量化指标与对比基线' },
    ]);
    assert.equal(custom.columns.length, 3);

    // 3. Manual save & empty-value deletion
    const manual = service.saveMatrixCell({
      scopeKey: 'collection:col-1',
      paperId: 'paper-1',
      columnId: 'problem',
      value: '人工补充：关注复杂裂缝网络压力耦合 [p.3]',
      pages: [3],
    });
    assert.ok(manual);
    assert.equal(manual?.source, 'user');
    assert.deepEqual(manual?.pages, [3]);

    const cleared = service.saveMatrixCell({
      scopeKey: 'collection:col-1',
      paperId: 'paper-1',
      columnId: 'problem',
      value: '   ',
      pages: [],
    });
    assert.equal(cleared.value, '');
    assert.deepEqual(cleared.pages, []);
    assert.equal(service.getMatrix('collection:col-1').cells.length, 0);

    // 4. AI row extraction with fenced JSON + page clamping (999 dropped against pageCount=12)
    const extracted = await service.extractMatrixRow('collection:col-1', 'paper-1');
    assert.equal(extracted.length, 3);
    const problemCell = extracted.find(c => c.columnId === 'problem');
    assert.ok(problemCell);
    assert.equal(problemCell?.source, 'agent');
    assert.deepEqual(problemCell?.pages, [1]);
    assert.match(problemCell?.value ?? '', /压裂井口压力预测漂移/);

    // 5. Persisted in agent.sqlite and orphaned column cells pruned when column removed
    const reloaded = service.getMatrix('collection:col-1');
    assert.equal(reloaded.cells.length, 3);
    const pruned = service.saveMatrixColumns('collection:col-1', [
      { id: 'problem', label: '研究问题', promptHint: '核心科学问题' },
      { id: 'method', label: '核心方法', promptHint: '物理约束或模型架构' },
    ]);
    assert.equal(pruned.cells.length, 2);
    assert.ok(!pruned.cells.some(c => c.columnId === 'metrics'));
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResearchAgentService Phase 3D: approved write tools record undo tokens and undoWrite restores exact prior state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-undo-'));
  const fake = makeFakeLibrary();
  const deletedNoteIds: string[] = [];
  const updatedOrgHistory: Array<{ paperId: string; patch: Record<string, unknown> }> = [];
  const origUpdatePaper = fake.port.updatePaper;
  fake.port.deleteNote = noteId => { deletedNoteIds.push(noteId); };
  fake.port.updatePaper = (paperId, patch) => {
    updatedOrgHistory.push({ paperId, patch: { ...patch } });
    origUpdatePaper(paperId, patch);
  };

  let callCount = 0;
  let onDone: ((event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;
  let service!: ResearchAgentService;
  service = new ResearchAgentService(dir, {
    library: fake.port,
    getAiCredentials: async () => ({ baseUrl: 'https://relay.example.com/v1', model: 'deepseek-chat', apiKey: 'sk-undo' }),
    vault: {
      available: async () => true,
      encrypt: async value => Buffer.from('enc:' + value, 'utf8'),
      decrypt: async bytes => Buffer.from(bytes).toString('utf8').replace(/^enc:/, ''),
    },
    emit: event => {
      if (event.type === 'tool_approval_required') {
        service.resolveApproval({ runId: event.runId, approvalId: event.approval.approvalId, approved: true });
      }
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'tc-note',
                  type: 'function',
                  function: { name: 'save_paper_note', arguments: JSON.stringify({ paperId: 'paper-1', text: 'AI 写入的测试笔记' }) },
                },
                {
                  id: 'tc-org',
                  type: 'function',
                  function: { name: 'update_paper_organization', arguments: JSON.stringify({ paperId: 'paper-1', addTags: ['新标签'], status: 'read' }) },
                },
                {
                  id: 'tc-mem',
                  type: 'function',
                  function: { name: 'save_research_memory', arguments: JSON.stringify({ category: 'finding', title: '实验基线', content: '统一 5 折交叉验证', pinned: true }) },
                },
              ],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '已完成全部三项写入 [p.1]。' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  try {
    const doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    const started = await service.startRun({ scope: { kind: 'paper', paperId: 'paper-1' }, message: '保存笔记、打标签并记住结论' });
    const finished = await doneP;

    const steps = finished.message.toolCalls ?? [];
    assert.equal(steps.length, 3);
    assert.ok(steps.every(s => s.status === 'done' && typeof s.undoId === 'string' && s.undoId.startsWith('undo-')));

    // 1. Undo paper note
    const u1 = service.undoWrite(steps[0].undoId!);
    assert.equal(u1.undone, true);
    assert.equal(u1.mutatedLibrary, true);
    assert.equal(deletedNoteIds.length, 1);

    // 2. Undo paper organization -> restores original tags & status
    const u2 = service.undoWrite(steps[1].undoId!);
    assert.equal(u2.undone, true);
    assert.equal(u2.mutatedLibrary, true);
    assert.equal(updatedOrgHistory.length, 2);
    assert.deepEqual(updatedOrgHistory[1].patch.tags, ['fracturing']);

    // 3. Undo research memory -> deletes created memory
    assert.equal(service.listMemories().length, 1);
    const u3 = service.undoWrite(steps[2].undoId!);
    assert.equal(u3.undone, true);
    assert.equal(service.listMemories().length, 0);

    // 4. Persisted session marks steps as undone, and second undo is idempotent
    const reloaded = service.getSession(started.sessionId);
    const reloadedSteps = reloaded?.messages[1]?.toolCalls ?? [];
    assert.ok(reloadedSteps.every(s => s.undone === true));
    const u1Again = service.undoWrite(steps[0].undoId!);
    assert.equal(u1Again.undone, true);
    assert.equal(u1Again.mutatedLibrary, false);
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResearchAgentService: translate_paper_layout tool & translateDocPage reuse terminology memory and persist pages', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-doctr-'));
  const fake = makeFakeLibrary();
  const savedDocPages = new Map<number, import('../src/shared/contracts').DocTranslatedBlock[]>();
  const seenSystemPrompts: string[] = [];
  let callCount = 0;
  let onDone: ((event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;
  let service!: ResearchAgentService;

  service = new ResearchAgentService(dir, {
    library: fake.port,
    docTranslation: {
      getDocTranslation: () => null,
      saveDocTranslationPage: input => {
        savedDocPages.set(input.page, input.blocks);
      },
    },
    extractPdfLayoutsRange: async () => ({
      totalPages: 2,
      pages: [
        {
          page: 1,
          twoColumn: true,
          gutterX: 0.5,
          bodyFontSize: 10,
          startsReferences: false,
          skippedFormulaLines: 3,
          blocks: [
            {
              blockId: 'p1-b1',
              page: 1,
              kind: 'paragraph',
              column: 'left',
              rect: { x: 0.08, y: 0.2, width: 0.38, height: 0.1 },
              fontSizeRatio: 0.013,
              lineCount: 4,
              text: 'Selective state spaces achieve linear complexity.',
              isReference: false,
            },
          ],
        },
      ],
    }),
    getAiCredentials: async () => ({ baseUrl: 'https://relay.example.com/v1', model: 'deepseek-chat', apiKey: 'sk-tr' }),
    vault: {
      available: async () => true,
      encrypt: async v => Buffer.from('enc:' + v, 'utf8'),
      decrypt: async b => Buffer.from(b).toString('utf8').replace(/^enc:/, ''),
    },
    emit: event => {
      if (event.type === 'tool_approval_required') {
        service.resolveApproval({ runId: event.runId, approvalId: event.approval.approvalId, approved: true });
      }
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async (_url, init) => {
      callCount++;
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: string }> };
      const sys = body.messages?.find(m => m.role === 'system')?.content ?? '';
      seenSystemPrompts.push(sys);
      if (callCount === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'tc-tr',
                type: 'function',
                function: { name: 'translate_paper_layout', arguments: JSON.stringify({ paperId: 'paper-1', startPage: 1, endPage: 1 }) },
              }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (callCount === 2) {
        // Whole-page batch translation response
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '```json\n{"p1-b1": "选择性状态空间实现了线性复杂度。"}\n```',
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '已完成第 1 页版面翻译，请点击下方按钮打开双语对照视图。' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  try {
    // Pin a domain terminology rule in research memory
    service.saveMemory({ category: 'terminology', title: 'Selective state spaces', content: '统一译为「选择性状态空间」', pinned: true }, 'user');

    const doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({ scope: { kind: 'paper', paperId: 'paper-1' }, message: '帮我把这篇论文第 1 页全文翻译' });
    const finished = await doneP;

    const step = finished.message.toolCalls?.[0];
    assert.ok(step);
    assert.equal(step?.status, 'done');
    assert.equal(step?.translatedPaperId, 'paper-1');
    assert.equal(step?.translatedPage, 1);
    assert.equal(savedDocPages.get(1)?.length, 1);
    assert.equal(savedDocPages.get(1)?.[0].translatedText, '选择性状态空间实现了线性复杂度。');
    assert.match(seenSystemPrompts[1], /选择性状态空间/);
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResearchAgentService exposes live activeRun snapshot in getSession mid-stream', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-active-run-'));
  const fake = makeFakeLibrary();
  const streamGate: { release?: () => void } = {};
  let onFirstDelta: (() => void) | null = null;
  let onDone: ((event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;

  const service = new ResearchAgentService(dir, {
    library: fake.port,
    getAiCredentials: async () => ({ baseUrl: 'https://relay.example.com/v1', model: 'gpt-5', apiKey: 'sk-live' }),
    vault: {
      available: async () => true,
      encrypt: async v => Buffer.from('enc:' + v, 'utf8'),
      decrypt: async b => Buffer.from(b).toString('utf8').replace(/^enc:/, ''),
    },
    emit: event => {
      if (event.type === 'text_delta') onFirstDelta?.();
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        async start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '正在实时流式输出核心结论' } }] })}\n\n`));
          await new Promise<void>(resolve => { streamGate.release = resolve; });
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: ' [p.2]。' } }] })}\n\n`));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    },
  });

  try {
    const firstDeltaP = new Promise<void>(resolve => { onFirstDelta = resolve; });
    const doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    const started = await service.startRun({ scope: { kind: 'paper', paperId: 'paper-1' }, message: '看看这篇论文讲什么' });
    await firstDeltaP;

    const midDetail = service.getSession(started.sessionId);
    assert.ok(midDetail);
    assert.ok(midDetail?.activeRun);
    assert.equal(midDetail?.activeRun?.runId, started.runId);
    assert.equal(midDetail?.activeRun?.model, 'gpt-5');
    assert.match(midDetail?.activeRun?.streamingText ?? '', /正在实时流式输出核心结论/);

    streamGate.release?.();
    await doneP;

    const afterDetail = service.getSession(started.sessionId);
    assert.equal(afterDetail?.activeRun, null);
    assert.equal(afterDetail?.messages.length, 2);
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ResearchAgentService annotate_paper locates PDF rects, creates annotation, and supports undoWrite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-annotate-'));
  const fake = makeFakeLibrary();
  const createdAnnotations: Array<{ id: string; paperId: string; page: number; quote: string; color: string; comment?: string; rects: Array<{ x: number; y: number; width: number; height: number }> }> = [];
  const deletedAnnotationIds: string[] = [];

  fake.port.addAnnotation = input => {
    const rec = {
      id: 'ann-agent-1',
      paperId: input.paperId,
      sha256: 'a'.repeat(64),
      page: input.page,
      kind: input.kind,
      style: input.style,
      quote: input.quote,
      comment: input.comment,
      color: input.color,
      rects: [...input.rects],
      createdAt: '2026-11-26T00:00:00.000Z',
    };
    createdAnnotations.push(rec);
    return rec;
  };
  fake.port.deleteAnnotation = id => {
    deletedAnnotationIds.push(id);
  };

  let callCount = 0;
  let onDone: ((event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;
  const service = new ResearchAgentService(dir, {
    library: fake.port,
    locatePdfQuoteRects: async (_bytes, _pageNo, quote) => ({
      rects: [{ x: 0.12, y: 0.34, width: 0.56, height: 0.035 }],
      matchedQuote: quote,
    }),
    getAiCredentials: async () => ({ baseUrl: 'https://relay.example.com/v1', model: 'gpt-5', apiKey: 'sk-ann' }),
    vault: {
      available: async () => true,
      encrypt: async v => Buffer.from('enc:' + v, 'utf8'),
      decrypt: async b => Buffer.from(b).toString('utf8').replace(/^enc:/, ''),
    },
    emit: event => {
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'tc-ann',
                type: 'function',
                function: {
                  name: 'annotate_paper',
                  arguments: JSON.stringify({
                    paperId: 'paper-1',
                    page: 2,
                    quote: 'RMSE drops by 18%',
                    color: 'green',
                    comment: '核心量化提升指标',
                  }),
                },
              }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '已在第 2 页用绿色高亮标注核心量化指标 [p.2]。' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  try {
    // workspace_auto auto-approves annotate_paper without manual popup
    await service.updateSettings({ writePolicy: 'workspace_auto' });
    const doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({ scope: { kind: 'paper', paperId: 'paper-1' }, message: '帮我把第 2 页核心指标标绿加批注' });
    const finished = await doneP;

    assert.equal(finished.mutatedLibrary, true);
    assert.equal(createdAnnotations.length, 1);
    assert.equal(createdAnnotations[0].page, 2);
    assert.equal(createdAnnotations[0].color, 'green');
    assert.equal(createdAnnotations[0].comment, '核心量化提升指标');
    assert.equal(createdAnnotations[0].rects[0].x, 0.12);

    const step = finished.message.toolCalls?.[0];
    assert.ok(step?.undoId);
    const undone = service.undoWrite(step!.undoId!);
    assert.equal(undone.mutatedLibrary, true);
    assert.deepEqual(deletedAnnotationIds, ['ann-agent-1']);
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
