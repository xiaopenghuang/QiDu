import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';
import electronPath from 'electron';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = 'E:/1/Downloads/1-s2.0-S0952197625009352-main.pdf';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceHash = hash(await readFile(source));
const root = await mkdtemp(join(tmpdir(), 'qidu-publisher-metadata-'));
const profile = join(root, 'profile');
const reportDir = join(workspace, 'reports', 'publisher-metadata-' + Date.now());
await mkdir(reportDir, { recursive: true });
const expected = {
  title: 'Enhanced Cross-Dimensional Transformer for long-term wellhead pressure forecasting during hydraulic fracturing',
  authors: 'Tao Zhang; Yuan Zhong; Jing Zhou; Ping Li; Jie Gong',
  doi: '10.1016/j.engappai.2025.110935', venue: 'Engineering Applications of Artificial Intelligence', year: 2025,
};
const env = { ...process.env, QIDU_DATA_DIR: profile }; delete env.ELECTRON_RUN_AS_NODE;
const checks = [], network = [], errors = []; let app, page, id, failure;
async function current() { return page.evaluate(async () => (await window.qidu.snapshot()).papers[0]); }
async function launch(offline) {
  app = await _electron.launch({ executablePath: electronPath, args: ['.'], cwd: workspace, env, timeout: 60000 });
  await app.evaluate(({ BrowserWindow }, offline) => {
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1440, height: 1000 });
    const nativeFetch = globalThis.fetch; globalThis.__publisherCalls = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input); globalThis.__publisherCalls.push({ url, offline });
      if (offline) throw new Error('Acceptance offline');
      return nativeFetch(input, init);
    };
  }, offline);
  page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '导入 PDF', exact: true }).waitFor();
}
async function close() { if (app) { network.push(...await app.evaluate(() => globalThis.__publisherCalls)); await app.close(); app = undefined; } }
async function settled() { await expect.poll(async () => ['partial', 'error', 'ready'].includes((await current())?.metadataStatus?.state), { timeout: 45000 }).toBe(true); }
function verify(paper) {
  assert.equal(paper.bibliographicTitle, expected.title);
  for (const key of ['authors', 'year', 'venue', 'doi']) assert.equal(paper[key], expected[key]);
  assert.equal(paper.pageCount, 16); assert.equal(paper.bibliography.volume, '154'); assert.equal(paper.bibliography.pages, '110935');
  assert.equal(paper.bibliography.version, 'published');
}
async function info() {
  await page.locator(`.paper-row[data-paper-id="${id}"] .paper-select`).click();
  await page.getByRole('tab', { name: '信息', exact: true }).click();
}
try {
  await launch(true);
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, source);
  await page.getByRole('button', { name: '导入 PDF', exact: true }).click();
  await expect.poll(async () => (await current())?.id).toBeTruthy();
  await settled(); const offlinePaper = await current(); id = offlinePaper.id;
  verify(offlinePaper); assert.equal(offlinePaper.titleSource, 'pdf'); assert.equal(offlinePaper.metadataStatus.state, 'partial');
  await info(); await expect(page.getByRole('region', { name: '论文信息', exact: true })).toContainText(expected.doi);
  await page.screenshot({ path: join(reportDir, 'offline-import.png') });
  await page.evaluate(async id => { await window.qidu.updatePaper(id, { title: '我的压裂预测阅读记录', tags: ['保留标签'] }); await window.qidu.saveNote(id, '重试识别应保留这条笔记'); }, id);
  checks.push('Actual 16-page PDF import offline extracts exact title, all five authors, journal, year, volume, article number and DOI');
  await close();
  const db = new DatabaseSync(join(profile, 'library', 'library.sqlite'));
  try {
    const paper = JSON.parse(db.prepare('SELECT payload FROM papers WHERE id=?').get(id).payload);
    Object.assign(paper, { bibliographicTitle: expected.venue, authors: '', year: null, venue: '', doi: '', titleSource: 'pdf', metadataStatus: { state: 'partial', message: 'Legacy masthead identification' }, bibliography: { type: 'unknown', version: 'unknown', authors: [], volume: '', issue: '', pages: '', publisher: '', url: '', source: 'pdf' } });
    db.prepare('UPDATE papers SET payload=? WHERE id=?').run(JSON.stringify(paper), id);
  } finally { db.close(); }
  await launch(true); await info();
  await page.getByRole('button', { name: '重试识别', exact: true }).click();
  await expect.poll(async () => (await current())?.bibliographicTitle).toBe(expected.title); await settled();
  verify(await current()); assert.equal((await current()).title, '我的压裂预测阅读记录');
  assert.deepEqual((await current()).tags, ['保留标签']);
  assert.equal(await page.evaluate(async () => (await window.qidu.snapshot()).notes[0].text), '重试识别应保留这条笔记');
  checks.push('Legacy masthead-only record repairs via UI retry offline without changing personal name, tags or note');
  await close(); await launch(false); await info();
  await page.getByRole('button', { name: '重试识别', exact: true }).click();
  await expect.poll(async () => (await current())?.metadataStatus?.state, { timeout: 45000 }).toBe('ready');
  const onlinePaper = await current(); verify(onlinePaper); assert.equal(onlinePaper.titleSource, 'crossref');
  assert.equal(onlinePaper.bibliography.publisher, 'Elsevier BV');
  await page.screenshot({ path: join(reportDir, 'online-completed.png') });
  checks.push('Real Crossref DOI lookup applies exact publication record through production IPC and background queue');
  await close(); await launch(true); verify(await current());
  await info(); await page.getByRole('button', { name: '打开文献', exact: true }).click();
  await expect(page.getByRole('region', { name: 'PDF 第 1 页', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.screenshot({ path: join(reportDir, 'actual-pdf-reader.png') });
  assert.deepEqual(errors, []);
  assert.equal(hash(await readFile(source)), sourceHash);
  assert.equal(hash(await readFile(join(profile, 'library', 'objects', sourceHash + '.pdf'))), sourceHash);
  checks.push('Complete offline restart retains publication, actual first page renders, source and managed PDF hashes unchanged');
} catch (error) { failure = String(error); }
finally {
  await close();
  const report = { passed: !failure, source, sourceHash, expected, checks, network, errors, failure, reportDir };
  await writeFile(join(reportDir, 'acceptance.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
  const actualRoot = await realpath(root); const child = relative(await realpath(tmpdir()), actualRoot);
  assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && actualRoot.includes('qidu-publisher-metadata-'));
  await rm(actualRoot, { recursive: true, force: true });
}
if (failure) process.exitCode = 1;
