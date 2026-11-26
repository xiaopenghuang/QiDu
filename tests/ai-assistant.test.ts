import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCitedPages, selectGroundedPages } from '../src/shared/ai-assistant';
import { runGroundedAiAssistant } from '../src/main/translation/ai-assistant';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('extractCitedPages parses [p.X], ranges, and Chinese page references within bounds', () => {
  const answer = '本文提出域自适应模型 [p.1]，并在 [p.3-5] 与第 7 页给出对比实验，忽略越界 [p.99] 与重复 [p.3]。';
  assert.deepEqual(extractCitedPages(answer, 12), [1, 3, 5, 7]);
});

test('selectGroundedPages prioritizes intro/conclusion for overview and keyword matches for qa', () => {
  const pages = [
    { page: 1, text: 'Title and abstract about hydraulic fracturing pressure prediction.' },
    { page: 2, text: 'Background on shale gas reservoirs and wellhead data.' },
    { page: 3, text: 'Detailed ablation study using RMSE and R2 metrics on Fuling dataset.' },
    { page: 4, text: 'Discussion of unrelated appendix symbols.' },
    { page: 5, text: 'Conclusion and future work on real-time sandout warning.' },
  ];
  const overview = selectGroundedPages(pages, 'overview', '', 140);
  assert.ok(overview.some(p => p.page === 1));
  assert.ok(overview.some(p => p.page === 5));

  const qa = selectGroundedPages(pages, 'qa', 'Fuling dataset RMSE metrics', 120);
  assert.ok(qa.some(p => p.page === 3));
});

test('runGroundedAiAssistant executes overview/qa, caches by sha256, supports local Ollama, and surfaces clear errors', async () => {
  const cache = new Map<string, string>();
  let fetchCalls = 0;
  const fakeFetch: typeof fetch = async (input, init) => {
    fetchCalls++;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    assert.ok(url.endsWith('/chat/completions'));
    const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string; messages?: Array<{ content: string }> };
    assert.equal(body.model, 'deepseek-chat');
    return jsonResponse({
      choices: [{ message: { content: '核心结论基于机理约束网络 [p.1]，在测试集达到 96% 准确率 [p.2]。' } }],
    });
  };

  const sha = 'a'.repeat(64);
  const req = {
    paperId: 'p1',
    sha256: sha,
    paperTitle: 'Test Fracturing Paper',
    kind: 'overview' as const,
    pages: [
      { page: 1, text: 'We propose a physics-informed network for fracturing pressure.' },
      { page: 2, text: 'Experiments reach 96% accuracy across field wells.' },
    ],
  };

  // Missing key on remote provider throws actionable message
  await assert.rejects(
    () => runGroundedAiAssistant(req, {
      getAiCredentials: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '' }),
      getCache: k => cache.get(k) ?? null,
      setCache: (k, v) => { cache.set(k, v); },
      fetchImpl: fakeFetch,
    }),
    /尚未配置 AI 模型密钥/,
  );

  // First overview call hits API and stores cache
  const first = await runGroundedAiAssistant(req, {
    getAiCredentials: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-test' }),
    getCache: k => cache.get(k) ?? null,
    setCache: (k, v) => { cache.set(k, v); },
    fetchImpl: fakeFetch,
  });
  assert.equal(first.cached, false);
  assert.deepEqual(first.citedPages, [1, 2]);
  assert.equal(fetchCalls, 1);

  // Second overview call serves from SQLite cache without network call
  const second = await runGroundedAiAssistant(req, {
    getAiCredentials: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-test' }),
    getCache: k => cache.get(k) ?? null,
    setCache: (k, v) => { cache.set(k, v); },
    fetchImpl: fakeFetch,
  });
  assert.equal(second.cached, true);
  assert.deepEqual(second.citedPages, [1, 2]);
  assert.equal(fetchCalls, 1);

  // Local Ollama works without API key
  let ollamaCalled = false;
  const qa = await runGroundedAiAssistant({ ...req, kind: 'qa', question: '准确率是多少？' }, {
    getAiCredentials: async () => ({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', apiKey: '' }),
    getCache: () => null,
    setCache: () => undefined,
    fetchImpl: async () => {
      ollamaCalled = true;
      return jsonResponse({ choices: [{ message: { content: '测试集准确率为 96% [p.2]。' } }] });
    },
  });
  assert.equal(ollamaCalled, true);
  assert.deepEqual(qa.citedPages, [2]);

  // Empty pages rejected clearly
  await assert.rejects(
    () => runGroundedAiAssistant({ ...req, pages: [] }, {
      getAiCredentials: async () => ({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', apiKey: '' }),
      getCache: () => null,
      setCache: () => undefined,
      fetchImpl: fakeFetch,
    }),
    /未提取到可读正文/,
  );

  // HTTP 401 sanitized
  await assert.rejects(
    () => runGroundedAiAssistant({ ...req, forceRefresh: true }, {
      getAiCredentials: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'bad-key' }),
      getCache: () => null,
      setCache: () => undefined,
      fetchImpl: async () => jsonResponse({ error: 'unauthorized' }, 401),
    }),
    /鉴权失败（HTTP 401）/,
  );
});
