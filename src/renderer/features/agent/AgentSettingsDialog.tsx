import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AGENT_API_PROTOCOLS,
  AGENT_AUTO_COMPACT_PRESETS,
  AGENT_CONTEXT_WINDOW_PRESETS,
  AGENT_CUSTOM_SKILL_TEMPLATES,
  AGENT_MEMORY_CATEGORIES,
  AGENT_PERMISSION_MODES,
  AGENT_PROVIDER_PRESETS,
  AGENT_REASONING_LEVELS,
  AGENT_SKILLS,
  SCI_WRITING_STYLE_PRESETS,
  formatTokenCount,
  type SciWritingStylePreset,
} from '../../../shared/agent';
import type {
  AgentApiProtocol,
  AgentCustomSkill,
  AgentMemoryCategory,
  AgentMemoryEntry,
  AgentModelOption,
  AgentReasoningEffort,
  AgentSettings,
  AgentWritePolicy,
  QiduAPI,
  QiduStorageInfo,
} from '../../../shared/contracts';
import { HelpTip } from '../../components/HelpTip';
import { AgentLogoMark } from './AgentLogoMark';
import './agent.css';

interface AgentSettingsDialogProps {
  api: QiduAPI;
  open: boolean;
  onClose(): void;
  onSaved?(settings: AgentSettings): void;
  onDataChanged?(): void;
}

type SettingsTab = 'connection' | 'models' | 'memory' | 'skills' | 'behavior';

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

export function AgentSettingsDialog({ api, open, onClose, onSaved, onDataChanged }: AgentSettingsDialogProps) {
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
  const [workspaceDir, setWorkspaceDir] = useState('');
  const [protectLibrary, setProtectLibrary] = useState(true);
  const [commandTimeoutSec, setCommandTimeoutSec] = useState(60);
  const [storageInfo, setStorageInfo] = useState<QiduStorageInfo | null>(null);
  const [migratingStorage, setMigratingStorage] = useState(false);
  const [allowOnlineSearch, setAllowOnlineSearch] = useState(true);
  const [contextWindowTokens, setContextWindowTokens] = useState(128000);
  const [autoCompactThreshold, setAutoCompactThreshold] = useState(0.75);
  const [researchProfile, setResearchProfile] = useState('');

  // Long-term Research Memory state
  const [memories, setMemories] = useState<AgentMemoryEntry[]>([]);
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [memTitle, setMemTitle] = useState('');
  const [memCategory, setMemCategory] = useState<AgentMemoryCategory>('finding');
  const [memContent, setMemContent] = useState('');
  const [memPinned, setMemPinned] = useState(true);
  const [memBusy, setMemBusy] = useState(false);

  // Custom Skills state
  const [customSkills, setCustomSkills] = useState<AgentCustomSkill[]>([]);
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const [skillLabel, setSkillLabel] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillShortPrompt, setSkillShortPrompt] = useState('');
  const [skillInstructions, setSkillInstructions] = useState('');
  const [skillEnabled, setSkillEnabled] = useState(true);
  const [skillBusy, setSkillBusy] = useState(false);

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
    setEditingMemoryId(null);
    setMemTitle('');
    setMemCategory('finding');
    setMemContent('');
    setMemPinned(true);
    setEditingSkillId(null);
    setSkillLabel('');
    setSkillDesc('');
    setSkillShortPrompt('');
    setSkillInstructions('');
    setSkillEnabled(true);

    void Promise.all([
      api.agentSettings(),
      api.agentListMemories().catch(() => [] as AgentMemoryEntry[]),
      api.agentListCustomSkills().catch(() => [] as AgentCustomSkill[]),
      api.storageInfo().catch(() => null as QiduStorageInfo | null),
    ]).then(([data, memList, skillList, store]) => {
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
      setWorkspaceDir(data.workspaceDir ?? '');
      setProtectLibrary(data.protectLibrary ?? true);
      setCommandTimeoutSec(data.commandTimeoutSec ?? 60);
      setStorageInfo(store);
      setAllowOnlineSearch(data.allowOnlineSearch ?? true);
      setContextWindowTokens(data.contextWindowTokens ?? 128000);
      setAutoCompactThreshold(data.autoCompactThreshold ?? 0.75);
      setResearchProfile(data.researchProfile);
      setMemories(memList);
      setCustomSkills(skillList);
    }).catch(cause => {
      if (!cancelled) setErrorMsg(cleanError(cause, '读取栖研设置失败'));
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
  const busy = fetchingModels || testing || saving || memBusy || skillBusy || migratingStorage;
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
      window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
      onSaved?.(updated);
    } catch (cause) {
      setErrorMsg(cleanError(cause, '清除密钥失败'));
    } finally {
      setSaving(false);
    }
  };

  // --- Long-term Research Memory CRUD ---
  const resetMemoryForm = () => {
    setEditingMemoryId(null);
    setMemTitle('');
    setMemCategory('finding');
    setMemContent('');
    setMemPinned(true);
  };

  const handleSaveMemory = async () => {
    if (busy || !memTitle.trim() || !memContent.trim()) return;
    setMemBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await api.agentSaveMemory({
        ...(editingMemoryId ? { id: editingMemoryId } : {}),
        title: memTitle.trim(),
        category: memCategory,
        content: memContent.trim(),
        pinned: memPinned,
      });
      const refreshed = await api.agentListMemories();
      setMemories(refreshed);
      resetMemoryForm();
      setStatusMsg(editingMemoryId ? '已更新研究记忆' : '已存入长期研究记忆库');
      onDataChanged?.();
    } catch (cause) {
      setErrorMsg(cleanError(cause, '保存研究记忆失败'));
    } finally {
      setMemBusy(false);
    }
  };

  const handleToggleMemoryPin = async (entry: AgentMemoryEntry) => {
    if (busy) return;
    setMemBusy(true);
    setErrorMsg('');
    try {
      await api.agentSaveMemory({
        id: entry.id,
        title: entry.title,
        category: entry.category,
        content: entry.content,
        pinned: !entry.pinned,
      });
      setMemories(await api.agentListMemories());
      setStatusMsg(!entry.pinned ? `已置顶「${entry.title}」为核心记忆` : `已将「${entry.title}」转为归档按需检索`);
      onDataChanged?.();
    } catch (cause) {
      setErrorMsg(cleanError(cause, '切换记忆置顶状态失败'));
    } finally {
      setMemBusy(false);
    }
  };

  const handleDeleteMemory = async (entry: AgentMemoryEntry) => {
    if (busy) return;
    setMemBusy(true);
    setErrorMsg('');
    try {
      await api.agentDeleteMemory(entry.id);
      if (editingMemoryId === entry.id) resetMemoryForm();
      setMemories(await api.agentListMemories());
      setStatusMsg(`已删除记忆「${entry.title}」`);
      onDataChanged?.();
    } catch (cause) {
      setErrorMsg(cleanError(cause, '删除研究记忆失败'));
    } finally {
      setMemBusy(false);
    }
  };

  const handleApplyStylePreset = async (preset: SciWritingStylePreset) => {
    if (busy) return;
    const existing = memories.find(m => m.title.trim() === preset.title.trim());
    if (existing) {
      setEditingMemoryId(existing.id);
      setMemTitle(existing.title);
      setMemCategory(existing.category);
      setMemContent(existing.content);
      setMemPinned(existing.pinned);
      setStatusMsg(`已载入「${existing.title}」到下方编辑框，可按目标期刊自由微调`);
      return;
    }
    setMemBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const saved = await api.agentSaveMemory({
        title: preset.title,
        category: preset.category,
        content: preset.content,
        pinned: true,
      });
      const refreshed = await api.agentListMemories();
      setMemories(refreshed);
      setEditingMemoryId(saved.id);
      setMemTitle(saved.title);
      setMemCategory(saved.category);
      setMemContent(saved.content);
      setMemPinned(saved.pinned);
      setStatusMsg(`已一键置顶「${preset.badge}」风格卡，可在下方按需微调`);
      onDataChanged?.();
    } catch (cause) {
      setErrorMsg(cleanError(cause, '启用写作风格卡失败'));
    } finally {
      setMemBusy(false);
    }
  };

  // --- Custom Skills CRUD ---
  const resetSkillForm = () => {
    setEditingSkillId(null);
    setSkillLabel('');
    setSkillDesc('');
    setSkillShortPrompt('');
    setSkillInstructions('');
    setSkillEnabled(true);
  };

  const handleSaveSkill = async () => {
    if (busy || !skillLabel.trim() || !skillInstructions.trim()) return;
    setSkillBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await api.agentSaveCustomSkill({
        ...(editingSkillId ? { id: editingSkillId } : {}),
        label: skillLabel.trim(),
        description: skillDesc.trim() || '自定义科研工作流技能',
        shortPrompt: skillShortPrompt.trim() || `请按「${skillLabel.trim()}」技能规范分析当前文献。`,
        instructions: skillInstructions.trim(),
        enabled: skillEnabled,
      });
      setCustomSkills(await api.agentListCustomSkills());
      resetSkillForm();
      setStatusMsg(editingSkillId ? '已更新自定义技能' : '已创建自定义科研技能，可在 / 菜单直接调用');
      onDataChanged?.();
    } catch (cause) {
      setErrorMsg(cleanError(cause, '保存自定义技能失败'));
    } finally {
      setSkillBusy(false);
    }
  };

  const handleToggleSkillEnabled = async (skill: AgentCustomSkill) => {
    if (busy) return;
    setSkillBusy(true);
    setErrorMsg('');
    try {
      await api.agentSaveCustomSkill({
        id: skill.id,
        label: skill.label,
        description: skill.description,
        shortPrompt: skill.shortPrompt,
        instructions: skill.instructions,
        enabled: !skill.enabled,
      });
      setCustomSkills(await api.agentListCustomSkills());
      onDataChanged?.();
    } catch (cause) {
      setErrorMsg(cleanError(cause, '切换技能启用状态失败'));
    } finally {
      setSkillBusy(false);
    }
  };

  const handleDeleteSkill = async (skill: AgentCustomSkill) => {
    if (busy) return;
    setSkillBusy(true);
    setErrorMsg('');
    try {
      await api.agentDeleteCustomSkill(skill.id);
      if (editingSkillId === skill.id) resetSkillForm();
      setCustomSkills(await api.agentListCustomSkills());
      setStatusMsg(`已删除自定义技能「${skill.label}」`);
      onDataChanged?.();
    } catch (cause) {
      setErrorMsg(cleanError(cause, '删除自定义技能失败'));
    } finally {
      setSkillBusy(false);
    }
  };

  const handlePickWorkspaceDir = async () => {
    if (busy) return;
    setErrorMsg('');
    setStatusMsg('');
    try {
      const updated = await api.agentSelectWorkspaceDir();
      if (!updated) return;
      setSettings(updated);
      setWorkspaceDir(updated.workspaceDir);
      setStatusMsg(`已绑定科研实验工作区：${updated.workspaceDir}`);
      window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
      onSaved?.(updated);
    } catch (cause) {
      setErrorMsg(cleanError(cause, '选择工作区目录失败'));
    }
  };

  const handleSelectDataStorageDir = async () => {
    if (busy) return;
    setMigratingStorage(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await api.selectDataStorageDir();
      if (!res) return;
      setStorageInfo(res.info);
      setStatusMsg(
        res.copiedEntries > 0
          ? `已复制 ${res.copiedEntries} 项数据至 ${res.info.configuredDataDir}，重启栖读后生效。`
          : `已指向 ${res.info.configuredDataDir}，重启栖读后生效。`,
      );
    } catch (cause) {
      setErrorMsg(cleanError(cause, '更换存储位置失败'));
    } finally {
      setMigratingStorage(false);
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
        workspaceDir: workspaceDir.trim(),
        protectLibrary,
        commandTimeoutSec,
        allowOnlineSearch,
        contextWindowTokens,
        autoCompactThreshold,
        researchProfile,
      });
      setSettings(updated);
      setProtocol(updated.protocol);
      setModel(updated.model);
      setEnabledModels(updated.availableModels);
      setWorkspaceDir(updated.workspaceDir);
      setProtectLibrary(updated.protectLibrary);
      setCommandTimeoutSec(updated.commandTimeoutSec);
      setAllowOnlineSearch(updated.allowOnlineSearch);
      setContextWindowTokens(updated.contextWindowTokens);
      setAutoCompactThreshold(updated.autoCompactThreshold);
      setCustomModelInput('');
      setApiKeyInput('');
      setStatusMsg(`已保存（${AGENT_API_PROTOCOLS.find(p => p.id === updated.protocol)?.label ?? updated.protocol} · 默认 ${updated.model} · 共 ${updated.availableModels.length} 个模型）`);
      window.dispatchEvent(new CustomEvent('qidu:agent-settings-changed', { detail: updated }));
      onSaved?.(updated);
    } catch (cause) {
      setErrorMsg(cleanError(cause, '保存设置失败'));
    } finally {
      setSaving(false);
    }
  };

  const pinnedMemoryCount = memories.filter(m => m.pinned).length;

  return (
    <dialog
      ref={dialogRef}
      className="agent-settings-dialog"
      aria-label="栖研设置"
      onCancel={event => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClose={() => { if (open) onClose(); }}
    >
      <header className="agent-settings-head">
        <div className="agent-settings-head-top">
          <div className="agent-settings-head-brand">
            <AgentLogoMark className="agent-settings-logo" size={30} motion="idle" />
            <div>
              <h2>
                栖研设置
                <HelpTip text="管理中转协议、多模型切换、长期研究记忆、自定义技能与权限（密钥均经系统安全存储加密）。" align="left" />
              </h2>
            </div>
          </div>
          <button type="button" className="agent-settings-close" aria-label="关闭栖研设置" disabled={busy} onClick={onClose}>×</button>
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
            aria-selected={activeTab === 'memory'}
            className={'agent-settings-tab' + (activeTab === 'memory' ? ' is-active' : '')}
            onClick={() => setActiveTab('memory')}
          >
            记忆库 ({memories.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'skills'}
            className={'agent-settings-tab' + (activeTab === 'skills' ? ' is-active' : '')}
            onClick={() => setActiveTab('skills')}
          >
            技能库 ({AGENT_SKILLS.length + customSkills.filter(s => s.enabled).length})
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
              当前临时沿用「划词翻译」的 AI 配置；保存后即转为栖研独立配置。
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
                  <span className="agent-settings-label">
                    接口协议
                    <HelpTip text="按中转站或官方服务商支持的接口格式选择。" align="left" />
                  </span>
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
                        title={item.description}
                        className={'agent-protocol-card' + (selected ? ' is-active' : '')}
                        disabled={busy}
                        onClick={() => setProtocol(item.id)}
                      >
                        <div className="agent-protocol-card-top">
                          <strong>{item.label}</strong>
                          <code>{item.pathHint}</code>
                        </div>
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

          {activeTab === 'memory' && (
            <div className="agent-settings-panel" role="tabpanel" aria-label="长期研究记忆库">
              <section className="agent-settings-card">
                <div className="agent-settings-label-row">
                  <span className="agent-settings-label">
                    SCI 写作风格卡与术语模板
                    <HelpTip text="点击即可一键置顶启用；置顶后每次 /SCI 润色、综述起草与全文精译都会自动遵守这些规范，点击已启用卡片可继续按目标期刊微调。" />
                  </span>
                  <span className="agent-protocol-hint">一键置顶 · 可自由改写</span>
                </div>
                <div className="agent-style-preset-grid">
                  {SCI_WRITING_STYLE_PRESETS.map(preset => {
                    const activeEntry = memories.find(m => m.title.trim() === preset.title.trim());
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={'agent-style-preset-card' + (activeEntry ? ' is-installed' : '')}
                        disabled={busy}
                        onClick={() => void handleApplyStylePreset(preset)}
                      >
                        <div className="agent-style-preset-head">
                          <strong>{preset.badge}</strong>
                          <span className={'agent-style-preset-state' + (activeEntry ? ' is-on' : '')}>
                            {activeEntry ? (activeEntry.pinned ? '已置顶 ✓' : '已存 · 点此编辑') : '+ 一键启用'}
                          </span>
                        </div>
                        <small>{preset.summary}</small>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="agent-settings-card">
                <div className="agent-settings-label-row">
                  <span className="agent-settings-label">
                    {editingMemoryId ? '编辑研究记忆' : '新增长期研究记忆'}
                  </span>
                  <span className="agent-protocol-hint">
                    置顶记忆自动注入对话（当前 {pinnedMemoryCount} 条置顶 / 共 {memories.length} 条）
                  </span>
                </div>

                <div className="agent-inline-grid-2">
                  <label className="agent-field">
                    <span>记忆标题</span>
                    <input
                      type="text"
                      value={memTitle}
                      maxLength={120}
                      disabled={busy}
                      placeholder="例如：核心基线指标约定 / 实验数据切分规则"
                      onChange={event => setMemTitle(event.target.value)}
                    />
                  </label>
                  <label className="agent-field">
                    <span>记忆分类</span>
                    <select
                      aria-label="记忆分类"
                      value={memCategory}
                      disabled={busy}
                      onChange={event => setMemCategory(event.target.value as AgentMemoryCategory)}
                    >
                      {AGENT_MEMORY_CATEGORIES.map(cat => (
                        <option key={cat.id} value={cat.id}>{cat.label} · {cat.hint}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="agent-field">
                  <span>记忆正文（事实、结论、术语或偏好）</span>
                  <textarea
                    rows={3}
                    maxLength={2000}
                    disabled={busy}
                    value={memContent}
                    placeholder="例如：本研究统一采用 5 折跨井交叉验证；中文写作保留 State Space Model、RFE 等英文缩写。"
                    onChange={event => setMemContent(event.target.value)}
                  />
                </label>

                <div className="agent-subform-footer">
                  <label className="agent-checkbox-label">
                    <input
                      type="checkbox"
                      checked={memPinned}
                      disabled={busy}
                      onChange={event => setMemPinned(event.target.checked)}
                    />
                    <span>置顶为核心记忆（每次对话自动注入；取消勾选则归档按需检索）</span>
                  </label>
                  <div className="agent-subform-btns">
                    {editingMemoryId && (
                      <button type="button" disabled={busy} onClick={resetMemoryForm}>取消编辑</button>
                    )}
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !memTitle.trim() || !memContent.trim()}
                      onClick={() => void handleSaveMemory()}
                    >
                      {memBusy ? '保存中…' : editingMemoryId ? '更新记忆' : '+ 存入记忆库'}
                    </button>
                  </div>
                </div>
              </section>

              <section className="agent-settings-card">
                <div className="agent-settings-label-row">
                  <span className="agent-settings-label">已存研究记忆（{memories.length}）</span>
                  <span className="agent-protocol-hint">Agent 亦可在对话中经你审批后沉淀新记忆</span>
                </div>
                {memories.length === 0 ? (
                  <p className="agent-empty-hint">
                    暂无长期研究记忆。可记录你的核心研究假设、统一评估指标、术语偏好或已验证的跨论文结论。
                  </p>
                ) : (
                  <div className="agent-entity-list">
                    {memories.map(item => {
                      const catLabel = AGENT_MEMORY_CATEGORIES.find(c => c.id === item.category)?.label ?? item.category;
                      return (
                        <article key={item.id} className={'agent-entity-item' + (item.pinned ? ' is-pinned' : '')}>
                          <div className="agent-entity-head">
                            <div className="agent-entity-title-wrap">
                              <strong>{item.title}</strong>
                              <span className="agent-entity-tag">{catLabel}</span>
                              {item.pinned && <span className="agent-entity-tag is-core">置顶核心</span>}
                              {item.source === 'agent' && <span className="agent-entity-tag is-agent">智能体沉淀</span>}
                            </div>
                            <div className="agent-entity-actions">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleToggleMemoryPin(item)}
                              >
                                {item.pinned ? '取消置顶' : '置顶'}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setEditingMemoryId(item.id);
                                  setMemTitle(item.title);
                                  setMemCategory(item.category);
                                  setMemContent(item.content);
                                  setMemPinned(item.pinned);
                                }}
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                className="is-danger"
                                disabled={busy}
                                onClick={() => void handleDeleteMemory(item)}
                              >
                                删除
                              </button>
                            </div>
                          </div>
                          <p className="agent-entity-content">{item.content}</p>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'skills' && (
            <div className="agent-settings-panel" role="tabpanel" aria-label="自定义科研技能库">
              <section className="agent-settings-card">
                <div className="agent-settings-label-row">
                  <span className="agent-settings-label">内置科研技能（{AGENT_SKILLS.length} 个 · 按需注入）</span>
                  <span className="agent-protocol-hint">键入 / 唤出，仅在调用时注入指令，节省上下文</span>
                </div>
                <div className="agent-builtin-skills-strip">
                  {AGENT_SKILLS.map(skill => (
                    <span key={skill.id} className="agent-builtin-skill-pill" title={skill.description}>
                      /{skill.label}
                    </span>
                  ))}
                </div>
              </section>

              <section className="agent-settings-card">
                <div className="agent-settings-label-row">
                  <span className="agent-settings-label">
                    {editingSkillId ? '编辑自定义技能' : '新建自定义技能'}
                  </span>
                  <div className="agent-template-chips">
                    <span className="agent-protocol-hint">快速套用模板：</span>
                    {AGENT_CUSTOM_SKILL_TEMPLATES.map(tpl => (
                      <button
                        key={tpl.label}
                        type="button"
                        className="agent-template-chip"
                        disabled={busy}
                        onClick={() => {
                          setEditingSkillId(null);
                          setSkillLabel(tpl.label);
                          setSkillDesc(tpl.description);
                          setSkillShortPrompt(tpl.shortPrompt);
                          setSkillInstructions(tpl.instructions);
                          setSkillEnabled(true);
                        }}
                      >
                        + {tpl.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="agent-inline-grid-2">
                  <label className="agent-field">
                    <span>技能命令名（显示为 /名称）</span>
                    <input
                      type="text"
                      value={skillLabel}
                      maxLength={32}
                      disabled={busy}
                      placeholder="例如：公式核验 / 审稿回复"
                      onChange={event => setSkillLabel(event.target.value)}
                    />
                  </label>
                  <label className="agent-field">
                    <span>简短说明</span>
                    <input
                      type="text"
                      value={skillDesc}
                      maxLength={120}
                      disabled={busy}
                      placeholder="例如：核对公式符号定义、假设边界与推导跳步"
                      onChange={event => setSkillDesc(event.target.value)}
                    />
                  </label>
                </div>

                <label className="agent-field">
                  <span>点击技能按钮时的默认提示词（可选）</span>
                  <input
                    type="text"
                    value={skillShortPrompt}
                    maxLength={240}
                    disabled={busy}
                    placeholder="例如：请核查当前论文中的核心数学公式与假设边界，并附 [p.X] 出处。"
                    onChange={event => setSkillShortPrompt(event.target.value)}
                  />
                </label>

                <label className="agent-field">
                  <span>技能执行规范（仅在本次对话触发该技能时注入给 Agent）</span>
                  <textarea
                    rows={4}
                    maxLength={4000}
                    disabled={busy}
                    value={skillInstructions}
                    placeholder="例如：先用 search_paper_chunks 与 read_paper_pages 定位公式上下文，再按「1) 符号表 2) 假设条件 3) 推导核查 4) 复现注意」四段结构化输出，每条附 [p.X]。"
                    onChange={event => setSkillInstructions(event.target.value)}
                  />
                </label>

                <div className="agent-subform-footer">
                  <label className="agent-checkbox-label">
                    <input
                      type="checkbox"
                      checked={skillEnabled}
                      disabled={busy}
                      onChange={event => setSkillEnabled(event.target.checked)}
                    />
                    <span>立即启用并显示在 / 技能菜单与首页技能栏</span>
                  </label>
                  <div className="agent-subform-btns">
                    {editingSkillId && (
                      <button type="button" disabled={busy} onClick={resetSkillForm}>取消编辑</button>
                    )}
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !skillLabel.trim() || !skillInstructions.trim()}
                      onClick={() => void handleSaveSkill()}
                    >
                      {skillBusy ? '保存中…' : editingSkillId ? '更新技能' : '+ 保存技能'}
                    </button>
                  </div>
                </div>
              </section>

              <section className="agent-settings-card">
                <div className="agent-settings-label-row">
                  <span className="agent-settings-label">我的自定义技能（{customSkills.length}）</span>
                </div>
                {customSkills.length === 0 ? (
                  <p className="agent-empty-hint">
                    暂无自定义技能。点击上方「公式核验 / 实验消融设计 / 投稿润色」模板可一键创建，或编写你课题组专属的分析规范。
                  </p>
                ) : (
                  <div className="agent-entity-list">
                    {customSkills.map(skill => (
                      <article key={skill.id} className={'agent-entity-item' + (!skill.enabled ? ' is-disabled' : '')}>
                        <div className="agent-entity-head">
                          <div className="agent-entity-title-wrap">
                            <strong>/{skill.label}</strong>
                            <span className={'agent-entity-tag' + (skill.enabled ? ' is-core' : '')}>
                              {skill.enabled ? '已启用' : '已停用'}
                            </span>
                          </div>
                          <div className="agent-entity-actions">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleToggleSkillEnabled(skill)}
                            >
                              {skill.enabled ? '停用' : '启用'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setEditingSkillId(skill.id);
                                setSkillLabel(skill.label);
                                setSkillDesc(skill.description);
                                setSkillShortPrompt(skill.shortPrompt);
                                setSkillInstructions(skill.instructions);
                                setSkillEnabled(skill.enabled);
                              }}
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              className="is-danger"
                              disabled={busy}
                              onClick={() => void handleDeleteSkill(skill)}
                            >
                              删除
                            </button>
                          </div>
                        </div>
                        <p className="agent-entity-desc">{skill.description}</p>
                        <p className="agent-entity-content">{skill.instructions}</p>
                      </article>
                    ))}
                  </div>
                )}
              </section>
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
                    {([8, 12, 20] as const).map(val => (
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
                  <div className="agent-settings-label-row">
                    <span className="agent-settings-label">
                      上下文窗口上限
                      <HelpTip text="按当前模型能力设定（8K–1000K tokens）。" align="left" />
                    </span>
                  </div>
                  <div className="agent-window-row">
                    <div className="agent-seg-group">
                      {AGENT_CONTEXT_WINDOW_PRESETS.map(preset => (
                        <button
                          key={preset.tokens}
                          type="button"
                          className={contextWindowTokens === preset.tokens ? 'is-active' : ''}
                          disabled={busy}
                          onClick={() => setContextWindowTokens(preset.tokens)}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                    <label className="agent-window-custom">
                      <input
                        type="number"
                        min={8}
                        max={1000}
                        step={8}
                        aria-label="自定义上下文窗口（千 tokens）"
                        value={Math.round(contextWindowTokens / 1000)}
                        disabled={busy}
                        onChange={event => {
                          const k = Number(event.target.value);
                          if (Number.isFinite(k) && k > 0) {
                            setContextWindowTokens(Math.max(8000, Math.min(1000000, Math.round(k) * 1000)));
                          }
                        }}
                      />
                      <span>K</span>
                    </label>
                  </div>
                </div>

                <div className="agent-behavior-item agent-behavior-wide">
                  <div className="agent-settings-label-row">
                    <span className="agent-settings-label">
                      自动压缩上下文
                      <HelpTip text="超过阈值自动将早期轮次折叠为带页码出处的摘要，对话内也可随时输入 /compact 手动压缩。" align="left" />
                    </span>
                  </div>
                  <div className="agent-seg-group">
                    {AGENT_AUTO_COMPACT_PRESETS.map(preset => (
                      <button
                        key={preset.ratio}
                        type="button"
                        className={Math.abs(autoCompactThreshold - preset.ratio) < 0.02 ? 'is-active' : ''}
                        disabled={busy}
                        onClick={() => setAutoCompactThreshold(preset.ratio)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="agent-behavior-item agent-behavior-wide">
                  <div className="agent-settings-label-row">
                    <span className="agent-settings-label">
                      执行与写入权限
                      <HelpTip text="控制写笔记、读写工作区文件、运行 Python / LaTeX / 终端命令时的审批策略。" align="left" />
                    </span>
                  </div>
                  <div className="agent-perm-grid" role="radiogroup" aria-label="选择 Agent 执行权限模式">
                    {AGENT_PERMISSION_MODES.map(mode => {
                      const active = writePolicy === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          title={mode.hint}
                          className={'agent-perm-card is-' + mode.tone + (active ? ' is-active' : '')}
                          disabled={busy}
                          onClick={() => setWritePolicy(mode.id)}
                        >
                          <span className="qidu-perm-btn-head">
                            <strong>{mode.shortLabel}</strong>
                            <HelpTip text={mode.hint} align="right" />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="agent-perm-extra-row">
                    <label className="agent-checkbox-label">
                      <input
                        type="checkbox"
                        checked={protectLibrary}
                        disabled={busy}
                        onChange={event => setProtectLibrary(event.target.checked)}
                      />
                      <span>保护原始 PDF 文献库与内部数据库不被命令直接改删</span>
                    </label>
                    <div className="agent-timeout-row">
                      <span>单条命令超时</span>
                      <div className="agent-seg-group">
                        {([30, 60, 180, 300] as const).map(sec => (
                          <button
                            key={sec}
                            type="button"
                            className={commandTimeoutSec === sec ? 'is-active' : ''}
                            disabled={busy}
                            onClick={() => setCommandTimeoutSec(sec)}
                          >
                            {sec}s
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="agent-behavior-item agent-behavior-wide">
                  <div className="agent-settings-label-row">
                    <span className="agent-settings-label">
                      实验工作区目录
                      <HelpTip text="存放 Agent 复现的 Python 代码、生成图表与 LaTeX 编译产物。" align="left" />
                    </span>
                  </div>
                  <div className="agent-path-row">
                    <input
                      type="text"
                      className="agent-path-input"
                      value={workspaceDir}
                      disabled={busy}
                      placeholder="尚未设置工作区目录"
                      onChange={event => setWorkspaceDir(event.target.value)}
                    />
                    <button type="button" disabled={busy} onClick={() => void handlePickWorkspaceDir()}>
                      选择目录…
                    </button>
                    {workspaceDir && (
                      <button type="button" disabled={busy} onClick={() => setWorkspaceDir('')}>
                        清除
                      </button>
                    )}
                  </div>
                </div>

                {storageInfo && (
                  <div className="agent-behavior-item agent-behavior-wide">
                    <div className="agent-settings-label-row">
                      <span className="agent-settings-label">
                        存储位置
                        <HelpTip text="存放文献库 PDF、笔记、批注与数据库。更换位置时会安全复制现有数据，不删除原文件，重启栖读后生效。" align="left" />
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSelectDataStorageDir()}
                      >
                        {migratingStorage ? '处理中…' : '更换存储位置…'}
                      </button>
                    </div>
                    <div className="agent-storage-box">
                      <div className="agent-storage-line">
                        <span>当前路径：</span>
                        <code>{storageInfo.activeDataDir}</code>
                      </div>
                      {storageInfo.restartRequired && storageInfo.configuredDataDir && (
                        <div className="agent-storage-restart-note">
                          ✦ 下次启动将切换至：<code>{storageInfo.configuredDataDir}</code>（重启生效）
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="agent-behavior-item agent-behavior-wide">
                  <span className="agent-settings-label">联网搜索与文献检索（网页 / OpenAlex / Crossref / arXiv）</span>
                  <div className="agent-seg-group">
                    <button
                      type="button"
                      className={allowOnlineSearch ? 'is-active' : ''}
                      disabled={busy}
                      onClick={() => setAllowOnlineSearch(true)}
                    >
                      允许联网查漏补缺（推荐）
                    </button>
                    <button
                      type="button"
                      className={!allowOnlineSearch ? 'is-active' : ''}
                      disabled={busy}
                      onClick={() => setAllowOnlineSearch(false)}
                    >
                      纯离线模式（仅查本地 PDF 库）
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
            {AGENT_API_PROTOCOLS.find(p => p.id === protocol)?.label} · {model || '未选模型'} · 窗口 {formatTokenCount(contextWindowTokens)} · {allowOnlineSearch ? '联网开' : '纯离线'}
          </span>
          <div className="agent-settings-footer-btns">
            <button type="button" disabled={busy} onClick={onClose}>关闭</button>
            <button type="submit" className="primary" disabled={busy || !baseUrl.trim() || !model.trim()}>
              {saving ? '保存中…' : '保存栖研设置'}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
