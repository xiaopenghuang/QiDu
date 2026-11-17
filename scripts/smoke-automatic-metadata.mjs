import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';
import electronPath from 'electron';

// Run after the root build: node scripts/smoke-automatic-metadata.mjs [--live]
// Real Electron/UI/preload/IPC/SQLite/PDF parser. Only native file dialogs and the
// external metadata transport are replaced. --live retains the deliberate first
// 429, then uses native public-provider fetch for retry (and may fail if offline).
// Never accepts a user-data path: all mutable state lives in a fresh temp folder.
const live = process.argv.includes('--live');
assert.ok(process.argv.slice(2).every(arg => arg === '--live'), 'Only --live is supported');
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = 'I:/研究生工作/文献阅读/Mamba/2020ICML线性注意力机制.pdf';
const title = 'Transformers are RNNs: Fast Autoregressive Transformers with Linear Attention';
const venue = 'Proceedings of the 37th International Conference on Machine Learning';
const names = ['Angelos Katharopoulos', 'Apoorv Vyas', 'Nikolaos Pappas', 'François Fleuret'];
const pmlrUrl = 'https://proceedings.mlr.press/v119/katharopoulos20a.html';
const initialName = basename(source, '.pdf');
const savedName = '我的线性注意力阅读记录';
const draftName = '自定义名称不应被论文题名覆盖';
const root = await mkdtemp(join(tmpdir(), 'qidu-automatic-'));
const dataDir = join(root, 'user-data');
const databasePath = join(dataDir, 'library', 'library.sqlite');
const reportDir = join(workspace, 'reports');
await mkdir(reportDir, { recursive: true });
const mode = live ? 'live' : 'acceptance';
const reportPath = join(reportDir, 'automatic-' + mode + '.json');
const hashFile = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const sourceHash = await hashFile(source);
const pmlrHtml = await readFile(join(reportDir, 'pmlr-katharopoulos20a.html'), 'utf8');
const env = { ...process.env, QIDU_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
const checks = [];
const errors = [];
const dialogEvents = [];
const dialogTasks = new Set();
const timings = {};
const exports = {};
const screenshots = [];
let app;
let page;
let id;
let paper;
let stage = 'launch';
let sourceUnchanged = false;
let importedCopyUnchanged = false;
let expectingBeforeUnload = false;
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const current = async () => (await snapshot()).papers.find(value => value.sha256 === sourceHash);
const calls = () => app.evaluate(() => globalThis.__automaticCalls ?? []);
const click = name => page.getByRole('button', { name, exact: true }).click();
const information = () => page.getByRole('region', { name: '论文信息', exact: true });
const nameInput = () => page.getByRole('textbox', { name: '名称', exact: true });
const row = () => page.locator('.paper-row[data-paper-id="' + id + '"]');
async function openInformation() {
  await row().locator('.paper-select').click();
  await page.getByRole('tab', { name: '信息', exact: true }).click();
  await expect(information()).toBeVisible();
}
async function dialogs(paths, output = '') {
  await app.evaluate(({ dialog }, args) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: args.paths });
    dialog.showSaveDialog = async () => ({ canceled: !args.output, filePath: args.output });
  }, { paths, output });
}
async function screenshot(label) {
  const path = join(reportDir, 'automatic-' + mode + '-' + label + '.png');
  await page.screenshot({ path }); screenshots.push(path);
}
async function assertPending() {
  assert.equal(await app.evaluate(() => globalThis.__automaticHeld), true, 'network response must still be withheld');
  assert.equal((await current()).metadataStatus?.state, 'processing', 'UI action must finish before lookup finishes/times out');
}
async function releaseNetwork() {
  await app.evaluate(() => {
    if (!globalThis.__automaticRelease) throw new Error('No delayed network request to release');
    globalThis.__automaticRelease();
  });
}
async function assertDirtyQuitCancelled() {
  expectingBeforeUnload = true;
  try {
    const cancelled = await app.evaluate(({ app, BrowserWindow }) => new Promise(resolveQuit => {
      const window = BrowserWindow.getAllWindows()[0];
      const prevented = () => { clearTimeout(timer); resolveQuit(true); };
      const timer = setTimeout(() => { window.webContents.removeListener('will-prevent-unload', prevented); resolveQuit(false); }, 5000);
      window.webContents.once('will-prevent-unload', prevented);
      app.quit(); // Observe actual beforeunload cancellation; never cancel before-quit in the test.
    }));
    await Promise.all([...dialogTasks]);
    assert.equal(cancelled, true);
    assert.equal(page.isClosed(), false);
    assert.equal((await current()).id, id, 'SQLite snapshot stays usable after cancelled quit');
  } finally { expectingBeforeUnload = false; }
}
function assertFormal(value, personalName) {
  assert.ok(value, 'imported record exists');
  assert.equal(value.title, personalName);
  assert.equal(value.bibliographicTitle, title);
  assert.equal(value.pageCount, 10);
  assert.equal(value.year, 2020);
  assert.equal(value.venue, venue);
  assert.equal(value.doi, '', 'PMLR record must not inherit arXiv DOI');
  assert.equal(value.titleSource, 'pmlr');
  assert.equal(value.bibliography?.type, 'paper-conference');
  assert.equal(value.bibliography?.version, 'published');
  assert.equal(value.bibliography?.source, 'pmlr');
  assert.equal(value.bibliography?.volume, '119');
  assert.equal(value.bibliography?.pages, '5156-5165');
  assert.equal(value.bibliography?.authors.length, 4);
  const actualNames = value.bibliography.authors.map(author => author.literal ?? [author.given, author.family].filter(Boolean).join(' '));
  assert.deepEqual(actualNames, names);
  assert.equal(value.metadataStatus?.state, 'ready');
}
async function verifyOriginals() {
  sourceUnchanged = await hashFile(source) === sourceHash;
  assert.ok(sourceUnchanged, 'readonly sample PDF hash changed');
  if (id) {
    importedCopyUnchanged = await hashFile(join(dataDir, 'library', 'objects', sourceHash + '.pdf')) === sourceHash;
    assert.ok(importedCopyUnchanged, 'content-addressed imported PDF hash changed');
  }
}
try {
  app = await _electron.launch({ executablePath: electronPath, args: ['.'], cwd: workspace, env, timeout: 60000 });
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => {
    const expectedQuit = expectingBeforeUnload && (dialog.type() === 'beforeunload' || (dialog.type() === 'confirm' && dialog.message() === '有未保存的信息或笔记，仍要退出？'));
    const event = { stage, type: dialog.type(), message: dialog.message(), expectedQuit, outcome: 'pending' };
    dialogEvents.push(event);
    if (!expectedQuit) errors.push('Unexpected renderer dialog at ' + stage + ': ' + dialog.message());
    const handled = dialog.dismiss().then(() => { event.outcome = 'dismissed'; }).catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      // Electron can close its native quit-confirm dialog before CDP handles it.
      // Only that exact expected-quit race is benign; unexpected dialogs remain
      // errors even if their dismiss also races, and every other error is retained.
      if (expectedQuit && message.includes('Protocol error (Page.handleJavaScriptDialog): No dialog is showing')) {
        event.outcome = 'already closed by Electron';
      } else { event.outcome = message; errors.push('Dialog handling at ' + event.stage + ': ' + message); }
    }).finally(() => { dialogTasks.delete(handled); });
    dialogTasks.add(handled);
  });
  page.setDefaultTimeout(10000);
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
  assert.equal(resolve(await app.evaluate(({ app }) => app.getPath('userData'))), resolve(dataDir));
  assert.equal((await snapshot()).papers.length, 0, 'fresh isolated library must start empty');
  await app.evaluate((_, args) => {
    const nativeFetch = globalThis.fetch;
    globalThis.__automaticCalls = [];
    globalThis.__automaticGateNext = true;
    globalThis.__automaticRateLimitNext = true;
    globalThis.__automaticHeld = false;
    const work = {
      id: 'https://openalex.org/W3034573343', title: args.title, publication_year: 2020,
      doi: 'https://doi.org/10.48550/arxiv.2006.16236', type: 'preprint',
      authorships: args.names.map(display_name => ({ author: { display_name } })),
      biblio: { volume: '1', first_page: '5156', last_page: '5165' },
      primary_location: { landing_page_url: 'https://arxiv.org/abs/2006.16236', version: 'submittedVersion', source: { display_name: 'arXiv' } },
      locations: [{ landing_page_url: args.pmlrUrl, version: 'publishedVersion' }],
    };
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      const call = { url: url.href, method: init?.method ?? 'GET', redirect: init?.redirect, credentials: init?.credentials, startedAt: Date.now(), releasedAt: null, synthetic429: false };
      globalThis.__automaticCalls.push(call);
      // Enforce the privacy boundary even in --live: no local filename, nickname,
      // source PDF bytes, arbitrary host, or non-GET request may escape this test.
      if (!['https://api.openalex.org', 'https://api.crossref.org', 'https://proceedings.mlr.press'].includes(url.origin)) throw new Error('Unexpected metadata origin: ' + url.href);
      if ((init?.method ?? 'GET') !== 'GET' || init?.body != null) throw new Error('Metadata request must be bodyless GET');
      if (args.privateValues.some(value => decodeURIComponent(url.href).includes(value))) throw new Error('Private name/path in metadata query');
      if (globalThis.__automaticGateNext) {
        globalThis.__automaticGateNext = false;
        globalThis.__automaticHeld = true;
        await new Promise((resolveGate, rejectGate) => {
          const abort = () => { globalThis.__automaticHeld = false; globalThis.__automaticRelease = undefined; rejectGate(new Error('Metadata gate exceeded production timeout')); };
          if (init?.signal?.aborted) { abort(); return; }
          init?.signal?.addEventListener('abort', abort, { once: true });
          globalThis.__automaticRelease = () => {
            init?.signal?.removeEventListener('abort', abort);
            call.releasedAt = Date.now(); globalThis.__automaticHeld = false; globalThis.__automaticRelease = undefined; resolveGate();
          };
        });
      }
      if (globalThis.__automaticRateLimitNext) {
        globalThis.__automaticRateLimitNext = false; call.synthetic429 = true;
        return new Response('{}', { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' } });
      }
      if (args.live) return nativeFetch(input, init);
      if (url.origin === 'https://api.openalex.org') {
        if (url.searchParams.get('search.title') !== args.title) throw new Error('Unexpected title query: ' + url.href);
        const unrelated = { ...work, id: 'https://openalex.org/W1', title: 'A completely unrelated review' };
        return new Response(JSON.stringify({ meta: { count: 2 }, results: [unrelated, work] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.href !== args.pmlrUrl) throw new Error('Unexpected fixture request: ' + url.href);
      return new Response(args.pmlrHtml, { status: 200, headers: { 'content-type': 'text/html' } });
    };
  }, { live, title, names, pmlrUrl, pmlrHtml, privateValues: [initialName, savedName, draftName, source, dataDir] });

  stage = 'import returns while metadata network is pending';
  await expect(page.getByRole('checkbox', { name: /在线|联网/ })).toHaveCount(0);
  await dialogs([source]);
  const importStarted = Date.now();
  await click('导入 PDF');
  await expect.poll(async () => (await current())?.id, { timeout: 15000 }).toBeTruthy();
  id = (await current()).id;
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeEnabled();
  await expect(page.getByText(/已导入 1 篇，重复 0 篇/).first()).toBeVisible();
  timings.importReturnedMs = Date.now() - importStarted;
  await expect.poll(() => app.evaluate(() => globalThis.__automaticHeld), { timeout: 15000 }).toBe(true);
  await assertPending();
  assert.equal((await current()).title, initialName, 'filename is a personal label, not an automatically replaced citation title');
  assert.equal((await current()).bibliographicTitle, title, 'local English title saves before the network response');
  assert.equal((await current()).pageCount, 10);
  checks.push('UI import report and controls return before delayed network; local English formal title and 10 pages already persist');

  stage = 'save personal name and read while pending';
  await openInformation();
  await expect(information().locator('.metadata-status')).toHaveAttribute('data-state', 'processing');
  await expect(information().getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /采用此信息|保存信息|保存论文信息/ })).toHaveCount(0);
  await expect(page.locator('.metadata-correction')).not.toHaveAttribute('open', '');
  await expect(nameInput()).toBeEnabled();
  await nameInput().fill(savedName);
  await nameInput().press('Enter');
  await expect.poll(async () => (await current()).title).toBe(savedName);
  await assertPending();
  await click('打开文献');
  const firstPage = page.getByRole('region', { name: 'PDF 第 1 页', exact: true });
  await expect(firstPage).toHaveAttribute('aria-busy', 'false');
  await expect(firstPage.locator('canvas')).toBeVisible();
  await expect(firstPage.locator('.reader-text-host')).toContainText('Transformers');
  await click('下一页');
  const secondPage = page.getByRole('region', { name: 'PDF 第 2 页', exact: true });
  await expect(secondPage).toHaveAttribute('aria-busy', 'false');
  await expect(secondPage.locator('canvas')).toBeVisible();
  await assertPending();
  timings.pendingInteractionMs = Date.now() - (await calls())[0].startedAt;
  checks.push('while response withheld, name autosaves and actual PDF canvas/text render with page navigation');
  await releaseNetwork();

  stage = '429 becomes retryable without blocking reading';
  await expect.poll(async () => (await current()).metadataStatus?.state).toBe('error');
  assert.match((await current()).metadataStatus.message, /HTTP 429/);
  await expect(secondPage).toBeVisible();
  await click('返回文献库');
  await openInformation();
  await expect(information()).toContainText('HTTP 429');
  await expect(information().getByRole('button', { name: '重试识别', exact: true })).toBeEnabled();
  await expect(nameInput()).toBeEnabled();
  assert.equal((await current()).title, savedName);
  await screenshot('rate-limit');
  checks.push('deliberate HTTP 429 persists distinct error, preserves local/name fields and reading, and exposes enabled retry');

  stage = 'cancel dirty quit keeps SQLite and saving usable';
  await nameInput().fill('取消退出后的名称');
  await assertDirtyQuitCancelled();
  await nameInput().fill(savedName);
  await nameInput().press('Enter');
  await expect(page.locator('.metadata-name .save-state')).toHaveText('已保存');
  assert.equal((await current()).title, savedName);
  checks.push('dirty nickname cancels app.quit via real beforeunload; snapshot and subsequent name save still work');

  stage = 'retry automatically saves formal citation without overwriting dirty name';
  await app.evaluate(() => { globalThis.__automaticGateNext = true; });
  const callsBeforeRetry = (await calls()).length;
  await click('重试识别');
  await expect.poll(() => app.evaluate(() => globalThis.__automaticHeld), { timeout: 15000 }).toBe(true);
  assert.ok((await calls()).length > callsBeforeRetry, 'retry must issue a fresh request');
  await nameInput().fill(draftName); // Leave focused/dirty while the background result arrives.
  await assertDirtyQuitCancelled();
  await assertPending();
  await releaseNetwork();
  await expect.poll(async () => (await current()).metadataStatus?.state, { timeout: 30000 }).toBe('ready');
  await expect(information().locator('.metadata-status')).toHaveAttribute('data-state', 'ready', { timeout: 10000 });
  await expect(information()).toContainText(title);
  await expect(information()).toContainText('119');
  await expect(information()).toContainText('5156-5165');
  await expect(information()).toContainText('PMLR');
  await expect(nameInput()).toHaveValue(draftName);
  assertFormal(await current(), savedName); // No adopt button or formal save was clicked.
  await nameInput().press('Tab'); // Ordinary blur saves the personal label only.
  await expect.poll(async () => (await current()).title).toBe(draftName);
  assertFormal(await current(), draftName);
  checks.push('retry auto-persists PMLR conference record, four ordered authors, volume119, pages5156-5165, empty DOI without a save/adopt action');
  checks.push('saved nickname and focused dirty nickname both survive background formal completion; blur autosaves only personal name');
  checks.push('second cancelled quit during pending retry leaves queue running through automatic completion');

  stage = 'reload and formal exports';
  await page.reload(); await openInformation();
  await expect(nameInput()).toHaveValue(draftName);
  assertFormal(await current(), draftName);
  await expect(information().getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /采用此信息|保存信息|保存论文信息/ })).toHaveCount(0);
  await screenshot('saved');
  for (const format of ['bibtex', 'ris', 'markdown']) {
    const output = join(root, 'automatic-paper.' + ({ bibtex: 'bib', ris: 'ris', markdown: 'md' })[format]);
    await dialogs([], output);
    // Public narrow preload API invokes the actual export dialog/IPC/serializer.
    assert.equal(await page.evaluate(({ id, format }) => window.qidu.exportLibrary(format, [id]), { id, format }), true);
    exports[format] = await readFile(output, 'utf8');
    assert.ok(exports[format].includes(title), format + ' must contain formal title');
  }
  assert.ok(exports.bibtex.includes('@inproceedings{'));
  assert.ok(exports.bibtex.includes('volume = {119}'));
  assert.ok(exports.bibtex.includes('pages = {5156--5165}'));
  assert.ok(!exports.bibtex.includes('10.48550'));
  assert.ok(!exports.bibtex.includes(draftName), 'BibTeX must not replace formal title with nickname');
  assert.match(exports.ris, /TY  - CPAPER/);
  assert.ok(exports.ris.includes('TI  - ' + title));
  assert.ok(exports.ris.includes('T2  - ' + venue));
  assert.match(exports.ris, /SP  - 5156/); assert.match(exports.ris, /EP  - 5165/);
  assert.ok(!exports.ris.includes(draftName), 'RIS must not replace formal title with nickname');
  assert.ok(!exports.ris.includes('10.48550'));
  assert.ok(exports.markdown.includes(draftName), 'Markdown must retain the personal name alongside the formal title');
  checks.push('reload retains automatic metadata; BibTeX/RIS use formal English title, while Markdown preserves both personal name and formal title');

  stage = 'old record selection automatically identifies';
  await click('关闭详情');
  // Only mutate the freshly created fixture database, never an existing user DB.
  // Clearing provenance reproduces a pre-feature filename-only row without
  // reimporting its PDF or invoking refreshMetadata from test code.
  assert.equal(databasePath, join(root, 'user-data', 'library', 'library.sqlite'));
  const beforeLegacy = await current();
  assert.equal(beforeLegacy.pageCount, 10);
  assert.equal(beforeLegacy.lastPage, 2, 'pending-read navigation should have persisted page 2');
  const fixtureDb = new DatabaseSync(databasePath);
  try {
    const record = fixtureDb.prepare('SELECT payload FROM papers WHERE id=?').get(id);
    const legacy = JSON.parse(record.payload);
    delete legacy.metadataStatus; delete legacy.bibliographicTitle; delete legacy.bibliography;
    // Remove citation metadata only: preserve the valid pageCount/lastPage pair
    // and the reader position established by the earlier pending-network test.
    legacy.titleSource = 'filename'; legacy.authors = ''; legacy.year = null; legacy.venue = ''; legacy.doi = '';
    fixtureDb.prepare('UPDATE papers SET payload=? WHERE id=?').run(JSON.stringify(legacy), id);
  } finally { fixtureDb.close(); }
  await page.reload();
  // Reload selects the first existing record automatically; clicking the row
  // opens its detail UI. Either selection path must enqueue without confirmation.
  await openInformation();
  await expect.poll(async () => (await current()).metadataStatus?.state, { timeout: 30000 }).toBe('ready');
  await expect(information().locator('.metadata-status')).toHaveAttribute('data-state', 'ready');
  paper = await current(); assertFormal(paper, draftName);
  assert.equal(paper.lastPage, beforeLegacy.lastPage, 'automatic legacy identification must preserve reading position');
  checks.push('selecting an isolated old filename-only record automatically completes its citation without reimport/identify/adopt and preserves reading page 2 of 10');

  stage = 'immutability and network audit';
  await verifyOriginals();
  await Promise.all([...dialogTasks]);
  assert.deepEqual(errors, []);
  const network = await calls();
  assert.ok(network.length >= 3);
  assert.equal(network.filter(call => call.synthetic429).length, 1);
  assert.ok(network.some(call => call.url === pmlrUrl));
  assert.ok(network.every(call => call.method === 'GET' && call.redirect === 'error' && call.credentials === 'omit'));
  for (const call of network) {
    const decoded = decodeURIComponent(call.url);
    for (const privateValue of [initialName, savedName, draftName, source, dataDir]) assert.ok(!decoded.includes(privateValue), 'private name/path in metadata query');
  }
  checks.push('original source and stored PDF retain identical SHA256; isolated userData verified; network bodyless GET never includes nicknames/local paths');
  await writeFile(reportPath, JSON.stringify({ passed: true, live, liveScope: live ? 'synthetic first 429; native provider retry' : 'deterministic OpenAlex/PMLR fixtures', checks, timings, errors, dialogEvents, isolatedDataDir: dataDir, actualUserDatabaseAccessed: false, source, sourceHash, sourceUnchanged, importedCopyUnchanged, paper, network, exports, screenshots }, null, 2));
  console.log(JSON.stringify({ passed: true, live, checks, timings, reportPath, isolatedDataDir: dataDir, sourceHash, sourceUnchanged, importedCopyUnchanged, screenshots }, null, 2));
} catch (error) {
  await page?.screenshot({ path: join(reportDir, 'automatic-' + mode + '-failure.png') }).catch(() => undefined);
  let integrityError;
  try { await verifyOriginals(); } catch (failure) { integrityError = String(failure); }
  const network = app ? await calls().catch(() => []) : [];
  await writeFile(reportPath, JSON.stringify({ passed: false, live, stage, error: error instanceof Error ? error.stack : String(error), integrityError, checks, timings, errors, dialogEvents, isolatedDataDir: dataDir, actualUserDatabaseAccessed: false, sourceHash, sourceUnchanged, importedCopyUnchanged, network, screenshots }, null, 2));
  console.error('Automatic metadata smoke failed at: ' + stage + '; report: ' + reportPath);
  throw error;
} finally {
  // A failed assertion can leave a dirty draft: destroy only this isolated test
  // window so teardown cannot be vetoed by the guard we are explicitly testing.
  await app?.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); }).catch(() => undefined);
  await app?.close().catch(() => undefined);
}
