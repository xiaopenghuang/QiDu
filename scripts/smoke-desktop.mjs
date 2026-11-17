import { _electron as electron, expect } from '@playwright/test';
import electronPath from 'electron';
import { mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const root = await mkdtemp(join(tmpdir(), 'qidu-desktop-'));
const dataDir = join(root, 'profile'); await mkdir(dataDir);
const reports = resolve('reports'); await mkdir(reports, { recursive: true });
// Original, generated test PDF: exact byte offsets, three pages and embedded outline.
function fixturePdf() {
  const objects = [null,
    '<< /Type /Catalog /Pages 2 0 R /Outlines 10 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> >> /Contents 4 0 R >>', null,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> >> /Contents 6 0 R >>', null,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> >> /Contents 8 0 R >>', null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Outlines /First 11 0 R /Last 11 0 R /Count 1 >>',
    '<< /Title (Methods) /Parent 10 0 R /Dest [5 0 R /Fit] >>',
    '<< /Title (Qidu research reading workflow) /Author (Alex Chen; Morgan Li) >>'];
  for (let page = 1; page <= 3; page++) {
    const lines = ['Qidu research reading workflow', 'Page ' + page + ' - Local-first evidence and notes', 'Repeatable evidence anchors support careful reading.', 'This test document is generated for desktop validation.', 'Methods and observations remain linked to the source.'];
    const stream = 'BT /F1 16 Tf 48 760 Td ' + lines.map((line, index) => (index ? '0 -36 Td ' : '') + '(' + line + ') Tj').join(' ') + ' ET';
    objects[page * 2 + 2] = '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream';
  }
  let pdf = '%PDF-1.7\n'; const offsets = [0];
  for (let id = 1; id < objects.length; id++) { offsets[id] = Buffer.byteLength(pdf); pdf += id + ' 0 obj\n' + objects[id] + '\nendobj\n'; }
  const xref = Buffer.byteLength(pdf); pdf += 'xref\n0 ' + objects.length + '\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  pdf += 'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R /Info 12 0 R >>\nstartxref\n' + xref + '\n%%EOF'; return pdf;
}
const pdfPath = join(root, 'research-fixture.pdf'); await writeFile(pdfPath, fixturePdf());
const env = { ...process.env, QIDU_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
let app; const errors = []; const checks = [];
async function launch() {
  app = await electron.launch({ executablePath: electronPath, args: ['.'], cwd: resolve('.'), env, timeout: 60000 });
  // The production import queue is online by default. Stub main-process fetch on every
  // launch (including restart), never the renderer bridge or metadata parser.
  await app.evaluate(() => {
    globalThis.__desktopMetadataCalls = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      globalThis.__desktopMetadataCalls.push({ url: url.href, redirect: init?.redirect, credentials: init?.credentials });
      if (url.origin === 'https://api.openalex.org') return new Response(JSON.stringify({ meta: { count: 0 }, results: [] }), { headers: { 'content-type': 'application/json' } });
      if (url.origin === 'https://api.crossref.org') return new Response(JSON.stringify({ status: 'ok', message: { items: [] } }), { headers: { 'content-type': 'application/json' } });
      throw new Error('Unexpected metadata URL: ' + url.href);
    };
  });
  const page = await app.firstWindow(); page.on('pageerror', e => errors.push(e.message));
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => typeof window.qidu?.snapshot)).toBe('function');
  return page;
}
async function dialogs(openPaths = [], savePath = '') {
  await app.evaluate(({ dialog }, { openPaths, savePath }) => {
    dialog.showOpenDialog = async () => ({ canceled: !openPaths.length, filePaths: openPaths });
    dialog.showSaveDialog = async () => ({ canceled: !savePath, filePath: savePath });
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  }, { openPaths, savePath });
}
// Test-only fault injection: use the internal handler registry solely to preserve the production
// handler, then replace/restore via public ipcMain APIs. No production delay or test endpoint exists.
async function delayIPC(channel) {
  await app.evaluate(({ ipcMain }, channel) => {
    const registry = Reflect.get(ipcMain, '_invokeHandlers'); const original = registry?.get(channel);
    if (typeof original !== 'function') throw new Error('Electron IPC test registry unavailable');
    let release; const gate = new Promise(resolve => { release = resolve; });
    globalThis.__qiduRelease = () => { ipcMain.removeHandler(channel); ipcMain.handle(channel, original); release(); };
    ipcMain.removeHandler(channel); ipcMain.handle(channel, async (event, ...args) => { await gate; return original(event, ...args); });
  }, channel);
}
async function releaseIPC() { await app.evaluate(() => globalThis.__qiduRelease()); }
async function openMetadataDetails(page, kind) {
  const details = page.locator(kind === 'formal' ? '.metadata-correction' : '.metadata-management');
  if (!await details.evaluate(element => element.open)) await details.locator(':scope > summary').click();
  if (kind === 'formal') { const manual = details.locator('.metadata-manual'); if (!await manual.evaluate(element => element.open)) await manual.locator(':scope > summary').click(); }
}
async function failNextIPC(channel) {
  await app.evaluate(({ ipcMain }, channel) => {
    const original = Reflect.get(ipcMain, '_invokeHandlers')?.get(channel);
    if (typeof original !== 'function') throw new Error('Electron IPC test registry unavailable');
    ipcMain.removeHandler(channel); ipcMain.handle(channel, () => {
      ipcMain.removeHandler(channel); ipcMain.handle(channel, original);
      throw new Error('Injected save failure');
    });
  }, channel);
}
try {
  let page = await launch();
  const confirmDialog = async (accept = true) => {
    const dialog = page.locator('.qidu-confirm'); await expect(dialog).toBeVisible();
    await (accept ? dialog.locator('.confirmation-actions button').last() : dialog.getByRole('button', { name: '取消', exact: true })).click();
    await expect(dialog).toHaveCount(0);
  };
  const blocksUnload = () => page.evaluate(() => { const previous = window.confirm; window.confirm = () => false; try { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; } finally { window.confirm = previous; } });
  assert.deepEqual(await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process })), { require: 'undefined', process: 'undefined' }); checks.push('sandbox bridge');
  await expect(page.locator('.workspace-header h1')).toHaveCount(0);
  await expect(page.locator('#library-fulltext')).toBeHidden(); await expect(page.locator('#library-details')).toBeHidden();
  await expect(page.locator('.sidebar-bottom').getByRole('button', { name: '设置', exact: true })).toBeVisible();
  await expect(page.locator('.sidebar-bottom').getByRole('button', { name: '切换侧边栏宽度', exact: true })).toBeVisible();
  let settings = page.getByRole('dialog', { name: '设置', exact: true });
  const openSettings = async () => { await page.getByRole('button', { name: '设置', exact: true }).click(); await expect(settings).toBeVisible(); };
  const closeSettings = async () => { await expect(settings.getByRole('button', { name: '关闭设置', exact: true })).toBeEnabled(); await settings.getByRole('button', { name: '关闭设置', exact: true }).click(); await expect(settings).toBeHidden(); };
  await openSettings();
  for (let step = 0; step < 7; step++) { await page.keyboard.press('Tab'); assert.ok(await settings.evaluate(el => el.contains(document.activeElement))); }
  await page.screenshot({ path: join(reports, 'library-settings.png') });
  await page.keyboard.press('Escape'); await expect(settings).toBeHidden(); await expect(page.getByRole('button', { name: '设置', exact: true })).toBeFocused();
  await openSettings(); await delayIPC('qidu:backup'); await dialogs(); await settings.getByRole('button', { name: '备份', exact: true }).click();
  await expect(settings).toHaveAttribute('aria-busy', 'true'); await expect(settings.getByRole('button', { name: '关闭设置', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape'); await expect(settings).toBeVisible();
  await settings.evaluate(el => el.close()); await expect.poll(() => settings.evaluate(el => el.open)).toBe(true);
  await releaseIPC(); await closeSettings(); await expect(page.getByRole('button', { name: '设置', exact: true })).toBeFocused();
  checks.push('compact toolbar default panels and settings modal focus busy escape');
  await page.screenshot({ path: join(reports, 'workbench-empty.png') });
  await dialogs([pdfPath]); await page.getByRole('button', { name: '导入 PDF', exact: true }).click();
  await expect(page.locator('.paper-row')).toHaveCount(1);
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).papers[0]?.authors).toBe('Alex Chen; Morgan Li');
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).papers[0]?.metadataStatus?.state, { timeout: 30000 }).toBe('partial');
  const identified = await page.evaluate(() => window.qidu.snapshot()); assert.equal(identified.papers[0].title, 'research-fixture'); assert.equal(identified.papers[0].bibliographicTitle, 'Qidu research reading workflow'); assert.equal(identified.papers[0].pageCount, 3);
  const metadataCalls = await app.evaluate(() => globalThis.__desktopMetadataCalls); assert.ok(metadataCalls.length > 0); assert.ok(metadataCalls.every(call => ['api.openalex.org', 'api.crossref.org'].includes(new URL(call.url).hostname) && call.redirect === 'error' && call.credentials === 'omit'));
  checks.push('automatic local formal title author pages preserve filename name with stubbed online no-match');
  await page.getByRole('button', { name: '导入 PDF', exact: true }).click();
  const importProgress = page.getByRole('region', { name: 'PDF 导入进度', exact: true });
  await expect(importProgress.getByRole('status')).toContainText('重复 1'); await importProgress.getByRole('button', { name: '关闭导入报告', exact: true }).click(); checks.push('PDF import and duplicate hash');
  await page.getByRole('button', { name: '新建专题', exact: true }).click();
  await page.getByLabel('专题名称', { exact: true }).fill('Evidence methods'); await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Evidence methods', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^全部文献/ }).click(); await page.locator('.paper-select').click(); await expect(page.locator('#library-details')).toBeVisible();
  await expect(page.getByRole('region', { name: '论文信息', exact: true })).toContainText('Qidu research reading workflow');
  await expect(page.getByLabel('正式题名', { exact: true })).toBeHidden();
  await page.getByLabel('名称', { exact: true }).fill('Local-first Research Reader'); await page.getByLabel('名称', { exact: true }).press('Enter');
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).papers[0].title).toBe('Local-first Research Reader');
  await openMetadataDetails(page, 'formal'); await page.getByLabel('正式题名', { exact: true }).fill('Local-first Research Reader: Formal Citation');
  await page.getByLabel('作者（用分号分隔）').fill('Chen, Lin; Wang, Yu'); await page.getByLabel('年份', { exact: true }).fill('2026');
  await page.getByRole('button', { name: '保存论文信息', exact: true }).click(); await expect(page.locator('.metadata-correction').getByText('已保存', { exact: true })).toBeVisible();
  await openMetadataDetails(page, 'management'); await page.getByLabel('研究专题', { exact: true }).selectOption({ label: 'Evidence methods' });
  await page.getByLabel('标签（逗号分隔）').pressSequentially('methods, reading');
  await page.getByLabel('加入我的收藏').check(); await page.getByRole('button', { name: '保存管理信息', exact: true }).click();
  await expect(page.locator('.metadata-management').getByText('已保存', { exact: true })).toBeVisible(); checks.push('separate personal name formal metadata collection tags star');
  await page.getByRole('tab', { name: '笔记', exact: true }).click(); await page.getByLabel('记录你的理解').fill('Evidence trail: verify methods before conclusions.');
  await page.getByRole('tab', { name: '信息', exact: true }).click(); await page.getByRole('tab', { name: '笔记', exact: true }).click();
  await expect(page.getByLabel('记录你的理解')).toHaveValue('Evidence trail: verify methods before conclusions.');
  await delayIPC('qidu:saveNote'); await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(page.getByLabel('记录你的理解')).toBeDisabled(); await expect(page.getByRole('button', { name: '设置', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '关闭详情', exact: true })).toBeDisabled();
  await releaseIPC(); await expect(page.locator('.note-card')).toHaveCount(1); await expect(page.getByLabel('记录你的理解')).toHaveValue(''); checks.push('note save tab draft and pending-save protection');
  await page.getByLabel('检索文献、笔记和批注').fill('Evidence trail'); await expect(page.locator('.paper-row')).toHaveCount(1); await page.getByLabel('检索文献、笔记和批注').fill('');
  await page.locator('.collection-nav').getByRole('button').filter({ hasText: 'Evidence methods' }).click();
  await page.getByLabel('专题笔记标题', { exact: true }).fill('Evidence synthesis');
  await page.getByLabel('专题笔记正文', { exact: true }).fill('Cross-paper question: which observations support the proposed method?');
  await delayIPC('qidu:saveTopicNote'); await page.getByRole('button', { name: '保存专题笔记', exact: true }).click();
  await expect(page.getByLabel('专题笔记正文', { exact: true })).toBeDisabled(); await releaseIPC();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).topicNotes.length).toBe(1);
  await expect(page.getByLabel('专题笔记正文', { exact: true })).toHaveValue('');
  checks.push('collection topic note and pending-save guard');
  await page.getByRole('button', { name: '全文检索', exact: true }).click(); await expect(page.getByLabel('全文检索', { exact: true })).toBeFocused();
  await page.getByRole('button', { name: '建立全文索引', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).textIndexes.length, { timeout: 30000 }).toBe(1);
  const textHits = await page.evaluate(() => window.qidu.searchFullText('Repeatable evidence'));
  assert.equal(textHits.length, 3); assert.deepEqual(textHits.map(hit => hit.page), [1, 2, 3]);
  await page.getByLabel('全文检索', { exact: true }).fill('Repeatable evidence'); await page.getByRole('button', { name: '全文搜索', exact: true }).click();
  await expect(page.getByRole('button', { name: '阅读匹配页', exact: true })).toHaveCount(3);
  await page.getByRole('button', { name: '阅读匹配页', exact: true }).nth(1).click();
  await expect(page.getByLabel('页码，输入后按回车跳转')).toHaveValue('2');
  await expect(page.getByLabel('PDF内搜索', { exact: true })).toHaveValue('Repeatable evidence');
  await page.getByRole('button', { name: '返回文献库', exact: true }).click();
  await page.getByRole('button', { name: '清除全文检索', exact: true }).click(); checks.push('persistent fulltext index and matching-page navigation');
  await page.screenshot({ path: join(reports, 'workbench-library.png') });
  await page.getByRole('button', { name: /^全部文献/ }).click(); await expect(page.locator('#library-fulltext')).toBeHidden(); await expect(page.locator('#library-details')).toBeHidden();
  await page.locator('.paper-row').first().click(); await page.getByRole('tab', { name: '信息', exact: true }).click();
  await openMetadataDetails(page, 'formal'); const detailTitle = page.getByLabel('正式题名', { exact: true }); const savedTitle = await detailTitle.inputValue(); await detailTitle.fill('Unfinished title');
  await page.evaluate(() => { window.confirm = () => false; }); await page.getByRole('button', { name: '关闭详情', exact: true }).click();
  await expect(detailTitle).toHaveValue('Unfinished title'); await expect(page.locator('#library-details')).toBeHidden();
  await expect.poll(blocksUnload).toBe(true);
  await page.locator('.paper-row').first().click(); await expect(detailTitle).toHaveValue('Unfinished title');
  await page.evaluate(() => { window.confirm = () => true; }); await page.getByRole('button', { name: '关闭详情', exact: true }).click(); await expect(page.locator('#library-details')).toBeHidden();
  await expect(page.locator('.paper-row').first()).toBeFocused();
  await page.getByRole('button', { name: '全文检索', exact: true }).click(); await page.getByRole('button', { name: '关闭全文检索', exact: true }).click(); await expect(page.getByRole('button', { name: '全文检索', exact: true })).toBeFocused();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).papers[0].bibliographicTitle).toBe(savedTitle);
  await expect.poll(() => page.locator('.library-content').evaluate(el => el.getBoundingClientRect().width / document.querySelector('.workspace').getBoundingClientRect().width)).toBeGreaterThan(0.99);
  await page.screenshot({ path: join(reports, 'library-compact.png') });
  await page.locator('.paper-row').first().click(); await openMetadataDetails(page, 'formal'); await expect(detailTitle).toHaveValue('Unfinished title');
  await expect.poll(blocksUnload).toBe(true);
  checks.push('closable details retains unsaved draft without writing and reclaims list width');
  await page.getByRole('button', { name: /^我的收藏/ }).click(); await confirmDialog(); await page.locator('.paper-select').click();
  await openMetadataDetails(page, 'formal'); await expect(detailTitle).toHaveValue(savedTitle); await expect.poll(blocksUnload).toBe(false);
  await page.getByRole('tab', { name: '笔记', exact: true }).click();
  const hiddenDraft = page.locator('.notes-editor').getByLabel('记录你的理解', { exact: true }); await hiddenDraft.fill('Retain note when metadata exits filter');
  await page.getByRole('tab', { name: '信息', exact: true }).click(); await openMetadataDetails(page, 'management'); await page.getByLabel('加入我的收藏', { exact: true }).uncheck(); await page.getByRole('button', { name: '保存管理信息', exact: true }).click();
  await expect(page.locator('.metadata-management').getByText('已保存', { exact: true })).toBeVisible(); await expect(page.locator('.paper-row')).toHaveCount(0);
  await page.getByRole('tab', { name: '笔记', exact: true }).click(); await expect(hiddenDraft).toHaveValue('Retain note when metadata exits filter');
  await page.evaluate(() => { window.confirm = () => false; }); await expect.poll(blocksUnload).toBe(true); await page.getByRole('button', { name: '关闭详情', exact: true }).click(); await expect(hiddenDraft).toHaveValue('Retain note when metadata exits filter');
  await page.getByRole('button', { name: '展开信息 ‹', exact: true }).click(); await hiddenDraft.fill(''); await expect.poll(blocksUnload).toBe(false);
  await page.getByRole('tab', { name: '信息', exact: true }).click(); await openMetadataDetails(page, 'management'); await page.getByLabel('加入我的收藏', { exact: true }).check(); await page.getByRole('button', { name: '保存管理信息', exact: true }).click(); await expect(page.locator('.paper-row')).toHaveCount(1);
  await page.getByRole('button', { name: /^全部文献/ }).click(); await page.locator('.paper-select').click(); await page.getByRole('tab', { name: '笔记', exact: true }).click(); await page.evaluate(() => { window.confirm = () => true; });
  checks.push('metadata leaving filter preserves hidden note draft and releases clean guard');
  await page.getByRole('button', { name: '打开文献', exact: true }).click();
  await expect(page.locator('.textLayer span').first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole('navigation', { name: '文献库导航' })).toHaveCount(0);
  await expect(page.locator('.library-scene')).toBeHidden();
  await expect(page.locator('.reader-outline')).toBeHidden(); await expect(page.locator('.reader-side-panel')).toBeHidden();
  await expect(page.getByLabel('缩放模式')).toHaveValue('width');
  const readerArea = await page.evaluate(() => ({ width: document.querySelector('.reader-viewport').getBoundingClientRect().width, full: innerWidth, pdf: document.querySelector('.reader-page').getBoundingClientRect().width }));
  assert.ok(readerArea.width / readerArea.full > .94); assert.ok(readerArea.pdf / readerArea.full > .85);
  await page.screenshot({ path: join(reports, 'reader-focused.png') }); checks.push('independent reader hides library and gives PDF over 85 percent window width');
  await expect(page.getByLabel('页码，输入后按回车跳转')).toHaveValue('2');
  await page.getByRole('button', { name: '文内搜索', exact: true }).click();
  await page.getByLabel('PDF内搜索', { exact: true }).fill('reading workflow');
  await page.getByRole('button', { name: '搜索下一处', exact: true }).click();
  await expect(page.locator('.reader-search-mark')).not.toHaveCount(0);
  const searchAligned = () => page.evaluate(() => {
    const mark = document.querySelector('.reader-search-mark.is-active'); const span = [...document.querySelectorAll('.textLayer span')].find(span => span.textContent.includes('reading workflow'));
    if (!mark || !span?.firstChild) return false; const offset = span.textContent.indexOf('reading workflow'); const range = document.createRange(); range.setStart(span.firstChild, offset); range.setEnd(span.firstChild, offset + 'reading workflow'.length);
    const a = mark.getBoundingClientRect(), b = range.getBoundingClientRect(); return ['x', 'y', 'width', 'height'].every(key => Math.abs(a[key] - b[key]) < 2);
  });
  await expect.poll(searchAligned).toBe(true);
  const sourceBeforeSearch = await page.evaluate(() => window.qidu.snapshot()); assert.equal(sourceBeforeSearch.annotations.length, 0);
  await page.getByLabel('缩放模式').selectOption('1.5'); await expect.poll(searchAligned).toBe(true); await page.getByLabel('缩放模式').selectOption('page'); await expect.poll(searchAligned).toBe(true);
  await page.getByLabel('PDF内搜索', { exact: true }).fill('a-term-not-present'); await expect(page.getByText('没有匹配结果；尝试更短的词句。', { exact: true })).toBeVisible();
  await page.getByLabel('PDF内搜索', { exact: true }).fill(''); checks.push('PDF search transient highlight and no-match');
  await page.getByRole('button', { name: '文献目录', exact: true }).click();
  await page.getByRole('button', { name: 'Methods', exact: true }).click(); await expect(page.getByLabel('页码，输入后按回车跳转')).toHaveValue('2');
  await page.getByRole('button', { name: '下一页', exact: true }).click(); await expect(page.getByLabel('页码，输入后按回车跳转')).toHaveValue('3'); checks.push('PDF canvas text layer outline paging');
  // Browser Range is a real selection, dispatched through the same reader selection handler as dragging.
  await page.locator('.textLayer span').first().evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    element.closest('.textLayer').dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    document.dispatchEvent(new Event('selectionchange'));
  });
  await expect(page.getByRole('button', { name: '保存高亮', exact: true })).toBeVisible();
  await page.getByLabel('评论', { exact: true }).fill('Coordinate evidence note');
  assert.equal(await blocksUnload(), true, 'desktop close must protect annotation comment draft');
  await page.evaluate(() => { window.__qiduConfirm = window.confirm; window.confirm = () => false; }); await page.getByRole('button', { name: '上一页', exact: true }).click();
  await confirmDialog(false);
  await expect(page.getByLabel('页码，输入后按回车跳转')).toHaveValue('3'); await expect(page.getByLabel('评论', { exact: true })).toHaveValue('Coordinate evidence note');
  await page.getByLabel('PDF内搜索', { exact: true }).fill('reading workflow'); await expect(page.locator('.reader-search-mark')).not.toHaveCount(0);
  await page.getByRole('button', { name: '搜索下一处', exact: true }).click(); await confirmDialog(false); await expect(page.getByLabel('页码，输入后按回车跳转')).toHaveValue('3'); await expect(page.getByLabel('评论', { exact: true })).toHaveValue('Coordinate evidence note');
  await page.getByLabel('PDF内搜索', { exact: true }).fill(''); await page.evaluate(() => { window.confirm = window.__qiduConfirm; });
  await delayIPC('qidu:addAnnotation'); await page.getByRole('button', { name: '保存评论', exact: true }).click();
  await expect(page.getByLabel('评论', { exact: true })).toBeDisabled(); assert.equal(await blocksUnload(), true, 'desktop close must protect pending annotation save'); await expect(page.getByRole('button', { name: '上一页', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '返回文献库', exact: true })).toBeDisabled();
  await releaseIPC(); checks.push('annotation pending-save protection and cancelled navigation retains draft');
  await expect(page.locator('.reader-annotation-list li')).toHaveCount(1); await expect.poll(blocksUnload).toBe(false); checks.push('desktop unload protects comment draft and pending annotation save');
  const saved = await page.evaluate(() => window.qidu.snapshot()); assert.equal(saved.annotations.length, 1); assert.equal(saved.annotations[0].page, 3); assert.equal(saved.annotations[0].comment, 'Coordinate evidence note'); assert.ok(saved.annotations[0].rects.every(r => r.x >= 0 && r.y >= 0 && r.x + r.width <= 1.00001)); checks.push('coordinate highlight persisted');
  await page.getByLabel('缩放模式').selectOption('1.5'); await expect(page.locator('.reader-mark-layer .reader-mark')).toHaveCount(1);
  const aligned = () => page.evaluate(() => {
    const mark = document.querySelector('.reader-mark'); const span = document.querySelector('.textLayer span'); if (!mark || !span) return false;
    const range = document.createRange(); range.selectNodeContents(span); const a = mark.getBoundingClientRect(), b = range.getBoundingClientRect();
    return Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2 && Math.abs(a.width - b.width) < 2 && Math.abs(a.height - b.height) < 2;
  });
  await expect.poll(aligned).toBe(true);
  await page.getByLabel('缩放模式').selectOption('page'); await expect.poll(aligned).toBe(true);
  await expect(page.locator('.reader-page')).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(() => { window.__qiduRenderChanges = 0; window.__qiduObserver = new MutationObserver(records => { window.__qiduRenderChanges += records.filter(r => r.attributeName === 'aria-busy').length; }); window.__qiduObserver.observe(document.querySelector('.reader-page'), { attributes: true, attributeFilter: ['aria-busy'] }); });
  // The bounded observation window tests that fit-page rendering does not oscillate with its loading UI.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 350)));
  assert.equal(await page.evaluate(() => { window.__qiduObserver.disconnect(); return window.__qiduRenderChanges; }), 0); checks.push('highlight text alignment at zoom and stable fit-page');
  await page.screenshot({ path: join(reports, 'workbench-reader.png') });
  await page.getByRole('button', { name: '阅读笔记', exact: true }).click();
  const notePanel = page.locator('.reader-notes'); const readerNote = notePanel.getByLabel('论文笔记正文', { exact: true });
  await readerNote.fill('Reader-side evidence and questions.'); await expect.poll(blocksUnload).toBe(true);
  await page.getByRole('button', { name: '阅读批注', exact: true }).click(); await page.getByRole('button', { name: '阅读笔记', exact: true }).click();
  await expect(readerNote).toHaveValue('Reader-side evidence and questions.'); await page.evaluate(() => { window.confirm = () => false; });
  await page.getByRole('button', { name: '返回文献库', exact: true }).click(); await confirmDialog(false); await expect(page.locator('.qidu-reader')).toBeVisible();
  await failNextIPC('qidu:saveNote'); await notePanel.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(notePanel.getByRole('alert')).toContainText('Injected save failure'); await expect(readerNote).toHaveValue('Reader-side evidence and questions.');
  await expect(readerNote).toBeEnabled(); await expect.poll(blocksUnload).toBe(true); assert.equal((await page.evaluate(() => window.qidu.snapshot())).notes.length, 1);
  checks.push('reader save failure retains editable draft without inserting note');
  await delayIPC('qidu:saveNote'); await notePanel.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(readerNote).toBeDisabled(); await expect(page.getByRole('button', { name: '返回文献库', exact: true })).toBeDisabled(); await expect.poll(blocksUnload).toBe(true);
  await releaseIPC(); await expect(readerNote).toHaveValue('Reader-side evidence and questions.'); await expect(notePanel.locator('.reader-note-list').getByText('Reader-side evidence and questions.', { exact: true })).toBeVisible();
  await expect.poll(blocksUnload).toBe(false);
  await notePanel.getByRole('button', { name: '编辑笔记：Reader-side evidence and quest', exact: false }).click();
  await readerNote.fill('Changed but cancelled'); await page.evaluate(() => { window.confirm = () => true; }); await notePanel.getByRole('button', { name: '取消编辑', exact: true }).click();
  await confirmDialog();
  await expect(readerNote).toHaveValue(''); await expect.poll(blocksUnload).toBe(false);
  const readerSavedNotes = await page.evaluate(() => window.qidu.snapshot()); assert.equal(readerSavedNotes.notes.length, 2);
  checks.push('reader notes save freeze, tab draft retention and cancelled return');
  await page.getByRole('button', { name: '返回文献库', exact: true }).click();
  await expect.poll(blocksUnload).toBe(false);
  await page.getByRole('tab', { name: '信息', exact: true }).click();
  await openMetadataDetails(page, 'management'); await expect(page.getByLabel('阅读状态', { exact: true })).toHaveValue('reading');
  await openMetadataDetails(page, 'formal'); await page.getByLabel('DOI', { exact: true }).fill('10.0000/qidu-fixture'); await page.getByRole('button', { name: '保存论文信息', exact: true }).click(); await expect(page.locator('.metadata-correction').getByText('已保存', { exact: true })).toBeVisible();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).papers[0].status).toBe('reading'); checks.push('metadata partial write preserves reader status');
  await page.getByRole('tab', { name: '笔记', exact: true }).click();
  const libraryNotes = page.locator('.notes-editor'); await libraryNotes.getByRole('button', { name: '编辑', exact: true }).first().click();
  const clearedNote = libraryNotes.getByLabel('编辑论文笔记', { exact: true }); await clearedNote.fill('');
  await page.evaluate(() => { window.confirm = () => false; });
  await libraryNotes.getByRole('button', { name: '取消编辑', exact: true }).click(); await confirmDialog(false); await expect(clearedNote).toHaveValue('');
  await libraryNotes.getByRole('button', { name: '编辑', exact: true }).last().click(); await confirmDialog(false); await expect(clearedNote).toHaveValue('');
  await expect.poll(blocksUnload).toBe(true); await page.evaluate(() => { window.confirm = () => true; });
  await libraryNotes.getByRole('button', { name: '取消编辑', exact: true }).click(); await confirmDialog(); await expect.poll(blocksUnload).toBe(false);
  checks.push('cleared existing library note remains a protected unsaved draft');
  await app.close(); app = undefined; page = await launch(); settings = page.getByRole('dialog', { name: '设置', exact: true });
  const reopened = await page.evaluate(() => window.qidu.snapshot()); assert.equal(reopened.papers[0].lastPage, 3); assert.deepEqual(reopened.papers[0].tags, ['methods', 'reading']); assert.equal(reopened.notes.length, 2); assert.equal(reopened.annotations.length, 1); assert.equal(reopened.topicNotes.length, 1); assert.equal(reopened.textIndexes.length, 1);
  await expect(page.locator('#library-details')).toBeHidden(); await page.locator('.paper-select').click();
  await page.getByRole('button', { name: '打开文献', exact: true }).click(); await expect(page.locator('.textLayer span').first()).toBeVisible(); await expect(page.getByLabel('页码，输入后按回车跳转')).toHaveValue('3'); checks.push('restart persistence');
  await page.getByRole('button', { name: '上一页', exact: true }).click(); await expect(page.getByLabel('页码，输入后按回车跳转')).toHaveValue('2');
  await page.getByRole('button', { name: '返回文献库', exact: true }).click(); await page.getByRole('tab', { name: '批注', exact: true }).click();
  await page.getByRole('button', { name: '定位到该页', exact: true }).click(); await expect(page.getByLabel('页码，输入后按回车跳转')).toHaveValue('3'); checks.push('external annotation jump');
  await page.getByRole('button', { name: '返回文献库', exact: true }).click();
  for (const [label, ext] of [['BIBTEX', 'bib'], ['RIS', 'ris'], ['Markdown · 笔记与批注', 'md']]) {
    await page.locator('.export-menu summary').click();
    const target = join(root, 'export.' + ext); await dialogs([], target); await page.getByRole('button', { name: label, exact: true }).click(); await expect.poll(async () => (await readFile(target, 'utf8')).length).toBeGreaterThan(20);
  }
  const markdownExport = await readFile(join(root, 'export.md'), 'utf8'); const exportSnapshot = await page.evaluate(() => window.qidu.snapshot());
  assert.ok(markdownExport.includes('## 研究专题笔记')); for (const note of exportSnapshot.topicNotes) { assert.ok(markdownExport.includes(note.title)); assert.ok(markdownExport.includes(note.text)); }
  checks.push('BibTeX RIS Markdown export including topic notes');
  await openSettings(); await dialogs([root]); await settings.getByRole('button', { name: '备份', exact: true }).click();
  await expect.poll(async () => (await readdir(root)).filter(n => n.startsWith('qidu-backup-')).length).toBe(1);
  const backupDir = join(root, (await readdir(root)).find(n => n.startsWith('qidu-backup-'))); await closeSettings();
  await page.getByRole('button', { name: '移出文献库', exact: true }).click(); await confirmDialog(); await expect(page.locator('.paper-row')).toHaveCount(0);
  await openSettings(); await dialogs([backupDir]); await settings.getByRole('button', { name: '恢复', exact: true }).click(); await expect(page.locator('.paper-row')).toHaveCount(1); await closeSettings();
  const restored = await page.evaluate(() => window.qidu.snapshot()); assert.equal(restored.notes.length, 2); assert.equal(restored.annotations.length, 1); assert.equal(restored.topicNotes.length, 1); assert.equal(restored.textIndexes.length, 0); checks.push('backup soft-delete restore and derived index invalidation');
  await page.locator('.paper-row').first().click(); await expect(page.locator('#library-details')).toBeVisible();
  await page.getByRole('button', { name: '移出文献库', exact: true }).click(); await confirmDialog();
  await page.getByRole('button', { name: /^回收站/ }).click(); await expect(page.locator('.paper-list').getByRole('button', { name: '恢复文献', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: '打开文献', exact: true })).toHaveCount(0);
  await page.locator('.paper-list').getByRole('button', { name: '恢复文献', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).trash.length).toBe(0);
  const recovered = await page.evaluate(() => window.qidu.snapshot()); assert.equal(recovered.papers.length, 1); assert.equal(recovered.notes.length, 2); assert.equal(recovered.annotations.length, 1); checks.push('trash restore retains original notes annotations');
  const legacyPath = join(root, 'legacy.json'); const legacy = { version:1, folders:[{id:'old-topic',name:'Legacy research',color:'#aac'}], papers:[{id:'old-paper',title:'Legacy imported guide',author:'Reader',year:2024,venue:'Legacy',folder:'old-topic',status:'reading',progress:20,starred:true,local:true,filename:'old-source.pdf'}], notes:[{id:'old-note',paper:'old-paper',text:'Legacy evidence preserved',created:'2026-11-12T10:00:00+08:00',page:2}], pages:{'old-paper':2}, highlights:{'old-paper:2':['Quoted evidence']}, theme:'light',layout:'grid',lastPaper:'old-paper' };
  await writeFile(legacyPath, JSON.stringify(legacy)); await openSettings(); await dialogs([legacyPath]); await settings.getByRole('button', { name: '导入旧版 JSON', exact: true }).click();
  await confirmDialog();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).topicNotes.length).toBe(2);
  const migrated = await page.evaluate(() => window.qidu.snapshot()); assert.equal(migrated.papers.length, 1); assert.ok(migrated.topicNotes.some(note => note.text.includes('Legacy evidence preserved') && note.text.includes('Quoted evidence')));
  await expect(settings.getByRole('button', { name: '导入旧版 JSON', exact: true })).toBeEnabled(); await settings.getByRole('button', { name: '导入旧版 JSON', exact: true }).click(); await confirmDialog(); await expect(settings.getByRole('status').filter({ hasText: /重复|跳过/ })).toBeVisible(); await closeSettings();
  assert.equal((await page.evaluate(() => window.qidu.snapshot())).topicNotes.length, 2); checks.push('explicit legacy JSON migration source dedupe no fake PDF');
  await page.getByRole('button', { name: /^全部文献/ }).click();
  await page.getByRole('button', { name: '新建专题', exact: true }).click(); await page.getByLabel('专题名称', { exact: true }).fill('Independent questions'); await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Independent questions', exact: true })).toBeVisible(); await expect(page.locator('#library-details')).toBeHidden(); await expect(page.locator('.paper-row')).toHaveCount(0);
  await page.getByLabel('专题笔记标题', { exact: true }).fill('Draft question'); await page.getByRole('button', { name: /^全部文献/ }).click(); await confirmDialog(false); await expect(page.getByLabel('专题笔记标题', { exact: true })).toHaveValue('Draft question');
  await page.getByLabel('专题笔记正文', { exact: true }).fill('Independent evidence'); await page.getByRole('button', { name: '保存专题笔记', exact: true }).click(); await expect(page.getByRole('button', { name: '编辑专题笔记', exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: '编辑专题笔记', exact: true }).click(); await page.getByLabel('专题笔记正文', { exact: true }).fill('Revised evidence'); await page.getByRole('button', { name: '保存专题笔记', exact: true }).click();
  await expect(page.getByText('Revised evidence', { exact: true })).toBeVisible(); await page.getByRole('button', { name: '删除专题笔记', exact: true }).click(); await confirmDialog(); await expect(page.getByRole('button', { name: '编辑专题笔记', exact: true })).toHaveCount(0); checks.push('empty collection topic CRUD and cancelled draft switch');
  await page.getByRole('button', { name: /^全部文献/ }).click();
  const secondPdf = join(root, 'second-fixture.pdf'); await writeFile(secondPdf, fixturePdf().replaceAll('research', 'separate')); await dialogs([secondPdf]); await page.getByRole('button', { name: '导入 PDF', exact: true }).click(); await expect(page.locator('.paper-row')).toHaveCount(2);
  await expect(page.locator('#library-fulltext')).toBeHidden(); await page.getByRole('button', { name: '全文检索', exact: true }).click();
  await page.getByLabel('全文检索', { exact: true }).fill('Repeatable evidence');
  await page.getByRole('button', { name: '全文搜索', exact: true }).click(); await expect(page.getByRole('button', { name: '阅读匹配页', exact: true })).toHaveCount(0);
  await delayIPC('qidu:replaceTextIndex'); await page.getByRole('button', { name: '建立全文索引', exact: true }).click();
  await expect(page.getByLabel('全文检索', { exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '全文搜索', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '阅读匹配页', exact: true })).toHaveCount(0); await expect(page.getByRole('button', { name: '取消索引', exact: true })).toBeVisible(); await page.getByRole('button', { name: '取消索引', exact: true }).click(); await releaseIPC();
  await expect(page.getByText('索引已取消', { exact: true })).toBeVisible(); assert.equal((await page.evaluate(() => window.qidu.snapshot())).textIndexes.length, 1);
  await page.getByRole('button', { name: '建立全文索引', exact: true }).click(); await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).textIndexes.length).toBe(2); await expect(page.getByRole('button', { name: '建立全文索引', exact: true })).toBeEnabled(); checks.push('index cancellation commits current document only and supports restart');
  await delayIPC('qidu:searchFullText'); await page.getByLabel('全文检索', { exact: true }).fill('Repeatable evidence'); await page.getByRole('button', { name: '全文搜索', exact: true }).click(); await expect(page.getByText('正在检索已索引的原文…', { exact: true })).toBeVisible();
  await page.getByLabel('全文检索', { exact: true }).fill('not-found-updated'); await releaseIPC(); await page.getByRole('button', { name: '全文搜索', exact: true }).click(); await expect(page.getByRole('status').filter({ hasText: '找到 0' })).toBeVisible(); await expect(page.getByRole('button', { name: '阅读匹配页', exact: true })).toHaveCount(0); checks.push('stale fulltext response cannot overwrite changed query');
  for (const [width, height] of [[1024, 768], [800, 600]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } checks.push('1024 and 800 responsive no horizontal overflow');
  await page.getByRole('button', { name: '关闭迁移报告', exact: true }).click();
  for (const [width, height] of [[1024, 768], [800, 600]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
    if (await page.locator('#library-fulltext').isVisible()) await page.getByRole('button', { name: '关闭全文检索', exact: true }).click();
    if (await page.locator('#library-details').isVisible()) await page.getByRole('button', { name: '关闭详情', exact: true }).click();
    const listWidth = await page.locator('.library-content').evaluate(el => el.getBoundingClientRect().width);
    await page.locator('.paper-row').first().click(); await expect(page.locator('#library-details')).toBeVisible();
    assert.equal(await page.locator('.library-content').evaluate(el => el.getBoundingClientRect().width), listWidth);
    await expect.poll(() => page.locator('.detail-shell').evaluate(el => el.contains(document.activeElement))).toBe(true);
    for (let step = 0; step < 12; step++) { await page.keyboard.press('Tab'); assert.ok(await page.locator('.detail-shell').evaluate(el => el.contains(document.activeElement))); }
    await page.screenshot({ path: join(reports, 'library-details-' + width + '.png') });
    await page.keyboard.press('Escape'); await expect(page.locator('#library-details')).toBeHidden(); await expect(page.locator('.paper-row').first()).toBeFocused();
    await page.screenshot({ path: join(reports, 'library-compact-' + width + '.png') });
    await page.getByRole('button', { name: '阅读', exact: true }).first().click();
    await expect(page.locator('.reader-page')).toHaveAttribute('aria-busy', 'false');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const paperWidth = () => page.locator('.reader-page').evaluate(el => el.getBoundingClientRect().width);
    const beforePanel = await paperWidth();
    await page.getByRole('button', { name: '阅读笔记', exact: true }).click();
    await expect.poll(paperWidth).toBe(beforePanel);
    const narrowNote = page.locator('.reader-notes').getByLabel('论文笔记正文', { exact: true }); await narrowNote.fill('Narrow-screen retained draft');
    await page.getByRole('button', { name: '阅读批注', exact: true }).click(); await page.getByRole('button', { name: '阅读笔记', exact: true }).click();
    await expect(narrowNote).toHaveValue('Narrow-screen retained draft'); await page.evaluate(() => { window.confirm = () => true; });
    await page.getByRole('button', { name: '阅读笔记', exact: true }).click(); await expect(page.locator('.reader-side-panel')).toBeHidden();
    await page.getByRole('button', { name: '阅读笔记', exact: true }).click(); await expect(narrowNote).toHaveValue('Narrow-screen retained draft');
    await page.locator('.reader-notes').getByRole('button', { name: '取消编辑', exact: true }).click();
    await confirmDialog();
    await page.getByRole('button', { name: '文献目录', exact: true }).click(); await expect(page.locator('.reader-outline')).toBeVisible();
    await expect.poll(paperWidth).toBe(beforePanel);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: join(reports, 'reader-' + width + '.png') });
    await page.getByRole('button', { name: '返回文献库', exact: true }).click();
  } checks.push('1024 and 800 reader overlay keeps PDF geometry and hidden note drafts');
  assert.deepEqual(errors, []);
  await writeFile(join(reports, 'desktop-smoke.json'), JSON.stringify({ passed: true, checks, errors, isolatedData: root }, null, 2));
  console.log(JSON.stringify({ passed: true, checks, isolatedData: root }, null, 2));
} catch (error) {
  if (app) { try { const page = await app.firstWindow(); await page.screenshot({ path: join(reports, 'desktop-failure.png') }); console.error(await page.locator('body').innerText()); } catch {} }
  await writeFile(join(reports, 'desktop-smoke.json'), JSON.stringify({ passed: false, checks, errors, error: String(error.stack ?? error), isolatedData: root }, null, 2));
  console.error(error); process.exitCode = 1;
} finally { if (app) { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {}); await app.close(); } }
