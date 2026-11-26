import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyCommandRisk,
  editWorkspaceTextFile,
  grepWorkspaceFiles,
  listWorkspaceFiles,
  readWorkspaceTextFile,
  resolveWorkspaceFilePath,
  runWorkspaceCommand,
  writeWorkspaceTextFile,
  type WorkspaceRuntimeOptions,
} from '../src/main/agent/workspace';
import {
  buildStorageInfo,
  configureDataStorageDir,
  resolveStartupDataDir,
} from '../src/main/library/storage-config';
import { ResearchAgentService } from '../src/main/agent/harness';
import type { AgentLibraryPort } from '../src/main/agent/tools';
import type { AgentStreamEvent } from '../src/shared/agent';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('workspace file primitives enforce sandbox boundaries, library protection, and grep/edit', () => {
  const root = makeTempDir('qidu-ws-test-');
  const wsDir = join(root, 'workspace');
  const libDir = join(root, 'qidu-data');
  mkdirSync(wsDir, { recursive: true });
  mkdirSync(join(libDir, 'library'), { recursive: true });

  const opts: WorkspaceRuntimeOptions = {
    workspaceDir: wsDir,
    writePolicy: 'workspace_auto',
    protectLibrary: true,
    protectedDirs: [libDir],
  };

  try {
    const written = writeWorkspaceTextFile(opts, 'exp/model.py', 'import math\n\ndef loss_fn(x):\n    return x * 2\n');
    assert.equal(written.relPath, 'exp/model.py');
    assert.ok(written.bytesWritten > 0);

    const edited = editWorkspaceTextFile(opts, 'exp/model.py', 'return x * 2', 'return math.sqrt(x)');
    assert.equal(edited.occurrences, 1);

    const readRes = readWorkspaceTextFile(opts, 'exp/model.py', 1, 10);
    assert.equal(readRes.totalLines, 5);
    assert.match(readRes.content, /4:     return math\.sqrt\(x\)/);

    const listed = listWorkspaceFiles(opts, '.', 3);
    assert.ok(listed.entries.some(e => e.relPath === 'exp/model.py' && e.type === 'file'));

    const grepRes = grepWorkspaceFiles(opts, 'math\\.sqrt', '.', { isRegex: true, extensions: ['.py'] });
    assert.equal(grepRes.matches.length, 1);
    assert.equal(grepRes.matches[0].line, 4);

    // Path traversal outside workspace is rejected in workspace_auto
    assert.throws(
      () => resolveWorkspaceFilePath(opts, '../outside.txt', 'write'),
      /禁止写入工作区之外/,
    );

    // Even in full mode, protectLibrary blocks writing into Qidu library/data dir
    const fullProtected: WorkspaceRuntimeOptions = { ...opts, writePolicy: 'full', protectLibrary: true };
    assert.throws(
      () => resolveWorkspaceFilePath(fullProtected, join(libDir, 'library', 'hack.pdf'), 'write'),
      /保护栖读文献库/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('classifyCommandRisk distinguishes safe research commands, approval-required commands, and blocked library writes', () => {
  const root = makeTempDir('qidu-risk-');
  const wsDir = join(root, 'ws');
  const libDir = join(root, 'qidu-data');
  mkdirSync(wsDir, { recursive: true });
  mkdirSync(libDir, { recursive: true });

  const opts = { workspaceDir: wsDir, protectLibrary: true, protectedDirs: [libDir] };
  try {
    assert.equal(classifyCommandRisk('python reproduce.py --seed 42', opts).level, 'safe_workspace');
    assert.equal(classifyCommandRisk('xelatex -interaction=nonstopmode paper.tex', opts).level, 'safe_workspace');
    assert.equal(classifyCommandRisk('rg "loss_fn" .', opts).level, 'safe_workspace');

    assert.equal(classifyCommandRisk('pip install torch', opts).level, 'requires_approval');
    assert.equal(classifyCommandRisk('Remove-Item -Recurse ./tmp', opts).level, 'requires_approval');

    assert.equal(classifyCommandRisk(`del "${join(libDir, 'library.sqlite')}"`, opts).level, 'blocked');
    assert.equal(classifyCommandRisk('rm -rf /', opts).level, 'blocked');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runWorkspaceCommand captures stdout and auto-detects newly generated SVG and PDF artifacts', async () => {
  const root = makeTempDir('qidu-cmd-');
  const wsDir = join(root, 'ws');
  mkdirSync(wsDir, { recursive: true });
  const opts: WorkspaceRuntimeOptions = {
    workspaceDir: wsDir,
    writePolicy: 'workspace_auto',
    protectLibrary: true,
    protectedDirs: [],
    commandTimeoutSec: 30,
  };
  try {
    const script = [
      'const fs = require("node:fs");',
      'fs.writeFileSync("plot.svg", "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"20\\" height=\\"20\\"><circle cx=\\"10\\" cy=\\"10\\" r=\\"8\\"/></svg>");',
      'fs.writeFileSync("paper.pdf", "%PDF-1.4\\n%EOF\\n");',
      'console.log("repro_ok:0.987");',
    ].join(' ');
    writeWorkspaceTextFile(opts, 'gen.js', script);

    const res = await runWorkspaceCommand(opts, 'node gen.js');
    assert.equal(res.exitCode, 0);
    assert.equal(res.timedOut, false);
    assert.match(res.stdout, /repro_ok:0\.987/);

    const svgArt = res.artifacts.find(a => a.name === 'plot.svg');
    const pdfArt = res.artifacts.find(a => a.name === 'paper.pdf');
    assert.ok(svgArt && svgArt.kind === 'image');
    assert.ok(svgArt.previewDataUrl?.startsWith('data:image/svg+xml;base64,'));
    assert.ok(pdfArt && pdfArt.kind === 'pdf');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('storage-config resolves tiny pointer file and safely copies library data to non-system target', () => {
  const root = makeTempDir('qidu-store-');
  const pointerDir = join(root, 'pointer-c');
  const activeDir = join(root, 'active-old');
  const targetDir = join(root, 'target-d');
  mkdirSync(join(activeDir, 'library'), { recursive: true });
  writeFileSync(join(activeDir, 'library', 'sample.txt'), 'pdf-data', 'utf8');
  writeFileSync(join(activeDir, 'agent.sqlite'), 'db-bytes', 'utf8');

  try {
    // Initially falls back to pointerDir
    const init = resolveStartupDataDir(pointerDir);
    assert.equal(init.activeDataDir, pointerDir);
    assert.equal(init.configuredDataDir, null);

    // Env override bypasses pointer
    const forced = resolveStartupDataDir(pointerDir, activeDir);
    assert.equal(forced.activeDataDir, activeDir);
    assert.equal(forced.configuredDataDir, null);

    // Rejects nested target
    assert.throws(() => configureDataStorageDir(pointerDir, activeDir, join(activeDir, 'sub')), /互相嵌套/);

    // Configures and copies entries safely without deleting originals
    const migrated = configureDataStorageDir(pointerDir, activeDir, targetDir);
    assert.equal(migrated.copiedEntries, 2);
    assert.equal(migrated.info.restartRequired, true);
    assert.equal(migrated.info.configuredDataDir, targetDir);
    assert.equal(readFileSync(join(targetDir, 'library', 'sample.txt'), 'utf8'), 'pdf-data');
    assert.equal(existsSync(join(activeDir, 'library', 'sample.txt')), true);

    // Next startup resolves directly to targetDir
    const nextBoot = resolveStartupDataDir(pointerDir);
    assert.equal(nextBoot.activeDataDir, targetDir);
    assert.equal(buildStorageInfo(pointerDir, targetDir).restartRequired, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ResearchAgentService workspace_auto runs workspace write + node script without approval and attaches artifacts', async () => {
  const root = makeTempDir('qidu-agent-ws-');
  const dataDir = join(root, 'data');
  const wsDir = join(root, 'ws');
  mkdirSync(wsDir, { recursive: true });

  const events: AgentStreamEvent[] = [];
  let turn = 0;
  const mockFetch = (async () => {
    turn++;
    const payload = turn === 1
      ? {
          choices: [{
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_write',
                  type: 'function',
                  function: {
                    name: 'write_workspace_file',
                    arguments: JSON.stringify({
                      path: 'run.js',
                      content: 'require("node:fs").writeFileSync("fig1.svg", "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"10\\" height=\\"10\\"/>"); console.log("DONE");',
                    }),
                  },
                },
                {
                  index: 1,
                  id: 'call_cmd',
                  type: 'function',
                  function: {
                    name: 'run_command',
                    arguments: JSON.stringify({ command: 'node run.js' }),
                  },
                },
              ],
            },
          }],
        }
      : {
          choices: [{ delta: { content: '已在工作区复现脚本并生成 fig1.svg。' } }],
        };
    const sse = `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`;
    return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }) as unknown as typeof fetch;

  const emptyLibrary: AgentLibraryPort = {
    snapshot: () => ({ papers: [], collections: [], notes: [], annotations: [], topicNotes: [], trash: [], textIndexes: [] }),
    searchFullText: () => [],
    getIndexedPages: () => [],
    readPdf: () => new Uint8Array(),
    saveNote: () => ({ id: 'n1', paperId: 'p1' }),
    saveTopicNote: () => ({ id: 't1', collectionId: 'c1' }),
    updatePaper: () => undefined,
  };

  const service = new ResearchAgentService(dataDir, {
    library: emptyLibrary,
    protectedDirs: [dataDir],
    getAiCredentials: async () => ({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5', apiKey: '' }),
    emit: ev => events.push(ev),
    fetchImpl: mockFetch,
  });

  try {
    await service.updateSettings({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5',
      writePolicy: 'workspace_auto',
      workspaceDir: wsDir,
      protectLibrary: true,
    });

    await service.startRun({ scope: { kind: 'library' }, message: '复现一个简单脚本并出图' });
    const deadline = Date.now() + 8000;
    while (!events.some(e => e.type === 'run_finished' || e.type === 'run_error') && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 25));
    }

    assert.equal(events.some(e => e.type === 'tool_approval_required'), false, 'workspace_auto should not pause on safe workspace script');
    const finished = events.find(e => e.type === 'run_finished');
    assert.ok(finished && finished.type === 'run_finished');
    const cmdStep = finished.message.toolCalls?.find(s => s.name === 'run_command');
    assert.ok(cmdStep && cmdStep.status === 'done');
    assert.ok(cmdStep.artifacts?.some(a => a.name === 'fig1.svg' && a.kind === 'image' && Boolean(a.previewDataUrl)));
  } finally {
    service.close();
    rmSync(root, { recursive: true, force: true });
  }
});
