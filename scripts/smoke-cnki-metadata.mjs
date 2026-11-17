import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Run only after the final build is ready and the native desktop slot is released.
// Only native dialogs and fetch failures are mocked. Extraction and rendering use the real PDF.
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const reports = join(workspace, 'reports');
const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const runDir = join(reports, 'cnki-' + runId);
const reportPath = join(runDir, 'acceptance.json');
const latestPath = join(reports, 'cnki-acceptance.json');
const source = 'E:/1/Downloads/机理和智能融合下压裂泵压预测及应用_李格轩.pdf';
const expectedHash = '746e9a93e81d29a4e20b159f5bd47c5e3b56fef013991c9a0b2ef71ed69b3085';
const expected = { title: '机理和智能融合下压裂泵压预测及应用', authors: ['李格轩', '陈志明', '胡连博', '廖新维', '张来斌'], year: 2024, venue: '石油科学通报', volume: '9', issue: '4', pages: '586-603', doi: '10.3969/j.issn.2096-1693.2024.04.044', pageCount: 18 };
const nickname = '我的压裂泵压预测阅读记录';
const note = '重试识别必须保留的实际论文笔记';
const report = { passed: false, runId, source, expectedHash, expected, actualPaperPdfUsed: false, generatedFixture: false, actualUserDatabaseAccessed: false, networkPolicy: 'global fetch only HTTP503/offline; no native fetch fallback', checks: [], network: [], screenshots: [], errors: [], cleanupErrors: [] };
let stage = 'initialization', root, dataDir, databasePath, sourceHash, app, page, id, retained;
let electronLaunch, expect, electronPath, DatabaseSync;
const launches = new Set();
const hashFile = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const current = async () => (await snapshot()).papers.find(p => p.sha256 === expectedHash);
const information = () => page.getByRole('region', { name: '论文信息', exact: true });
const click = name => page.getByRole('button', { name, exact: true }).click();
const calls = () => app.evaluate(() => globalThis.__cnkiCalls ?? []);
function formal(paper) {
  return Object.fromEntries(['id', 'sha256', 'bibliographicTitle', 'authors', 'year', 'venue', 'doi', 'titleSource', 'bibliography', 'pageCount'].map(key => [key, paper[key]]));
}
function retainedData(state) {
  const p = state.papers.find(paper => paper.id === id);
  return { id: p.id, sha256: p.sha256, title: p.title, tags: p.tags, starred: p.starred, status: p.status, collectionId: p.collectionId, lastPage: p.lastPage, pageCount: p.pageCount, notes: state.notes, annotations: state.annotations, collections: state.collections, topicNotes: state.topicNotes };
}
function assertMetadata(paper) {
  assert.ok(paper, 'actual source record exists');
  assert.equal(paper.bibliographicTitle, expected.title);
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
  for (const value of [expected.title, ...expected.authors, String(expected.year), expected.venue, '9 / 4', expected.pages, expected.doi]) await expect(information()).toContainText(value);
  await expect(information()).not.toContainText('CNKI');
  await expect(information()).not.toContainText('2016');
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
    globalThis.__cnkiCalls = [];
    globalThis.fetch = async (input, init) => {
      const call = { mode, url: typeof input === 'string' || input instanceof URL ? String(input) : input.url, method: init?.method ?? 'GET', body: init?.body ?? null, redirect: init?.redirect, credentials: init?.credentials, status: mode === '503' ? 503 : null };
      globalThis.__cnkiCalls.push(call);
      if (mode === 'offline') throw new Error('Intentional CNKI acceptance offline');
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
    Object.assign(paper, { bibliographicTitle: expected.title, authors: 'CNKI', year: 2016, venue: '', doi: '', titleSource: manual ? 'manual' : 'pdf', metadataStatus: { state: 'partial', message: '已保留现有论文信息；暂未找到可安全采用的唯一匹配记录' }, bibliography: { type: 'unknown', authors: [], volume: '', issue: '', pages: '', publisher: '', url: '', version: 'unknown', source: 'pdf' } });
    assert.equal(db.prepare('UPDATE papers SET payload=? WHERE id=?').run(JSON.stringify(paper), id).changes, 1);
    return paper;
  } finally { db.close(); }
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
  assert.equal(process.argv.length, 2, 'No live-network or other command-line modes accepted');
  ({ DatabaseSync } = await import('node:sqlite'));
  const playwright = await import('@playwright/test'); electronLaunch = playwright._electron.launch.bind(playwright._electron); expect = playwright.expect;
  electronPath = (await import('electron')).default;
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  root = await mkdtemp(join(tmpdir(), 'qidu-cnki-')); dataDir = join(root, 'user-data'); databasePath = join(dataDir, 'library', 'library.sqlite'); report.isolatedDataDir = dataDir;
  sourceHash = await hashFile(source); report.sourceHash = sourceHash; assert.equal(sourceHash, expectedHash);
  report.actualPaperPdfUsed = true;
  const loading = getDocument({ data: new Uint8Array(await readFile(source)), useSystemFonts: true, isEvalSupported: false });
  try {
    const doc = await loading.promise; assert.equal(doc.numPages, expected.pageCount); report.sourcePageCount = doc.numPages;
    report.sourceInfo = (await doc.getMetadata()).info;
    const first = await doc.getPage(1); const text = (await first.getTextContent()).items.filter(item => 'str' in item).map(item => item.str).join('');
    for (const value of [expected.title, ...expected.authors, expected.venue, expected.doi]) assert.ok(text.replace(/\s/g, '').includes(value), 'first-page source evidence: ' + value);
    await writeFile(join(runDir, 'source-first-page.txt'), text);
  } finally { await loading.destroy(); }
  report.checks.push('Fixed actual PDF hash, 18 physical pages, and first-page title/authors/venue/DOI independently verified');
  stage = 'fresh import with HTTP503'; await launch(); assert.equal((await snapshot()).papers.length, 0);
  await dialogs([source]); await click('导入 PDF');
  await expect.poll(async () => (await current())?.id, { timeout: 30000 }).toBeTruthy(); id = (await current()).id;
  await waitSettled(); report.initialPaper = await current(); assertMetadata(report.initialPaper); assert.equal(report.initialPaper.title, basename(source, '.pdf'));
  assert.ok((await calls()).length > 0, 'real metadata queue reached failure-only fetch');
  await openInformation(); await assertUI(); await capture('fresh-import-metadata');
  const name = page.getByRole('textbox', { name: '名称', exact: true }); await name.fill(nickname); await name.press('Enter');
  await expect.poll(async () => (await current()).title).toBe(nickname);
  report.checks.push('Fresh native import extracts all journal fields and UI details despite HTTP503');
  stage = 'native PDF rendering and user data'; await click('打开文献');
  const firstPage = page.getByRole('region', { name: 'PDF 第 1 页', exact: true });
  await expect(firstPage).toHaveAttribute('aria-busy', 'false'); await expect(firstPage.locator('canvas')).toBeVisible();
  await expect(firstPage.locator('.reader-text-host')).toContainText(expected.title);
  assert.ok(await firstPage.locator('canvas').evaluate(canvas => canvas.width > 100 && canvas.height > 100));
  await capture('actual-pdf-rendered'); await click('下一页');
  await expect(page.getByRole('region', { name: 'PDF 第 2 页', exact: true })).toHaveAttribute('aria-busy', 'false');
  await expect.poll(async () => (await current()).lastPage).toBe(2); await click('返回文献库');
  await page.evaluate(async ({ id, note }) => { await window.qidu.updatePaper(id, { tags: ['保留标签', '压裂泵压'], starred: true, status: 'reading' }); await window.qidu.saveNote(id, note); }, { id, note });
  retained = retainedData(await snapshot()); assert.equal(retained.title, nickname); assert.equal(retained.lastPage, 2); assert.equal(retained.notes[0].text, note);
  report.checks.push('Actual PDF canvas/text and page2 render; personal name, tags, notes, favorite and reading position saved');
  stage = 'clean independent search screenshot';
  await page.locator('.academic-search-entry').click(); await expect(page.locator('#academic-search-scene')).toBeVisible();
  const sidebar = await capture('sidebar-search'); await copyFile(sidebar, join(reports, 'cnki-sidebar-search.png'));
  await page.locator('.library-nav .nav-item').filter({ hasText: '全部文献' }).click();
  stage = 'legacy seed while closed'; await close(); report.legacyBefore = seedLegacy();
  await launch(); await openInformation(); assert.equal((await current()).authors, 'CNKI'); assert.equal((await current()).year, 2016);
  stage = 'legacy UI retry with HTTP503'; await retry(); report.legacyAfter = await current(); assertMetadata(report.legacyAfter);
  assert.equal(report.legacyAfter.id, id); assert.equal((await snapshot()).papers.length, 1); assert.deepEqual(retainedData(await snapshot()), retained);
  await assertUI(); await capture('legacy-repaired');
  report.checks.push('Exact CNKI/2016/unknown legacy row repaired by UI retry under HTTP503; same ID and all personal data retained');
  stage = 'restart and offline retry'; await close(); await launch('offline'); await openInformation(); assertMetadata(await current());
  await retry(); assertMetadata(await current()); assert.deepEqual(retainedData(await snapshot()), retained); await assertUI();
  report.reopenedPaper = await current(); await capture('reopened-offline');
  report.checks.push('Repaired fields persist across native restart and offline retry without personal-data loss');
  stage = 'real export APIs'; report.exported = {};
  for (const format of ['bibtex', 'ris']) {
    const path = join(runDir, 'citation.' + (format === 'bibtex' ? 'bib' : 'ris')); await dialogs([], path);
    assert.equal(await page.evaluate(({ id, format }) => window.qidu.exportLibrary(format, [id]), { id, format }), true);
    const text = await readFile(path, 'utf8'); report.exported[format] = { path, text, sha256: await hashFile(path) };
    for (const value of [expected.title, ...expected.authors, expected.venue, expected.doi, '2024']) assert.ok(text.includes(value));
    assert.ok(!text.includes(nickname)); assert.ok(!text.includes('CNKI')); assert.ok(!text.includes('2016'));
  }
  const bib = report.exported.bibtex.text, ris = report.exported.ris.text;
  assert.match(bib, /^@article\{/); for (const value of ['volume = {9}', 'number = {4}', 'pages = {586--603}']) assert.ok(bib.includes(value));
  assert.ok(bib.includes('author = {' + expected.authors.map(name => '{' + name + '}').join(' and ') + '}'));
  for (const value of ['TY  - JOUR', 'PY  - 2024', 'VL  - 9', 'IS  - 4', 'SP  - 586', 'EP  - 603']) assert.ok(ris.split('\n').includes(value));
  assert.deepEqual(ris.split('\n').filter(line => line.startsWith('AU  - ')).map(line => line.slice(6)), expected.authors);
  report.checks.push('Real export API/native save-dialog mocks write journal BibTeX/RIS with exact ordered authors, title/year/venue/volume/issue/pages/DOI');
  stage = 'manual provenance protection'; await close(); report.manualBefore = seedLegacy(true); await launch(); await openInformation();
  const callsBefore = (await calls()).length;
  await information().getByRole('button', { name: '重试识别', exact: true }).click();
  await expect.poll(async () => (await current()).metadataStatus?.state).toBe('ready');
  report.manualAfter = await current(); assert.deepEqual(formal(report.manualAfter), formal(report.manualBefore)); assert.deepEqual(retainedData(await snapshot()), retained);
  assert.equal((await calls()).length, callsBefore); await expect(information()).toContainText('已保留手动修正'); await capture('manual-preserved');
  await close(); await launch('offline'); assert.deepEqual(formal(await current()), formal(report.manualBefore)); assert.deepEqual(retainedData(await snapshot()), retained);
  report.checks.push('Same legacy fields marked manual remain untouched by UI refresh and restart, with no metadata fetch');
  stage = 'SQLite and immutable source audit'; report.finalPaper = await current(); await close();
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try { assert.deepEqual(JSON.parse(db.prepare('SELECT payload FROM papers WHERE id=?').get(id).payload), report.finalPaper); } finally { db.close(); }
  await integrity(); assert.deepEqual(report.errors, []);
  assert.ok(report.network.length >= 3); assert.ok(report.network.every(call => ['503', 'offline'].includes(call.mode) && call.method === 'GET' && call.body === null));
  for (const call of report.network) for (const value of [source, dataDir, nickname, note]) assert.ok(!decodeURIComponent(call.url).includes(value), 'no private data in metadata URL');
  report.checks.push('Closed SQLite payload equals IPC snapshot; source and stored original SHA256 unchanged; fresh temp data only');
  report.passed = true; stage = 'completed';
} catch (error) {
  report.error = error instanceof Error ? error.stack : String(error);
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
  await writeFile(join(runDir, 'hashes.json'), JSON.stringify({ source: report.sourceHash, sourceAfter: report.sourceHashAfter, importedCopy: report.importedCopyHash, screenshots: report.screenshots, exports: report.exported, reportSha256: await hashFile(reportPath) }, null, 2));
  console.log(JSON.stringify({ passed: report.passed, stage, reportPath, latestPath, checks: report.checks, error: report.error, cleanupErrors: report.cleanupErrors }, null, 2));
}
