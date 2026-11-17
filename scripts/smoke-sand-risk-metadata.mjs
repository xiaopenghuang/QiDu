import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Run only after the final build is ready and the native desktop slot is released.
// Only native dialogs and fetch failures are mocked. Extraction and rendering use the real PDF.
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const reports = join(workspace, 'reports');
const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const runDir = join(reports, 'sand-risk-' + runId);
const reportPath = join(runDir, 'acceptance.json');
const latestPath = join(reports, 'sand-risk-acceptance.json');
const source = 'E:/1/Downloads/数据-机理权重动态调节驱动的压裂砂堵风险预警模型_李雨峰.pdf';
const expectedHash = 'f6531a4e3c47d12a3671912bc2d3dd4ee3e1973bee191eb5ab7050cec57221e9';
const expected = { title: '数据-机理权重动态调节驱动的压裂砂堵风险预警模型', authors: ['李雨峰', '盛茂', '庄晓莹', '谷丽宏', '田守嶒'], year: 2026, venue: '钻采工艺', volume: '49', issue: '1', pages: '229-238', doi: '10.3969/j.issn.1006-768x.2026.01.25', pageCount: 10 };
const legacyTitle = '数据- 机理权重动态调节驱动的 压裂砂堵风险预警模型';
const normalizeTitle = value => value.replace(/\s+/gu, '');
const spacedTitle = new RegExp([...expected.title].join('\\s*'), 'u');
const nickname = '我的砂堵风险预警阅读记录';
const note = '重试识别必须保留的实际论文笔记';
const report = { passed: false, startedAt: new Date().toISOString(), runId, source, expectedHash, expected, actualPaperPdfUsed: false, generatedFixture: false, actualUserDatabaseAccessed: false, networkPolicy: 'global fetch only HTTP503/offline; no native fetch fallback', checks: [], network: [], screenshots: [], errors: [], cleanupErrors: [] };
let stage = 'initialization', root, dataDir, databasePath, sourceHash, app, page, id, retained;
let electronLaunch, expect, electronPath, DatabaseSync;
const launches = new Set();
const hashFile = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const current = async () => (await snapshot()).papers.find(p => p.sha256 === expectedHash);
const information = () => page.getByRole('region', { name: '论文信息', exact: true });
const click = name => page.getByRole('button', { name, exact: true }).click();
const calls = () => app.evaluate(() => globalThis.__sandRiskCalls ?? []);
function formal(paper) {
  return Object.fromEntries(['id', 'sha256', 'bibliographicTitle', 'authors', 'year', 'venue', 'doi', 'titleSource', 'bibliography', 'pageCount'].map(key => [key, paper[key]]));
}
function retainedData(state) {
  const p = state.papers.find(paper => paper.id === id);
  return { id: p.id, sha256: p.sha256, title: p.title, tags: p.tags, starred: p.starred, status: p.status, collectionId: p.collectionId, lastPage: p.lastPage, pageCount: p.pageCount, notes: state.notes, annotations: state.annotations, collections: state.collections, topicNotes: state.topicNotes };
}
function assertMetadata(paper) {
  assert.ok(paper, 'actual source record exists');
  assert.equal(normalizeTitle(paper.bibliographicTitle), expected.title);
  assert.deepEqual(paper.authors.split(/\s*[;，]\s*/ ), expected.authors);
  assert.equal(paper.year, expected.year); assert.equal(paper.venue, expected.venue); assert.equal(paper.doi, expected.doi);
  assert.equal(paper.pageCount, expected.pageCount); assert.equal(paper.titleSource, 'pdf');
  assert.deepEqual(paper.bibliography.authors.map(author => author.literal), expected.authors);
  for (const key of ['volume', 'issue', 'pages']) assert.equal(paper.bibliography[key], expected[key]);
  assert.equal(paper.bibliography.type, 'article-journal'); assert.equal(paper.bibliography.version, 'published'); assert.equal(paper.bibliography.source, 'pdf');
}
async function capture(label) {
  const path = join(runDir, label + '.png'); await page.screenshot({ path });
  report.screenshots.push({ label, path, sha256: await hashFile(path) }); return path;
}
async function openInformation() {
  await page.locator('.paper-row[data-paper-id="' + id + '"] .paper-select').click();
  await page.getByRole('tab', { name: '信息', exact: true }).click(); await expect(information()).toBeVisible();
}
async function assertUI() {
  await expect(information()).toContainText(spacedTitle);
  for (const value of [...expected.authors, String(expected.year), expected.venue, expected.volume + ' / ' + expected.issue, expected.pages, expected.doi]) await expect(information()).toContainText(value);
}
async function dialogs(paths = [], output = '') {
  await app.evaluate(({ dialog }, args) => {
    dialog.showOpenDialog = async () => ({ canceled: !args.paths.length, filePaths: args.paths });
    dialog.showSaveDialog = async () => ({ canceled: !args.output, filePath: args.output });
  }, { paths, output });
}
async function launch(mode = '503') {
  const env = { ...process.env, QIDU_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electronLaunch({ executablePath: electronPath, args: ['.'], cwd: workspace, env, timeout: 60000 }); launches.add(app);
  await app.evaluate((_, mode) => {
    globalThis.__sandRiskCalls = [];
    globalThis.fetch = async (input, init) => {
      const call = { mode, url: typeof input === 'string' || input instanceof URL ? String(input) : input.url, method: init?.method ?? 'GET', body: init?.body ?? null, redirect: init?.redirect, credentials: init?.credentials, status: mode === '503' ? 503 : null };
      globalThis.__sandRiskCalls.push(call);
      if (mode === 'offline') throw new Error('Intentional sand-risk acceptance offline');
      return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } });
    };
  }, mode);
  page = await app.firstWindow(); page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.errors.push(error.message));
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
  assert.equal(resolve(await app.evaluate(({ app }) => app.getPath('userData'))), resolve(dataDir));
}
async function close() {
  if (!app) return;
  report.network.push(...await calls());
  const closing = app; await closing.close(); launches.delete(closing); app = undefined; page = undefined;
}
async function waitSettled() {
  await expect.poll(async () => ['partial', 'error', 'ready'].includes((await current())?.metadataStatus?.state), { timeout: 30000 }).toBe(true);
}
async function retry() {
  const before = (await calls()).length;
  await information().getByRole('button', { name: '重试识别', exact: true }).click();
  await expect.poll(async () => (await calls()).length, { timeout: 30000 }).toBeGreaterThan(before);
  await waitSettled();
}
function seedLegacy(manual = false) {
  assert.equal(app, undefined, 'SQLite seeds require Electron closed');
  assert.equal(databasePath, join(root, 'user-data', 'library', 'library.sqlite'));
  const db = new DatabaseSync(databasePath);
  try {
    const row = db.prepare('SELECT payload FROM papers WHERE id=?').get(id); assert.ok(row);
    const paper = JSON.parse(row.payload);
    // Faithful production output: correct five literal authors, layout spaces, no publication fields.
    Object.assign(paper, { bibliographicTitle: legacyTitle, authors: expected.authors.join('，'), year: null, venue: '', doi: '', titleSource: manual ? 'manual' : 'pdf', metadataStatus: { state: 'partial', message: '已保留现有论文信息；暂未找到可安全采用的唯一匹配记录' }, bibliography: { type: 'unknown', authors: expected.authors.map(literal => ({ literal })), volume: '', issue: '', pages: '', publisher: '', url: '', version: 'unknown', source: 'pdf' } });
    assert.equal(db.prepare('UPDATE papers SET payload=? WHERE id=?').run(JSON.stringify(paper), id).changes, 1);
    return paper;
  } finally { db.close(); }
}
async function checkpoint(next) {
  stage = next; report.stage = stage; report.reportPath = reportPath;
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  await writeFile(latestPath, JSON.stringify(report, null, 2));
}
async function buildArtifacts() {
  const directory = join(workspace, 'dist'); const files = [];
  async function walk(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.push(full);
      else throw new Error('Unexpected build artifact link: ' + full);
    }
  }
  await walk(directory); files.sort();
  for (const required of ['main/index.cjs', 'preload/index.cjs', 'renderer/index.html']) assert.ok(files.some(path => relative(directory, path).replaceAll('\\', '/') === required), 'required build: ' + required);
  const hashes = [];
  for (const path of files) hashes.push({ path: relative(workspace, path).replaceAll('\\', '/'), sha256: await hashFile(path) });
  return hashes;
}
async function assertCanvas(region, label) {
  const canvas = region.locator('canvas'); await expect(canvas).toBeVisible();
  const evidence = await canvas.evaluate(node => {
    const context = node.getContext('2d'); if (!context) return { width: node.width, height: node.height, colors: 0 };
    const pixels = context.getImageData(0, 0, node.width, node.height).data; const colors = new Set();
    for (let offset = 0; offset < pixels.length; offset += 16) if (pixels[offset + 3]) colors.add([pixels[offset], pixels[offset + 1], pixels[offset + 2]].join(','));
    return { width: node.width, height: node.height, colors: colors.size };
  });
  assert.ok(evidence.width > 100 && evidence.height > 100 && evidence.colors > 8, label + ' has real nonblank raster content');
  (report.rendering ??= {})[label] = evidence;
}
async function observeImportDismissal() {
  await page.evaluate(() => {
    const evidence = { report: {}, notice: {} }; window.__sandRiskImport = evidence;
    const observer = new MutationObserver(() => {
      const now = performance.now();
      for (const [key, selector] of [['report', '.import-progress'], ['notice', 'div.feedback[role="status"]']]) {
        const node = document.querySelector(selector);
        const present = Boolean(node && (node.textContent ?? '').includes('导入完成'));
        if (present && evidence[key].visibleAt === undefined) evidence[key].visibleAt = now;
        if (!present && evidence[key].visibleAt !== undefined && evidence[key].removedAt === undefined) evidence[key].removedAt = now;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    window.__sandRiskImportObserver = observer;
  });
}
async function assertImportDismissal() {
  const progress = page.getByRole('region', { name: 'PDF 导入进度', exact: true });
  const notice = page.locator('div.feedback[role="status"]').filter({ hasText: '导入完成' });
  await expect(progress).toContainText('已导入 1 篇'); await expect(notice).toBeVisible();
  await capture('fresh-import-success-visible');
  // Auto-wait rather than sleep, without clicking either dismiss button.
  await expect(progress).toHaveCount(0, { timeout: 8000 }); await expect(notice).toHaveCount(0, { timeout: 1000 });
  report.importDismissal = await page.evaluate(() => { window.__sandRiskImportObserver.disconnect(); return window.__sandRiskImport; });
  for (const key of ['report', 'notice']) {
    const observed = report.importDismissal[key]; observed.elapsedMs = observed.removedAt - observed.visibleAt;
    assert.ok(observed.elapsedMs >= 4000 && observed.elapsedMs <= 8000, key + ' automatically disappears approximately five seconds after success');
  }
  await capture('fresh-import-success-dismissed'); report.checks.push('Successful import report and notice appear, then automatically disappear after about five seconds');
}
async function assertFailedImportDismissal() {
  const invalidPath = join(root, 'invalid.pdf');
  await writeFile(invalidPath, 'sand-risk acceptance negative control: these bytes are not a PDF');
  report.negativeControl = { path: invalidPath, kind: 'non-PDF bytes with PDF extension', sha256: await hashFile(invalidPath) };
  const before = await snapshot(); assert.equal(before.papers.length, 1);
  await dialogs([invalidPath]); await observeImportDismissal(); await click('导入 PDF');
  const progress = page.getByRole('region', { name: 'PDF 导入进度', exact: true });
  const error = page.locator('div.feedback.error[role="alert"]');
  const notice = page.locator('div.feedback[role="status"]').filter({ hasText: '导入完成' });
  await expect(progress).toContainText('失败 1 项'); await expect(progress).toContainText('已导入 0 篇');
  await expect(error).toBeVisible(); await expect(error).toContainText('invalid.pdf');
  const errorText = await error.innerText(); await capture('failed-import-visible');
  // The shared feedback surface shows the error instead of the notice when errors exist.
  await expect(progress).toHaveCount(0, { timeout: 16000 }); await expect(notice).toHaveCount(0);
  await expect(error).toBeVisible(); await expect(error).toHaveText(errorText, { useInnerText: true });
  report.failedImportDismissal = await page.evaluate(() => { window.__sandRiskImportObserver.disconnect(); return window.__sandRiskImport; });
  const observed = report.failedImportDismissal.report; observed.elapsedMs = observed.removedAt - observed.visibleAt;
  assert.ok(observed.elapsedMs >= 11000 && observed.elapsedMs <= 16000, 'failure report automatically disappears approximately twelve seconds after completion');
  report.failedImportDismissal.errorRetained = errorText;
  assert.equal((await snapshot()).papers.length, 1); assert.equal((await current()).id, id);
  assertMetadata(await current()); await capture('failed-import-dismissed-error-retained');
  await error.getByRole('button', { name: '关闭提示', exact: true }).click(); await expect(error).toHaveCount(0);
  report.checks.push('Invalid temporary PDF import fails once; report disappears after about twelve seconds, error remains until manually closed, real paper count stays one');
}
async function integrity() {
  report.sourceHashAfter = await hashFile(source); report.sourceUnchanged = report.sourceHashAfter === expectedHash;
  assert.ok(report.sourceUnchanged, 'source PDF SHA256 unchanged');
  if (id) {
    report.importedCopyHash = await hashFile(join(dataDir, 'library', 'objects', expectedHash + '.pdf'));
    report.importedCopyUnchanged = report.importedCopyHash === expectedHash; assert.ok(report.importedCopyUnchanged, 'managed original SHA256 unchanged');
  }
}
try {
  await mkdir(runDir, { recursive: true });
  await checkpoint('initialization');
  report.buildArtifacts = await buildArtifacts();
  report.scriptHash = await hashFile(fileURLToPath(import.meta.url));
  await checkpoint('source verification');
  assert.equal(process.argv.length, 2, 'No live-network or other command-line modes accepted');
  ({ DatabaseSync } = await import('node:sqlite'));
  const playwright = await import('@playwright/test'); electronLaunch = playwright._electron.launch.bind(playwright._electron); expect = playwright.expect;
  electronPath = (await import('electron')).default;
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  root = await mkdtemp(join(tmpdir(), 'qidu-sand-risk-')); dataDir = join(root, 'user-data'); databasePath = join(dataDir, 'library', 'library.sqlite'); report.isolatedDataDir = dataDir;
  sourceHash = await hashFile(source); report.sourceHash = sourceHash; assert.equal(sourceHash, expectedHash);
  report.actualPaperPdfUsed = true;
  const loading = getDocument({ data: new Uint8Array(await readFile(source)), useSystemFonts: true, isEvalSupported: false });
  try {
    const doc = await loading.promise; assert.equal(doc.numPages, expected.pageCount); report.sourcePageCount = doc.numPages;
    report.sourceInfo = (await doc.getMetadata()).info;
    const first = await doc.getPage(1); const text = (await first.getTextContent()).items.filter(item => 'str' in item).map(item => item.str).join('');
    const compactText = text.replace(/\s/g, '');
    for (const value of [expected.title, ...expected.authors, expected.venue]) assert.ok(compactText.includes(value), 'first-page source evidence: ' + value);
    assert.ok(compactText.toLowerCase().includes(expected.doi.toLowerCase()), 'first-page source DOI evidence: ' + expected.doi);
    await writeFile(join(runDir, 'source-first-page.txt'), text);
  } finally { await loading.destroy(); }
  report.checks.push('Fixed actual PDF hash, 10 physical pages, and first-page title/authors/venue/DOI independently verified');
  await checkpoint('fresh import with HTTP503'); await launch(); assert.equal((await snapshot()).papers.length, 0);
  await dialogs([source]); await observeImportDismissal(); await click('导入 PDF');
  await assertImportDismissal();
  await expect.poll(async () => (await current())?.id, { timeout: 30000 }).toBeTruthy(); id = (await current()).id;
  await waitSettled(); report.initialPaper = await current(); assertMetadata(report.initialPaper); assert.equal(report.initialPaper.title, basename(source, '.pdf'));
  assert.ok((await calls()).length > 0, 'real metadata queue reached failure-only fetch');
  await checkpoint('failed import report dismissal'); await assertFailedImportDismissal();
  await checkpoint('fresh import metadata UI'); await openInformation(); await assertUI(); await capture('fresh-import-metadata');
  const name = page.getByRole('textbox', { name: '名称', exact: true }); await name.fill(nickname); await name.press('Enter');
  await expect.poll(async () => (await current()).title).toBe(nickname);
  report.checks.push('Fresh native import extracts all journal fields and UI details despite HTTP503');
  await checkpoint('native PDF rendering and user data'); await click('打开文献');
  const firstPage = page.getByRole('region', { name: 'PDF 第 1 页', exact: true });
  await expect(firstPage).toHaveAttribute('aria-busy', 'false'); await expect(firstPage.locator('canvas')).toBeVisible();
  await expect(firstPage.locator('.reader-text-host')).toContainText(spacedTitle);
  await assertCanvas(firstPage, 'page1');
  await capture('actual-pdf-rendered'); await click('下一页');
  const secondPage = page.getByRole('region', { name: 'PDF 第 2 页', exact: true });
  await expect(secondPage).toHaveAttribute('aria-busy', 'false'); await assertCanvas(secondPage, 'page2'); await capture('actual-pdf-page2');
  await expect.poll(async () => (await current()).lastPage).toBe(2); await click('返回文献库');
  await page.evaluate(async ({ id, note }) => { await window.qidu.updatePaper(id, { tags: ['保留标签', '砂堵风险'], starred: true, status: 'reading' }); await window.qidu.saveNote(id, note); }, { id, note });
  retained = retainedData(await snapshot()); assert.equal(retained.title, nickname); assert.equal(retained.lastPage, 2); assert.equal(retained.notes[0].text, note);
  report.checks.push('Actual PDF canvas/text and page2 render; personal name, tags, notes, favorite and reading position saved');
  await checkpoint('legacy seed while closed'); await close(); report.legacyBefore = seedLegacy();
  await launch(); await openInformation(); assert.deepEqual(formal(await current()), formal(report.legacyBefore));
  assert.equal((await current()).bibliographicTitle, legacyTitle); assert.equal((await current()).authors, expected.authors.join('，')); assert.equal((await current()).year, null);
  await capture('legacy-production-seed');
  await checkpoint('legacy UI retry with HTTP503'); await retry(); report.legacyAfter = await current(); assertMetadata(report.legacyAfter);
  assert.equal(report.legacyAfter.id, id); assert.equal((await snapshot()).papers.length, 1); assert.deepEqual(retainedData(await snapshot()), retained);
  await assertUI(); await capture('legacy-repaired');
  report.checks.push('Exact production layout-title/five-author/null-year/unknown legacy row completed by UI retry under HTTP503; same ID and all personal data retained');
  await checkpoint('restart and offline retry'); await close(); await launch('offline'); await openInformation(); assertMetadata(await current());
  await retry(); assertMetadata(await current()); assert.deepEqual(retainedData(await snapshot()), retained); await assertUI();
  report.reopenedPaper = await current(); await capture('reopened-offline');
  report.checks.push('Repaired fields persist across native restart and offline retry without personal-data loss');
  await checkpoint('real export APIs'); report.exported = {};
  for (const format of ['bibtex', 'ris']) {
    const path = join(runDir, 'citation.' + (format === 'bibtex' ? 'bib' : 'ris')); await dialogs([], path);
    assert.equal(await page.evaluate(({ id, format }) => window.qidu.exportLibrary(format, [id]), { id, format }), true);
    const text = await readFile(path, 'utf8'); report.exported[format] = { path, text, sha256: await hashFile(path) };
    assert.ok(normalizeTitle(text).includes(expected.title));
    for (const value of [...expected.authors, expected.venue, expected.doi, String(expected.year)]) assert.ok(text.includes(value));
    assert.ok(!text.includes(nickname));
  }
  const bib = report.exported.bibtex.text, ris = report.exported.ris.text;
  assert.match(bib, /^@article\{/); for (const value of ['volume = {' + expected.volume + '}', 'number = {' + expected.issue + '}', 'pages = {' + expected.pages.replace('-', '--') + '}']) assert.ok(bib.includes(value));
  assert.ok(bib.includes('author = {' + expected.authors.map(name => '{' + name + '}').join(' and ') + '}'));
  for (const value of ['TY  - JOUR', 'PY  - ' + expected.year, 'VL  - ' + expected.volume, 'IS  - ' + expected.issue, 'SP  - ' + expected.pages.split('-')[0], 'EP  - ' + expected.pages.split('-')[1]]) assert.ok(ris.split('\n').includes(value));
  assert.deepEqual(ris.split('\n').filter(line => line.startsWith('AU  - ')).map(line => line.slice(6)), expected.authors);
  report.checks.push('Real export API/native save-dialog mocks write journal BibTeX/RIS with exact ordered authors, title/year/venue/volume/issue/pages/DOI');
  await checkpoint('manual provenance protection'); await close(); report.manualBefore = seedLegacy(true); await launch(); await openInformation();
  const callsBefore = (await calls()).length;
  await information().getByRole('button', { name: '重试识别', exact: true }).click();
  await expect.poll(async () => (await current()).metadataStatus?.state).toBe('ready');
  report.manualAfter = await current(); assert.deepEqual(formal(report.manualAfter), formal(report.manualBefore)); assert.deepEqual(retainedData(await snapshot()), retained);
  assert.equal((await calls()).length, callsBefore); await expect(information()).toContainText('已保留手动修正'); await capture('manual-preserved');
  await close(); await launch('offline'); assert.deepEqual(formal(await current()), formal(report.manualBefore)); assert.deepEqual(retainedData(await snapshot()), retained);
  report.checks.push('Same legacy fields marked manual remain untouched by UI refresh and restart, with no metadata fetch');
  await checkpoint('SQLite and immutable source audit'); report.finalPaper = await current(); await close();
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try { assert.deepEqual(JSON.parse(db.prepare('SELECT payload FROM papers WHERE id=?').get(id).payload), report.finalPaper); } finally { db.close(); }
  await integrity(); assert.deepEqual(report.errors, []);
  assert.ok(report.network.length >= 3); assert.ok(report.network.every(call => ['503', 'offline'].includes(call.mode) && call.method === 'GET' && call.body === null));
  for (const call of report.network) for (const value of [source, dataDir, nickname, note]) assert.ok(!decodeURIComponent(call.url).includes(value), 'no private data in metadata URL');
  report.checks.push('Closed SQLite payload equals IPC snapshot; source and stored original SHA256 unchanged; fresh temp data only');
  report.buildArtifactsAfter = await buildArtifacts(); assert.deepEqual(report.buildArtifactsAfter, report.buildArtifacts, 'build artifacts unchanged throughout exclusive desktop slot');
  report.passed = true; stage = 'completed';
} catch (error) {
  report.passed = false; report.error = error instanceof Error ? error.stack : String(error);
  await checkpoint(stage).catch(() => undefined);
  if (page) { await capture('failure').catch(() => undefined); report.failurePaper = await current().catch(() => undefined); }
  await integrity().catch(error => { report.integrityError = String(error); });
  process.exitCode = 1;
} finally {
  // Every successful launch is tracked even if initialization, assertions or close fail.
  for (const launched of launches) {
    if (launched === app) report.network.push(...await calls().catch(() => []));
    await launched.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); }).catch(() => undefined);
    await launched.close().catch(error => { report.cleanupErrors.push(String(error)); launched.process().kill(); });
  }
  if (report.cleanupErrors.length) { report.passed = false; process.exitCode = 1; }
  report.stage = stage; report.finishedAt = new Date().toISOString(); report.reportPath = reportPath;
  await mkdir(runDir, { recursive: true });
  const text = JSON.stringify(report, null, 2); await writeFile(reportPath, text); await writeFile(latestPath, text);
  await writeFile(join(runDir, 'hashes.json'), JSON.stringify({ buildArtifacts: report.buildArtifacts, buildArtifactsAfter: report.buildArtifactsAfter, scriptHash: report.scriptHash, source: report.sourceHash, sourceAfter: report.sourceHashAfter, importedCopy: report.importedCopyHash, screenshots: report.screenshots, exports: report.exported, reportSha256: await hashFile(reportPath) }, null, 2));
  console.log(JSON.stringify({ passed: report.passed, stage, reportPath, latestPath, checks: report.checks, error: report.error, cleanupErrors: report.cleanupErrors }, null, 2));
}
