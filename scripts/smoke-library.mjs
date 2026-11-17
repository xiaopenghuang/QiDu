import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect } from '@playwright/test';
import electronPath from 'electron';

const root = await mkdtemp(join(tmpdir(), 'qidu-library-'));
const dataDir = join(root, 'user-data'); const reports = resolve('reports'); await mkdir(reports, { recursive: true });
function fixture(title, author, doi, suffix) {
  const esc = value => value.replace(/[\\()]/g, '\\$&');
  const content = 'BT /F1 18 Tf 48 750 Td (' + esc(title) + ') Tj 0 -36 Td /F1 11 Tf (' + esc(author) + ') Tj 0 -30 Td (' + esc(doi) + ') Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Length ' + Buffer.byteLength(content) + ' >>\nstream\n' + content + '\nendstream', '<< /Title (' + esc(title) + ') /Author (' + esc(author) + ') /Subject (' + esc(doi) + ') /Keywords (' + suffix + ') >>'];
  let pdf = '%PDF-1.7\n'; const offsets = [0]; objects.forEach((obj, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += (i + 1) + ' 0 obj\n' + obj + '\nendobj\n'; }); const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n'; offsets.slice(1).forEach(offset => { pdf += String(offset).padStart(10, '0') + ' 00000 n \n'; });
  return Buffer.from(pdf + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R /Info 6 0 R >>\nstartxref\n' + xref + '\n%%EOF');
}
const paths = [];
for (const [i, title] of ['Reliable Retrieval for Research', 'Evidence Mapping for Review', 'Isolated Online Metadata Import'].entries()) {
  const path = join(root, 'filename-' + i + '.pdf'); await writeFile(path, fixture(title, 'Alex Chen; Morgan Li', '10.1234/qidu-' + i, String(i))); paths.push(path);
}
const env = { ...process.env, QIDU_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
let app; let page; const checks = []; const errors = [];
async function dialogs(openPaths = [], savePath = '') { await app.evaluate(({ dialog }, args) => { dialog.showOpenDialog = async () => ({ canceled: !args.openPaths.length, filePaths: args.openPaths }); dialog.showSaveDialog = async () => ({ canceled: !args.savePath, filePath: args.savePath }); }, { openPaths, savePath }); }
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const rows = () => page.locator('.paper-row');
async function confirmDialog(accept = true) { const dialog = page.locator('.qidu-confirm'); await expect(dialog).toBeVisible(); await (accept ? dialog.locator('.confirmation-actions button').last() : dialog.getByRole('button', { name: '取消', exact: true })).click(); await expect(dialog).toHaveCount(0); }
async function closeDetail() { const button = page.getByRole('button', { name: '关闭详情', exact: true }); if (await button.isVisible()) await button.click(); }
async function topicMenu(name) { await page.locator('.collection-nav').getByRole('button', { name: new RegExp('^' + name + ' [0-9]+$') }).click({ button: 'right' }); }
const onlineCalls = () => app.evaluate(() => globalThis.__qiduOnlineCalls);
async function openFormalDetails() {
  const details = page.locator('.metadata-correction');
  if (!await details.evaluate(element => element.open)) await details.locator(':scope > summary').click();
  const manual = details.locator('.metadata-manual'); if (!await manual.evaluate(element => element.open)) await manual.locator(':scope > summary').click();
}
// Gate the existing production handler, not a renderer fake. This preserves IPC
// validation and exercises the manual formal draft's pending-save close guard.
async function delayPaperSave() {
  await app.evaluate(({ ipcMain }) => {
    const channel = 'qidu:updatePaper'; const original = Reflect.get(ipcMain, '_invokeHandlers')?.get(channel);
    if (typeof original !== 'function') throw new Error('Electron IPC test registry unavailable');
    let release; const gate = new Promise(resolve => { release = resolve; });
    globalThis.__qiduSaveRelease = () => { ipcMain.removeHandler(channel); ipcMain.handle(channel, original); release(); };
    ipcMain.removeHandler(channel); ipcMain.handle(channel, async (event, ...args) => { await gate; return original(event, ...args); });
  });
}
try {
  app = await electron.launch({ executablePath: electronPath, args: ['.'], cwd: resolve('.'), env, timeout: 60000 }); page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
  // Replace only the external network transport in the real main process; IPC validation and
  // Crossref URL/size/schema/matching implementation remain the production code.
  await app.evaluate(() => {
    globalThis.__qiduOnlineCalls = []; globalThis.__qiduOnlineFail = false; globalThis.__qiduOnlineDelay = false;
    globalThis.fetch = async (input, init) => {
      globalThis.__qiduOnlineCalls.push({ url: String(input), redirect: init?.redirect, credentials: init?.credentials, method: init?.method ?? 'GET' });
      if (globalThis.__qiduOnlineDelay) await new Promise(resolve => { globalThis.__qiduNetworkRelease = resolve; });
      if (globalThis.__qiduOnlineFail) throw new Error('Injected network failure');
      const url = new URL(String(input));
      if (url.origin !== 'https://api.crossref.org' || !url.pathname.startsWith('/works/10.1234%2F')) throw new Error('Unexpected metadata URL: ' + url.href);
      const doi = decodeURIComponent(url.pathname.replace('/works/', ''));
      const titles = ['Reliable Retrieval for Research', 'Evidence Mapping for Review', 'Isolated Online Metadata Import'];
      const title = titles[Number(doi.slice(-1))];
      return { ok: true, status: 200, headers: { get: name => name === 'content-type' ? 'application/json' : null }, body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify({ status: 'ok', message: { DOI: doi, title: [title], type: 'journal-article', author: [{ given: 'Alex', family: 'Chen' }, { given: 'Morgan', family: 'Li' }], 'container-title': ['Journal of Evidence'], published: { 'date-parts': [[2024]] } } }))); controller.close(); } }) };
    };
  });
  await expect(page.getByRole('checkbox', { name: '在线补全', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '文献详情', exact: true })).toHaveCount(0);
  const newTopic = page.getByRole('button', { name: '新建专题', exact: true });
  for (const cancel of ['button', 'escape', 'outside']) {
    await newTopic.click(); await page.getByLabel('专题名称', { exact: true }).fill('Do not create');
    if (cancel === 'button') await page.getByRole('button', { name: '取消', exact: true }).click();
    if (cancel === 'escape') await page.keyboard.press('Escape');
    if (cancel === 'outside') await page.locator('.workspace-header').click();
    await expect(page.locator('.collection-form')).toHaveCount(0); assert.equal((await snapshot()).collections.length, 0);
  }
  await newTopic.click(); await page.getByLabel('专题名称', { exact: true }).fill('Evidence Topic'); await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect.poll(async () => (await snapshot()).collections.length).toBe(1); const topicId = (await snapshot()).collections[0].id; checks.push('new topic button Escape and outside cancel plus create');
  await dialogs(paths.slice(0, 2)); await page.getByRole('button', { name: '导入 PDF', exact: true }).click(); await expect(rows()).toHaveCount(2);
  await expect.poll(async () => (await snapshot()).papers.every(paper => paper.metadataStatus?.state === 'ready'), { timeout: 30000 }).toBe(true);
  const initial = await snapshot(); assert.ok(initial.papers.every(paper => paper.authors === 'Alex Chen; Morgan Li' && paper.pageCount === 1 && paper.collectionId === topicId && paper.doi.startsWith('10.1234/qidu-')));
  assert.ok(initial.papers.every(paper => paper.title.startsWith('filename-') && paper.bibliographicTitle && paper.titleSource === 'crossref')); assert.equal((await onlineCalls()).length, 2); checks.push('automatic online metadata preserves filename names and imports into current topic');
  await rows().first().click(); await expect(page.locator('#library-details')).toBeVisible(); await closeDetail(); await expect(page.locator('#library-details')).toBeHidden();
  await rows().first().click({ button: 'right' }); const menu = page.getByRole('menu'); await expect(menu).toBeVisible(); await page.keyboard.press('ArrowDown'); assert.ok(await menu.evaluate(element => element.contains(document.activeElement))); await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0); await expect(rows().first()).toBeFocused();
  await rows().first().click({ button: 'right' }); await page.locator('.workspace-header').click(); await expect(menu).toHaveCount(0); checks.push('row opens details and context menu keyboard outside dismissal');
  await page.getByRole('checkbox', { name: '全选当前文献', exact: true }).check(); await expect(page.getByRole('region', { name: '选中文献操作', exact: true })).toContainText('已选 2 篇');
  await page.getByLabel('设置选中文献阅读状态', { exact: true }).selectOption('reading'); await expect.poll(async () => (await snapshot()).papers.every(paper => paper.status === 'reading')).toBe(true);
  await page.getByLabel('归类选中文献', { exact: true }).selectOption('none'); await expect(rows()).toHaveCount(0); assert.ok((await snapshot()).papers.every(paper => paper.collectionId === null));
  await page.getByRole('button', { name: /^全部文献/ }).click(); await page.getByRole('checkbox', { name: '全选当前文献', exact: true }).check();
  await rows().first().click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Evidence Topic', exact: true }).click(); await expect.poll(async () => (await snapshot()).papers.every(paper => paper.collectionId === topicId)).toBe(true); checks.push('multi select status and topic toolbar and right click batch');
  await page.getByLabel('归类选中文献', { exact: true }).selectOption('none'); await expect.poll(async () => (await snapshot()).papers.every(paper => paper.collectionId === null)).toBe(true);
  // HTML DataTransfer dispatch reaches the actual row/nav handlers without introducing filesystem paths.
  await page.evaluate(() => { const row = document.querySelector('.paper-row'); const topic = document.querySelector('.collection-nav button'); const dataTransfer = new DataTransfer(); row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer })); topic.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer })); topic.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer })); row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer })); });
  await expect.poll(async () => (await snapshot()).papers.every(paper => paper.collectionId === topicId)).toBe(true); checks.push('internal selected-record drag assigns topic');
  const selectedExport = join(root, 'selected.bib'); await dialogs([], selectedExport); await page.getByRole('button', { name: '取消选择', exact: true }).click(); await rows().first().click({ button: 'right' }); await page.getByRole('menuitem', { name: 'BIBTEX', exact: true }).click(); await expect.poll(async () => (await readFile(selectedExport, 'utf8')).split('@article{').length - 1).toBe(1); checks.push('right click exports selected records only');
  await page.locator('.export-menu summary').click(); await expect(page.locator('.export-menu')).toBeVisible(); await page.keyboard.press('Escape'); await expect(page.locator('.export-menu')).not.toHaveAttribute('open', ''); await page.locator('.export-menu summary').click(); await page.locator('.workspace-header').click(); await expect(page.locator('.export-menu')).not.toHaveAttribute('open', ''); checks.push('export popup dismisses Escape and outside');
  // Advanced formal corrections remain an explicit draft. Unlike a personal name,
  // they must not autosave on blur, and a pending manual write must still guard close.
  await rows().first().click(); await page.getByRole('tab', { name: '信息', exact: true }).click();
  const openedName = await page.getByLabel('名称', { exact: true }).inputValue(); const original = (await snapshot()).papers.find(paper => paper.title === openedName);
  await openFormalDetails(); const formalTitle = page.getByLabel('正式题名', { exact: true });
  await formalTitle.fill('Manual Formal Research Citation'); await page.getByLabel('作者（用分号分隔）').fill('Ada Researcher');
  assert.equal((await snapshot()).papers.find(paper => paper.id === original.id).bibliographicTitle, original.bibliographicTitle);
  await page.evaluate(() => { window.confirm = () => false; }); await closeDetail(); await expect(formalTitle).toHaveValue('Manual Formal Research Citation'); await page.getByRole('button', { name: '展开信息 ‹', exact: true }).click();
  await delayPaperSave(); await page.getByRole('button', { name: '保存论文信息', exact: true }).click(); await expect(page.getByRole('button', { name: '关闭详情', exact: true })).toBeDisabled(); await expect(formalTitle).toBeDisabled();
  assert.equal(await page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), true);
  assert.equal((await snapshot()).papers.find(paper => paper.id === original.id).bibliographicTitle, original.bibliographicTitle);
  await app.evaluate(() => globalThis.__qiduSaveRelease()); await expect(page.locator('.metadata-correction').getByText('已保存', { exact: true })).toBeVisible();
  const corrected = (await snapshot()).papers.find(paper => paper.id === original.id); assert.equal(corrected.bibliographicTitle, 'Manual Formal Research Citation'); assert.equal(corrected.authors, 'Ada Researcher'); assert.equal(corrected.title, openedName); assert.equal(corrected.status, 'reading');
  await page.evaluate(() => { window.confirm = () => true; }); await closeDetail(); checks.push('advanced manual formal draft blur cancellation pending save mutation and close guards');
  // An automatic lookup must not lock the reader or require adopting a candidate.
  // A failed fetch retains its local citation, then retries to a unique DOI match.
  await app.evaluate(() => { globalThis.__qiduOnlineFail = true; globalThis.__qiduOnlineDelay = true; });
  await dialogs([paths[2]]); await page.getByRole('button', { name: '导入 PDF', exact: true }).click(); await expect(rows()).toHaveCount(3);
  await expect.poll(async () => (await onlineCalls()).length).toBe(3);
  await rows().filter({ hasText: 'filename-2' }).click(); await page.getByRole('tab', { name: '信息', exact: true }).click();
  await expect(page.getByRole('button', { name: '关闭详情', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: '打开文献', exact: true })).toBeEnabled();
  await app.evaluate(() => { globalThis.__qiduOnlineDelay = false; globalThis.__qiduNetworkRelease(); });
  await expect.poll(async () => (await snapshot()).papers.find(paper => paper.filename === 'filename-2.pdf')?.metadataStatus?.state, { timeout: 30000 }).toBe('error');
  const failed = (await snapshot()).papers.find(paper => paper.filename === 'filename-2.pdf'); assert.equal(failed.bibliographicTitle, 'Isolated Online Metadata Import'); assert.equal(failed.title, 'filename-2'); assert.equal(failed.titleSource, 'pdf');
  await expect(page.getByRole('region', { name: '论文信息', exact: true })).toContainText('Isolated Online Metadata Import');
  await app.evaluate(() => { globalThis.__qiduOnlineFail = false; }); await page.getByRole('button', { name: '重试识别', exact: true }).click();
  await expect.poll(async () => (await snapshot()).papers.find(paper => paper.id === failed.id)?.metadataStatus?.state, { timeout: 30000 }).toBe('ready');
  const enriched = (await snapshot()).papers.find(paper => paper.id === failed.id); assert.equal(enriched.titleSource, 'crossref'); assert.equal(enriched.title, 'filename-2'); assert.equal(enriched.bibliographicTitle, 'Isolated Online Metadata Import'); assert.equal((await snapshot()).papers.filter(paper => paper.authors === 'Ada Researcher').length, 1);
  await expect(page.getByRole('button', { name: /采用/ })).toHaveCount(0);
  assert.ok((await onlineCalls()).every(call => call.url.startsWith('https://api.crossref.org/works/10.1234%2F') && call.redirect === 'error' && call.credentials === 'omit'));
  await closeDetail(); checks.push('automatic online import remains usable during delay preserves local failure and retries unique DOI match');
  await topicMenu('Evidence Topic'); await page.getByRole('menuitem', { name: '重命名专题', exact: true }).click(); const rename = page.getByRole('dialog', { name: '重命名专题', exact: true }); await rename.getByLabel('专题名称', { exact: true }).fill('Not saved'); await page.keyboard.press('Escape'); await expect(rename).toHaveCount(0); assert.equal((await snapshot()).collections[0].name, 'Evidence Topic');
  await topicMenu('Evidence Topic'); await page.getByRole('menuitem', { name: '重命名专题', exact: true }).click(); await rename.getByLabel('专题名称', { exact: true }).fill('Renamed Topic'); await rename.getByRole('button', { name: '重命名', exact: true }).click(); await expect.poll(async () => (await snapshot()).collections[0].name).toBe('Renamed Topic'); checks.push('topic rename modal Escape cancellation and persistence');
  await page.getByRole('checkbox', { name: '全选当前文献', exact: true }).check(); await page.evaluate(() => { window.confirm = () => true; }); await page.getByRole('button', { name: '移入回收站', exact: true }).click(); await confirmDialog(); await expect(rows()).toHaveCount(0); await page.getByRole('button', { name: /^回收站/ }).click(); await expect(rows()).toHaveCount(3);
  await rows().first().click({ button: 'right' }); await page.getByRole('menuitem', { name: '恢复文献', exact: true }).click(); await expect(rows()).toHaveCount(2); assert.equal((await snapshot()).papers.length, 1);
  await page.getByRole('checkbox', { name: '全选回收站文献', exact: true }).check(); await page.evaluate(() => { window.confirm = () => false; }); await page.getByRole('button', { name: '永久删除选中', exact: true }).click(); await confirmDialog(false); assert.equal((await snapshot()).trash.length, 2);
  const assets = (await snapshot()).trash.map(entry => join(dataDir, 'library', 'objects', entry.paper.sha256 + '.pdf')); await page.evaluate(() => { window.confirm = () => true; }); await page.getByRole('button', { name: '永久删除选中', exact: true }).click(); await confirmDialog(); await expect(rows()).toHaveCount(0); for (const asset of assets) assert.ok((await stat(asset)).isFile()); for (const path of paths) assert.ok((await stat(path)).isFile()); checks.push('trash restore permanent delete confirm cancellation and original assets retained');
  await page.getByRole('button', { name: /^全部文献/ }).click(); await rows().first().click(); await page.getByRole('button', { name: '移出文献库', exact: true }).click(); await confirmDialog(); await page.getByRole('button', { name: /^回收站/ }).click(); await expect(rows()).toHaveCount(1); await page.getByRole('button', { name: '清空回收站', exact: true }).click(); await confirmDialog(); await expect(rows()).toHaveCount(0); checks.push('clear trash completes record deletion');
  await topicMenu('Renamed Topic'); await page.getByRole('menuitem', { name: '删除专题', exact: true }).click(); await confirmDialog(); await expect.poll(async () => (await snapshot()).collections.length).toBe(0); checks.push('delete topic through context menu');
  await page.getByRole('button', { name: /^全部文献/ }).click(); await dialogs(paths.slice(0, 2)); await page.getByRole('button', { name: '导入 PDF', exact: true }).click(); await expect(rows()).toHaveCount(2);
  await expect(page.getByRole('region', { name: '选中文献操作', exact: true })).toHaveCount(0);
  await rows().first().click({ modifiers: ['Control'] }); await expect(page.locator('#library-details')).toBeHidden(); await expect(page.getByRole('region', { name: '选中文献操作', exact: true })).toContainText('已选 1 篇');
  await rows().last().click({ modifiers: ['Shift'] }); await expect(page.locator('#library-details')).toBeHidden(); await expect(page.getByRole('region', { name: '选中文献操作', exact: true })).toContainText('已选 2 篇');
  await page.getByRole('button', { name: '取消选择', exact: true }).click(); await rows().first().focus(); await page.keyboard.press('Control+a'); await expect(page.getByRole('region', { name: '选中文献操作', exact: true })).toContainText('已选 2 篇');
  await page.evaluate(() => { window.confirm = () => false; }); await page.keyboard.press('Delete'); await confirmDialog(false); assert.equal((await snapshot()).papers.length, 2); assert.equal((await snapshot()).trash.length, 0); await page.evaluate(() => { window.confirm = () => true; }); checks.push('Ctrl Shift Ctrl+A selection and Delete cancellation');
  const search = page.getByRole('searchbox', { name: '检索文献、笔记和批注', exact: true }); const uniqueTitle = (await snapshot()).papers[0].title;
  await search.fill(uniqueTitle); await expect(rows()).toHaveCount(1); await expect(page.getByRole('region', { name: '选中文献操作', exact: true })).toContainText('已选 1 篇'); await search.press('Control+a'); assert.ok(await search.evaluate(element => element.selectionStart === 0 && element.selectionEnd === element.value.length));
  await search.fill('no-such-paper-unique'); await expect(rows()).toHaveCount(0); await expect(page.getByRole('region', { name: '选中文献操作', exact: true })).toHaveCount(0); await search.fill(''); await expect(rows()).toHaveCount(2); checks.push('filter prunes invisible selection and Ctrl+A stays inside text input');
  await page.getByRole('checkbox', { name: '全选当前文献', exact: true }).check(); await rows().first().click(); await page.getByRole('tab', { name: '笔记', exact: true }).click(); await page.getByLabel('记录你的理解').fill('Keep this draft while cancelling a batch change'); await page.getByRole('checkbox', { name: '全选当前文献', exact: true }).check();
  const beforeStatus = (await snapshot()).papers.map(paper => paper.status); await page.evaluate(() => { window.confirm = () => false; }); await page.getByLabel('设置选中文献阅读状态', { exact: true }).selectOption('read'); await confirmDialog(false); assert.deepEqual((await snapshot()).papers.map(paper => paper.status), beforeStatus); await expect(page.getByLabel('记录你的理解')).toHaveValue('Keep this draft while cancelling a batch change'); await page.getByRole('button', { name: '关闭详情', exact: true }).click(); await expect(page.locator('#library-details')).toBeHidden();
  await page.getByRole('button', { name: '展开信息 ‹', exact: true }).click(); await expect(page.getByLabel('记录你的理解')).toHaveValue('Keep this draft while cancelling a batch change'); await page.getByLabel('记录你的理解').fill('');
  await page.evaluate(() => { window.confirm = () => true; }); await closeDetail(); assert.equal((await snapshot()).notes.length, 0); checks.push('cancelled batch and details close retain dirty drafts without writing');
  await page.getByRole('button', { name: '取消选择', exact: true }).click(); const wideSize = await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; const size = win.getSize(); win.setSize(800, 600); return size; });
  await expect.poll(() => page.evaluate(() => window.matchMedia('(max-width: 1100px)').matches)).toBe(true);
  await rows().first().click({ modifiers: ['Control'] }); await rows().last().click({ modifiers: ['Shift'] }); await expect(page.locator('#library-details')).toBeHidden(); await expect(page.getByRole('region', { name: '选中文献操作', exact: true })).toContainText('已选 2 篇');
  await rows().first().focus(); await page.keyboard.press('Enter'); await expect(page.getByRole('dialog', { name: '文献详情与研究笔记', exact: true })).toBeVisible(); await page.keyboard.press('Escape'); await expect(page.locator('#library-details')).toBeHidden(); await expect(rows().first()).toBeFocused();
  await rows().first().locator('.paper-select').dblclick(); await expect(page.getByRole('button', { name: '返回文献库', exact: true })).toBeVisible(); await expect(page.locator('.textLayer span').first()).toBeVisible(); await page.getByRole('button', { name: '返回文献库', exact: true }).click(); await closeDetail();
  await rows().first().locator('.paper-select').click(); await expect(page.getByRole('dialog', { name: '文献详情与研究笔记', exact: true })).toBeVisible({ timeout: 1500 }); await page.keyboard.press('Escape'); await expect(page.locator('#library-details')).toBeHidden();
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), wideSize); await expect.poll(() => page.evaluate(() => window.matchMedia('(max-width: 1100px)').matches)).toBe(false); checks.push('narrow modifiers keyboard immediate details delayed single click and direct double click reading');
  await page.screenshot({ path: join(reports, 'library-workflow.png') });
  await rows().first().click({ button: 'right' }); await expect(page.getByRole('menu')).toBeVisible(); await page.screenshot({ path: join(reports, 'library-context-menu.png') }); await page.keyboard.press('Escape');
  assert.deepEqual(errors, []); await writeFile(join(reports, 'library-smoke.json'), JSON.stringify({ passed: true, checks, errors, isolatedDataDir: dataDir }, null, 2)); console.log(JSON.stringify({ passed: true, checks, errors, isolatedDataDir: dataDir }, null, 2));
} catch (error) { await page?.screenshot({ path: join(reports, 'library-workflow-failure.png') }).catch(() => {}); await writeFile(join(reports, 'library-smoke.json'), JSON.stringify({ passed: false, checks, errors, error: String(error) }, null, 2)); throw error; }
finally { if (app) { await page?.evaluate(() => { window.confirm = () => true; }).catch(() => {}); await app.close(); } }
