import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

// Lead must grant the exclusive native slot AFTER the final build. This script never builds.
// QIDU_INTERNAL_SEARCH_BUILDREADY=1 QIDU_INTERNAL_SEARCH_EXCLUSIVE=1 node scripts/smoke-internal-search.mjs
// Main-process fetch, native dialogs, shell.openExternal and remote HTML are stubbed.
// Bootstrap runs BEFORE the real built main module so services capturing fetch remain isolated.
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = 'internal-search-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const runDir = join(workspace, 'reports', runId);
const reportPath = join(runDir, 'acceptance.json');
const latestPath = join(workspace, 'reports', 'internal-search-acceptance.json');
const report = { runId, startedAt: new Date().toISOString(), passed: false, initiallyPassed: false, completed: false, stage: 'prepare', groups: [], screenshots: [], hitchecks: [], network: [], external: [], errors: [], cleanupErrors: [], closedApps: [], realUserDataAccessed: false, bridgeMocked: false, fixture: 'generated ASCII PDF with title and DOI; no live provider' };
const title = 'Reliable Evidence for Native Research';
const userTitle = '数据-机理权重动态调节驱动的压裂砂堵风险预警模型';
const titleNoise = 'TITLE-SEARCH-NOISE unrelated ocean habitat';
const doi = '10.1234/qidu-internal-001';
const nickname = 'My private reading name';
const note = 'PRIVATE-INTERNAL-SEARCH-NOTE';
const launches = new Set();
let root, dataDir, bootstrap, pdfPath, wrongPath, app, page, expect, electronLaunch, electronPath, paperId, referenceId;
let stage = 'prepare';
const hashFile = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const references = () => page.evaluate(() => window.qidu.savedReferences());
const current = async () => (await snapshot()).papers.find(p => p.id === paperId);
const scene = () => page.locator('#academic-search-scene');
const panel = () => page.locator('#academic-panel-search');
const savedPanel = () => page.locator('#academic-panel-saved');
const card = (saved = false) => (saved ? savedPanel() : panel()).getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
const feedback = () => scene().locator('.academic-internal-body > .academic-search-feedback');
async function checkpoint(next = stage) {
  stage = next; report.stage = next;
  const text = JSON.stringify(report, null, 2); await writeFile(reportPath, text); await writeFile(latestPath, text);
}
async function group(name, work) {
  await checkpoint(name); const startedAt = new Date().toISOString();
  await work(); report.groups.push({ name, passed: true, startedAt, finishedAt: new Date().toISOString() }); await checkpoint();
}
async function buildHashes() {
  const paths = [];
  async function walk(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory()) await walk(path); else if (item.isFile()) paths.push(path); else throw new Error('Unexpected artifact link: ' + path);
    }
  }
  await walk(join(workspace, 'dist')); paths.sort();
  for (const required of ['main/index.cjs', 'preload/index.cjs', 'renderer/index.html']) assert.ok(paths.some(path => relative(join(workspace, 'dist'), path).replaceAll('\\', '/') === required), 'Missing build artifact ' + required);
  const result = {}; for (const path of paths) result[relative(workspace, path).replaceAll('\\', '/')] = await hashFile(path); return result;
}
function fixturePdf(paperTitle, paperDoi) {
  const esc = value => value.replace(/[\\()]/g, '\\$&');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>'];
  for (let i = 0; i < 2; i++) {
    const stream = 'BT /F1 17 Tf 48 750 Td (' + esc(paperTitle) + ') Tj /F1 11 Tf 0 -30 Td (Alex Chen; Morgan Li) Tj 0 -30 Td (' + esc(paperDoi) + ') Tj 0 -30 Td (Native PDF evidence page ' + (i + 1) + '.) Tj ET';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents ' + (4 + i * 2) + ' 0 R >>');
    objects.push('<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream');
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  objects.push('<< /Title (' + esc(paperTitle) + ') /Author (Alex Chen; Morgan Li) /Subject (' + esc(paperDoi) + ') >>');
  let pdf = '%PDF-1.7\n'; const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'; });
  const xref = Buffer.byteLength(pdf); pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  offsets.slice(1).forEach(offset => { pdf += String(offset).padStart(10, '0') + ' 00000 n \n'; });
  return Buffer.from(pdf + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R /Info 8 0 R >>\nstartxref\n' + xref + '\n%%EOF');
}
// Serialized into the temporary CJS entry: no product code is patched or copied.
function installMainStubs(config) {
  const { app, session, shell, dialog } = require('electron');
  const browserSessions = new Set();
  app.on('web-contents-created', (_event, contents) => {
    if (contents.session === session.defaultSession) return;
    if (!browserSessions.has(contents.session)) {
      browserSessions.add(contents.session);
      contents.session.protocol.handle('https', () => new Response('<html><head><title>Browser fixture</title></head><body>Local browser fixture</body></html>', { headers: { 'content-type': 'text/html' } }));
    }
  });
  globalThis.__internalSearch = { calls: [], external: [], offline: process.env.QIDU_INTERNAL_SEARCH_OFFLINE === '1', counts: {} };
  shell.openExternal = async url => { globalThis.__internalSearch.external.push(url); };
  dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  dialog.showSaveDialog = async () => ({ canceled: true });
  dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  globalThis.fetch = async (input, init) => {
    const state = globalThis.__internalSearch;
    const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
    const titleQuery = url.searchParams.get('query.title');
    const query = titleQuery ?? url.searchParams.get('query')?.replaceAll(' ', '-');
    const call = { url: url.href, method: init?.method ?? 'GET', body: init?.body ?? null, offline: state.offline, query, mode: titleQuery === null ? 'keyword' : 'title', status: null };
    state.calls.push(call);
    if (call.method !== 'GET' || call.body !== null) throw new Error('Unexpected upload in acceptance');
    if (state.offline) throw new Error('Intentional acceptance offline');
    if (url.origin !== 'https://api.crossref.org') { call.status = 503; return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } }); }
    const work = index => ({ DOI: index === 1 ? config.doi : '10.1234/qidu-internal-' + String(index).padStart(3, '0'), title: [index === 1 ? config.title : 'Native Research Result ' + index], type: 'journal-article', author: [{ given: 'Alex', family: 'Chen' }, { given: 'Morgan', family: 'Li' }], 'container-title': ['Journal of Isolated Evidence'], published: { 'date-parts': [[2024]] }, volume: '12', issue: '3', page: '101-109', publisher: 'Fixture Press', abstract: '<jats:p>Fixed abstract with <jats:italic>careful evidence</jats:italic> &amp; reproducibility.</jats:p>' });
    if (url.pathname !== '/works') { call.status = 200; return new Response(JSON.stringify({ status: 'ok', message: work(1) }), { headers: { 'content-type': 'application/json' } }); }
    state.counts[query] = (state.counts[query] ?? 0) + 1;
    // Deterministic visible loading plus sufficient time beyond the real service's 500ms throttle.
    await new Promise(resolve => setTimeout(resolve, 700));
    if (titleQuery !== null) {
      if (titleQuery !== config.userTitle && titleQuery !== config.title) throw new Error('Unexpected title fixture query');
      const noise = { ...work(99), title: [config.titleNoise] };
      const items = titleQuery === config.userTitle ? [noise, work(2)] : [work(1), noise];
      call.status = 200; call.rawTotal = 43729; call.rawCandidates = items.length;
      return new Response(JSON.stringify({ status: 'ok', message: { 'total-results': 43729, items } }), { headers: { 'content-type': 'application/json' } });
    }
    if (query === 'acceptance-rate-limit' && state.counts[query] === 1) { call.status = 429; return new Response('{}', { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } }); }
    const offset = Number(url.searchParams.get('offset') ?? 0), empty = query === 'acceptance-empty';
    const items = empty ? [] : Array.from({ length: 21 }, (_, i) => ({ ...work(offset + i + 1), abstract: '<jats:p>Fixed abstract with careful evidence &amp; reproducibility. ' + query + '</jats:p>' }));
    if (query === 'acceptance-fresh-b' || query === 'acceptance-fresh-c') {
      items[0]['container-title'] = ['Fresh Displayed Journal ' + (query.endsWith('-b') ? 'B' : 'C')];
      items[0].published = { 'date-parts': [[2025]] }; items[0].volume = '25';
    }
    call.status = 200;
    return new Response(JSON.stringify({ status: 'ok', message: { 'total-results': empty ? 0 : 21, items } }), { headers: { 'content-type': 'application/json' } });
  };
}
async function dialogs(paths = []) {
  await app.evaluate(({ dialog }, paths) => { dialog.showOpenDialog = async () => ({ canceled: paths.length === 0, filePaths: paths }); }, paths);
}
async function launch(offline = false) {
  const env = { ...process.env, QIDU_DATA_DIR: dataDir, QIDU_INTERNAL_SEARCH_OFFLINE: offline ? '1' : '0' }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electronLaunch({ executablePath: electronPath, args: [bootstrap], cwd: workspace, env, timeout: 60000 }); launches.add(app);
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on('pageerror', error => report.errors.push(error.message));
  await expect(button('学术搜索')).toBeVisible();
  assert.equal(resolve(await app.evaluate(({ app }) => app.getPath('userData'))), resolve(dataDir)); assert.match(page.url(), /^file:/);
  await resize(1440); await dialogs();
}
async function close() {
  if (!app) return;
  const closing = app, pid = app.process().pid, state = await app.evaluate(() => globalThis.__internalSearch);
  report.network.push(...state.calls); report.external.push(...state.external);
  await closing.close(); launches.delete(closing); report.closedApps.push({ pid, closed: true }); app = undefined; page = undefined;
}
async function resize(width) {
  await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
}
async function capture(label) {
  const path = join(runDir, label + '.png'); await page.screenshot({ path }); report.screenshots.push({ label, path, sha256: await hashFile(path) });
}
async function hitcheck(locator, label) {
  await locator.scrollIntoViewIfNeeded();
  const result = await locator.evaluate(node => {
    const r = node.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, width: r.width, height: r.height, visible: r.width > 0 && r.height > 0 && x >= 0 && x <= innerWidth && y >= 0 && y <= innerHeight, hit: hit === node || node.contains(hit) };
  });
  report.hitchecks.push({ label, ...result }); assert.ok(result.visible && result.hit, label + ' center is reachable');
}
async function openSearch(saved = false) {
  await button('学术搜索').click(); await expect(scene()).toBeVisible();
  await scene().getByRole('tab', { name: saved ? /^已保存书目/ : '文献检索', exact: !saved }).click();
  if (!saved && await panel().getByLabel('检索来源', { exact: true }).inputValue() !== 'crossref') await panel().getByLabel('检索来源', { exact: true }).selectOption('crossref');
}
async function search(query, mode = 'keyword') {
  await openSearch(); await panel().getByLabel('检索方式', { exact: true }).selectOption(mode);
  await expect(panel().getByLabel('检索方式', { exact: true })).toHaveValue(mode);
  await submitSearch(query);
}
async function submitSearch(query) {
  await panel().locator('#academic-internal-query').fill(query); await button('检索文献', panel()).click();
  await expect(panel().getByRole('status').filter({ hasText: '正在检索 Crossref' })).toBeVisible();
}
function personal(state) {
  const p = state.papers.find(item => item.id === paperId);
  return { id: p.id, sha256: p.sha256, title: p.title, tags: p.tags, starred: p.starred, status: p.status, lastPage: p.lastPage, pageCount: p.pageCount, collectionId: p.collectionId, notes: state.notes, annotations: state.annotations };
}
try {
  await mkdir(runDir, { recursive: true }); await checkpoint();
  assert.equal(process.env.QIDU_INTERNAL_SEARCH_BUILDREADY, '1', 'Wait for lead BUILDREADY; set QIDU_INTERNAL_SEARCH_BUILDREADY=1');
  assert.equal(process.env.QIDU_INTERNAL_SEARCH_EXCLUSIVE, '1', 'Wait for exclusive native slot; set QIDU_INTERNAL_SEARCH_EXCLUSIVE=1');
  assert.equal(process.argv.length, 2, 'No live-provider or user database arguments accepted');
  report.buildHashes = await buildHashes(); report.scriptHash = await hashFile(fileURLToPath(import.meta.url));
  const playwright = await import('@playwright/test'); expect = playwright.expect; electronLaunch = playwright._electron.launch.bind(playwright._electron); electronPath = (await import('electron')).default;
  root = await mkdtemp(join(tmpdir(), 'qidu-internal-search-')); dataDir = join(root, 'profile'); await mkdir(dataDir);
  report.isolatedRoot = root; report.isolatedDataDir = dataDir;
  pdfPath = join(root, 'matching-evidence.pdf'); wrongPath = join(root, 'wrong-evidence.pdf');
  await writeFile(pdfPath, fixturePdf(title, doi)); await writeFile(wrongPath, fixturePdf('Unrelated Marine Habitat Measurements', '10.9999/unrelated-marine'));
  report.fixtureHashes = { matching: await hashFile(pdfPath), wrong: await hashFile(wrongPath) };
  bootstrap = join(root, 'bootstrap.cjs');
  await writeFile(bootstrap, '(' + installMainStubs.toString() + ')(' + JSON.stringify({ title, doi, userTitle, titleNoise }) + ');\nrequire(' + JSON.stringify(join(workspace, 'dist/main/index.cjs')) + ');\n');
  await launch();
  await group('01 native isolation and default tabs', async () => {
    assert.equal((await snapshot()).papers.length, 0); assert.equal((await references()).length, 0);
    assert.deepEqual(await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process })), { require: 'undefined', process: 'undefined' });
    report.webPreferences = await app.evaluate(({ BrowserWindow }) => { const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, preload: p.preload }; });
    assert.equal(report.webPreferences.sandbox, true); assert.equal(report.webPreferences.contextIsolation, true); assert.equal(report.webPreferences.nodeIntegration, false);
    await button('学术搜索').click(); await expect(scene().getByRole('tab', { name: '网页搜索', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(scene().getByRole('tab', { name: /^已保存书目/ })).toBeVisible(); await scene().getByRole('tab', { name: '网页搜索', exact: true }).click();
    await page.getByLabel('学术检索词', { exact: true }).fill('native search evidence'); await button('搜索', page.locator('#academic-web-panel')).click();
    await expect.poll(() => page.evaluate(async () => (await window.qidu.embeddedBrowserState()).url)).toContain('scholar.google');
    const external = await app.evaluate(() => globalThis.__internalSearch.external); assert.equal(external.length, 0);
  });
  await group('01b default title mode filters broad candidates to zero or one', async () => {
    await openSearch();
    const mode = panel().getByLabel('检索方式', { exact: true });
    await expect(mode).toHaveValue('title');
    await expect(panel().getByLabel('完整题名', { exact: true })).toBeVisible();
    await submitSearch(userTitle);
    await expect(panel()).toContainText('未在本次候选中找到题名一致的书目');
    await expect(panel().getByRole('article')).toHaveCount(0);
    await expect(panel().getByRole('status')).toHaveText('本次找到 0 条题名一致的书目');
    await expect(panel().getByRole('navigation', { name: '检索结果分页' })).toHaveCount(0);
    await expect(button('下一页', panel())).toHaveCount(0); await expect(button('上一页', panel())).toHaveCount(0);
    const emptyText = await panel().innerText();
    assert.doesNotMatch(emptyText, /43,?729|TITLE-SEARCH-NOISE|Native Research Result 2/);
    const zero = await page.evaluate(query => window.qidu.searchAcademic({ query, page: 1, mode: 'title' }), userTitle);
    assert.equal(zero.mode, 'title'); assert.equal(zero.total, 0); assert.equal(zero.checkedCandidates, 2); assert.equal(zero.items.length, 0);
    await capture('title-zero-user-query');
    await button('前往网页搜索', panel()).click();
    await expect(page.getByLabel('学术检索词', { exact: true })).toHaveValue(userTitle);
    await openSearch();
    await submitSearch(title);
    await expect(panel().getByRole('article')).toHaveCount(1); await expect(card()).toContainText(doi);
    await expect(panel().getByRole('status')).toHaveText('本次找到 1 条题名一致的书目');
    await expect(panel().getByRole('navigation', { name: '检索结果分页' })).toHaveCount(0);
    await expect(button('下一页', panel())).toHaveCount(0); await expect(button('上一页', panel())).toHaveCount(0);
    const matchText = await panel().innerText(); assert.doesNotMatch(matchText, /43,?729|TITLE-SEARCH-NOISE/);
    const one = await page.evaluate(query => window.qidu.searchAcademic({ query, page: 1, mode: 'title' }), title);
    assert.equal(one.mode, 'title'); assert.equal(one.total, 1); assert.equal(one.checkedCandidates, 2);
    assert.equal(one.items.length, 1); assert.equal(one.items[0].metadata.title, title);
    const calls = await app.evaluate(() => globalThis.__internalSearch.calls.filter(call => call.mode === 'title'));
    assert.equal(calls.length, 2, 'cached real IPC checks must not request more candidates');
    assert.deepEqual(calls.map(call => call.query), [userTitle, title]);
    for (const call of calls) {
      const params = new URL(call.url).searchParams;
      assert.equal(params.get('query.title'), call.query); assert.equal(params.has('query'), false);
      assert.equal(params.get('rows'), '100'); assert.equal(params.get('offset'), '0'); assert.equal(call.rawTotal, 43729);
    }
    report.titleRegression = { rawTotal: 43729, zero, one, emptyText, matchText, calls, noiseAbsent: true, rawTotalAbsent: true, paginationAbsent: true };
    await capture('title-one-exact-match');
    await mode.selectOption('keyword'); await expect(mode).toHaveValue('keyword');
    await expect(panel().getByRole('article')).toHaveCount(0);
    await expect(panel().getByRole('status')).toHaveCount(0);
  });
  await group('02 UI search loading pagination and responsive hitchecks', async () => {
    await search('acceptance-evidence'); await expect(panel().getByRole('article')).toHaveCount(20); await expect(card()).toContainText(doi);
    for (const width of [800, 1024, 1440]) {
      await resize(width); await hitcheck(button('检索文献', panel()), width + ' search'); await hitcheck(button('保存书目', card()), width + ' save');
      await hitcheck(button('关联本地 PDF', card()), width + ' link PDF'); await scene().evaluate(node => node.scrollTo(0, 0));
      const layout = await page.evaluate(() => ({ width: innerWidth, documentWidth: document.documentElement.scrollWidth })); assert.ok(layout.documentWidth <= layout.width + 1, 'no horizontal viewport overflow');
      await capture('results-' + width);
    }
    await button('下一页', panel()).click(); await expect(panel().getByRole('article')).toHaveCount(1); await expect(panel()).toContainText('Native Research Result 21'); await expect(button('下一页', panel())).toBeDisabled();
    await button('上一页', panel()).click(); await expect(panel().getByRole('article')).toHaveCount(20);
    const calls = await app.evaluate(() => globalThis.__internalSearch.calls.filter(c => c.query === 'acceptance-evidence'));
    assert.deepEqual(calls.map(c => new URL(c.url).searchParams.get('offset')), ['0']); report.paginationCalls = calls;
  });
  await group('03 empty and HTTP429 retry', async () => {
    await search('acceptance-empty'); await expect(panel()).toContainText('本次候选没有包含全部关键词的书目'); await expect(button('下一页', panel())).toHaveCount(0); await capture('empty');
    await search('acceptance-rate-limit'); await expect(panel().getByRole('alert')).toContainText('429'); await capture('rate-limit');
    await button('重试检索', panel()).click(); await expect(panel().getByRole('article')).toHaveCount(20);
    assert.equal(await app.evaluate(() => globalThis.__internalSearch.counts['acceptance-rate-limit']), 2);
  });
  await group('04 details source save deduplication and removal', async () => {
    await card().locator('summary').click(); await expect(card()).toContainText('Fixed abstract with careful evidence & reproducibility.'); await expect(card()).toContainText('Fixture Press');
    await button('查看来源', card()).click();
    await expect(scene().getByRole('tab', { name: '网页搜索', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => page.evaluate(async () => (await window.qidu.embeddedBrowserState()).url)).toBe('https://doi.org/' + doi);
    assert.equal((await app.evaluate(() => globalThis.__internalSearch.external)).length, 0);
    await openSearch();
    await button('保存书目', card()).click(); await expect(button('已保存', card())).toBeDisabled(); await expect.poll(async () => (await references()).length).toBe(1);
    referenceId = (await references())[0].id;
    // Native IPC idempotency check supplements the UI's disabled save control, never replaces the UI save.
    const duplicate = await page.evaluate(async id => { const reference = (await window.qidu.savedReferences()).find(item => item.result.id === id); return window.qidu.saveSearchResult(id, reference.result.retrievedAt); }, doi); assert.equal(duplicate.id, referenceId); assert.equal((await references()).length, 1); assert.equal((await snapshot()).papers.length, 0);
    const second = panel().getByRole('article').nth(1); await button('保存书目', second).click(); await expect.poll(async () => (await references()).length).toBe(2);
    await openSearch(true); await savedPanel().getByRole('article').filter({ hasText: 'Native Research Result 2' }).getByRole('button', { name: '移除书目', exact: true }).click();
    await expect.poll(async () => (await references()).length).toBe(1); await expect(card(true)).toBeVisible(); await capture('saved-bibliography');
  });
  await group('05 native PDF association cancel mismatch success duplicate', async () => {
    await dialogs(); await button('关联本地 PDF', card(true)).click(); await expect(feedback()).toContainText('已取消'); assert.equal((await snapshot()).papers.length, 0);
    await dialogs([wrongPath]); await button('关联本地 PDF', card(true)).click(); await expect(feedback()).toHaveAttribute('role', 'alert'); assert.equal((await snapshot()).papers.length, 0); report.wrongPdfRejection = await feedback().innerText(); assert.match(report.wrongPdfRejection, /DOI|同一篇|身份/);
    await dialogs([pdfPath]); await button('关联本地 PDF', card(true)).click(); await expect.poll(async () => (await snapshot()).papers.length, { timeout: 30000 }).toBe(1);
    await expect(feedback()).toContainText('PDF 已验证'); paperId = (await snapshot()).papers[0].id; assert.equal((await current()).sha256, report.fixtureHashes.matching);
    await button('关联本地 PDF', card(true)).click(); await expect(feedback()).toContainText('已在文献库'); assert.equal((await snapshot()).papers.length, 1); await capture('linked-pdf');
  });
  await group('06 existing PDF preview optimistic lock and personal data retention', async () => {
    // Seed personal state through the real sandbox preload/IPC, then reload so the UI uses that exact snapshot.
    await page.evaluate(async ({ paperId, nickname, note }) => { await window.qidu.updatePaper(paperId, { title: nickname, bibliographicTitle: 'Existing provisional title', authors: 'Existing Author', venue: 'Existing Venue', titleSource: 'manual', tags: ['retained'], starred: true, status: 'reading' }); await window.qidu.saveNote(paperId, note); await window.qidu.savePosition(paperId, 2, 2); }, { paperId, nickname, note });
    await page.reload(); await openSearch(true); const retained = personal(await snapshot()); report.personalBefore = retained;
    await button('补全已有文献', card(true)).click(); await card(true).getByLabel('选择文献库中的 PDF 文献', { exact: true }).selectOption(paperId);
    await expect(card(true).getByRole('table')).toContainText('Existing provisional title'); await expect(card(true).getByRole('table')).toContainText(title); assert.equal((await current()).bibliographicTitle, 'Existing provisional title');
    await capture('metadata-preview');
    const staleBefore = (await current()).updatedAt;
    await page.evaluate(id => window.qidu.updatePaper(id, { venue: 'Concurrent revision' }), paperId); assert.notEqual((await current()).updatedAt, staleBefore);
    const concurrent = await current(); await button('确认采用以上书目信息', card(true)).click(); await expect(feedback()).toHaveAttribute('role', 'alert');
    assert.deepEqual(await current(), concurrent); report.optimisticLockRejection = await feedback().innerText(); assert.match(report.optimisticLockRejection, /变化|更新/);
    await page.reload(); await openSearch(true); await button('补全已有文献', card(true)).click(); await card(true).getByLabel('选择文献库中的 PDF 文献', { exact: true }).selectOption(paperId);
    await button('确认采用以上书目信息', card(true)).click(); await expect(feedback()).toContainText('已按确认的来源');
    assert.equal((await current()).bibliographicTitle, title); assert.equal((await current()).titleSource, 'crossref'); assert.deepEqual(personal(await snapshot()), retained);
    // A saved snapshot must not silently replace the newer B metadata visible in this card.
    const savedA = (await references())[0]; await search('acceptance-fresh-b'); await expect(card()).toContainText('Fresh Displayed Journal B');
    await button('补全已有文献', card()).click(); await card().getByLabel('选择文献库中的 PDF 文献', { exact: true }).selectOption(paperId);
    await expect(card().getByRole('table')).toContainText('Fresh Displayed Journal B'); await button('确认采用以上书目信息', card()).click();
    await expect.poll(async () => (await current()).venue).toBe('Fresh Displayed Journal B'); assert.equal((await current()).year, 2025); assert.equal((await current()).bibliography.volume, '25');
    assert.deepEqual((await references())[0], savedA); assert.notEqual((await current()).bibliography.retrievedAt, savedA.result.retrievedAt); assert.deepEqual(personal(await snapshot()), retained);
    report.displayedSnapshotApplied = { savedA: savedA.result, appliedB: await current() };
    // Another real IPC search replaces cached B while its UI card stays visible: fail closed, never fall back to A/C.
    await page.evaluate(() => window.qidu.searchAcademic({ query: 'acceptance-fresh-c', page: 1, mode: 'keyword' }));
    const externalBefore = (await app.evaluate(() => globalThis.__internalSearch.external)).length; const paperBefore = await current();
    await button('查看来源', card()).click(); await expect(feedback()).toHaveAttribute('role', 'alert');
    report.staleResultRejection = await feedback().innerText(); assert.match(report.staleResultRejection, /变化|过期|重新/);
    assert.equal((await app.evaluate(() => globalThis.__internalSearch.external)).length, externalBefore); assert.deepEqual(await current(), paperBefore); report.appliedPaper = await current();
  });
  await group('07 restart offline saved bibliography and native PDF rendering', async () => {
    const before = await references(); await close(); await launch(true); await openSearch(true); assert.deepEqual(await references(), before); await expect(card(true)).toContainText(title);
    await card(true).locator('summary').click(); await expect(card(true)).toContainText('Fixed abstract'); assert.equal((await app.evaluate(() => globalThis.__internalSearch.calls)).length, 0); await capture('offline-saved');
    await page.getByRole('button', { name: /^全部文献/ }).click(); await page.locator('.paper-row[data-paper-id="' + paperId + '"] .paper-select').click(); await button('打开文献').click();
    const region = page.getByRole('region', { name: 'PDF 第 2 页', exact: true }); await expect(region).toHaveAttribute('aria-busy', 'false'); await expect(region.locator('canvas')).toBeVisible();
    await expect(region.locator('.reader-text-host')).toContainText('Native PDF evidence page 2.'); await capture('offline-native-pdf'); await button('返回文献库').click();
    assert.deepEqual(personal(await snapshot()), report.personalBefore);
  });
  await group('08 backup restore references and closed SQLite audit', async () => {
    const saved = await references(), before = personal(await snapshot());
    await dialogs([root]); await button('设置').click(); const settings = page.getByRole('dialog', { name: '设置', exact: true }); await button('备份', settings).click();
    await expect.poll(async () => (await readdir(root)).filter(name => name.startsWith('qidu-backup-')).length).toBe(1);
    const backup = join(root, (await readdir(root)).find(name => name.startsWith('qidu-backup-'))); report.backupPath = backup;
    await button('关闭设置', settings).click(); await openSearch(true); await button('移除书目', card(true)).click(); await expect.poll(async () => (await references()).length).toBe(0);
    await dialogs([backup]); await button('设置').click(); await button('恢复', settings).click(); await expect.poll(async () => (await references()).length).toBe(1); await button('关闭设置', settings).click();
    assert.deepEqual(await references(), saved); assert.deepEqual(personal(await snapshot()), before); await openSearch(true); await expect(card(true)).toBeVisible(); await capture('restored-saved');
    report.finalReferences = await references(); report.finalPaper = await current(); await close();
    const { DatabaseSync } = await import('node:sqlite'); const db = new DatabaseSync(join(dataDir, 'library', 'library.sqlite'), { readOnly: true });
    try { assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.deepEqual(db.prepare('SELECT payload FROM saved_references ORDER BY rowid').all().map(row => JSON.parse(row.payload)), saved); assert.deepEqual(JSON.parse(db.prepare('SELECT payload FROM papers WHERE id=?').get(paperId).payload), report.finalPaper); report.nativeSQLite = true; } finally { db.close(); }
    assert.equal(await hashFile(pdfPath), report.fixtureHashes.matching); assert.equal(await hashFile(wrongPath), report.fixtureHashes.wrong); assert.equal(await hashFile(join(dataDir, 'library', 'objects', report.fixtureHashes.matching + '.pdf')), report.fixtureHashes.matching);
  });
  assert.deepEqual(report.errors, []); assert.ok(report.network.length >= 4);
  for (const call of report.network) { assert.equal(call.method, 'GET'); assert.equal(call.body, null); for (const value of [dataDir, pdfPath, nickname, note]) assert.ok(!decodeURIComponent(call.url).includes(value), 'private state absent from requests'); }
  report.buildHashesAfter = await buildHashes(); assert.deepEqual(report.buildHashesAfter, report.buildHashes, 'build artifacts immutable during exclusive slot');
  report.passed = true; report.completed = true; stage = 'completed';
} catch (error) {
  report.passed = false; report.error = error instanceof Error ? error.stack : String(error); report.failedGroup = stage; process.exitCode = 1;
  if (page) { await capture('failure').catch(() => undefined); report.failureText = await page.locator('body').innerText().catch(() => 'unavailable'); }
} finally {
  for (const launched of launches) {
    const processHandle = launched.process(), pid = processHandle.pid;
    try { const state = await launched.evaluate(() => globalThis.__internalSearch); report.network.push(...state.calls); report.external.push(...state.external); } catch { /* process may already be gone */ }
    try { await launched.close(); report.closedApps.push({ pid, closed: true }); launches.delete(launched); }
    catch (error) { report.cleanupErrors.push(String(error)); processHandle.kill(); report.closedApps.push({ pid, closed: false, killRequested: true }); }
  }
  report.allAppsClosed = launches.size === 0;
  if (report.buildHashes && !report.buildHashesAfter) {
    try { report.buildHashesAfter = await buildHashes(); assert.deepEqual(report.buildHashesAfter, report.buildHashes, 'build artifacts changed during acceptance'); }
    catch (error) { report.cleanupErrors.push(String(error)); }
  }
  if (root && report.allAppsClosed) {
    try { assert.ok(basename(root).startsWith('qidu-internal-search-')); assert.equal(dirname(root), resolve(tmpdir())); await rm(root, { recursive: true, force: true }); report.cleanup = { temporaryRoot: root, removed: true }; }
    catch (error) { report.cleanupErrors.push(String(error)); }
  }
  if (report.cleanupErrors.length || !report.allAppsClosed) { report.passed = false; process.exitCode = 1; }
  report.finishedAt = new Date().toISOString(); await mkdir(runDir, { recursive: true }); await checkpoint(stage);
  console.log(JSON.stringify({ passed: report.passed, runId, stage, reportPath, groups: report.groups.length, allAppsClosed: report.allAppsClosed, cleanup: report.cleanup, error: report.error }, null, 2));
}
