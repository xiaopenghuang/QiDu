import { useEffect, useRef, useState } from 'react';
import type { QiduAPI, TranslationAiMode, TranslationProviderId, TranslationSettings as Settings, TranslationTargetLang } from '../../../shared/contracts';
import { AI_TRANSLATION_PRESETS, TRANSLATION_PROVIDERS, translationProviderMeta } from '../../../shared/translation';
import { HelpTip } from '../../components/HelpTip';

export function TranslationSettings({ api, disabled, embedded = false, onBusyChange }: { api: QiduAPI; disabled: boolean; embedded?: boolean; onBusyChange(value: boolean): void }) {
  const [expanded, setExpanded] = useState(embedded);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<'save' | 'clear' | 'test' | 'cache' | null>(null);
  const [activeProvider, setActiveProvider] = useState<TranslationProviderId>('deepl');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [appId, setAppId] = useState('');
  const [region, setRegion] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [model, setModel] = useState('deepseek-chat');
  const [usePaperContext, setUsePaperContext] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const [testOutput, setTestOutput] = useState('');
  const mounted = useRef(true);
  const lock = useRef(false);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const syncFields = (data: Settings, provider: TranslationProviderId) => {
    const cfg = data.providers[provider];
    setApiKey('');
    setApiSecret('');
    setAppId(cfg.appId ?? '');
    setRegion(cfg.region ?? '');
    setBaseUrl(cfg.baseUrl ?? 'https://api.deepseek.com/v1');
    setModel(cfg.model ?? 'deepseek-chat');
    setUsePaperContext(cfg.usePaperContext !== false);
  };

  useEffect(() => {
    if (!expanded) return;
    let ignore = false;
    setLoading(true); setMessage(''); setError(false); setTestOutput('');
    void api.translationSettings().then(data => {
      if (ignore) return;
      setSettings(data);
      const initial = data.defaultProvider;
      setActiveProvider(initial);
      syncFields(data, initial);
    }).catch(() => {
      if (!ignore) { setSettings(null); setError(true); setMessage('无法读取划词翻译配置，请重试。'); }
    }).finally(() => { if (!ignore) setLoading(false); });
    return () => { ignore = true; };
  }, [api, expanded]);

  const selectProviderTab = (provider: TranslationProviderId) => {
    setActiveProvider(provider);
    setMessage(''); setError(false); setTestOutput('');
    if (settings) syncFields(settings, provider);
  };

  const runAction = async (kind: 'save' | 'clear' | 'test' | 'cache', work: () => Promise<void>) => {
    if (disabled || loading || lock.current) return;
    lock.current = true; setSaving(kind); onBusyChange(true); setError(false); setMessage('');
    try { await work(); }
    catch (cause) {
      if (mounted.current) {
        setError(true);
        const msg = cause instanceof Error
          ? cause.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim()
          : '';
        setMessage(msg || '操作未完成，请重试。');
      }
    } finally {
      lock.current = false;
      if (mounted.current) setSaving(null);
      onBusyChange(false);
    }
  };

  const updateGlobalPrefs = (patch: { defaultProvider?: TranslationProviderId; targetLang?: TranslationTargetLang; aiMode?: TranslationAiMode }) => {
    void runAction('save', async () => {
      const updated = await api.updateTranslationSettings(patch);
      if (mounted.current) {
        setSettings(updated);
        setMessage('已更新默认划词翻译偏好。');
      }
    });
  };

  const saveCurrentProvider = () => {
    void runAction('save', async () => {
      const config: Record<string, unknown> = {};
      if (activeProvider === 'deepl' || activeProvider === 'google') {
        if (apiKey.trim()) config.apiKey = apiKey.trim();
      } else if (activeProvider === 'microsoft') {
        if (apiKey.trim()) config.apiKey = apiKey.trim();
        config.region = region.trim();
      } else if (activeProvider === 'youdao' || activeProvider === 'baidu') {
        config.appId = appId.trim();
        if (apiSecret.trim()) config.apiSecret = apiSecret.trim();
      } else if (activeProvider === 'openai-compatible') {
        config.baseUrl = baseUrl.trim();
        config.model = model.trim();
        config.usePaperContext = usePaperContext;
        if (apiKey.trim()) config.apiKey = apiKey.trim();
      }
      setApiKey(''); setApiSecret('');
      const updated = await api.updateTranslationSettings({
        defaultProvider: activeProvider,
        provider: activeProvider,
        config,
      });
      if (mounted.current) {
        setSettings(updated);
        syncFields(updated, activeProvider);
        setMessage(`已保存 ${translationProviderMeta(activeProvider).shortLabel} 配置并设为默认引擎。`);
      }
    });
  };

  const clearCurrentSecret = () => {
    void runAction('clear', async () => {
      setApiKey(''); setApiSecret('');
      const config = activeProvider === 'youdao' || activeProvider === 'baidu'
        ? { apiSecret: '' }
        : { apiKey: '' };
      const updated = await api.updateTranslationSettings({ provider: activeProvider, config });
      if (mounted.current) {
        setSettings(updated);
        setMessage(`已清除 ${translationProviderMeta(activeProvider).shortLabel} 保存的密钥。`);
      }
    });
  };

  const testCurrentProvider = () => {
    void runAction('test', async () => {
      setTestOutput('');
      const res = await api.translateText({
        text: 'Hydraulic fracturing improves shale gas recovery efficiency.',
        provider: activeProvider,
        targetLang: 'zh',
        forceRefresh: true,
      });
      if (mounted.current) {
        setTestOutput(`「${res.translatedText}」（${res.providerLabel} · ${res.durationMs}ms）`);
        setMessage('连通测试通过，可以直接在 PDF 阅读器中划词翻译。');
        const refreshed = await api.translationSettings();
        if (mounted.current) setSettings(refreshed);
      }
    });
  };

  const clearCache = () => {
    void runAction('cache', async () => {
      const removed = await api.clearTranslationCache();
      const refreshed = await api.translationSettings();
      if (mounted.current) {
        setSettings(refreshed);
        setMessage(`已清空本地翻译缓存（共 ${removed} 条）。`);
      }
    });
  };

  const blocked = disabled || loading || saving !== null;
  const activeMeta = translationProviderMeta(activeProvider);
  const activeStatus = settings?.providers[activeProvider];
  const traditionalProviders = TRANSLATION_PROVIDERS.filter(item => item.category === 'traditional');
  const aiProviders = TRANSLATION_PROVIDERS.filter(item => item.category === 'ai');

  const content = (
    <>
      {!embedded && (
        <p className="research-note">
          支持传统快速翻译（DeepL、Google、微软、有道、百度）与 AI 学术翻译；所有密钥经本机系统加密存储，译文自动本地缓存。
        </p>
      )}
      {loading && <p className="research-note" role="status">正在读取配置…</p>}
      {!loading && settings && (
        <>
          <div className="translation-global-row">
            <label>
              默认引擎
              <select
                aria-label="默认划词翻译引擎"
                disabled={blocked}
                value={settings.defaultProvider}
                onChange={event => updateGlobalPrefs({ defaultProvider: event.target.value as TranslationProviderId })}
              >
                <optgroup label="传统翻译（快速）">
                  {traditionalProviders.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.label}{settings.providers[item.id].configured ? '（已就绪）' : '（需配置）'}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="AI 学术翻译（懂术语与语境）">
                  {aiProviders.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.label}{settings.providers[item.id].configured ? '（已就绪）' : '（需配置）'}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
            <label>
              默认方向
              <select
                aria-label="默认翻译方向"
                disabled={blocked}
                value={settings.targetLang}
                onChange={event => updateGlobalPrefs({ targetLang: event.target.value as TranslationTargetLang })}
              >
                <option value="auto">智能中英互译</option>
                <option value="zh">始终译为中文</option>
                <option value="en">始终译为英文</option>
              </select>
            </label>
          </div>

          <div className="translation-provider-tabs" role="tablist" aria-label="配置具体翻译引擎">
            {TRANSLATION_PROVIDERS.map(item => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={activeProvider === item.id}
                className={'translation-provider-pill' + (activeProvider === item.id ? ' is-active' : '')}
                disabled={blocked}
                onClick={() => selectProviderTab(item.id)}
              >
                <span className={'translation-status-dot' + (settings.providers[item.id].configured ? ' is-ready' : '')} aria-hidden="true" />
                <span>{item.shortLabel}</span>
              </button>
            ))}
          </div>

          <form
            className="translation-provider-form"
            aria-label={activeMeta.label + '配置'}
            onSubmit={event => { event.preventDefault(); saveCurrentProvider(); }}
          >
            <p className="research-note translation-provider-desc">
              <strong>{activeMeta.label}</strong>：{activeMeta.description}
              {' '}状态：{activeStatus?.configured ? '已就绪' : '尚未配置'}。
            </p>

            {activeProvider === 'deepl' && (
              <label>
                DeepL API Key 或 DeepLX 完整地址
                <input
                  type="password"
                  aria-label="DeepL API Key"
                  value={apiKey}
                  maxLength={512}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={blocked || !settings.secureStorageAvailable}
                  placeholder={activeStatus?.configured ? '输入新 Key 或 DeepLX 地址以替换（已加密保存，不回显）' : '官方 Key（...:fx）或 https://api.deeplx.org/你的key/translate'}
                  onChange={event => setApiKey(event.target.value)}
                />
              </label>
            )}

            {activeProvider === 'google' && (
              <label>
                Google Cloud API Key（可选）
                <input
                  type="password"
                  aria-label="Google Cloud API Key"
                  value={apiKey}
                  maxLength={512}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={blocked || !settings.secureStorageAvailable}
                  placeholder="留空则默认使用免费公共通道；填写后走官方 Cloud v2 接口"
                  onChange={event => setApiKey(event.target.value)}
                />
              </label>
            )}

            {activeProvider === 'microsoft' && (
              <div className="translation-field-grid">
                <label>
                  Azure Subscription Key（可选）
                  <input
                    type="password"
                    aria-label="微软翻译密钥"
                    value={apiKey}
                    maxLength={512}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={blocked || !settings.secureStorageAvailable}
                    placeholder={activeStatus?.configured ? '留空默认用免 Key 通道；填入则走 Azure 官方接口' : '输入 Azure Translator Key'}
                    onChange={event => setApiKey(event.target.value)}
                  />
                </label>
                <label>
                  服务区域（Region，可选）
                  <input
                    type="text"
                    aria-label="微软翻译区域"
                    value={region}
                    maxLength={64}
                    disabled={blocked}
                    placeholder="如 eastasia（Global 资源留空）"
                    onChange={event => setRegion(event.target.value)}
                  />
                </label>
              </div>
            )}

            {(activeProvider === 'youdao' || activeProvider === 'baidu') && (
              <div className="translation-field-grid">
                <label>
                  {activeProvider === 'youdao' ? '应用 ID（AppKey）' : '百度 AppID'}
                  <input
                    type="text"
                    aria-label={activeProvider === 'youdao' ? '有道 AppKey' : '百度 AppID'}
                    value={appId}
                    maxLength={160}
                    disabled={blocked}
                    placeholder={activeProvider === 'youdao' ? '输入有道应用 ID' : '输入百度翻译 AppID'}
                    onChange={event => setAppId(event.target.value)}
                  />
                </label>
                <label>
                  {activeProvider === 'youdao' ? '应用密钥（AppSecret）' : '百度密钥（SecretKey）'}
                  <input
                    type="password"
                    aria-label={activeProvider === 'youdao' ? '有道应用密钥' : '百度密钥'}
                    value={apiSecret}
                    maxLength={512}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={blocked || !settings.secureStorageAvailable}
                    placeholder={activeStatus?.configured ? '输入新密钥以替换（已加密保存）' : '输入应用密钥'}
                    onChange={event => setApiSecret(event.target.value)}
                  />
                </label>
              </div>
            )}

            {activeProvider === 'openai-compatible' && (
              <>
                <div className="translation-ai-presets" role="group" aria-label="AI 翻译快捷预设">
                  {AI_TRANSLATION_PRESETS.map(preset => (
                    <button
                      key={preset.id}
                      type="button"
                      className="translation-preset-btn"
                      disabled={blocked}
                      onClick={() => { setBaseUrl(preset.baseUrl); setModel(preset.model); }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div className="translation-field-grid">
                  <label>
                    接口地址（Base URL）
                    <input
                      type="url"
                      aria-label="AI 接口地址"
                      value={baseUrl}
                      maxLength={500}
                      disabled={blocked}
                      placeholder="https://api.deepseek.com/v1"
                      onChange={event => setBaseUrl(event.target.value)}
                    />
                  </label>
                  <label>
                    模型名称（Model）
                    <input
                      type="text"
                      aria-label="AI 模型名称"
                      value={model}
                      maxLength={120}
                      disabled={blocked}
                      placeholder="deepseek-chat / gpt-4o-mini / qwen2.5:7b"
                      onChange={event => setModel(event.target.value)}
                    />
                  </label>
                </div>
                <label>
                  API Key（本机 Ollama 可留空）
                  <input
                    type="password"
                    aria-label="AI API Key"
                    value={apiKey}
                    maxLength={512}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={blocked || !settings.secureStorageAvailable}
                    placeholder={activeStatus?.configured ? '输入新 Key 以替换（已加密保存）' : '输入 API Key（sk-...）'}
                    onChange={event => setApiKey(event.target.value)}
                  />
                </label>
                <label className="translation-checkbox">
                  <input
                    type="checkbox"
                    checked={usePaperContext}
                    disabled={blocked}
                    onChange={event => setUsePaperContext(event.target.checked)}
                  />
                  <span>附带当前论文题名作为学科术语语境（提升专业名词准确度）</span>
                </label>
              </>
            )}

            <div className="research-actions">
              <button type="submit" className="primary" disabled={blocked}>
                {saving === 'save' ? '正在保存…' : '保存并设为默认'}
              </button>
              <button type="button" disabled={blocked} onClick={testCurrentProvider}>
                {saving === 'test' ? '正在测试…' : '测试翻译'}
              </button>
              {activeProvider !== 'google' && (
                <button type="button" disabled={blocked || !activeStatus?.configured} onClick={clearCurrentSecret}>
                  {saving === 'clear' ? '正在清除…' : '清除密钥'}
                </button>
              )}
              <button type="button" disabled={blocked || settings.cacheCount === 0} onClick={clearCache}>
                {saving === 'cache' ? '正在清空…' : `清空缓存（${settings.cacheCount}）`}
              </button>
            </div>
          </form>
          {settings.message && <p className="research-note">{settings.message}</p>}
          {testOutput && <p className="translation-test-output" role="status">测试结果：{testOutput}</p>}
          {message && <p className={error ? 'research-note research-error' : 'research-note'} role={error ? 'alert' : 'status'}>{message}</p>}
        </>
      )}
    </>
  );

  if (embedded) {
    return (
      <section className="qidu-settings-card translation-settings is-embedded" aria-label="划词与全文翻译引擎">
        <div className="qidu-settings-card-head">
          <h4>
            引擎配置
            <HelpTip text="仅在划词翻译或全文翻译时请求接口；所有密钥经系统安全存储加密，译文自动缓存至本地 SQLite。" align="left" />
          </h4>
          {settings && (
            <span className="qidu-settings-pill is-ok">
              默认：{translationProviderMeta(settings.defaultProvider).shortLabel}
            </span>
          )}
        </div>
        {content}
      </section>
    );
  }

  return (
    <details className="research-settings translation-settings" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>划词翻译引擎（传统 / AI）</summary>
      {content}
    </details>
  );
}
