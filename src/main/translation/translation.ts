import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  isTranslationProviderId,
  normalizePdfTextForTranslation,
  resolveTargetLanguage,
  TRANSLATION_PROVIDERS,
  translationProviderMeta,
  type ProviderConfigStatus,
  type TranslationAiMode,
  type TranslationProviderConfigInput,
  type TranslationProviderId,
  type TranslationRequest,
  type TranslationResult,
  type TranslationSettings,
  type TranslationSettingsPatch,
  type TranslationTargetLang,
} from '../../shared/translation';
import type { DocTranslatedBlock, DocTranslationEngineId, DocTranslationRecord, SaveDocTranslationPageInput } from '../../shared/doc-translation';
import { dispatchProviderTranslation, validateAiBaseUrl, type ProviderCredentials } from './translation-providers';

export interface TranslationVault {
  available: () => Promise<boolean>;
  encrypt: (text: string) => Promise<Uint8Array>;
  decrypt: (bytes: Uint8Array) => Promise<string>;
}

export interface TranslationServiceOptions {
  vault: TranslationVault;
  fetchImpl?: typeof fetch;
}

interface StoredPublicConfig {
  appId?: string;
  region?: string;
  baseUrl?: string;
  model?: string;
  usePaperContext?: boolean;
}

const MAX_TRANSLATE_CHARS = 4500;
const MAX_CACHE_ENTRIES = 2000;
const DEFAULT_TIMEOUT_MS = 18000;
const AI_TIMEOUT_MS = 65000;

function validSecret(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length > 512) throw new Error(`${label}长度无效（最多 512 字符）`);
  if (value !== '' && !/^[\x21-\x7e]+$/.test(value)) throw new Error(`${label}应为不含空格的可打印字符`);
  return value;
}

function validPublicField(value: unknown, label: string, max = 200): string {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${label}格式无效`);
  }
  return value.trim();
}

function parsePublicConfig(raw: unknown): StoredPublicConfig {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const obj = parsed as Record<string, unknown>;
    return {
      ...(typeof obj.appId === 'string' ? { appId: obj.appId } : {}),
      ...(typeof obj.region === 'string' ? { region: obj.region } : {}),
      ...(typeof obj.baseUrl === 'string' ? { baseUrl: obj.baseUrl } : {}),
      ...(typeof obj.model === 'string' ? { model: obj.model } : {}),
      ...(typeof obj.usePaperContext === 'boolean' ? { usePaperContext: obj.usePaperContext } : {}),
    };
  } catch {
    return {};
  }
}

function isLocalAiUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

/**
 * Local-first machine-bound translation settings (with OS-encrypted secrets) and SQLite cache.
 * Stored outside portable library backups, matching ResearchService architecture.
 */
export class TranslationService {
  private readonly db: DatabaseSync;
  private closed = false;
  private readonly inflight = new Set<AbortController>();

  constructor(dataDir: string, private readonly options: TranslationServiceOptions) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(join(dataDir, 'translation.sqlite'));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS prefs (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        default_provider TEXT NOT NULL DEFAULT 'microsoft',
        target_lang TEXT NOT NULL DEFAULT 'auto',
        ai_mode TEXT NOT NULL DEFAULT 'translate'
      );
      INSERT OR IGNORE INTO prefs(id, default_provider, target_lang, ai_mode) VALUES(1, 'microsoft', 'auto', 'translate');
      CREATE TABLE IF NOT EXISTS provider_configs (
        provider TEXT PRIMARY KEY,
        public_json TEXT NOT NULL DEFAULT '{}',
        key_cipher BLOB,
        secret_cipher BLOB
      );
      CREATE TABLE IF NOT EXISTS translation_cache (
        cache_key TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        target_lang TEXT NOT NULL,
        ai_mode TEXT NOT NULL,
        translated_text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS doc_translation_pages (
        sha256 TEXT NOT NULL,
        provider TEXT NOT NULL,
        target_lang TEXT NOT NULL,
        page INTEGER NOT NULL,
        blocks_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (sha256, provider, target_lang, page)
      );
      CREATE INDEX IF NOT EXISTS idx_doc_translation_sha ON doc_translation_pages(sha256, updated_at DESC);
    `);
  }

  private ensureOpen(): void {
    if (this.closed) throw new Error('翻译服务已关闭');
  }

  private async vaultAvailable(): Promise<boolean> {
    try {
      return await this.options.vault.available();
    } catch {
      return false;
    }
  }

  private getPrefs(): { defaultProvider: TranslationProviderId; targetLang: TranslationTargetLang; aiMode: TranslationAiMode } {
    const row = this.db.prepare('SELECT default_provider, target_lang, ai_mode FROM prefs WHERE id = 1').get();
    const defaultProvider = isTranslationProviderId(row?.default_provider) ? row.default_provider : 'microsoft';
    const targetLang: TranslationTargetLang = row?.target_lang === 'zh' || row?.target_lang === 'en' ? row.target_lang : 'auto';
    const aiMode: TranslationAiMode = row?.ai_mode === 'explain' ? 'explain' : 'translate';
    return { defaultProvider, targetLang, aiMode };
  }

  private getProviderRow(provider: TranslationProviderId): { publicConfig: StoredPublicConfig; keyCipher: Uint8Array | null; secretCipher: Uint8Array | null } {
    const row = this.db.prepare('SELECT public_json, key_cipher, secret_cipher FROM provider_configs WHERE provider = ?').get(provider);
    return {
      publicConfig: parsePublicConfig(row?.public_json),
      keyCipher: row?.key_cipher instanceof Uint8Array && row.key_cipher.byteLength > 0 ? row.key_cipher : null,
      secretCipher: row?.secret_cipher instanceof Uint8Array && row.secret_cipher.byteLength > 0 ? row.secret_cipher : null,
    };
  }

  private isConfigured(provider: TranslationProviderId, row: { publicConfig: StoredPublicConfig; keyCipher: Uint8Array | null; secretCipher: Uint8Array | null }): boolean {
    switch (provider) {
      case 'google':
      case 'microsoft':
        return true; // Both work zero-config via free channels, or with optional official API keys.
      case 'deepl':
        return row.keyCipher !== null;
      case 'youdao':
      case 'baidu':
        return Boolean(row.publicConfig.appId && row.secretCipher !== null);
      case 'openai-compatible':
        return row.keyCipher !== null || isLocalAiUrl(row.publicConfig.baseUrl);
    }
  }

  async settings(): Promise<TranslationSettings> {
    this.ensureOpen();
    const secureStorageAvailable = await this.vaultAvailable();
    this.ensureOpen();
    const prefs = this.getPrefs();
    const providers = {} as Record<TranslationProviderId, ProviderConfigStatus>;
    for (const meta of TRANSLATION_PROVIDERS) {
      const row = this.getProviderRow(meta.id);
      const pub = row.publicConfig;
      providers[meta.id] = {
        configured: this.isConfigured(meta.id, row),
        ...(pub.appId ? { appId: pub.appId } : {}),
        ...(pub.region ? { region: pub.region } : {}),
        ...(meta.id === 'openai-compatible'
          ? {
            baseUrl: pub.baseUrl ?? 'https://api.deepseek.com/v1',
            model: pub.model ?? 'deepseek-chat',
            usePaperContext: pub.usePaperContext !== false,
          }
          : {}),
      };
    }
    const cacheRow = this.db.prepare('SELECT COUNT(*) AS count FROM translation_cache').get();
    const cacheCount = typeof cacheRow?.count === 'number' ? cacheRow.count : 0;
    return {
      defaultProvider: prefs.defaultProvider,
      targetLang: prefs.targetLang,
      aiMode: prefs.aiMode,
      secureStorageAvailable,
      cacheCount,
      ...(!secureStorageAvailable ? { message: '系统安全存储不可用，无法保存付费引擎密钥；仍可使用 Google 公共通道或本机 Ollama。' } : {}),
      providers,
    };
  }

  async updateSettings(rawPatch: unknown): Promise<TranslationSettings> {
    this.ensureOpen();
    if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) throw new Error('翻译设置参数无效');
    const patch = rawPatch as TranslationSettingsPatch;
    const prefs = this.getPrefs();
    const nextProvider = patch.defaultProvider !== undefined
      ? (isTranslationProviderId(patch.defaultProvider) ? patch.defaultProvider : (() => { throw new Error('不支持的翻译引擎'); })())
      : prefs.defaultProvider;
    const nextTarget: TranslationTargetLang = patch.targetLang !== undefined
      ? (patch.targetLang === 'auto' || patch.targetLang === 'zh' || patch.targetLang === 'en' ? patch.targetLang : (() => { throw new Error('目标语言无效'); })())
      : prefs.targetLang;
    const nextAiMode: TranslationAiMode = patch.aiMode !== undefined
      ? (patch.aiMode === 'translate' || patch.aiMode === 'explain' ? patch.aiMode : (() => { throw new Error('AI 模式无效'); })())
      : prefs.aiMode;

    this.db.prepare('UPDATE prefs SET default_provider = ?, target_lang = ?, ai_mode = ? WHERE id = 1')
      .run(nextProvider, nextTarget, nextAiMode);

    if (patch.provider !== undefined && patch.config !== undefined) {
      if (!isTranslationProviderId(patch.provider)) throw new Error('不支持的翻译引擎');
      if (!patch.config || typeof patch.config !== 'object' || Array.isArray(patch.config)) throw new Error('引擎配置无效');
      await this.saveProviderConfig(patch.provider, patch.config);
    }
    return this.settings();
  }

  private async saveProviderConfig(provider: TranslationProviderId, input: TranslationProviderConfigInput): Promise<void> {
    const existing = this.getProviderRow(provider);
    const nextPublic: StoredPublicConfig = { ...existing.publicConfig };
    if (input.appId !== undefined) {
      const cleaned = validPublicField(input.appId, '应用 ID / AppKey', 160);
      if (cleaned) nextPublic.appId = cleaned; else delete nextPublic.appId;
    }
    if (input.region !== undefined) {
      const cleaned = validPublicField(input.region, '区域（Region）', 64);
      if (cleaned) nextPublic.region = cleaned; else delete nextPublic.region;
    }
    if (input.baseUrl !== undefined) {
      const cleaned = input.baseUrl.trim();
      if (cleaned) nextPublic.baseUrl = validateAiBaseUrl(cleaned);
      else delete nextPublic.baseUrl;
    }
    if (input.model !== undefined) {
      const cleaned = validPublicField(input.model, '模型名称', 120);
      if (cleaned) nextPublic.model = cleaned; else delete nextPublic.model;
    }
    if (input.usePaperContext !== undefined) {
      if (typeof input.usePaperContext !== 'boolean') throw new Error('上下文开关无效');
      nextPublic.usePaperContext = input.usePaperContext;
    }

    let nextKeyCipher = existing.keyCipher;
    let nextSecretCipher = existing.secretCipher;
    const needsVault = (input.apiKey !== undefined && input.apiKey !== '') || (input.apiSecret !== undefined && input.apiSecret !== '');
    if (needsVault && !await this.vaultAvailable()) {
      throw new Error('系统安全存储不可用，未保存密钥');
    }
    if (input.apiKey !== undefined) {
      const cleanKey = validSecret(input.apiKey, 'API Key');
      if (!cleanKey) nextKeyCipher = null;
      else {
        const encrypted = await this.options.vault.encrypt(cleanKey);
        this.ensureOpen();
        if (!encrypted.byteLength) throw new Error('系统加密失败，未保存 API Key');
        nextKeyCipher = encrypted;
      }
    }
    if (input.apiSecret !== undefined) {
      const cleanSecret = validSecret(input.apiSecret, '应用密钥');
      if (!cleanSecret) nextSecretCipher = null;
      else {
        const encrypted = await this.options.vault.encrypt(cleanSecret);
        this.ensureOpen();
        if (!encrypted.byteLength) throw new Error('系统加密失败，未保存应用密钥');
        nextSecretCipher = encrypted;
      }
    }

    this.db.prepare(`
      INSERT INTO provider_configs(provider, public_json, key_cipher, secret_cipher)
      VALUES(?, ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET
        public_json = excluded.public_json,
        key_cipher = excluded.key_cipher,
        secret_cipher = excluded.secret_cipher
    `).run(provider, JSON.stringify(nextPublic), nextKeyCipher, nextSecretCipher);
  }

  async getAiCredentialsForAssistant(): Promise<ProviderCredentials> {
    this.ensureOpen();
    return this.resolveCredentials('openai-compatible');
  }

  getAssistantCache(cacheKey: string): string | null {
    this.ensureOpen();
    const row = this.db.prepare('SELECT translated_text FROM translation_cache WHERE cache_key = ?').get(cacheKey);
    return typeof row?.translated_text === 'string' && row.translated_text ? row.translated_text : null;
  }

  setAssistantCache(cacheKey: string, answer: string): void {
    this.ensureOpen();
    this.storeCache(cacheKey, 'openai-compatible', 'zh', 'explain', answer);
  }

  clearCache(): number {
    this.ensureOpen();
    const before = this.db.prepare('SELECT COUNT(*) AS count FROM translation_cache').get();
    this.db.exec('DELETE FROM translation_cache');
    return typeof before?.count === 'number' ? before.count : 0;
  }

  private async resolveCredentials(provider: TranslationProviderId): Promise<ProviderCredentials> {
    const row = this.getProviderRow(provider);
    const creds: ProviderCredentials = { ...row.publicConfig };
    const needDecrypt = row.keyCipher !== null || row.secretCipher !== null;
    if (needDecrypt) {
      if (!await this.vaultAvailable()) throw new Error('系统安全存储不可用，无法读取已保存密钥');
      if (row.keyCipher) creds.apiKey = await this.options.vault.decrypt(row.keyCipher);
      if (row.secretCipher) creds.apiSecret = await this.options.vault.decrypt(row.secretCipher);
      this.ensureOpen();
    }
    return creds;
  }

  private cacheKey(provider: TranslationProviderId, targetLang: 'zh' | 'en', aiMode: TranslationAiMode, model: string | undefined, text: string): string {
    return createHash('sha256')
      .update(JSON.stringify([provider, targetLang, provider === 'openai-compatible' ? aiMode : 'translate', provider === 'openai-compatible' ? (model ?? '') : '', text]))
      .digest('hex');
  }

  async translate(rawRequest: unknown): Promise<TranslationResult> {
    this.ensureOpen();
    if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) throw new Error('翻译请求参数无效');
    const req = rawRequest as TranslationRequest;
    if (typeof req.text !== 'string') throw new Error('请选择需要翻译的文本');
    const sourceText = normalizePdfTextForTranslation(req.text);
    if (!sourceText) throw new Error('选中的内容为空，无法翻译');
    if (sourceText.length > MAX_TRANSLATE_CHARS) {
      throw new Error(`单次最多翻译 ${MAX_TRANSLATE_CHARS} 字符，请缩小选区后重试`);
    }

    const prefs = this.getPrefs();
    const provider: TranslationProviderId = req.provider !== undefined
      ? (isTranslationProviderId(req.provider) ? req.provider : (() => { throw new Error('不支持的翻译引擎'); })())
      : prefs.defaultProvider;
    const prefLang: TranslationTargetLang = req.targetLang !== undefined
      ? (req.targetLang === 'auto' || req.targetLang === 'zh' || req.targetLang === 'en' ? req.targetLang : (() => { throw new Error('目标语言无效'); })())
      : prefs.targetLang;
    const aiMode: TranslationAiMode = req.aiMode !== undefined
      ? (req.aiMode === 'translate' || req.aiMode === 'explain' ? req.aiMode : (() => { throw new Error('AI 模式无效'); })())
      : prefs.aiMode;
    const targetLang = resolveTargetLanguage(sourceText, prefLang);
    const paperTitle = typeof req.paperTitle === 'string' ? req.paperTitle.trim().slice(0, 240) : undefined;
    const forceRefresh = req.forceRefresh === true;

    const meta = translationProviderMeta(provider);
    const row = this.getProviderRow(provider);
    const key = this.cacheKey(provider, targetLang, aiMode, row.publicConfig.model, sourceText);
    const started = Date.now();

    if (!forceRefresh) {
      const cached = this.db.prepare('SELECT translated_text FROM translation_cache WHERE cache_key = ?').get(key);
      if (typeof cached?.translated_text === 'string' && cached.translated_text) {
        return {
          provider,
          providerLabel: meta.shortLabel,
          sourceText,
          translatedText: cached.translated_text,
          targetLang,
          ...(provider === 'openai-compatible' ? { aiMode } : {}),
          cached: true,
          durationMs: Date.now() - started,
        };
      }
    }

    const credentials = await this.resolveCredentials(provider);
    const controller = new AbortController();
    this.inflight.add(controller);
    const timeoutMs = provider === 'openai-compatible' ? AI_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const translatedText = await dispatchProviderTranslation({
        provider,
        text: sourceText,
        targetLang,
        aiMode,
        paperTitle,
        credentials,
        signal: controller.signal,
        fetchImpl: this.options.fetchImpl,
      });
      this.ensureOpen();
      this.storeCache(key, provider, targetLang, provider === 'openai-compatible' ? aiMode : 'translate', translatedText);
      return {
        provider,
        providerLabel: meta.shortLabel,
        sourceText,
        translatedText,
        targetLang,
        ...(provider === 'openai-compatible' ? { aiMode } : {}),
        cached: false,
        durationMs: Date.now() - started,
      };
    } catch (cause) {
      if (controller.signal.aborted) {
        throw new Error(`${meta.shortLabel} 请求超时（>${Math.round(timeoutMs / 1000)}s），请检查网络或更换引擎重试`);
      }
      if (cause instanceof Error) {
        // Avoid accidentally leaking credentials from low-level fetch errors.
        const msg = cause.message;
        if (msg.includes('API') || msg.includes('密钥') || msg.includes('HTTP') || msg.includes('错误码') || msg.includes('配置') || msg.includes('返回') || msg.includes('允许') || msg.includes('格式') || msg.includes('服务已关闭')) {
          throw cause;
        }
        throw new Error(`${meta.shortLabel} 连接失败，请检查网络、代理或接口地址后重试`);
      }
      throw new Error(`${meta.shortLabel} 翻译失败，请稍后重试`);
    } finally {
      clearTimeout(timer);
      this.inflight.delete(controller);
    }
  }

  private storeCache(cacheKey: string, provider: TranslationProviderId, targetLang: 'zh' | 'en', aiMode: TranslationAiMode, translatedText: string): void {
    this.db.prepare(`
      INSERT INTO translation_cache(cache_key, provider, target_lang, ai_mode, translated_text, created_at)
      VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        translated_text = excluded.translated_text,
        created_at = excluded.created_at
    `).run(cacheKey, provider, targetLang, aiMode, translatedText, new Date().toISOString());
    const countRow = this.db.prepare('SELECT COUNT(*) AS count FROM translation_cache').get();
    if (typeof countRow?.count === 'number' && countRow.count > MAX_CACHE_ENTRIES) {
      const excess = countRow.count - MAX_CACHE_ENTRIES;
      this.db.prepare('DELETE FROM translation_cache WHERE cache_key IN (SELECT cache_key FROM translation_cache ORDER BY created_at ASC LIMIT ?)').run(excess);
    }
  }

  getDocTranslation(sha256: string, provider?: DocTranslationEngineId, targetLang?: TranslationTargetLang): DocTranslationRecord | null {
    this.ensureOpen();
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('文献校验哈希无效');
    let activeProvider = provider;
    let activeTarget = targetLang;
    if (!activeProvider || !activeTarget) {
      const latest = this.db.prepare(`
        SELECT provider, target_lang
        FROM doc_translation_pages
        WHERE sha256 = ?
        ORDER BY updated_at DESC
        LIMIT 1
      `).get(sha256);
      if (!latest) return null;
      if (!activeProvider && (latest.provider === 'agent' || isTranslationProviderId(latest.provider))) {
        activeProvider = latest.provider as DocTranslationEngineId;
      }
      if (!activeTarget && (latest.target_lang === 'zh' || latest.target_lang === 'en' || latest.target_lang === 'auto')) {
        activeTarget = latest.target_lang;
      }
    }
    if (!activeProvider || !activeTarget) return null;
    const rows = this.db.prepare(`
      SELECT page, blocks_json, updated_at
      FROM doc_translation_pages
      WHERE sha256 = ? AND provider = ? AND target_lang = ?
      ORDER BY page ASC
    `).all(sha256, activeProvider, activeTarget);
    if (!rows.length) return null;
    const pages: Record<number, DocTranslatedBlock[]> = {};
    let latestUpdated = '';
    for (const row of rows) {
      const pageNum = Number(row.page);
      if (!Number.isInteger(pageNum) || pageNum < 1) continue;
      const updated = String(row.updated_at ?? '');
      if (updated > latestUpdated) latestUpdated = updated;
      try {
        const parsed = JSON.parse(String(row.blocks_json)) as unknown;
        if (Array.isArray(parsed)) {
          pages[pageNum] = parsed as DocTranslatedBlock[];
        }
      } catch { /* skip corrupt page entry */ }
    }
    return {
      sha256,
      provider: activeProvider,
      targetLang: activeTarget,
      pages,
      updatedAt: latestUpdated,
    };
  }

  saveDocTranslationPage(input: SaveDocTranslationPageInput): void {
    this.ensureOpen();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('全文译文保存参数无效');
    if (!/^[a-f0-9]{64}$/.test(input.sha256)) throw new Error('文献校验哈希无效');
    if (input.provider !== 'agent' && !isTranslationProviderId(input.provider)) throw new Error('翻译引擎无效');
    const targetLang: TranslationTargetLang = input.targetLang === 'zh' || input.targetLang === 'en' ? input.targetLang : 'auto';
    if (!Number.isInteger(input.page) || input.page < 1 || input.page > 10000) throw new Error('页码无效');
    if (!Array.isArray(input.blocks) || input.blocks.length > 200) throw new Error('译文版面块数据无效');
    const sanitized: DocTranslatedBlock[] = input.blocks.map((b, idx) => ({
      blockId: typeof b.blockId === 'string' && b.blockId.trim() ? b.blockId.trim().slice(0, 60) : `p${input.page}-b${idx + 1}`,
      page: input.page,
      kind: b.kind === 'heading' || b.kind === 'caption' ? b.kind : 'paragraph',
      column: b.column === 'left' || b.column === 'right' ? b.column : 'full',
      rect: {
        x: Math.max(0, Math.min(1, Number(b.rect?.x) || 0)),
        y: Math.max(0, Math.min(1, Number(b.rect?.y) || 0)),
        width: Math.max(0.01, Math.min(1, Number(b.rect?.width) || 0.1)),
        height: Math.max(0.005, Math.min(1, Number(b.rect?.height) || 0.02)),
      },
      fontSizeRatio: Math.max(0.004, Math.min(0.12, Number(b.fontSizeRatio) || 0.012)),
      lineCount: Math.max(1, Math.min(200, Math.floor(Number(b.lineCount) || 1))),
      sourceText: typeof b.sourceText === 'string' ? b.sourceText.slice(0, 4000) : '',
      translatedText: typeof b.translatedText === 'string' ? b.translatedText.slice(0, 4000) : '',
      ...(b.isReference ? { isReference: true } : {}),
    }));
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO doc_translation_pages(sha256, provider, target_lang, page, blocks_json, updated_at)
      VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(sha256, provider, target_lang, page) DO UPDATE SET
        blocks_json = excluded.blocks_json,
        updated_at = excluded.updated_at
    `).run(input.sha256, input.provider, targetLang, input.page, JSON.stringify(sanitized), now);
  }

  clearDocTranslation(sha256: string): number {
    this.ensureOpen();
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('文献校验哈希无效');
    const res = this.db.prepare('DELETE FROM doc_translation_pages WHERE sha256 = ?').run(sha256);
    return Number(res.changes ?? 0);
  }

  close(): void {
    if (this.closed) return;
    for (const controller of this.inflight) controller.abort();
    this.inflight.clear();
    this.closed = true;
    this.db.close();
  }
}
