import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { transformSync } from 'esbuild';
import { FileOperationGate, ImportBatchRunner } from '../src/main/library/import-batch';
import { LibraryService } from '../src/main/library/library';
import type { QiduAPI } from '../src/shared/contracts';

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'qidu-import-batch-'));
  const root = join(temp, 'library'); const library = new LibraryService(root);
  t.after(() => { library.close(); rmSync(temp, { recursive: true, force: true }); });
  const pdf = (name: string, content = name) => {
    const path = join(temp, name); writeFileSync(path, '%PDF-1.7\n' + content + '\n%%EOF\n'); return path;
  };
  return { temp, root, library, pdf };
}
function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('batch aggregates mixed results, strips batchId, preserves collection and originals', async t => {
  const f = fixture(t); const collection = f.library.createCollection('Research');
  const first = f.pdf('first.pdf', 'same'), copy = f.pdf('copy.pdf', 'same');
  const invalid = join(f.temp, 'bad.pdf'); writeFileSync(invalid, 'not PDF');
  const wrongExtension = f.pdf('wrong.txt'); const folder = join(f.temp, 'folder.pdf'); mkdirSync(folder);
  const last = f.pdf('last.PDF'); const original = readFileSync(first);
  const queued: { id: string; online: boolean }[] = [];
  const runner = new ImportBatchRunner({
    importOne: (path, options) => {
      assert.equal('batchId' in options, false);
      return f.library.importFiles([path], options);
    },
    enqueue: (id, online) => queued.push({ id, online }),
  });
  assert.equal(runner.snapshot(), null);
  const report = await runner.run([first, invalid, copy, wrongExtension, folder, join(f.temp, 'missing.pdf'), last], { batchId: 'mixed', collectionId: collection.id, online: false });
  assert.equal(report.imported, 2); assert.equal(report.duplicates, 1); assert.equal(report.errors.length, 4);
  assert.equal(report.total, 7); assert.equal(report.processed, 7); assert.equal(report.cancelled, false);
  assert.deepEqual(queued.map(item => item.id), report.paperIds); assert.ok(queued.every(item => !item.online));
  assert.ok(f.library.snapshot().papers.every(paper => paper.collectionId === collection.id));
  assert.deepEqual(readFileSync(first), original);
  assert.equal(runner.snapshot()?.state, 'completed');
  assert.ok(!JSON.stringify(runner.snapshot()).includes(f.temp));
  report.errors.push('caller mutation'); const snapshot = runner.snapshot()!; snapshot.report.paperIds!.push('fake');
  assert.equal(runner.snapshot()?.report.errors.length, 4); assert.equal(runner.snapshot()?.report.paperIds?.length, 2);
});

test('cancel stops after the current committed file; gate rejects backup/restore until settled', async t => {
  const f = fixture(t); const first = f.pdf('one.pdf'), second = f.pdf('two.pdf');
  const reached = deferred(), resume = deferred(); let yields = 0;
  const runner = new ImportBatchRunner({
    importOne: (path, options) => f.library.importFiles([path], options),
    yieldToMain: async () => { if (++yields === 2) { reached.resolve(); await resume.promise; } },
  });
  const gate = new FileOperationGate(); const pending = gate.run(() => runner.run([first, second], { batchId: 'cancel-me' }));
  await reached.promise;
  assert.equal(runner.snapshot()?.processed, 1); assert.equal(runner.snapshot()?.current, basename(first));
  assert.equal(f.library.snapshot().papers.length, 1);
  runner.cancel('other-batch'); assert.equal(runner.snapshot()?.state, 'running');
  await assert.rejects(runner.run([second]), /正在导入/);
  runner.cancel('cancel-me'); runner.cancel('cancel-me');
  assert.equal(gate.busy, true);
  await assert.rejects(gate.run(async () => f.library.backup(join(f.temp, 'blocked'))), /文件操作正在进行/);
  await assert.rejects(gate.run(async () => f.library.restore(join(f.temp, 'blocked'))), /文件操作正在进行/);
  resume.resolve(); const report = await pending;
  assert.equal(report.cancelled, true); assert.equal(report.processed, 1); assert.equal(report.imported, 1);
  assert.equal(runner.snapshot()?.state, 'cancelled'); assert.equal(gate.busy, false);
  await gate.run(async () => f.library.backup(join(f.temp, 'backup')));
  await gate.run(async () => f.library.restore(join(f.temp, 'backup')));
  assert.equal(f.library.snapshot().papers.length, 1);
  runner.cancel('cancel-me');
  const next = await gate.run(() => runner.run([second], { batchId: 'next' }));
  assert.equal(next.imported, 1); assert.equal(next.cancelled, false);
});

test('cancel before first file, stale token, and final-file cancellation have truthful states', async t => {
  const f = fixture(t); const path = f.pdf('one.pdf');
  let runner: ImportBatchRunner;
  runner = new ImportBatchRunner({ importOne: (path, options) => f.library.importFiles([path], options), yieldToMain: async () => runner.cancel('zero') });
  const zero = await runner.run([path], { batchId: 'zero' });
  assert.equal(zero.processed, 0); assert.equal(zero.cancelled, true); assert.equal(f.library.snapshot().papers.length, 0);
  const finished = await runner.run([path], { batchId: 'different' });
  assert.equal(finished.imported, 1); assert.equal(finished.cancelled, false);
  let count = 0;
  runner = new ImportBatchRunner({ importOne: (path, options) => f.library.importFiles([path], options), yieldToMain: async () => { if (++count === 2) runner.cancel('end'); } });
  const end = await runner.run([path], { batchId: 'end' });
  assert.equal(end.duplicates, 1); assert.equal(end.cancelled, false); assert.equal(runner.snapshot()?.state, 'completed');
});

test('malformed path lists are rejected before writes; source errors never expose directories', async t => {
  const f = fixture(t); const path = f.pdf('one.pdf'); let imports = 0;
  const runner = new ImportBatchRunner({ importOne: () => { imports++; throw new Error(path); } });
  for (const value of [null, [], 'one.pdf', ['relative.pdf'], [42], [path, 'relative.pdf'], Array(10001).fill(path), [path + '\0']]) {
    await assert.rejects(runner.run(value));
  }
  assert.equal(imports, 0); assert.equal(runner.snapshot(), null);
  await assert.rejects(runner.run([path], { batchId: '../bad' }));
  const report = await runner.run([path]);
  assert.equal(imports, 1); assert.equal(report.errors.length, 1); assert.ok(!JSON.stringify(report).includes(f.temp));
  const gate = new FileOperationGate(); await assert.rejects(gate.run(async () => { throw new Error('failure'); }));
  assert.equal(gate.busy, false); assert.equal(await gate.run(async () => 42), 42);
});

test('default scheduler yields the Node event loop before and between every file', async t => {
  const f = fixture(t); const paths = [f.pdf('one.pdf'), f.pdf('two.pdf')]; let callbacks = 0;
  const runner = new ImportBatchRunner({ importOne: (path, options) => {
    assert.ok(callbacks >= (path === paths[0] ? 1 : 2));
    setImmediate(() => { callbacks++; });
    return f.library.importFiles([path], options);
  } });
  setImmediate(() => { callbacks++; });
  const result = await runner.run(paths);
  assert.equal(result.imported, 2); assert.equal(callbacks, 3);
});

test('metadata scheduling failure does not erase an already committed import', async t => {
  const f = fixture(t); const runner = new ImportBatchRunner({
    importOne: (path, options) => f.library.importFiles([path], options),
    enqueue: () => { throw new Error('queue failed'); },
  });
  const result = await runner.run([f.pdf('one.pdf')]);
  assert.equal(result.imported, 1); assert.equal(result.errors.length, 0); assert.equal(result.warnings?.length, 1);
  assert.equal(f.library.snapshot().papers.length, 1);
});

test('upfront collection preflight rejects the entire batch before any imports', async t => {
  const f = fixture(t); let imports = 0;
  const runner = new ImportBatchRunner({
    validateOptions: options => { f.library.importFiles([], options); },
    importOne: (path, options) => { imports++; return f.library.importFiles([path], options); },
  });
  await assert.rejects(runner.run([f.pdf('one.pdf')], { collectionId: 'missing', batchId: 'invalid-target' }));
  assert.equal(imports, 0); assert.equal(runner.snapshot(), null); assert.equal(f.library.snapshot().papers.length, 0);
});

test('actual main IPC guards sender and frame, keeps progress/cancel accessible while backup and writes are locked', async t => {
  const f = fixture(t); const reached = deferred(), resume = deferred(); let yields = 0;
  const runner = new ImportBatchRunner({
    validateOptions: options => { f.library.importFiles([], options); },
    importOne: (path, options) => f.library.importFiles([path], options),
    yieldToMain: async () => { if (++yields === 2) { reached.resolve(); await resume.promise; } },
  });
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
  const directory = join(f.temp, 'main'); const url = pathToFileURL(join(directory, '../renderer/index.html')).href;
  const frame = { url }; const contents = { mainFrame: frame }; const event = { sender: contents, senderFrame: frame };
  const nodeRequire = createRequire(import.meta.url);
  const source = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8');
  const code = transformSync(source, { loader: 'ts', format: 'cjs' }).code;
  runInNewContext(code + '\nlibrary = __library; metadataQueue = {}; window = __window; importBatch = __runner; registerIPC();', {
    __dirname: directory, process: { env: {} }, __library: f.library, __window: { webContents: contents }, __runner: runner,
    require: (module: string) => {
      if (module.startsWith('node:')) return nodeRequire(module) as unknown;
      if (module === './library/import-batch') return { FileOperationGate, ImportBatchRunner };
      if (module === 'electron') return {
        app: { requestSingleInstanceLock: () => false, quit: () => {} },
        ipcMain: { handle: (channel: string, callback: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, callback) },
        dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      };
      return {};
    },
  });
  const invoke = (name: string, ...args: unknown[]) => handlers.get('qidu:' + name)!(event, ...args);
  for (const name of ['importDroppedPdfs', 'importPdfs', 'importProgress', 'cancelImport']) {
    await assert.rejects(handlers.get('qidu:' + name)!({ sender: {}, senderFrame: frame }), /拒绝非栖读窗口/);
    await assert.rejects(handlers.get('qidu:' + name)!({ sender: contents, senderFrame: { url } }), /拒绝非栖读窗口/);
    frame.url = 'https://untrusted.example/';
    await assert.rejects(handlers.get('qidu:' + name)!(event), /拒绝非栖读窗口/); frame.url = url;
  }
  await assert.rejects(invoke('importDroppedPdfs', [f.pdf('one.pdf')], { batchId: '../bad' }), /无效/);
  await assert.rejects(invoke('importDroppedPdfs', [f.pdf('one.pdf')], { unexpected: true }), /导入选项无效/);
  assert.equal(await invoke('importPdfs', { batchId: 'dialog' }), null);
  assert.equal(await invoke('importProgress'), null);
  const pending = invoke('importDroppedPdfs', [f.pdf('one.pdf'), f.pdf('two.pdf')], { batchId: 'ipc-batch' });
  await reached.promise;
  const progress = await invoke('importProgress'); assert.ok(JSON.stringify(progress).includes('ipc-batch'));
  await assert.rejects(invoke('backup'), /文件操作正在进行/); await assert.rejects(invoke('restore'), /文件操作正在进行/);
  await assert.rejects(invoke('createCollection', 'blocked'), /导入、备份、恢复/);
  await assert.rejects(invoke('cancelImport', '../invalid'), /无效/);
  await invoke('cancelImport', 'ipc-batch'); resume.resolve();
  const report = await pending; assert.ok(JSON.stringify(report).includes('"cancelled":true'));
  assert.equal(f.library.snapshot().papers.length, 1);
  await invoke('createCollection', 'unblocked'); assert.equal(f.library.snapshot().collections.length, 1);
});

test('preload resolves native File paths privately and rejects strings, fake and memory files without IPC', async () => {
  const native = new File(['pdf'], 'native.pdf'); const paths = new Map<File, string>([[native, '/private/native.pdf']]);
  const calls: { channel: string; args: unknown[] }[] = []; let api: QiduAPI | undefined;
  const compiled = transformSync(readFileSync(new URL('../src/preload/index.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
  runInNewContext(compiled, { require: (module: string) => {
    assert.equal(module, 'electron');
    return {
      contextBridge: { exposeInMainWorld: (name: string, value: QiduAPI) => { assert.equal(name, 'qidu'); api = value; } },
      ipcRenderer: { invoke: async (channel: string, ...args: unknown[]) => { calls.push({ channel, args }); return { imported: 1, duplicates: 0, errors: [] }; } },
      webUtils: { getPathForFile: (file: unknown) => { if (!(file instanceof File)) throw new Error('not a File'); return paths.get(file) ?? ''; } },
    };
  } });
  assert.ok(api); const bridge = api;
  for (const bad of [[], ['/private/fake.pdf'], [{ path: '/private/fake.pdf' }], [new File(['pdf'], 'memory.pdf')], Array(10001).fill(native)]) {
    await assert.rejects(bridge.importDroppedPdfs(bad as unknown as File[]));
  }
  assert.equal(calls.length, 0);
  const report = await bridge.importDroppedPdfs([native], { batchId: 'drop' });
  assert.equal(report.imported, 1); assert.equal(calls[0].channel, 'qidu:importDroppedPdfs');
  assert.equal(JSON.stringify(calls[0].args), JSON.stringify([['/private/native.pdf'], { batchId: 'drop' }]));
  assert.ok(!JSON.stringify(report).includes('/private'));
  await bridge.importProgress(); await bridge.cancelImport('drop');
  assert.deepEqual(calls.slice(1).map(call => call.channel), ['qidu:importProgress', 'qidu:cancelImport']);
});
