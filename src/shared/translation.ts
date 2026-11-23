/** Shared contracts and text utilities for dual-track (traditional + AI) selection translation. */

export type TraditionalTranslationProvider = 'deepl' | 'google' | 'microsoft' | 'youdao' | 'baidu';
export type AiTranslationProvider = 'openai-compatible';
export type TranslationProviderId = TraditionalTranslationProvider | AiTranslationProvider;

export type TranslationTargetLang = 'auto' | 'zh' | 'en';
export type TranslationAiMode = 'translate' | 'explain';

export interface TranslationProviderMeta {
  id: TranslationProviderId;
  category: 'traditional' | 'ai';
  label: string;
  shortLabel: string;
  description: string;
  requiresKey: boolean;
}

export const TRANSLATION_PROVIDERS: readonly TranslationProviderMeta[] = [
  {
    id: 'deepl',
    category: 'traditional',
    label: 'DeepL / DeepLX',
    shortLabel: 'DeepL',
    description: '学术译文自然准确；支持 DeepL 官方 Key（Free/Pro）或直接粘贴 DeepLX 完整地址。',
    requiresKey: true,
  },
  {
    id: 'google',
    category: 'traditional',
    label: 'Google 翻译',
    shortLabel: 'Google',
    description: '免密钥公共通道开箱即用，也可选填 Cloud API Key。',
    requiresKey: false,
  },
  {
    id: 'microsoft',
    category: 'traditional',
    label: '微软翻译（免 Key / Azure）',
    shortLabel: '微软',
    description: '国内免代理免费直连开箱即用，也可选填 Azure 官方密钥。',
    requiresKey: false,
  },
  {
    id: 'youdao',
    category: 'traditional',
    label: '有道智云翻译',
    shortLabel: '有道',
    description: '国内直连低延迟，需 AppKey 与应用密钥。',
    requiresKey: true,
  },
  {
    id: 'baidu',
    category: 'traditional',
    label: '百度翻译开放平台',
    shortLabel: '百度',
    description: '国内直连免费额度高，需 AppID 与密钥。',
    requiresKey: true,
  },
  {
    id: 'openai-compatible',
    category: 'ai',
    label: 'AI 学术翻译（OpenAI 兼容）',
    shortLabel: 'AI 学术',
    description: '支持 DeepSeek / OpenAI / 硅基流动 / 本机 Ollama，懂论文术语并支持解释。',
    requiresKey: false,
  },
] as const;

export interface AiPreset {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  requiresKey: boolean;
}

export const AI_TRANSLATION_PRESETS: readonly AiPreset[] = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', requiresKey: true },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', requiresKey: true },
  { id: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct', requiresKey: true },
  { id: 'ollama', label: '本机 Ollama（离线）', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', requiresKey: false },
] as const;

export interface ProviderConfigStatus {
  configured: boolean;
  /** Non-secret public settings safe to render in the UI. */
  appId?: string;
  region?: string;
  baseUrl?: string;
  model?: string;
  usePaperContext?: boolean;
}

export interface TranslationSettings {
  defaultProvider: TranslationProviderId;
  targetLang: TranslationTargetLang;
  aiMode: TranslationAiMode;
  secureStorageAvailable: boolean;
  cacheCount: number;
  message?: string;
  providers: Record<TranslationProviderId, ProviderConfigStatus>;
}

export interface TranslationProviderConfigInput {
  /** Undefined keeps existing secret; empty string clears secret. */
  apiKey?: string;
  /** Secondary secret (Youdao AppSecret / Baidu SecretKey). Undefined keeps existing; empty clears. */
  apiSecret?: string;
  /** Public identifier (Youdao AppKey / Baidu AppID). */
  appId?: string;
  /** Azure Translator optional region (e.g. eastasia). */
  region?: string;
  /** OpenAI-compatible base URL (https or localhost http). */
  baseUrl?: string;
  /** OpenAI-compatible model name. */
  model?: string;
  /** Include current paper title for better academic terminology in AI mode. */
  usePaperContext?: boolean;
}

export interface TranslationSettingsPatch {
  defaultProvider?: TranslationProviderId;
  targetLang?: TranslationTargetLang;
  aiMode?: TranslationAiMode;
  provider?: TranslationProviderId;
  config?: TranslationProviderConfigInput;
}

export interface TranslationRequest {
  text: string;
  provider?: TranslationProviderId;
  targetLang?: TranslationTargetLang;
  aiMode?: TranslationAiMode;
  paperTitle?: string;
  forceRefresh?: boolean;
}

export interface TranslationResult {
  provider: TranslationProviderId;
  providerLabel: string;
  sourceText: string;
  translatedText: string;
  targetLang: 'zh' | 'en';
  aiMode?: TranslationAiMode;
  cached: boolean;
  durationMs: number;
}

export function isTranslationProviderId(value: unknown): value is TranslationProviderId {
  return typeof value === 'string' && TRANSLATION_PROVIDERS.some(item => item.id === value);
}

export function translationProviderMeta(id: TranslationProviderId): TranslationProviderMeta {
  return TRANSLATION_PROVIDERS.find(item => item.id === id) ?? TRANSLATION_PROVIDERS[0];
}

/**
 * Normalize raw PDF-copied text before sending to translation engines:
 * - rejoins hyphenated word wraps ("fractur-\ning" -> "fracturing")
 * - collapses single hard line breaks within paragraphs while keeping blank-line paragraph breaks
 * - strips PDF replacement glyphs and excess whitespace
 */
export function normalizePdfTextForTranslation(raw: string): string {
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u00ad/g, '')
    .replace(/\ufffd/g, '')
    .trim();
  if (!normalized) return '';

  // Rejoin English hyphenated line breaks: "fractur-\ning" -> "fracturing"
  const dehyphenated = normalized.replace(/([A-Za-z]{2,})-[ \t]*\n[ \t]*([a-z]{2,})/g, '$1$2');

  // Preserve intentional paragraph breaks (2+ newlines); flatten single line wraps inside paragraphs.
  const paragraphs = dehyphenated.split(/\n[ \t]*\n+/);
  return paragraphs
    .map(para => {
      const lines = para.split('\n').map(line => line.trim()).filter(Boolean);
      let joined = '';
      for (const line of lines) {
        if (!joined) {
          joined = line;
          continue;
        }
        const prevChar = joined[joined.length - 1] ?? '';
        const nextChar = line[0] ?? '';
        const cjkBoundary = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(prevChar)
          && /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(nextChar);
        joined += (cjkBoundary ? '' : ' ') + line;
      }
      return joined.replace(/[ \t]{2,}/g, ' ').trim();
    })
    .filter(Boolean)
    .join('\n\n');
}

/** Resolve 'auto' into 'zh' (for non-Chinese input) or 'en' (for predominantly Chinese input). */
export function resolveTargetLanguage(text: string, preference: TranslationTargetLang): 'zh' | 'en' {
  if (preference === 'zh' || preference === 'en') return preference;
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (cjk > 0 && cjk >= latin * 0.4) return 'en';
  return 'zh';
}
