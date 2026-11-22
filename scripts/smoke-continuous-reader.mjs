import { _electron as electron, expect as baseExpect } from '@playwright/test';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireNativeSlot, makeIsolation, removeIsolation } from './p2-smoke-helpers.mjs';

// Prepare: node --check scripts/smoke-continuous-reader.mjs
// No-flag invocation writes a passed:false preparation report and launches nothing.
// Run ONLY after lead's FINAL BUILDREADY + exclusive native slot:
// node scripts/smoke-continuous-reader.mjs --buildready --exclusive-slot
// This script never invokes a build. Library mutations use production UI/bridge/IPC.
const flags = new Set(process.argv.slice(2));
const expect = baseExpect.configure({ timeout: 20000 });
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const reportDir = join(cwd, 'reports', 'continuous-' + runId);
const reportPath = join(reportDir, 'acceptance.json');
const planned = [
  'generated-long-mixed-size-pdfs-and-isolation',
  'native-production-import-load-and-default-continuous',
  'ordinary-wheel-crosses-pages-and-persists-position',
  'far-page-input-home-end-and-previous-next',
  'outline-and-unique-far-search-match',
  'adjacent-visible-page-range-annotations-and-return',
  'zoom-fit-and-native-resize-retain-page',
  'bounded-canvases-offscreen-release-and-final-page',
  'tabs-retain-pages-and-note-comment-drafts-background-zero',
  'page-relative-progress-survives-tabs-library-zoom-and-resize',
  '800px-width-and-single-page-compatibility',
  'restart-sqlite-source-and-managed-pdf-immutability',
  'slow-outline-response-cannot-overwrite-resumed-progress-or-new-navigation',
];
const report = {
  schemaVersion: 1, runId, startedAt: new Date().toISOString(), status: 'prepared', passed: false,
  planned, checks: [], screenshots: [], fixtures: [], launches: [], pageErrors: [], consoleErrors: [], cleanup: {},
  methodology: {
    native: 'Production Electron, sandboxed preload, validated IPC, SQLite, PDF.js canvas and actual text layers.',
    isolation: 'Fresh QIDU_DATA_DIR and Chromium user-data-dir, generated sources only, no user library.',
    injections: 'Native file-picker paths, deterministic no-match OpenAlex/Crossref responses, and navigation-only promise-return gating of the real per-paper PDFDocumentProxy.getPageIndex; original worker executes and returns the actual index. No canvas, text-layer, IPC, or page-index mocks.',
    selectors: 'Per-paper panel, per-page data-pdf-page/data-page-number, production page region, reading-mode select; target page readiness never inferred from overscan first().',
    scope: 'Thirteen coherent workflow groups, 160-page mixed-size PDF A and 12-page PDF B, max seven continuous canvases.',
    authorization: 'Execution requires lead FINAL BUILDREADY plus exclusive native slot; flags encode the external authorization, not a replacement for it.',
  },
};
let app; let page; let isolatedRoot; let dataDir; let chromiumDir; let currentLaunch;
let nativeSlot; let isolation; let bootstrap; let nativeLaunchUnproven = false;
let fixtures = []; let papers = []; let workflowComplete = false; let expectedSaved;
const MAX_CANVASES = 7;
const LONG_PAGES = 160;
const FAR_SEARCH_PAGE = 137;
const FAR_OUTLINE_PAGE = 123;
const SEARCH_TERM = 'CONTINUOUSNEEDLE137';
const NOTE_A = 'Continuous ALPHA note draft retained across native tabs.';
const NOTE_B = 'Continuous BETA note draft is independently bound to B.';
const DRAFT_A = 'Continuous ALPHA comment draft on page 66.';
const DRAFT_B = 'Continuous BETA comment draft on page 5.';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const errorInfo = error => ({ name: error?.name ?? 'Error', message: String(error?.message ?? error), stack: error?.stack });
const persist = () => writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const workspace = () => page.locator('[data-reader-workspace]');
const panel = id => page.locator('[data-reader-panel][data-paper-id="' + id + '"]');
const tab = id => page.locator('[data-reader-tab][data-paper-id="' + id + '"]');
const viewport = id => panel(id).locator('.reader-viewport');
const pageNumber = id => panel(id).getByLabel('页码，输入后按回车跳转', { exact: true });
const mode = id => panel(id).getByLabel('阅读模式', { exact: true });
const zoom = id => panel(id).locator('.reader-zoom select');
const button = (id, name) => panel(id).getByRole('button', { name, exact: true });
const pdfPage = (id, n) => panel(id).getByRole('region', { name: 'PDF 第 ' + n + ' 页', exact: true });
const slot = (id, n) => panel(id).locator('[data-pdf-page][data-page-number="' + n + '"]');
const note = id => panel(id).getByLabel('论文笔记正文', { exact: true });
const comment = id => panel(id).locator('.reader-selection textarea');
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code !== 'ESRCH'; } };
const pause = ms => new Promise(done => setTimeout(done, ms));
async function shot(name) {
  const path = join(reportDir, name + '.png'); await page.screenshot({ path, fullPage: false });
  report.screenshots.push(path); await persist(); return path;
}
async function check(name, action) {
  const entry = { name, status: 'running', startedAt: new Date().toISOString() };
  report.checks.push(entry); await persist();
  try { entry.evidence = await action(); entry.status = 'passed'; }
  catch (error) { entry.status = 'failed'; entry.error = errorInfo(error); throw error; }
  finally { entry.finishedAt = new Date().toISOString(); await persist(); }
}

function fixturePdf(letter, count) {
  const fontId = 3 + count * 2; const infoId = fontId + 1; const outlineId = infoId + 1; const entryId = outlineId + 1;
  const objects = [null, '<< /Type /Catalog /Pages 2 0 R /Outlines ' + outlineId + ' 0 R >>', '']; const kids = [];
  const sizes = [];
  for (let n = 1; n <= count; n++) {
    const [width, height] = n % 10 === 0 ? [842, 595] : n % 17 === 0 ? [420, 1000] : [595, 842];
    sizes.push({ page: n, width, height });
    const pageId = 3 + (n - 1) * 2; const contentId = pageId + 1; kids.push(pageId + ' 0 R');
    objects[pageId] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + width + ' ' + height + '] /Resources << /Font << /F1 ' + fontId + ' 0 R >> >> /Contents ' + contentId + ' 0 R >>';
    const lines = ['Continuous document ' + letter + ' page ' + n, 'Page ' + n + ' of ' + count + ' coordinate evidence',
      letter === 'A' && n === FAR_SEARCH_PAGE ? SEARCH_TERM + ' unique far-page match' : 'Local native continuous PDF reading fixture.',
      'Selections must bind this actual page and source hash.', 'Virtual pages release offscreen canvases and text.'];
    const stream = 'BT /F1 15 Tf 38 ' + (height - 45) + ' Td ' + lines.map((line, i) => (i ? '0 -32 Td ' : '') + '(' + line + ') Tj').join(' ') + ' ET';
    objects[contentId] = '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream';
  }
  objects[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + count + ' >>';
  objects[fontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objects[infoId] = '<< /Title (Continuous document ' + letter + ' native fixture) /Author (Qidu Acceptance) >>';
  objects[outlineId] = '<< /Type /Outlines /First ' + entryId + ' 0 R /Last ' + entryId + ' 0 R /Count 1 >>';
  const target = letter === 'A' ? FAR_OUTLINE_PAGE : 8;
  objects[entryId] = '<< /Title (Far chapter page ' + target + ') /Parent ' + outlineId + ' 0 R /Dest [' + (3 + (target - 1) * 2) + ' 0 R /XYZ null null null] >>';
  let pdf = '%PDF-1.7\n'; const offsets = [0];
  for (let id = 1; id < objects.length; id++) { offsets[id] = Buffer.byteLength(pdf); pdf += id + ' 0 obj\n' + objects[id] + '\nendobj\n'; }
  const xref = Buffer.byteLength(pdf); pdf += 'xref\n0 ' + objects.length + '\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  return { bytes: Buffer.from(pdf + 'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R /Info ' + infoId + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'), sizes };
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
    "globalThis.__continuousMetadata = transport.calls;",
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
  assert.ok(nativeSlot && isolation && bootstrap, 'Owned native slot and isolated bootstrap are required');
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
  native.windows = native.windowCount;
  assert.deepEqual(await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process })), { require: 'undefined', process: 'undefined' });
  await resize(1200, 1000); await persist(); return native;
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
      // No MAIN IPC replacements exist in the continuous suite.
      if (reason === 'final-cleanup' && page && papers.length && !report.hashes) report.hashes = await hashEvidence();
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
async function resize(width, height) {
  await app.evaluate(({ BrowserWindow }, size) => { const owner = BrowserWindow.getAllWindows()[0]; owner.unmaximize(); owner.setContentSize(size.width, size.height); }, { width, height });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
}
async function ready(id, n) {
  await expect(panel(id)).toBeVisible(); await expect(panel(id)).toHaveAttribute('data-reader-active', 'true');
  await expect(pdfPage(id, n)).toHaveAttribute('aria-busy', 'false', { timeout: 40000 });
  await expect(pdfPage(id, n).locator('canvas')).toHaveCount(1);
  await expect(pdfPage(id, n).locator('.textLayer span').first()).toBeVisible();
  const canvas = await pdfPage(id, n).locator('canvas').evaluate(element => ({ width: element.width, height: element.height }));
  assert.ok(canvas.width > 0 && canvas.height > 0, 'Target page canvas must have pixels');
}
async function intersection(target) {
  return target.evaluate(element => {
    const r = element.getBoundingClientRect(); const host = element.closest('.reader-viewport'); const v = host.getBoundingClientRect();
    const top = v.top + host.clientTop; const left = v.left + host.clientLeft;
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, viewportTop: top, viewportBottom: top + host.clientHeight, viewportLeft: left, viewportRight: left + host.clientWidth,
      intersects: r.bottom > top && r.top < top + host.clientHeight && r.right > left && r.left < left + host.clientWidth };
  });
}
async function progress(id, n) {
  return slot(id, n).evaluate(element => {
    const host = element.closest('.reader-viewport'); const height = element.getBoundingClientRect().height;
    return { page: Number(element.dataset.pageNumber), fraction: (host.scrollTop - element.offsetTop) / height, scrollTop: host.scrollTop, pageTop: element.offsetTop, pageHeight: height };
  });
}
async function retainProgress(id, n, fraction) {
  await position(id, n);
  await expect.poll(async () => Math.abs((await progress(id, n)).fraction - fraction)).toBeLessThan(0.03);
  return progress(id, n);
}
async function position(id, n) {
  await expect(pageNumber(id)).toHaveValue(String(n)); await ready(id, n);
  await expect.poll(async () => (await intersection(pdfPage(id, n))).intersects).toBe(true);
  await expect.poll(async () => (await snapshot()).papers.find(paper => paper.id === id)?.lastPage).toBe(n);
}
async function go(id, n) {
  await pageNumber(id).fill(String(n)); await pageNumber(id).press('Enter'); await position(id, n);
}
async function holdOutlinePageIndex(id) {
  const paper = papers.find(item => item.id === id); assert.ok(paper);
  // Navigation-only test injection: find A's retained PDFDocumentProxy hook from its own
  // viewport fiber. Never mutate hook state, fabricate an index, or mock canvas/text/IPC.
  // Call the real instance method immediately; hold only delivery of its real promise result.
  return viewport(id).evaluateHandle((host, expected) => {
    const ownerPanel = host.closest('[data-reader-panel]');
    if (ownerPanel?.dataset.paperId !== expected.id || ownerPanel.dataset.readerActive !== 'true') throw new Error('Outline gate requires the active target paper panel');
    const fiberKey = Object.keys(host).find(key => key.startsWith('__reactFiber$'));
    if (!fiberKey) throw new Error('Target viewport has no React fiber for real PDF proxy discovery');
    const candidates = new Set(); let matchedPaperHook = false;
    for (let fiber = host[fiberKey], depth = 0; fiber && depth < 80; fiber = fiber.return, depth++) {
      for (const owner of [fiber, fiber.alternate]) {
        if (owner?.memoizedProps?.paper?.id !== expected.id || owner.memoizedProps.paper.sha256 !== expected.sha256) continue;
        for (let hook = owner.memoizedState, count = 0; hook && count < 160; hook = hook.next, count++) {
          const value = hook.memoizedState;
          if (value && typeof value === 'object' && value.numPages === expected.pageCount && value._transport &&
              typeof value.getPage === 'function' && typeof value.getPageIndex === 'function' &&
              typeof value.getDestination === 'function' && typeof value.getOutline === 'function') {
            candidates.add(value); matchedPaperHook = true;
          }
        }
      }
    }
    if (candidates.size !== 1) throw new Error('Expected exactly one real PDFDocumentProxy hook for target paper, found ' + candidates.size);
    const [document] = candidates; const original = document.getPageIndex;
    const originalDescriptor = Object.getOwnPropertyDescriptor(document, 'getPageIndex');
    if (originalDescriptor && !originalDescriptor.configurable) throw new Error('Cannot safely restore non-configurable getPageIndex property');
    const requests = []; const latches = []; let armed = null; let restored = false;
    const release = latch => {
      if (latch.releasedAt === null) {
        latch.releasedAt = performance.now();
        if (latch.request) latch.request.releasedAt = latch.releasedAt;
        latch.resume();
      }
    };
    const wrapped = function (...args) {
      const latch = armed; armed = null;
      const request = { sequence: requests.length + 1, label: latch?.label ?? 'healthy-current-outline',
        ref: { num: args[0]?.num, gen: args[0]?.gen }, receiverIsTargetProxy: this === document, held: Boolean(latch), requestedAt: performance.now(),
        workerStatus: 'pending', workerResponseAt: null, actualIndex: null, actualPage: null,
        releasedAt: latch?.releasedAt ?? null, deliveredAt: null };
      requests.push(request); if (latch) latch.request = request;
      let actual;
      try { actual = original.apply(this, args); }
      catch (error) { request.workerStatus = 'rejected'; request.error = String(error?.message ?? error); throw error; }
      return Promise.resolve(actual).then(async index => {
        request.workerStatus = 'resolved'; request.workerResponseAt = performance.now(); request.actualIndex = index; request.actualPage = index + 1;
        if (latch) await latch.wait;
        request.deliveredAt = performance.now(); return index;
      }, async error => {
        request.workerStatus = 'rejected'; request.workerResponseAt = performance.now(); request.error = String(error?.message ?? error);
        if (latch) await latch.wait;
        request.deliveredAt = performance.now(); throw error;
      });
    };
    Object.defineProperty(document, 'getPageIndex', { configurable: true, enumerable: originalDescriptor?.enumerable ?? false, writable: true, value: wrapped });
    return {
      arm(label) {
        if (restored || armed || latches.some(latch => latch.releasedAt === null)) throw new Error('Outline gate must be restored or released before rearming');
        if (latches.some(latch => latch.label === label)) throw new Error('Duplicate outline gate label');
        let resume; const wait = new Promise(resolve => { resume = resolve; });
        armed = { label, wait, resume, releasedAt: null, request: null }; latches.push(armed);
      },
      release(label) {
        const latch = latches.find(item => item.label === label);
        if (!latch?.request) throw new Error('Cannot release an outline gate without a real getPageIndex request');
        release(latch);
      },
      read() {
        return { paperId: expected.id, sha256: expected.sha256, pages: document.numPages,
          proxyClass: document.constructor.name, matchedPaperHook, navigationOnly: true,
          realMethodCalledWithOriginalReceiverAndArgs: true, armed: armed?.label ?? null, restored,
          requests: requests.map(request => ({ ...request, ref: { ...request.ref } })) };
      },
      restore() {
        const stillWrappedBeforeRestore = document.getPageIndex === wrapped;
        if (!restored) {
          if (originalDescriptor) Object.defineProperty(document, 'getPageIndex', originalDescriptor);
          else delete document.getPageIndex;
          restored = true; armed = null; latches.forEach(release);
        }
        const descriptor = Object.getOwnPropertyDescriptor(document, 'getPageIndex');
        const ownDescriptorRestored = originalDescriptor
          ? Boolean(descriptor) && ['value', 'get', 'set', 'writable', 'enumerable', 'configurable'].every(key => descriptor[key] === originalDescriptor[key])
          : descriptor === undefined;
        return { stillWrappedBeforeRestore, methodRestored: document.getPageIndex === original,
          ownDescriptorRestored, allGatesReleased: latches.every(latch => latch.releasedAt !== null) };
      },
    };
  }, { id: paper.id, sha256: paper.sha256, pageCount: paper.pageCount });
}
async function openLibraryPaper(paper) {
  const row = page.locator('.paper-row[data-paper-id="' + paper.id + '"]');
  await expect(row).toHaveCount(1); await row.getByRole('button', { name: '阅读', exact: true }).click();
  await expect(tab(paper.id)).toHaveAttribute('aria-selected', 'true'); await ready(paper.id, Number(await pageNumber(paper.id).inputValue()));
}
async function showNotes(id) {
  if (await button(id, '阅读笔记').getAttribute('aria-expanded') !== 'true') await button(id, '阅读笔记').click();
  await expect(note(id)).toBeVisible();
}
async function showComments(id) {
  if (await button(id, '阅读批注').getAttribute('aria-expanded') !== 'true') await button(id, '阅读批注').click();
}
async function closeRight(id) { if (await button(id, '关闭阅读面板').isVisible()) await button(id, '关闭阅读面板').click(); }
async function selectRange(id, n) {
  await ready(id, n);
  const geometry = await pdfPage(id, n).locator('.textLayer span').first().evaluate(element => {
    const host = element.closest('.reader-viewport'); const bounds = host.getBoundingClientRect(); const rect = element.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) throw new Error('Range target must be in the actual visible viewport');
    const layer = element.closest('.textLayer');
    layer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    const range = document.createRange(); range.selectNodeContents(element); const selection = window.getSelection();
    selection.removeAllRanges(); selection.addRange(range);
    layer.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    document.dispatchEvent(new Event('selectionchange'));
    return { quote: selection.toString(), top: rect.top, bottom: rect.bottom, viewportTop: bounds.top, viewportBottom: bounds.bottom };
  });
  await showComments(id);
  await expect(panel(id).locator('.reader-selection h4')).toHaveText('第 ' + n + ' 页的选区'); return geometry;
}
async function saveComment(id, n, text) {
  await comment(id).fill(text); await button(id, '保存评论').click();
  await expect.poll(async () => (await snapshot()).annotations.filter(item => item.paperId === id && item.comment === text).length).toBe(1);
  const annotation = (await snapshot()).annotations.find(item => item.paperId === id && item.comment === text); verifyAnnotation(annotation, papers.find(paper => paper.id === id), n);
  return annotation;
}
function verifyAnnotation(annotation, paper, n) {
  assert.ok(annotation); assert.equal(annotation.paperId, paper.id); assert.equal(annotation.sha256, paper.sha256); assert.equal(annotation.page, n);
  assert.ok(annotation.quote.includes('document ' + (paper.id === papers[0].id ? 'A' : 'B') + ' page ' + n));
  assert.ok(annotation.rects.length > 0);
  assert.ok(annotation.rects.every(rect => Number.isFinite(rect.x) && Number.isFinite(rect.y) && rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 && rect.x + rect.width <= 1.00001 && rect.y + rect.height <= 1.00001));
}
async function scrollEvidence(id) {
  return viewport(id).evaluate(element => ({ scrollTop: element.scrollTop, scrollLeft: element.scrollLeft, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
    renderedPages: Array.from(element.querySelectorAll('.reader-page')).map(node => node.getAttribute('aria-label')),
    canvases: element.querySelectorAll('canvas').length, textLayers: element.querySelectorAll('.textLayer').length }));
}
async function wheel(id, dy) {
  const box = await viewport(id).boundingBox(); assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height - 30, 120)); await page.mouse.wheel(0, dy);
}
async function hashEvidence() {
  const evidence = [];
  for (const fixture of fixtures) {
    const sourceAfter = sha256(await readFile(fixture.path)); assert.equal(sourceAfter, fixture.sha256, 'Source PDF bytes changed');
    const managedPath = join(dataDir, 'library', 'objects', fixture.sha256 + '.pdf');
    const managedAfter = sha256(await readFile(managedPath)); assert.equal(managedAfter, fixture.sha256, 'Managed PDF bytes changed');
    evidence.push({ letter: fixture.letter, source: fixture.path, before: fixture.sha256, sourceAfter, managedPath, managedAfter });
  }
  return evidence;
}

await mkdir(reportDir, { recursive: true }); await persist();
if (!flags.has('--buildready') || !flags.has('--exclusive-slot')) {
  report.notRun = [...planned]; report.preparation = { electronLaunched: false, awaiting: 'lead FINAL BUILDREADY + exclusive native slot' };
  await persist(); console.log(JSON.stringify({ passed: false, status: report.status, reportPath, ...report.preparation }, null, 2));
} else {
  report.status = 'running'; await persist();
  try {
    await check(planned[0], async () => {
      nativeSlot = await acquireNativeSlot(runId); report.cleanup.nativeSlot = { path: nativeSlot.path, owner: nativeSlot.owner, acquired: true, released: false };
      isolation = await makeIsolation(runId); isolatedRoot = isolation.root; dataDir = isolation.dataDir; chromiumDir = isolation.chromiumDir;
      bootstrap = await writeLegacyBootstrap(isolatedRoot); report.isolatedRoot = isolatedRoot; report.dataDir = dataDir; report.chromiumDir = chromiumDir;
      for (const [letter, pageCount] of [['A', LONG_PAGES], ['B', 12]]) {
        const { bytes, sizes } = fixturePdf(letter, pageCount); const path = join(isolatedRoot, 'continuous-' + letter.toLowerCase() + '.pdf');
        await writeFile(path, bytes, { flag: 'wx' }); fixtures.push({ letter, path, pageCount, bytes: bytes.length, sha256: sha256(bytes), sizes });
      }
      assert.equal(new Set(fixtures.map(item => item.sha256)).size, 2); report.fixtures = fixtures;
      return { isolatedRoot, pageCounts: fixtures.map(item => item.pageCount), pageSizes: [[595, 842], [842, 595], [420, 1000]], outlinePage: FAR_OUTLINE_PAGE, uniqueSearchPage: FAR_SEARCH_PAGE };
    });
    await check(planned[1], async () => {
      const native = await launch(); assert.equal((await snapshot()).papers.length, 0);
      await app.evaluate(({ dialog }, paths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths }); dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); }, fixtures.map(item => item.path));
      await page.getByRole('button', { name: '导入 PDF', exact: true }).click();
      await expect.poll(async () => (await snapshot()).papers.filter(item => item.pageCount > 0).length, { timeout: 90000 }).toBe(2);
      const progress = page.getByRole('region', { name: 'PDF 导入进度', exact: true }); const close = progress.getByRole('button', { name: '关闭导入报告', exact: true });
      if (await close.isVisible()) { await expect(close).toBeEnabled(); await close.click(); }
      const state = await snapshot(); papers = fixtures.map(fixture => state.papers.find(item => item.sha256 === fixture.sha256));
      assert.ok(papers.every(Boolean)); assert.deepEqual(papers.map(item => item.pageCount), [LONG_PAGES, 12]); report.papers = papers;
      await openLibraryPaper(papers[0]); await expect(mode(papers[0].id)).toHaveValue('continuous'); await expect(panel(papers[0].id).locator('.reader-continuous-pages')).toBeVisible();
      await position(papers[0].id, 1); await shot('01-default-continuous');
      return { native, papers: papers.map(item => ({ id: item.id, sha256: item.sha256, pageCount: item.pageCount })), defaultMode: 'continuous', firstPage: await scrollEvidence(papers[0].id) };
    });
    const A = papers[0].id; const B = papers[1].id;
    await check(planned[2], async () => {
      const before = await scrollEvidence(A); const height = await slot(A, 1).evaluate(element => element.getBoundingClientRect().height);
      await wheel(A, height + 60);
      await expect.poll(async () => Number(await pageNumber(A).inputValue())).toBeGreaterThan(1);
      const n = Number(await pageNumber(A).inputValue()); await position(A, n); const after = await scrollEvidence(A);
      assert.ok(after.scrollTop > before.scrollTop + 100); await shot('02-wheel-cross-page');
      return { trigger: 'Playwright native wheel only; no page-input or bridge position mutation', before, after, savedPage: n };
    });
    await check(planned[3], async () => {
      await go(A, 127); await button(A, '下一页').click(); await position(A, 128); await button(A, '上一页').click(); await position(A, 127);
      await viewport(A).focus(); await page.keyboard.press('Home'); await position(A, 1);
      await wheel(A, 150); await position(A, 1);
      await expect.poll(async () => (await scrollEvidence(A)).scrollTop).toBeGreaterThan(100);
      const samePageHomeBefore = await scrollEvidence(A);
      await viewport(A).focus(); await page.keyboard.press('Home'); await position(A, 1);
      await expect.poll(async () => (await scrollEvidence(A)).scrollTop).toBeLessThanOrEqual(1);
      const samePageHomeAfter = await scrollEvidence(A);
      await wheel(A, 150); await position(A, 1);
      await expect.poll(async () => (await scrollEvidence(A)).scrollTop).toBeGreaterThan(100);
      const samePageInputBefore = await scrollEvidence(A);
      await go(A, 1);
      await expect.poll(async () => (await scrollEvidence(A)).scrollTop).toBeLessThanOrEqual(1);
      const samePageInputAfter = await scrollEvidence(A);
      await viewport(A).focus(); await page.keyboard.press('End'); await position(A, LONG_PAGES);
      await expect(button(A, '下一页')).toBeDisabled(); await viewport(A).focus(); await page.keyboard.press('Home'); await position(A, 1);
      await expect(button(A, '上一页')).toBeDisabled(); await go(A, 97); await shot('03-far-page-navigation');
      return { input: [127, 97], previousNext: [128, 127], keys: { Home: 1, End: LONG_PAGES }, samePageHome: { before: samePageHomeBefore, after: samePageHomeAfter }, samePageInput: { before: samePageInputBefore, after: samePageInputAfter }, farPage: await scrollEvidence(A) };
    });
    await check(planned[4], async () => {
      await button(A, '文献目录').click(); await panel(A).locator('.reader-outline').getByRole('button', { name: 'Far chapter page ' + FAR_OUTLINE_PAGE, exact: true }).click();
      await position(A, FAR_OUTLINE_PAGE); await button(A, '关闭文献目录').click();
      await go(A, 2); await viewport(A).focus(); await page.keyboard.press('Control+f');
      const search = panel(A).getByLabel('PDF内搜索', { exact: true }); await expect(search).toBeFocused(); await search.fill(SEARCH_TERM);
      await expect(button(A, '搜索下一处')).toBeEnabled({ timeout: 60000 }); await button(A, '搜索下一处').click(); await position(A, FAR_SEARCH_PAGE);
      const marker = pdfPage(A, FAR_SEARCH_PAGE).locator('.reader-search-mark.is-active').first(); await expect(marker).toBeVisible();
      const markerGeometry = await marker.evaluate(element => { const r = element.getBoundingClientRect(); const v = element.closest('.reader-viewport').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, viewportTop: v.top, viewportBottom: v.bottom }; });
      assert.ok(markerGeometry.bottom > markerGeometry.viewportTop && markerGeometry.top < markerGeometry.viewportBottom);
      await shot('04-far-search-match'); await button(A, '清除PDF搜索').click(); await button(A, '关闭文内搜索').click();
      return { outlinePage: FAR_OUTLINE_PAGE, searchTerm: SEARCH_TERM, searchPage: FAR_SEARCH_PAGE, markerGeometry };
    });
    await check(planned[5], async () => {
      await zoom(A).selectOption('0.5'); await go(A, 31); await ready(A, 32);
      const selected = [];
      for (const n of [31, 32]) {
        // Actual scrolling prepares adjacent visible text; annotation inputs are never injected.
        await slot(A, 31).evaluate(element => { const host = element.closest('.reader-viewport'); host.scrollTop += element.getBoundingClientRect().top - host.getBoundingClientRect().top; });
        await position(A, 31); const activeBeforeSelection = Number(await pageNumber(A).inputValue());
        const range = await selectRange(A, n); const annotation = await saveComment(A, n, 'Adjacent visible page ' + n + ' real Range comment.');
        selected.push({ activeBeforeSelection, selectedPage: n, range, annotation });
      }
      await closeRight(A); await go(A, 145); await showComments(A);
      const target = selected[1].annotation; await panel(A).getByRole('button', { name: new RegExp('^跳转第 ' + target.page + ' 页标注：') }).click();
      await position(A, target.page); await expect(pdfPage(A, target.page).locator('[data-annotation-id="' + target.id + '"].is-selected').first()).toBeVisible();
      const marker = pdfPage(A, target.page).locator('[data-annotation-id="' + target.id + '"].is-selected').first();
      await expect.poll(async () => (await intersection(marker)).intersects).toBe(true);
      const markerGeometry = await intersection(marker);
      await shot('05-adjacent-page-annotation-return'); await closeRight(A);
      return { selected, returnedAfterFarScroll: { from: 145, to: target.page, annotationId: target.id, markerGeometry } };
    });
    await check(planned[6], async () => {
      await go(A, 76); const scales = [];
      for (const value of ['0.75', 'width', 'page']) { await zoom(A).selectOption(value); await position(A, 76); scales.push({ mode: value, evidence: await scrollEvidence(A) }); }
      await zoom(A).selectOption('width'); await resize(1040, 920); await position(A, 76); const resized = await scrollEvidence(A);
      await resize(1200, 1000); await position(A, 76); await shot('06-zoom-fit-resize');
      return { retainedPage: 76, scales, resized };
    });
    await check(planned[7], async () => {
      const samples = [];
      for (const n of [1, 80, LONG_PAGES]) {
        await go(A, n); await expect.poll(() => panel(A).locator('canvas').count()).toBeLessThanOrEqual(MAX_CANVASES);
        const evidence = await scrollEvidence(A); assert.ok(evidence.canvases >= 1 && evidence.canvases <= MAX_CANVASES); assert.ok(evidence.textLayers <= MAX_CANVASES);
        if (n !== 1) await expect(slot(A, 1).locator('canvas')).toHaveCount(0);
        samples.push({ page: n, ...evidence });
      }
      await wheel(A, 2000); await position(A, LONG_PAGES); const bottom = await scrollEvidence(A);
      assert.ok(bottom.scrollHeight - bottom.clientHeight - bottom.scrollTop <= 2, 'Ordinary wheel must reach document bottom');
      await expect(pdfPage(A, LONG_PAGES).locator('.textLayer')).toContainText('page ' + LONG_PAGES); await shot('07-last-page-bounded-canvases');
      return { canvasCap: MAX_CANVASES, totalPdfPages: LONG_PAGES, samples, bottom, firstPageCanvasRemoved: true };
    });
    await check(planned[8], async () => {
      await go(A, 66); await showNotes(A); await note(A).fill(NOTE_A); await selectRange(A, 66); await comment(A).fill(DRAFT_A);
      const draftScrollHeight = await slot(A, 66).evaluate(element => element.getBoundingClientRect().height);
      await wheel(A, draftScrollHeight + 60); await position(A, 67); await expect(comment(A)).toHaveValue(DRAFT_A);
      await button(A, '返回文献库').click(); await expect(workspace()).toBeHidden(); await expect(workspace().locator('canvas')).toHaveCount(0);
      await openLibraryPaper(papers[1]); await expect(mode(B)).toHaveValue('continuous'); await go(B, 5); await showNotes(B); await note(B).fill(NOTE_B); await selectRange(B, 5); await comment(B).fill(DRAFT_B);
      const retained = [];
      for (const [id, n, noteText, commentText, other] of [[A, 67, NOTE_A, DRAFT_A, B], [B, 5, NOTE_B, DRAFT_B, A], [A, 67, NOTE_A, DRAFT_A, B]]) {
        await tab(id).click(); await position(id, n); await expect(panel(other).locator('canvas')).toHaveCount(0);
        await showNotes(id); await expect(note(id)).toHaveValue(noteText); await showComments(id); await expect(comment(id)).toHaveValue(commentText);
        retained.push({ id, page: n, note: noteText, comment: commentText, backgroundCanvases: await panel(other).locator('canvas').count() });
      }
      await shot('08-tab-drafts-retained');
      for (const [id, n, text, noteText] of [[A, 66, DRAFT_A, NOTE_A], [B, 5, DRAFT_B, NOTE_B]]) {
        await tab(id).click(); await position(id, id === A ? 67 : n); await showComments(id); await saveComment(id, n, text);
        await showNotes(id); await expect(note(id)).toHaveValue(noteText); await panel(id).locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true }).click();
        await expect.poll(async () => (await snapshot()).notes.filter(item => item.paperId === id && item.text === noteText).length).toBe(1);
        await closeRight(id);
      }
      await tab(A).click(); await position(A, 67); return { retained, ordinaryScrollKeptCommentPage: 66, ordinaryScrollSavedActivePage: 67, savedNotes: 2, savedAnnotations: 4 };
    });
    await check(planned[9], async () => {
      await closeRight(A); await zoom(A).selectOption('width'); await go(A, 76);
      const height = await slot(A, 76).evaluate(element => element.getBoundingClientRect().height);
      await wheel(A, height * 0.45); const before = await retainProgress(A, 76, 0.45);
      await tab(B).click(); await position(B, 5); await expect(panel(A).locator('canvas')).toHaveCount(0);
      await tab(A).click(); const switched = await retainProgress(A, 76, before.fraction);
      await expect(panel(B).locator('canvas')).toHaveCount(0);
      await button(A, '返回文献库').click(); await expect(workspace()).toBeHidden(); await expect(workspace().locator('canvas')).toHaveCount(0);
      await openLibraryPaper(papers[0]); const resumed = await retainProgress(A, 76, before.fraction);
      await zoom(A).selectOption('0.75'); const scaled = await retainProgress(A, 76, before.fraction);
      await zoom(A).selectOption('width'); await resize(1040, 920); const resized = await retainProgress(A, 76, before.fraction);
      await resize(1200, 1000); await retainProgress(A, 76, before.fraction);
      await go(A, 76); await retainProgress(A, 76, 0); const explicitNavigation = await progress(A, 76);
      await shot('09-retained-page-progress'); await go(A, 67);
      return { before, switched, resumed, scaled, resized, explicitNavigation, fractionTolerance: 0.03, backgroundCanvases: 0 };
    });
    await check(planned[12], async () => {
      const evidence = { injection: 'Navigation-only delivery gate on the real A PDFDocumentProxy.getPageIndex; worker/result, canvas, text layers and IPC are real.',
        fractionTolerance: 0.03, progressEvidence: {}, navigation: null, restoration: null };
      // Keep request/response evidence even when an assertion fails before check() returns.
      report.checks[report.checks.length - 1].evidence = evidence;
      let gate;
      try {
        await closeRight(A); await zoom(A).selectOption('width');
        if (await button(A, '文献目录').getAttribute('aria-expanded') !== 'true') await button(A, '文献目录').click();
        const farOutline = panel(A).locator('.reader-outline').getByRole('button', { name: 'Far chapter page ' + FAR_OUTLINE_PAGE, exact: true });
        await expect(farOutline).toBeVisible(); await go(A, 76);
        const height = await slot(A, 76).evaluate(element => element.getBoundingClientRect().height);
        await wheel(A, height * 0.45); const before = await retainProgress(A, 76, 0.45);
        evidence.progressEvidence.before = before;
        gate = await holdOutlinePageIndex(A);
        const captureNavigation = async () => { evidence.navigation = await gate.evaluate(control => control.read()); return evidence.navigation; };
        const waitForRealHeldResponse = async label => {
          await expect.poll(async () => {
            const request = (await captureNavigation()).requests.find(item => item.label === label);
            return request ? { workerStatus: request.workerStatus, held: request.held, delivered: request.deliveredAt !== null } : null;
          }).toEqual({ workerStatus: 'resolved', held: true, delivered: false });
          const request = evidence.navigation.requests.find(item => item.label === label);
          assert.equal(request.actualIndex, FAR_OUTLINE_PAGE - 1, 'Held index must come from the actual PDF worker, not a fabricated target');
          assert.ok(Number.isInteger(request.ref.num) && Number.isInteger(request.ref.gen));
          await persist();
        };
        const releaseResponse = async label => {
          await gate.evaluate((control, name) => control.release(name), label);
          await expect.poll(async () => {
            const request = (await captureNavigation()).requests.find(item => item.label === label);
            return Boolean(request && request.deliveredAt !== null);
          }).toBe(true);
          // Allow the actual async navigation consumer, React commit and scroll rAF to run;
          // checking the old page before delivery/commit would falsely pass this regression.
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
          await captureNavigation(); await persist();
        };
        const resumedLabel = 'slow-outline-before-tabs-and-library';
        await gate.evaluate((control, label) => control.arm(label), resumedLabel); await farOutline.click();
        await waitForRealHeldResponse(resumedLabel);
        evidence.progressEvidence.whileHeld = await retainProgress(A, 76, before.fraction);
        await tab(B).click(); await position(B, 5); await expect(panel(A).locator('canvas')).toHaveCount(0);
        await button(B, '返回文献库').click(); await expect(workspace()).toBeHidden(); await expect(workspace().locator('canvas')).toHaveCount(0);
        await openLibraryPaper(papers[1]); await position(B, 5); await expect(panel(A).locator('canvas')).toHaveCount(0);
        await tab(A).click(); evidence.progressEvidence.resumedBeforeRelease = await retainProgress(A, 76, before.fraction);
        await expect(panel(B).locator('canvas')).toHaveCount(0);
        await releaseResponse(resumedLabel);
        evidence.progressEvidence.resumedAfterRelease = await retainProgress(A, 76, before.fraction);
        await expect(pageNumber(B)).toHaveValue('5');
        assert.equal((await snapshot()).papers.find(item => item.id === B).lastPage, 5);
        evidence.resumeSequence = ['A:76@45%', 'slow A outline:123 held after real worker response', 'B:5', 'library (zero canvases)', 'B:5', 'A:76@45%', 'release old A outline:123', 'A:76@45%'];
        await shot('13-slow-outline-retains-page-progress');
        const newerLabel = 'slow-outline-superseded-by-new-page-input';
        await gate.evaluate((control, label) => control.arm(label), newerLabel); await farOutline.click();
        await waitForRealHeldResponse(newerLabel); await go(A, 77);
        evidence.progressEvidence.newerNavigationBeforeRelease = await retainProgress(A, 77, 0);
        await releaseResponse(newerLabel);
        evidence.progressEvidence.newerNavigationAfterRelease = await retainProgress(A, 77, 0);
        await farOutline.click(); await position(A, FAR_OUTLINE_PAGE);
        evidence.progressEvidence.healthyFreshOutline = await retainProgress(A, FAR_OUTLINE_PAGE, 0);
        const navigation = await captureNavigation(); const healthy = navigation.requests.filter(item => !item.held);
        assert.equal(navigation.requests.length, 3, 'Exactly two held requests and one healthy fresh outline request');
        assert.equal(healthy.length, 1); assert.equal(healthy[0].actualIndex, FAR_OUTLINE_PAGE - 1);
        assert.equal(healthy[0].workerStatus, 'resolved'); assert.ok(healthy[0].deliveredAt !== null);
        assert.ok(navigation.requests.every(request => request.receiverIsTargetProxy), 'Every request must use the real target proxy receiver');
        for (const request of navigation.requests.filter(item => item.held)) {
          assert.ok(request.requestedAt <= request.workerResponseAt && request.workerResponseAt <= request.releasedAt && request.releasedAt <= request.deliveredAt);
        }
        evidence.newNavigationSequence = ['slow old A outline:123 held', 'user go(A,77)', 'release old A outline:123', 'A:77@0%', 'healthy fresh A outline:123', 'A:123@0%'];
        await button(A, '关闭文献目录').click(); await go(A, 67);
      } finally {
        if (gate) {
          try {
            evidence.restoration = await gate.evaluate(control => control.restore());
            evidence.navigation = await gate.evaluate(control => control.read());
            assert.equal(evidence.restoration.stillWrappedBeforeRestore, true);
            assert.equal(evidence.restoration.methodRestored, true); assert.equal(evidence.restoration.ownDescriptorRestored, true);
            assert.equal(evidence.restoration.allGatesReleased, true);
          } finally { await gate.dispose(); }
        }
        await persist();
      }
      return evidence;
    });
    await check(planned[10], async () => {
      await resize(800, 900); await zoom(A).selectOption('width'); await go(A, 90);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      const narrow = await scrollEvidence(A); assert.ok(narrow.scrollWidth <= narrow.clientWidth + 2, 'Fit-width PDF must avoid horizontal viewport overflow');
      await shot('09-continuous-800px'); await mode(A).selectOption('single'); await position(A, 90);
      await expect(panel(A).locator('canvas')).toHaveCount(1); await expect(panel(A).locator('.reader-continuous-pages')).toHaveCount(0);
      await go(A, 19); await button(A, '下一页').click(); await position(A, 20); await expect(panel(A).locator('canvas')).toHaveCount(1);
      await mode(A).selectOption('continuous'); await position(A, 20); await expect(panel(A).locator('.reader-continuous-pages')).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true); await shot('10-single-continuous-800px');
      await go(A, 149); await tab(B).click(); await position(B, 5); await tab(A).click(); await position(A, 149);
      expectedSaved = await snapshot(); await writeFile(join(reportDir, 'snapshot-before-restart.json'), JSON.stringify(expectedSaved, null, 2) + '\n');
      return { width: 800, narrow, singlePageCount: 1, singlePagesVisited: [90, 19, 20], continuousRestoredPage: 20, persistedPages: { A: 149, B: 5 } };
    });
    await check(planned[11], async () => {
      report.hashes = await hashEvidence(); await writeFile(join(reportDir, 'hashes.json'), JSON.stringify(report.hashes, null, 2) + '\n');
      await stopApp('restart-persistence');
      const { DatabaseSync } = await import('node:sqlite'); const databasePath = join(dataDir, 'library', 'library.sqlite'); const db = new DatabaseSync(databasePath, { readOnly: true });
      const tables = {};
      try { for (const name of ['papers', 'notes', 'annotations']) tables[name] = db.prepare('SELECT payload FROM ' + name).all().map(row => JSON.parse(row.payload)); }
      finally { db.close(); }
      assert.equal(tables.papers.find(item => item.id === A).lastPage, 149); assert.equal(tables.papers.find(item => item.id === B).lastPage, 5);
      assert.equal(tables.notes.length, 2); assert.equal(tables.annotations.length, 4);
      const byId = rows => [...rows].sort((a, b) => a.id.localeCompare(b.id));
      assert.deepEqual(byId(tables.annotations), byId(expectedSaved.annotations)); assert.deepEqual(byId(tables.notes), byId(expectedSaved.notes));
      await writeFile(join(reportDir, 'sqlite-evidence.json'), JSON.stringify({ databasePath, sha256: sha256(await readFile(databasePath)), tables }, null, 2) + '\n');
      const restartedNative = await launch(); const reopened = await snapshot();
      assert.deepEqual(reopened.notes, expectedSaved.notes); assert.deepEqual(reopened.annotations, expectedSaved.annotations);
      await openLibraryPaper(papers[0]); await position(A, 149); await expect(mode(A)).toHaveValue('continuous');
      await button(A, '返回文献库').click(); await expect(workspace().locator('canvas')).toHaveCount(0);
      await openLibraryPaper(papers[1]); await position(B, 5); await shot('11-restart-persisted-position');
      assert.deepEqual(report.pageErrors, []); const hashesAfterRestart = await hashEvidence();
      return { restartedNative, persistedPages: { A: 149, B: 5 }, sqliteCounts: { papers: tables.papers.length, notes: tables.notes.length, annotations: tables.annotations.length }, hashesAfterRestart };
    });
    workflowComplete = true;
  } catch (error) {
    report.error = errorInfo(error); report.status = 'failed';
    if (page) {
      try { await withDeadline('Continuous failure diagnostics', 3000, () => Promise.all([
        page.screenshot({ path: join(reportDir, 'failure.png'), fullPage: false, timeout: 1500 }).catch(error => { report.diagnosticScreenshotError = errorInfo(error); }),
        page.locator('body').innerText({ timeout: 1500 }).then(text => writeFile(join(reportDir, 'failure-body.txt'), text)).catch(error => { report.diagnosticBodyError = errorInfo(error); }),
        snapshot().then(value => writeFile(join(reportDir, 'snapshot-on-failure.json'), JSON.stringify(value, null, 2) + '\n')).catch(error => { report.diagnosticSnapshotError = errorInfo(error); }),
        page.locator('[data-reader-panel][data-reader-active="true"]').evaluate(element => ({ html: element.outerHTML.slice(0, 200000) }), undefined, { timeout: 1500 }).then(value => writeFile(join(reportDir, 'failure-dom.json'), JSON.stringify(value, null, 2) + '\n')).catch(error => { report.diagnosticDomError = errorInfo(error); }),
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
    if (nativeSlot) {
      if (report.cleanup.processesExited) {
        try { await nativeSlot.release(); report.cleanup.nativeSlot.released = true; }
        catch (error) { report.cleanup.slotError = errorInfo(error); }
      } else { report.cleanup.nativeSlot.released = false; report.cleanup.nativeSlot.retainedForSafety = true; }
    }
    report.notRun = planned.filter(name => !report.checks.some(entry => entry.name === name)); report.finishedAt = new Date().toISOString();
    report.passed = workflowComplete && report.checks.length === planned.length && report.checks.every(entry => entry.status === 'passed') && report.pageErrors.length === 0 && report.consoleErrors.length === 0 && !report.cleanup.processError && report.cleanup.processesExited === true && report.cleanup.transportVerified === true && report.cleanup.isolatedRootRemoved === true && report.cleanup.nativeSlot?.released === true;
    report.status = report.passed ? 'passed' : 'failed'; await persist();
    console.log(JSON.stringify({ passed: report.passed, reportPath, checks: report.checks.map(entry => ({ name: entry.name, status: entry.status })), notRun: report.notRun, error: report.error, cleanup: report.cleanup }, null, 2));
    if (!report.passed) process.exitCode = 1;
  }
}
