import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';
import electronPath from 'electron';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = process.argv[2] ?? 'E:/1/Downloads/1-s2.0-S0952197625009352-main.pdf';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const originalHash = hash(await readFile(source));
const root = await mkdtemp(join(tmpdir(), 'qidu-automatic-ranking-'));
const profile = join(root, 'profile');
const reportDir = join(workspace, 'reports', 'automatic-ranking-' + Date.now());
await mkdir(reportDir, { recursive: true });
const fixtures = JSON.parse(await readFile(join(workspace, 'tests/fixtures/easyscholar-chinese.json'), 'utf8'));
fixtures['Engineering Applications of Artificial Intelligence'] = { code: 200, data: { officialRank: { all: { sci: 'Q1' } } } };
const env = { ...process.env, QIDU_DATA_DIR: profile }; delete env.ELECTRON_RUN_AS_NODE;
const secret = 'isolated-automatic-ranking-key';
let app, page, paperId, failure; const checks = [], errors = [];
const current = () => page.evaluate(async id => (await window.qidu.snapshot()).papers.find(p => p.id === id), paperId);
const tags = () => page.locator(`.paper-row[data-paper-id="${paperId}"] .journal-ranking-tags`);
const panel = () => page.getByRole('region', { name: '出版与期刊分区', exact: true });
async function launch() {
  app = await _electron.launch({ executablePath: electronPath, args: ['.'], cwd: workspace, env, timeout: 60000 });
  await app.evaluate(({ BrowserWindow }, args) => {
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 900 });
    globalThis.__rankRequests = [];
    globalThis.fetch = async input => {
      const url = new URL(String(input));
      if (url.origin !== 'https://www.easyscholar.cc') throw new Error('Metadata provider unavailable in isolated acceptance');
      if (url.pathname !== '/open/getPublicationRank' || url.searchParams.get('secretKey') !== args.secret) throw new Error('Unexpected request');
      const venue = url.searchParams.get('publicationName');
      globalThis.__rankRequests.push({ venue, at: Date.now() });
      // Let list/info perform their initial empty cache read before the background result arrives.
      await new Promise(resolve => setTimeout(resolve, 1200));
      return Response.json(args.fixtures[venue] ?? { code: 200, data: null });
    };
  }, { fixtures, secret });
  page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '导入 PDF', exact: true }).waitFor();
}
async function close() { if (app) { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())); await app.close(); app = undefined; } }
async function info() {
  await page.locator(`.paper-row[data-paper-id="${paperId}"] .paper-select`).click();
  await page.getByRole('tab', { name: '信息', exact: true }).click();
}
async function settle() { await expect.poll(async () => ['ready', 'partial', 'error'].includes((await current())?.metadataStatus?.state), { timeout: 30000 }).toBe(true); }
try {
  await launch(); await page.evaluate(key => window.qidu.setEasyScholarKey(key), secret);
  await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, source);
  // Respect explicit local-only import even with a configured provider.
  const imported = await page.evaluate(() => window.qidu.importPdfs({ online: false })); paperId = imported.paperIds[0];
  await settle(); assert.equal((await current()).metadataStatus.online, false);
  assert.equal((await current()).venue, 'Engineering Applications of Artificial Intelligence');
  assert.deepEqual(await app.evaluate(() => globalThis.__rankRequests), []);
  await close(); await launch(); await info();
  assert.deepEqual(await app.evaluate(() => globalThis.__rankRequests), []);
  checks.push('Configured provider does not query on local-only import, including after full restart');

  // Reimport into an empty isolated library with default online identification.
  await page.evaluate(id => window.qidu.trashPaper(id), paperId);
  await page.evaluate(id => window.qidu.actOnPapers([id], 'delete'), paperId);
  await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, source);
  await page.reload(); await page.getByRole('button', { name: '导入 PDF', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await window.qidu.snapshot()).papers.length)).toBe(1);
  paperId = await page.evaluate(async () => (await window.qidu.snapshot()).papers[0].id);
  await settle(); await info();
  await expect(tags()).toContainText('SCI Q1', { timeout: 15000 });
  await expect(panel().locator('.ranking-result')).toContainText('SCI Q1');
  assert.equal((await app.evaluate(() => globalThis.__rankRequests)).length, 1);
  await page.screenshot({ path: join(reportDir, 'automatic-import-tags.png') });
  checks.push('Default real-PDF import automatically queries rank and updates both mounted list and info without clicking query');

  await page.evaluate(id => window.qidu.updatePaper(id, { venue: '钻采工艺' }), paperId);
  await page.reload(); await info();
  await expect(tags()).toContainText('北大中文核心', { timeout: 15000 });
  await expect(panel().locator('.ranking-result')).toContainText('长江大学 T3');
  await expect(tags()).not.toContainText('SCI');
  await page.evaluate(id => window.qidu.updatePaper(id, { venue: ' 钻采工艺 ' }), paperId);
  await page.reload(); await info(); await expect(tags()).toContainText('北大中文核心');
  const calls = await app.evaluate(() => globalThis.__rankRequests);
  assert.equal(calls.length, 2); assert.ok(calls[1].at - calls[0].at >= 2990);
  checks.push('Corrected journal automatically replaces tags; normalized journal reuses cache; requests are rate-limited');

  await page.evaluate(() => window.qidu.setEasyScholarKey(''));
  await page.evaluate(id => window.qidu.updatePaper(id, { venue: '石油科学通报' }), paperId);
  await page.reload(); await info(); await expect(tags()).toHaveCount(0);
  assert.equal((await app.evaluate(() => globalThis.__rankRequests)).length, 2);
  await page.evaluate(key => window.qidu.setEasyScholarKey(key), secret);
  await expect(tags()).toContainText('科技核心', { timeout: 15000 });
  await expect(panel().locator('.ranking-result')).toContainText('科技核心');
  await page.screenshot({ path: join(reportDir, 'automatic-existing-library.png') });
  checks.push('Saving a key backfills existing journals and publishes tags without reopening details');
  await close(); await launch(); await info();
  await expect(tags()).toContainText('科技核心');
  assert.deepEqual(await app.evaluate(() => globalThis.__rankRequests), []);
  const saved = await current();
  await page.evaluate(({ id, bibliography }) => window.qidu.updatePaper(id, { bibliography: { ...bibliography, version: 'preprint' } }), { id: paperId, bibliography: saved.bibliography });
  await page.reload(); await expect(tags()).toHaveCount(0);
  assert.deepEqual(await app.evaluate(() => globalThis.__rankRequests), []);
  assert.equal(hash(await readFile(source)), originalHash);
  assert.equal(hash(await readFile(join(profile, 'library', 'objects', originalHash + '.pdf'))), originalHash);
  assert.deepEqual(errors, []);
  checks.push('Cached tags survive full restart without requests; preprints lose journal tags; original and managed PDFs unchanged');
} catch (error) { failure = String(error).split(secret).join('[REDACTED]'); }
finally {
  await close();
  const report = { passed: !failure, checks, errors, failure, reportDir, evidence: 'Native Electron, real PDF, production IPC/cache/queue/UI; deterministic rank fixtures, no live secret.' };
  await writeFile(join(reportDir, 'acceptance.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
  const actualRoot = await realpath(root), child = relative(await realpath(tmpdir()), actualRoot);
  assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && actualRoot.includes('qidu-automatic-ranking-'));
  await rm(actualRoot, { recursive: true, force: true });
}
if (failure) process.exitCode = 1;
