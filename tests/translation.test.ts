import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizePdfTextForTranslation, resolveTargetLanguage } from '../src/shared/translation';
import { validateAiBaseUrl } from '../src/main/translation/translation-providers';
import { TranslationService, type TranslationVault } from '../src/main/translation/translation';

function makeVault(available = true): TranslationVault {
  return {
    available: async () => available,
    encrypt: async text => Buffer.from('enc:' + text, 'utf8'),
    decrypt: async bytes => {
      const str = Buffer.from(bytes).toString('utf8');
      if (!str.startsWith('enc:')) throw new Error('corrupt');
      return str.slice(4);
    },
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('normalizePdfTextForTranslation rejoins PDF hyphenated wraps and preserves paragraphs', () => {
  const raw = 'Hydraulic fractur-\ning is widely used in shale gas.\nIt improves re-\ncovery.\n\n第二段中文\n无缝衔接。';
  assert.equal(
    normalizePdfTextForTranslation(raw),
    'Hydraulic fracturing is widely used in shale gas. It improves recovery.\n\n第二段中文无缝衔接。',
  );
  assert.equal(normalizePdfTextForTranslation('  \ufffd\u00ad  '), '');
});

test('resolveTargetLanguage detects Chinese vs English automatically and respects explicit overrides', () => {
  assert.equal(resolveTargetLanguage('Hydraulic fracturing forecasting', 'auto'), 'zh');
  assert.equal(resolveTargetLanguage('页岩气压裂井口压力预测模型', 'auto'), 'en');
  assert.equal(resolveTargetLanguage('页岩气压裂', 'zh'), 'zh');
  assert.equal(resolveTargetLanguage('shale gas', 'en'), 'en');
});

test('validateAiBaseUrl enforces https or loopback http only', () => {
  assert.equal(validateAiBaseUrl('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1');
  assert.equal(validateAiBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
  assert.equal(validateAiBaseUrl('http://localhost:11434/v1'), 'http://localhost:11434/v1');
  assert.throws(() => validateAiBaseUrl('http://evil.example.com/v1'));
  assert.throws(() => validateAiBaseUrl('file:///etc/passwd'));
  assert.throws(() => validateAiBaseUrl('https://user:pass@api.openai.com/v1'));
});

test('TranslationService supports DeepL Free/Pro routing, encrypted storage, caching and restart persistence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-translation-'));
  const calls: Array<{ url: string; headers: Record<string, string>; body?: string }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === 'object' && !Array.isArray(init.headers)) {
      for (const [k, v] of Object.entries(init.headers)) headers[k.toLowerCase()] = String(v);
    }
    calls.push({ url, headers, body: typeof init?.body === 'string' ? init.body : undefined });
    return jsonResponse({ translations: [{ text: '水力压裂提升采收率。' }] });
  };

  try {
    let service = new TranslationService(dir, { vault: makeVault(true), fetchImpl: fakeFetch });
    const initial = await service.settings();
    assert.equal(initial.providers.deepl.configured, false);
    assert.equal(initial.providers.google.configured, true);

    // Save DeepL Free key (:fx)
    const updated = await service.updateSettings({
      defaultProvider: 'deepl',
      provider: 'deepl',
      config: { apiKey: 'test-deepl-free-key:fx' },
    });
    assert.equal(updated.defaultProvider, 'deepl');
    assert.equal(updated.providers.deepl.configured, true);
    assert.ok(!JSON.stringify(updated).includes('test-deepl-free-key'));

    const res1 = await service.translate({ text: 'Hydraulic fractur-\ning improves recovery.' });
    assert.equal(res1.provider, 'deepl');
    assert.equal(res1.cached, false);
    assert.equal(res1.translatedText, '水力压裂提升采收率。');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api-free.deepl.com/v2/translate');
    assert.equal(calls[0].headers.authorization, 'DeepL-Auth-Key test-deepl-free-key:fx');

    // Second call hits local SQLite cache with zero network requests
    const res2 = await service.translate({ text: 'Hydraulic fracturing improves recovery.' });
    assert.equal(res2.cached, true);
    assert.equal(res2.translatedText, '水力压裂提升采收率。');
    assert.equal(calls.length, 1);

    // Force refresh bypasses cache
    const res3 = await service.translate({ text: 'Hydraulic fracturing improves recovery.', forceRefresh: true });
    assert.equal(res3.cached, false);
    assert.equal(calls.length, 2);

    // Restart service: encrypted key & cache persist
    service.close();
    service = new TranslationService(dir, { vault: makeVault(true), fetchImpl: fakeFetch });
    const afterRestart = await service.settings();
    assert.equal(afterRestart.providers.deepl.configured, true);
    assert.equal(afterRestart.cacheCount, 1);
    const res4 = await service.translate({ text: 'Hydraulic fracturing improves recovery.' });
    assert.equal(res4.cached, true);
    assert.equal(calls.length, 2);

    // Switch to Pro key (no :fx) routes to api.deepl.com
    await service.updateSettings({ provider: 'deepl', config: { apiKey: 'test-deepl-pro-key' } });
    await service.translate({ text: 'Pro endpoint check', forceRefresh: true });
    assert.equal(calls[2].url, 'https://api.deepl.com/v2/translate');

    const cleared = service.clearCache();
    assert.equal(cleared, 2);
    assert.equal((await service.settings()).cacheCount, 0);
    service.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TranslationService supports DeepLX full URL endpoints with encrypted storage', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-translation-deeplx-'));
  const calls: Array<{ url: string; body?: string }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
    return jsonResponse({ code: 200, data: 'DeepLX 精准学术译文。' });
  };
  try {
    const service = new TranslationService(dir, { vault: makeVault(true), fetchImpl: fakeFetch });
    const updated = await service.updateSettings({
      defaultProvider: 'deepl',
      provider: 'deepl',
      config: { apiKey: 'https://api.deeplx.org/secret-token-xyz/translate' },
    });
    assert.equal(updated.providers.deepl.configured, true);
    assert.ok(!JSON.stringify(updated).includes('secret-token-xyz'));

    const res = await service.translate({ text: 'Wellhead pressure forecasting', provider: 'deepl' });
    assert.equal(res.translatedText, 'DeepLX 精准学术译文。');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.deeplx.org/secret-token-xyz/translate');
    assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), {
      text: 'Wellhead pressure forecasting',
      source_lang: 'auto',
      target_lang: 'ZH',
    });
    service.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TranslationService dispatches Google, Microsoft, Youdao, Baidu and OpenAI-compatible providers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-translation-multi-'));
  const seenUrls: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    seenUrls.push(url);
    if (url.startsWith('https://edge.microsoft.com/translate/translatetext')) {
      assert.equal(init?.body, JSON.stringify(['Edge free source']));
      return jsonResponse([{ translations: [{ text: '微软免费直连译文' }] }]);
    }
    if (url.startsWith('https://translate.googleapis.com/translate_a/single')) {
      return jsonResponse([[['谷歌译文', 'Google source']]]);
    }
    if (url.startsWith('https://api.cognitive.microsofttranslator.com/translate')) {
      return jsonResponse([{ translations: [{ text: '微软译文' }] }]);
    }
    if (url === 'https://openapi.youdao.com/api') {
      assert.ok(typeof init?.body === 'string' && init.body.includes('signType=v3'));
      return jsonResponse({ errorCode: '0', translation: ['有道译文'] });
    }
    if (url === 'https://fanyi-api.baidu.com/api/trans/vip/translate') {
      assert.ok(typeof init?.body === 'string' && init.body.includes('appid=baidu-app'));
      return jsonResponse({ trans_result: [{ src: 'test', dst: '百度译文' }] });
    }
    if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
      assert.ok(typeof init?.body === 'string' && init.body.includes('Shale Gas Paper'));
      return jsonResponse({ choices: [{ message: { content: '本地 Ollama 学术译文' } }] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  try {
    const service = new TranslationService(dir, { vault: makeVault(true), fetchImpl: fakeFetch });

    // 0. Microsoft Edge free zero-config channel (default out-of-the-box)
    const me = await service.translate({ text: 'Edge free source' });
    assert.equal(me.provider, 'microsoft');
    assert.equal(me.translatedText, '微软免费直连译文');

    // 1. Google public zero-config
    const g = await service.translate({ text: 'Google source', provider: 'google' });
    assert.equal(g.translatedText, '谷歌译文');

    // 2. Microsoft Azure Translator (with key)
    await service.updateSettings({ provider: 'microsoft', config: { apiKey: 'ms-key', region: 'eastasia' } });
    const m = await service.translate({ text: 'Microsoft source', provider: 'microsoft' });
    assert.equal(m.translatedText, '微软译文');

    // 3. Youdao v3
    await service.updateSettings({ provider: 'youdao', config: { appId: 'yd-app', apiSecret: 'yd-secret' } });
    const y = await service.translate({ text: 'Youdao source', provider: 'youdao' });
    assert.equal(y.translatedText, '有道译文');

    // 4. Baidu
    await service.updateSettings({ provider: 'baidu', config: { appId: 'baidu-app', apiSecret: 'baidu-secret' } });
    const b = await service.translate({ text: 'Baidu source', provider: 'baidu' });
    assert.equal(b.translatedText, '百度译文');

    // 5. Local Ollama (no API key needed!) with paper context & explain mode
    await service.updateSettings({
      provider: 'openai-compatible',
      config: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', usePaperContext: true },
    });
    const ai = await service.translate({
      text: 'Attention-GNN module',
      provider: 'openai-compatible',
      aiMode: 'explain',
      paperTitle: 'Shale Gas Paper',
    });
    assert.equal(ai.translatedText, '本地 Ollama 学术译文');
    assert.equal(ai.aiMode, 'explain');

    assert.equal(seenUrls.length, 6);
    service.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TranslationService refuses saving secrets when secureStorage is unavailable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-translation-novault-'));
  try {
    const service = new TranslationService(dir, { vault: makeVault(false) });
    const state = await service.settings();
    assert.equal(state.secureStorageAvailable, false);
    await assert.rejects(() => service.updateSettings({ provider: 'deepl', config: { apiKey: 'secret:fx' } }), /系统安全存储不可用/);
    service.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
