/** Research workspace filesystem and local toolchain execution tools. */

import {
  classifyCommandRisk,
  editWorkspaceTextFile,
  grepWorkspaceFiles,
  listWorkspaceFiles,
  readWorkspaceTextFile,
  resolveWorkspaceFilePath,
  runWorkspaceCommand,
  writeWorkspaceTextFile,
} from '../workspace';
import {
  asInt,
  asString,
  truncateOutput,
  type AgentToolContext,
  type OpenAiToolDefinition,
  type PreparedToolCall,
} from './types';

export const WORKSPACE_TOOL_DEFINITIONS: readonly OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'list_workspace_files',
      description: '【只读·实验工作区】列出科研实验工作区（如非 C 盘项目目录）中的文件与子目录结构，用于了解已有脚本、数据集、LaTeX 模板与实验输出。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的子目录路径（默认 "." 表示工作区根目录）' },
          maxDepth: { type: 'integer', description: '遍历深度上限（1-6，默认 3）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_workspace_file',
      description: '【只读·实验工作区】按行范围读取科研实验工作区内的代码、LaTeX 源码、CSV 数据或日志文本。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '目标文件相对路径（如 "reproduce.py" 或 "paper/main.tex"）' },
          startLine: { type: 'integer', description: '起始行号（从 1 开始，默认 1）' },
          endLine: { type: 'integer', description: '结束行号（含，单次最多 400 行）' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep_workspace',
      description: '【只读·实验工作区】在科研实验工作区文件中按关键词或正则表达式精确搜索（类似 grep/ripgrep），返回命中文件、行号与代码行。',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: '要搜索的文本或正则表达式' },
          path: { type: 'string', description: '可选相对目录或文件（默认 "."）' },
          isRegex: { type: 'boolean', description: '是否按正则表达式匹配（默认 false）' },
          ignoreCase: { type: 'boolean', description: '是否忽略大小写（默认 true）' },
          extensions: { type: 'array', items: { type: 'string' }, description: '可选扩展名筛选（如 [".py", ".tex", ".csv"]）' },
          maxMatches: { type: 'integer', description: '最多返回匹配条数（1-100，默认 60）' },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_workspace_file',
      description: '【写入·实验工作区】在科研实验工作区创建或覆盖文本文件（如 Python 复现脚本、LaTeX 排版源码 .tex、.bib、实验配置文件）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '目标相对路径（如 "exp1/reproduce.py" 或 "latex/paper.tex"）' },
          content: { type: 'string', description: '完整 UTF-8 文件内容' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_workspace_file',
      description: '【写入·实验工作区】对已有工作区文件执行精准文本替换（用于修复 Python 报错、调整 LaTeX 排版参数或超参）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '目标文件路径' },
          target: { type: 'string', description: '原文件中精确匹配的待替换片段' },
          replacement: { type: 'string', description: '替换后的新片段' },
          replaceAll: { type: 'boolean', description: '是否替换全部匹配项（默认 false，要求唯一匹配）' },
        },
        required: ['path', 'target', 'replacement'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: '【执行·本地工具链】在科研实验工作区目录中运行本地命令（Windows PowerShell / POSIX sh），可用于运行 python/pytest 复现代码画图、调用 xelatex/pdflatex 编译 LaTeX、执行 Java/R/Node/grep 等脚本。运行后会自动收集新生成的图片（PNG/SVG）与 PDF 产物并在对话卡片内联预览。',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的完整命令（例如 "python reproduce.py" 或 "xelatex -interaction=nonstopmode paper.tex"）' },
          cwd: { type: 'string', description: '可选相对工作区的子目录（默认工作区根目录）' },
          timeoutSec: { type: 'integer', description: '超时秒数（10-600，默认按设置）' },
        },
        required: ['command'],
      },
    },
  },
];

export function prepareWorkspaceToolCall(
  toolName: string,
  args: Record<string, unknown>,
  ctx: AgentToolContext,
): PreparedToolCall | null {
  switch (toolName) {
    case 'list_workspace_files': {
      const subPath = asString(args.path, 300) || '.';
      const maxDepth = asInt(args.maxDepth, 3, 1, 6);
      return {
        name: toolName,
        label: '浏览实验工作区',
        permission: 'read',
        argsSummary: subPath === '.' ? `工作区根目录（深度 ${maxDepth}）` : `${subPath}（深度 ${maxDepth}）`,
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            return {
              output: '尚未配置科研实验工作区目录。请提示用户点击顶部「选择工作区」按钮（建议选择非 C 盘目录）。',
              summary: '未配置工作区',
            };
          }
          const res = listWorkspaceFiles(ctx.workspace, subPath, maxDepth);
          return {
            output: truncateOutput(JSON.stringify({
              workspaceDir: ctx.workspace.workspaceDir,
              root: res.root,
              count: res.entries.length,
              truncated: res.truncated,
              entries: res.entries,
            }, null, 2)),
            summary: `列出 ${res.entries.length} 项${res.truncated ? '（已截断）' : ''}`,
          };
        },
      };
    }

    case 'read_workspace_file': {
      const filePath = asString(args.path, 400);
      const startLine = asInt(args.startLine, 1, 1, 100000);
      const endLine = args.endLine !== undefined ? asInt(args.endLine, startLine + 299, startLine, 100000) : undefined;
      return {
        name: toolName,
        label: '读取工作区文件',
        permission: 'read',
        argsSummary: `${filePath || '未指定'}（L${startLine}${endLine ? `-L${endLine}` : ''}）`,
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            return { output: '尚未配置科研实验工作区目录，请先在顶部选择工作区。', summary: '未配置工作区' };
          }
          if (!filePath) return { output: '缺少 path 参数。', summary: '参数缺失' };
          const res = readWorkspaceTextFile(ctx.workspace, filePath, startLine, endLine);
          return {
            output: truncateOutput(`【${res.relPath} | 第 ${res.startLine}-${res.endLine} 行 / 共 ${res.totalLines} 行】\n${res.content}`),
            summary: `已读 ${res.relPath}（L${res.startLine}-${res.endLine}）`,
          };
        },
      };
    }

    case 'grep_workspace': {
      const pattern = asString(args.pattern, 240);
      const subPath = asString(args.path, 300) || '.';
      const isRegex = args.isRegex === true;
      const ignoreCase = args.ignoreCase !== false;
      const extensions = Array.isArray(args.extensions)
        ? args.extensions.filter((e): e is string => typeof e === 'string' && e.trim().length > 0).slice(0, 12)
        : undefined;
      const maxMatches = asInt(args.maxMatches, 60, 1, 100);
      return {
        name: toolName,
        label: '工作区 Grep 搜索',
        permission: 'read',
        argsSummary: `“${pattern}”${subPath !== '.' ? ` @ ${subPath}` : ''}${isRegex ? ' (正则)' : ''}`,
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            return { output: '尚未配置科研实验工作区目录，请先在顶部选择工作区。', summary: '未配置工作区' };
          }
          if (!pattern) return { output: '搜索词不能为空。', summary: '参数缺失' };
          const res = grepWorkspaceFiles(ctx.workspace, pattern, subPath, { isRegex, ignoreCase, extensions, maxMatches });
          if (!res.matches.length) {
            return {
              output: `在工作区检索了 ${res.filesSearched} 个文本文件，未找到“${pattern}”。`,
              summary: `搜索 ${res.filesSearched} 个文件，无命中`,
            };
          }
          const lines = res.matches.map(m => `${m.relPath}:${m.line}: ${m.text}`);
          return {
            output: truncateOutput(`命中 ${res.matches.length} 处（已检索 ${res.filesSearched} 个文件${res.truncated ? '，已达上限' : ''}）：\n${lines.join('\n')}`),
            summary: `命中 ${res.matches.length} 处（${res.filesSearched} 文件）`,
          };
        },
      };
    }

    case 'write_workspace_file': {
      const filePath = asString(args.path, 400);
      const content = typeof args.content === 'string' ? args.content.slice(0, 400_000) : '';
      let insideWs = false;
      let blockedReason: string | undefined;
      if (ctx.workspace?.workspaceDir.trim() && filePath) {
        try {
          const check = resolveWorkspaceFilePath(ctx.workspace, filePath, 'write');
          insideWs = check.insideWorkspace;
        } catch (cause) {
          blockedReason = cause instanceof Error ? cause.message : String(cause);
        }
      }
      const lineCount = content ? content.split(/\r?\n/).length : 0;
      return {
        name: toolName,
        label: '写入工作区文件',
        permission: 'write',
        autoApproveInWorkspace: insideWs && !blockedReason,
        ...(blockedReason ? { blockedReason } : {}),
        argsSummary: `${filePath || '未指定'}（${lineCount} 行）`,
        preview: `目标文件：${filePath || '(未指定)'}\n行数：${lineCount} 行 · ${Buffer.byteLength(content, 'utf8')} 字节\n---\n${content.slice(0, 700)}${content.length > 700 ? '\n…' : ''}`,
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            throw new Error('尚未设置科研实验工作区目录，请先在顶部点击「选择工作区」（建议选择非 C 盘目录）');
          }
          if (!filePath) throw new Error('缺少文件路径 path');
          const res = writeWorkspaceTextFile(ctx.workspace, filePath, content);
          return {
            output: JSON.stringify({
              status: 'written',
              path: res.relPath,
              bytesWritten: res.bytesWritten,
              lineCount,
            }),
            summary: `已写入 ${res.relPath}（${lineCount} 行）`,
            ...(res.artifact ? { artifacts: [res.artifact] } : {}),
          };
        },
      };
    }

    case 'edit_workspace_file': {
      const filePath = asString(args.path, 400);
      const target = typeof args.target === 'string' ? args.target.slice(0, 120_000) : '';
      const replacement = typeof args.replacement === 'string' ? args.replacement.slice(0, 120_000) : '';
      const replaceAll = args.replaceAll === true;
      let insideWs = false;
      let blockedReason: string | undefined;
      if (ctx.workspace?.workspaceDir.trim() && filePath) {
        try {
          const check = resolveWorkspaceFilePath(ctx.workspace, filePath, 'write');
          insideWs = check.insideWorkspace;
        } catch (cause) {
          blockedReason = cause instanceof Error ? cause.message : String(cause);
        }
      }
      return {
        name: toolName,
        label: '局部修改工作区文件',
        permission: 'write',
        autoApproveInWorkspace: insideWs && !blockedReason,
        ...(blockedReason ? { blockedReason } : {}),
        argsSummary: `${filePath || '未指定'}${replaceAll ? ' (全部替换)' : ''}`,
        preview: `目标文件：${filePath || '(未指定)'}\n--- 原片段 ---\n${target.slice(0, 320)}\n+++ 新片段 +++\n${replacement.slice(0, 320)}`,
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            throw new Error('尚未设置科研实验工作区目录，请先在顶部点击「选择工作区」');
          }
          if (!filePath) throw new Error('缺少文件路径 path');
          const res = editWorkspaceTextFile(ctx.workspace, filePath, target, replacement, replaceAll);
          return {
            output: JSON.stringify({ status: 'edited', path: res.relPath, occurrences: res.occurrences }),
            summary: `已修改 ${res.relPath}（替换 ${res.occurrences} 处）`,
          };
        },
      };
    }

    case 'run_command': {
      const command = typeof args.command === 'string' ? args.command.trim().slice(0, 4000) : '';
      const subCwd = asString(args.cwd, 300);
      const timeoutSec = args.timeoutSec !== undefined ? asInt(args.timeoutSec, 60, 5, 600) : undefined;
      let risk = { level: 'requires_approval' as 'safe_workspace' | 'requires_approval' | 'blocked', reason: undefined as string | undefined };
      if (ctx.workspace?.workspaceDir.trim() && command) {
        const assessed = classifyCommandRisk(command, ctx.workspace);
        risk = { level: assessed.level, reason: assessed.reason };
      }
      const blockedReason = risk.level === 'blocked' ? risk.reason : undefined;
      return {
        name: toolName,
        label: '执行本地命令',
        permission: 'write',
        autoApproveInWorkspace: risk.level === 'safe_workspace',
        ...(blockedReason ? { blockedReason } : {}),
        argsSummary: command.slice(0, 120) + (command.length > 120 ? '…' : ''),
        preview: [
          `工作目录：${ctx.workspace?.workspaceDir || '(未设置工作区)'}${subCwd ? ` / ${subCwd}` : ''}`,
          `命令：${command || '(空命令)'}`,
          risk.reason ? `风险提示：${risk.reason}` : '',
        ].filter(Boolean).join('\n'),
        async execute() {
          if (!ctx.workspace || !ctx.workspace.workspaceDir.trim()) {
            throw new Error('尚未设置科研实验工作区目录，请先在顶部点击「选择工作区」（建议选择非 C 盘目录）');
          }
          if (!command) throw new Error('command 命令不能为空');
          const res = await runWorkspaceCommand(ctx.workspace, command, subCwd || undefined, timeoutSec);
          const statusLabel = res.aborted
            ? '已中止'
            : res.timedOut
              ? '执行超时'
              : res.exitCode === 0
                ? '成功'
                : `退出码 ${res.exitCode ?? '?'}`;
          const artSummary = res.artifacts.length > 0 ? ` · 产出 ${res.artifacts.length} 个文件` : '';
          return {
            output: truncateOutput(JSON.stringify({
              exitCode: res.exitCode,
              timedOut: res.timedOut,
              aborted: res.aborted,
              durationMs: res.durationMs,
              stdout: res.stdout,
              stderr: res.stderr,
              artifacts: res.artifacts.map(a => ({ kind: a.kind, name: a.name, relPath: a.relPath, sizeBytes: a.sizeBytes })),
            }, null, 2)),
            summary: `${statusLabel}（${(res.durationMs / 1000).toFixed(1)}s${artSummary}）`,
            ...(res.artifacts.length > 0 ? { artifacts: res.artifacts } : {}),
          };
        },
      };
    }

    default:
      return null;
  }
}
