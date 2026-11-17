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
const bytes = await readFile(source), hash = value => createHash('sha256').update(value).digest('hex');
const sourceHash = hash(bytes);
const root = await mkdtemp(join(tmpdir(), 'qidu-layout-interactions-'));
const profile = join(root, 'profile'), reportDir = join(workspace, 'reports', 'layout-interactions-' + Date.now());
await mkdir(reportDir, { recursive: true });
const second = join(root, 'second-paper.pdf'); await writeFile(second, Buffer.concat([bytes, Buffer.from('\n% isolated second fixture\n')]));
const env = { ...process.env, QIDU_DATA_DIR: profile }; delete env.ELECTRON_RUN_AS_NODE;
let app, page, firstId, failure; const checks = [], errors = [], nativeDialogs = [];
async function launch() {
  app = await _electron.launch({ executablePath: electronPath, args: ['.'], cwd: workspace, env, timeout: 60000 });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1440, height: 1000 });
    globalThis.fetch = async () => { throw new Error('Offline UI acceptance'); };
  });
  page = await app.firstWindow(); page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', async dialog => { nativeDialogs.push(dialog.type()); await dialog.dismiss(); });
  await page.locator('.workbench').waitFor();
}
async function close() { if (app) { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())); await app.close(); app = undefined; } }
const width = locator => locator.evaluate(element => element.getBoundingClientRect().width);
const separator = name => page.getByRole('separator', { name, exact: true });
async function drag(name, dx, release = true) {
  const handle = separator(name); await expect(handle).toHaveAttribute('aria-disabled', 'false'); await handle.hover(); const box = await handle.boundingBox(); assert.ok(box);
  const x = box.x + box.width / 2, y = box.y + Math.min(box.height / 2, 220);
  await page.mouse.move(x, y); await page.mouse.down(); await expect(handle).toHaveAttribute('data-dragging', 'true'); await page.mouse.move(x + dx, y, { steps: 12 });
  if (release) await page.mouse.up();
}
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
async function info() { if (!await page.locator('.detail-shell').isVisible()) await page.locator(`[data-paper-id="${firstId}"] .paper-select`).click(); await page.getByRole('tab', { name: '信息', exact: true }).click(); }
try {
  await launch();
  await app.evaluate(({ dialog }, paths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths }); }, [source, second]);
  await page.getByRole('button', { name: '导入 PDF', exact: true }).click();
  await expect.poll(async () => (await snapshot()).papers.length).toBe(2);
  firstId = (await snapshot()).papers.find(paper => paper.sha256 === sourceHash).id;
  await expect.poll(async () => (await snapshot()).papers.every(p => ['ready', 'partial', 'error'].includes(p.metadataStatus?.state)), { timeout: 30000 }).toBe(true);
  if (await page.getByRole('button', { name: '关闭导入报告', exact: true }).isVisible()) await page.getByRole('button', { name: '关闭导入报告', exact: true }).click();
  await drag('调整侧边栏宽度', 80);
  assert.ok(Math.abs(await width(page.locator('.navigation-shell')) - 288) < 3);
  await separator('调整侧边栏宽度').press('ArrowLeft');
  assert.ok(Math.abs(await width(page.locator('.navigation-shell')) - 264) < 3);
  await drag('调整侧边栏宽度', 50, false); await page.keyboard.press('Escape'); await page.mouse.up();
  assert.ok(Math.abs(await width(page.locator('.navigation-shell')) - 264) < 3);
  await drag('调整侧边栏宽度', -200, false); await expect(page.getByText('松开收起', { exact: true })).toBeVisible(); await page.mouse.up();
  await expect(page.getByRole('button', { name: '展开侧边栏', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '文献库', exact: true })).toBeHidden();
  await page.getByRole('button', { name: '展开侧边栏', exact: true }).click();
  assert.ok(Math.abs(await width(page.locator('.navigation-shell')) - 264) < 3);
  checks.push('Navigation mouse/keyboard resizing, Escape rollback, drag-to-collapse, explicit reopen and remembered width');

  await info(); await drag('调整论文信息宽度', -140);
  await expect.poll(async () => Math.abs(await width(page.locator('.detail-shell')) - 500)).toBeLessThan(3);
  await page.getByRole('tab', { name: '笔记', exact: true }).click();
  const draft = page.getByRole('textbox', { name: '记录你的理解', exact: true });
  await draft.fill('拖拽收起后应保留的草稿');
  await drag('调整论文信息宽度', 390);
  await expect(page.locator('.detail-shell')).toBeHidden();
  await page.getByRole('button', { name: '展开信息 ‹', exact: true }).click();
  await expect(draft).toHaveValue('拖拽收起后应保留的草稿');
  assert.ok(Math.abs(await width(page.locator('.detail-shell')) - 500) < 3, 'details width: ' + await width(page.locator('.detail-shell')));
  await page.getByRole('button', { name: '关闭详情', exact: true }).click();
  await page.getByRole('button', { name: /^我的收藏/ }).click();
  const discard = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
  await expect(discard).toBeVisible(); await expect(discard.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await page.keyboard.press('Escape'); await expect(discard).toBeHidden();
  await page.getByRole('button', { name: '展开信息 ‹', exact: true }).click(); await expect(draft).toHaveValue('拖拽收起后应保留的草稿');
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect.poll(async () => (await snapshot()).notes.length).toBe(1);
  await page.getByRole('tab', { name: '信息', exact: true }).click();
  await page.screenshot({ path: join(reportDir, 'resizable-library-1440.png') });
  checks.push('Information panel resize/collapse preserves draft and width; switching context still asks; Escape restores focus');

  await page.getByRole('button', { name: '关闭详情', exact: true }).click();
  await page.locator(`[data-paper-id="${firstId}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移入回收站', exact: true }).click();
  const trash = page.getByRole('dialog', { name: '移入回收站？', exact: true });
  await expect(trash).toBeVisible(); await trash.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal((await snapshot()).papers.length, 2);
  await page.locator(`[data-paper-id="${firstId}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移入回收站', exact: true }).click();
  await trash.getByRole('button', { name: '移入回收站', exact: true }).click();
  await expect.poll(async () => (await snapshot()).trash.length).toBe(1);
  await page.getByRole('button', { name: /^回收站/ }).click();
  const clearTrigger = page.getByRole('button', { name: '清空回收站', exact: true }); await clearTrigger.click();
  const clear = page.getByRole('dialog', { name: '清空回收站？', exact: true });
  await expect(clear.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await clear.evaluate(element => element.contains(document.activeElement)), true);
  await page.screenshot({ path: join(reportDir, 'clear-trash-dialog.png') });
  await page.keyboard.press('Escape'); await expect(clearTrigger).toBeFocused();
  assert.equal((await snapshot()).trash.length, 1);
  await clearTrigger.click(); await page.mouse.click(5, 5); await expect(clear).toBeHidden();
  assert.equal((await snapshot()).trash.length, 1);
  await page.getByRole('button', { name: '恢复文献', exact: true }).click();
  await expect.poll(async () => (await snapshot()).trash.length).toBe(0);
  await page.getByRole('button', { name: /^全部文献/ }).click();
  checks.push('App-styled destructive confirmations: initial cancel focus, focus trap, Escape/backdrop cancellation, explicit mutation only');

  await info(); await page.getByRole('button', { name: '打开文献', exact: true }).click();
  await expect(page.getByRole('region', { name: 'PDF 第 1 页', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 30000 });
  await page.getByRole('button', { name: '文献目录', exact: true }).click();
  await drag('调整阅读目录宽度', 70); assert.ok(await width(page.locator('.reader-outline-shell')) >= 300);
  await drag('调整阅读目录宽度', -230); await expect(page.locator('.reader-outline-shell')).toHaveCount(0);
  await page.getByRole('button', { name: '阅读笔记', exact: true }).first().click();
  await expect(page.locator('.reader-notes-shell')).toBeVisible();
  await drag('调整阅读面板宽度', -100); assert.ok(await width(page.locator('.reader-notes-shell')) >= 430);
  const readerText = page.locator('.reader-note-editor textarea'); await readerText.fill('阅读面板草稿');
  await drag('调整阅读面板宽度', 330); await expect(page.locator('.reader-notes-shell')).toBeHidden();
  await page.getByRole('button', { name: '阅读笔记', exact: true }).first().click(); await expect(readerText).toHaveValue('阅读面板草稿');
  await readerText.fill(''); await page.getByRole('button', { name: '返回文献库', exact: true }).click();
  checks.push('Real PDF reader directory and notes resize/collapse; notes draft survives hiding and reopening');

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 800, height: 768 }));
  await info(); await expect(separator('调整论文信息宽度')).toBeVisible();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  await page.screenshot({ path: join(reportDir, 'information-800.png') });
  await separator('调整论文信息宽度').press('Enter'); await expect(page.locator('.detail-shell')).toBeHidden();
  await page.getByRole('button', { name: '收起侧边栏', exact: true }).click();
  await close(); await launch();
  await expect(page.getByRole('button', { name: '展开侧边栏', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '展开侧边栏', exact: true }).click();
  assert.ok(Math.abs(await width(page.locator('.navigation-shell')) - 264) < 3);
  assert.equal(hash(await readFile(source)), sourceHash);
  assert.equal(hash(await readFile(join(profile, 'library', 'objects', sourceHash + '.pdf'))), sourceHash);
  assert.deepEqual(errors, []); assert.deepEqual(nativeDialogs, []);
  checks.push('800px overlay remains within viewport; keyboard collapse, persisted navigation state after full restart, unchanged PDFs; no native confirm dialogs');
} catch (error) { failure = error.stack ?? String(error); if (page) await page.screenshot({ path: join(reportDir, 'failure.png') }).catch(() => {}); }
finally {
  await close();
  const report = { passed: !failure, checks, errors, nativeDialogs, failure, reportDir };
  await writeFile(join(reportDir, 'acceptance.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
  const actual = await realpath(root), child = relative(await realpath(tmpdir()), actual);
  assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && actual.includes('qidu-layout-interactions-'));
  await rm(actual, { recursive: true, force: true });
}
if (failure) process.exitCode = 1;
