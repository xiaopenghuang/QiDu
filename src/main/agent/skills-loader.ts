/**
 * Standard Agent Skills loader supporting both Qidu's built-in `skills/<id>/SKILL.md`
 * and drop-in GitHub Agent Skills (`SKILL.md` + optional `references/`, `scripts/`, `resources/`).
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { AGENT_SKILLS, type AgentCustomSkill, type AgentSkillMeta } from '../../shared/agent';

export interface ParsedSkillDocument {
  id: string;
  label: string;
  description: string;
  shortPrompt: string;
  instructions: string;
  dirPath?: string;
  filePath?: string;
  resourceFiles?: string[];
  updatedAt?: string;
}

export interface SkillDiscoveryRoot {
  dir: string;
  tag: string;
}

export interface DiscoveredFolderSkill extends ParsedSkillDocument {
  dirPath: string;
  filePath: string;
  location: string;
  resourceFiles: string[];
  updatedAt: string;
}

const RESOURCE_SUBDIRS = new Set(['references', 'resources', 'examples', 'scripts', 'templates', 'assets']);
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist']);
const MAX_RESOURCE_FILES = 40;
const MAX_SKILL_FILE_READ_CHARS = 12_000;

function sanitizeSkillId(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 80);
  return normalized;
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

/**
 * Parses standard Agent Skill Markdown (YAML frontmatter + Markdown body).
 * Compatible with Qidu (`id`/`label`), Claude Code / Antigravity / OpenAI Skills (`name`/`description`),
 * multi-line YAML scalars (`|`, `>`, or indented continuation), and frontmatter-less Markdown files.
 */
export function parseSkillMarkdown(raw: string, fallbackId = ''): ParsedSkillDocument | null {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return null;

  let frontmatter = '';
  let body = normalized;
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n+([\s\S]*))?$/.exec(normalized);
  if (fmMatch) {
    frontmatter = fmMatch[1] ?? '';
    body = (fmMatch[2] ?? '').trim();
  }

  const fields = new Map<string, string>();
  const fmLines = frontmatter ? frontmatter.split('\n') : [];
  let activeKey: string | null = null;
  let activeLines: string[] = [];

  const flushKey = () => {
    if (!activeKey) return;
    const joined = activeLines.join('\n').trim();
    if (joined) fields.set(activeKey, unquoteYamlScalar(joined));
    activeKey = null;
    activeLines = [];
  };

  for (const line of fmLines) {
    if (/^[ \t]+/.test(line) && activeKey) {
      activeLines.push(line.trim());
      continue;
    }
    const keyMatch = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (keyMatch) {
      flushKey();
      const key = keyMatch[1].trim();
      const rest = (keyMatch[2] ?? '').trim();
      if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-' || rest === '') {
        activeKey = key;
        activeLines = [];
      } else {
        fields.set(key, unquoteYamlScalar(rest));
      }
    } else if (!line.trim()) {
      // ignore blank lines inside frontmatter
    } else {
      flushKey();
    }
  }
  flushKey();

  const headingMatch = /^#\s+(.+)$/m.exec(body);
  const rawId = fields.get('id') || fields.get('name') || fallbackId;
  const id = sanitizeSkillId(rawId) || sanitizeSkillId(fallbackId);
  const label = (
    fields.get('label')
    || fields.get('displayName')
    || fields.get('name')
    || headingMatch?.[1]?.trim()
    || fallbackId
    || id
  ).slice(0, 48);

  if (!id || !body) return null;

  const description = (fields.get('description') ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const shortPrompt = (
    fields.get('shortPrompt')
    || fields.get('short_prompt')
    || `请按照「${label}」技能规范处理当前研究任务。`
  ).trim().slice(0, 300);

  return {
    id,
    label,
    description,
    shortPrompt,
    instructions: body.slice(0, 24_000),
  };
}

export function collectSkillResourceFiles(skillDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || out.length >= MAX_RESOURCE_FILES) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_RESOURCE_FILES) break;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth === 0 && !RESOURCE_SUBDIRS.has(entry.name.toLowerCase())) continue;
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        if (depth === 0 && entry.name.toLowerCase() === 'skill.md') continue;
        if (depth === 0 && !/\.(?:md|txt|json|yaml|yml|py|sh|ps1|js|ts|tex|bib|csl)$/i.test(entry.name)) continue;
        const rel = relative(skillDir, full).split('\\').join('/');
        out.push(rel);
      }
    }
  };
  walk(skillDir, 0);
  return out.sort();
}

export function formatSkillInstructionsWithResources(skill: Pick<ParsedSkillDocument, 'id' | 'instructions' | 'dirPath' | 'resourceFiles'>): string {
  const files = skill.resourceFiles ?? [];
  if (files.length === 0) return skill.instructions;
  const manifest = [
    '',
    '【该技能附带的本地参考文档与脚本资源（按需调用 read_skill_file 查阅，无需一次全读）】',
    ...files.slice(0, 30).map(rel => `- ${rel}`),
    `调用示例：read_skill_file(skillId="${skill.id}", path="${files[0]}")`,
    ...(skill.dirPath ? [`技能目录路径（若需用 run_command 执行其中的脚本）：${skill.dirPath}`] : []),
  ].join('\n');
  return `${skill.instructions}\n${manifest}`;
}

export function readSkillResourceFile(
  skillDir: string,
  relPath: string,
  startLine = 1,
  endLine?: number,
): { relPath: string; startLine: number; endLine: number; totalLines: number; content: string } {
  const cleanRel = relPath.trim().replace(/^[/\\]+/, '');
  if (!cleanRel || cleanRel.includes('\0') || cleanRel.includes('..')) {
    throw new Error('技能资源相对路径不合法');
  }
  const realRoot = realpathSync(skillDir);
  const candidate = resolve(realRoot, cleanRel);
  if (!existsSync(candidate)) {
    throw new Error(`技能目录中未找到文件：${cleanRel}`);
  }
  const realTarget = realpathSync(candidate);
  const relCheck = relative(realRoot, realTarget);
  if (!relCheck || relCheck.startsWith('..') || relCheck.includes(':')) {
    throw new Error('拒绝访问技能目录之外的路径');
  }
  const st = statSync(realTarget);
  if (!st.isFile()) throw new Error(`目标不是文件：${cleanRel}`);
  if (st.size > 1_000_000) throw new Error('技能资源文件超过 1 MB，无法直接读取');

  const raw = readFileSync(realTarget, 'utf8');
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const safeStart = Math.max(1, Math.min(lines.length || 1, Math.floor(startLine)));
  const maxEnd = Math.min(lines.length, safeStart + 299);
  const safeEnd = endLine !== undefined ? Math.max(safeStart, Math.min(maxEnd, Math.floor(endLine))) : maxEnd;
  let content = lines.slice(safeStart - 1, safeEnd).join('\n');
  if (content.length > MAX_SKILL_FILE_READ_CHARS) {
    content = content.slice(0, MAX_SKILL_FILE_READ_CHARS) + '\n…（已达单次读取上限，可通过 startLine 分段续读）';
  }
  return {
    relPath: relCheck.split('\\').join('/'),
    startLine: safeStart,
    endLine: safeEnd,
    totalLines: lines.length,
    content,
  };
}

function scanSkillDir(rootDir: string, tag: string, seen: Map<string, DiscoveredFolderSkill>): void {
  if (!rootDir || !existsSync(rootDir)) return;
  let entries;
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return;
  }

  const tryRegisterSkillFolder = (folderPath: string, folderName: string) => {
    const skillFile = join(folderPath, 'SKILL.md');
    if (!existsSync(skillFile)) return false;
    try {
      const parsed = parseSkillMarkdown(readFileSync(skillFile, 'utf8'), folderName);
      if (!parsed) return false;
      const mtime = statSync(skillFile).mtime.toISOString();
      const resourceFiles = collectSkillResourceFiles(folderPath);
      seen.set(parsed.id, {
        ...parsed,
        dirPath: folderPath,
        filePath: skillFile,
        location: `${tag} / ${folderName}`,
        resourceFiles,
        updatedAt: mtime,
      });
      return true;
    } catch {
      return false;
    }
  };

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
    const childDir = join(rootDir, entry.name);
    if (tryRegisterSkillFolder(childDir, entry.name)) continue;

    // Also support GitHub multi-skill repositories cloned directly into skills/
    // e.g. <root>/<repo-name>/skills/<skill-name>/SKILL.md or <root>/<repo-name>/<skill-name>/SKILL.md
    const nestedSkillsDir = join(childDir, 'skills');
    const nestedContainer = existsSync(nestedSkillsDir) ? nestedSkillsDir : childDir;
    let subEntries;
    try {
      subEntries = readdirSync(nestedContainer, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const sub of subEntries) {
      if (!sub.isDirectory() || sub.name.startsWith('.') || SKIP_DIRS.has(sub.name)) continue;
      tryRegisterSkillFolder(join(nestedContainer, sub.name), sub.name);
    }
  }
}

export function discoverFolderSkills(roots: readonly SkillDiscoveryRoot[]): DiscoveredFolderSkill[] {
  const seen = new Map<string, DiscoveredFolderSkill>();
  for (const root of roots) {
    scanSkillDir(root.dir, root.tag, seen);
  }
  return [...seen.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
}

export function folderSkillToCustomSkill(skill: DiscoveredFolderSkill): AgentCustomSkill {
  return {
    id: skill.id,
    label: skill.label,
    description: skill.description || `从 ${skill.location} 热加载的外部技能`,
    shortPrompt: skill.shortPrompt,
    instructions: skill.instructions,
    enabled: true,
    createdAt: skill.updatedAt,
    updatedAt: skill.updatedAt,
    source: 'folder',
    location: skill.location,
    resourceFiles: skill.resourceFiles,
  };
}

export function ensureUserSkillsDirectory(dataDir: string): string {
  const dir = join(dataDir, 'skills');
  mkdirSync(dir, { recursive: true });
  const readmePath = join(dir, 'README.txt');
  if (!existsSync(readmePath)) {
    try {
      writeFileSync(
        readmePath,
        [
          '栖读 · 栖研外部技能目录（热加载）',
          '====================================',
          '',
          '用法：从 GitHub 下载任意标准 Agent Skill 文件夹（内含 SKILL.md，可附带 references/、scripts/、resources/），',
          '直接解压或 git clone 到本目录，然后回到栖读「栖研设置 → 技能」点「刷新扫描」即可在 / 菜单中直接使用。',
          '',
          '支持的目录结构示例：',
          '  skills/my-sci-writing/SKILL.md',
          '  skills/my-sci-writing/references/phrasebank.md',
          '  skills/some-github-repo/skills/latex-helper/SKILL.md',
          '',
        ].join('\r\n'),
        'utf8',
      );
    } catch {
      // non-fatal if directory is read-only
    }
  }
  return dir;
}

function candidateSkillRoots(): string[] {
  const roots: string[] = [];
  if (typeof __dirname === 'string' && __dirname) {
    // Bundled runtime: dist/main/index.cjs -> dist/skills
    roots.push(resolve(__dirname, '../skills'));
    // Source runtime (tsx): src/main/agent -> <repo>/skills
    roots.push(resolve(__dirname, '../../../skills'));
  }
  roots.push(resolve(process.cwd(), 'skills'));
  roots.push(resolve(process.cwd(), 'dist/skills'));
  return [...new Set(roots)];
}

let cachedSkills: Map<string, ParsedSkillDocument> | null = null;

export function loadBuiltInSkills(customRoot?: string): Map<string, ParsedSkillDocument> {
  if (!customRoot && cachedSkills) return cachedSkills;
  const result = new Map<string, ParsedSkillDocument>();
  // Seed defaults from shared AGENT_SKILLS so renderer & main always agree
  for (const meta of AGENT_SKILLS) {
    result.set(meta.id, {
      id: meta.id,
      label: meta.label,
      description: meta.description,
      shortPrompt: meta.shortPrompt,
      instructions: meta.instructions,
    });
  }

  const roots = customRoot ? [customRoot] : candidateSkillRoots();
  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      const entries = readdirSync(root, { withFileTypes: true });
      let loadedAny = false;
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillDir = join(root, entry.name);
        const skillFile = join(skillDir, 'SKILL.md');
        if (!existsSync(skillFile)) continue;
        const parsed = parseSkillMarkdown(readFileSync(skillFile, 'utf8'), entry.name);
        if (parsed) {
          result.set(parsed.id, {
            ...parsed,
            dirPath: skillDir,
            filePath: skillFile,
            resourceFiles: collectSkillResourceFiles(skillDir),
          });
          loadedAny = true;
        }
      }
      if (loadedAny) break;
    } catch {
      continue;
    }
  }

  if (!customRoot) cachedSkills = result;
  return result;
}

export function resolveBuiltInSkill(skillId: string): Pick<AgentSkillMeta, 'label' | 'instructions'> | null {
  const found = loadBuiltInSkills().get(skillId);
  if (!found) return null;
  return {
    label: found.label,
    instructions: formatSkillInstructionsWithResources(found),
  };
}

export function clearBuiltInSkillCache(): void {
  cachedSkills = null;
}

export function getSkillsDirectoryPath(): string | null {
  for (const root of candidateSkillRoots()) {
    if (existsSync(root)) return dirname(join(root, '.'));
  }
  return null;
}
