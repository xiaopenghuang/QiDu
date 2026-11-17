import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';
import electronPath from 'electron';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = 'E:/1/Downloads/1-s2.0-S0952197625009352-main.pdf';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceHash = hash(await readFile(source));
const root = await mkdtemp(join(tmpdir(), 'qidu-citation-correction-'));
const profile = join(root, 'profile');
const reportDir = join(workspace, 'reports', 'citation-correction-' + Date.now());
await mkdir(reportDir, { recursive: true });
const title = 'Enhanced Cross-Dimensional Transformer for long-term wellhead pressure forecasting during hydraulic fracturing';
const venue = 'Engineering Applications of Artificial Intelligence';
const doi = '10.1016/j.engappai.2025.110935';
const authors = ['Tao Zhang', 'Yuan Zhong', 'Jing Zhou', 'Ping Li', 'Jie Gong'];
const citation = `Zhang, T., Zhong, Y., et al. (2025). ${title}. ${venue}, 154, 110935.`;
const env = { ...process.env, QIDU_DATA_DIR: profile }; delete env.ELECTRON_RUN_AS_NODE;
const checks = [], errors = []; let app, page, id, failure;
const current = () => page.evaluate(async () => (await window.qidu.snapshot()).papers[0]);
const editor = () => page.getByRole('region', { name: '通过引用修正', exact: true });
async function launch() {
  app = await _electron.launch({ executablePath: electronPath, args: ['.'], cwd: workspace, env, timeout: 60000 });
  await app.evaluate(({ BrowserWindow }, data) => {
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 1000 });
    globalThis.__citationMode = 'offline'; globalThis.__citationCalls = [];
    globalThis.fetch = async input => {
      const url = new URL(String(input)); globalThis.__citationCalls.push(url.href);
      if (globalThis.__citationMode === 'offline') throw new Error('Acceptance offline');
      if (url.hostname === 'api.openalex.org') {
        if (url.searchParams.get('search.title') !== data.title) throw new Error('Wrong title queried');
        return Response.json({ results: [{ id: 'https://openalex.org/W123456789', title: data.title, doi: 'https://doi.org/' + data.doi, type: 'article', publication_year: 2025,
          authorships: data.authors.map(display_name => ({ author: { display_name } })), biblio: { volume: '154', first_page: '110935', last_page: '110935' },
          primary_location: { version: 'publishedVersion', source: { display_name: data.venue, host_organization_name: 'Elsevier' }, landing_page_url: 'https://doi.org/' + data.doi }, locations: [] }] });
      }
      if (url.hostname === 'api.crossref.org' && decodeURIComponent(url.pathname).endsWith(data.doi)) {
        return Response.json({ status: 'ok', message: { title: [data.title], DOI: data.doi, type: 'journal-article', author: data.authors.map(name => ({ name })), 'container-title': [data.venue], published: { 'date-parts': [[2025]] }, volume: '154', page: '110935', publisher: 'Elsevier' } });
      }
      throw new Error('Unexpected provider request');
    };
  }, { title, venue, doi, authors });
  page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '导入 PDF', exact: true }).waitFor();
}
async function close() { if (app) { await app.close(); app = undefined; } }
async function showInfo() {
  await page.locator(`.paper-row[data-paper-id="${id}"] .paper-select`).click();
  await page.getByRole('tab', { name: '信息', exact: true }).click();
}
async function openCorrection() {
  const details = page.locator('.metadata-correction');
  if (!await details.evaluate(node => node.open)) await details.locator(':scope > summary').click();
}
async function parse(text) { await editor().getByLabel('文献引用', { exact: true }).fill(text); await editor().getByRole('button', { name: '识别引用', exact: true }).click(); }
async function waitReady(source) { await expect.poll(async () => (await current())?.titleSource, { timeout: 20000 }).toBe(source); await expect.poll(async () => (await current())?.metadataStatus?.state).toBe('ready'); }
try {
  await launch();
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, source);
  await page.getByRole('button', { name: '导入 PDF', exact: true }).click();
  await expect.poll(async () => ['partial', 'error', 'ready'].includes((await current())?.metadataStatus?.state)).toBe(true);
  id = (await current()).id;
  await page.evaluate(async id => {
    await window.qidu.updatePaper(id, { title: '我的阅读记录', bibliographicTitle: 'Incorrect old metadata', doi: '10.1234/wrong-old-doi', authors: 'Wrong Old Author' });
    await window.qidu.saveNote(id, '保留笔记');
  }, id);
  await page.reload(); await showInfo();
  await page.locator('.metadata-management > summary').click();
  await page.getByLabel('标签（逗号分隔）', { exact: true }).fill('压裂, 砂堵, 预测, 必读, 方法, 对比');
  await page.getByRole('button', { name: '保存管理信息', exact: true }).click();
  await expect(page.locator('.paper-row .tag-line')).toContainText('压裂');
  await expect(page.locator('.paper-row .tag-overflow')).toHaveText('+2');
  checks.push('Saved management tags render in the paper row, with overflow count');
  await openCorrection();
  await expect(page.getByLabel('正式题名', { exact: true })).toBeHidden();
  await parse(citation);
  await expect(editor().getByLabel('引用题名', { exact: true })).toHaveValue(title);
  await expect(editor().getByLabel('引用 DOI', { exact: true })).toHaveValue('');
  assert.equal(await page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), true);
  await editor().scrollIntoViewIfNeeded(); await page.screenshot({ path: join(reportDir, 'citation-preview.png') });
  await app.evaluate(({ ipcMain }) => {
    globalThis.__citationMode = 'online'; globalThis.__citationCalls = [];
    const channel = 'qidu:updatePaper'; const original = Reflect.get(ipcMain, '_invokeHandlers').get(channel);
    let release; const gate = new Promise(resolve => { release = resolve; });
    globalThis.__releaseCitationSave = () => { ipcMain.removeHandler(channel); ipcMain.handle(channel, original); release(); };
    ipcMain.removeHandler(channel); ipcMain.handle(channel, async (event, ...args) => { await gate; return original(event, ...args); });
  });
  await editor().getByRole('button', { name: '保存并更新', exact: true }).click();
  await expect(editor().getByLabel('文献引用', { exact: true })).toBeDisabled();
  await app.evaluate(() => globalThis.__releaseCitationSave());
  await waitReady('openalex');
  let paper = await current();
  assert.equal(paper.bibliographicTitle, title); assert.equal(paper.authors, authors.join('; ')); assert.equal(paper.doi, doi);
  assert.equal(paper.title, '我的阅读记录'); assert.equal(paper.tags.length, 6);
  assert.equal(await page.evaluate(async () => (await window.qidu.snapshot()).notes[0].text), '保留笔记');
  const calls = await app.evaluate(() => globalThis.__citationCalls);
  assert.equal(calls.length, 1); assert.equal(new URL(calls[0]).searchParams.get('search.title'), title); assert.ok(!calls.join('').includes('wrong-old-doi'));
  checks.push('Citation preview/title confirmation saves clean fields and queries the corrected title; complete authors replace et al., personal name/tags/note persist, save freezes input');
  await app.evaluate(() => { globalThis.__citationMode = 'offline'; });
  await parse('An Offline Corrected Scientific Title');
  await editor().getByRole('button', { name: '保存并更新', exact: true }).click();
  await expect.poll(async () => (await current())?.bibliographicTitle).toBe('An Offline Corrected Scientific Title');
  await expect.poll(async () => (await current())?.metadataStatus?.state).toBe('error');
  paper = await current(); assert.equal(paper.doi, ''); assert.equal(paper.authors, ''); assert.equal(paper.titleSource, 'manual');
  checks.push('Offline correction remains saved and clears stale DOI/authors instead of reverting to PDF metadata');
  await app.evaluate(() => { globalThis.__citationMode = 'online'; globalThis.__citationCalls = []; });
  await parse(citation + ' https://doi.org/' + doi);
  await editor().getByRole('button', { name: '保存并更新', exact: true }).click(); await waitReady('crossref');
  assert.ok((await app.evaluate(() => globalThis.__citationCalls)).some(url => new URL(url).hostname === 'api.crossref.org'));
  checks.push('Citation DOI selects the exact DOI lookup path');
  await close(); await launch();
  paper = await current(); assert.equal(paper.bibliographicTitle, title); assert.equal(paper.doi, doi); assert.equal(paper.titleSource, 'crossref');
  await showInfo(); await openCorrection(); await parse(citation);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 800, height: 900 }));
  await editor().scrollIntoViewIfNeeded(); await page.screenshot({ path: join(reportDir, 'citation-800.png') });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  const invalid = await page.evaluate(async id => { try { await window.qidu.refreshMetadata(id, 'true'); return ''; } catch (error) { return error.message; } }, id);
  assert.match(invalid, /选项无效/);
  assert.deepEqual(errors, []); assert.equal(hash(await readFile(source)), sourceHash);
  checks.push('Offline restart preserves results; narrow layout has no page overflow; IPC rejects malformed update mode; original PDF unchanged');
} catch (error) { failure = String(error); }
finally {
  if (page && app) {
    // Only the isolated acceptance app: discard the intentionally unsaved final preview.
    await editor().getByLabel('文献引用', { exact: true }).fill('').catch(() => undefined);
    await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); }).catch(() => undefined);
  }
  await close();
  const report = { passed: !failure, checks, errors, failure, reportDir, providerEvidence: 'Deterministic provider responses; actual PDF, Electron, IPC, SQLite and renderer' };
  await writeFile(join(reportDir, 'acceptance.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
  const actualRoot = await realpath(root); const child = relative(await realpath(tmpdir()), actualRoot);
  assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && actualRoot.includes('qidu-citation-correction-'));
  await rm(actualRoot, { recursive: true, force: true });
}
if (failure) process.exitCode = 1;
