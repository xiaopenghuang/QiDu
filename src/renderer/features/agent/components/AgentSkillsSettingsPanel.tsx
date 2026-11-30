import { AGENT_CUSTOM_SKILL_TEMPLATES, AGENT_SKILLS } from '../../../../shared/agent';
import type { AgentCustomSkill } from '../../../../shared/contracts';
import { HelpTip } from '../../../components/HelpTip';

export interface AgentSkillsSettingsPanelProps {
  customSkills: readonly AgentCustomSkill[];
  busy: boolean;
  skillBusy: boolean;
  editingSkillId: string | null;
  skillLabel: string;
  skillDesc: string;
  skillShortPrompt: string;
  skillInstructions: string;
  skillEnabled: boolean;
  onSkillLabelChange(value: string): void;
  onSkillDescChange(value: string): void;
  onSkillShortPromptChange(value: string): void;
  onSkillInstructionsChange(value: string): void;
  onSkillEnabledChange(value: boolean): void;
  onApplyTemplate(tpl: (typeof AGENT_CUSTOM_SKILL_TEMPLATES)[number]): void;
  onSaveSkill(): void;
  onResetForm(): void;
  onEditSkill(skill: AgentCustomSkill): void;
  onToggleSkillEnabled(skill: AgentCustomSkill): void;
  onDeleteSkill(skill: AgentCustomSkill): void;
  onOpenSkillsDir(): void;
  onRefreshSkills(): void;
}

export function AgentSkillsSettingsPanel({
  customSkills,
  busy,
  skillBusy,
  editingSkillId,
  skillLabel,
  skillDesc,
  skillShortPrompt,
  skillInstructions,
  skillEnabled,
  onSkillLabelChange,
  onSkillDescChange,
  onSkillShortPromptChange,
  onSkillInstructionsChange,
  onSkillEnabledChange,
  onApplyTemplate,
  onSaveSkill,
  onResetForm,
  onEditSkill,
  onToggleSkillEnabled,
  onDeleteSkill,
  onOpenSkillsDir,
  onRefreshSkills,
}: AgentSkillsSettingsPanelProps) {
  const folderSkillCount = customSkills.filter(s => s.source === 'folder').length;
  return (
    <div className="agent-settings-panel" role="tabpanel" aria-label="自定义科研技能库">
      <section className="agent-settings-card">
        <div className="agent-settings-label-row">
          <span className="agent-settings-label">
            内置科研技能（{AGENT_SKILLS.length}）· 外部目录热加载（{folderSkillCount}）
            <HelpTip text="支持直接从 GitHub 下载或 git clone 含 SKILL.md（可附带 references/、scripts/、resources/）的技能包，放入用户技能文件夹或实验工作区的 skills/ 目录，点「刷新扫描」即可在 / 菜单直接使用，栖研还可按需查阅其附带参考文档。" />
          </span>
          <div className="agent-entity-actions">
            <button type="button" disabled={busy} onClick={onOpenSkillsDir}>打开技能文件夹</button>
            <button type="button" disabled={busy} onClick={onRefreshSkills}>刷新扫描</button>
          </div>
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
                onClick={() => onApplyTemplate(tpl)}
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
              onChange={event => onSkillLabelChange(event.target.value)}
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
              onChange={event => onSkillDescChange(event.target.value)}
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
            onChange={event => onSkillShortPromptChange(event.target.value)}
          />
        </label>

        <label className="agent-field">
          <span>技能执行规范（仅在本次对话触发该技能时注入给栖研）</span>
          <textarea
            rows={4}
            maxLength={4000}
            disabled={busy}
            value={skillInstructions}
            placeholder="例如：先用 search_fulltext 与 read_paper_pages 定位公式上下文，再按「1) 符号表 2) 假设条件 3) 推导核查 4) 复现注意」四段结构化输出，每条附 [p.X]。"
            onChange={event => onSkillInstructionsChange(event.target.value)}
          />
        </label>

        <div className="agent-subform-footer">
          <label className="agent-checkbox-label">
            <input
              type="checkbox"
              checked={skillEnabled}
              disabled={busy}
              onChange={event => onSkillEnabledChange(event.target.checked)}
            />
            <span>立即启用并显示在 / 技能菜单与首页技能栏</span>
          </label>
          <div className="agent-subform-btns">
            {editingSkillId && (
              <button type="button" disabled={busy} onClick={onResetForm}>取消编辑</button>
            )}
            <button
              type="button"
              className="primary"
              disabled={busy || !skillLabel.trim() || !skillInstructions.trim()}
              onClick={onSaveSkill}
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
            {customSkills.map(skill => {
              const isFolder = skill.source === 'folder';
              const resCount = skill.resourceFiles?.length ?? 0;
              return (
                <article key={skill.id} className={'agent-entity-item' + (!skill.enabled ? ' is-disabled' : '')}>
                  <div className="agent-entity-head">
                    <div className="agent-entity-title-wrap">
                      <strong>/{skill.label}</strong>
                      {isFolder ? (
                        <>
                          <span className="agent-entity-tag is-core">目录热加载</span>
                          {resCount > 0 && (
                            <span className="agent-entity-tag" title={skill.resourceFiles?.join('\n')}>
                              +{resCount} 附带资源
                            </span>
                          )}
                        </>
                      ) : (
                        <span className={'agent-entity-tag' + (skill.enabled ? ' is-core' : '')}>
                          {skill.enabled ? '已启用' : '已停用'}
                        </span>
                      )}
                    </div>
                    <div className="agent-entity-actions">
                      {isFolder ? (
                        <button type="button" disabled={busy} onClick={onOpenSkillsDir}>打开目录</button>
                      ) : (
                        <>
                          <button type="button" disabled={busy} onClick={() => onToggleSkillEnabled(skill)}>
                            {skill.enabled ? '停用' : '启用'}
                          </button>
                          <button type="button" disabled={busy} onClick={() => onEditSkill(skill)}>
                            编辑
                          </button>
                          <button type="button" className="is-danger" disabled={busy} onClick={() => onDeleteSkill(skill)}>
                            删除
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <p className="agent-entity-desc">
                    {skill.description}{skill.location ? ` · ${skill.location}` : ''}
                  </p>
                  <p className="agent-entity-content">{skill.instructions}</p>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
