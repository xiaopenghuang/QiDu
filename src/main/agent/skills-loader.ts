/**
 * Built-in skill loader reading standard `skills/<id>/SKILL.md` files from disk
 * (with fallback to compiled AGENT_SKILLS metadata when running in isolated test dirs).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AGENT_SKILLS, type AgentSkillMeta } from '../../shared/agent';

export interface ParsedSkillDocument {
  id: string;
  label: string;
  description: string;
  shortPrompt: string;
  instructions: string;
  filePath?: string;
}

export function parseSkillMarkdown(raw: string, fallbackId = ''): ParsedSkillDocument | null {
  const normalized = raw.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return null;
  let frontmatter = '';
  let body = normalized;
  const fmMatch = /^---\n([\s\S]*?)\n---\n*([\s\S]*)$/.exec(normalized);
  if (fmMatch) {
    frontmatter = fmMatch[1] ?? '';
    body = (fmMatch[2] ?? '').trim();
  }
  const fields = new Map<string, string>();
  for (const line of frontmatter.split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (key && val) fields.set(key, val);
  }
  const id = fields.get('id') || fallbackId;
  const label = fields.get('label') || id;
  if (!id || !body) return null;
  return {
    id,
    label,
    description: fields.get('description') ?? '',
    shortPrompt: fields.get('shortPrompt') ?? '',
    instructions: body,
  };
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
        const skillFile = join(root, entry.name, 'SKILL.md');
        if (!existsSync(skillFile)) continue;
        const parsed = parseSkillMarkdown(readFileSync(skillFile, 'utf8'), entry.name);
        if (parsed) {
          result.set(parsed.id, { ...parsed, filePath: skillFile });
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
  return { label: found.label, instructions: found.instructions };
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
