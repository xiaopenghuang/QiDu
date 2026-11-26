import {
  AGENT_MEMORY_CATEGORIES,
  SCI_WRITING_STYLE_PRESETS,
  type SciWritingStylePreset,
} from '../../../../shared/agent';
import type { AgentMemoryCategory, AgentMemoryEntry } from '../../../../shared/contracts';
import { HelpTip } from '../../../components/HelpTip';

export interface AgentMemorySettingsPanelProps {
  memories: readonly AgentMemoryEntry[];
  pinnedMemoryCount: number;
  busy: boolean;
  memBusy: boolean;
  editingMemoryId: string | null;
  memTitle: string;
  memCategory: AgentMemoryCategory;
  memContent: string;
  memPinned: boolean;
  onMemTitleChange(value: string): void;
  onMemCategoryChange(value: AgentMemoryCategory): void;
  onMemContentChange(value: string): void;
  onMemPinnedChange(value: boolean): void;
  onApplyStylePreset(preset: SciWritingStylePreset): void;
  onSaveMemory(): void;
  onResetForm(): void;
  onEditMemory(entry: AgentMemoryEntry): void;
  onToggleMemoryPin(entry: AgentMemoryEntry): void;
  onDeleteMemory(entry: AgentMemoryEntry): void;
}

export function AgentMemorySettingsPanel({
  memories,
  pinnedMemoryCount,
  busy,
  memBusy,
  editingMemoryId,
  memTitle,
  memCategory,
  memContent,
  memPinned,
  onMemTitleChange,
  onMemCategoryChange,
  onMemContentChange,
  onMemPinnedChange,
  onApplyStylePreset,
  onSaveMemory,
  onResetForm,
  onEditMemory,
  onToggleMemoryPin,
  onDeleteMemory,
}: AgentMemorySettingsPanelProps) {
  return (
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
                onClick={() => onApplyStylePreset(preset)}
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
              onChange={event => onMemTitleChange(event.target.value)}
            />
          </label>
          <label className="agent-field">
            <span>记忆分类</span>
            <select
              aria-label="记忆分类"
              value={memCategory}
              disabled={busy}
              onChange={event => onMemCategoryChange(event.target.value as AgentMemoryCategory)}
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
            onChange={event => onMemContentChange(event.target.value)}
          />
        </label>

        <div className="agent-subform-footer">
          <label className="agent-checkbox-label">
            <input
              type="checkbox"
              checked={memPinned}
              disabled={busy}
              onChange={event => onMemPinnedChange(event.target.checked)}
            />
            <span>置顶为核心记忆（每次对话自动注入；取消勾选则归档按需检索）</span>
          </label>
          <div className="agent-subform-btns">
            {editingMemoryId && (
              <button type="button" disabled={busy} onClick={onResetForm}>取消编辑</button>
            )}
            <button
              type="button"
              className="primary"
              disabled={busy || !memTitle.trim() || !memContent.trim()}
              onClick={onSaveMemory}
            >
              {memBusy ? '保存中…' : editingMemoryId ? '更新记忆' : '+ 存入记忆库'}
            </button>
          </div>
        </div>
      </section>

      <section className="agent-settings-card">
        <div className="agent-settings-label-row">
          <span className="agent-settings-label">已存研究记忆（{memories.length}）</span>
          <span className="agent-protocol-hint">栖研亦可在对话中经你审批后沉淀新记忆</span>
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
                      <button type="button" disabled={busy} onClick={() => onToggleMemoryPin(item)}>
                        {item.pinned ? '取消置顶' : '置顶'}
                      </button>
                      <button type="button" disabled={busy} onClick={() => onEditMemory(item)}>
                        编辑
                      </button>
                      <button type="button" className="is-danger" disabled={busy} onClick={() => onDeleteMemory(item)}>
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
  );
}
