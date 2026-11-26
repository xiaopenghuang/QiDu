import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { AGENT_SKILLS } from '../src/shared/agent';
import { AGENT_TOOL_DEFINITIONS } from '../src/main/agent/tools';
import { clearBuiltInSkillCache, loadBuiltInSkills, parseSkillMarkdown } from '../src/main/agent/skills-loader';

test('all built-in skills/*/SKILL.md files load cleanly and match AGENT_SKILLS registry', () => {
  clearBuiltInSkillCache();
  const skillsRoot = resolve(process.cwd(), 'skills');
  const loaded = loadBuiltInSkills(skillsRoot);

  for (const meta of AGENT_SKILLS) {
    const doc = loaded.get(meta.id);
    assert.ok(doc, `missing SKILL.md for ${meta.id}`);
    assert.ok(doc?.filePath?.endsWith('SKILL.md'), `expected disk filePath for ${meta.id}`);
    assert.equal(doc?.label, meta.label);
    assert.ok((doc?.instructions.length ?? 0) > 40);
  }
});

test('parseSkillMarkdown handles frontmatter and body cleanly', () => {
  const parsed = parseSkillMarkdown(`---
id: custom-demo
label: 演示技能
description: 简短描述
shortPrompt: 请运行演示
---

第一步：检查原文。
第二步：输出结论。
`);
  assert.ok(parsed);
  assert.equal(parsed?.id, 'custom-demo');
  assert.equal(parsed?.label, '演示技能');
  assert.match(parsed?.instructions ?? '', /第一步：检查原文/);
});

test('modular tools/ registry exports all 24 unique tool definitions', () => {
  const names = AGENT_TOOL_DEFINITIONS.map(t => t.function.name);
  assert.equal(names.length, 24);
  assert.equal(new Set(names).size, 24);
});
