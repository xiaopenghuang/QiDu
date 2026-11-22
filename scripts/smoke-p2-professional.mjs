import { _electron as electron, expect as baseExpect } from '@playwright/test';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireNativeSlot, alive, annotationAnchor, assertNormalizedAnnotations, delay, errorInfo, fixturePdf, jsonFile, makeIsolation, removeIsolation, sha256, visibleSlotEvidence, writeBootstrap } from './p2-smoke-helpers.mjs';

// Prepare ONLY: node --check scripts/p2-smoke-helpers.mjs && node --check scripts/smoke-p2-professional.mjs
// No flags: prepared passed:false report, no Electron/profile/slot/build/network.
// Parent executes only after final production BUILDREADY and exclusive native authorization:
// node scripts/smoke-p2-professional.mjs --buildready --exclusive-slot
// This script does NOT build, start a GUI server, run other smokes/tests, or use a real library.
const flags = new Set(process.argv.slice(2));
const expect = baseExpect.configure({ timeout: 25000 });
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid + '-' + randomUUID().slice(0, 8);
const reportDir = join(cwd, 'reports', 'p2-professional-' + runId);
const reportPath = join(reportDir, 'acceptance.json');
const planned = [
  'isolated-native-production-pdf-preload-ipc',
  'real-mouse-and-range-seeded-native-shift-cross-page-batches',
  'annotation-edit-immutable-anchor-filters-and-checked-conflicts',
  'real-file-gate-save-failure-draft-and-native-tab-exit-guard',
  'ten-percent-complete-visible-slots-canvas-text-budgets-and-gesture-envelope',
  'native-keyboard-detail-tabs-rename-failure-mixed-selection-web-tab-focus',
  'offline-csl-three-styles-order-warnings-txt-cancel-and-stale-preview',
  'provider-main-transport-network-fresh-offline-restart-stale-and-restore-reset',
  'closed-sqlite-restart-and-source-managed-pdf-immutability',
];
const report = {
  schemaVersion: 1, runId, startedAt: new Date().toISOString(), status: 'prepared', passed: false,
  planned, checks: [], evidence: {}, screenshots: [], fixtures: [], launches: [],
  errors: [], pageErrors: [], consoleErrors: [], expectedErrors: [], cleanup: {}, notRun: [...planned],
  isolatedroot: null,
  methodology: {
    native: 'Production Electron main bundle, isolated SQLite, sandboxed production preload/validated IPC, actual PDF.js worker/canvas/TextLayer, native mouse and keyboard.',
    isolation: 'Fresh OS-temp owner-verified QIDU_DATA_DIR and Chromium profile; generated PDFs only; owner-token atomic desktop slot, no stale/external slot removal.',
    injections: [
      'Native chooser paths/cancellation and native message-box responses for generated fixtures/exports/backup/restore; initial import calls real preload importPdfs({online:false}) then reloads production UI, avoiding automatic background metadata traffic.',
      'Bounded deterministic MAIN global.fetch before production MetadataProviders constructor captures transport; genuine Response JSON, no real website claim.',
      'Real DOM Range on production TextLayer seeds ONLY Shift/gesture cases, then real native Shift key events; mouse case is unseeded.',
      'Production exportLibrary via preload/IPC held at injected main chooser Promise creates real FileOperationGate failure while reader UI stays interactive. Classified componentIPC fault injection, not an all-UI export workflow.',
      'Concurrent annotation/paper mutations use real preload/IPC, not response replacement. Stale cache timestamps changed only in stopped isolated provider SQLite, preserving five-minute TTL relation.',
      'Synthetic cancelable beforeunload event observes production exit guard without navigating; window.confirm is temporarily counted and returns false only during that probe, restored in finally (no real exit). Synthetic drag/drop only probes production modal lock; no file import replacement.',
      'Tiny dimensions warm up through real page-input/Enter navigation and actual PDF.js getPage/render readiness; all fixture math comparisons occur after measured-size warmup, not an initial unknown-size claim.',
      'Gesture scroll holds native Shift keydown, but dispatches trusted Chromium CDP mouseWheel with modifiers:0 to control vertical scrolling instead of Chromium Shift-wheel horizontal default. This is controlled native input, not ordinary physical Shift+wheel; no DOM wheel dispatch or scrollTop/geometry replacement.',
      'Releasable deterministic MAIN DOI fetch Promise tests production query lock; native save chooser tests Escape/busy lock, real updatePaper rejection by FileOperationGate, then cancellation preserving exact preview. No after-chooser metadata mutation/revalidation claim: production gate forbids that concurrent IPC mutation.',
    ],
    prohibitions: 'No PDF worker/drawing/TextLayer/IPC replacements, renderer Node access, GUI server, real user profile/library, external site browsing, build, full suite or existing smoke replay.',
    authorization: 'Both flags encode parent FINAL BUILDREADY/exclusive-slot authorization; flags alone do not grant it.',
  },
};
let slot; let isolation; let bootstrap; let app; let page; let launchRecord; let papers; let fixtures; let workflowComplete = false;
let expectedSaved; let backupPath; let exportGate = false;
const persist = () => jsonFile(reportPath, report);
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const panel = id => page.locator('[data-reader-panel][data-paper-id="' + id + '"]');
const row = id => page.locator('.paper-row[data-paper-id="' + id + '"]');
const selectionForm = id => panel(id).locator('.reader-selection:not([data-annotation-editor])');
const editor = id => panel(id).locator('[data-annotation-editor]');
const pageSlot = (id, n) => panel(id).locator('[data-pdf-page][data-page-number="' + n + '"]');
const query = { doi: '10.1234/qidu-p2-isolated-cache' };
const providerOptions = { provider: 'crossref', online: false };
const transport = () => app.evaluate(() => globalThis.__p2Transport);
const screenshot = async name => { const path = join(reportDir, name + '.png'); await page.screenshot({ path }); report.screenshots.push({ name, path }); };
async function check(name, action) {
  const startedAt = new Date().toISOString();
  try { const evidence = await action(); report.checks.push({ name, status: 'passed', startedAt, finishedAt: new Date().toISOString() }); if (evidence !== undefined) report.evidence[name] = evidence; }
  catch (error) { report.checks.push({ name, status: 'failed', startedAt, finishedAt: new Date().toISOString(), error: errorInfo(error) }); throw error; }
  finally { report.notRun = planned.filter(item => !report.checks.some(entry => entry.name === item)); await persist(); }
}
async function resize(width, height) { await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height }); await expect.poll(() => page.evaluate(() => ({ width: innerWidth, height: innerHeight }))).toEqual({ width, height }); }
async function launch() {
  const env = { ...process.env, QIDU_DATA_DIR: isolation.dataDir }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: electronPath, args: [bootstrap, '--user-data-dir=' + isolation.chromiumDir], cwd, env, timeout: 60000 });
  const child = app.process(); launchRecord = { pid: child.pid, startedAt: new Date().toISOString(), observedPids: [], exited: false }; report.launches.push(launchRecord);
  const launchRecordForChild = launchRecord;
  child.once('exit', (code, signal) => { launchRecordForChild.exited = true; launchRecordForChild.exitCode = code; launchRecordForChild.signal = signal; });
  page = await app.firstWindow();
  page.on('pageerror', error => report.pageErrors.push(errorInfo(error)));
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => typeof window.qidu?.snapshot)).toBe('function');
  const native = await app.evaluate(({ app, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]; const p = win.webContents.getLastWebPreferences();
    return { userData: app.getPath('userData'), windows: BrowserWindow.getAllWindows().length,
      preferences: { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, webSecurity: p.webSecurity }, versions: process.versions,
      pids: app.getAppMetrics().map(item => item.pid), mainTransportPresent: !!globalThis.__p2Transport };
  });
  launchRecord.observedPids = native.pids;
  assert.equal(resolve(native.userData), resolve(isolation.dataDir)); assert.equal(native.windows, 1); assert.equal(native.mainTransportPresent, true);
  assert.deepEqual(native.preferences, { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true });
  assert.deepEqual(await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process })), { require: 'undefined', process: 'undefined' });
  await resize(1200, 1000); await persist(); return native;
}
async function stopApp(reason) {
  if (!app) return;
  const closing = app; const record = launchRecord;
  let timer;
  try {
    const cleanup = async () => {
      await releaseExportGate(); await releaseAllMainGates();
      try { const observations = await closing.evaluate(({ app }) => ({ pids: app.getAppMetrics().map(item => item.pid), transport: globalThis.__p2Transport })); record.observedPids = [...new Set([...record.observedPids, ...observations.pids])]; record.transport = observations.transport; }
      catch (error) { record.collectionError = errorInfo(error); }
      await closing.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(win => win.destroy()));
      await closing.close();
    };
    await Promise.race([cleanup(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('P2 native cleanup exceeded 15 seconds')), 15000); })]);
  } catch (error) { record.closeError = errorInfo(error); closing.process().kill(); }
  finally { clearTimeout(timer); app = undefined; page = undefined; }
  for (let n = 0; n < 80 && record.observedPids.some(alive); n++) await delay(100);
  record.aliveAfterClose = record.observedPids.filter(alive); record.closeReason = reason; record.closedAt = new Date().toISOString();
  assert.deepEqual(record.aliveAfterClose, [], 'All owned native child processes must exit'); assert.equal(record.exited, true);
  await persist();
}
async function dialogs({ open = [], save = null, message = 0 } = {}) {
  await app.evaluate(({ dialog }, values) => {
    if (!globalThis.__p2OriginalDialogs) globalThis.__p2OriginalDialogs = { open: dialog.showOpenDialog, save: dialog.showSaveDialog, message: dialog.showMessageBox };
    dialog.showOpenDialog = async () => ({ canceled: values.open.length === 0, filePaths: values.open });
    dialog.showSaveDialog = async () => ({ canceled: !values.save, filePath: values.save ?? undefined });
    dialog.showMessageBox = async () => ({ response: values.message, checkboxChecked: false });
  }, { open, save, message });
}
async function holdExportGate() {
  await app.evaluate(({ dialog }) => {
    if (!globalThis.__p2OriginalDialogs) globalThis.__p2OriginalDialogs = { open: dialog.showOpenDialog, save: dialog.showSaveDialog, message: dialog.showMessageBox };
    globalThis.__p2ChooserEntered = false;
    dialog.showSaveDialog = async () => { globalThis.__p2ChooserEntered = true; return new Promise(done => { globalThis.__p2ReleaseChooser = done; }); };
  });
  exportGate = true;
  await page.evaluate(() => { window.__p2GatePromise = window.qidu.exportLibrary('markdown').then(value => ({ value }), error => ({ error: String(error) })); });
  await expect.poll(() => app.evaluate(() => globalThis.__p2ChooserEntered)).toBe(true);
}
async function releaseExportGate() {
  if (!exportGate || !app) return;
  await app.evaluate(({ dialog }) => { globalThis.__p2ReleaseChooser?.({ canceled: true }); globalThis.__p2ReleaseChooser = null; dialog.showSaveDialog = globalThis.__p2OriginalDialogs.save; });
  if (page && !page.isClosed()) { const result = await page.evaluate(() => window.__p2GatePromise); assert.deepEqual(result, { value: false }); }
  exportGate = false;
}
let libraryReaderOriginId = null;
async function openReader(id) { await row(id).getByRole('button', { name: '阅读', exact: true }).click(); await expect(panel(id)).toBeVisible(); await expect(panel(id).getByLabel('阅读模式', { exact: true })).toHaveValue('continuous'); libraryReaderOriginId = id; }
async function jump(id, n) { const input = panel(id).getByRole('spinbutton', { name: '页码，输入后按回车跳转', exact: true }); await input.fill(String(n)); await input.press('Enter'); }
async function textReady(id, n, canvas = true) {
  await expect(pageSlot(id, n).locator('[data-annotation-page="' + n + '"]')).toHaveAttribute('data-annotation-text-state', 'ready');
  await expect.poll(() => pageSlot(id, n).locator('.reader-text-host .textLayer span').count()).toBeGreaterThan(0);
  if (canvas) await expect(pageSlot(id, n).locator('[data-annotation-page="' + n + '"]')).toHaveAttribute('data-pdf-canvas-state', 'ready');
  if (canvas) await expect.poll(() => pageSlot(id, n).evaluate((slot, requireInk) => { const c = slot.querySelector('canvas'); if (!c || !c.width || !c.height || slot.getAttribute('aria-busy') === 'true') return false; if (!requireInk) return true; const ctx = c.getContext('2d'); const pixels = ctx.getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 245 || pixels[i + 1] < 245 || pixels[i + 2] < 245) return true; return false; }, canvas !== 'ready-only')).toBe(true);
}
async function seedRange(id, first, last) {
  return panel(id).evaluate((element, pages) => {
    const firstSpans = [...element.querySelectorAll('[data-annotation-page="' + pages.first + '"] .textLayer span')];
    const lastSpans = [...element.querySelectorAll('[data-annotation-page="' + pages.last + '"] .textLayer span')];
    const start = firstSpans.at(-1)?.firstChild; const end = lastSpans[0]?.firstChild;
    if (!start || !end || start.nodeType !== Node.TEXT_NODE || end.nodeType !== Node.TEXT_NODE) throw new Error('Real production TextLayer range endpoints missing');
    const range = document.createRange(); range.setStart(start, Math.min(2, start.textContent.length)); range.setEnd(end, Math.min(24, end.textContent.length));
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    return { first: pages.first, last: pages.last, text: selection.toString(), seededWithRealRange: true };
  }, { first, last });
}
async function minimumZoom(id) {
  const select = panel(id).getByLabel('缩放模式', { exact: true }); await select.selectOption('0.5');
  await expect(select.locator('option:checked')).toHaveText('50%'); await expect.poll(() => panel(id).locator('.reader-footer').evaluate(element => Number(element.lastElementChild.textContent.replace('%', '')))).toBe(50);
  for (let n = 0; n < 20; n++) {
    const smaller = panel(id).getByRole('button', { name: '缩小', exact: true }); if (!await smaller.isEnabled()) break;
    const previous = await select.locator('option:checked').innerText(); await smaller.click(); await expect(select.locator('option:checked')).not.toHaveText(previous);
    const percent = Number((await select.locator('option:checked').innerText()).replace('%', ''));
    await expect.poll(() => panel(id).locator('.reader-footer').evaluate(element => Number(element.lastElementChild.textContent.replace('%', '')))).toBe(percent);
  }
  await expect(select.locator('option:checked')).toHaveText('10%');
}
async function openAnnotationsPanel(id) {
  const toggle = panel(id).getByRole('button', { name: '阅读批注', exact: true });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
}
async function mouseCrossPage(id) {
  await panel(id).getByLabel('缩放模式', { exact: true }).selectOption('0.5'); await jump(id, 1);
  await textReady(id, 1); await textReady(id, 2);
  const points = await panel(id).evaluate(element => {
    const pick = (n, suffix) => [...element.querySelectorAll('[data-annotation-page="' + n + '"] .textLayer span')].find(span => span.textContent.includes(suffix));
    const a = pick(1, 'END selectable'); const b = pick(2, 'START selectable');
    if (!a || !b) throw new Error('Generated fixture selection lines unavailable');
    const r = a.getBoundingClientRect(); const s = b.getBoundingClientRect();
    return { start: { x: r.left + r.width * 0.2, y: r.top + r.height / 2 }, end: { x: s.left + s.width * 0.6, y: s.top + s.height / 2 }, viewport: element.querySelector('.reader-viewport').getBoundingClientRect().toJSON() };
  });
  for (const point of [points.start, points.end]) assert.ok(point.y > points.viewport.top && point.y < points.viewport.bottom, 'Native drag endpoints must be in viewport');
  await page.mouse.move(points.start.x, points.start.y); await page.mouse.down();
  try { await page.mouse.move(points.end.x, points.end.y, { steps: 35 }); } finally { await page.mouse.up(); }
  await openAnnotationsPanel(id);
  await expect(selectionForm(id).getByRole('heading', { name: '第 1–2 页（2 页）的选区', exact: true })).toBeVisible();
  return { ...points, nativeText: await page.evaluate(() => window.getSelection()?.toString()), seededWithRealRange: false };
}
async function cancelSelection(id) { await selectionForm(id).getByRole('button', { name: '取消', exact: true }).click(); const confirm = page.locator('.qidu-confirm'); if (await confirm.isVisible()) await confirm.getByRole('button', { name: '放弃修改', exact: true }).click(); await expect(selectionForm(id)).toHaveCount(0); }
async function keyboardActivate(target) { await target.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab'); await expect(target).toBeFocused(); await page.keyboard.press('Enter'); }
async function backToLibrary(id) {
  await keyboardActivate(panel(id).getByRole('button', { name: '返回文献库', exact: true })); await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
  // Tab reactivation does not change the library origin; return to the last library-open trigger, not necessarily the current reader tab.
  const originId = libraryReaderOriginId ?? id;
  await expect.poll(() => page.evaluate(paperId => { const active = document.activeElement; return active?.matches('.paper-list') || !!active?.closest('.paper-row[data-paper-id="' + paperId + '"]'); }, originId)).toBe(true);
  (report.evidence.libraryReturnHandoffs ??= []).push({ activeReaderPaperId: id, libraryOriginPaperId: originId, actual: await page.evaluate(() => ({ tag: document.activeElement?.tagName, className: document.activeElement?.className, rowPaperId: document.activeElement?.closest('.paper-row')?.dataset.paperId ?? null })) });
}
async function rejectIPC(action, label) { const outcome = await action(); assert.equal(outcome.ok, false, label); assert.ok(outcome.message); report.expectedErrors.push({ label, message: outcome.message }); return outcome; }
async function probeExitGuard() {
  const result = await page.evaluate(() => {
    const original = window.confirm; let confirms = 0;
    try { window.confirm = () => { confirms++; return false; }; const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return { blocked: event.defaultPrevented, confirms }; }
    finally { window.confirm = original; }
  });
  return result;
}
async function detailPaper(id) {
  await row(id).focus(); await page.keyboard.press('Enter'); await expect(page.locator('#library-details')).toBeVisible();
  await page.locator('#library-detail-tab-metadata').click();
}
async function openCorrection() { const detail = page.locator('details.metadata-correction'); if (!await detail.evaluate(e => e.open)) await detail.locator('summary').first().click(); }
async function openManual() { await openCorrection(); const manual = page.locator('details.metadata-manual'); if (!await manual.evaluate(e => e.open)) await manual.locator('summary').first().click(); }
async function dirtyDiscardCases(ids) {
  const evidence = [];
  for (const kind of ['manual', 'correction', 'provider-query']) {
    await detailPaper(ids[0]); await openCorrection();
    if (kind === 'manual') { await openManual(); await page.getByLabel('正式题名', { exact: true }).fill('Uncommitted manual draft'); }
    if (kind === 'correction') await page.getByLabel('文献引用', { exact: true }).fill('Uncommitted citation correction draft');
    if (kind === 'provider-query') await page.getByLabel('查询 DOI', { exact: true }).fill('10.1234/qidu-dirty-query');
    await row(ids[1]).focus(); await page.keyboard.press('Enter'); const confirm = page.locator('dialog.qidu-confirm'); await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: '放弃修改', exact: true }).click(); await expect(confirm).not.toBeVisible();
    await expect(row(ids[1])).toHaveClass(/selected/); const afterDiscard = await probeExitGuard(); assert.deepEqual(afterDiscard, { blocked: false, confirms: 0 });
    await row(ids[0]).focus(); await page.keyboard.press('Enter'); await expect(row(ids[0])).toHaveClass(/selected/); await expect(confirm).not.toBeVisible();
    evidence.push({ kind, afterDiscard, noSecondConfirm: true });
  }
  await openCorrection(); const query = page.getByLabel('查询 DOI', { exact: true }); const original = await query.inputValue();
  await query.fill('10.1234/qidu-query-revert'); await query.fill(original); assert.deepEqual(await probeExitGuard(), { blocked: false, confirms: 0 });
  return evidence;
}
async function providerUIWorkflow(id, query) {
  await detailPaper(id); await openManual();
  const before = await snapshot(); const paper = before.papers.find(item => item.id === id);
  await page.getByLabel('正式题名', { exact: true }).fill('Temporary manual draft during provider query');
  const correction = page.getByRole('region', { name: '通过引用修正', exact: true });
  await correction.getByLabel('文献引用', { exact: true }).fill('Temporary native correction title'); await correction.getByRole('button', { name: '识别引用', exact: true }).click();
  const provider = page.getByRole('region', { name: '元数据提供器与离线缓存', exact: true });
  await provider.getByLabel(/^元数据提供器/).selectOption('crossref'); await provider.getByLabel('查询 DOI', { exact: true }).fill(query.doi); await provider.getByRole('checkbox', { name: '允许本次查询联网', exact: true }).check();
  await app.evaluate(() => { globalThis.__p2FetchHold = true; globalThis.__p2FetchEntered = false; });
  try {
    await provider.getByRole('button', { name: '跳过缓存重新联网查询', exact: true }).click(); await expect.poll(() => app.evaluate(() => globalThis.__p2FetchEntered)).toBe(true);
    await expect(page.getByRole('button', { name: '保存论文信息', exact: true })).toBeDisabled(); await expect(correction.getByRole('button', { name: '保存并更新', exact: true })).toBeDisabled();
    await expect(provider.getByLabel('查询 DOI', { exact: true })).toBeDisabled(); assert.deepEqual((await snapshot()).papers, before.papers);
  } finally { await app.evaluate(() => { globalThis.__p2FetchHold = false; globalThis.__p2FetchRelease?.(); globalThis.__p2FetchRelease = null; }); }
  await expect(provider).toContainText('本次联网结果');
  await provider.getByRole('button', { name: '关闭书目候选', exact: true }).click(); await expect(provider.getByRole('button', { name: '联网查询（优先有效缓存）', exact: true })).toBeFocused();
  await provider.getByRole('checkbox', { name: '允许本次查询联网', exact: true }).uncheck(); await provider.getByRole('button', { name: '读取本地缓存', exact: true }).click(); await expect(provider).toContainText('有效本地缓存');
  const acknowledge = provider.getByRole('checkbox', { name: '我已核对警告和来源时间，仍将候选填入草稿', exact: true }); if (await acknowledge.count()) await acknowledge.check();
  const adopt = provider.getByRole('button', { name: '采用此信息', exact: true }); await adopt.focus(); await page.keyboard.press('Enter');
  const formalTitle = page.getByLabel('正式题名', { exact: true }); await expect(formalTitle).toHaveValue('Deterministic isolated provider fixture'); await expect(formalTitle).toBeFocused();
  assert.deepEqual((await snapshot()).papers, before.papers, 'Adoption is draft-only'); const save = page.getByRole('button', { name: '保存论文信息', exact: true }); await save.focus(); await page.keyboard.press('Enter');
  await expect.poll(async () => (await snapshot()).papers.find(item => item.id === id).bibliographicTitle).toBe('Deterministic isolated provider fixture');
  await expect.poll(() => save.isEnabled()).toBe(false); const saved = (await snapshot()).papers.find(item => item.id === id); assert.equal(saved.doi, query.doi);
  return { queryLockDisablesBothSaves: true, adoptionWasDraftOnly: true, closeFocus: 'query button', adoptionFocus: 'formal title textarea', originalPaper: paper, explicitlySaved: saved };
}
async function chooserHold() {
  await app.evaluate(({ dialog }) => {
    if (!globalThis.__p2OriginalDialogs) globalThis.__p2OriginalDialogs = { open: dialog.showOpenDialog, save: dialog.showSaveDialog, message: dialog.showMessageBox };
    globalThis.__p2ChooserEntered = false;
    dialog.showSaveDialog = async () => { globalThis.__p2ChooserEntered = true; return new Promise(done => { globalThis.__p2ReleaseChooser = done; }); };
  });
}
async function releaseChooser(result = { canceled: true }) { if (!app) return; await app.evaluate(({ dialog }, value) => { globalThis.__p2ReleaseChooser?.(value); globalThis.__p2ReleaseChooser = null; if (globalThis.__p2OriginalDialogs) dialog.showSaveDialog = globalThis.__p2OriginalDialogs.save; }, result); }
async function releaseAllMainGates() {
  if (!app) return;
  await app.evaluate(({ dialog }) => { globalThis.__p2FetchHold = false; globalThis.__p2FetchRelease?.(); globalThis.__p2FetchRelease = null; globalThis.__p2ReleaseChooser?.({ canceled: true }); globalThis.__p2ReleaseChooser = null; if (globalThis.__p2OriginalDialogs) { dialog.showOpenDialog = globalThis.__p2OriginalDialogs.open; dialog.showSaveDialog = globalThis.__p2OriginalDialogs.save; dialog.showMessageBox = globalThis.__p2OriginalDialogs.message; } });
}
async function citationModalChecks(dialog) {
  const before = (await snapshot()).papers;
  for (let n = 0; n < 14; n++) { await page.keyboard.press(n % 3 === 0 ? 'Shift+Tab' : 'Tab'); assert.equal(await dialog.evaluate(e => e.contains(document.activeElement)), true, 'Native Tab must stay in CSL modal'); }
  const disabled = await page.getByRole('button', { name: '导入 PDF', exact: true }).isDisabled(); assert.equal(disabled, true);
  const drop = await page.evaluate(id => { const row = document.querySelector('.paper-row[data-paper-id="' + id + '"]'); const topic = document.querySelector('[data-import-collection]'); const transfer = new DataTransfer(); transfer.setData('application/x-qidu-paper-ids', JSON.stringify([id])); row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer })); if (topic) topic.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer })); return { rowDraggable: row.draggable, topicProbed: !!topic }; }, before[0].id);
  assert.equal(drop.rowDraggable, false); assert.deepEqual((await snapshot()).papers, before);
  return { nativeTabTrap: true, disabledImport: disabled, drop, noBackgroundMutation: true };
}
async function hashEvidence() {
  const hashes = [];
  for (const fixture of fixtures) { const paper = (await snapshot()).papers.find(item => item.sha256 === fixture.sha256); assert.ok(paper); const sourceHash = sha256(await readFile(fixture.path)); const managedHash = sha256(await readFile(join(isolation.dataDir, 'library', 'objects', paper.sha256 + '.pdf'))); assert.equal(sourceHash, fixture.sha256); assert.equal(managedHash, fixture.sha256); hashes.push({ paperId: paper.id, source: fixture.path, sourceHash, managedHash, originalHash: fixture.sha256 }); }
  return hashes;
}
async function closedLibrarySQLite() {
  assert.equal(app, undefined, 'SQLite evidence is read only after Electron closed');
  const { DatabaseSync } = await import('node:sqlite'); const path = join(isolation.dataDir, 'library', 'library.sqlite');
  const db = new DatabaseSync(path, { readOnly: true });
  try { return { path, papers: db.prepare('SELECT payload FROM papers').all().map(row => JSON.parse(row.payload)), notes: db.prepare('SELECT payload FROM notes').all().map(row => JSON.parse(row.payload)), annotations: db.prepare('SELECT payload FROM annotations').all().map(row => JSON.parse(row.payload)) }; }
  finally { db.close(); }
}

await mkdir(reportDir, { recursive: true });
if (!flags.has('--buildready') || !flags.has('--exclusive-slot')) {
  report.preparation = { reason: 'Not run: requires parent FINAL BUILDREADY and exclusive native authorization.', requiredCommand: 'node scripts/smoke-p2-professional.mjs --buildready --exclusive-slot', dependencies: ['Node >=22.13.0 with node:sqlite', 'installed Electron and @playwright/test', 'final production dist/main/index.cjs + preload + renderer/PDF assets', 'Windows desktop/native slot available'], existingSmokesReplayed: false };
  await persist(); console.log(JSON.stringify({ status: report.status, passed: false, reportPath, notRun: report.notRun }, null, 2));
} else {
  try {
    await access(join(cwd, 'dist', 'main', 'index.cjs'));
    slot = await acquireNativeSlot(runId); report.cleanup.nativeSlot = { path: slot.path, owner: slot.owner, acquired: true };
    isolation = await makeIsolation(runId); report.isolatedroot = isolation.root;
    fixtures = [];
    for (const [label, count, tiny] of [['ALPHA', 80, false], ['BETA', 8, false], ['TINY', 280, true]]) {
      const fixture = fixturePdf(label, count, tiny); const path = join(isolation.sourceDir, label.toLowerCase() + '.pdf'); await writeFile(path, fixture.bytes); fixtures.push({ ...fixture, label, path });
      report.fixtures.push({ label, path, sha256: fixture.sha256, pages: count, tiny, sizes: fixture.sizes, nativePdfHighlightColors: fixture.nativePdfHighlightColors });
    }
    bootstrap = await writeBootstrap(isolation.root, join(cwd, 'dist', 'main', 'index.cjs'));
    await check(planned[0], async () => {
      const native = await launch();
      await dialogs({ open: fixtures.map(item => item.path) });
      await page.evaluate(() => window.qidu.importPdfs({ online: false })); await page.reload();
      await expect.poll(async () => (await snapshot()).papers.length, { timeout: 60000 }).toBe(3);
      await expect.poll(async () => (await snapshot()).papers.every(item => !['queued', 'processing'].includes(item.metadataStatus?.state)), { timeout: 60000 }).toBe(true);
      const imported = await snapshot(); papers = fixtures.map(fixture => imported.papers.find(item => item.sha256 === fixture.sha256));
      assert.ok(papers.every(Boolean)); papers.forEach((paper, index) => { assert.equal(paper.pageCount, fixtures[index].pages); });
      await openReader(papers[0].id); await textReady(papers[0].id, 1);
      await panel(papers[0].id).getByRole('button', { name: '文献目录', exact: true }).click();
      await expect(panel(papers[0].id).getByRole('button', { name: 'Chapter two page 2', exact: true })).toBeVisible();
      await panel(papers[0].id).getByRole('button', { name: '关闭文献目录', exact: true }).click();
      await screenshot('native-production-pdf'); return { native, papers: papers.map(item => ({ id: item.id, sha256: item.sha256, pageCount: item.pageCount })), transport: await transport() };
    });
    await check(planned[1], async () => {
      const id = papers[0].id; const initialIds = (await snapshot()).annotations.map(item => item.id);
      const mouse = await mouseCrossPage(id);
      await selectionForm(id).getByLabel('标注颜色', { exact: true }).selectOption('blue'); await selectionForm(id).getByLabel('评论', { exact: true }).fill('Native mouse cross-page persisted comment.');
      await selectionForm(id).getByRole('button', { name: '保存评论', exact: true }).click(); await expect(selectionForm(id)).toHaveCount(0);
      const mouseBatch = (await snapshot()).annotations.filter(item => !initialIds.includes(item.id)); assert.deepEqual(mouseBatch.map(item => item.page).sort(), [1, 2]); assertNormalizedAnnotations(mouseBatch, papers[0]);
      assert.ok(mouseBatch.every(item => item.kind === 'comment' && item.color === 'blue' && item.comment === 'Native mouse cross-page persisted comment.'));
      await jump(id, 1); await textReady(id, 1); await textReady(id, 2); await panel(id).locator('.reader-viewport').focus();
      const shiftSeed = await seedRange(id, 1, 2); await page.keyboard.down('Shift'); try { await page.keyboard.press('ArrowRight'); } finally { await page.keyboard.up('Shift'); }
      await openAnnotationsPanel(id);
      await expect(selectionForm(id).getByRole('heading', { name: '第 1–2 页（2 页）的选区', exact: true })).toBeVisible();
      await selectionForm(id).getByLabel('标注颜色', { exact: true }).selectOption('pink'); await selectionForm(id).getByRole('button', { name: '保存高亮', exact: true }).click(); await expect(selectionForm(id)).toHaveCount(0);
      const shiftBatch = (await snapshot()).annotations.filter(item => !initialIds.includes(item.id) && !mouseBatch.some(saved => saved.id === item.id));
      assert.deepEqual(shiftBatch.map(item => item.page).sort(), [1, 2]); assertNormalizedAnnotations(shiftBatch, papers[0]); assert.ok(shiftBatch.every(item => item.kind === 'highlight' && item.color === 'pink'));
      await screenshot('cross-page-batch'); return { mouse, shiftSeed, mouseBatch, shiftBatch };
    });
    await check(planned[2], async () => {
      const id = papers[0].id; const original = (await snapshot()).annotations.find(item => item.paperId === id && item.page === 1 && item.kind === 'comment'); const anchor = annotationAnchor(original);
      await keyboardActivate(panel(id).locator('[data-annotation-list-id="' + original.id + '"]').getByRole('button', { name: /^编辑第 1 页批注/ }));
      await expect(editor(id).getByLabel('评论内容', { exact: true })).toBeFocused();
      await backToLibrary(id); await openReader(papers[1].id);
      const retainedTab = page.locator('[data-reader-tab][data-paper-id="' + id + '"]');
      await retainedTab.click(); await expect(editor(id)).toBeVisible(); await expect(retainedTab).toBeFocused();
      await page.keyboard.press('ArrowRight'); await expect(page.locator('[data-reader-tab][data-paper-id="' + papers[1].id + '"]')).toBeFocused();
      await page.keyboard.press('ArrowLeft'); await expect(retainedTab).toBeFocused();
      await expect(editor(id).getByLabel('评论内容', { exact: true })).toHaveValue(original.comment);
      await editor(id).getByLabel('评论内容', { exact: true }).fill('Native edit comment; original identity stays unchanged.'); await editor(id).getByLabel('批注颜色', { exact: true }).selectOption('green'); await editor(id).getByLabel('批注类型', { exact: true }).selectOption('highlight');
      await panel(id).getByLabel('查找批注', { exact: true }).fill('NO-FILTER-MATCH'); await panel(id).getByLabel('按批注颜色筛选', { exact: true }).selectOption('yellow'); await panel(id).getByLabel('按批注类型筛选', { exact: true }).selectOption('comment');
      await expect(panel(id).locator('[data-annotation-list-id="' + original.id + '"]')).toBeVisible();
      await keyboardActivate(editor(id).getByRole('button', { name: '保存修改', exact: true })); await expect(editor(id)).toHaveCount(0); await expect(panel(id).locator('.reader-viewport')).toBeFocused();
      const updated = (await snapshot()).annotations.find(item => item.id === original.id); assert.deepEqual(annotationAnchor(updated), anchor); assert.equal(updated.color, 'green'); assert.equal(updated.kind, 'highlight'); assert.equal(updated.comment, 'Native edit comment; original identity stays unchanged.');
      const staleEdit = await rejectIPC(() => page.evaluate(async value => { try { await window.qidu.updateAnnotation(value.id, { comment: 'Should not commit stale edit', color: 'yellow', kind: 'comment' }, value); return { ok: true }; } catch (error) { return { ok: false, message: error.message }; } }, original), 'old annotation expected rejects update');
      const staleDelete = await rejectIPC(() => page.evaluate(async value => { try { await window.qidu.deleteAnnotationChecked(value.id, value); return { ok: true }; } catch (error) { return { ok: false, message: error.message }; } }, original), 'old annotation expected rejects delete');
      await panel(id).getByLabel('查找批注', { exact: true }).fill(''); await panel(id).getByLabel('按批注颜色筛选', { exact: true }).selectOption('all'); await panel(id).getByLabel('按批注类型筛选', { exact: true }).selectOption('all');
      const editTrigger = panel(id).locator('[data-annotation-list-id="' + updated.id + '"]').getByRole('button', { name: /^编辑第 1 页批注/ }); await keyboardActivate(editTrigger); await editor(id).getByLabel('评论内容', { exact: true }).fill('Unsaved conflict draft must remain.');
      const concurrent = await page.evaluate(value => window.qidu.updateAnnotation(value.id, { kind: 'comment', color: 'yellow', comment: 'Actual concurrent IPC change' }, value), updated);
      await editor(id).getByRole('button', { name: '保存修改', exact: true }).click(); await expect(editor(id).locator('[data-annotation-conflict="changed"]')).toBeVisible(); await expect(editor(id).getByLabel('评论内容', { exact: true })).toHaveValue('Unsaved conflict draft must remain.'); await expect(editor(id).getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
      assert.deepEqual((await snapshot()).annotations.find(item => item.id === updated.id), concurrent); await expect.poll(() => editor(id).evaluate(element => element.contains(document.activeElement))).toBe(true);
      await screenshot('annotation-conflict-draft'); await keyboardActivate(editor(id).getByRole('button', { name: '取消编辑', exact: true })); await page.locator('.qidu-confirm').getByRole('button', { name: '放弃修改', exact: true }).click(); await expect(editor(id)).toHaveCount(0); await expect(editTrigger).toBeFocused();
      // Checked delete succeeds only with current snapshot, separate from stale refusal above.
      const disposable = (await snapshot()).annotations.find(item => item.paperId === id && item.kind === 'highlight'); const deleteTrigger = panel(id).locator('[data-annotation-list-id="' + disposable.id + '"]').getByRole('button', { name: /^删除第 / });
      await keyboardActivate(deleteTrigger); await page.keyboard.press('Escape'); await expect(deleteTrigger).toBeFocused(); assert.ok((await snapshot()).annotations.some(item => item.id === disposable.id));
      await keyboardActivate(deleteTrigger); await page.locator('dialog.qidu-confirm').getByRole('button', { name: '删除批注', exact: true }).click(); await expect(panel(id).locator('[data-annotation-list-id="' + disposable.id + '"]')).toHaveCount(0);
      await expect.poll(() => panel(id).evaluate(element => { const active = document.activeElement; return !!active && (active.matches('.reader-viewport') || !!active.closest('[data-annotation-list-id]')) && element.contains(active); })).toBe(true); assert.ok(!(await snapshot()).annotations.some(item => item.id === disposable.id));
      return { original, updated, anchor, staleEdit, staleDelete, concurrent, currentDeleteId: disposable.id, filterKeptEditingRowVisible: true };
    });
    await check(planned[3], async () => {
      const id = papers[0].id; await jump(id, 1); await textReady(id, 1); await textReady(id, 2); await panel(id).locator('.reader-viewport').focus(); await seedRange(id, 1, 2);
      await page.keyboard.down('Shift'); await page.keyboard.up('Shift'); await openAnnotationsPanel(id); await expect(selectionForm(id)).toBeVisible();
      const draft = 'Failed save draft is not discarded on tab close cancellation.'; await selectionForm(id).getByLabel('评论', { exact: true }).fill(draft);
      const before = (await snapshot()).annotations; await holdExportGate();
      try { await selectionForm(id).getByRole('button', { name: '保存评论', exact: true }).click(); await expect(panel(id).locator('.reader-alert')).toContainText('标注未保存，选区和草稿已保留'); await expect(selectionForm(id).getByLabel('评论', { exact: true })).toHaveValue(draft); assert.deepEqual((await snapshot()).annotations, before); await expect(selectionForm(id).getByRole('button', { name: '保存评论', exact: true })).toBeFocused(); }
      finally { await releaseExportGate(); }
      await page.locator('[data-reader-tab-close][data-paper-id="' + id + '"]').click(); const confirm = page.locator('.qidu-confirm'); await expect(confirm).toBeVisible(); await expect(confirm).toContainText('尚未保存'); await expect(confirm.getByRole('button', { name: '取消', exact: true })).toBeFocused(); await page.keyboard.press('Escape'); await expect(confirm).not.toBeVisible(); await expect(selectionForm(id).getByLabel('评论', { exact: true })).toHaveValue(draft);
      await screenshot('save-failure-close-guard'); await cancelSelection(id); return { fault: 'componentIPC real FileOperationGate/native chooser Promise; no addAnnotationBatch replacement', unchangedAnnotationCount: before.length, canceledReaderTabClosePreservedDraft: draft };
    });
    await check(planned[4], async () => {
      const id = papers[0].id; await panel(id).getByRole('button', { name: '关闭阅读面板', exact: true }).click(); await minimumZoom(id); await jump(id, 1);
      const observations = [];
      const layoutCheck = async (paper, fixture, name) => {
        await expect.poll(async () => { const e = await visibleSlotEvidence(panel(paper.id), fixture.sizes, 0.1); return JSON.stringify(e.actualVisible) === JSON.stringify(e.expectedVisible) && e.canvases <= 7 && e.textLayers <= 20 && e.canvases > 0 && e.slots.filter(slot => slot.visible && !slot.canvas).every(slot => slot.text ? slot.textState === 'ready' && slot.deferredStatus?.includes('正文选区仍保留') : slot.deferred && slot.ariaLabel?.includes('暂未绘制')); }).toBe(true);
        const e = await visibleSlotEvidence(panel(paper.id), fixture.sizes, 0.1); assert.deepEqual(e.actualVisible, e.expectedVisible); assert.ok(e.canvases > 0 && e.canvases <= 7); assert.ok(e.textLayers <= 20); assert.ok(e.expectedVisible.length > 7, 'This must exercise more visible slots than canvas budget');
        for (const slot of e.slots.filter(item => item.visible && !item.canvas)) {
          if (slot.text) { assert.equal(slot.textState, 'ready'); assert.ok(slot.deferredStatus?.includes('暂未绘制') && slot.deferredStatus.includes('正文选区仍保留')); }
          else { assert.equal(slot.deferred, true); assert.ok(slot.ariaLabel?.includes('暂未绘制')); }
        }
        observations.push({ name, ...e }); return e;
      };
      await resize(1200, 1000); await layoutCheck(papers[0], fixtures[0], 'A4 ordinary window');
      await resize(1200, 4200); const high = await layoutCheck(papers[0], fixtures[0], 'A4 high native window'); assert.ok(high.expectedVisible.length >= 30);
      await resize(1200, 1000); await jump(id, 1); for (const n of [1, 2, 3]) await textReady(id, n, false);
      await panel(id).locator('.reader-viewport').focus(); const gestureSeed = await seedRange(id, 1, 3); await page.keyboard.down('Shift');
      let retained; let wheelSession;
      try {
        const viewport = await panel(id).locator('.reader-viewport').boundingBox(); assert.ok(viewport);
        wheelSession = await app.context().newCDPSession(page);
        const wheel = { type: 'mouseWheel', x: viewport.x + viewport.width / 2, y: viewport.y + viewport.height / 2, deltaX: 0, modifiers: 0 };
        await page.mouse.move(wheel.x, wheel.y); await wheelSession.send('Input.dispatchMouseEvent', { ...wheel, deltaY: 1200 });
        await expect.poll(async () => (await visibleSlotEvidence(panel(id), fixtures[0].sizes, 0.1)).scrollTop).toBeGreaterThan(600);
        await textReady(id, 1, false); await textReady(id, 3, false); const away = await visibleSlotEvidence(panel(id), fixtures[0].sizes, 0.1); assert.ok(away.canvases <= 7 && away.textLayers <= 20);
        await wheelSession.send('Input.dispatchMouseEvent', { ...wheel, deltaY: -1800 }); await expect.poll(async () => (await visibleSlotEvidence(panel(id), fixtures[0].sizes, 0.1)).scrollTop).toBeLessThan(100); await textReady(id, 3, false);
        retained = { away, returned: await visibleSlotEvidence(panel(id), fixtures[0].sizes, 0.1), nativeRangeStillNoncollapsed: await page.evaluate(() => !window.getSelection().isCollapsed) }; assert.equal(retained.nativeRangeStillNoncollapsed, true);
      } finally { try { await page.keyboard.up('Shift'); } finally { await wheelSession?.detach(); } }
      retained.inputMethod = 'Native Shift keydown held; trusted CDP vertical mouseWheel uses modifiers:0 (not ordinary physical Shift+wheel)';
      await openAnnotationsPanel(id);
      await expect(selectionForm(id).getByRole('heading', { name: '第 1–3 页（3 页）的选区', exact: true })).toBeVisible(); await cancelSelection(id); await backToLibrary(id);
      await openReader(papers[2].id); const tinyId = papers[2].id;
      await minimumZoom(tinyId); await jump(tinyId, 1);
      await resize(1200, 4200); const tinyWarmup = [];
      for (let first = 1; first <= fixtures[2].pages; first += 7) {
        await jump(tinyId, first); const measured = [];
        for (let n = first; n <= Math.min(first + 6, fixtures[2].pages); n++) {
          await textReady(tinyId, n, 'ready-only'); await expect.poll(() => pageSlot(tinyId, n).evaluate(slot => slot.getBoundingClientRect().height)).toBe(1); measured.push(n);
        }
        tinyWarmup.push({ requestedPage: first, measuredByProductionRender: measured });
      }
      await jump(tinyId, 1); const tiny = await layoutCheck(papers[2], fixtures[2], 'tiny pages high native window'); assert.ok(tiny.expectedVisible.length >= 100);
      const measuredPages = [...new Set(tinyWarmup.flatMap(item => item.measuredByProductionRender))].sort((a, b) => a - b); assert.equal(measuredPages.length, fixtures[2].pages); assert.ok(tiny.slots.every(slot => measuredPages.includes(slot.page)));
      await screenshot('tiny-complete-visible-slots'); await resize(1200, 1000); await backToLibrary(tinyId); return { observations, gestureSeed, retained, tinyWarmup };
    });
    await check(planned[5], async () => {
      await page.reload(); await expect(row(papers[0].id)).toBeVisible();
      const first = row(papers[0].id); await first.focus(); await page.keyboard.press('Enter'); await expect(page.locator('#library-details')).toBeVisible();
      const metadata = page.locator('#library-detail-tab-metadata'); await metadata.focus(); await page.keyboard.press('ArrowRight'); await expect(page.locator('#library-detail-tab-notes')).toBeFocused(); await expect(page.locator('#library-detail-tab-notes')).toHaveAttribute('aria-selected', 'true'); await page.keyboard.press('End'); await expect(page.locator('#library-detail-tab-annotations')).toBeFocused(); await expect(page.locator('#library-detail-tab-annotations')).toHaveAttribute('tabindex', '0');
      const tabState = await page.getByRole('tablist', { name: '文献侧栏', exact: true }).evaluate(element => [...element.querySelectorAll('[role=tab]')].map(tab => ({ id: tab.id, selected: tab.getAttribute('aria-selected'), tabindex: tab.getAttribute('tabindex') }))); assert.equal(tabState.filter(item => item.tabindex === '0').length, 1);
      await page.keyboard.press('Tab'); assert.equal(await page.locator('#library-detail-panel-annotations').evaluate(element => element.contains(document.activeElement)), true); await metadata.focus(); await page.keyboard.press('Home'); await expect(metadata).toBeFocused();
      await page.getByRole('button', { name: '关闭详情', exact: true }).click();
      // Native row Enter intentionally selects that paper while opening details; start the checkbox case from an explicitly empty batch selection.
      const clearSelection = page.getByRole('button', { name: '取消选择', exact: true }); if (await clearSelection.isVisible()) await clearSelection.click();
      const checkbox = row(papers[0].id).locator('.paper-checkbox'); await expect(checkbox).not.toBeChecked(); await checkbox.focus(); await expect(checkbox).toBeFocused(); await page.keyboard.press('Space'); await expect(checkbox).toBeChecked();
      const selectAll = page.getByRole('checkbox', { name: '全选当前文献', exact: true }); await expect(selectAll).toHaveAttribute('aria-checked', 'mixed'); assert.equal(await selectAll.evaluate(element => element.indeterminate), true);
      await page.getByRole('button', { name: '取消选择', exact: true }).click();
      for (const name of ['P2 Rename Original', 'P2 Rename Duplicate']) { await page.getByRole('button', { name: '新建专题', exact: true }).click(); await page.getByLabel('专题名称', { exact: true }).fill(name); await page.getByRole('button', { name: '创建', exact: true }).click(); await expect(page.locator('.collection-form')).toHaveCount(0); }
      const topic = (await snapshot()).collections.find(item => item.name === 'P2 Rename Original'); const topicButton = page.locator('[data-import-collection="' + topic.id + '"]'); await topicButton.focus(); await page.keyboard.press('Shift+F10'); await expect(page.getByRole('menu', { name: '专题操作', exact: true })).toBeVisible(); await page.keyboard.press('Home'); await expect(page.getByRole('menuitem', { name: '重命名专题', exact: true })).toBeFocused(); await page.keyboard.press('Enter');
      const rename = page.locator('dialog.collection-rename-dialog'); await expect(rename).toBeVisible(); await rename.locator('#rename-collection').fill('P2 Rename Duplicate'); await rename.locator('#rename-collection').press('Enter'); await expect(rename.locator('#rename-collection-error')).toContainText('专题名称已存在'); await expect(rename.locator('#rename-collection')).toHaveValue('P2 Rename Duplicate'); await expect(rename.locator('#rename-collection')).toBeFocused(); await screenshot('native-rename-failure'); await page.keyboard.press('Escape'); await expect(rename).not.toBeVisible(); await expect(topicButton).toBeFocused();
      await page.getByRole('button', { name: '学术搜索', exact: true }).click(); await page.locator('#academic-tab-search').focus(); await page.keyboard.press('End'); await expect(page.locator('#academic-tab-web')).toBeFocused(); await expect(page.locator('#academic-tab-web')).toHaveAttribute('aria-selected', 'true'); await delay(100); await expect(page.locator('#academic-tab-web')).toBeFocused();
      await page.getByRole('button', { name: /^全部文献/ }).click(); return { tabState, wholeSelection: { ariaChecked: 'mixed', nativeIndeterminate: true }, topic, renameFailurePreservedDraft: true, webTabPreservedOwnFocusWithoutExternalNavigation: true };
    });
    await check(planned[6], async () => {
      // Seed bibliographic inputs through the real validated bridge, then reload real UI snapshot.
      await page.evaluate(async ids => {
        await window.qidu.updatePaper(ids[0], { title: 'Zulu display name', bibliographicTitle: 'Zulu Formal Native Citation', authors: 'Ada Native', year: 2024, venue: 'Local Test Journal', doi: '10.1234/qidu-csl-zulu', bibliography: { type: 'article-journal', authors: [{ given: 'Ada', family: 'Native' }], volume: '3', issue: '1', pages: '10-14', publisher: 'Qidu fixture', url: '', version: 'published' } });
        await window.qidu.updatePaper(ids[1], { title: 'Alpha display name', bibliographicTitle: 'Alpha Formal Native Citation', authors: 'Bob Local', year: 2023, venue: 'Fixture Conference', doi: '10.1234/qidu-csl-alpha', bibliography: { type: 'paper-conference', authors: [{ given: 'Bob', family: 'Local' }], volume: '', issue: '', pages: '1-4', publisher: '', url: '', version: 'published' } });
        await window.qidu.updatePaper(ids[2], { authors: '', year: null, venue: '', doi: '', bibliographicTitle: '', bibliography: { type: 'unknown', authors: [], volume: '', issue: '', pages: '', publisher: '', url: '', version: 'unknown' } });
      }, papers.map(item => item.id)); await page.reload(); await expect(row(papers[0].id)).toBeVisible();
      const countBefore = (await transport()).calls.length;
      const orderedIds = [papers[1].id, papers[0].id]; const styles = [];
      for (const style of ['apa', 'ieee', 'gb-t-7714-2015-numeric']) { const options = { style, locale: style.startsWith('gb-') ? 'zh-CN' : 'en-US' }; const preview = await page.evaluate(value => window.qidu.previewCitations(value.ids, value.options), { ids: orderedIds, options }); assert.ok(preview.text.toLowerCase().includes('alpha formal native citation') && preview.text.toLowerCase().includes('zulu formal native citation')); assert.deepEqual([...preview.entryIds.flat()].sort(), [...orderedIds].sort()); if (style !== 'apa') assert.deepEqual(preview.entryIds.flat(), orderedIds); styles.push({ options, preview }); }
      const warningPreview = await page.evaluate(id => window.qidu.previewCitations([id], { style: 'apa', locale: 'en-US' }), papers[2].id); assert.ok(warningPreview.warnings.length);
      await page.getByRole('checkbox', { name: '全选当前文献', exact: true }).check(); const selectedIds = await page.locator('.paper-row').evaluateAll(rows => rows.map(row => row.dataset.paperId));
      const batchTrigger = page.getByLabel('导出选中文献', { exact: true }); await batchTrigger.focus(); await batchTrigger.selectOption('csl'); const dialog = page.locator('dialog.citation-export-dialog'); await expect(dialog).toBeVisible(); const modalChecks = await citationModalChecks(dialog);
      const uiPreviews = []; const styleInput = dialog.getByLabel(/^引用样式/);
      await expect(styleInput).toHaveCount(1); await expect(styleInput).toBeVisible();
      report.evidence.cslStyleInputLabel = await styleInput.evaluate(element => Array.from(element.labels ?? []).map(label => label.textContent));
      for (const style of ['apa', 'ieee', 'gb-t-7714-2015-numeric']) { await styleInput.selectOption(style); await dialog.getByRole('button', { name: '预览引用', exact: true }).click(); const options = { style, locale: style.startsWith('gb-') ? 'zh-CN' : 'en-US' }; const expected = await page.evaluate(value => window.qidu.previewCitations(value.ids, value.options), { ids: selectedIds, options }); await expect(dialog.getByLabel(/^格式化引用文本/)).toHaveValue(expected.text); uiPreviews.push({ options, preview: expected }); }
      const current = uiPreviews.at(-1).preview; await expect(dialog.getByRole('button', { name: '导出预览为 TXT', exact: true })).toBeDisabled(); await dialog.getByRole('checkbox', { name: '我已核对上述提示，仍按当前预览导出', exact: true }).check();
      await dialogs(); await dialog.getByRole('button', { name: '导出预览为 TXT', exact: true }).click(); await expect(dialog).toContainText('已取消保存，引用预览仍保留'); await expect(dialog.getByLabel(/^格式化引用文本/)).toHaveValue(current.text);
      const exportPath = join(isolation.root, 'exports', 'csl-gb2015.txt'); await dialogs({ save: exportPath }); await dialog.getByRole('button', { name: '导出预览为 TXT', exact: true }).click(); await expect(dialog).toContainText('已导出 UTF-8 引用文本'); assert.equal(await readFile(exportPath, 'utf8'), current.text);
      const beforeStale = await readFile(exportPath); await page.evaluate(id => window.qidu.updatePaper(id, { bibliographicTitle: 'Changed After Native Preview' }), selectedIds[0]); const stalePath = join(isolation.root, 'exports', 'must-not-exist-stale.txt'); await dialogs({ save: stalePath }); await dialog.getByRole('button', { name: '导出预览为 TXT', exact: true }).click(); await expect(dialog.getByRole('alert')).toBeVisible(); await expect(dialog.getByLabel(/^格式化引用文本/)).toHaveCount(0); assert.equal(await access(stalePath).then(() => true, () => false), false); assert.deepEqual(await readFile(exportPath), beforeStale);
      const staleMessage = await dialog.getByRole('alert').innerText(); report.expectedErrors.push({ label: 'CSL stale preview rejects before native chooser write', message: staleMessage }); await screenshot('csl-stale-preview');
      await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible(); await expect(batchTrigger).toBeFocused();
      await batchTrigger.selectOption('csl'); await expect(dialog).toBeVisible(); await dialog.getByRole('button', { name: '预览引用', exact: true }).click();
      const afterPreviewAck = dialog.getByRole('checkbox', { name: '我已核对上述提示，仍按当前预览导出', exact: true }); if (await afterPreviewAck.count()) await afterPreviewAck.check();
      const retainedPreviewText = await dialog.getByLabel(/^格式化引用文本/).inputValue();
      const afterChooserPath = join(isolation.root, 'exports', 'must-not-exist-after-chooser.txt'); await chooserHold();
      try {
        await dialog.getByRole('button', { name: '导出预览为 TXT', exact: true }).click(); await expect.poll(() => app.evaluate(() => globalThis.__p2ChooserEntered)).toBe(true);
        await page.keyboard.press('Escape'); await expect(dialog).toBeVisible(); await expect(dialog.getByRole('button', { name: '关闭 CSL 引用导出', exact: true })).toBeDisabled();
        const gateRejected = await rejectIPC(() => page.evaluate(async id => { try { await window.qidu.updatePaper(id, { bibliographicTitle: 'Changed While Native Chooser Open' }); return { ok: true }; } catch (error) { return { ok: false, message: error.message }; } }, selectedIds[0]), 'Native chooser blocks concurrent real updatePaper');
        assert.ok(gateRejected.message.includes('文件对话框处理中')); await releaseChooser(); await expect(dialog).toContainText('已取消保存，引用预览仍保留'); await expect(dialog.getByLabel(/^格式化引用文本/)).toBeVisible(); await expect(dialog.getByLabel(/^格式化引用文本/)).toHaveValue(retainedPreviewText);
      } finally { await releaseChooser(); }
      assert.equal(await access(afterChooserPath).then(() => true, () => false), false); const chooserLock = { concurrentMutationRejectedByRealFileGate: true, busyEscapeDidNotClose: true, chooserCancelRetainedPreview: true, afterChooserMetadataRevalidation: 'not exercised: production mutate IPC is blocked while chooser is open' };
      await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible(); await expect(batchTrigger).toBeFocused(); await page.getByRole('button', { name: '取消选择', exact: true }).click();
      const wholeTrigger = page.locator('details.export-menu summary'); await wholeTrigger.focus(); await page.keyboard.press('Enter'); await page.getByRole('button', { name: 'CSL · APA / IEEE / GB/T 7714', exact: true }).click(); await expect(dialog).toBeVisible();
      await citationModalChecks(dialog); await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible(); await expect(wholeTrigger).toBeFocused();
      const contextTrigger = row(papers[0].id); await contextTrigger.focus(); await page.keyboard.press('Shift+F10'); await page.getByRole('menuitem', { name: 'CSL · APA / IEEE / GB/T 7714', exact: true }).focus(); await page.keyboard.press('Enter'); await expect(dialog).toBeVisible();
      await citationModalChecks(dialog); await dialog.getByRole('button', { name: '关闭 CSL 引用导出', exact: true }).click(); await expect(dialog).not.toBeVisible(); await expect(contextTrigger).toBeFocused();
      assert.equal((await transport()).calls.length, countBefore, 'CSL preview/export must stay offline'); await page.getByRole('button', { name: '取消选择', exact: true }).click();
      return { orderedIds, selectedIds, styles, warningPreview, uiPreviews, exportPath, utf8Sha256: sha256(beforeStale), chooserCancellationRetainedPreview: true, staleMessage, chooserLock, afterChooserPath, modalChecks, threeEntryReturnFocus: true, providerFetchCallsBeforeAndAfter: countBefore };
    });
    await check(planned[7], async () => {
      const id = papers[0].id; const dirtyCases = await dirtyDiscardCases(papers.map(item => item.id)); const uiWorkflow = await providerUIWorkflow(id, query);
      // Switch away once to discard the intentionally retained correction text, not the already committed formal save.
      await row(papers[1].id).focus(); await page.keyboard.press('Enter'); await page.locator('dialog.qidu-confirm').getByRole('button', { name: '放弃修改', exact: true }).click(); await expect(row(papers[1].id)).toHaveClass(/selected/); assert.deepEqual(await probeExitGuard(), { blocked: false, confirms: 0 });
      const before = (await transport()).calls.length;
      const network = await page.evaluate(value => window.qidu.lookupMetadataWithProvider(value.id, value.query, { provider: 'crossref', online: true, refresh: true }), { id, query }); assert.equal(network.cache, 'network'); assert.equal(network.candidates.length, 1); assert.ok(network.cachedAt && network.expiresAt); const afterNetwork = (await transport()).calls.length; assert.equal(afterNetwork, before + 1);
      const fresh = await page.evaluate(value => window.qidu.lookupMetadataWithProvider(value.id, value.query, { provider: 'crossref', online: true }), { id, query }); assert.equal(fresh.cache, 'fresh');
      const offline = await page.evaluate(value => window.qidu.lookupMetadataWithProvider(value.id, value.query, value.options), { id, query, options: providerOptions }); assert.equal(offline.cache, 'fresh'); assert.equal((await transport()).calls.length, afterNetwork);
      await dialogs({ open: [join(isolation.root, 'backups')] }); assert.equal(await page.evaluate(() => window.qidu.backup()), true); const backupNames = await readdir(join(isolation.root, 'backups')); assert.equal(backupNames.length, 1); backupPath = join(isolation.root, 'backups', backupNames[0]); await access(join(backupPath, 'manifest.json'));
      expectedSaved = await snapshot(); report.hashes = await hashEvidence(); await stopApp('provider-cache-stale-preparation');
      const { DatabaseSync } = await import('node:sqlite'); const cachePath = join(isolation.dataDir, 'metadata-provider-cache.sqlite'); const db = new DatabaseSync(cachePath); let aging;
      try { const beforeRows = db.prepare('SELECT cache_key,cached_at,expires_at FROM metadata_cache').all(); assert.equal(beforeRows.length, 1); db.prepare('UPDATE metadata_cache SET cached_at=cached_at-600000,expires_at=expires_at-600000').run(); const afterRows = db.prepare('SELECT cache_key,cached_at,expires_at FROM metadata_cache').all(); assert.ok(afterRows.every(item => item.expires_at - item.cached_at === 300000)); aging = { cachePath, beforeRows, afterRows, applicationStopped: true, payloadUnchanged: true }; } finally { db.close(); }
      await launch(); const restartTransport = (await transport()).calls.length; assert.deepEqual((await snapshot()).papers, expectedSaved.papers, 'Explicit provider-adopted formal save survives restart');
      const stale = await page.evaluate(value => window.qidu.lookupMetadataWithProvider(value.id, value.query, value.options), { id, query, options: providerOptions }); assert.equal(stale.cache, 'stale'); assert.ok(stale.warnings.length); assert.equal((await transport()).calls.length, restartTransport);
      await row(id).click(); await expect(page.locator('#library-details')).toBeVisible(); await page.locator('#library-detail-tab-metadata').click(); await page.locator('#library-detail-panel-metadata').getByText('修正论文信息', { exact: true }).click(); const provider = page.getByRole('region', { name: '元数据提供器与离线缓存', exact: true }); await expect(provider).toBeVisible(); await expect(provider.getByRole('checkbox', { name: '允许本次查询联网', exact: true })).not.toBeChecked(); await provider.getByLabel(/^元数据提供器/).selectOption('crossref'); await provider.getByLabel('查询 DOI', { exact: true }).fill(query.doi); await provider.getByRole('button', { name: '读取本地缓存', exact: true }).click(); await expect(provider).toContainText('过期缓存，仅供人工核对'); await expect(provider.getByRole('button', { name: '采用此信息', exact: true })).toBeDisabled(); await provider.getByRole('checkbox', { name: '我已核对警告和来源时间，仍将候选填入草稿', exact: true }).check(); await expect(provider.getByRole('button', { name: '采用此信息', exact: true })).toBeEnabled(); assert.deepEqual((await snapshot()).papers, expectedSaved.papers); assert.equal((await transport()).calls.length, restartTransport);
      await screenshot('provider-offline-stale-warning');
      // No adoption here: warning acknowledgment alone must not write formal metadata. Restore uses real IPC/reset after settled query; no in-flight epoch claim.
      await provider.getByLabel('查询 DOI', { exact: true }).fill('10.1234/qidu-before-restore-dirty'); await dialogs({ open: [backupPath], message: 1 });
      await page.getByRole('button', { name: '设置', exact: true }).click(); const settings = page.locator('dialog.library-settings'); await settings.getByRole('button', { name: '恢复', exact: true }).click();
      const discard = page.locator('dialog.qidu-confirm'); await expect(discard).toBeVisible(); await discard.getByRole('button', { name: '放弃修改', exact: true }).click(); await expect(discard).not.toBeVisible(); await expect(settings).toContainText('已恢复');
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click(); await expect(settings).not.toBeVisible(); assert.deepEqual(await probeExitGuard(), { blocked: false, confirms: 0 });
      await row(papers[1].id).focus(); await page.keyboard.press('Enter'); await expect(row(papers[1].id)).toHaveClass(/selected/); await expect(discard).not.toBeVisible();
      const miss = await page.evaluate(value => window.qidu.lookupMetadataWithProvider(value.id, value.query, value.options), { id, query, options: providerOptions }); assert.equal(miss.cache, 'miss'); assert.deepEqual(miss.candidates, []); assert.equal((await transport()).calls.length, restartTransport);
      const calls = await transport(); assert.deepEqual(calls.blocked, []); for (const call of calls.calls) assert.equal(call.body, null, 'No PDF/body upload');
      return { query, dirtyCases, uiWorkflow, network, fresh, offline, stale, miss, aging, backupPath, counters: { before, afterNetwork, freshOffline: afterNetwork, restartBeforeAndAfterOffline: restartTransport }, nativeRestoreResetAfterSettledQuery: true, staleAcknowledgmentDoesNotSaveMetadata: true };
    });
    await check(planned[8], async () => {
      const saved = await snapshot(); assert.deepEqual(saved.annotations, expectedSaved.annotations); assert.deepEqual(saved.papers, expectedSaved.papers); report.hashesAfterRestore = await hashEvidence(); await stopApp('closed-sqlite-persistence');
      const sqlite = await closedLibrarySQLite(); assert.deepEqual(sqlite.annotations.sort((a, b) => a.id.localeCompare(b.id)), saved.annotations.slice().sort((a, b) => a.id.localeCompare(b.id))); assert.deepEqual(sqlite.papers.sort((a, b) => a.id.localeCompare(b.id)), saved.papers.slice().sort((a, b) => a.id.localeCompare(b.id))); assert.deepEqual(sqlite.notes, saved.notes);
      await launch(); const restarted = await snapshot(); assert.deepEqual(restarted.annotations, saved.annotations); assert.deepEqual(restarted.papers, saved.papers); report.hashesAfterRestart = await hashEvidence(); await screenshot('final-isolated-restart'); return { sqlite, restartedAnnotations: restarted.annotations, exactSnapshotSurvivesRestart: true };
    });
    workflowComplete = true;
  } catch (error) {
    report.errors.push(errorInfo(error));
    if (page && !page.isClosed()) {
      let diagnosticTimer;
      try {
        await Promise.race([Promise.all([screenshot('failure').catch(() => {}), page.locator('body').innerText({ timeout: 1500 }).then(text => writeFile(join(reportDir, 'failure-body.txt'), text)).catch(() => {}), snapshot().then(value => jsonFile(join(reportDir, 'snapshot-on-failure.json'), value)).catch(() => {})]), new Promise((_, reject) => { diagnosticTimer = setTimeout(() => reject(new Error('P2 failure diagnostics exceeded 3 seconds; proceeding to owned cleanup')), 3000); })]);
      } catch (diagnosticError) { report.diagnosticError = errorInfo(diagnosticError); }
      finally { clearTimeout(diagnosticTimer); }
    }
  } finally {
    try { await stopApp('final-cleanup'); report.cleanup.processesExited = report.launches.every(item => item.exited && item.aliveAfterClose?.length === 0); } catch (error) { report.cleanup.processesExited = false; report.cleanup.processError = errorInfo(error); }
    try {
      for (const record of report.launches) { assert.ok(record.transport, 'MAIN provider transport evidence must exist for every launch'); assert.deepEqual(record.transport.blocked, []); for (const call of record.transport.calls) assert.equal(call.body, null, 'No PDF/body upload in any MAIN provider transport'); }
      report.evidence.allLaunchMainProviderTransports = { launchCount: report.launches.length, blockedCount: 0, requestBodyCount: 0 };
    } catch (transportError) { report.errors.push(errorInfo(transportError)); }
    if (isolation) {
      if (report.cleanup.processesExited) { try { report.cleanup.isolation = await removeIsolation(isolation); } catch (error) { report.cleanup.removeError = errorInfo(error); } }
      else report.cleanup.isolation = { removed: false, retainedForSafety: true, reason: 'Owned native process exit could not be proved' };
    }
    if (slot) { try { if (!app && report.cleanup.processesExited) { await slot.release(); report.cleanup.nativeSlot.released = true; } else report.cleanup.nativeSlot.released = false; } catch (error) { report.cleanup.slotError = errorInfo(error); } }
    report.notRun = planned.filter(name => !report.checks.some(entry => entry.name === name)); report.finishedAt = new Date().toISOString();
    report.passed = workflowComplete && report.checks.length === planned.length && report.checks.every(entry => entry.status === 'passed') && !report.errors.length && !report.pageErrors.length && !report.consoleErrors.length && report.cleanup.processesExited === true && report.cleanup.isolation?.removed === true && report.cleanup.nativeSlot?.released === true;
    report.status = report.passed ? 'passed' : 'failed'; await persist(); console.log(JSON.stringify({ passed: report.passed, reportPath, checks: report.checks, notRun: report.notRun, errors: report.errors, cleanup: report.cleanup }, null, 2)); if (!report.passed) process.exitCode = 1;
  }
}
