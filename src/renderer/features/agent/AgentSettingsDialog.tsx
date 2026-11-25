import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AGENT_API_PROTOCOLS, AGENT_PROVIDER_PRESETS, AGENT_REASONING_LEVELS } from '../../../shared/agent';
import type { AgentApiProtocol, AgentModelOption, AgentReasoningEffort, AgentSettings, AgentWritePolicy, QiduAPI } from '../../../shared/contracts';
import qiduAgentIconUrl from '../../assets/qidu-agent-icon.png';
import './agent.css';

interface AgentSettingsDialogProps {
  api: QiduAPI;
  open: boolean;
  onClose(): void;
  onSaved?(settings: AgentSettings): void;
}

type SettingsTab = 'connection' | 'models' | 'behavior';

function cleanError(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error)) return fallback;
  return cause.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim() || fallback;
}

function isLoopbackUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function normalizeUniqueModels(list: readonly string[], requiredModel?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  const req = requiredModel?.trim();
  if (req && !seen.has(req)) out.unshift(req);
  return out.slice(0, 60);
}

function previewEndpoint(baseUrl: string, protocol: AgentApiProtocol): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) return '';
  const suffixRe = /\/(?:chat\/completions|responses|messages|models)$/i;
  if (protocol === 'openai-responses') return /\/responses$/i.test(clean) ? clean : clean.replace(suffixRe, '') + '/responses';
  if (protocol === 'anthropic-messages') return /\/messages$/i.test(clean) ? clean : clean.replace(suffixRe, '') + '/messages';
  return /\/chat\/completions$/i.test(clean) ? clean : clean.replace(suffixRe, '') + '/chat/completions';
}

export function AgentSettingsDialog({ api, open, onClose, onSaved }: AgentSettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>('connection');
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [protocol, setProtocol] = useState<AgentApiProtocol>('openai-chat');
  const [model, setModel] = useState('deepseek-chat');
  const [enabledModels, setEnabledModels] = useState<string[]>(['deepseek-chat']);
  const [customModelInput, setCustomModelInput] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState<AgentReasoningEffort>('auto');
  const [temperature, setTemperature] = useState(0.2);
  const [maxToolRounds, setMaxToolRounds] = useState(8);
  const [writePolicy, setWritePolicy] = useState<AgentWritePolicy>('ask');
  const [researchProfile, setResearchProfile] = useState('');

  const [models, setModels] = useState<AgentModelOption[]>([]);
  const [modelFilter, setModelFilter] = useState('');
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setActiveTab('connection');
    setStatusMsg('');
    setErrorMsg('');
    setApiKeyInput('');
    setCustomModelInput('');
    setModels([]);
    setModelFilter('');
    void api.agentSettings().then(data => {
      if (cancelled) return;
      setSettings(data);
      setBaseUrl(data.baseUrl);
      setProtocol(data.protocol ?? 'openai-chat');
      setModel(data.model);
      setEnabledModels(normalizeUniqueModels(data.availableModels ?? [], data.model));
      setReasoningEffort(data.reasoningEffort ?? 'auto');
      setTemperature(data.temperature);
      setMaxToolRounds(data.maxToolRounds);
      setWritePolicy(data.writePolicy);
      setResearchProfile(data.researchProfile);
    }).catch(cause => {
      if (!cancelled) setErrorMsg(cleanError(cause, '读取 Agent 设置失败'));
    });
    return () => { cancelled = true; };
  }, [api, open]);

  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return models;
    return models.filter(item => item.id.toLowerCase().includes(q) || (item.ownedBy ?? '').toLowerCase().includes(q));
  }, [modelFilter, models]);

  const matchedBuiltInPreset = useMemo(() => {
    const normalized = baseUrl.trim().replace(/\/+$/, '');
    return AGENT_PROVIDER_PRESETS.find(preset => !preset.custom && preset.baseUrl === normalized)?.id ?? 'custom';
  }, [baseUrl]);

  const enabledSet = useMemo(() => new Set(enabledModels), [enabledModels]);
  const busy = fetchingModels || testing || saving;
  const localEndpoint = isLoopbackUrl(baseUrl);
  const resolvedEndpoint = previewEndpoint(baseUrl, protocol);

  const toggleEnabledModel = (id: string) => {
    const clean = id.trim();
    if (!clean) return;
    setEnabledModels(current => {
      if (current.includes(clean)) {
        if (current.length <= 1) return current;
        const next = current.filter(item => item !== clean);
        if (model === clean) setModel(next[0]);
        return next;
      }
      return [...current, clean].slice(0, 60);
    });
  };

  const setDefaultModel = (id: string) => {
    const clean = id.trim();
    if (!clean) return;
    setModel(clean);
    setEnabledModels(current => (current.includes(clean) ? current : [clean, ...current].slice(0, 60)));
  };

  const addCustomModel = () => {
    const clean = customModelInput.trim().slice(0, 160);
    if (!clean) return;
    setEnabledModels(current => (current.includes(clean) ? current : [...current, clean].slice(0, 60)));
    setModel(clean);
    setCustomModelInput('');
    setStatusMsg(`已添加模型 ${clean} 并设为默认`);
    setErrorMsg('');
  };

  const selectAllFiltered = () => {
    const toAdd = filteredModels.slice(0, 60).map(item => item.id);
    setEnabledModels(current => normalizeUniqueModels([...current, ...toAdd], model));
  };

  const keepOnlyDefault = () => {
    const currentDefault = model.trim();
    if (currentDefault) setEnabledModels([currentDefault]);
  };

  const handleFetchModels = async () => {
    if (busy) return;
    setFetchingModels(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const list = await api.agentFetchModels({
        baseUrl: baseUrl.trim(),
        protocol,
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      });
      setModels(list);
      setActiveTab('models');
      setStatusMsg(`已获取到 ${list.length} 个模型，勾选想要启用的模型后保存即可随时切换`);
    } catch (cause) {
      setErrorMsg(cleanError(cause, '获取模型列表失败'));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTest = async () => {
    if (busy) return;
    setTesting(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await api.agentTestConnection({
        baseUrl: baseUrl.trim(),
        protocol,
        model: model.trim(),
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      });
      setStatusMsg(res.message);
    } catch (cause) {
      setErrorMsg(cleanError(cause, '连接测试失败'));
    } finally {
      setTesting(false);
    }
  };

  const handleClearKey = async () => {
    if (busy) return;
    setSaving(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const updated = await api.updateAgentSettings({ clearApiKey: true });
      setSettings(updated);
      setApiKeyInput('');
      setStatusMsg('已清除保存的 Agent API Key');
      onSaved?.(updated);
    } catch (cause) {
      setErrorMsg(cleanError(cause, '清除密钥失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const pendingCustom = customModelInput.trim().slice(0, 160);
    const activeModel = (model.trim() || pendingCustom || enabledModels[0] || '').trim();
    if (!activeModel) {
      setErrorMsg('请至少保留或添加一个可用模型');
      setActiveTab('models');
      return;
    }
    const finalModels = normalizeUniqueModels(
      pendingCustom ? [...enabledModels, pendingCustom] : enabledModels,
      activeModel,
    );
    setSaving(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const updated = await api.updateAgentSettings({
        baseUrl: baseUrl.trim(),
        protocol,
        model: activeModel,
        availableModels: finalModels,
        reasoningEffort,
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        temperature,
        maxToolRounds,
        writePolicy,
        researchProfile,
      });
      setSettings(updated);
      setProtocol(updated.protocol);
      setModel(updated.model);
      setEnabledModels(updated.availableModels);
      setCustomModelInput('');
      setApiKeyInput('');
      setStatusMsg(`已保存（${AGENT_API_PROTOCOLS.find(p => p.id === updated.protocol)?.label ?? updated.protocol} · 默认 ${updated.model} · 共 ${updated.availableModels.length} 个模型）`);
      onSaved?.(updated);
    } catch (cause) {
      setErrorMsg(cleanError(cause, '保存设置失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="agent-settings-dialog"
      aria-label="科研 Agent 专属设置"
      onCancel={event => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClose={() => { if (open) onClose(); }}
    >
      <header className="agent-settings-head">
        <div className="agent-settings-head-top">
          <div className="agent-settings-head-brand">
            <img className="agent-settings-logo" src={qiduAgentIconUrl} alt="" width={32} height={32} />
            <div>
              <h2>科研 Agent 设置</h2>
              <p>独立管理中转协议、多模型切换列表与研究偏好（密钥经系统加密保存）</p>
            </div>
          </div>
          <button type="button" className="agent-settings-close" aria-label="关闭 Agent 设置" disabled={busy} onClick={onClose}>×</button>
        </div>

        <nav className="agent-settings-tabs" role="tablist" aria-label="设置分组">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'connection'}
            className={'agent-settings-tab' + (activeTab === 'connection' ? ' is-active' : '')}
            onClick={() => setActiveTab('connection')}
          >
            接口与协议
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'models'}
            className={'agent-settings-tab' + (activeTab === 'models' ? ' is-active' : '')}
            onClick={() => setActiveTab('models')}
          >
            模型列表 ({enabledModels.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'behavior'}
            className={'agent-settings-tab' + (activeTab === 'behavior' ? ' is-active' : '')}
            onClick={() => setActiveTab('behavior')}
          >
            行为与画像
          </button>
        </nav>
      </header>

      <form className="agent-settings-form" onSubmit={event => void handleSave(event)}>
        <div className="agent-settings-body">
          {settings?.inheritedFromTranslation && (
            <div className="agent-settings-banner">
              当前临时沿用「划词翻译」的 AI 配置；保存后即转为科研 Agent 独立配置。
            </div>
          )}

          {activeTab === 'connection' && (
            <div className="agent-settings-panel" role="tabpanel" aria-label="接口与协议">
              <section className="agent-settings-card">
                <span className="agent-settings-label">服务商预设</span>
                <div className="agent-preset-grid">
                  {AGENT_PROVIDER_PRESETS.map(preset => {
                    const active = matchedBuiltInPreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={'agent-preset-chip' + (active ? ' is-active' : '')}
                        disabled={busy}
                        onClick={() => {
                          if (preset.custom) {
                            if (matchedBuiltInPreset !== 'custom') setBaseUrl('');
                          } else {
                            setBaseUrl(preset.baseUrl);
                            setModel(preset.defaultModel);
                            setEnabledModels([preset.defaultModel]);
                            if (preset.protocol) setProtocol(preset.protocol);
                          }
                          setModels([]);
                          setStatusMsg('');
                          setErrorMsg('');
                        }}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="agent-settings-card">
                <div className="agent-settings-label-row">
                  <span className="agent-settings-label">接口协议（中转兼容）</span>
                  <span className="agent-protocol-hint">适配不同中转站协议格式</span>
                </div>
                <div className="agent-protocol-grid" role="radiogroup" aria-label="选择 API 协议">
                  {AGENT_API_PROTOCOLS.map(item => {
                    const selected = protocol === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={'agent-protocol-card' + (selected ? ' is-active' : '')}
                        disabled={busy}
                        onClick={() => setProtocol(item.id)}
                      >
                        <div className="agent-protocol-card-top">
                          <strong>{item.label}</strong>
                          <code>{item.pathHint}</code>
                        </div>
                        <small>{item.description}</small>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="agent-settings-card">
                <label className="agent-field">
                  <span>API Base URL</span>
                  <input
                    type="url"
                    value={baseUrl}
                    disabled={busy}
                    required
                    placeholder="例如 https://api.your-relay.com/v1（可直接贴带 /responses 或 /messages 的完整地址）"
                    onChange={event => setBaseUrl(event.target.value)}
                  />
                  {resolvedEndpoint && (
                    <span className="agent-endpoint-preview">实际请求地址：<code>{resolvedEndpoint}</code></span>
                  )}
                </label>

                <label className="agent-field">
                  <div className="agent-settings-label-row">
                    <span>API Key {localEndpoint ? '（本机服务可留空）' : ''}</span>
                    {settings?.apiKeySet && !settings.inheritedFromTranslation && (
                      <span className="agent-key-badge">已加密保存</span>
                    )}
                  </div>
                  <div className="agent-field-row">
                    <input
                      type="password"
                      value={apiKeyInput}
                      disabled={busy}
                      autoComplete="off"
                      placeholder={
                        localEndpoint
                          ? '本机 Ollama 通常无需密钥'
                          : settings?.apiKeySet
                            ? '已保存密钥（留空保持不变，输入新值可覆盖）'
                            : '输入你的 API Key（如 sk-...）'
                      }
                      onChange={event => setApiKeyInput(event.target.value)}
                    />
                    {settings?.apiKeySet && !settings.inheritedFromTranslation && (
                      <button type="button" disabled={busy} onClick={() => void handleClearKey()}>清除</button>
                    )}
                  </div>
                </label>

                <div className="agent-connection-actions">
                  <button type="button" disabled={busy || !baseUrl.trim() || !model.trim()} onClick={() => void handleTest()}>
                    {testing ? '测试中…' : `测试连通（${model || '当前模型'}）`}
                  </button>
                  <button type="button" disabled={busy || !baseUrl.trim()} onClick={() => void handleFetchModels()}>
                    {fetchingModels ? '拉取中…' : '拉取远程模型列表 →'}
                  </button>
                </div>
              </section>
            </div>
          )}

          {activeTab === 'models' && (
            <div className="agent-settings-panel" role="tabpanel" aria-label="模型列表">
              <section className="agent-settings-card">
                <div className="agent-settings-label-row">
                  <span className="agent-settings-label">已启用模型（{enabledModels.length} 个 · 点击设为默认）</span>
                  <div className="agent-model-actions">
                    <button type="button" disabled={busy || !baseUrl.trim()} onClick={() => void handleFetchModels()}>
                      {fetchingModels ? '拉取中…' : '获取模型列表'}
                    </button>
                    <button type="button" disabled={busy || !baseUrl.trim() || !model.trim()} onClick={() => void handleTest()}>
                      {testing ? '测试中…' : '测试连通'}
                    </button>
                  </div>
                </div>

                <div className="agent-enabled-models" role="list" aria-label="已启用的可切换模型">
                  {enabledModels.map(id => {
                    const isDefault = model === id;
                    return (
                      <div key={id} role="listitem" className={'agent-enabled-chip' + (isDefault ? ' is-default' : '')}>
                        <button
                          type="button"
                          className="agent-enabled-chip-main"
                          title={isDefault ? '当前默认推理模型' : '点击设为默认模型'}
                          disabled={busy}
                          onClick={() => setDefaultModel(id)}
                        >
                          <span className="agent-enabled-dot" aria-hidden="true" />
                          <span className="agent-enabled-id">{id}</span>
                          {isDefault && <span className="agent-enabled-badge">默认</span>}
                        </button>
                        {enabledModels.length > 1 && (
                          <button
                            type="button"
                            className="agent-enabled-remove"
                            aria-label={`移除模型 ${id}`}
                            title="从切换列表移除"
                            disabled={busy}
                            onClick={() => toggleEnabledModel(id)}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="agent-field-row">
                  <input
                    type="text"
                    value={customModelInput}
                    disabled={busy}
                    aria-label="手动添加模型 ID"
                    placeholder="手动输入模型 ID 加入切换列表（如 gpt-5 / claude-sonnet-4 / glm-5.2）"
                    onChange={event => setCustomModelInput(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter' && customModelInput.trim()) {
                        event.preventDefault();
                        addCustomModel();
                      }
                    }}
                  />
                  <button type="button" disabled={busy || !customModelInput.trim()} onClick={addCustomModel}>+ 添加</button>
                </div>
              </section>

              {models.length > 0 && (
                <section className="agent-models-picker" aria-label="远程可用模型列表">
                  <div className="agent-models-toolbar">
                    <input
                      type="search"
                      className="agent-models-search"
                      value={modelFilter}
                      placeholder={`筛选 ${models.length} 个远程模型，勾选加入切换列表…`}
                      onChange={event => setModelFilter(event.target.value)}
                    />
                    <div className="agent-models-bulk">
                      <button type="button" disabled={busy || filteredModels.length === 0} onClick={selectAllFiltered}>全选</button>
                      <button type="button" disabled={busy || enabledModels.length <= 1} onClick={keepOnlyDefault}>仅留默认</button>
                    </div>
                  </div>
                  <div className="agent-models-list" role="listbox" aria-multiselectable="true" aria-label="勾选要启用的模型">
                    {filteredModels.slice(0, 120).map(item => {
                      const checked = enabledSet.has(item.id);
                      const isDefault = model === item.id;
                      return (
                        <div
                          key={item.id}
                          role="option"
                          aria-selected={checked}
                          className={'agent-model-row' + (checked ? ' is-checked' : '') + (isDefault ? ' is-default' : '')}
                        >
                          <button
                            type="button"
                            className="agent-model-row-toggle"
                            disabled={busy}
                            onClick={() => toggleEnabledModel(item.id)}
                          >
                            <span className={'agent-model-check' + (checked ? ' is-checked' : '')} aria-hidden="true">
                              {checked ? '✓' : ''}
                            </span>
                            <span className="agent-model-id">{item.id}</span>
                            {item.ownedBy && <span className="agent-model-owner">{item.ownedBy}</span>}
                          </button>
                          {isDefault ? (
                            <span className="agent-model-default-pill">当前默认</span>
                          ) : (
                            <button
                              type="button"
                              className="agent-model-set-default"
                              disabled={busy}
                              onClick={() => setDefaultModel(item.id)}
                            >
                              设为默认
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {filteredModels.length === 0 && <p className="agent-models-empty">没有匹配的模型名称</p>}
                  </div>
                </section>
              )}
            </div>
          )}

          {activeTab === 'behavior' && (
            <div className="agent-settings-panel" role="tabpanel" aria-label="行为与画像">
              <section className="agent-settings-card agent-settings-behavior">
                <div className="agent-behavior-item agent-behavior-wide">
                  <span className="agent-settings-label">默认思考强度（Reasoning Effort）</span>
                  <div className="agent-seg-group">
                    {AGENT_REASONING_LEVELS.map(level => (
                      <button
                        key={level.id}
                        type="button"
                        className={reasoningEffort === level.id ? 'is-active' : ''}
                        title={level.hint}
                        disabled={busy}
                        onClick={() => setReasoningEffort(level.id)}
                      >
                        {level.shortLabel}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="agent-behavior-item">
                  <span className="agent-settings-label">回答风格（Temperature）</span>
                  <div className="agent-seg-group">
                    {([[0.1, '严谨 0.1'], [0.25, '均衡 0.25'], [0.5, '发散 0.5']] as const).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={Math.abs(temperature - val) < 0.06 ? 'is-active' : ''}
                        disabled={busy}
                        onClick={() => setTemperature(val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="agent-behavior-item">
                  <span className="agent-settings-label">单轮最大工具步数</span>
                  <div className="agent-seg-group">
                    {([4, 8, 12] as const).map(val => (
                      <button
                        key={val}
                        type="button"
                        className={maxToolRounds === val ? 'is-active' : ''}
                        disabled={busy}
                        onClick={() => setMaxToolRounds(val)}
                      >
                        {val} 步
                      </button>
                    ))}
                  </div>
                </div>

                <div className="agent-behavior-item agent-behavior-wide">
                  <span className="agent-settings-label">文献库写入权限</span>
                  <div className="agent-seg-group">
                    <button
                      type="button"
                      className={writePolicy === 'ask' ? 'is-active' : ''}
                      disabled={busy}
                      onClick={() => setWritePolicy('ask')}
                    >
                      写入前弹窗审批（推荐）
                    </button>
                    <button
                      type="button"
                      className={writePolicy === 'readonly' ? 'is-active' : ''}
                      disabled={busy}
                      onClick={() => setWritePolicy('readonly')}
                    >
                      纯只读模式（禁止任何写入）
                    </button>
                  </div>
                </div>
              </section>

              <section className="agent-settings-card">
                <label className="agent-field">
                  <div className="agent-settings-label-row">
                    <span>研究者画像与偏好（自动注入每次科研对话）</span>
                    <span className="agent-char-count">{researchProfile.length} / 1500</span>
                  </div>
                  <textarea
                    rows={4}
                    maxLength={1500}
                    disabled={busy}
                    value={researchProfile}
                    placeholder="例如：我的方向是页岩气压裂数值模拟与物理引导深度学习。回答优先聚焦数学假设、数据集工况、基线指标（RMSE/R²）与局限性，中文输出保留关键英文术语。"
                    onChange={event => setResearchProfile(event.target.value)}
                  />
                </label>
              </section>
            </div>
          )}

          {statusMsg && <p className="agent-settings-status" role="status">{statusMsg}</p>}
          {errorMsg && <p className="agent-settings-error" role="alert">{errorMsg}</p>}
        </div>

        <footer className="agent-settings-footer">
          <span className="agent-settings-footer-summary">
            {AGENT_API_PROTOCOLS.find(p => p.id === protocol)?.label} · {model || '未选模型'}
          </span>
          <div className="agent-settings-footer-btns">
            <button type="button" disabled={busy} onClick={onClose}>关闭</button>
            <button type="submit" className="primary" disabled={busy || !baseUrl.trim() || !model.trim()}>
              {saving ? '保存中…' : '保存 Agent 设置'}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
