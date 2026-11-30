import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AGENT_SKILLS } from '../src/shared/agent';
import { AGENT_TOOL_DEFINITIONS, type AgentLibraryPort } from '../src/main/agent/tools';
import {
  clearBuiltInSkillCache,
  discoverFolderSkills,
  loadBuiltInSkills,
  parseSkillMarkdown,
  readSkillResourceFile,
} from '../src/main/agent/skills-loader';
import { ResearchAgentService } from '../src/main/agent/harness';
import type { AgentStreamEvent, LibrarySnapshot } from '../src/shared/contracts';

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

test('parseSkillMarkdown supports standard GitHub Agent Skills YAML frontmatter (name + multiline description)', () => {
  const parsed = parseSkillMarkdown(`---
name: chinese-sci-polish
description: >
  Standard GitHub skill format with
  multi-line description and references.
---

# SCI 学术润色助手

第一步：先阅读 references/phrasebank.md。
第二步：按期刊风格逐句精修。
`);
  assert.ok(parsed);
  assert.equal(parsed?.id, 'chinese-sci-polish');
  assert.equal(parsed?.label, 'chinese-sci-polish');
  assert.match(parsed?.description ?? '', /multi-line description and references/);
  assert.match(parsed?.instructions ?? '', /references\/phrasebank\.md/);
});

test('discoverFolderSkills finds direct and nested GitHub repo skills with companion resources and jails reads', () => {
  const root = mkdtempSync(join(tmpdir(), 'qidu-gh-skills-'));
  try {
    // 1. Direct skill folder with references/ & scripts/
    const directDir = join(root, 'latex-figure-pro');
    mkdirSync(join(directDir, 'references'), { recursive: true });
    mkdirSync(join(directDir, 'scripts'), { recursive: true });
    writeFileSync(join(directDir, 'SKILL.md'), '---\nname: latex-figure-pro\ndescription: Publication-grade TikZ & matplotlib guide\n---\nCheck references/palette.md before plotting.\n');
    writeFileSync(join(directDir, 'references', 'palette.md'), '# Okabe-Ito Palette\nUse colorblind-safe hues.\n');
    writeFileSync(join(directDir, 'scripts', 'check_dpi.py'), 'print("DPI >= 300")\n');

    // 2. Cloned GitHub repo pack: <root>/awesome-research-skills/skills/prisma-review/SKILL.md
    const nestedDir = join(root, 'awesome-research-skills', 'skills', 'prisma-review');
    mkdirSync(nestedDir, { recursive: true });
    writeFileSync(join(nestedDir, 'SKILL.md'), '---\nname: prisma-review\nlabel: PRISMA 系统综述\ndescription: Systematic review screening\n---\nFollow PRISMA 2020 checklist.\n');

    const discovered = discoverFolderSkills([{ dir: root, tag: '用户技能目录' }]);
    assert.equal(discovered.length, 2);

    const fig = discovered.find(s => s.id === 'latex-figure-pro');
    assert.ok(fig);
    assert.deepEqual(fig?.resourceFiles, ['references/palette.md', 'scripts/check_dpi.py']);

    const prisma = discovered.find(s => s.id === 'prisma-review');
    assert.equal(prisma?.label, 'PRISMA 系统综述');

    // Safe jailed resource read works
    const readOk = readSkillResourceFile(fig!.dirPath, 'references/palette.md');
    assert.match(readOk.content, /Okabe-Ito Palette/);

    // Path traversal is strictly rejected
    assert.throws(() => readSkillResourceFile(fig!.dirPath, '../../etc/passwd'), /不合法|拒绝/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ResearchAgentService hot-loads drop-in GitHub skill folder and reads its references/ via read_skill_file', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qidu-agent-skill-hot-'));
  const skillDir = join(dataDir, 'skills', 'my-github-skill');
  mkdirSync(join(skillDir, 'references'), { recursive: true });
  writeFileSync(
    join(skillDir, 'SKILL.md'),
    '---\nname: my-github-skill\nlabel: GitHub 审稿模板\ndescription: Drop-in GitHub skill\n---\n必须先查阅 references/rubric.md 再输出审稿意见。\n',
  );
  writeFileSync(join(skillDir, 'references', 'rubric.md'), '评审准则：1) 创新性 2) 基线公平性 3) 消融完整性\n');

  const library: AgentLibraryPort = {
    snapshot: (): LibrarySnapshot => ({ papers: [], collections: [], notes: [], annotations: [], topicNotes: [], trash: [], textIndexes: [] }),
    searchFullText: () => [],
    getIndexedPages: () => [],
    readPdf: () => new Uint8Array(),
    saveNote: paperId => ({ id: 'n-1', paperId }),
    saveTopicNote: collectionId => ({ id: 't-1', collectionId }),
    updatePaper: () => undefined,
  };

  let callCount = 0;
  let seenSystemPrompt = '';
  let onDone: ((e: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;
  const service = new ResearchAgentService(dataDir, {
    library,
    getAiCredentials: async () => ({ baseUrl: 'https://relay.example.com/v1', model: 'gpt-5', apiKey: 'sk-skill' }),
    vault: {
      available: async () => true,
      encrypt: async v => Buffer.from('enc:' + v, 'utf8'),
      decrypt: async b => Buffer.from(b).toString('utf8').replace(/^enc:/, ''),
    },
    emit: event => {
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async (_url, init) => {
      callCount++;
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: string }> };
      if (callCount === 1) {
        seenSystemPrompt = body.messages?.find(m => m.role === 'system')?.content ?? '';
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'tc-skill-ref',
                type: 'function',
                function: {
                  name: 'read_skill_file',
                  arguments: JSON.stringify({ skillId: 'my-github-skill', path: 'references/rubric.md' }),
                },
              }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      const toolMsg = body.messages?.find(m => m.role === 'tool')?.content ?? '';
      assert.match(toolMsg, /基线公平性/);
      return new Response(JSON.stringify({
        choices: [{ message: { content: '已按照 GitHub 技能附带的 rubric.md 完成核查。' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  try {
    // 1. Hot-discovered in listCustomSkills() without restarting
    const skills = service.listCustomSkills();
    const found = skills.find(s => s.id === 'my-github-skill');
    assert.ok(found);
    assert.equal(found?.source, 'folder');
    assert.deepEqual(found?.resourceFiles, ['references/rubric.md']);

    // 2. Runs with resource manifest injected and executes read_skill_file
    const doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({ scope: { kind: 'library' }, skillId: 'my-github-skill', message: '按模板评审' });
    const finished = await doneP;

    assert.match(seenSystemPrompt, /references\/rubric\.md/);
    assert.match(seenSystemPrompt, /read_skill_file/);
    assert.equal(finished.message.toolCalls?.[0]?.name, 'read_skill_file');
    assert.equal(finished.message.toolCalls?.[0]?.status, 'done');
  } finally {
    service.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('modular tools/ registry exports all 25 unique tool definitions', () => {
  const names = AGENT_TOOL_DEFINITIONS.map(t => t.function.name);
  assert.equal(names.length, 25);
  assert.equal(new Set(names).size, 25);
});
