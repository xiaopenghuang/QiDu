import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';
import electronPath from 'electron';

// Replay public response bodies captured on 2026-11-17; no live provider key or user library.
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = JSON.parse(await readFile(join(workspace, 'tests/fixtures/easyscholar-chinese.json'), 'utf8'));
const root = await mkdtemp(join(tmpdir(), 'qidu-journal-ranking-'));
const profile = join(root, 'profile');
const reportDir = join(workspace, 'reports', 'journal-ranking-' + Date.now());
await mkdir(reportDir, { recursive: true });
const pdfPath = join(root, 'journal-fixture.pdf');
const stream = 'BT /F1 16 Tf 50 750 Td (Journal ranking acceptance fixture) Tj ET';
const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
  `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
];
let pdf = '%PDF-1.7\n'; const offsets = [0];
for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }
const xref = Buffer.byteLength(pdf);
pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
await writeFile(pdfPath, pdf);
const env = { ...process.env, QIDU_DATA_DIR: profile }; delete env.ELECTRON_RUN_AS_NODE;
const secret = 'isolated-ranking-fixture-key';
const checks = []; const errors = []; let app, page, paperId, failure;
const panel = () => page.getByRole('region', { name: '出版与期刊分区', exact: true });
async function launch(offline = false) {
  app = await _electron.launch({ executablePath: electronPath, args: ['.'], cwd: workspace, env, timeout: 60000 });
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }, args) => {
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 900 });
    globalThis.__rankingCalls = 0;
    globalThis.fetch = async input => {
      if (args.offline) throw new Error('Offline acceptance');
      const url = new URL(String(input));
      if (url.origin !== 'https://www.easyscholar.cc') return new Response('{}', { status: 404 });
      if (url.pathname !== '/open/getPublicationRank' || url.searchParams.get('secretKey') !== args.secret) throw new Error('Unexpected request');
      globalThis.__rankingCalls++;
      const body = args.fixtures[url.searchParams.get('publicationName')];
      if (!body) throw new Error('Unexpected journal');
      return Response.json(body);
    };
  }, { fixtures, secret, offline });
  await page.getByRole('button', { name: '导入 PDF', exact: true }).waitFor();
}
async function close() { if (app) { await app.close(); app = undefined; } }
async function showInfo() {
  await page.locator(`.paper-row[data-paper-id="${paperId}"] .paper-select`).click();
  await page.getByRole('tab', { name: '信息', exact: true }).click();
  await expect(panel()).toBeVisible();
}
async function setVenue(venue) {
  await page.evaluate(async ({ id, venue }) => {
    await window.qidu.updatePaper(id, { title: '压裂砂堵风险预警模型研究', authors: '测试作者', year: 2026, venue, bibliography: { type: 'article-journal', version: 'published', authors: [], volume: '', issue: '', pages: '', publisher: '', url: '' } });
  }, { id: paperId, venue });
  // Reload the renderer to consume the persisted snapshot, with the real preload bridge intact.
  await page.reload(); await showInfo();
}
try {
  await launch();
  await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, pdfPath);
  await page.getByRole('button', { name: '导入 PDF', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await window.qidu.snapshot()).papers.length)).toBe(1);
  await expect.poll(() => page.evaluate(async () => (await window.qidu.importProgress())?.state)).toBe('completed');
  paperId = await page.evaluate(async () => (await window.qidu.snapshot()).papers[0].id);
  await page.evaluate(key => window.qidu.setEasyScholarKey(key), secret);
  await setVenue('钻采工艺');
  // Saving journal metadata now starts the background lookup automatically.
  for (const text of ['北大中文核心', '已收录', '长江大学期刊分级', 'T3石油、天然气工业类', '新疆大学期刊分区', '四区']) await expect(panel().locator('.ranking-result')).toContainText(text);
  await expect(panel().locator('.ranking-result')).not.toContainText('JCR');
  const listTags = () => page.locator(`.paper-row[data-paper-id="${paperId}"] .journal-ranking-tags`);
  for (const text of ['北大中文核心', '长江大学 T3', '新疆大学 四区']) await expect(listTags()).toContainText(text);
  await expect(panel()).not.toContainText('未独立核验');
  await expect(panel().locator('.ranking-metadata')).not.toHaveAttribute('open', '');
  await panel().screenshot({ path: join(reportDir, 'drilling-ranking.png') });
  await page.getByRole('button', { name: '关闭详情', exact: true }).click();
  await page.screenshot({ path: join(reportDir, 'library-tags-1280.png') });
  const titleSize = await page.locator('.paper-title').evaluate(element => getComputedStyle(element).fontSize);
  assert.equal(titleSize, '20px');
  const first = await page.evaluate(id => window.qidu.journalRanking(id, false), paperId);
  assert.equal(first.ranking.metrics.find(metric => metric.key === 'pku').value, '1');
  checks.push('钻采工艺: three distinct systems visible; PKU membership decoded only for display');
  await close(); await launch(true); await showInfo();
  await expect(panel().locator('.ranking-result .journal-ranking-tags')).toContainText('北大中文核心');
  await expect(listTags()).toContainText('北大中文核心');
  assert.deepEqual((await page.evaluate(id => window.qidu.journalRanking(id, false), paperId)).ranking, first.ranking);
  assert.equal(await app.evaluate(() => globalThis.__rankingCalls), 0);
  await panel().getByRole('button', { name: '更新级别', exact: true }).click();
  await expect(panel().getByRole('alert')).toHaveText('更新失败，显示上次结果。');
  await expect(listTags()).toContainText('北大中文核心');
  checks.push('Complete offline restart retains all ranking fields without network');
  await close(); await launch(); await setVenue('石油科学通报');
  await expect(listTags()).not.toContainText('北大中文核心');
  await expect(panel().locator('.ranking-result')).toContainText('中国科技核心期刊');
  await expect(panel().locator('.ranking-result')).not.toContainText('新疆大学');
  await expect(listTags()).toContainText('科技核心');
  await expect(listTags()).not.toContainText('北大');
  await panel().screenshot({ path: join(reportDir, 'petroleum-ranking.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 800, height: 768 }));
  await expect(panel().locator('.ranking-result')).toBeVisible();
  await panel().locator('.ranking-result').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(reportDir, 'petroleum-800.png') });
  await page.getByRole('button', { name: '关闭详情', exact: true }).click();
  await page.screenshot({ path: join(reportDir, 'library-tags-800.png') });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  await page.evaluate(async id => {
    const paper = (await window.qidu.snapshot()).papers.find(paper => paper.id === id);
    await window.qidu.updatePaper(id, { bibliography: { ...paper.bibliography, version: 'preprint' } });
  }, paperId);
  await page.reload(); await expect(listTags()).toHaveCount(0);
  checks.push('石油科学通报: science-and-technology core membership shown; changed venue does not inherit previous journal');
  checks.push('List tags update immediately after query, survive offline restart, and are absent for preprints; larger fonts and compact details at 1280/800 widths');
  assert.deepEqual(errors, []);
} catch (error) { failure = String(error).split(secret).join('[REDACTED]'); }
finally {
  await close();
  const report = { passed: !failure, checks, errors, failure, evidence: 'Native Electron with actual public response bodies replayed through production parser/cache/IPC/UI. No live key.', reportDir };
  await writeFile(join(reportDir, 'acceptance.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  // Verify the resolved disposable directory is within the system temp directory before deletion.
  const actualRoot = await realpath(root); const actualTemp = await realpath(tmpdir());
  const child = relative(actualTemp, actualRoot);
  assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && actualRoot.includes('qidu-journal-ranking-'));
  await rm(actualRoot, { recursive: true, force: true });
}
if (failure) process.exitCode = 1;
