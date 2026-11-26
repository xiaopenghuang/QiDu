import { createHash, randomUUID } from 'node:crypto';
import type { TranslationAiMode, TranslationProviderId } from '../../shared/translation';

export interface ProviderCredentials {
  apiKey?: string;
  apiSecret?: string;
  appId?: string;
  region?: string;
  baseUrl?: string;
  model?: string;
  usePaperContext?: boolean;
}

export interface ProviderTranslateParams {
  provider: TranslationProviderId;
  text: string;
  targetLang: 'zh' | 'en';
  aiMode: TranslationAiMode;
  paperTitle?: string;
  credentials: ProviderCredentials;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
}

const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** Validate user-supplied OpenAI-compatible base URL: https everywhere, or http on loopback only. */
export function validateAiBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.length > 500 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('AI 接口地址格式无效');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('AI 接口地址不是有效的 URL');
  }
  const isLocalHttp = parsed.protocol === 'http:' && LOCAL_HTTP_HOSTS.has(parsed.hostname.toLowerCase());
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error('AI 接口仅允许 https:// 或本机 http://127.0.0.1 / localhost 地址');
  }
  if (parsed.username || parsed.password) {
    throw new Error('接口地址不要包含内嵌凭据');
  }
  return parsed.href.replace(/\/+$/, '');
}

async function readJsonSafely(response: Response): Promise<unknown> {
  const raw = await response.text();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function assertOk(response: Response, providerName: string, body?: unknown): void {
  if (response.ok) return;
  if (response.status === 401 || response.status === 403) {
    throw new Error(`${providerName} 鉴权失败（HTTP ${response.status}），请检查 API 密钥是否正确`);
  }
  if (response.status === 429) {
    throw new Error(`${providerName} 请求过于频繁或额度不足（HTTP 429），请稍后重试`);
  }
  if (response.status === 456) {
    throw new Error(`${providerName} 免费/账户翻译额度已用完（HTTP 456）`);
  }
  let detail = '';
  if (body && typeof body === 'object') {
    const obj = body as Record<string, unknown>;
    if (typeof obj.message === 'string') detail = obj.message.slice(0, 120);
    else if (obj.error && typeof obj.error === 'object' && 'message' in obj.error && typeof obj.error.message === 'string') {
      detail = obj.error.message.slice(0, 120);
    }
  }
  throw new Error(`${providerName} 请求失败（HTTP ${response.status}）${detail ? '：' + detail : ''}`);
}

export async function translateWithDeepL(params: ProviderTranslateParams): Promise<string> {
  const key = params.credentials.apiKey?.trim();
  if (!key) throw new Error('尚未配置 DeepL API Key 或 DeepLX 地址，请在「设置 → 划词翻译」中填写');
  const fetchFn = params.fetchImpl ?? fetch;

  // Support DeepLX full URL directly (e.g. https://api.deeplx.org/<key>/translate or http://127.0.0.1:1188/translate)
  if (/^https?:\/\//i.test(key)) {
    const endpoint = validateAiBaseUrl(key);
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: params.text,
        source_lang: 'auto',
        target_lang: params.targetLang === 'zh' ? 'ZH' : 'EN',
      }),
      signal: params.signal,
    });
    const data = await readJsonSafely(response);
    assertOk(response, 'DeepLX', data);
    if (data && typeof data === 'object') {
      const record = data as Record<string, unknown>;
      if (typeof record.code === 'number' && record.code !== 200) {
        throw new Error(`DeepLX 返回错误码 ${record.code}，请核对地址密钥或额度`);
      }
      if (typeof record.data === 'string' && record.data.trim()) {
        return record.data.trim();
      }
      if (Array.isArray(record.translations)) {
        const first = record.translations[0];
        if (first && typeof first === 'object' && 'text' in first && typeof first.text === 'string' && first.text.trim()) {
          return first.text.trim();
        }
      }
    }
    throw new Error('DeepLX 返回内容为空或格式异常');
  }

  const endpoint = key.endsWith(':fx')
    ? 'https://api-free.deepl.com/v2/translate'
    : 'https://api.deepl.com/v2/translate';
  const response = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'Authorization': 'DeepL-Auth-Key ' + key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text: [params.text],
      target_lang: params.targetLang === 'zh' ? 'ZH-HANS' : 'EN-US',
    }),
    signal: params.signal,
  });
  const data = await readJsonSafely(response);
  assertOk(response, 'DeepL', data);
  const translations = data && typeof data === 'object' && 'translations' in data && Array.isArray(data.translations)
    ? data.translations : null;
  const first = translations?.[0];
  const text = first && typeof first === 'object' && 'text' in first && typeof first.text === 'string' ? first.text.trim() : '';
  if (!text) throw new Error('DeepL 返回内容为空');
  return text;
}

export async function translateWithGoogle(params: ProviderTranslateParams): Promise<string> {
  const fetchFn = params.fetchImpl ?? fetch;
  const target = params.targetLang === 'zh' ? 'zh-CN' : 'en';
  const key = params.credentials.apiKey?.trim();
  if (key) {
    const url = new URL('https://translation.googleapis.com/language/translate/v2');
    url.searchParams.set('key', key);
    const response = await fetchFn(url.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: params.text, target, format: 'text' }),
      signal: params.signal,
    });
    const data = await readJsonSafely(response);
    assertOk(response, 'Google Cloud 翻译', data);
    const list = data && typeof data === 'object' && 'data' in data && data.data && typeof data.data === 'object'
      && 'translations' in data.data && Array.isArray(data.data.translations) ? data.data.translations : null;
    const first = list?.[0];
    const translated = first && typeof first === 'object' && 'translatedText' in first && typeof first.translatedText === 'string'
      ? first.translatedText.trim() : '';
    if (!translated) throw new Error('Google Cloud 翻译返回为空');
    return translated;
  }

  // Zero-config public Google Translate endpoint (subject to network/rate availability).
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', 'auto');
  url.searchParams.set('tl', target);
  url.searchParams.set('dt', 't');
  url.searchParams.set('q', params.text);
  const response = await fetchFn(url.href, {
    method: 'GET',
    headers: { 'Accept': 'application/json' },
    signal: params.signal,
  });
  const data = await readJsonSafely(response);
  assertOk(response, 'Google 翻译', data);
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('Google 翻译公共通道返回格式异常');
  }
  const chunks: string[] = [];
  for (const segment of data[0] as unknown[]) {
    if (Array.isArray(segment) && typeof segment[0] === 'string') chunks.push(segment[0]);
  }
  const joined = chunks.join('').trim();
  if (!joined) throw new Error('Google 翻译返回为空');
  return joined;
}

export async function translateWithMicrosoft(params: ProviderTranslateParams): Promise<string> {
  const key = params.credentials.apiKey?.trim();
  const fetchFn = params.fetchImpl ?? fetch;
  const to = params.targetLang === 'zh' ? 'zh-Hans' : 'en';
  if (key) {
    const url = new URL('https://api.cognitive.microsofttranslator.com/translate');
    url.searchParams.set('api-version', '3.0');
    url.searchParams.set('to', to);
    const headers: Record<string, string> = {
      'Ocp-Apim-Subscription-Key': key,
      'Content-Type': 'application/json',
    };
    const region = params.credentials.region?.trim();
    if (region) headers['Ocp-Apim-Subscription-Region'] = region;
    const response = await fetchFn(url.href, {
      method: 'POST',
      headers,
      body: JSON.stringify([{ Text: params.text }]),
      signal: params.signal,
    });
    const data = await readJsonSafely(response);
    assertOk(response, '微软翻译', data);
    const first = Array.isArray(data) ? data[0] : null;
    const translations = first && typeof first === 'object' && 'translations' in first && Array.isArray(first.translations)
      ? first.translations : null;
    const item = translations?.[0];
    const translated = item && typeof item === 'object' && 'text' in item && typeof item.text === 'string' ? item.text.trim() : '';
    if (!translated) throw new Error('微软翻译返回为空');
    return translated;
  }

  // Zero-config Microsoft Edge direct translator endpoint (no auth token, direct access in China).
  const url = new URL('https://edge.microsoft.com/translate/translatetext');
  url.searchParams.set('from', '');
  url.searchParams.set('to', to);
  url.searchParams.set('isEnterpriseClient', 'false');
  const response = await fetchFn(url.href, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([params.text]),
    signal: params.signal,
  });
  const data = await readJsonSafely(response);
  assertOk(response, '微软免费翻译', data);
  const first = Array.isArray(data) ? data[0] : null;
  const translations = first && typeof first === 'object' && 'translations' in first && Array.isArray(first.translations)
    ? first.translations : null;
  const item = translations?.[0];
  const translated = item && typeof item === 'object' && 'text' in item && typeof item.text === 'string' ? item.text.trim() : '';
  if (!translated) throw new Error('微软免费翻译返回为空');
  return translated;
}

function youdaoInput(text: string): string {
  return text.length <= 20 ? text : text.slice(0, 10) + String(text.length) + text.slice(-10);
}

export async function translateWithYoudao(params: ProviderTranslateParams): Promise<string> {
  const appKey = params.credentials.appId?.trim();
  const appSecret = params.credentials.apiSecret?.trim();
  if (!appKey || !appSecret) throw new Error('尚未完整配置有道翻译的 AppKey 与应用密钥');
  const fetchFn = params.fetchImpl ?? fetch;
  const salt = randomUUID();
  const curtime = String(Math.floor(Date.now() / 1000));
  const sign = createHash('sha256')
    .update(appKey + youdaoInput(params.text) + salt + curtime + appSecret)
    .digest('hex');
  const form = new URLSearchParams({
    q: params.text,
    from: 'auto',
    to: params.targetLang === 'zh' ? 'zh-CHS' : 'en',
    appKey,
    salt,
    sign,
    signType: 'v3',
    curtime,
  });
  const response = await fetchFn('https://openapi.youdao.com/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: params.signal,
  });
  const data = await readJsonSafely(response);
  assertOk(response, '有道翻译', data);
  if (!data || typeof data !== 'object') throw new Error('有道翻译返回格式异常');
  const record = data as Record<string, unknown>;
  if (record.errorCode !== '0') {
    throw new Error(`有道翻译返回错误码 ${String(record.errorCode ?? '未知')}，请核对应用配置与余额`);
  }
  const translated = Array.isArray(record.translation)
    ? record.translation.filter((item): item is string => typeof item === 'string').join('\n').trim()
    : '';
  if (!translated) throw new Error('有道翻译返回为空');
  return translated;
}

export async function translateWithBaidu(params: ProviderTranslateParams): Promise<string> {
  const appId = params.credentials.appId?.trim();
  const secretKey = params.credentials.apiSecret?.trim();
  if (!appId || !secretKey) throw new Error('尚未完整配置百度翻译的 AppID 与密钥');
  const fetchFn = params.fetchImpl ?? fetch;
  const salt = String(Date.now());
  const sign = createHash('md5').update(appId + params.text + salt + secretKey).digest('hex');
  const form = new URLSearchParams({
    q: params.text,
    from: 'auto',
    to: params.targetLang === 'zh' ? 'zh' : 'en',
    appid: appId,
    salt,
    sign,
  });
  const response = await fetchFn('https://fanyi-api.baidu.com/api/trans/vip/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: params.signal,
  });
  const data = await readJsonSafely(response);
  assertOk(response, '百度翻译', data);
  if (!data || typeof data !== 'object') throw new Error('百度翻译返回格式异常');
  const record = data as Record<string, unknown>;
  if (record.error_code && String(record.error_code) !== '52000') {
    throw new Error(`百度翻译返回错误码 ${String(record.error_code)}（${String(record.error_msg ?? '请检查配置')}）`);
  }
  const rows = Array.isArray(record.trans_result) ? record.trans_result : [];
  const translated = rows
    .map(row => (row && typeof row === 'object' && 'dst' in row && typeof row.dst === 'string' ? row.dst : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
  if (!translated) throw new Error('百度翻译返回为空');
  return translated;
}

export async function translateWithOpenAiCompatible(params: ProviderTranslateParams): Promise<string> {
  const baseUrlRaw = params.credentials.baseUrl?.trim() || 'https://api.deepseek.com/v1';
  const baseUrl = validateAiBaseUrl(baseUrlRaw);
  const model = params.credentials.model?.trim() || 'deepseek-chat';
  const key = params.credentials.apiKey?.trim() ?? '';
  const parsed = new URL(baseUrl);
  const isLocal = LOCAL_HTTP_HOSTS.has(parsed.hostname.toLowerCase());
  if (!key && !isLocal) {
    throw new Error('尚未配置 AI 接口 API Key，请在「设置 → 划词翻译」中填写（本机 Ollama 可留空）');
  }
  const fetchFn = params.fetchImpl ?? fetch;
  const targetName = params.targetLang === 'zh' ? '简体中文' : 'academic English';
  const contextNote = params.credentials.usePaperContext !== false && params.paperTitle?.trim()
    ? `\n当前论文题名（仅供参考学科术语语境）：${params.paperTitle.trim().slice(0, 220)}`
    : '';
  const systemPrompt = params.aiMode === 'explain'
    ? `你是一位严谨的科研文献阅读助手。请先将用户选中的论文片段准确翻译为${targetName}，再换行用 1–3 条简明要点解释其中的关键专业术语、方法或含义。保持简洁客观，不编造原文未给出的结论。${contextNote}`
    : `你是一位严谨的学术论文翻译助手。请将用户选中的学术片段准确、自然地翻译为${targetName}。保留数学符号、变量名、缩写与引用编号，仅输出译文，不要附加多余寒暄或解释。${contextNote}`;

  const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : baseUrl + '/chat/completions';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers['Authorization'] = 'Bearer ' + key;
  const response = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: params.text },
      ],
    }),
    signal: params.signal,
  });
  const data = await readJsonSafely(response);
  assertOk(response, 'AI 学术翻译', data);
  const choices = data && typeof data === 'object' && 'choices' in data && Array.isArray(data.choices) ? data.choices : null;
  const first = choices?.[0];
  const message = first && typeof first === 'object' && 'message' in first && first.message && typeof first.message === 'object'
    ? first.message as Record<string, unknown> : null;
  const content = typeof message?.content === 'string' ? message.content.trim() : '';
  if (!content) throw new Error('AI 接口未返回有效译文');
  return content;
}

export async function dispatchProviderTranslation(params: ProviderTranslateParams): Promise<string> {
  switch (params.provider) {
    case 'deepl': return translateWithDeepL(params);
    case 'google': return translateWithGoogle(params);
    case 'microsoft': return translateWithMicrosoft(params);
    case 'youdao': return translateWithYoudao(params);
    case 'baidu': return translateWithBaidu(params);
    case 'openai-compatible': return translateWithOpenAiCompatible(params);
  }
}
