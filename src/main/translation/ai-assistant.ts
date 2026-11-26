import { createHash } from 'node:crypto';
import { extractCitedPages, selectGroundedPages, type AiAssistantRequest, type AiAssistantResult } from '../../shared/ai-assistant';
import { validateAiBaseUrl, type ProviderCredentials } from './translation-providers';

const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const MAX_PAGES = 400;
const AI_ASSISTANT_TIMEOUT_MS = 45000;

export interface AiAssistantDeps {
  getAiCredentials(): Promise<ProviderCredentials>;
  getCache(key: string): string | null;
  setCache(key: string, value: string): void;
  fetchImpl?: typeof fetch;
}

export async function runGroundedAiAssistant(rawRequest: unknown, deps: AiAssistantDeps): Promise<AiAssistantResult> {
  if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) {
    throw new Error('AI 助手请求参数无效');
  }
  const req = rawRequest as AiAssistantRequest;
  const kind = req.kind === 'overview' || req.kind === 'qa' ? req.kind : null;
  if (!kind) throw new Error('不支持的 AI 助手模式');
  const paperTitle = typeof req.paperTitle === 'string' ? req.paperTitle.trim().slice(0, 240) : '';
  const sha256 = typeof req.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(req.sha256) ? req.sha256.toLowerCase() : '';
  const question = typeof req.question === 'string' ? req.question.trim().slice(0, 800) : '';
  if (kind === 'qa' && !question) throw new Error('请输入你想基于本篇论文提问的问题');
  if (!Array.isArray(req.pages) || req.pages.length === 0) {
    throw new Error('当前 PDF 未提取到可读正文，无法进行 AI 速览或问答（扫描件暂不提供 OCR）');
  }

  const boundedPages = req.pages.slice(0, MAX_PAGES);
  const selected = selectGroundedPages(boundedPages, kind, question, 16000);
  if (!selected.length) {
    throw new Error('当前 PDF 没有可提取的正文文本，无法生成溯源回答');
  }

  const credentials = await deps.getAiCredentials();
  const baseUrl = validateAiBaseUrl(credentials.baseUrl?.trim() || 'https://api.deepseek.com/v1');
  const model = credentials.model?.trim() || 'deepseek-chat';
  const apiKey = credentials.apiKey?.trim() ?? '';
  const isLocal = LOCAL_HTTP_HOSTS.has(new URL(baseUrl).hostname.toLowerCase());
  if (!apiKey && !isLocal) {
    throw new Error('尚未配置 AI 模型密钥，请先在「设置 → 划词翻译引擎 → AI 学术」中配置 DeepSeek / OpenAI / 硅基流动或本机 Ollama');
  }

  const maxPage = boundedPages.reduce((acc, item) => Math.max(acc, Number.isInteger(item.page) ? item.page : 1), 1);
  const cacheKey = sha256
    ? createHash('sha256').update(JSON.stringify(['ai-assistant-v1', sha256, kind, model, kind === 'qa' ? question : ''])).digest('hex')
    : '';
  const started = Date.now();

  if (cacheKey && req.forceRefresh !== true) {
    const cached = deps.getCache(cacheKey);
    if (cached) {
      return {
        kind,
        answer: cached,
        citedPages: extractCitedPages(cached, maxPage),
        model,
        cached: true,
        durationMs: Date.now() - started,
        pagesUsed: selected.length,
      };
    }
  }

  const contextBlock = selected.map(p => `[第 ${p.page} 页]\n${p.text}`).join('\n\n');
  const systemPrompt = kind === 'overview'
    ? '你是一位严谨的科研文献阅读助手。请严格根据提供的论文原文切片，用简体中文输出结构化论文速览，包含：\n1. **研究问题与背景**\n2. **核心方法与创新点**\n3. **主要实验与结论**\n4. **局限与适用范围（如原文未提及则明确说明）**\n每条核心论断后必须用 [p.页码] 标注原文页码出处（例如 [p.1]、[p.6]），严禁编造原文未给出的数字或结论。'
    : '你是一位严谨的科研文献问答助手。请严格基于提供的论文原文切片，用简体中文准确、简洁地回答用户问题。所有结论和数据必须在句末用 [p.页码] 标注对应出处页码（例如 [p.3]）。如果提供的原文切片中没有直接证据，请坦诚说明未在原文中找到对应信息，严禁臆造。';
  const userPrompt = kind === 'overview'
    ? `论文题名：${paperTitle || '未命名文献'}\n\n以下是从该 PDF 本地提取的原文切片：\n\n${contextBlock}\n\n请生成带 [p.页码] 溯源标注的结构化速览。`
    : `论文题名：${paperTitle || '未命名文献'}\n\n以下是从该 PDF 本地检索到的相关页原文切片：\n\n${contextBlock}\n\n用户问题：${question}`;

  const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : baseUrl + '/chat/completions';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_ASSISTANT_TIMEOUT_MS);
  const fetchFn = deps.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });
    const rawText = await response.text();
    let parsed: unknown = null;
    try { parsed = rawText ? JSON.parse(rawText) : null; } catch { parsed = null; }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error(`AI 服务鉴权失败（HTTP ${response.status}），请检查 AI API Key 是否正确`);
      }
      if (response.status === 429) {
        throw new Error('AI 服务请求频率超限或余额不足（HTTP 429），请稍后重试');
      }
      throw new Error(`AI 助手请求失败（HTTP ${response.status}）`);
    }
    const choices = parsed && typeof parsed === 'object' && 'choices' in parsed && Array.isArray(parsed.choices) ? parsed.choices : null;
    const first = choices?.[0];
    const message = first && typeof first === 'object' && 'message' in first && first.message && typeof first.message === 'object'
      ? first.message as Record<string, unknown> : null;
    const answer = typeof message?.content === 'string' ? message.content.trim() : '';
    if (!answer) throw new Error('AI 助手未返回有效内容');
    if (cacheKey) deps.setCache(cacheKey, answer);
    return {
      kind,
      answer,
      citedPages: extractCitedPages(answer, maxPage),
      model,
      cached: false,
      durationMs: Date.now() - started,
      pagesUsed: selected.length,
    };
  } catch (cause) {
    if (controller.signal.aborted) {
      throw new Error(`AI 助手响应超时（>${Math.round(AI_ASSISTANT_TIMEOUT_MS / 1000)}s），请重试或更换更快的模型`);
    }
    if (cause instanceof Error && /AI|密钥|HTTP|配置|有效|超时|地址/.test(cause.message)) {
      throw cause;
    }
    throw new Error('AI 助手连接失败，请检查网络、代理或接口地址后重试');
  } finally {
    clearTimeout(timer);
  }
}
