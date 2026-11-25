import { randomUUID } from 'node:crypto';
import type { AgentApiProtocol, AgentImageAttachment, AgentReasoningEffort } from '../../shared/agent';

export function normalizeReasoningEffort(raw: unknown): AgentReasoningEffort {
  if (raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface LlmToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export type LlmMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: readonly AgentImageAttachment[] }
  | {
    role: 'assistant';
    content: string | null;
    tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  }
  | { role: 'tool'; tool_call_id: string; content: string };

function stripDataUrlPrefix(dataUrl: string): string {
  const idx = dataUrl.indexOf(',');
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

const ENDPOINT_SUFFIX_RE = /\/(?:chat\/completions|responses|messages|models)$/i;

export function normalizeAgentProtocol(raw: unknown): AgentApiProtocol {
  if (raw === 'openai-responses' || raw === 'anthropic-messages' || raw === 'openai-chat') {
    return raw;
  }
  return 'openai-chat';
}

export function resolveProtocolEndpoint(baseUrl: string, protocol: AgentApiProtocol): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (protocol === 'openai-responses') {
    if (/\/responses$/i.test(clean)) return clean;
    return clean.replace(ENDPOINT_SUFFIX_RE, '') + '/responses';
  }
  if (protocol === 'anthropic-messages') {
    if (/\/messages$/i.test(clean)) return clean;
    return clean.replace(ENDPOINT_SUFFIX_RE, '') + '/messages';
  }
  if (/\/chat\/completions$/i.test(clean)) return clean;
  return clean.replace(ENDPOINT_SUFFIX_RE, '') + '/chat/completions';
}

export function resolveModelsEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  return clean.replace(ENDPOINT_SUFFIX_RE, '') + '/models';
}

function safeJson(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function buildConnectionTestRequest(
  baseUrl: string,
  protocol: AgentApiProtocol,
  model: string,
  apiKey: string,
): { endpoint: string; headers: Record<string, string>; body: string } {
  const endpoint = resolveProtocolEndpoint(baseUrl, protocol);
  if (protocol === 'openai-responses') {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;
    return {
      endpoint,
      headers,
      body: JSON.stringify({
        model,
        max_output_tokens: 16,
        input: 'Reply OK.',
      }),
    };
  }
  if (protocol === 'anthropic-messages') {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (apiKey) headers['x-api-key'] = apiKey;
    return {
      endpoint,
      headers,
      body: JSON.stringify({
        model,
        max_tokens: 16,
        messages: [{ role: 'user', content: 'Reply OK.' }],
      }),
    };
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;
  return {
    endpoint,
    headers,
    body: JSON.stringify({
      model,
      max_tokens: 12,
      temperature: 0,
      messages: [{ role: 'user', content: 'Reply OK.' }],
    }),
  };
}

export function buildStreamingRequest(
  baseUrl: string,
  protocol: AgentApiProtocol,
  model: string,
  apiKey: string,
  temperature: number,
  messages: readonly LlmMessage[],
  tools: readonly LlmToolDefinition[] | null,
  reasoningEffort: AgentReasoningEffort = 'auto',
): { endpoint: string; headers: Record<string, string>; body: string } {
  const endpoint = resolveProtocolEndpoint(baseUrl, protocol);

  if (protocol === 'openai-responses') {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;
    const systemParts: string[] = [];
    const input: unknown[] = [];
    for (const msg of messages) {
      if (msg.role === 'system') {
        systemParts.push(msg.content);
      } else if (msg.role === 'user') {
        if (msg.images && msg.images.length > 0) {
          input.push({
            role: 'user',
            content: [
              { type: 'input_text', text: msg.content },
              ...msg.images.map(img => ({ type: 'input_image', image_url: img.dataUrl })),
            ],
          });
        } else {
          input.push({ role: 'user', content: msg.content });
        }
      } else if (msg.role === 'assistant') {
        if (msg.content) input.push({ role: 'assistant', content: msg.content });
        for (const tc of msg.tool_calls ?? []) {
          input.push({
            type: 'function_call',
            call_id: tc.id,
            name: tc.function.name,
            arguments: tc.function.arguments || '{}',
          });
        }
      } else if (msg.role === 'tool') {
        input.push({
          type: 'function_call_output',
          call_id: msg.tool_call_id,
          output: msg.content,
        });
      }
    }
    const respTools = tools && tools.length > 0
      ? tools.map(t => ({
        type: 'function',
        name: t.function.name,
        description: t.function.description,
        parameters: t.function.parameters,
      }))
      : undefined;
    return {
      endpoint,
      headers,
      body: JSON.stringify({
        model,
        ...(systemParts.length ? { instructions: systemParts.join('\n\n') } : {}),
        input,
        temperature,
        stream: true,
        ...(reasoningEffort !== 'auto' ? { reasoning: { effort: reasoningEffort, summary: 'auto' } } : {}),
        ...(respTools ? { tools: respTools } : {}),
      }),
    };
  }

  if (protocol === 'anthropic-messages') {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (apiKey) headers['x-api-key'] = apiKey;
    const systemParts: string[] = [];
    const outMessages: Array<{ role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> }> = [];

    for (const msg of messages) {
      if (msg.role === 'system') {
        systemParts.push(msg.content);
      } else if (msg.role === 'user') {
        if (msg.images && msg.images.length > 0) {
          outMessages.push({
            role: 'user',
            content: [
              ...msg.images.map(img => ({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: img.mimeType,
                  data: stripDataUrlPrefix(img.dataUrl),
                },
              })),
              { type: 'text', text: msg.content },
            ],
          });
        } else {
          outMessages.push({ role: 'user', content: msg.content });
        }
      } else if (msg.role === 'assistant') {
        const blocks: Array<Record<string, unknown>> = [];
        if (msg.content) blocks.push({ type: 'text', text: msg.content });
        for (const tc of msg.tool_calls ?? []) {
          const parsedInput = safeJson(tc.function.arguments);
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.function.name,
            input: parsedInput && typeof parsedInput === 'object' && !Array.isArray(parsedInput) ? parsedInput : {},
          });
        }
        if (blocks.length) outMessages.push({ role: 'assistant', content: blocks });
      } else if (msg.role === 'tool') {
        const block = { type: 'tool_result', tool_use_id: msg.tool_call_id, content: msg.content };
        const prev = outMessages[outMessages.length - 1];
        if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
          prev.content.push(block);
        } else {
          outMessages.push({ role: 'user', content: [block] });
        }
      }
    }

    const anthropicTools = tools && tools.length > 0
      ? tools.map(t => ({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters,
      }))
      : undefined;

    const thinkingBudget = reasoningEffort === 'low' ? 2048 : reasoningEffort === 'medium' ? 6144 : reasoningEffort === 'high' ? 12288 : 0;

    return {
      endpoint,
      headers,
      body: JSON.stringify({
        model,
        max_tokens: thinkingBudget > 0 ? thinkingBudget + 4096 : 4096,
        ...(thinkingBudget > 0
          ? { thinking: { type: 'enabled', budget_tokens: thinkingBudget } }
          : { temperature }),
        stream: true,
        ...(systemParts.length ? { system: systemParts.join('\n\n') } : {}),
        messages: outMessages,
        ...(anthropicTools ? { tools: anthropicTools } : {}),
      }),
    };
  }

  // Default: OpenAI Chat Completions
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;
  const openAiMessages = messages.map(msg => {
    if (msg.role === 'user' && msg.images && msg.images.length > 0) {
      return {
        role: 'user',
        content: [
          { type: 'text', text: msg.content },
          ...msg.images.map(img => ({
            type: 'image_url',
            image_url: { url: img.dataUrl, detail: 'high' },
          })),
        ],
      };
    }
    return msg;
  });
  return {
    endpoint,
    headers,
    body: JSON.stringify({
      model,
      temperature,
      stream: true,
      ...(reasoningEffort !== 'auto' ? { reasoning_effort: reasoningEffort } : {}),
      messages: openAiMessages,
      ...(tools && tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
    }),
  };
}

export async function readProtocolResponse(
  response: Response,
  protocol: AgentApiProtocol,
  onDelta: (delta: string) => void,
  onReasoningDelta?: (delta: string) => void,
): Promise<{ text: string; reasoning: string; toolCalls: LlmToolCall[] }> {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json') || !response.body) {
    const raw = await response.text();
    return parseNonStreamingJson(raw, protocol, onDelta, onReasoningDelta);
  }
  return parseSseStream(response.body, protocol, onDelta, onReasoningDelta);
}

function parseNonStreamingJson(
  raw: string,
  protocol: AgentApiProtocol,
  onDelta: (delta: string) => void,
  onReasoningDelta?: (delta: string) => void,
): { text: string; reasoning: string; toolCalls: LlmToolCall[] } {
  const parsed = safeJson(raw) as Record<string, unknown>;

  if (protocol === 'openai-responses') {
    let text = '';
    let reasoning = '';
    const toolCalls: LlmToolCall[] = [];
    const output = Array.isArray(parsed.output) ? parsed.output : [];
    for (let idx = 0; idx < output.length; idx++) {
      const item = output[idx] as Record<string, unknown>;
      if (item?.type === 'message' && Array.isArray(item.content)) {
        for (const part of item.content as Array<Record<string, unknown>>) {
          if (typeof part?.text === 'string') text += part.text;
        }
      } else if (item?.type === 'reasoning' && Array.isArray(item.summary)) {
        for (const part of item.summary as Array<Record<string, unknown>>) {
          if (typeof part?.text === 'string') reasoning += part.text;
        }
      } else if (item?.type === 'function_call' && typeof item.name === 'string') {
        toolCalls.push({
          id: typeof item.call_id === 'string' ? item.call_id : typeof item.id === 'string' ? item.id : `call_${idx}_${randomUUID().slice(0, 8)}`,
          name: item.name,
          arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}),
        });
      }
    }
    if (!text && typeof parsed.output_text === 'string') text = parsed.output_text;
    if (reasoning) onReasoningDelta?.(reasoning);
    if (text) onDelta(text);
    return { text, reasoning, toolCalls };
  }

  if (protocol === 'anthropic-messages') {
    let text = '';
    let reasoning = '';
    const toolCalls: LlmToolCall[] = [];
    const content = Array.isArray(parsed.content) ? parsed.content : [];
    for (let idx = 0; idx < content.length; idx++) {
      const block = content[idx] as Record<string, unknown>;
      if (block?.type === 'thinking' && typeof block.thinking === 'string') {
        reasoning += block.thinking;
      } else if (block?.type === 'text' && typeof block.text === 'string') {
        text += block.text;
      } else if (block?.type === 'tool_use' && typeof block.name === 'string') {
        toolCalls.push({
          id: typeof block.id === 'string' ? block.id : `toolu_${idx}_${randomUUID().slice(0, 8)}`,
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        });
      }
    }
    if (reasoning) onReasoningDelta?.(reasoning);
    if (text) onDelta(text);
    return { text, reasoning, toolCalls };
  }

  const choices = parsed.choices as Array<{
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
    };
  }> | undefined;
  const msg = choices?.[0]?.message;
  const reasoning = typeof msg?.reasoning_content === 'string'
    ? msg.reasoning_content
    : typeof msg?.reasoning === 'string' ? msg.reasoning : '';
  const text = typeof msg?.content === 'string' ? msg.content : '';
  if (reasoning) onReasoningDelta?.(reasoning);
  if (text) onDelta(text);
  const toolCalls = (msg?.tool_calls ?? [])
    .filter(tc => tc.function?.name)
    .map((tc, idx) => ({
      id: tc.id || `call_${idx}_${randomUUID().slice(0, 8)}`,
      name: tc.function!.name!,
      arguments: tc.function?.arguments ?? '{}',
    }));
  return { text, reasoning, toolCalls };
}

async function parseSseStream(
  body: ReadableStream<Uint8Array>,
  protocol: AgentApiProtocol,
  onDelta: (delta: string) => void,
  onReasoningDelta?: (delta: string) => void,
): Promise<{ text: string; reasoning: string; toolCalls: LlmToolCall[] }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = '';
  let text = '';
  let reasoning = '';

  const chatToolMap = new Map<number, LlmToolCall>();
  const respToolMap = new Map<string, LlmToolCall>();
  const respToolOrder: string[] = [];
  const anthropicToolMap = new Map<number, LlmToolCall>();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        currentEvent = '';
        continue;
      }
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
        continue;
      }
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      const chunk = safeJson(payload) as Record<string, unknown>;
      const eventType = typeof chunk.type === 'string' ? chunk.type : currentEvent;

      if (protocol === 'openai-responses') {
        if ((eventType === 'response.reasoning_summary_text.delta' || eventType === 'response.reasoning_text.delta') && typeof chunk.delta === 'string' && chunk.delta.length > 0) {
          reasoning += chunk.delta;
          onReasoningDelta?.(chunk.delta);
        } else if (eventType === 'response.output_text.delta' && typeof chunk.delta === 'string' && chunk.delta.length > 0) {
          text += chunk.delta;
          onDelta(chunk.delta);
        } else if (eventType === 'response.output_item.added') {
          const item = chunk.item as Record<string, unknown> | undefined;
          if (item?.type === 'function_call') {
            const key = typeof item.id === 'string' ? item.id : String(chunk.output_index ?? respToolOrder.length);
            const callId = typeof item.call_id === 'string' ? item.call_id : key;
            if (!respToolMap.has(key)) respToolOrder.push(key);
            respToolMap.set(key, {
              id: callId,
              name: typeof item.name === 'string' ? item.name : '',
              arguments: typeof item.arguments === 'string' ? item.arguments : '',
            });
          }
        } else if (eventType === 'response.function_call_arguments.delta' && typeof chunk.delta === 'string') {
          const key = typeof chunk.item_id === 'string' ? chunk.item_id : String(chunk.output_index ?? 0);
          const entry = respToolMap.get(key);
          if (entry) entry.arguments += chunk.delta;
        } else if (eventType === 'response.function_call_arguments.done' && typeof chunk.arguments === 'string') {
          const key = typeof chunk.item_id === 'string' ? chunk.item_id : String(chunk.output_index ?? 0);
          const entry = respToolMap.get(key);
          if (entry) entry.arguments = chunk.arguments;
        } else if (eventType === 'response.output_item.done') {
          const item = chunk.item as Record<string, unknown> | undefined;
          if (item?.type === 'function_call' && typeof item.name === 'string') {
            const key = typeof item.id === 'string' ? item.id : String(chunk.output_index ?? respToolOrder.length);
            const callId = typeof item.call_id === 'string' ? item.call_id : key;
            if (!respToolMap.has(key)) respToolOrder.push(key);
            respToolMap.set(key, {
              id: callId,
              name: item.name,
              arguments: typeof item.arguments === 'string' ? item.arguments : respToolMap.get(key)?.arguments ?? '{}',
            });
          }
        }
        continue;
      }

      if (protocol === 'anthropic-messages') {
        if (eventType === 'content_block_start') {
          const block = chunk.content_block as Record<string, unknown> | undefined;
          const idx = typeof chunk.index === 'number' ? chunk.index : anthropicToolMap.size;
          if (block?.type === 'tool_use' && typeof block.name === 'string') {
            anthropicToolMap.set(idx, {
              id: typeof block.id === 'string' ? block.id : `toolu_${idx}_${randomUUID().slice(0, 8)}`,
              name: block.name,
              arguments: '',
            });
          }
        } else if (eventType === 'content_block_delta') {
          const delta = chunk.delta as Record<string, unknown> | undefined;
          const idx = typeof chunk.index === 'number' ? chunk.index : 0;
          if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking.length > 0) {
            reasoning += delta.thinking;
            onReasoningDelta?.(delta.thinking);
          } else if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
            text += delta.text;
            onDelta(delta.text);
          } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            const entry = anthropicToolMap.get(idx);
            if (entry) entry.arguments += delta.partial_json;
          }
        }
        continue;
      }

      // OpenAI Chat Completions SSE
      const choices = chunk.choices as Array<{
        delta?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
        };
      }> | undefined;
      const delta = choices?.[0]?.delta;
      if (!delta) continue;
      const rChunk = typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string' ? delta.reasoning : '';
      if (rChunk.length > 0) {
        reasoning += rChunk;
        onReasoningDelta?.(rChunk);
      }
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        text += delta.content;
        onDelta(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const index = typeof tc.index === 'number' ? tc.index : 0;
          const entry = chatToolMap.get(index) ?? {
            id: tc.id || `call_${index}_${randomUUID().slice(0, 8)}`,
            name: '',
            arguments: '',
          };
          if (tc.id) entry.id = tc.id;
          if (tc.function?.name) entry.name += tc.function.name;
          if (tc.function?.arguments) entry.arguments += tc.function.arguments;
          chatToolMap.set(index, entry);
        }
      }
    }
  }

  if (protocol === 'openai-responses') {
    const toolCalls = respToolOrder
      .map(key => respToolMap.get(key)!)
      .filter(tc => tc && tc.name.length > 0)
      .map(tc => ({ ...tc, arguments: tc.arguments || '{}' }));
    return { text, reasoning, toolCalls };
  }

  if (protocol === 'anthropic-messages') {
    const toolCalls = [...anthropicToolMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, tc]) => ({ ...tc, arguments: tc.arguments || '{}' }))
      .filter(tc => tc.name.length > 0);
    return { text, reasoning, toolCalls };
  }

  const toolCalls = [...chatToolMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v)
    .filter(v => v.name.length > 0);
  return { text, reasoning, toolCalls };
}
