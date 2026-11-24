import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AGENT_PROVIDER_PRESETS } from '../../../shared/agent';
import type { AgentModelOption, AgentSettings, AgentWritePolicy, QiduAPI } from '../../../shared/contracts';
import qiduAgentIconUrl from '../../assets/qidu-agent-icon.png';
import './agent.css';

interface AgentSettingsDialogProps {
  api: QiduAPI;
  open: boolean;
  onClose(): void;
  onSaved?(settings: AgentSettings): void;
}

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

export function AgentSettingsDialog({ api, open, onClose, onSaved }: AgentSettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [model, setModel] = useState('deepseek-chat');
  const [apiKeyInput, setApiKeyInput] = useState('');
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
    setStatusMsg('');
    setErrorMsg('');
    setApiKeyInput('');
    setModels([]);
    setModelFilter('');
    void api.agentSettings().then(data => {
      if (cancelled) return;
      setSettings(data);
      setBaseUrl(data.baseUrl);
      setModel(data.model);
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

  const busy = fetchingModels || testing || saving;
  const localEndpoint = isLoopbackUrl(baseUrl);

  const handleFetchModels = async () => {
    if (busy) return;
    setFetchingModels(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const list = await api.agentFetchModels({
        baseUrl: baseUrl.trim(),
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      });
      setModels(list);
      setStatusMsg(`已从服务商获取到 ${list.length} 个可用模型，点击下方列表即可选中`);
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
    setSaving(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const updated = await api.updateAgentSettings({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        temperature,
        maxToolRounds,
        writePolicy,
        researchProfile,
      });
      setSettings(updated);
      setApiKeyInput('');
      setStatusMsg('科研 Agent 设置已加密保存');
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
        <div className="agent-settings-head-brand">
          <img className="agent-settings-logo" src={qiduAgentIconUrl} alt="" width={34} height={34} />
          <div>
            <h2>科研 Agent 设置</h2>
            <p>独立配置智能体模型、接口、工具权限与个人研究画像（API Key 经系统安全存储加密）</p>
          </div>
        </div>
        <button type="button" className="agent-settings-close" aria-label="关闭 Agent 设置" disabled={busy} onClick={onClose}>×</button>
      </header>

      <form className="agent-settings-body" onSubmit={event => void handleSave(event)}>
        {settings?.inheritedFromTranslation && (
          <div className="agent-settings-banner">
            当前正在临时沿用「划词翻译」里的 AI 配置；在此保存后即转为科研 Agent 独立配置，互不影响。
          </div>
        )}

        <section className="agent-settings-group">
          <div className="agent-settings-label-row">
            <span className="agent-settings-label">服务商预设（OpenAI 兼容）</span>
          </div>
          <div className="agent-preset-grid">
            {AGENT_PROVIDER_PRESETS.map(preset => {
              const active = baseUrl.trim().replace(/\/+$/, '') === preset.baseUrl;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={'agent-preset-chip' + (active ? ' is-active' : '')}
                  disabled={busy}
                  onClick={() => {
                    setBaseUrl(preset.baseUrl);
                    setModel(preset.defaultModel);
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

        <section className="agent-settings-group">
          <label className="agent-field">
            <span>API Base URL</span>
            <input
              type="url"
              value={baseUrl}
              disabled={busy}
              required
              placeholder="https://api.deepseek.com/v1"
              onChange={event => setBaseUrl(event.target.value)}
            />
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
        </section>

        <section className="agent-settings-group">
          <div className="agent-field">
            <div className="agent-settings-label-row">
              <span>推理模型（Model ID）</span>
              <div className="agent-model-actions">
                <button type="button" disabled={busy || !baseUrl.trim()} onClick={() => void handleFetchModels()}>
                  {fetchingModels ? '拉取中…' : '获取模型列表'}
                </button>
                <button type="button" disabled={busy || !baseUrl.trim() || !model.trim()} onClick={() => void handleTest()}>
                  {testing ? '测试中…' : '测试连通'}
                </button>
              </div>
            </div>
            <input
              type="text"
              value={model}
              disabled={busy}
              required
              placeholder="例如 deepseek-chat / gpt-4o / qwen2.5:14b"
              onChange={event => setModel(event.target.value)}
            />
          </div>

          {models.length > 0 && (
            <div className="agent-models-picker" aria-label="可用模型列表">
              <input
                type="search"
                className="agent-models-search"
                value={modelFilter}
                placeholder={`筛选 ${models.length} 个模型…`}
                onChange={event => setModelFilter(event.target.value)}
              />
              <div className="agent-models-list" role="listbox" aria-label="点击选择模型">
                {filteredModels.slice(0, 80).map(item => (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={model === item.id}
                    className={'agent-model-option' + (model === item.id ? ' is-selected' : '')}
                    onClick={() => setModel(item.id)}
                  >
                    <span className="agent-model-id">{item.id}</span>
                    {item.ownedBy && <span className="agent-model-owner">{item.ownedBy}</span>}
                  </button>
                ))}
                {filteredModels.length === 0 && <p className="agent-models-empty">没有匹配的模型名称</p>}
              </div>
            </div>
          )}
        </section>

        <section className="agent-settings-group agent-settings-behavior">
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

        <section className="agent-settings-group">
          <label className="agent-field">
            <div className="agent-settings-label-row">
              <span>研究者画像与偏好（自动注入每次科研对话）</span>
              <span className="agent-char-count">{researchProfile.length} / 1500</span>
            </div>
            <textarea
              rows={3}
              maxLength={1500}
              disabled={busy}
              value={researchProfile}
              placeholder="例如：我的方向是页岩气压裂数值模拟与物理引导深度学习。回答优先聚焦数学假设、数据集工况、基线指标（RMSE/R²）与局限性，中文输出保留关键英文术语。"
              onChange={event => setResearchProfile(event.target.value)}
            />
          </label>
        </section>

        {statusMsg && <p className="agent-settings-status" role="status">{statusMsg}</p>}
        {errorMsg && <p className="agent-settings-error" role="alert">{errorMsg}</p>}

        <footer className="agent-settings-footer">
          <button type="button" disabled={busy} onClick={onClose}>关闭</button>
          <button type="submit" className="primary" disabled={busy || !baseUrl.trim() || !model.trim()}>
            {saving ? '保存中…' : '保存 Agent 设置'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
