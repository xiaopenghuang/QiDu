import { spawn } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AgentToolArtifact, AgentWritePolicy } from '../../shared/agent';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  '.mypy_cache',
  '.pytest_cache',
  '.next',
  'dist',
  '.idea',
]);

const RESERVED_WIN_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};
const ARTIFACT_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.pdf', '.csv', '.tsv', '.tex', '.bib', '.html', '.xlsx']);
const MAX_INLINE_IMAGE_BYTES = 1_200_000;
const MAX_FILE_READ_BYTES = 256_000;
const MAX_GREP_FILE_BYTES = 512_000;
const MAX_CMD_OUTPUT_CHARS = 18_000;
const DEFAULT_CMD_TIMEOUT_MS = 60_000;

export interface WorkspaceRuntimeOptions {
  workspaceDir: string;
  writePolicy: AgentWritePolicy;
  protectLibrary: boolean;
  protectedDirs: readonly string[];
  commandTimeoutSec?: number;
  signal?: AbortSignal;
}

export interface CommandRiskAssessment {
  level: 'safe_workspace' | 'requires_approval' | 'blocked';
  reason?: string;
}

function normForCompare(p: string): string {
  const r = resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

export function isInsideDirectory(parentDir: string, targetPath: string): boolean {
  const parent = normForCompare(parentDir);
  const target = normForCompare(targetPath);
  if (target === parent) return true;
  return target.startsWith(parent + sep.toLowerCase());
}

function resolveRealIfPossible(targetPath: string): string {
  const abs = resolve(targetPath);
  if (existsSync(abs)) {
    try {
      return realpathSync(abs);
    } catch {
      return abs;
    }
  }
  const parent = dirname(abs);
  if (parent !== abs && existsSync(parent)) {
    try {
      return join(realpathSync(parent), relative(parent, abs));
    } catch {
      return abs;
    }
  }
  return abs;
}

function assertCleanPathString(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('文件路径不能为空');
  if (trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
    throw new Error('文件路径包含非法控制字符');
  }
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  for (const part of parts) {
    if (RESERVED_WIN_NAMES.test(part)) {
      throw new Error(`文件名包含系统保留名：${part}`);
    }
  }
  return trimmed;
}

export function isProtectedTarget(targetPath: string, protectedDirs: readonly string[]): boolean {
  const realTarget = resolveRealIfPossible(targetPath);
  for (const dir of protectedDirs) {
    if (!dir) continue;
    const realDir = resolveRealIfPossible(dir);
    if (isInsideDirectory(realDir, realTarget) || isInsideDirectory(realTarget, realDir)) {
      return true;
    }
  }
  return false;
}

export function resolveWorkspaceFilePath(
  opts: Pick<WorkspaceRuntimeOptions, 'workspaceDir' | 'writePolicy' | 'protectLibrary' | 'protectedDirs'>,
  rawPath: string,
  mode: 'read' | 'write',
): { absPath: string; relPath: string; insideWorkspace: boolean } {
  const ws = opts.workspaceDir.trim();
  if (!ws) {
    throw new Error('尚未设置科研实验工作区目录，请先在顶部或「Agent 设置 → 行为与画像」中选择一个非 C 盘文件夹');
  }
  const realWs = resolveRealIfPossible(ws);
  if (!existsSync(realWs) || !statSync(realWs).isDirectory()) {
    throw new Error(`科研实验工作区目录不存在或不可访问：${ws}`);
  }

  const cleaned = assertCleanPathString(rawPath);
  const candidate = isAbsolute(cleaned) ? resolve(cleaned) : resolve(realWs, cleaned);
  const realCandidate = resolveRealIfPossible(candidate);
  const insideWorkspace = isInsideDirectory(realWs, realCandidate);

  if (mode === 'write' && opts.protectLibrary && isProtectedTarget(realCandidate, opts.protectedDirs)) {
    throw new Error('已启用「保护栖读文献库」底线，禁止直接修改或覆盖原始 PDF 库与数据库目录');
  }

  if (!insideWorkspace && opts.writePolicy !== 'full') {
    throw new Error(
      mode === 'write'
        ? '当前权限模式禁止写入工作区之外的路径（如需跨目录操作，请切换为「完全开放」模式或更换工作区目录）'
        : '当前权限模式仅允许读取科研实验工作区内的文件',
    );
  }

  const relPath = insideWorkspace ? (relative(realWs, realCandidate).replace(/\\/g, '/') || '.') : realCandidate;
  return { absPath: realCandidate, relPath, insideWorkspace };
}

/**
 * Assess whether a shell command is safe for automatic execution in `workspace_auto` mode,
 * requires explicit user approval, or is blocked by library protection.
 */
export function classifyCommandRisk(
  command: string,
  opts: Pick<WorkspaceRuntimeOptions, 'workspaceDir' | 'protectLibrary' | 'protectedDirs'>,
): CommandRiskAssessment {
  const cmd = command.trim();
  if (!cmd) return { level: 'blocked', reason: '命令不能为空' };

  const lower = cmd.toLowerCase();

  // Hard system-destruction guards (always require explicit approval even if someone tries)
  if (
    /\b(format\s+[a-z]:|diskpart|bcdedit|shutdown\s+\/|reg\s+delete)\b/i.test(cmd)
    || /\brm\s+-[a-z]*r[a-z]*f\s+\/(\s|$)/i.test(cmd)
  ) {
    return { level: 'blocked', reason: '检测到高危系统破坏性命令，已禁止执行' };
  }

  // Protect Qidu's own PDF library & SQLite databases if protection is enabled
  if (opts.protectLibrary) {
    for (const dir of opts.protectedDirs) {
      if (!dir) continue;
      const normDir = normForCompare(dir);
      const normForward = normDir.replace(/\\/g, '/');
      if (lower.includes(normDir) || lower.includes(normForward)) {
        return { level: 'blocked', reason: '命令直接指向受保护的栖读文献库/数据库目录（可在设置中调整保护开关）' };
      }
    }
    if (/\b(library\.sqlite|agent\.sqlite|translation\.sqlite|research\.sqlite)\b/i.test(cmd)) {
      return { level: 'blocked', reason: '命令涉及栖读内部 SQLite 数据库文件，受文献库保护底线拦截' };
    }
  }

  // Destructive or network/installer commands always need approval in workspace_auto
  if (
    /\b(remove-item|del\s|erase\s|rmdir|rd\s|rm\s|mv\s|move-item|curl\s|wget\s|invoke-webrequest|invoke-restmethod|iwr\s|irm\s|start-process|pip\s+install|conda\s+install|npm\s+install|winget|choco|scoop|git\s+push|git\s+reset\s+--hard|git\s+clean)\b/i.test(cmd)
    || /\.\.[\\/]/.test(cmd)
  ) {
    return { level: 'requires_approval', reason: '包含删除、移动、联网安装或跨目录访问操作，需人工确认' };
  }

  // Common safe research compute / compile / inspection commands inside workspace
  const safePrefix = /^(python3?|py|pytest|xelatex|pdflatex|lualatex|latexmk|bibtex|biber|tectonic|rscript|julia|node|javac|java|gcc|g\+\+|cargo|go\s+run|dir|ls|get-childitem|get-content|cat|type|head|tail|wc|rg|grep|findstr|select-string|git\s+(status|diff|log))\b/i;
  if (safePrefix.test(cmd) && !/[`]|&&\s*(rm|del|remove-item)/i.test(cmd)) {
    return { level: 'safe_workspace' };
  }

  return { level: 'requires_approval', reason: '通用终端命令在「工作区自动」模式下需确认后执行' };
}

export function listWorkspaceFiles(
  opts: WorkspaceRuntimeOptions,
  subPath = '.',
  maxDepth = 3,
  maxEntries = 180,
): { root: string; entries: Array<{ relPath: string; type: 'file' | 'dir'; sizeBytes?: number }>; truncated: boolean } {
  const resolved = resolveWorkspaceFilePath(opts, subPath || '.', 'read');
  if (!existsSync(resolved.absPath)) {
    throw new Error(`目录不存在：${subPath}`);
  }
  const st = statSync(resolved.absPath);
  if (!st.isDirectory()) {
    return {
      root: resolved.relPath,
      entries: [{ relPath: resolved.relPath, type: 'file', sizeBytes: st.size }],
      truncated: false,
    };
  }

  const wsReal = resolveRealIfPossible(opts.workspaceDir);
  const depthLimit = Math.max(1, Math.min(6, Math.floor(maxDepth)));
  const limit = Math.max(10, Math.min(300, Math.floor(maxEntries)));
  const entries: Array<{ relPath: string; type: 'file' | 'dir'; sizeBytes?: number }> = [];
  let truncated = false;

  const walk = (dir: string, depth: number) => {
    if (entries.length >= limit) {
      truncated = true;
      return;
    }
    let items;
    try {
      items = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const item of items) {
      if (entries.length >= limit) {
        truncated = true;
        return;
      }
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory() && IGNORED_DIRS.has(item.name)) continue;
      const full = join(dir, item.name);
      const rel = relative(wsReal, full).replace(/\\/g, '/');
      if (item.isDirectory()) {
        entries.push({ relPath: rel + '/', type: 'dir' });
        if (depth < depthLimit) walk(full, depth + 1);
      } else if (item.isFile()) {
        let sizeBytes = 0;
        try { sizeBytes = statSync(full).size; } catch { /* ignore */ }
        entries.push({ relPath: rel, type: 'file', sizeBytes });
      }
    }
  };

  walk(resolved.absPath, 1);
  return { root: resolved.relPath, entries, truncated };
}

export function readWorkspaceTextFile(
  opts: WorkspaceRuntimeOptions,
  filePath: string,
  startLine = 1,
  endLine?: number,
): { relPath: string; totalLines: number; startLine: number; endLine: number; content: string } {
  const resolved = resolveWorkspaceFilePath(opts, filePath, 'read');
  if (!existsSync(resolved.absPath)) throw new Error(`文件不存在：${filePath}`);
  const st = lstatSync(resolved.absPath);
  if (!st.isFile()) throw new Error(`目标不是普通文件：${filePath}`);
  if (st.size > MAX_FILE_READ_BYTES * 8) {
    throw new Error(`文件过大（${(st.size / 1024 / 1024).toFixed(1)} MB），请使用 grep_workspace 或脚本按需读取`);
  }
  const buf = readFileSync(resolved.absPath);
  if (buf.subarray(0, 4096).includes(0)) {
    throw new Error('目标文件为二进制文件（如 PDF/图片），请使用专用工具或脚本处理');
  }
  const text = buf.toString('utf8');
  const lines = text.split(/\r?\n/);
  const totalLines = lines.length;
  const from = Math.max(1, Math.min(totalLines, Math.floor(startLine || 1)));
  const defaultTo = Math.min(totalLines, from + 299);
  const to = endLine ? Math.max(from, Math.min(totalLines, Math.min(from + 399, Math.floor(endLine)))) : defaultTo;

  const numbered: string[] = [];
  let charBudget = 24_000;
  let actualEnd = from - 1;
  for (let i = from; i <= to; i++) {
    const lineStr = `${i}: ${lines[i - 1] ?? ''}`;
    if (numbered.length > 0 && lineStr.length > charBudget) break;
    numbered.push(lineStr);
    charBudget -= lineStr.length + 1;
    actualEnd = i;
  }
  return {
    relPath: resolved.relPath,
    totalLines,
    startLine: from,
    endLine: Math.max(from, actualEnd),
    content: numbered.join('\n'),
  };
}

export function grepWorkspaceFiles(
  opts: WorkspaceRuntimeOptions,
  pattern: string,
  subPath = '.',
  options?: { isRegex?: boolean; ignoreCase?: boolean; extensions?: string[]; maxMatches?: number },
): { matches: Array<{ relPath: string; line: number; text: string }>; filesSearched: number; truncated: boolean } {
  const cleanPattern = pattern.trim();
  if (!cleanPattern) throw new Error('grep 搜索词不能为空');
  const resolved = resolveWorkspaceFilePath(opts, subPath || '.', 'read');
  if (!existsSync(resolved.absPath)) throw new Error(`搜索路径不存在：${subPath}`);

  let matcher: RegExp;
  const flags = options?.ignoreCase !== false ? 'i' : '';
  if (options?.isRegex) {
    try {
      matcher = new RegExp(cleanPattern, flags);
    } catch (cause) {
      throw new Error(`正则表达式无效：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  } else {
    const escaped = cleanPattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    matcher = new RegExp(escaped, flags);
  }

  const extSet = options?.extensions?.length
    ? new Set(options.extensions.map(e => (e.startsWith('.') ? e.toLowerCase() : '.' + e.toLowerCase())))
    : null;
  const maxMatches = Math.max(1, Math.min(100, Math.floor(options?.maxMatches ?? 60)));
  const wsReal = resolveRealIfPossible(opts.workspaceDir);

  const matches: Array<{ relPath: string; line: number; text: string }> = [];
  let filesSearched = 0;
  let truncated = false;

  const searchFile = (fullPath: string) => {
    if (matches.length >= maxMatches) {
      truncated = true;
      return;
    }
    const ext = extname(fullPath).toLowerCase();
    if (extSet && !extSet.has(ext)) return;
    let st;
    try { st = statSync(fullPath); } catch { return; }
    if (!st.isFile() || st.size === 0 || st.size > MAX_GREP_FILE_BYTES) return;
    let buf: Buffer;
    try { buf = readFileSync(fullPath); } catch { return; }
    if (buf.subarray(0, 2048).includes(0)) return;
    filesSearched++;
    const rel = relative(wsReal, fullPath).replace(/\\/g, '/');
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (matcher.test(lines[i])) {
        matches.push({ relPath: rel, line: i + 1, text: lines[i].trim().slice(0, 240) });
        if (matches.length >= maxMatches) {
          truncated = true;
          return;
        }
      }
    }
  };

  const walk = (target: string, depth: number) => {
    if (truncated || depth > 7) return;
    const st = lstatSync(target);
    if (st.isSymbolicLink()) return;
    if (st.isFile()) {
      searchFile(target);
      return;
    }
    if (!st.isDirectory()) return;
    let items;
    try { items = readdirSync(target, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (truncated) return;
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory() && IGNORED_DIRS.has(item.name)) continue;
      walk(join(target, item.name), depth + 1);
    }
  };

  walk(resolved.absPath, 0);
  return { matches, filesSearched, truncated };
}

export function writeWorkspaceTextFile(
  opts: WorkspaceRuntimeOptions,
  filePath: string,
  content: string,
): { relPath: string; bytesWritten: number; artifact?: AgentToolArtifact } {
  const resolved = resolveWorkspaceFilePath(opts, filePath, 'write');
  mkdirSync(dirname(resolved.absPath), { recursive: true });
  writeFileSync(resolved.absPath, content, 'utf8');
  const bytesWritten = Buffer.byteLength(content, 'utf8');
  const artifact = resolved.insideWorkspace ? buildArtifactFromFile(opts.workspaceDir, resolved.absPath) : undefined;
  return { relPath: resolved.relPath, bytesWritten, ...(artifact ? { artifact } : {}) };
}

export function editWorkspaceTextFile(
  opts: WorkspaceRuntimeOptions,
  filePath: string,
  target: string,
  replacement: string,
  replaceAll = false,
): { relPath: string; occurrences: number } {
  if (!target) throw new Error('target 替换目标文本不能为空');
  const resolved = resolveWorkspaceFilePath(opts, filePath, 'write');
  if (!existsSync(resolved.absPath)) throw new Error(`文件不存在，无法局部修改：${filePath}`);
  const original = readFileSync(resolved.absPath, 'utf8');
  const count = original.split(target).length - 1;
  if (count === 0) {
    throw new Error('在文件中未找到与 target 完全匹配的文本片段，请先用 read_workspace_file 确认上下文');
  }
  if (count > 1 && !replaceAll) {
    throw new Error(`target 在文件中匹配到 ${count} 处，请提供更长上下文以唯一定位，或设置 replaceAll=true`);
  }
  const updated = replaceAll ? original.split(target).join(replacement) : original.replace(target, replacement);
  writeFileSync(resolved.absPath, updated, 'utf8');
  return { relPath: resolved.relPath, occurrences: replaceAll ? count : 1 };
}

function buildArtifactFromFile(workspaceDir: string, absPath: string): AgentToolArtifact | undefined {
  const ext = extname(absPath).toLowerCase();
  if (!ARTIFACT_EXTS.has(ext)) return undefined;
  let st;
  try { st = statSync(absPath); } catch { return undefined; }
  if (!st.isFile() || st.size === 0) return undefined;

  const wsReal = resolveRealIfPossible(workspaceDir);
  const relPath = relative(wsReal, absPath).replace(/\\/g, '/');
  if (!relPath || relPath.startsWith('..')) return undefined;
  const name = relPath.split('/').pop() || relPath;

  const imageMime = IMAGE_MIME_BY_EXT[ext];
  if (imageMime) {
    let previewDataUrl: string | undefined;
    if (st.size <= MAX_INLINE_IMAGE_BYTES) {
      try {
        const b64 = readFileSync(absPath).toString('base64');
        previewDataUrl = `data:${imageMime};base64,${b64}`;
      } catch { /* ignore */ }
    }
    return { kind: 'image', name, relPath, sizeBytes: st.size, ...(previewDataUrl ? { previewDataUrl } : {}) };
  }
  if (ext === '.pdf') {
    return { kind: 'pdf', name, relPath, sizeBytes: st.size };
  }
  return { kind: 'file', name, relPath, sizeBytes: st.size };
}

function snapshotWorkspaceMtimes(rootDir: string, maxDepth = 4): Map<string, number> {
  const map = new Map<string, number>();
  let visited = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || visited > 2000) return;
    let items;
    try { items = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (visited > 2000) return;
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory() && IGNORED_DIRS.has(item.name)) continue;
      const full = join(dir, item.name);
      visited++;
      if (item.isDirectory()) {
        walk(full, depth + 1);
      } else if (item.isFile()) {
        const ext = extname(item.name).toLowerCase();
        if (!ARTIFACT_EXTS.has(ext)) continue;
        try { map.set(full, statSync(full).mtimeMs); } catch { /* ignore */ }
      }
    }
  };
  walk(rootDir, 1);
  return map;
}

function killProcessTree(pid: number | undefined): void {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.unref();
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
  }
}

export interface RunCommandResult {
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  artifacts: AgentToolArtifact[];
}

export async function runWorkspaceCommand(
  opts: WorkspaceRuntimeOptions,
  command: string,
  subCwd?: string,
  timeoutSecOverride?: number,
): Promise<RunCommandResult> {
  const cwdResolved = resolveWorkspaceFilePath(opts, subCwd?.trim() || '.', 'read');
  if (!existsSync(cwdResolved.absPath) || !statSync(cwdResolved.absPath).isDirectory()) {
    throw new Error(`工作目录不存在：${subCwd || '.'}`);
  }

  const wsReal = resolveRealIfPossible(opts.workspaceDir);
  const beforeFiles = snapshotWorkspaceMtimes(wsReal);

  const timeoutSec = Math.max(5, Math.min(600, Math.floor(timeoutSecOverride ?? opts.commandTimeoutSec ?? (DEFAULT_CMD_TIMEOUT_MS / 1000))));
  const timeoutMs = timeoutSec * 1000;
  const startedAt = Date.now();

  const shellBin = process.platform === 'win32' ? 'powershell.exe' : '/bin/sh';
  const shellArgs = process.platform === 'win32'
    ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ${command}`]
    : ['-lc', command];

  return await new Promise<RunCommandResult>((resolvePromise, rejectPromise) => {
    const child = spawn(shellBin, shellArgs, {
      cwd: cwdResolved.absPath,
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
      },
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const append = (cur: string, chunk: Buffer) => {
      if (cur.length >= MAX_CMD_OUTPUT_CHARS) return cur;
      const piece = chunk.toString('utf8');
      const remaining = MAX_CMD_OUTPUT_CHARS - cur.length;
      return cur + (piece.length > remaining ? piece.slice(0, remaining) + '\n…（输出过长已截断）' : piece);
    };

    child.stdout?.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk); });

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);

      // Scan newly created or updated artifacts inside workspace
      const afterFiles = snapshotWorkspaceMtimes(wsReal);
      const changedPaths: Array<{ path: string; mtime: number }> = [];
      for (const [fullPath, mtime] of afterFiles.entries()) {
        const prev = beforeFiles.get(fullPath);
        if (prev === undefined || mtime > prev + 10) {
          changedPaths.push({ path: fullPath, mtime });
        }
      }
      changedPaths.sort((a, b) => b.mtime - a.mtime);

      const artifacts: AgentToolArtifact[] = [];
      // Prioritize images & PDFs first so plots and compiled LaTeX show up prominently
      const prioritySort = (p: string) => {
        const e = extname(p).toLowerCase();
        if (e in IMAGE_MIME_BY_EXT) return 0;
        if (e === '.pdf') return 1;
        return 2;
      };
      changedPaths.sort((a, b) => prioritySort(a.path) - prioritySort(b.path) || b.mtime - a.mtime);
      for (const item of changedPaths.slice(0, 8)) {
        const art = buildArtifactFromFile(wsReal, item.path);
        if (art) artifacts.push(art);
      }

      resolvePromise({
        exitCode,
        timedOut,
        aborted,
        durationMs: Date.now() - startedAt,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        artifacts,
      });
    };

    const onAbort = () => {
      aborted = true;
      killProcessTree(child.pid);
    };
    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
      } else {
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, timeoutMs);

    child.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      rejectPromise(new Error(`启动本地命令失败：${err.message}`));
    });
    child.on('close', code => finish(code));
  });
}
