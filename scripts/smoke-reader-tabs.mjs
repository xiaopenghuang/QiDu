import { _electron as electron, expect as baseExpect } from '@playwright/test';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireNativeSlot, makeIsolation, removeIsolation } from './p2-smoke-helpers.mjs';

// Preparation: node --check scripts/smoke-reader-tabs.mjs
// Execution requires BOTH lead buildready and an exclusive native Electron slot:
// node scripts/smoke-reader-tabs.mjs --buildready --exclusive-slot
// No build is invoked; every import/save uses the production preload/IPC/SQLite.
const flags = new Set(process.argv.slice(2));
if (!flags.has('--buildready') || !flags.has('--exclusive-slot')) {
  console.log('Prepared only: no Electron launched. Wait for lead buildready and exclusive slot; pass --buildready --exclusive-slot together.');
  process.exit(0);
}

const expect = baseExpect.configure({ timeout: 15000 });
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const reportDir = join(cwd, 'reports', 'reader-library-' + runId);
const reportPath = join(reportDir, 'acceptance.json');
const planned = [
  'generated-fixtures-and-isolation', 'native-production-bridge', 'import-distinct-multipage-pdfs',
  'first-reader-state-and-hidden-unload', 'duplicate-open-keeps-one-tab',
  'reader-library-search-filter-and-dismiss', 'reader-library-direct-open-and-session-retention', 'second-reader-state',
  'roundtrip-retains-both-drafts-and-reader-state', 'pending-note-save-gate',
  'pending-comment-save-gate', 'note-save-failure-retains-draft', 'comment-save-failure-retains-draft',
  'saved-data-bound-to-paper-and-hash', 'dirty-close-cancel-and-confirm', 'last-close-returns-library',
  'restart-persisted-notes-annotations-and-positions', 'library-edited-note-conflict-retains-draft',
  'clean-reader-note-syncs-library-update-and-delete', 'library-deleted-note-does-not-resurrect',
  'save-position-failure-blocks-close-and-retry-reopens-database-page',
  'save-position-failure-blocks-return-and-retry-preserves-drafts',
  'last-close-snapshot-pending-gates-reopen', 'maximum-eight-tabs',
  'eight-tabs-at-800px-and-keyboard', 'reader-library-overlay-at-800px', 'pdf-source-and-managed-hashes-unchanged',
];
const report = {
  schemaVersion: 1, runId, startedAt: new Date().toISOString(), status: 'running', passed: false,
  planned, checks: [], screenshots: [], pageErrors: [], consoleErrors: [], fixtures: [], launches: [],
  methodology: {
    native: 'Production Electron window, sandboxed preload bridge, validated IPC handlers, SQLite and PDF.js canvas/text layer.',
    isolation: 'Fresh temporary QIDU_DATA_DIR and Chromium user-data-dir; generated PDFs only; never the user library.',
    injections: 'Native file picker selection, no-match metadata fetch, main-process IPC delay/fail-next wrappers plus persistent savePosition failure-until-restored. Snapshot remains healthy during position failures; restore uses the original production handler.',
    scope: 'Reader library overlay plus all original 22 multi-document groups; direct opening, search/default topic filter, focus, pending-save gate, eight-tab cap, draft retention and 800px PDF geometry. Saved notes/annotations/positions checked across restart.',
    selectors: 'Reader agent data-reader-* contract, with per-paper panel scoping and existing reader aria labels.',
  },
  cleanup: {},
};
let app; let page; let isolatedRoot; let dataDir; let chromiumDir; let currentLaunch;
let slot; let isolation; let bootstrap; let nativeLaunchUnproven = false;
let primary = []; let fixtures = []; let expectedSaved; let workflowComplete = false;
const NOTE_A = 'P2 ALPHA note: retain draft and save only to document A.';
const NOTE_B = 'P2 BETA note: independent draft and save only to document B.';
const COMMENT_A = 'P2 ALPHA comment: page two coordinate anchor.';
const COMMENT_B = 'P2 BETA comment: page four coordinate anchor.';
const errorInfo = error => ({ name: error?.name ?? 'Error', message: String(error?.message ?? error), stack: error?.stack });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const persist = () => writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const workspace = () => page.locator('[data-reader-workspace]');
const libraryToggle = () => workspace().locator('[data-reader-library-toggle]');
const readerLibrary = () => workspace().locator('aside[data-reader-library]');
const librarySearch = () => readerLibrary().locator('input[aria-label="搜索阅读文献"]');
const libraryTopic = () => readerLibrary().locator('select[aria-label="按专题筛选阅读文献"]');
const libraryPapers = () => readerLibrary().locator('button[data-reader-library-paper]');
const libraryPaper = id => readerLibrary().locator('button[data-reader-library-paper][data-paper-id="' + id + '"]');
const tab = id => page.locator('[data-reader-tab][data-paper-id="' + id + '"]');
const closeTab = id => page.locator('[data-reader-tab-close][data-paper-id="' + id + '"]');
const panel = id => page.locator('[data-reader-panel][data-paper-id="' + id + '"]');
const reader = id => panel(id).locator('.qidu-reader');
const note = id => panel(id).locator('textarea[aria-label="论文笔记正文"]');
const comment = id => panel(id).locator('.reader-selection textarea');
const pageNumber = id => panel(id).getByLabel('页码，输入后按回车跳转', { exact: true });
const zoom = id => panel(id).locator('.reader-zoom select');
const search = id => panel(id).getByLabel('PDF内搜索', { exact: true });
const button = (id, name) => panel(id).getByRole('button', { name, exact: true });
const activeId = () => page.locator('[data-reader-active="true"]').getAttribute('data-paper-id');
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code !== 'ESRCH'; } };
const pause = ms => new Promise(done => setTimeout(done, ms));
async function check(name, action) {
  const entry = { name, status: 'running', startedAt: new Date().toISOString() };
  report.checks.push(entry); await persist();
  try { entry.evidence = await action(); entry.status = 'passed'; }
  catch (error) { entry.status = 'failed'; entry.error = errorInfo(error); throw error; }
  finally { entry.finishedAt = new Date().toISOString(); await persist(); }
}
async function shot(name) {
  const path = join(reportDir, name + '.png');
  await page.screenshot({ path, fullPage: false }); report.screenshots.push(path); return path;
}

// Generated, original PDFs follow smoke-desktop.mjs's exact-offset fixture pattern.
function fixturePdf(letter, count) {
  const objects = [null, '<< /Type /Catalog /Pages 2 0 R >>', ''];
  const fontId = 3 + count * 2; const infoId = fontId + 1;
  const kids = [];
  for (let n = 1; n <= count; n++) {
    const pageId = 3 + (n - 1) * 2; const contentId = pageId + 1; kids.push(pageId + ' 0 R');
    objects[pageId] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ' + fontId + ' 0 R >> >> /Contents ' + contentId + ' 0 R >>';
    const term = letter === 'A' ? 'alpha' : letter === 'B' ? 'beta' : 'limit-' + letter;
    const lines = ['P2 document ' + letter + ' reading fixture', 'Page ' + n + ' of ' + count + ' - ' + term + ' evidence', 'Independent reader tabs preserve state and drafts.', 'Generated source for isolated native desktop acceptance.', 'Coordinates and paper hashes bind saved comments.'];
    const stream = 'BT /F1 16 Tf 48 760 Td ' + lines.map((line, i) => (i ? '0 -36 Td ' : '') + '(' + line + ') Tj').join(' ') + ' ET';
    objects[contentId] = '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream';
  }
  objects[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + count + ' >>';
  objects[fontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objects[infoId] = '<< /Title (P2 document ' + letter + ' reader fixture) /Author (Qidu Acceptance) >>';
  let pdf = '%PDF-1.7\n'; const offsets = [0];
  for (let id = 1; id < objects.length; id++) { offsets[id] = Buffer.byteLength(pdf); pdf += id + ' 0 obj\n' + objects[id] + '\nendobj\n'; }
  const xref = Buffer.byteLength(pdf); pdf += 'xref\n0 ' + objects.length + '\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  return Buffer.from(pdf + 'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R /Info ' + infoId + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
}
// MAIN fetch and every Electron session are isolated BEFORE production constructors run.
// Renderer IPC, PDF worker, text layers and existing test fault injections remain production.
async function writeLegacyBootstrap(root) {
  const path = join(root, 'legacy-bootstrap.cjs');
  const source = [
    'const { app, session } = require("electron");',
    'app.setPath("userData", process.env.QIDU_DATA_DIR);',
    'app.setPath("sessionData", process.env.QIDU_SMOKE_CHROMIUM_DIR);',
    'const transport = globalThis.__legacyTransport = { calls: [], blocked: [], sessionBlocked: [], sessionsGuarded: 0, installedBeforeProduction: true };',
    "globalThis.__p2Reader = { metadataCalls: transport.calls, ipcCalls: [], restores: new Map() };",
    'globalThis.fetch = async (input, init) => {',
    ' const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);',
    ' const method = String(init?.method ?? input?.method ?? "GET").toUpperCase(); const body = init?.body === undefined ? (input?.body == null ? null : "Request body") : String(init.body);',
    ' transport.calls.push({ url: url.href, method, body, redirect: init?.redirect, credentials: init?.credentials });',
    ' if (method === "GET" && body === null && url.origin === "https://api.openalex.org" && url.pathname === "/works") return new Response(JSON.stringify({ meta: { count: 0 }, results: [] }), { headers: { "content-type": "application/json" } });',
    ' if (method === "GET" && body === null && url.origin === "https://api.crossref.org" && (url.pathname === "/works" || url.pathname.startsWith("/works/"))) return new Response(JSON.stringify({ status: "ok", message: { items: [] } }), { headers: { "content-type": "application/json" } });',
    ' transport.blocked.push({ url: url.href, method, body }); throw new Error("Unexpected network request in generated-fixture smoke: " + url.href);',
    '};',
    'const guarded = new WeakSet();',
    'const network = ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"];',
    'const guard = value => {',
    ' if (guarded.has(value)) return; guarded.add(value); transport.sessionsGuarded++;',
    ' const register = value.webRequest.onBeforeRequest.bind(value.webRequest);',
    ' const install = (filter, listener) => {',
    '  if (typeof filter === "function") { listener = filter; filter = undefined; }',
    '  if (filter === null || listener === null) listener = null;',
    '  const urls = [...new Set([...(filter?.urls ?? (listener ? ["<all_urls>"] : [])), ...network])];',
    '  return register({ urls }, (details, callback) => {',
    '   if (/^(https?|wss?):/i.test(details.url)) { transport.sessionBlocked.push(details.url); callback({ cancel: true }); return; }',
    '   if (listener) listener(details, callback); else callback({});',
    '  });',
    ' };',
    ' Object.defineProperty(value.webRequest, "onBeforeRequest", { value: install, configurable: false, writable: false });',
    ' install(null);',
    '};',
    'app.on("session-created", guard);',
    'app.whenReady().then(() => guard(session.defaultSession));',
    'require(' + JSON.stringify(join(cwd, 'dist', 'main', 'index.cjs')) + ');',
  ].join('\n') + '\n';
  await writeFile(path, source, { flag: 'wx' }); return path;
}
async function withDeadline(label, milliseconds, action) {
  const controller = new AbortController(); let timer;
  try {
    return await Promise.race([Promise.resolve().then(() => action(controller.signal)), new Promise((_, reject) => {
      timer = setTimeout(() => { const error = new Error(label + ' exceeded ' + milliseconds + ' ms'); controller.abort(error); reject(error); }, milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}
function allNativeExited() {
  return !nativeLaunchUnproven && report.launches.every(entry => Number.isInteger(entry.pid) && entry.pid > 0 && entry.observedPids.includes(entry.pid) && entry.exited && entry.aliveAfterClose?.length === 0 && entry.observedPids.every(pid => !alive(pid)));
}
function assertTransportEvidence() {
  for (const entry of report.launches) {
    assert.equal(entry.transportCollectedAtCleanup, true, 'Final MAIN/session transport evidence must be collected on every launch');
    assert.equal(entry.transport?.installedBeforeProduction, true, 'MAIN transport must predate production constructors on every launch');
    assert.ok(entry.transport.sessionsGuarded >= 1, 'Electron sessions must be guarded before production navigation');
    assert.deepEqual(entry.transport.blocked, [], 'Unexpected MAIN network requests must fail acceptance');
    assert.deepEqual(entry.transport.sessionBlocked, [], 'Unexpected session network requests must fail acceptance');
    assert.ok(entry.transport.calls.every(call => call.method === 'GET' && call.body === null), 'No upload/request body is allowed');
  }
}
async function launch() {
  assert.ok(slot && isolation && bootstrap, 'Owned native slot and isolated bootstrap are required');
  const env = { ...process.env, QIDU_DATA_DIR: dataDir, QIDU_SMOKE_CHROMIUM_DIR: chromiumDir }; delete env.ELECTRON_RUN_AS_NODE;
  // A rejected launch may already have spawned native processes without returning a handle.
  // Retain the owned slot and isolation when that launch cannot be observed/proved exited.
  nativeLaunchUnproven = true;
  app = await electron.launch({ executablePath: electronPath, args: [bootstrap, '--user-data-dir=' + chromiumDir], cwd, env, timeout: 60000 });
  const child = app.process();
  const entry = { pid: child.pid, startedAt: new Date().toISOString(), exited: child.exitCode !== null || child.signalCode !== null, observedPids: Number.isInteger(child.pid) ? [child.pid] : [] };
  currentLaunch = entry; report.launches.push(entry);
  child.once('exit', (code, signal) => { entry.exited = true; entry.exitCode = code; entry.signal = signal; });
  assert.ok(Number.isInteger(child.pid) && child.pid > 0, 'Electron main PID must be observed');
  nativeLaunchUnproven = false;
  page = await app.firstWindow();
  page.on('pageerror', error => report.pageErrors.push(errorInfo(error)));
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => typeof window.qidu?.snapshot)).toBe('function');
  const native = await app.evaluate(({ app, BrowserWindow }) => {
    const owner = BrowserWindow.getAllWindows()[0]; const p = owner.webContents.getLastWebPreferences();
    return { userData: app.getPath('userData'), chromiumData: app.getPath('sessionData'), windowCount: BrowserWindow.getAllWindows().length,
      preferences: { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, webSecurity: p.webSecurity },
      versions: process.versions, pids: app.getAppMetrics().map(metric => metric.pid), transport: globalThis.__legacyTransport };
  });
  entry.observedPids = [...new Set([...entry.observedPids, ...native.pids])]; entry.transport = native.transport;
  assert.equal(resolve(native.userData), resolve(dataDir)); assert.equal(resolve(native.chromiumData), resolve(chromiumDir));
  assert.equal(native.windowCount, 1); assert.equal(native.transport?.installedBeforeProduction, true); assert.ok(native.transport.sessionsGuarded >= 1);
  assert.deepEqual(native.preferences, { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true });
  await persist(); return native;
}
async function stopApp(reason) {
  if (!app) return;
  const closing = app; const entry = currentLaunch; const child = closing.process();
  try {
    await withDeadline('Native release/evidence/destroy/close cleanup', 15000, async signal => {
      const budget = () => { if (signal.aborted) throw signal.reason; };
      const collect = async () => {
        const evidence = await closing.evaluate(({ app }) => ({ pids: app.getAppMetrics().map(metric => metric.pid),
          transport: globalThis.__legacyTransport, ipcCalls: globalThis.__p2Reader?.ipcCalls ?? [] }));
        entry.observedPids = [...new Set([...entry.observedPids, ...evidence.pids])];
        entry.transport = evidence.transport; entry.transportCollectedAtCleanup = true;
        entry.metadataCalls = evidence.transport?.calls ?? []; entry.ipcCalls = evidence.ipcCalls;
      };
      budget(); await collect(); budget();
      await closing.evaluate(() => { for (const restore of [...(globalThis.__p2Reader?.restores?.values() ?? [])]) restore(); }); budget();
      if (reason === 'final-cleanup' && page && fixtures.length && !report.hashes) report.hashes = await hashEvidence();
      budget(); await collect(); budget();
      await closing.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(win => win.destroy())); budget();
      await closing.close(); budget();
      while (!entry.exited || entry.observedPids.some(alive)) { budget(); await pause(100); }
    });
    entry.cleanupCompleted = true;
  } catch (error) {
    entry.closeError = errorInfo(error); entry.cleanupCompleted = false;
    // Kill only the returned, owned main child. Never kill by name or touch another run.
    try { if (child.exitCode === null && child.signalCode === null) child.kill(); } catch (killError) { entry.killError = errorInfo(killError); }
    const until = Date.now() + 3000;
    while (Date.now() < until && (!entry.exited || entry.observedPids.some(alive))) await pause(100);
  } finally { app = undefined; page = undefined; }
  entry.aliveAfterClose = entry.observedPids.filter(alive); entry.closeReason = reason; entry.closedAt = new Date().toISOString();
  await persist();
  assert.deepEqual(entry.aliveAfterClose, [], 'All observed native PIDs, including the owned main child, must be proven exited');
  assert.equal(entry.exited, true, 'The owned Electron child exit must be collected');
  assert.equal(entry.cleanupCompleted, true, 'The entire native cleanup must finish within its deadline');
}
async function dialogs(paths) {
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: !paths.length, filePaths: paths });
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  }, paths);
}
async function importPdfs(items, total) {
  await dialogs(items.map(item => item.path));
  await page.getByRole('button', { name: '导入 PDF', exact: true }).click();
  await expect.poll(async () => (await snapshot()).papers.length, { timeout: 30000 }).toBe(total);
  await expect.poll(async () => (await snapshot()).papers.filter(paper => paper.pageCount > 0).length, { timeout: 30000 }).toBe(total);
  const progress = page.getByRole('region', { name: 'PDF 导入进度', exact: true });
  const close = progress.getByRole('button', { name: '关闭导入报告', exact: true });
  if (await close.isVisible()) { await expect(close).toBeEnabled(); await close.click(); }
}
async function openPaper(paper, expectedCount) {
  await expect(page.locator('.library-scene')).toBeVisible();
  const row = page.locator('.paper-row').filter({ hasText: paper.title });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: '阅读', exact: true }).click();
  await expect(workspace()).toBeVisible();
  await expect(tab(paper.id)).toHaveAttribute('aria-selected', 'true');
  if (expectedCount !== undefined) await expect(page.locator('[data-reader-tab]')).toHaveCount(expectedCount);
  await ready(paper.id);
}
async function showReaderLibrary() {
  if (await libraryToggle().getAttribute('aria-expanded') !== 'true') await libraryToggle().click();
  await expect(readerLibrary()).toBeVisible(); await expect(readerLibrary()).toHaveAttribute('aria-label', '阅读文献列表');
  await expect(libraryToggle()).toHaveAttribute('aria-label', '关闭文献列表');
  await expect(libraryToggle()).toHaveAttribute('aria-expanded', 'true');
}
async function openReaderLibraryPaper(paper, expectedCount) {
  await showReaderLibrary(); await librarySearch().fill(''); await libraryTopic().selectOption('');
  await libraryPaper(paper.id).click();
  await expect(readerLibrary()).toBeHidden(); await expect(libraryToggle()).toHaveAttribute('aria-label', '打开文献');
  await expect(libraryToggle()).toHaveAttribute('aria-expanded', 'false');
  await expect(tab(paper.id)).toBeFocused(); await expect(tab(paper.id)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.library-scene')).toBeHidden(); await expect(workspace()).toBeVisible();
  await expect(page.locator('[data-reader-tab]')).toHaveCount(expectedCount);
  await expect(page.locator('.qidu-confirm')).toHaveCount(0); await ready(paper.id);
}
async function pdfGeometry(id) {
  return panel(id).evaluate(element => {
    const rect = selector => { const value = element.querySelector(selector).getBoundingClientRect(); return { x: value.x, y: value.y, width: value.width, height: value.height }; };
    return { viewport: rect('.reader-viewport'), page: rect('.reader-page'), canvas: rect('canvas') };
  });
}
function samePdfGeometry(before, after) {
  for (const area of ['viewport', 'page', 'canvas']) for (const axis of ['x', 'y', 'width', 'height'])
    assert.ok(Math.abs(before[area][axis] - after[area][axis]) <= 1, 'Reader library overlay changed PDF ' + area + ' ' + axis);
}
async function ready(id) {
  await expect(panel(id)).toBeVisible();
  await expect(panel(id)).toHaveAttribute('data-reader-active', 'true');
  // This suite keeps its original single-page geometry assertions; continuous mode has its own native suite.
  const mode = reader(id).getByRole('combobox', { name: '阅读模式', exact: true });
  await expect(mode).toBeEnabled();
  if (await mode.inputValue() !== 'single') await mode.selectOption('single');
  await expect(reader(id).locator('.reader-page')).toHaveAttribute('aria-busy', 'false', { timeout: 30000 });
  await expect(reader(id).locator('.textLayer span').first()).toBeVisible({ timeout: 30000 });
  await expect(reader(id).locator('canvas')).toHaveCount(1);
  const canvas = await reader(id).locator('canvas').evaluate(element => ({ width: element.width, height: element.height }));
  assert.ok(canvas.width > 0 && canvas.height > 0, 'PDF.js must render a native canvas');
  await expect(workspace().locator('canvas')).toHaveCount(1);
}
async function switchTab(id) {
  await tab(id).click(); await expect(tab(id)).toHaveAttribute('aria-selected', 'true'); await ready(id);
  await expect(page.locator('.qidu-confirm')).toHaveCount(0);
}
async function goPage(id, value, count) {
  await expect(pageNumber(id)).toHaveAttribute('max', String(count));
  await pageNumber(id).fill(String(value)); await pageNumber(id).press('Enter');
  await expect(pageNumber(id)).toHaveValue(String(value)); await ready(id);
  await expect.poll(async () => (await snapshot()).papers.find(paper => paper.id === id)?.lastPage).toBe(value);
}
async function showNotes(id) {
  const target = button(id, '阅读笔记');
  if (await target.getAttribute('aria-expanded') !== 'true') await target.click();
  await expect(note(id)).toBeVisible();
}
async function showComments(id) {
  const target = button(id, '阅读批注');
  if (await target.getAttribute('aria-expanded') !== 'true') await target.click();
}
async function draftComment(id, text) {
  await ready(id);
  await reader(id).locator('.textLayer span').first().evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    element.closest('.textLayer').dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    document.dispatchEvent(new Event('selectionchange'));
  });
  await showComments(id);
  await expect(comment(id)).toBeVisible(); await comment(id).fill(text);
}
async function setSearch(id, term) {
  await panel(id).locator('.reader-viewport').focus(); await page.keyboard.press('Control+f');
  await expect(search(id)).toBeFocused(); await search(id).fill(term);
  await expect(reader(id).locator('.reader-search-mark')).not.toHaveCount(0);
}
async function blocksUnload() {
  return page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; });
}
async function returnLibrary() {
  const id = await activeId(); await button(id, '返回文献库').click();
  await expect(page.locator('.library-scene')).toBeVisible(); await expect(workspace()).toBeHidden();
  await expect(workspace()).toHaveAttribute('inert', ''); await expect(workspace().locator('canvas')).toHaveCount(0);
  await expect(workspace()).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('.qidu-confirm')).toHaveCount(0);
}
// Mutate the SAME saved note through the production library UI while its reader
// session remains mounted, rather than changing SQLite or calling a bridge mutator.
async function libraryNotesFor(paper) {
  await expect(page.locator('.library-scene')).toBeVisible();
  const row = page.locator('.paper-row[data-paper-id="' + paper.id + '"]');
  await expect(row.locator('.paper-select')).toBeEnabled(); await row.locator('.paper-select').click();
  const detail = page.locator('#library-details'); await expect(detail).toBeVisible();
  await expect(detail.locator('.detail-title h2')).toHaveText(paper.title);
  await detail.getByRole('tab', { name: '笔记', exact: true }).click();
  const editor = detail.locator('.notes-editor'); await expect(editor).toBeVisible();
  return editor;
}
async function libraryEditNote(paper, before, after) {
  const editor = await libraryNotesFor(paper);
  const card = editor.locator('.note-card').filter({ hasText: before }); await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: '编辑', exact: true }).click();
  await editor.getByLabel('编辑论文笔记', { exact: true }).fill(after);
  await editor.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect.poll(async () => (await snapshot()).notes.filter(item => item.paperId === paper.id && item.text === after).length).toBe(1);
  await expect(editor.locator('textarea')).toHaveValue(''); await expect(editor.locator('textarea')).toBeEnabled();
  return (await snapshot()).notes.find(item => item.paperId === paper.id && item.text === after);
}
async function libraryDeleteNote(paper, text) {
  const editor = await libraryNotesFor(paper);
  const card = editor.locator('.note-card').filter({ hasText: text }); await expect(card).toHaveCount(1);
  const removed = (await snapshot()).notes.find(item => item.paperId === paper.id && item.text === text); assert.ok(removed);
  await card.getByRole('button', { name: '删除', exact: true }).click();
  const dialog = page.locator('.qidu-confirm'); await expect(dialog).toContainText('删除笔记？');
  await dialog.getByRole('button', { name: '删除笔记', exact: true }).click(); await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await snapshot()).notes.some(item => item.id === removed.id)).toBe(false);
  await expect(card).toHaveCount(0); await expect(editor.locator('textarea')).toBeEnabled();
  return removed;
}
async function resumeReader(id) {
  await page.locator('.reader-resume').click(); await expect(workspace()).toBeVisible();
  await expect(tab(id)).toHaveAttribute('aria-selected', 'true'); await ready(id); await showNotes(id);
}
async function editReaderNote(id, text) {
  await showNotes(id);
  const item = panel(id).locator('.reader-note-list > li').filter({ hasText: text }); await expect(item).toHaveCount(1);
  await item.getByRole('button', { name: /^编辑笔记：/ }).click(); await expect(note(id)).toHaveValue(text);
}
async function saveReaderNote(id, text) {
  await note(id).fill(text); await panel(id).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect.poll(async () => (await snapshot()).notes.filter(item => item.paperId === id && item.text === text).length).toBe(1);
  await expect(note(id)).toBeEnabled(); await expect(panel(id).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true })).toBeDisabled();
  return (await snapshot()).notes.find(item => item.paperId === id && item.text === text);
}
async function confirmClose(accept) {
  const dialog = page.locator('.qidu-confirm'); await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('关闭阅读标签？');
  await dialog.getByRole('button', { name: accept ? '放弃并关闭' : '取消', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}
// The internal map is used only to retain the original production handler; all
// replacement/restoration uses the public ipcMain removeHandler/handle API.
async function injectIPC(channel, mode) {
  await app.evaluate(({ ipcMain }, { channel, mode }) => {
    const state = globalThis.__p2Reader;
    if (state.restores.has(channel)) throw new Error('IPC already wrapped: ' + channel);
    const original = Reflect.get(ipcMain, '_invokeHandlers')?.get(channel);
    if (typeof original !== 'function') throw new Error('Electron IPC test registry unavailable: ' + channel);
    let release; const gate = new Promise(done => { release = done; });
    const restore = () => { ipcMain.removeHandler(channel); ipcMain.handle(channel, original); state.restores.delete(channel); release(); };
    state.restores.set(channel, restore);
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args) => {
      state.ipcCalls.push({ channel, mode, args, at: new Date().toISOString() });
      if (mode === 'failure' || mode === 'failure-until-restored') {
        if (mode === 'failure') restore(); // Preserve all existing fail-next cases.
        throw new Error('P2 injected save failure: ' + channel);
      }
      await gate; return original(event, ...args);
    });
  }, { channel, mode });
}
async function restoreIPC(channel) {
  if (!app) return;
  await app.evaluate((_electron, channel) => {
    const restores = globalThis.__p2Reader?.restores;
    if (channel) restores?.get(channel)?.();
    else for (const restore of [...(restores?.values() ?? [])]) restore();
  }, channel);
}
// Existing 'failure' restores itself before throwing once; position flush retries need
// 'failure-until-restored' so navigation, both retries and background saves all fail.
async function positionFailureIPC(id) {
  return app.evaluate((_electron, id) => {
    const state = globalThis.__p2Reader;
    return { savePositionWrapped: state.restores.has('qidu:savePosition'), snapshotWrapped: state.restores.has('qidu:snapshot'),
      calls: state.ipcCalls.filter(call => call.channel === 'qidu:savePosition' && call.mode === 'failure-until-restored' && call.args[0] === id) };
  }, id);
}
async function goLivePage(id, value, count) {
  // Unlike goPage, do not wait for a successful database write while savePosition fails.
  // Current comes from the page-number input, never the first continuous overscan page.
  await expect(pageNumber(id)).toHaveAttribute('max', String(count));
  await pageNumber(id).fill(String(value)); await pageNumber(id).press('Enter');
  await expect(pageNumber(id)).toHaveValue(String(value)); await ready(id);
}
async function blockedPositionTransition(id, expected, savedBefore) {
  const notice = workspace().locator('.reader-workspace-notice');
  await expect(notice).toContainText('阅读位置保存失败'); await expect(notice).toContainText('标签与草稿已保留');
  await expect(workspace()).toBeVisible(); await expect(workspace()).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('.library-scene')).toBeHidden(); await expect(page.locator('[data-reader-tab]')).toHaveCount(2);
  await expect(tab(id)).toHaveAttribute('aria-selected', 'true'); assert.equal(await activeId(), id);
  await expect(pageNumber(id)).toHaveValue(String(expected.page));
  await expect(note(id)).toHaveValue(expected.note); await expect(note(id)).toBeEnabled();
  await expect(comment(id)).toHaveValue(expected.comment); await expect(comment(id)).toBeEnabled();
  for (const target of await page.locator('[data-reader-tab]').all()) await expect(target).toBeEnabled();
  for (const target of await page.locator('[data-reader-tab-close]').all()) await expect(target).toBeEnabled();
  await expect(button(id, '返回文献库')).toBeEnabled(); await expect(libraryToggle()).toBeEnabled();
  await expect(page.locator('.qidu-confirm')).toHaveCount(0); assert.equal(await blocksUnload(), true);
  const ipc = await positionFailureIPC(id);
  assert.equal(ipc.savePositionWrapped, true, 'Position failure must remain installed until explicit restoration');
  assert.equal(ipc.snapshotWrapped, false, 'Snapshot must remain the real, healthy production handler');
  assert.ok(ipc.calls.some(call => call.args[1] === expected.page), 'Live page must reach the actual main savePosition handler');
  const state = await snapshot(); const paper = state.papers.find(item => item.id === id);
  assert.equal(paper.lastPage, expected.seedPage, 'Rejected savePosition must leave the database at its older page');
  assert.deepEqual(state.notes, savedBefore.notes); assert.deepEqual(state.annotations, savedBefore.annotations);
  await verifySaved(state);
  return { activePaperId: id, livePage: Number(await pageNumber(id).inputValue()), databasePage: paper.lastPage,
    noteDraft: await note(id).inputValue(), commentDraft: await comment(id).inputValue(),
    workspaceBusy: await workspace().getAttribute('aria-busy'), enabledTabs: 2, enabledCloses: 2,
    returnEnabled: true, libraryToggleEnabled: true, unloadProtected: true, notice: await notice.innerText(),
    snapshotHealthy: true, snapshotWrapped: ipc.snapshotWrapped, savePositionWrapped: ipc.savePositionWrapped,
    failedPositionCalls: ipc.calls.length, savedNotes: state.notes.length, savedAnnotations: state.annotations.length };
}
async function continuousForExit(id) {
  await reader(id).getByRole('combobox', { name: '阅读模式', exact: true }).selectOption('continuous');
  await expect(panel(id).locator('[data-continuous-pages]')).toBeVisible();
  await expect.poll(() => panel(id).locator('.reader-continuous-page .reader-page[aria-busy="true"]').count()).toBe(0);
}
async function frozenExitScroll(id, expectedPage, previousFailureCalls) {
  const viewport = panel(id).locator('.reader-viewport');
  await expect(viewport).toHaveAttribute('inert', '');
  const before = await viewport.evaluate(element => ({ top: element.scrollTop, overflow: getComputedStyle(element).overflowY }));
  assert.equal(before.overflow, 'hidden');
  const bounds = await viewport.boundingBox(); assert.ok(bounds);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, 2600);
  const attempted = await viewport.evaluate(element => {
    const target = element.scrollTop > 500 ? 0 : element.scrollHeight - element.clientHeight;
    element.scrollTop = target; element.dispatchEvent(new Event('scroll'));
    return target;
  });
  await viewport.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const after = await viewport.evaluate(element => element.scrollTop);
  assert.ok(Math.abs(attempted - before.top) > 100, 'Script must attempt a real cross-page scroll');
  assert.ok(Math.abs(after - before.top) <= 1, 'Exit must restore the frozen scroll anchor');
  await expect(pageNumber(id)).toHaveValue(String(expectedPage));
  const postFlushFailedWrites = (await positionFailureIPC(id)).calls.length - previousFailureCalls;
  assert.equal(postFlushFailedWrites, 0, 'No position writes may start after flush while snapshot is pending');
  return { livePage: expectedPage, frozenOffset: before.top, attemptedOffset: attempted, restoredOffset: after,
    inert: true, overflowHidden: true, wheelDelta: 2600, scriptScrollRejected: true, postFlushFailedWrites: 0 };
}
async function pendingGate(id, otherId, channel) {
  await expect.poll(async () => app.evaluate((_electron, { channel, id }) => globalThis.__p2Reader.ipcCalls.filter(call => call.channel === channel && call.mode === 'delay' && (channel === 'qidu:saveNote' ? call.args[0] : call.args[0]?.paperId) === id).length, { channel, id })).toBeGreaterThan(0);
  const tabs = page.locator('[data-reader-tab]'); const closes = page.locator('[data-reader-tab-close]');
  const sidebarVisible = await readerLibrary().isVisible(); let disabledLibraryPapers = 0;
  if (sidebarVisible) {
    const entries = await libraryPapers().all(); assert.ok(entries.length > 0);
    for (const target of entries) { await expect(target).toBeDisabled(); await target.evaluate(element => element.click()); }
    disabledLibraryPapers = entries.length;
  }
  for (const target of await tabs.all()) await expect(target).toBeDisabled();
  for (const target of await closes.all()) await expect(target).toBeDisabled();
  await expect(button(id, '返回文献库')).toBeDisabled();
  assert.equal(await blocksUnload(), true, 'Pending save must protect native unload');
  await tab(otherId).evaluate(element => element.click());
  await closeTab(id).evaluate(element => element.click());
  await button(id, '返回文献库').evaluate(element => element.click());
  await tab(id).focus(); await page.keyboard.press('ArrowRight');
  assert.equal(await activeId(), id);
  await expect(workspace()).toBeVisible(); await expect(page.locator('[data-reader-tab]')).toHaveCount(2);
  await expect(page.locator('.qidu-confirm')).toHaveCount(0);
  return { activePaper: id, blockedSwitchTo: otherId, disabledTabs: await tabs.count(), disabledCloses: await closes.count(), sidebarVisible, disabledLibraryPapers, unloadProtected: true };
}
async function retained(id, expected) {
  await expect(pageNumber(id)).toHaveValue(String(expected.page));
  await expect(zoom(id)).toHaveValue('custom');
  await expect(zoom(id).locator('option:checked')).toHaveText(expected.zoom);
  await expect(search(id)).toHaveValue(expected.search);
  await showNotes(id); await expect(note(id)).toHaveValue(expected.note);
  await showComments(id); await expect(comment(id)).toHaveValue(expected.comment);
  await ready(id);
  return { paperId: id, ...expected };
}
async function verifySaved(state) {
  assert.equal(state.notes.length, 2); assert.equal(state.annotations.length, 2);
  for (const [paper, text, body, pageValue] of [[primary[0], NOTE_A, COMMENT_A, 2], [primary[1], NOTE_B, COMMENT_B, 4]]) {
    const notes = state.notes.filter(item => item.paperId === paper.id);
    const annotations = state.annotations.filter(item => item.paperId === paper.id);
    assert.equal(notes.length, 1); assert.equal(notes[0].text, text);
    assert.equal(annotations.length, 1); assert.equal(annotations[0].comment, body);
    assert.equal(annotations[0].page, pageValue); assert.equal(annotations[0].sha256, paper.sha256);
    assert.ok(annotations[0].quote.includes('document ' + (paper.id === primary[0].id ? 'A' : 'B')));
    assert.ok(annotations[0].rects.length > 0);
    assert.ok(annotations[0].rects.every(rect => rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 && rect.x + rect.width <= 1.00001 && rect.y + rect.height <= 1.00001));
  }
}
async function sqliteEvidence() {
  const { DatabaseSync } = await import('node:sqlite');
  const path = join(dataDir, 'library', 'library.sqlite'); const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = {};
    for (const name of ['papers', 'notes', 'annotations']) tables[name] = db.prepare('SELECT payload FROM ' + name).all().map(row => JSON.parse(row.payload));
    await verifySaved(tables);
    assert.equal(tables.papers.find(paper => paper.id === primary[0].id).lastPage, 2);
    assert.equal(tables.papers.find(paper => paper.id === primary[1].id).lastPage, 4);
    return { path, sha256: sha256(await readFile(path)), counts: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])), rows: tables };
  } finally { db.close(); }
}
async function hashEvidence() {
  const evidence = [];
  for (const fixture of fixtures) {
    const sourceAfter = sha256(await readFile(fixture.path));
    assert.equal(sourceAfter, fixture.sha256, 'Generated source PDF changed: ' + fixture.letter);
    const stored = (await snapshot()).papers.find(paper => paper.sha256 === fixture.sha256);
    const managedPath = stored ? join(dataDir, 'library', 'objects', fixture.sha256 + '.pdf') : undefined;
    const managedHash = managedPath ? sha256(await readFile(managedPath)) : undefined;
    if (managedPath) assert.equal(managedHash, fixture.sha256, 'Managed original PDF changed');
    evidence.push({ letter: fixture.letter, source: fixture.path, before: fixture.sha256, sourceAfter, managedPath, managedHash });
  }
  return evidence;
}

await mkdir(reportDir, { recursive: true });
// A report can only become passed after every check and cleanup have completed.
await persist();
try {
  await check('generated-fixtures-and-isolation', async () => {
    slot = await acquireNativeSlot(runId); report.cleanup.nativeSlot = { path: slot.path, owner: slot.owner, acquired: true, released: false };
    isolation = await makeIsolation(runId); isolatedRoot = isolation.root; dataDir = isolation.dataDir; chromiumDir = isolation.chromiumDir;
    bootstrap = await writeLegacyBootstrap(isolatedRoot);
    report.isolatedRoot = isolatedRoot; report.dataDir = dataDir; report.chromiumDir = chromiumDir;
    for (const letter of 'ABCDEFGHI') {
      const count = letter === 'A' ? 3 : letter === 'B' ? 4 : 2;
      const bytes = fixturePdf(letter, count); const path = join(isolatedRoot, 'p2-reader-' + letter.toLowerCase() + '.pdf');
      await writeFile(path, bytes, { flag: 'wx' }); fixtures.push({ letter, path, pageCount: count, sha256: sha256(bytes), bytes: bytes.length });
    }
    assert.equal(new Set(fixtures.map(item => item.sha256)).size, 9);
    report.fixtures = fixtures; return { generatedPdfs: fixtures.length, distinctHashes: 9, primaryPageCounts: [3, 4], isolatedRoot };
  });
  await check('native-production-bridge', async () => {
    const native = await launch();
    assert.deepEqual(await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process })), { require: 'undefined', process: 'undefined' });
    await expect(workspace()).toHaveCount(1); await expect(workspace()).toBeHidden();
    assert.equal((await snapshot()).papers.length, 0, 'Fresh isolated profile must start empty');
    return native;
  });
  await check('import-distinct-multipage-pdfs', async () => {
    await importPdfs(fixtures.slice(0, 2), 2);
    const state = await snapshot();
    primary = fixtures.slice(0, 2).map(fixture => state.papers.find(paper => paper.sha256 === fixture.sha256));
    assert.ok(primary.every(Boolean));
    assert.deepEqual(primary.map(paper => paper.pageCount), [3, 4]);
    assert.notEqual(primary[0].id, primary[1].id); assert.notEqual(primary[0].sha256, primary[1].sha256);
    report.readerLibraryTopic = await page.evaluate(async id => {
      const topic = await window.qidu.createCollection('Reader library isolated smoke topic');
      await window.qidu.updatePaper(id, { collectionId: topic.id, tags: ['reader-library-beta-tag'] }); return topic;
    }, primary[1].id);
    // No reader exists yet: refresh the renderer once to load API-created fixture metadata.
    await page.reload(); await expect(page.locator('.library-scene')).toBeVisible();
    const fixtureState = await snapshot();
    primary = fixtures.slice(0, 2).map(fixture => fixtureState.papers.find(paper => paper.sha256 === fixture.sha256));
    report.primaryPapers = primary; return { papers: primary, fixtureTopic: report.readerLibraryTopic, fixtureTag: 'reader-library-beta-tag' };
  });
  const A = primary[0].id; const B = primary[1].id;
  await check('first-reader-state-and-hidden-unload', async () => {
    await openPaper(primary[0], 1); await goPage(A, 2, 3); await zoom(A).selectOption('0.75');
    await setSearch(A, 'alpha'); await showNotes(A); await note(A).fill(NOTE_A); await draftComment(A, COMMENT_A);
    assert.equal(await blocksUnload(), true);
    await shot('01-alpha-drafts'); await returnLibrary();
    assert.equal(await blocksUnload(), true, 'Hidden reader drafts must protect native unload');
    const before = await workspace().locator('[aria-label="文内搜索"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-expanded')));
    await page.getByLabel('检索文献、笔记和批注', { exact: true }).focus(); await page.keyboard.press('Control+f');
    const hiddenFocused = await page.evaluate(() => !!document.activeElement?.closest('[data-reader-workspace]'));
    assert.equal(hiddenFocused, false, 'Hidden readers must not capture Ctrl+F');
    assert.deepEqual(await workspace().locator('[aria-label="文内搜索"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-expanded'))), before);
    await page.keyboard.press('Escape');
    return { hiddenUnloadProtected: true, hiddenCanvasCount: 0, hiddenCtrlFCaptured: false, retainedTabs: 1 };
  });
  await check('duplicate-open-keeps-one-tab', async () => {
    await openPaper(primary[0], 1);
    const evidence = await retained(A, { page: 2, zoom: '75%', search: 'alpha', note: NOTE_A, comment: COMMENT_A });
    await returnLibrary(); return evidence;
  });
  await check('reader-library-search-filter-and-dismiss', async () => {
    await openPaper(primary[0], 1);
    await expect(readerLibrary()).toBeHidden(); await expect(libraryToggle()).toHaveAttribute('aria-label', '打开文献');
    await expect(libraryToggle()).toHaveAttribute('aria-expanded', 'false');
    await showReaderLibrary(); await expect(librarySearch()).toBeFocused(); await expect(libraryTopic()).toHaveValue('');
    // Exercise the same native focus targets used by delayed PDF and search effects.
    for (const target of [panel(A).locator('.reader-viewport'), search(A)]) {
      await target.evaluate(element => element.focus({ preventScroll: true }));
      await expect(readerLibrary()).toBeVisible(); await expect(librarySearch()).toBeFocused();
    }
    await page.keyboard.press('Control+f'); await expect(readerLibrary()).toBeVisible(); await expect(librarySearch()).toBeFocused();
    await expect(libraryTopic().locator('option:checked')).toContainText('全部'); await expect(libraryPapers()).toHaveCount(2);
    await expect(libraryPaper(A)).toHaveAttribute('data-current', 'true');
    await expect(readerLibrary().locator('[aria-selected]')).toHaveCount(0);
    await librarySearch().fill(primary[0].title); await expect(libraryPapers()).toHaveCount(1); await expect(libraryPaper(A)).toBeVisible();
    const authorQuery = primary[0].authors.trim();
    if (authorQuery) { await librarySearch().fill(authorQuery); await expect(libraryPaper(A)).toBeVisible(); }
    await librarySearch().fill(primary[1].filename); await expect(libraryPapers()).toHaveCount(1); await expect(libraryPaper(B)).toBeVisible();
    await librarySearch().fill('reader-library-beta-tag'); await expect(libraryPapers()).toHaveCount(1); await expect(libraryPaper(B)).toBeVisible();
    await librarySearch().fill(''); await libraryTopic().selectOption(report.readerLibraryTopic.id);
    await expect(libraryPapers()).toHaveCount(1); await expect(libraryPaper(B)).toBeVisible();
    await libraryTopic().selectOption('unfiled'); await expect(libraryPapers()).toHaveCount(1); await expect(libraryPaper(A)).toBeVisible();
    await libraryTopic().selectOption(''); await expect(libraryPapers()).toHaveCount(2);
    await librarySearch().fill('reader-library-no-match-7df472'); await expect(libraryPapers()).toHaveCount(0);
    await expect(readerLibrary()).toContainText('没有匹配的文献'); await shot('17-reader-library-empty');
    await librarySearch().press('Escape'); await expect(readerLibrary()).toBeHidden(); await expect(libraryToggle()).toBeFocused();
    await retained(A, { page: 2, zoom: '75%', search: 'alpha', note: NOTE_A, comment: COMMENT_A });
    return { defaultClosed: true, currentMarker: 'data-current', ariaSelectedOnListButtons: false, titleQuery: primary[0].title,
      authorQuery: authorQuery || null, filenameQuery: primary[1].filename, noMatch: true, escapeReturnedFocus: true, backgroundFocusBlocked: ['PDF viewport', 'PDF search input'], ctrlFFocusedSidebarSearch: true,
      tagQuery: 'reader-library-beta-tag', topic: { defaultSelected: 'all', isolatedTopic: report.readerLibraryTopic, topicOnlyB: true, unfiledOnlyA: true }, draftPreserved: true };
  });
  await check('reader-library-direct-open-and-session-retention', async () => {
    await openReaderLibraryPaper(primary[1], 2);
    await expect(panel(A)).toBeHidden(); await expect(panel(A)).toHaveAttribute('inert', '');
    await expect(panel(A).locator('canvas')).toHaveCount(0); assert.equal(await blocksUnload(), true);
    await showReaderLibrary(); await librarySearch().fill(''); await expect(libraryPaper(B)).toHaveAttribute('data-current', 'true');
    await librarySearch().press('Escape');
    await openReaderLibraryPaper(primary[0], 2);
    const restored = await retained(A, { page: 2, zoom: '75%', search: 'alpha', note: NOTE_A, comment: COMMENT_A });
    await expect(tab(A)).toHaveCount(1); await expect(tab(B)).toHaveCount(1); await shot('18-reader-library-restored-alpha');
    return { directlyOpened: B, directlyReopened: A, tabCount: 2, duplicateTabs: 0, newTabFocused: true,
      sidebarCollapsedAfterEachChoice: true, librarySceneShown: false, restored };
  });
  await check('second-reader-state', async () => {
    await openReaderLibraryPaper(primary[1], 2); await goPage(B, 4, 4); await zoom(B).selectOption('1.25');
    await setSearch(B, 'beta'); await showNotes(B); await note(B).fill(NOTE_B); await draftComment(B, COMMENT_B);
    await shot('02-beta-drafts');
    return { paperId: B, page: 4, pageCount: 4, zoom: '125%', search: 'beta', note: NOTE_B, comment: COMMENT_B };
  });
  await check('roundtrip-retains-both-drafts-and-reader-state', async () => {
    const evidence = [];
    await switchTab(A); evidence.push(await retained(A, { page: 2, zoom: '75%', search: 'alpha', note: NOTE_A, comment: COMMENT_A }));
    await expect(panel(B)).toBeHidden(); await expect(panel(B)).toHaveAttribute('inert', ''); await expect(panel(B).locator('canvas')).toHaveCount(0);
    assert.equal(await blocksUnload(), true);
    await switchTab(B); evidence.push(await retained(B, { page: 4, zoom: '125%', search: 'beta', note: NOTE_B, comment: COMMENT_B }));
    await switchTab(A); await retained(A, { page: 2, zoom: '75%', search: 'alpha', note: NOTE_A, comment: COMMENT_A });
    await shot('03-roundtrip-alpha'); return evidence;
  });
  await check('pending-note-save-gate', async () => {
    await showNotes(A); await showReaderLibrary(); await librarySearch().fill(''); await libraryTopic().selectOption('');
    await injectIPC('qidu:saveNote', 'delay');
    // Inject the production save handler while the overlay is open, including when reader content is inert.
    // This isolates the pending-save gate; it does not model a user clicking content behind the overlay.
    await panel(A).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true }).evaluate(element => element.click());
    await expect(note(A)).toBeDisabled(); const evidence = await pendingGate(A, B, 'qidu:saveNote');
    assert.equal(evidence.sidebarVisible, true); assert.equal(evidence.disabledLibraryPapers, 2);
    evidence.trigger = 'Programmatic production-save click with sidebar pre-opened; pending-gate injection, not background user interaction.';
    assert.equal((await snapshot()).notes.length, 0); await shot('04-pending-note');
    await restoreIPC('qidu:saveNote');
    await expect.poll(async () => (await snapshot()).notes.length).toBe(1); await expect(note(A)).toBeEnabled();
    assert.equal((await snapshot()).notes[0].paperId, A);
    await expect(libraryPaper(B)).toBeEnabled(); await librarySearch().press('Escape'); await expect(readerLibrary()).toBeHidden();
    return evidence;
  });
  await check('pending-comment-save-gate', async () => {
    await showComments(A); await expect(comment(A)).toHaveValue(COMMENT_A);
    await injectIPC('qidu:addAnnotation', 'delay'); await button(A, '保存评论').click();
    await expect(comment(A)).toBeDisabled(); const evidence = await pendingGate(A, B, 'qidu:addAnnotation');
    assert.equal((await snapshot()).annotations.length, 0); await restoreIPC('qidu:addAnnotation');
    await expect.poll(async () => (await snapshot()).annotations.length).toBe(1);
    await expect(comment(A)).toHaveCount(0); return evidence;
  });
  await check('note-save-failure-retains-draft', async () => {
    await switchTab(B); await showNotes(B); await expect(note(B)).toHaveValue(NOTE_B);
    await injectIPC('qidu:saveNote', 'failure'); await panel(B).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true }).click();
    await expect(panel(B).locator('.reader-note-error:not([data-reader-note-conflict])')).toContainText('P2 injected save failure');
    await expect(note(B)).toHaveValue(NOTE_B); await expect(note(B)).toBeEnabled();
    assert.equal((await snapshot()).notes.length, 1); assert.equal(await blocksUnload(), true); await shot('05-note-failure-retains-draft');
    await injectIPC('qidu:saveNote', 'delay');
    await panel(B).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true }).click();
    const pendingRetry = await pendingGate(B, A, 'qidu:saveNote');
    assert.equal((await snapshot()).notes.length, 1); await restoreIPC('qidu:saveNote');
    await expect.poll(async () => (await snapshot()).notes.length).toBe(2);
    return { retainedDraft: NOTE_B, notesAfterFailure: 1, notesAfterRetry: 2, paperId: B, pendingRetry };
  });
  await check('comment-save-failure-retains-draft', async () => {
    await showComments(B); await expect(comment(B)).toHaveValue(COMMENT_B);
    await injectIPC('qidu:addAnnotation', 'failure'); await button(B, '保存评论').click();
    await expect(panel(B).locator('.reader-alert')).toContainText('P2 injected save failure');
    await expect(comment(B)).toHaveValue(COMMENT_B); await expect(comment(B)).toBeEnabled();
    assert.equal((await snapshot()).annotations.length, 1); assert.equal(await blocksUnload(), true);
    await button(B, '保存评论').click(); await expect.poll(async () => (await snapshot()).annotations.length).toBe(2);
    await expect(comment(B)).toHaveCount(0); await expect.poll(blocksUnload).toBe(false);
    return { retainedDraft: COMMENT_B, annotationsAfterFailure: 1, annotationsAfterRetry: 2, paperId: B };
  });
  await check('saved-data-bound-to-paper-and-hash', async () => {
    expectedSaved = await snapshot(); await verifySaved(expectedSaved);
    await writeFile(join(reportDir, 'snapshot-before-restart.json'), JSON.stringify(expectedSaved, null, 2) + '\n');
    return { notes: expectedSaved.notes, annotations: expectedSaved.annotations, pages: expectedSaved.papers.map(paper => ({ id: paper.id, page: paper.lastPage, pageCount: paper.pageCount })) };
  });
  await check('dirty-close-cancel-and-confirm', async () => {
    await showNotes(B); await note(B).fill('P2 discarded B note edit must never replace saved B note');
    await draftComment(B, 'P2 discarded B comment must never be written to A or B');
    await closeTab(B).click(); await confirmClose(false);
    await expect(tab(B)).toHaveCount(1); await expect(note(B)).toHaveValue('P2 discarded B note edit must never replace saved B note');
    await expect(comment(B)).toHaveValue('P2 discarded B comment must never be written to A or B');
    await closeTab(B).click(); await confirmClose(true);
    await expect(tab(B)).toHaveCount(0); await expect(tab(A)).toHaveAttribute('aria-selected', 'true'); await ready(A);
    await verifySaved(await snapshot()); await expect.poll(blocksUnload).toBe(false);
    return { cancelRetainedDraft: true, confirmRemovedOnlyB: true, savedBNoteUnchanged: true };
  });
  await check('last-close-returns-library', async () => {
    await closeTab(A).click(); await expect(page.locator('[data-reader-tab]')).toHaveCount(0);
    await expect(workspace()).toBeHidden(); await expect(page.locator('.library-scene')).toBeVisible();
    await expect(workspace().locator('canvas')).toHaveCount(0); await expect(page.locator('.qidu-confirm')).toHaveCount(0);
    assert.equal(await blocksUnload(), false); await shot('06-last-close-library');
    return { tabs: 0, scene: 'library', unloadProtected: false };
  });
  await check('restart-persisted-notes-annotations-and-positions', async () => {
    await stopApp('restart-persistence-check'); const sqlite = await sqliteEvidence();
    await launch(); const reopened = await snapshot(); await verifySaved(reopened);
    assert.deepEqual(reopened.notes, expectedSaved.notes); assert.deepEqual(reopened.annotations, expectedSaved.annotations);
    assert.equal(reopened.papers.find(paper => paper.id === A).lastPage, 2);
    assert.equal(reopened.papers.find(paper => paper.id === B).lastPage, 4);
    await openPaper(primary[0], 1); await expect(pageNumber(A)).toHaveValue('2'); await returnLibrary();
    await openPaper(primary[1], 2); await expect(pageNumber(B)).toHaveValue('4'); await shot('07-restart-beta');
    await returnLibrary(); return { sqlite, reopenedNotes: reopened.notes, reopenedAnnotations: reopened.annotations, pages: { A: 2, B: 4 } };
  });
  await check('library-edited-note-conflict-retains-draft', async () => {
    const saved = (await snapshot()).notes.find(item => item.paperId === A); assert.equal(saved.text, NOTE_A);
    const readerDraft = 'P2 ALPHA retained reader edit must not overwrite the newer library version.';
    const libraryVersion = 'P2 ALPHA newer library version of the SAME saved note.';
    const libraryDraft = 'P2 ALPHA unsaved LIBRARY draft must survive a cancelled resume.';
    await openPaper(primary[0], 2); await editReaderNote(A, NOTE_A); await note(A).fill(readerDraft);
    await returnLibrary(); const changed = await libraryEditNote(primary[0], NOTE_A, libraryVersion);
    assert.equal(changed.id, saved.id, 'Library must edit the same note ID retained by the reader');
    const libraryEditor = page.locator('#library-details .notes-editor'); await libraryEditor.locator('textarea').fill(libraryDraft);
    await page.locator('.reader-resume').click();
    const dialog = page.locator('.qidu-confirm'); await expect(dialog).toContainText('放弃未保存的修改？');
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); await expect(dialog).toHaveCount(0);
    await expect(page.locator('.library-scene')).toBeVisible(); await expect(workspace()).toBeHidden();
    await expect(libraryEditor.locator('textarea')).toHaveValue(libraryDraft);
    await page.locator('.reader-resume').click(); await expect(dialog).toContainText('放弃未保存的修改？');
    await dialog.getByRole('button', { name: '放弃修改', exact: true }).click(); await expect(dialog).toHaveCount(0);
    await expect(workspace()).toBeVisible(); await ready(A); await showNotes(A); await expect(note(A)).toHaveValue(readerDraft);
    const conflict = panel(A).locator('[data-reader-note-conflict]');
    await expect(conflict).toHaveAttribute('role', 'alert'); await expect(conflict).toHaveAttribute('aria-label', '笔记版本冲突');
    await expect(conflict).toContainText('已有新的已存版本');
    await expect(panel(A).locator('[data-reader-note-save-as-new]')).toBeEnabled();
    const beforeRejectedSave = (await snapshot()).notes;
    await panel(A).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true }).click();
    await expect(panel(A).locator('.reader-note-error:not([data-reader-note-conflict])')).toContainText('无法直接覆盖');
    await expect(note(A)).toHaveValue(readerDraft); assert.deepEqual((await snapshot()).notes, beforeRejectedSave);
    assert.equal(await blocksUnload(), true); await shot('10-note-changed-conflict');
    await panel(A).locator('[data-reader-note-load-latest]').click(); await expect(dialog).toContainText('放弃未保存的笔记？');
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); await expect(dialog).toHaveCount(0);
    await expect(note(A)).toHaveValue(readerDraft); assert.deepEqual((await snapshot()).notes, beforeRejectedSave);
    await panel(A).locator('[data-reader-note-load-latest]').click(); await expect(dialog).toContainText('放弃未保存的笔记？');
    await dialog.getByRole('button', { name: '放弃修改', exact: true }).click(); await expect(dialog).toHaveCount(0);
    await expect(note(A)).toHaveValue(libraryVersion); await expect(conflict).toHaveCount(0);
    await expect(panel(A).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true })).toBeDisabled();
    assert.equal(await blocksUnload(), false, 'Confirmed library draft discard must reset the library editor dirty state');
    const restored = await saveReaderNote(A, NOTE_A); assert.equal(restored.id, saved.id); await verifySaved(await snapshot());
    return { paperId: A, noteId: saved.id, libraryVersion, retainedReaderDraft: readerDraft, rejectedSaveChangedRows: 0,
      libraryResume: { cancelRetainedDraft: libraryDraft, confirmedDiscardPreservedReaderSession: true, unloadCleanAfterDiscard: true },
      loadLatest: { cancelRetainedReaderDraft: true, confirmLoadedVersion: libraryVersion }, canonicalNotesRestored: 2 };
  });
  await check('clean-reader-note-syncs-library-update-and-delete', async () => {
    const before = (await snapshot()).notes.find(item => item.paperId === A); assert.equal(before.text, NOTE_A);
    const libraryVersion = 'P2 ALPHA clean reader editor must track this library-only update.';
    await expect(note(A)).toHaveValue(NOTE_A); await returnLibrary();
    const changed = await libraryEditNote(primary[0], NOTE_A, libraryVersion); assert.equal(changed.id, before.id);
    await resumeReader(A); await expect(page.locator('.qidu-confirm')).toHaveCount(0); await expect(note(A)).toHaveValue(libraryVersion);
    await expect(panel(A).locator('[data-reader-note-conflict]')).toHaveCount(0);
    await expect(panel(A).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true })).toBeDisabled();
    assert.equal(await blocksUnload(), false);
    await returnLibrary(); const removed = await libraryDeleteNote(primary[0], libraryVersion); assert.equal(removed.id, before.id);
    await resumeReader(A); await expect(page.locator('.qidu-confirm')).toHaveCount(0); await expect(note(A)).toHaveValue('');
    await expect(panel(A).locator('.reader-note-list > li')).toHaveCount(0);
    await expect(panel(A).locator('[data-reader-note-conflict]')).toHaveCount(0);
    await expect(panel(A).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true })).toBeDisabled();
    assert.equal(await blocksUnload(), false); await shot('11-clean-note-after-delete');
    const restored = await saveReaderNote(A, NOTE_A); assert.notEqual(restored.id, before.id); await verifySaved(await snapshot());
    return { paperId: A, originalNoteId: before.id, updatedCleanText: libraryVersion, deletedCleanEditorText: '',
      conflictShown: false, unloadProtectedWhileClean: false, restoredNewNoteId: restored.id, canonicalNotesRestored: 2 };
  });
  await check('library-deleted-note-does-not-resurrect', async () => {
    const before = await snapshot(); const original = before.notes.find(item => item.paperId === B); assert.equal(original.text, NOTE_B);
    const otherNotes = before.notes.filter(item => item.paperId === A);
    const readerDraft = 'P2 BETA orphaned reader draft must be saved only as a NEW note.';
    await switchTab(B); await editReaderNote(B, NOTE_B); await note(B).fill(readerDraft);
    await returnLibrary(); const removed = await libraryDeleteNote(primary[1], NOTE_B); assert.equal(removed.id, original.id);
    await resumeReader(B); await expect(note(B)).toHaveValue(readerDraft);
    const conflict = panel(B).locator('[data-reader-note-conflict]'); await expect(conflict).toContainText('原笔记已删除');
    await expect(panel(B).locator('[data-reader-note-load-latest]')).toHaveCount(0);
    await expect(panel(B).locator('[data-reader-note-save-as-new]')).toBeEnabled();
    await panel(B).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true }).click();
    await expect(panel(B).locator('.reader-note-error:not([data-reader-note-conflict])')).toContainText('无法把旧草稿保存回原笔记'); await expect(note(B)).toHaveValue(readerDraft);
    const rejected = await snapshot(); assert.equal(rejected.notes.length, 1); assert.equal(rejected.notes.some(item => item.id === original.id), false);
    assert.deepEqual(rejected.notes, otherNotes); assert.equal(await blocksUnload(), true); await shot('12-note-deleted-conflict');
    await injectIPC('qidu:saveNote', 'failure'); await panel(B).locator('[data-reader-note-save-as-new]').click();
    await expect(panel(B).locator('.reader-note-error:not([data-reader-note-conflict])')).toContainText('P2 injected save failure');
    await expect(note(B)).toHaveValue(readerDraft); await expect(note(B)).toBeEnabled();
    assert.deepEqual((await snapshot()).notes, otherNotes); await expect(conflict).toBeVisible();
    await panel(B).locator('[data-reader-note-save-as-new]').click();
    await expect.poll(async () => (await snapshot()).notes.filter(item => item.paperId === B && item.text === readerDraft).length).toBe(1);
    await expect(note(B)).toBeEnabled(); await expect(conflict).toHaveCount(0);
    await expect(panel(B).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true })).toBeDisabled();
    const recovered = (await snapshot()).notes.find(item => item.paperId === B); assert.notEqual(recovered.id, original.id);
    assert.equal(recovered.text, readerDraft); assert.deepEqual((await snapshot()).notes.filter(item => item.paperId === A), otherNotes);
    assert.equal(await blocksUnload(), false);
    const restored = await saveReaderNote(B, NOTE_B); assert.equal(restored.id, recovered.id);
    assert.equal((await snapshot()).notes.some(item => item.id === original.id), false); await verifySaved(await snapshot());
    return { paperId: B, deletedNoteId: original.id, retainedDraft: readerDraft, rejectedSaveResurrected: false,
      saveAsNewFailureRetainedDraft: true, saveAsNewNoteId: recovered.id, savedOnlyToPaper: B, otherPaperUnchanged: true, canonicalNotesRestored: 2 };
  });
  await check('save-position-failure-blocks-close-and-retry-reopens-database-page', async () => {
    const noteDraft = 'P2 BETA live position failure must retain this unsaved close draft.';
    const commentDraft = 'P2 BETA live position failure must retain this unsaved close comment.';
    await goPage(B, 1, 4); await returnLibrary(); await resumeReader(B);
    const savedBefore = await snapshot(); assert.equal(savedBefore.papers.find(item => item.id === B).lastPage, 1);
    const attempts = []; let failedIPC;
    report.checks.at(-1).evidence = { paperId: B, seededDatabasePage: 1, targetLivePage: 4, failureMode: 'failure-until-restored', attempts };
    await persist();
    await injectIPC('qidu:savePosition', 'failure-until-restored');
    try {
      const beforeNavigation = (await positionFailureIPC(B)).calls.length;
      await goLivePage(B, 4, 4);
      await expect.poll(async () => (await positionFailureIPC(B)).calls.length).toBeGreaterThan(beforeNavigation);
      await showNotes(B); await note(B).fill(noteDraft); await draftComment(B, commentDraft);
      for (let attempt = 1; attempt <= 2; attempt++) {
        const beforeClose = (await positionFailureIPC(B)).calls.length;
        await closeTab(B).click(); await confirmClose(true);
        await expect.poll(async () => (await positionFailureIPC(B)).calls.length).toBeGreaterThan(beforeClose);
        const blocked = await blockedPositionTransition(B, { page: 4, seedPage: 1, note: noteDraft, comment: commentDraft }, savedBefore);
        assert.ok(blocked.failedPositionCalls > beforeClose, 'Every confirmed close must reach the failing main handler');
        attempts.push({ attempt, confirmedDiscard: true, ...blocked, screenshot: await shot('21-position-close-blocked-' + attempt) });
        report.checks.at(-1).evidence.mainFailureCalls = (await positionFailureIPC(B)).calls; await persist();
      }
      failedIPC = await positionFailureIPC(B);
    } finally { await restoreIPC('qidu:savePosition'); }
    const restoredIPC = await positionFailureIPC(B);
    assert.equal(restoredIPC.savePositionWrapped, false); assert.equal(restoredIPC.snapshotWrapped, false);
    await closeTab(B).click(); await confirmClose(true);
    await expect(tab(B)).toHaveCount(0); await expect(page.locator('[data-reader-tab]')).toHaveCount(1);
    await expect(workspace()).toHaveAttribute('aria-busy', 'false'); await expect(tab(A)).toHaveAttribute('aria-selected', 'true'); await ready(A);
    const afterRetry = await snapshot(); assert.equal(afterRetry.papers.find(item => item.id === B).lastPage, 4);
    assert.deepEqual(afterRetry.notes, savedBefore.notes); assert.deepEqual(afterRetry.annotations, savedBefore.annotations);
    await returnLibrary(); await openPaper(primary[1], 2); await expect(pageNumber(B)).toHaveValue('4');
    await showNotes(B); await expect(note(B)).not.toHaveValue(noteDraft); await expect(comment(B)).toHaveCount(0);
    const reopened = await snapshot(); assert.equal(reopened.papers.find(item => item.id === B).lastPage, 4); await verifySaved(reopened);
    return { paperId: B, seededDatabaseAndParentPage: 1, targetLivePage: 4, failureMode: 'failure-until-restored', attempts,
      mainFailureCalls: failedIPC.calls, restoredProductionHandler: !restoredIPC.savePositionWrapped, snapshotNeverWrapped: true,
      retryClosedOnlyB: true, databasePageAfterRetry: 4, freshTabReopenedPage: Number(await pageNumber(B).inputValue()),
      freshTabHasDiscardedDrafts: false, savedNotesAndAnnotationsUnchanged: true, screenshot: await shot('22-position-close-reopened-beta') };
  });
  await check('save-position-failure-blocks-return-and-retry-preserves-drafts', async () => {
    const noteDraft = 'P2 ALPHA live position failure must retain this unsaved return draft.';
    const commentDraft = 'P2 ALPHA live position failure must retain this unsaved return comment.';
    await switchTab(A); await goPage(A, 1, 3); await returnLibrary(); await resumeReader(A);
    const savedBefore = await snapshot(); assert.equal(savedBefore.papers.find(item => item.id === A).lastPage, 1);
    const attempts = []; let failedIPC;
    report.checks.at(-1).evidence = { paperId: A, seededDatabasePage: 1, targetLivePage: 2, failureMode: 'failure-until-restored', attempts };
    await persist();
    await injectIPC('qidu:savePosition', 'failure-until-restored');
    try {
      const beforeNavigation = (await positionFailureIPC(A)).calls.length;
      await goLivePage(A, 2, 3);
      await expect.poll(async () => (await positionFailureIPC(A)).calls.length).toBeGreaterThan(beforeNavigation);
      await showNotes(A); await note(A).fill(noteDraft); await draftComment(A, commentDraft);
      for (let attempt = 1; attempt <= 2; attempt++) {
        const beforeReturn = (await positionFailureIPC(A)).calls.length;
        await button(A, '返回文献库').click();
        await expect.poll(async () => (await positionFailureIPC(A)).calls.length).toBeGreaterThan(beforeReturn);
        const blocked = await blockedPositionTransition(A, { page: 2, seedPage: 1, note: noteDraft, comment: commentDraft }, savedBefore);
        assert.ok(blocked.failedPositionCalls > beforeReturn, 'Every return must reach the failing main handler');
        attempts.push({ attempt, ...blocked, screenshot: await shot('23-position-return-blocked-' + attempt) });
        report.checks.at(-1).evidence.mainFailureCalls = (await positionFailureIPC(A)).calls; await persist();
      }
      failedIPC = await positionFailureIPC(A);
    } finally { await restoreIPC('qidu:savePosition'); }
    const restoredIPC = await positionFailureIPC(A);
    assert.equal(restoredIPC.savePositionWrapped, false); assert.equal(restoredIPC.snapshotWrapped, false);
    await returnLibrary(); await expect(page.locator('[data-reader-tab]')).toHaveCount(2); assert.equal(await blocksUnload(), true);
    const afterRetry = await snapshot(); assert.equal(afterRetry.papers.find(item => item.id === A).lastPage, 2);
    assert.deepEqual(afterRetry.notes, savedBefore.notes); assert.deepEqual(afterRetry.annotations, savedBefore.annotations);
    await resumeReader(A); await expect(pageNumber(A)).toHaveValue('2');
    await expect(workspace().locator('.reader-workspace-notice')).toHaveText('');
    await expect(panel(A).locator('.reader-alert')).toHaveCount(0);
    await expect(panel(A).locator('.reader-position')).toHaveText('位置已保存');
    await expect(note(A)).toHaveValue(noteDraft); await showComments(A); await expect(comment(A)).toHaveValue(commentDraft);
    const retainedAfterReturn = { livePage: Number(await pageNumber(A).inputValue()), note: await note(A).inputValue(),
      comment: await comment(A).inputValue(), staleFailureFeedbackCleared: true, screenshot: await shot('24-position-return-restored-alpha') };
    // Discard only the two test drafts and create a fresh reader from the refreshed database snapshot.
    await closeTab(A).click(); await confirmClose(true); await expect(tab(A)).toHaveCount(0); await ready(B);
    await returnLibrary(); await openPaper(primary[0], 2); await expect(pageNumber(A)).toHaveValue('2');
    await showNotes(A); await expect(note(A)).not.toHaveValue(noteDraft); await expect(comment(A)).toHaveCount(0);
    const reopenedPage = Number(await pageNumber(A).inputValue()); const reopened = await snapshot();
    assert.equal(reopened.papers.find(item => item.id === A).lastPage, 2); assert.equal(reopened.papers.find(item => item.id === B).lastPage, 4);
    await verifySaved(reopened); await openReaderLibraryPaper(primary[1], 2); await expect.poll(blocksUnload).toBe(false);
    return { paperId: A, seededDatabaseAndParentPage: 1, targetLivePage: 2, failureMode: 'failure-until-restored', attempts,
      mainFailureCalls: failedIPC.calls, restoredProductionHandler: !restoredIPC.savePositionWrapped, snapshotNeverWrapped: true,
      retryReturnedToLibrary: true, hiddenDraftsProtectedUnload: true, databasePageAfterRetry: 2, retainedAfterReturn,
      freshTabReopenedPage: reopenedPage, savedNotesAndAnnotationsUnchanged: true,
      restoredEntryState: { tabs: 2, activePaperId: B, pages: { A: 2, B: 4 }, canonicalNotes: 2, annotations: 2 } };
  });
  await check('last-close-snapshot-pending-gates-reopen', async () => {
    await closeTab(B).click(); await expect(tab(B)).toHaveCount(0); await ready(A);
    const evidence = [];
    // Capture a real page-two scroll and return in the same browser task, before the rAF page notification.
    await goPage(A, 1, 3); await continuousForExit(A);
    await expect(panel(A).locator('.reader-continuous-page[data-page-number="2"]')).toHaveCount(1);
    const beforeReturnSnapshot = await app.evaluate(() => globalThis.__p2Reader.ipcCalls.filter(call => call.channel === 'qidu:snapshot' && call.mode === 'delay').length);
    await injectIPC('qidu:snapshot', 'delay');
    let returnScroll; let beforeFrame;
    try {
      beforeFrame = await panel(A).evaluate(element => {
        const viewport = element.querySelector('.reader-viewport');
        const slot = element.querySelector('.reader-continuous-page[data-page-number="2"]');
        const input = element.querySelector('input[aria-label="页码，输入后按回车跳转"]');
        const oldPage = input.value;
        viewport.scrollTop = slot.offsetTop + slot.getBoundingClientRect().height * 0.3;
        viewport.dispatchEvent(new Event('scroll'));
        const capturedPageBeforeFrame = input.value;
        element.querySelector('button[aria-label="返回文献库"]').click();
        return { oldPage, capturedPageBeforeFrame, targetPage: 2, sameTaskReturn: true };
      });
      assert.equal(beforeFrame.oldPage, '1'); assert.equal(beforeFrame.capturedPageBeforeFrame, '1');
      await expect.poll(() => app.evaluate(() => globalThis.__p2Reader.ipcCalls.filter(call => call.channel === 'qidu:snapshot' && call.mode === 'delay').length)).toBeGreaterThan(beforeReturnSnapshot);
      await expect(workspace()).toHaveAttribute('aria-busy', 'true');
      await expect(pageNumber(A)).toHaveValue('2');
      const previousFailureCalls = (await positionFailureIPC(A)).calls.length;
      await injectIPC('qidu:savePosition', 'failure-until-restored');
      returnScroll = await frozenExitScroll(A, 2, previousFailureCalls);
    } finally { await restoreIPC('qidu:savePosition'); await restoreIPC('qidu:snapshot'); }
    await expect(workspace()).toBeHidden();
    assert.equal((await snapshot()).papers.find(item => item.id === A).lastPage, 2);
    await resumeReader(A); await expect(pageNumber(A)).toHaveValue('2');
    const returnEvidence = { beforeFrame, returnScroll, databasePage: 2, resumedPage: 2 };
    const cases = [{ id: A, paper: primary[0], targetPage: 2, pageCount: 3, label: 'alpha', pendingShot: '13', reopenedShot: '14' },
      { id: B, paper: primary[1], targetPage: 4, pageCount: 4, label: 'beta', pendingShot: '15', reopenedShot: '16' }];
    for (let index = 0; index < cases.length; index++) {
      const item = cases[index];
      if (index > 0) {
        await closeTab(cases[index - 1].id).click(); await expect(page.locator('[data-reader-tab]')).toHaveCount(0);
        await expect(page.locator('.library-scene')).toBeVisible(); await openPaper(item.paper, 1);
      }
      // Seed the parent library snapshot at page 1, then change only the live
      // reader/production position row. Reopening during a stale refresh used to write 1 back.
      await goPage(item.id, 1, item.pageCount); await returnLibrary();
      assert.equal((await snapshot()).papers.find(paper => paper.id === item.id).lastPage, 1);
      await resumeReader(item.id); await goPage(item.id, item.targetPage, item.pageCount);
      await verifySaved(await snapshot());
      await continuousForExit(item.id);
      const beforeCount = await app.evaluate(() => globalThis.__p2Reader.ipcCalls.filter(call => call.channel === 'qidu:snapshot' && call.mode === 'delay').length);
      await injectIPC('qidu:snapshot', 'delay');
      let heldCalls = 0; let unloadProtected = false; let frozenScroll;
      try {
        await closeTab(item.id).click();
        await expect.poll(() => app.evaluate(() => globalThis.__p2Reader.ipcCalls.filter(call => call.channel === 'qidu:snapshot' && call.mode === 'delay').length)).toBeGreaterThan(beforeCount);
        await expect(workspace()).toHaveAttribute('aria-busy', 'true'); await expect(workspace()).toBeVisible();
        await expect(page.locator('[data-reader-tab]')).toHaveCount(1); await expect(tab(item.id)).toBeDisabled();
        await expect(closeTab(item.id)).toBeDisabled(); await expect(button(item.id, '返回文献库')).toBeDisabled();
        const previousFailureCalls = (await positionFailureIPC(item.id)).calls.length;
        await injectIPC('qidu:savePosition', 'failure-until-restored');
        frozenScroll = await frozenExitScroll(item.id, item.targetPage, previousFailureCalls);
        await expect(page.locator('.reader-resume')).toBeDisabled();
        const libraryReaders = page.locator('.library-scene .paper-row button.open-paper'); await expect(libraryReaders).toHaveCount(2);
        for (const target of await libraryReaders.all()) { await expect(target).toBeDisabled(); await target.evaluate(element => element.click()); }
        await page.locator('.reader-resume').evaluate(element => element.click());
        await closeTab(item.id).evaluate(element => element.click()); await button(item.id, '返回文献库').evaluate(element => element.click());
        await pause(1000); // Span the production 750ms metadata poll while snapshot is held.
        await expect(workspace()).toHaveAttribute('aria-busy', 'true'); await expect(page.locator('[data-reader-tab]')).toHaveCount(1);
        assert.equal(await activeId(), item.id); await expect(pageNumber(item.id)).toHaveValue(String(item.targetPage));
        await expect(page.locator('.qidu-confirm')).toHaveCount(0);
        // Position is already flushed; observe unload policy without treating refresh as a pending save.
        unloadProtected = await blocksUnload();
        heldCalls = await app.evaluate(() => globalThis.__p2Reader.ipcCalls.filter(call => call.channel === 'qidu:snapshot' && call.mode === 'delay').length) - beforeCount;
        await shot(item.pendingShot + '-snapshot-pending-' + item.label);
      } finally { await restoreIPC('qidu:savePosition'); await restoreIPC('qidu:snapshot'); }
      await expect(page.locator('[data-reader-tab]')).toHaveCount(0); await expect(workspace()).toBeHidden();
      await expect(workspace()).toHaveAttribute('aria-busy', 'false'); await expect(page.locator('.library-scene')).toBeVisible();
      const reopen = page.locator('.paper-row[data-paper-id="' + item.id + '"] button.open-paper'); await expect(reopen).toBeEnabled();
      // No intervening snapshot, wait or mutation: click as soon as closing unlocks.
      await openPaper(item.paper, 1); await expect(pageNumber(item.id)).toHaveValue(String(item.targetPage));
      await expect.poll(async () => (await snapshot()).papers.find(paper => paper.id === item.id).lastPage).toBe(item.targetPage);
      await shot(item.reopenedShot + '-snapshot-reopen-' + item.label);
      await returnLibrary(); assert.equal((await snapshot()).papers.find(paper => paper.id === item.id).lastPage, item.targetPage);
      await resumeReader(item.id); await expect(pageNumber(item.id)).toHaveValue(String(item.targetPage));
      evidence.push({ paperId: item.id, frozenScroll, seededLibraryPage: 1, savedBeforeClose: item.targetPage, heldSnapshotCalls: heldCalls,
        metadataPollWindowMs: 1000, pendingTabs: 1, disabledTabCloses: 1, disabledLibraryReaders: 2, unloadProtectedWhilePending: unloadProtected,
        reopenedPage: item.targetPage, flushedAfterReopen: item.targetPage, stalePageOneWritten: false });
    }
    await returnLibrary(); await openPaper(primary[0], 2); await expect(pageNumber(A)).toHaveValue('2'); await returnLibrary();
    await verifySaved(await snapshot());
    assert.equal((await snapshot()).papers.find(paper => paper.id === B).lastPage, 4);
    return { returnEvidence, papers: evidence, restoredTabs: 2, canonicalNotes: 2, annotations: 2 };
  });
  await check('maximum-eight-tabs', async () => {
    await importPdfs(fixtures.slice(2), 9); const state = await snapshot();
    const extras = fixtures.slice(2).map(fixture => state.papers.find(paper => paper.sha256 === fixture.sha256));
    await openPaper(primary[0], 2);
    for (let n = 0; n < 6; n++) await openReaderLibraryPaper(extras[n], n + 3);
    const ninth = extras[6]; const activeBeforeRefusal = await activeId();
    await showReaderLibrary(); await librarySearch().fill(ninth.filename);
    await expect(libraryPaper(ninth.id)).toBeEnabled(); await libraryPaper(ninth.id).click();
    assert.equal(await activeId(), activeBeforeRefusal);
    await expect(workspace()).toBeVisible(); await expect(page.locator('[data-reader-tab]')).toHaveCount(8);
    await expect(tab(ninth.id)).toHaveCount(0); await expect(panel(ninth.id)).toHaveCount(0);
    await expect(page.locator('[data-reader-tab-limit]')).toBeVisible(); await expect(page.locator('[data-reader-tab-limit]')).toContainText('8');
    await shot('08-eight-tab-limit'); await openReaderLibraryPaper(primary[0], 8);
    return { maximumTabs: 8, refusedPaperId: ninth.id, openIds: await page.locator('[data-reader-tab]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-paper-id'))), duplicateAtLimitRemainsEight: true, refusalViaReaderLibrary: true, activeBeforeRefusal };
  });
  await check('eight-tabs-at-800px-and-keyboard', async () => {
    await app.evaluate(({ BrowserWindow }) => { const owner = BrowserWindow.getAllWindows()[0]; owner.unmaximize(); owner.setContentSize(800, 900); });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(800);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    const ids = await page.locator('[data-reader-tab]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-paper-id')));
    const geometry = [];
    for (const id of ids) {
      await tab(id).scrollIntoViewIfNeeded(); await tab(id).click(); await ready(id);
      await closeTab(id).scrollIntoViewIfNeeded(); await closeTab(id).click({ trial: true });
      geometry.push(await tab(id).evaluate(element => { const rect = element.getBoundingClientRect(); return { paperId: element.getAttribute('data-paper-id'), left: rect.left, right: rect.right, width: rect.width, innerWidth }; }));
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
    await tab(ids[0]).focus(); await page.keyboard.press('End');
    await expect(tab(ids.at(-1))).toBeFocused(); await expect(tab(ids.at(-1))).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Home'); await expect(tab(ids[0])).toBeFocused(); await expect(tab(ids[0])).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight'); await expect(tab(ids[1])).toBeFocused(); await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowLeft'); await expect(tab(ids[0])).toBeFocused(); await expect(tab(ids[0])).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowLeft'); await expect(tab(ids.at(-1))).toBeFocused(); await expect(tab(ids.at(-1))).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight'); await expect(tab(ids[0])).toBeFocused(); await expect(tab(ids[0])).toHaveAttribute('aria-selected', 'true');
    await ready(ids[0]); await showNotes(ids[0]);
    await expect(note(ids[0])).toBeVisible(); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await shot('09-eight-tabs-800px-notes');
    return { viewport: await page.evaluate(() => ({ width: innerWidth, height: innerHeight, documentWidth: document.documentElement.scrollWidth })), tabs: geometry, keyboard: ['Home', 'End', 'ArrowRight', 'ArrowLeft', 'wrap-left', 'wrap-right'], closeButtonsClickable: 8 };
  });
  await check('reader-library-overlay-at-800px', async () => {
    assert.equal(await page.evaluate(() => innerWidth), 800); const id = await activeId(); await ready(id);
    const before = await pdfGeometry(id); await showReaderLibrary(); await librarySearch().fill(''); await libraryTopic().selectOption('');
    const overlay = await readerLibrary().evaluate(element => { const value = element.getBoundingClientRect(); return { left: value.left, top: value.top, right: value.right, bottom: value.bottom, width: value.width, height: value.height, viewportWidth: innerWidth, viewportHeight: innerHeight }; });
    const whileOpen = await pdfGeometry(id);
    report.readerLibraryOverlay = { overlay, before, whileOpen, layout: await page.evaluate(() => {
      const rect = selector => { const element = document.querySelector(selector); if (!element) return null; const value = element.getBoundingClientRect(); return { x: value.x, y: value.y, width: value.width, height: value.height, bottom: value.bottom }; };
      return { scrollX, scrollY, viewportWidth: innerWidth, viewportHeight: innerHeight, documentWidth: document.documentElement.scrollWidth, documentHeight: document.documentElement.scrollHeight, workspace: rect('[data-reader-workspace]'), body: rect('.reader-workspace-body'), container: rect('.reader-library-container') };
    }) };
    await shot('19-reader-library-overlay-800px');
    assert.ok(overlay.width > 0 && overlay.height > 0 && overlay.left >= -1 && overlay.top >= -1 && overlay.right <= overlay.viewportWidth + 1 && overlay.bottom <= overlay.viewportHeight + 1, 'Reader library must fit the 800px viewport: ' + JSON.stringify(overlay));
    samePdfGeometry(before, whileOpen);
    await readerLibrary().getByRole('button', { name: '收起文献列表', exact: true }).click();
    await expect(readerLibrary()).toBeHidden(); await expect(libraryToggle()).toBeFocused(); samePdfGeometry(before, await pdfGeometry(id));
    await openReaderLibraryPaper(primary[1], 8); await expect(tab(primary[1].id)).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await shot('20-reader-library-choice-800px');
    return { viewport: 800, overlay, before, whileOpen, pdfGeometryUnchanged: true, closeReturnedFocus: true,
      selectedPaper: primary[1].id, selectedTabFocused: true, tabs: 8 };
  });
  await check('pdf-source-and-managed-hashes-unchanged', async () => {
    const evidence = await hashEvidence(); report.hashes = evidence;
    await writeFile(join(reportDir, 'hashes.json'), JSON.stringify(evidence, null, 2) + '\n');
    await verifySaved(await snapshot()); assert.deepEqual(report.pageErrors, []);
    return evidence;
  });
  workflowComplete = true;
} catch (error) {
  report.error = errorInfo(error); report.status = 'failed';
  if (page) {
    try { await withDeadline('Reader tabs failure diagnostics', 3000, () => Promise.all([
      page.screenshot({ path: join(reportDir, 'failure.png'), fullPage: false, timeout: 1500 }).catch(error => { report.diagnosticScreenshotError = errorInfo(error); }),
      page.locator('body').innerText({ timeout: 1500 }).then(text => writeFile(join(reportDir, 'failure-body.txt'), text)).catch(error => { report.diagnosticBodyError = errorInfo(error); }),
      snapshot().then(value => writeFile(join(reportDir, 'snapshot-on-failure.json'), JSON.stringify(value, null, 2) + '\n')).catch(error => { report.diagnosticSnapshotError = errorInfo(error); }),
    ])); } catch (diagnosticError) { report.diagnosticError = errorInfo(diagnosticError); }
  }
} finally {
  try { await stopApp('final-cleanup'); } catch (error) { report.cleanup.processError = errorInfo(error); }
  report.cleanup.processesExited = allNativeExited();
  try { assertTransportEvidence(); report.cleanup.transportVerified = true; }
  catch (error) { report.cleanup.transportVerified = false; report.cleanup.transportError = errorInfo(error); }
  if (isolation) {
    if (report.cleanup.processesExited) {
      try { report.cleanup.isolation = await removeIsolation(isolation); report.cleanup.isolatedRootRemoved = true; }
      catch (error) { report.cleanup.isolatedRootRemoved = false; report.cleanup.removeError = errorInfo(error); }
    } else { report.cleanup.isolatedRootRemoved = false; report.cleanup.isolation = { root: isolation.root, removed: false, retainedForSafety: true, reason: 'All observed native PIDs / launch exit could not be proved' }; }
  }
  if (slot) {
    if (report.cleanup.processesExited) {
      try { await slot.release(); report.cleanup.nativeSlot.released = true; }
      catch (error) { report.cleanup.slotError = errorInfo(error); }
    } else { report.cleanup.nativeSlot.released = false; report.cleanup.nativeSlot.retainedForSafety = true; }
  }
  report.notRun = planned.filter(name => !report.checks.some(entry => entry.name === name)); report.finishedAt = new Date().toISOString();
  report.passed = workflowComplete && report.checks.length === planned.length && report.checks.every(entry => entry.status === 'passed') && report.pageErrors.length === 0 && report.consoleErrors.length === 0 && !report.cleanup.processError && report.cleanup.processesExited === true && report.cleanup.transportVerified === true && report.cleanup.isolatedRootRemoved === true && report.cleanup.nativeSlot?.released === true;
  report.status = report.passed ? 'passed' : 'failed'; await persist();
  console.log(JSON.stringify({ passed: report.passed, reportPath, checks: report.checks.map(entry => ({ name: entry.name, status: entry.status })), notRun: report.notRun, error: report.error, cleanup: report.cleanup }, null, 2));
  if (!report.passed) process.exitCode = 1;
}
