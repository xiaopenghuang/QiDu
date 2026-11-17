import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';
import electronPath from 'electron';

// Run only after the integrating lead has finished the build and granted exclusive Electron use.
// No replacement web server, real user library, copied source mutation, or live provider credentials.
assert.equal(process.env.QIDU_P1_BUILDREADY, '1', 'Wait for lead BUILDREADY; then set QIDU_P1_BUILDREADY=1');
assert.equal(process.argv.length, 2, 'No live/provider-key or user database arguments are accepted');
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const startedAt = new Date().toISOString();
const runId = 'p1-' + startedAt.replace(/[^0-9]/g, '');
const root = await mkdtemp(join(tmpdir(), 'qidu-p1-research-'));
const dataDir = join(root, 'profile');
await mkdir(dataDir, { recursive: true });
const reports = join(workspace, 'reports');
await mkdir(reports, { recursive: true });
const reportPath = join(reports, 'p1-research-acceptance.json');
const runReports = join(reports, runId); await mkdir(runReports);
const archivedReportPath = join(runReports, 'acceptance.json');
const preparing = JSON.stringify({ runId, startedAt, passed: false, stage: 'prepare', completed: false, archivedReportPath }, null, 2);
await writeFile(archivedReportPath, preparing); await writeFile(reportPath, preparing);
const source = 'E:/1/Downloads/1706.03762v7.pdf';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceHash = hash(await readFile(source));
const secret = 'qidu-test-only-not-a-provider-key-47';
const title = 'Attention Is All You Need';
const names = ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit', 'Llion Jones', 'Aidan N. Gomez', 'Lukasz Kaiser', 'Illia Polosukhin'];
const venue = 'Journal of Isolated Evidence';
const generatedTitle = 'Reliable Evidence for Native Research';
const checks = [], errors = [], screenshots = [], network = [], external = [], drops = [];
let app, page, stage = 'prepare', failure, sourceUnchanged = false, copyUnchanged = false;
let sourceId, journalId, topicA, topicB, savedState, rankBaseline, cancelled, backupPath;
const vaultEvidence = [], profiles = [];
let shellHookInstalled = false, appClosed = false;
const artifactHashes = {}, screenshotHashes = {};
for (const file of ['scripts/smoke-p1-research.mjs', 'dist/main/index.cjs', 'dist/preload/index.cjs', 'dist/renderer/index.html']) artifactHashes[file] = hash(await readFile(join(workspace, file)));
for (const file of await readdir(join(workspace, 'dist/renderer/assets'))) {
  if (/\.(js|css|mjs)$/.test(file)) artifactHashes['dist/renderer/assets/' + file] = hash(await readFile(join(workspace, 'dist/renderer/assets', file)));
}
const env = { ...process.env, QIDU_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const progress = () => page.evaluate(() => window.qidu.importProgress());
const paperById = async id => (await snapshot()).papers.find(paper => paper.id === id);
const click = name => page.getByRole('button', { name, exact: true }).click();
const row = id => page.locator('.paper-row[data-paper-id="' + id + '"]');
const pubInfo = () => page.getByRole('region', { name: '出版与期刊分区', exact: true });
const rankCalls = () => app.evaluate(() => globalThis.__p1Calls.filter(call => call.kind === 'ranking'));
const allCalls = () => app.evaluate(() => globalThis.__p1Calls);
async function confirmDialog(accept = true) {
  const dialog = page.locator('.qidu-confirm'); await expect(dialog).toBeVisible();
  await (accept ? dialog.locator('.confirmation-actions button').last() : dialog.getByRole('button', { name: '取消', exact: true })).click();
  await expect(dialog).toHaveCount(0);
}
function fixturePdf(label, pages = 1, noText = false) {
  const esc = value => value.replace(/[\\()]/g, '\\$&');
  const fontId = 3 + pages * 2, infoId = fontId + 1;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [' + Array.from({ length: pages }, (_, i) => (3 + i * 2) + ' 0 R').join(' ') + '] /Count ' + pages + ' >>'];
  for (let i = 0; i < pages; i++) {
    const stream = noText ? '0.8 g 40 40 510 710 re f 0.2 g 60 100 470 30 re f' : 'BT /F1 18 Tf 48 750 Td (' + esc(label) + ') Tj /F1 11 Tf 0 -36 Td (Alex Chen; Morgan Li) Tj 0 -30 Td (10.1234/qidu-p1-journal) Tj 0 -30 Td (Local evidence page ' + (i + 1) + ' supports careful research.) Tj ET';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ' + fontId + ' 0 R >> >> /Contents ' + (4 + i * 2) + ' 0 R >>');
    objects.push('<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream');
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  objects.push(noText ? '<< /Producer (Synthetic image-only acceptance fixture) >>' : '<< /Title (' + esc(label) + ') /Author (Alex Chen; Morgan Li) /Subject (10.1234/qidu-p1-journal) >>');
  let pdf = '%PDF-1.7\n'; const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'; });
  const xref = Buffer.byteLength(pdf); pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  offsets.slice(1).forEach(offset => { pdf += String(offset).padStart(10, '0') + ' 00000 n \n'; });
  return Buffer.from(pdf + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R /Info ' + infoId + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF');
}
const paths = {};
for (const [name, bytes] of [
  ['journal.pdf', fixturePdf(generatedTitle)], ['long-24-pages.pdf', fixturePdf('Long Evidence Fixture', 24)],
  ['image-only.pdf', fixturePdf('No text', 1, true)], ['invalid.pdf', Buffer.from('not a PDF file')],
  ['truncated.pdf', Buffer.from('%PDF-1.7\ntruncated object stream')], ['not-a-pdf.txt', Buffer.from('rejected extension')],
  ['cancel-first.pdf', fixturePdf('Cancellation First Committed')], ['cancel-second.pdf', fixturePdf('Cancellation Unprocessed')],
]) { paths[name] = join(root, name); await writeFile(paths[name], bytes); }
async function screenshot(label) {
  const name = 'p1-research-' + label + '.png', path = join(runReports, name);
  await page.screenshot({ path }); const bytes = await readFile(path);
  screenshotHashes[path] = hash(bytes); screenshots.push(path);
  await writeFile(join(reports, name), bytes); // Latest-run aliases for documentation.
}
async function dialogs(openPaths = [], savePath = '') {
  await app.evaluate(({ dialog }, args) => {
    dialog.showOpenDialog = async () => ({ canceled: !args.openPaths.length, filePaths: args.openPaths });
    dialog.showSaveDialog = async () => ({ canceled: !args.savePath, filePath: args.savePath });
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  }, { openPaths, savePath });
}
async function launch(profile = dataDir) {
  app = await _electron.launch({ executablePath: electronPath, args: ['.'], cwd: workspace, env: { ...env, QIDU_DATA_DIR: profile }, timeout: 60000 });
  appClosed = false;
  page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setBounds({ width: 1440, height: 1000 }); });
  await app.evaluate(({ shell, safeStorage }, args) => {
    globalThis.__p1Calls = []; globalThis.__p1External = []; globalThis.__p1RankMode = 'ok'; globalThis.__p1Offline = false;
    globalThis.__p1VaultOff = false; globalThis.__p1Vault = { encrypt: 0, decrypt: 0, native: true };
    shell.openExternal = async url => { globalThis.__p1External.push(url); };
    const available = safeStorage.isAsyncEncryptionAvailable.bind(safeStorage);
    const encrypt = safeStorage.encryptStringAsync.bind(safeStorage);
    const decrypt = safeStorage.decryptStringAsync.bind(safeStorage);
    safeStorage.isAsyncEncryptionAvailable = async () => !globalThis.__p1VaultOff && await available();
    safeStorage.encryptStringAsync = async value => { const result = await encrypt(value); globalThis.__p1Vault.encrypt++; return result; };
    safeStorage.decryptStringAsync = async value => { const result = await decrypt(value); globalThis.__p1Vault.decrypt++; return result; };
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input)); const isRank = url.origin === 'https://www.easyscholar.cc';
      const logUrl = new URL(url); if (logUrl.searchParams.has('secretKey')) logUrl.searchParams.set('secretKey', '[REDACTED]');
      const call = { kind: isRank ? 'ranking' : 'metadata', url: logUrl.href, method: init?.method ?? 'GET', body: init?.body ?? null, redirect: init?.redirect, keyPresent: url.searchParams.has('secretKey'), keyMatchesTest: isRank ? url.searchParams.get('secretKey') === args.secret : undefined };
      globalThis.__p1Calls.push(call);
      if (call.method !== 'GET' || call.body !== null) throw new Error('Unexpected PDF/body upload');
      if (args.privateValues.some(value => decodeURIComponent(logUrl.href).includes(value))) throw new Error('Private file data in provider request');
      if (globalThis.__p1Offline) throw new Error('Injected offline transport');
      const headers = { 'content-type': 'application/json' };
      if (isRank) {
        if (url.pathname !== '/open/getPublicationRank' || url.searchParams.get('publicationName') !== args.venue || !call.keyMatchesTest) throw new Error('Unexpected rank query');
        if (globalThis.__p1RankMode === 'error') throw new Error('Injected provider failure with sensitive URL ' + url.href);
        if (globalThis.__p1RankMode === '429') return new Response('{}', { status: 429, headers });
        return new Response(JSON.stringify({ code: 200, data: { publicationName: args.venue, officialRank: { all: globalThis.__p1RankMode === 'empty' ? {} : { sci: globalThis.__p1RankMode === 'echo' ? args.secret : 'Q1', ssci: 'Q2', sciUp: '2区', sciUpSmall: '3区', sciBase: '2区', ccf: 'B' } } } }), { headers });
      }
      if (url.origin === 'https://api.crossref.org') {
        if (!url.pathname.includes('10.1234')) return new Response('{}', { status: 404, headers });
        return new Response(JSON.stringify({ status: 'ok', message: { DOI: '10.1234/qidu-p1-journal', title: [args.generatedTitle], type: 'journal-article', author: [{ given: 'Alex', family: 'Chen' }, { given: 'Morgan', family: 'Li' }], 'container-title': [args.venue], published: { 'date-parts': [[2024]] } } }), { headers });
      }
      if (url.origin === 'https://api.openalex.org') {
        const work = { id: 'https://openalex.org/W2963403868', title: args.title, publication_year: 2017, doi: 'https://doi.org/10.48550/arxiv.1706.03762', type: 'preprint', authorships: args.names.map(display_name => ({ author: { display_name } })), biblio: {}, primary_location: { landing_page_url: 'https://arxiv.org/abs/1706.03762', version: 'submittedVersion', source: null }, locations: [] };
        return new Response(JSON.stringify({ meta: { count: 1 }, results: [work] }), { headers });
      }
      throw new Error('Unexpected metadata host');
    };
  }, { secret, venue, generatedTitle, title, names, privateValues: [source, dataDir, '1706.03762v7.pdf', 'journal.pdf', 'PRIVATE-P1-NOTE'] });
  shellHookInstalled = true; appClosed = false;
  // Exercise the production native browser with deterministic pages, without opening live sites.
  await app.evaluate(async ({ session }) => {
    globalThis.__p1BrowserRequests = [];
    await session.fromPartition('persist:qidu-academic-browser').protocol.handle('https', request => {
      globalThis.__p1BrowserRequests.push(request.url);
      return new Response('<!doctype html><title>P1 isolated search fixture</title><h1>Local search fixture</h1>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    });
  });
  page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
  const observedProfile = resolve(await app.evaluate(({ app }) => app.getPath('userData')));
  profiles.push(observedProfile); assert.equal(observedProfile, resolve(profile));
  assert.match(page.url(), /^file:/);
  await dialogs();
}
async function close() {
  if (!app) return;
  network.push(...(await allCalls() ?? [])); external.push(...(await app.evaluate(() => globalThis.__p1External) ?? []));
  const vault = await app.evaluate(() => globalThis.__p1Vault); if (vault) vaultEvidence.push(vault);
  await app.close(); appClosed = true; app = undefined; page = undefined;
}
// CDP populates a native input; these are disk-backed File objects, NOT new File().
// DataTransfer only dispatches the real UI drop handler, without replacing qidu/preload.
async function nativeFiles(filePaths) {
  await page.evaluate(() => { document.getElementById('p1-native-file-input')?.remove(); const input = document.createElement('input'); input.id = 'p1-native-file-input'; input.type = 'file'; input.multiple = true; input.hidden = true; document.body.append(input); });
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root: documentNode } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: documentNode.nodeId, selector: '#p1-native-file-input' });
    await cdp.send('DOM.setFileInputFiles', { nodeId, files: filePaths.map(path => resolve(path)) });
  } finally { await cdp.detach(); }
  const facts = await page.evaluate(() => [...document.getElementById('p1-native-file-input').files].map(file => ({ name: file.name, size: file.size, isFile: file instanceof File, pathExposed: 'path' in file })));
  assert.equal(facts.length, filePaths.length); assert.ok(facts.every(file => file.isFile && !file.pathExposed));
  return facts;
}
async function drop(filePaths, selector = '.library-content[data-import-dropzone]') {
  const beforeUrl = page.url(); const files = await nativeFiles(filePaths);
  const result = await page.evaluate(selector => {
    const transfer = new DataTransfer(); for (const file of document.getElementById('p1-native-file-input').files) transfer.items.add(file);
    const target = document.querySelector(selector); if (!target) throw new Error('Missing drop target ' + selector);
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }); target.dispatchEvent(over);
    const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }); target.dispatchEvent(event);
    return { overPrevented: over.defaultPrevented, dropPrevented: event.defaultPrevented, types: [...transfer.types] };
  }, selector);
  assert.ok(result.overPrevented && result.dropPrevented); assert.equal(page.url(), beforeUrl); drops.push({ files, selector, ...result });
}
async function finishedImport() { await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeEnabled(); await expect.poll(async () => (await progress())?.state).toBe('completed'); }
async function openInfo(id) { await row(id).locator('.paper-select').click(); await page.getByRole('tab', { name: '信息', exact: true }).click(); await expect(pubInfo()).toBeVisible(); }
async function closeDetail() { const button = page.getByRole('button', { name: '关闭详情', exact: true }); if (await button.isVisible()) await button.click(); }
async function openSettings() { await closeDetail(); await click('设置'); await expect(page.getByRole('dialog', { name: '设置', exact: true })).toBeVisible(); await page.locator('.research-settings summary').click(); }
async function createTopic(name) { await click('新建专题'); await page.getByLabel('专题名称', { exact: true }).fill(name); await click('创建'); await expect.poll(async () => (await snapshot()).collections.some(topic => topic.name === name)).toBe(true); return (await snapshot()).collections.find(topic => topic.name === name).id; }
function retained(state) {
  return { papers: state.papers.map(paper => ({ id: paper.id, sha256: paper.sha256, title: paper.title, bibliographicTitle: paper.bibliographicTitle, authors: paper.authors, year: paper.year, doi: paper.doi, venue: paper.venue, bibliography: paper.bibliography, collectionId: paper.collectionId, tags: paper.tags, status: paper.status, starred: paper.starred, lastPage: paper.lastPage, pageCount: paper.pageCount })).sort((a, b) => a.id.localeCompare(b.id)), collections: state.collections, notes: state.notes, annotations: state.annotations, topicNotes: state.topicNotes, trash: state.trash };
}
async function verifyOriginals() { sourceUnchanged = hash(await readFile(source)) === sourceHash; assert.ok(sourceUnchanged); if (sourceId) { copyUnchanged = hash(await readFile(join(dataDir, 'library', 'objects', sourceHash + '.pdf'))) === sourceHash; assert.ok(copyUnchanged); } }
try {
  await launch(); assert.equal((await snapshot()).papers.length, 0);
  assert.deepEqual(await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process })), { require: 'undefined', process: 'undefined' });
  stage = 'native File bridge, current and target topic drops';
  const fabricated = await page.evaluate(async () => { const values = [new File(['%PDF-1.7'], 'fake.pdf'), { name: 'fake.pdf', path: 'C:/fake.pdf' }]; const errors = []; for (const value of values) { try { await window.qidu.importDroppedPdfs([value]); errors.push(null); } catch (error) { errors.push(error.message); } } return errors; });
  assert.ok(fabricated.every(value => value && /磁盘|拖入/.test(value)));
  topicA = await createTopic('P1 当前专题');
  await drop([source, paths['journal.pdf']]); await finishedImport();
  await expect.poll(async () => (await snapshot()).papers.length).toBe(2);
  let state = await snapshot(); sourceId = state.papers.find(paper => paper.sha256 === sourceHash).id; journalId = state.papers.find(paper => paper.filename === 'journal.pdf').id;
  assert.ok(state.papers.every(paper => paper.collectionId === topicA));
  await expect.poll(async () => (await paperById(journalId)).bibliography?.version, { timeout: 30000 }).toBe('published');
  await expect.poll(async () => (await paperById(sourceId)).bibliography?.type, { timeout: 30000 }).toBe('preprint');
  topicB = await createTopic('P1 指定专题');
  await page.locator('[data-import-collection="' + topicA + '"]').click();
  await drop([paths['long-24-pages.pdf'], paths['image-only.pdf']], '[data-import-collection="' + topicB + '"]'); await finishedImport();
  state = await snapshot(); assert.equal(state.papers.length, 4); assert.ok(state.papers.filter(paper => ['long-24-pages.pdf', 'image-only.pdf'].includes(paper.filename)).every(paper => paper.collectionId === topicB));
  await drop([source, paths['invalid.pdf'], paths['not-a-pdf.txt']]); await finishedImport();
  const duplicateReport = (await progress()).report; assert.equal(duplicateReport.duplicates, 1); assert.equal(duplicateReport.imported, 0); assert.equal(duplicateReport.errors.length, 1); assert.equal((await snapshot()).papers.length, 4);
  await expect(page.locator('.feedback.error')).toContainText('not-a-pdf.txt'); await expect(page.locator('.import-progress')).toContainText('重复 1 篇');
  assert.ok(!JSON.stringify(duplicateReport).includes(root));
  await screenshot('native-drop-results'); checks.push('CDP native File → actual webUtils/contextBridge/IPC: multi-PDF current/explicit topic; duplicate and invalid PDF separated; fake JS File/path object rejected');

  stage = 'internal classification isolation and guarded external drops';
  const beforeInternal = (await progress()).batchId;
  await page.evaluate(({ id, target }) => { const row = document.querySelector('[data-paper-id="' + id + '"]'); const topic = document.querySelector('[data-import-collection="' + target + '"]'); const transfer = new DataTransfer(); row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer })); topic.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer })); topic.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer })); row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: transfer })); }, { id: journalId, target: topicB });
  await expect.poll(async () => (await paperById(journalId)).collectionId).toBe(topicB); assert.equal((await progress()).batchId, beforeInternal); assert.equal((await snapshot()).papers.length, 4);
  const internalText = await page.evaluate(() => { const target = document.querySelector('.library-content'); const transfer = new DataTransfer(); transfer.setData('text/plain', 'local text, not files'); target.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer })); const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }); target.dispatchEvent(event); target.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: transfer })); return event.defaultPrevented; }); assert.equal(internalText, false); assert.equal((await progress()).batchId, beforeInternal);
  await click('设置'); await drop([paths['cancel-second.pdf']], '.library-settings'); await expect(page.locator('.external-drop-error')).toContainText('关闭设置'); assert.equal((await snapshot()).papers.length, 4); await click('关闭设置');
  await page.getByRole('button', { name: /^全部文献/ }).click();
  await openInfo(sourceId); await page.getByRole('tab', { name: '笔记', exact: true }).click(); await page.getByLabel('记录你的理解').fill('PRIVATE-P1-NOTE unsaved');
  // Import keeps the same mounted editor; it must preserve the draft, not ask to discard it.
  await row(journalId).locator('.paper-select').click(); await confirmDialog(false);
  await expect(page.getByLabel('记录你的理解')).toHaveValue('PRIVATE-P1-NOTE unsaved');
  const draftBatch = (await progress()).batchId; await drop([source]); await finishedImport();
  assert.notEqual((await progress()).batchId, draftBatch); assert.equal((await progress()).report.duplicates, 1);
  assert.equal((await snapshot()).papers.length, 4); await expect(page.getByLabel('记录你的理解')).toHaveValue('PRIVATE-P1-NOTE unsaved');
  assert.equal(await page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), true);
  await page.getByLabel('记录你的理解').fill('PRIVATE-P1-NOTE saved research evidence'); await click('保存笔记'); await expect.poll(async () => (await snapshot()).notes.length).toBe(1); await page.evaluate(() => { window.confirm = () => true; }); await closeDetail();
  checks.push('Internal paper/text drag does not import or consume native text drop; settings modal blocks external drop; rejected paper switch and allowed duplicate import preserve dirty note and unload protection without navigation');

  stage = 'cancellable committed file and file-operation mutex';
  await app.evaluate(() => {
    const timers = process.getBuiltinModule('node:timers/promises'); const original = timers.setImmediate; let yields = 0;
    globalThis.__p1YieldHeld = false;
    timers.setImmediate = async (...args) => { yields++; if (yields === 2) { globalThis.__p1YieldHeld = true; await new Promise(resolve => { globalThis.__p1YieldRelease = () => { timers.setImmediate = original; process.getBuiltinModule('node:module').syncBuiltinESMExports(); globalThis.__p1YieldHeld = false; resolve(); }; }); } return original(...args); };
    process.getBuiltinModule('node:module').syncBuiltinESMExports();
  });
  await drop([paths['cancel-first.pdf'], paths['cancel-second.pdf']]);
  await expect.poll(() => app.evaluate(() => globalThis.__p1YieldHeld)).toBe(true);
  await expect(page.locator('.import-progress')).toContainText('已处理 1 / 2');
  assert.equal((await snapshot()).papers.length, 5);
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '取消导入', exact: true })).toBeEnabled();
  assert.equal(await page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), true);
  await page.evaluate(() => window.qidu.cancelImport('stale-other-batch'));
  assert.equal((await progress()).state, 'running');
  const locked = await page.evaluate(async () => {
    const messages = [];
    for (const operation of [() => window.qidu.importPdfs(), () => window.qidu.backup(), () => window.qidu.restore(), () => window.qidu.importDroppedPdfs([...document.getElementById('p1-native-file-input').files])]) {
      try { await operation(); messages.push(null); } catch (error) { messages.push(error.message); }
    }
    return messages;
  });
  assert.ok(locked.every(message => /文件操作正在进行/.test(message))); await screenshot('cancel-pending-mutex');
  await click('取消导入'); await expect(page.getByRole('button', { name: '正在停止…', exact: true })).toBeDisabled();
  await app.evaluate(() => globalThis.__p1YieldRelease());
  await expect(page.locator('.import-progress')).toContainText('导入已取消'); await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeEnabled();
  cancelled = await progress(); assert.equal(cancelled.state, 'cancelled'); assert.equal(cancelled.report.imported, 1); assert.equal(cancelled.processed, 1); assert.equal((await snapshot()).papers.length, 5);
  await screenshot('cancel-retains-success');
  await drop([paths['cancel-second.pdf']]); await finishedImport(); assert.equal((await snapshot()).papers.length, 6);
  checks.push('Real per-file commit then injected yield gate: wrong token ignored; UI cancel preserves first file; concurrent picker/drop/backup/restore rejected; next import succeeds');

  stage = 'academic search encoded engine allowlist';
  await openInfo(sourceId); await page.getByRole('tab', { name: '笔记', exact: true }).click();
  await page.getByLabel('记录你的理解').fill('PRIVATE-P1-SEARCH-DRAFT');
  const libraryQuery = page.getByLabel('检索文献、笔记和批注', { exact: true });
  await libraryQuery.fill('Attention');
  await page.evaluate(() => { window.__sceneConfirms = 0; window.confirm = () => { window.__sceneConfirms++; return false; }; });
  await page.locator('.academic-search-entry').click();
  await expect(page.locator('.academic-search-entry')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#academic-search-scene')).toBeVisible(); await expect(libraryQuery).toBeHidden();
  assert.equal(await page.evaluate(() => window.__sceneConfirms), 0); await expect(page.locator('.qidu-confirm')).toHaveCount(0);
  assert.equal(await page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), true);
  const beforeSearchDrop = (await progress()).batchId;
  await drop([source], '#academic-search-scene'); assert.equal((await progress()).batchId, beforeSearchDrop); assert.equal((await snapshot()).papers.length, 6);
  await page.getByRole('tab', { name: '网页搜索', exact: true }).click();
  const query = 'attention & 中文 /? #= + "evidence"';
  await page.getByLabel('学术检索词', { exact: true }).fill(query);
  const hosts = { 'google-scholar': ['scholar.google.com', 'q'], 'semantic-scholar': ['www.semanticscholar.org', 'q'], pubmed: ['pubmed.ncbi.nlm.nih.gov', 'term'], arxiv: ['arxiv.org', 'query'], cnki: ['kns.cnki.net', 'kw'] };
  const callsBeforeSearch = (await allCalls()).length;
  for (const [engine, [host, parameter]] of Object.entries(hosts)) {
    await page.getByRole('combobox', { name: '搜索来源', exact: true }).selectOption(engine); await page.locator('#academic-web-panel').getByRole('button', { name: '搜索', exact: true }).click();
    await expect.poll(async () => { const state = await page.evaluate(() => window.qidu.embeddedBrowserState()); return !state.loading && state.engine === engine && new URL(state.url).searchParams.get(parameter) === query; }).toBe(true);
    const state = await page.evaluate(() => window.qidu.embeddedBrowserState()); const url = new URL(state.url); assert.equal(state.error, null); assert.equal(url.protocol, 'https:'); assert.equal(url.host, host); assert.equal(url.searchParams.get(parameter), query); assert.equal(url.hash, '');
    assert.ok(await app.evaluate(({}, url) => globalThis.__p1BrowserRequests.includes(url), url.href));
  }
  const rejectedSearch = await page.evaluate(async () => { const errors = []; for (const value of [{ engine: 'javascript:alert(1)', query: 'x' }, { engine: 'google-scholar', query: 'x', url: 'https://evil.invalid' }, { engine: 'pubmed', query: '' }]) { try { await window.qidu.openAcademicSearch(value); errors.push(null); } catch (error) { errors.push(error.message); } } return errors; });
  assert.ok(rejectedSearch.every(Boolean)); assert.equal((await allCalls()).length, callsBeforeSearch); await screenshot('academic-search');
  for (const width of [1440, 1024, 800]) {
    await app.evaluate(({ BrowserWindow }, width) => { BrowserWindow.getAllWindows()[0].setBounds({ width, height: width === 800 ? 600 : 1000 }); }, width);
    const dropNotice = page.getByRole('button', { name: '关闭拖入提示', exact: true });
    if (await dropNotice.isVisible()) await dropNotice.click();
    for (const selector of ['.academic-search-entry', '.embedded-browser-search > input', '.embedded-browser-search > button[type="submit"]']) {
      const control = page.locator(selector); await control.scrollIntoViewIfNeeded();
      await expect.poll(() => control.evaluate(element => {
        const rect = element.getBoundingClientRect(); const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return rect.width > 0 && rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth && (element === hit || element.contains(hit)) && document.documentElement.scrollWidth <= innerWidth;
      })).toBe(true);
    }
  }
  await click('返回文献库'); await expect(page.getByLabel('学术检索词', { exact: true })).not.toBeVisible();
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setBounds({ width: 1440, height: 1000 }); });
  checks.push('Five real UI source selections navigate production WebContentsView with correctly encoded queries to local HTTPS fixtures; invalid external-search requests rejected; no metadata fetch or PDF upload; source/input/submit hit-testable at 1440, 1024 and 800px without horizontal overflow');

  stage = 'sidebar draft and pending-save navigation';
  await expect(libraryQuery).toHaveValue('Attention'); await expect(page.getByLabel('记录你的理解')).toHaveValue('PRIVATE-P1-SEARCH-DRAFT');
  await page.locator('.academic-search-entry').click(); await expect(page.getByLabel('学术检索词', { exact: true })).toHaveValue(query);
  await click('返回文献库');
  await app.evaluate(({ ipcMain }) => {
    const channel = 'qidu:saveNote'; const original = Reflect.get(ipcMain, '_invokeHandlers')?.get(channel);
    if (!original) throw new Error('Missing saveNote handler');
    let release; const gate = new Promise(resolve => { release = resolve; });
    globalThis.__searchSaveRelease = () => { ipcMain.removeHandler(channel); ipcMain.handle(channel, original); release(); };
    ipcMain.removeHandler(channel); ipcMain.handle(channel, async (...args) => { await gate; return original(...args); });
  });
  try {
    await click('保存笔记'); await expect(page.getByRole('button', { name: '保存中…', exact: true })).toBeVisible();
    await expect(page.locator('.academic-search-entry')).toBeDisabled();
  } finally { await app.evaluate(() => globalThis.__searchSaveRelease()); }
  await expect(page.getByRole('button', { name: '保存笔记', exact: true })).toBeVisible();
  await expect.poll(async () => (await snapshot()).notes.some(note => note.text === 'PRIVATE-P1-SEARCH-DRAFT')).toBe(true);
  await libraryQuery.fill(''); await page.evaluate(() => { window.confirm = () => true; });
  checks.push('Sidebar search retains library draft/filter and query, blocks unload for hidden draft, disables switching during save, rejects PDF drops');

  stage = 'preprint exclusion and keyless ranking';
  await openInfo(sourceId); await expect(pubInfo()).toContainText('预印本'); await expect(pubInfo().getByRole('button', { name: '查询级别', exact: true })).toHaveCount(0);
  assert.equal((await page.evaluate(id => window.qidu.journalRanking(id, true), sourceId)).state, 'not-applicable'); assert.equal((await rankCalls()).length, 0); await screenshot('preprint-no-journal-rank');
  await openInfo(journalId); await expect(page.getByRole('region', { name: '论文信息', exact: true })).toContainText(venue); assert.equal((await rankCalls()).length, 0);
  await click('查询级别'); await expect(pubInfo()).toContainText('配置'); assert.equal((await rankCalls()).length, 0);
  await openSettings(); await expect(page.getByLabel('easyScholar 密钥', { exact: true })).toHaveAttribute('type', 'password'); await expect(page.getByRole('button', { name: '保存密钥', exact: true })).toBeDisabled();
  const keyless = await page.evaluate(() => window.qidu.researchSettings()); assert.equal(keyless.easyScholarConfigured, false); assert.equal(keyless.secureStorageAvailable, true);
  await page.getByLabel('easyScholar 密钥', { exact: true }).fill(secret); await click('保存密钥'); await expect(page.locator('.research-settings')).toContainText('已保存，将自动补全期刊级别'); await expect(page.getByLabel('easyScholar 密钥', { exact: true })).toHaveValue('');
  const keyResponse = await page.evaluate(() => window.qidu.researchSettings()); assert.deepEqual(Object.keys(keyResponse).sort(), ['easyScholarConfigured', 'secureStorageAvailable']); assert.equal(keyResponse.easyScholarConfigured, true); assert.ok(!JSON.stringify(keyResponse).includes(secret));
  await expect.poll(async () => (await rankCalls()).length).toBe(1);
  await expect.poll(async () => (await page.evaluate(id => window.qidu.journalRanking(id, false), journalId)).state).toBe('cached');
  assert.ok(!await page.evaluate(secret => [document.body.innerText, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(value => value.includes(secret)), secret));
  const researchDB = new DatabaseSync(join(dataDir, 'research.sqlite'), { readOnly: true });
  try { const saved = researchDB.prepare('SELECT ciphertext FROM settings WHERE id=1').get(); assert.ok(saved.ciphertext instanceof Uint8Array); assert.ok(!Buffer.from(saved.ciphertext).includes(Buffer.from(secret))); } finally { researchDB.close(); }
  await screenshot('secure-settings'); await click('关闭设置');
  checks.push('Preprint explicit ranking suppressed; opening journal/details and empty key never fetch; password clears after save; settings response/browser stores exclude plaintext; native safeStorage ciphertext stored separately');

  stage = 'legacy ranking cache upgrade';
  await close();
  // This section isolates migration from the separately verified automatic backfill.
  const libraryDB = new DatabaseSync(join(dataDir, 'library', 'library.sqlite'));
  try {
    const paper = JSON.parse(libraryDB.prepare('SELECT payload FROM papers WHERE id=?').get(journalId).payload);
    paper.metadataStatus = { ...paper.metadataStatus, online: false };
    libraryDB.prepare('UPDATE papers SET payload=? WHERE id=?').run(JSON.stringify(paper), journalId);
  } finally { libraryDB.close(); }
  const legacyDB = new DatabaseSync(join(dataDir, 'research.sqlite'));
  const legacyCipher = legacyDB.prepare('SELECT ciphertext FROM settings WHERE id=1').get().ciphertext;
  const legacyEcho = 'echo: ' + secret.replace('q', '%71') + ' (100%)';
  try {
    legacyDB.prepare('INSERT OR REPLACE INTO ranks(venue_key,venue,fetched,payload) VALUES(?,?,?,?)')
      .run(venue.toLowerCase(), venue, '2026-11-16T00:00:00Z', JSON.stringify({ sci: legacyEcho }));
    legacyDB.exec('PRAGMA user_version=0');
  } finally { legacyDB.close(); }
  await launch(); await openInfo(journalId);
  const upgraded = await page.evaluate(id => window.qidu.journalRanking(id, false), journalId);
  assert.equal(upgraded.state, 'not-queried'); assert.equal(upgraded.ranking, null);
  assert.ok(!(await page.locator('body').innerText()).includes(legacyEcho));
  assert.equal((await page.evaluate(() => window.qidu.researchSettings())).easyScholarConfigured, true);
  assert.equal((await rankCalls()).length, 0);
  assert.equal(await app.evaluate(() => globalThis.__p1Vault.decrypt), 0);
  const upgradedDB = new DatabaseSync(join(dataDir, 'research.sqlite'), { readOnly: true });
  try {
    assert.equal(upgradedDB.prepare('SELECT COUNT(*) AS count FROM ranks').get().count, 0);
    assert.equal(upgradedDB.prepare('PRAGMA user_version').get().user_version, 1);
    assert.deepEqual(upgradedDB.prepare('SELECT ciphertext FROM settings WHERE id=1').get().ciphertext, legacyCipher);
  } finally { upgradedDB.close(); }
  await screenshot('legacy-cache-upgraded');
  checks.push('Seeded pre-fix version0 encoded-credential ranking is invalidated before IPC on native restart; encrypted key bytes retained, no decrypt or network; subsequent validated cache survives restart');

  stage = 'explicit ranking provenance cache and failures';
  await openInfo(journalId); await click('查询级别'); await expect(pubInfo().locator('.ranking-result')).toBeVisible(); await expect.poll(async () => (await rankCalls()).length).toBe(1);
  for (const text of ['easyScholar', 'SCI Q1', '中科院 2区', 'CCF B']) await expect(pubInfo()).toContainText(text);
  await expect(pubInfo()).not.toContainText('未独立核验');
  rankBaseline = await page.evaluate(id => window.qidu.journalRanking(id, false), journalId); assert.equal(rankBaseline.state, 'cached'); assert.equal(rankBaseline.ranking.metrics.length, 6); assert.ok(rankBaseline.ranking.metrics.every(metric => metric.edition === null)); assert.equal(rankBaseline.ranking.identity, 'name-query-unverified');
  assert.equal((await rankCalls()).length, 1); await click('LetPub'); const letpub = new URL(await app.evaluate(() => globalThis.__p1External.at(-1))); assert.equal(letpub.hostname, 'www.letpub.com.cn'); assert.equal(letpub.searchParams.get('searchname'), venue); assert.equal(letpub.searchParams.has('secretKey'), false);
  await screenshot('ranking-source-edition'); await close(); await launch(); await openInfo(journalId);
  await expect(pubInfo().locator('.ranking-result')).toContainText('Q1'); assert.equal((await rankCalls()).length, 0); assert.equal((await page.evaluate(() => window.qidu.researchSettings())).easyScholarConfigured, true);
  await app.evaluate(() => { globalThis.__p1RankMode = 'error'; }); await click('更新级别'); await expect(pubInfo().getByRole('alert')).toContainText('显示上次结果'); await expect(pubInfo().locator('.ranking-result')).toContainText('Q1'); assert.equal((await rankCalls()).length, 1);
  assert.deepEqual((await page.evaluate(id => window.qidu.journalRanking(id, false), journalId)).ranking, rankBaseline.ranking); assert.ok(!(await page.locator('body').innerText()).includes(secret)); await screenshot('ranking-failure-cache');
  await close(); await launch(); await openInfo(journalId); await app.evaluate(() => { globalThis.__p1RankMode = 'empty'; }); await click('更新级别'); await expect(pubInfo()).toContainText('显示上次结果'); await expect(pubInfo().locator('.ranking-result')).toContainText('Q1'); assert.equal((await rankCalls()).length, 1);
  checks.push('Explicit mock easyScholar transport produces separately labeled six systems, missing editions and name-only identity; cache reads/restart never fetch; provider error containing secret and empty response retain old cache without secret leak');

  await close(); await launch(); await openInfo(journalId); await app.evaluate(() => { globalThis.__p1RankMode = 'echo'; }); await click('更新级别'); await expect(pubInfo().getByRole('alert')).toContainText('显示上次结果'); await expect(pubInfo().locator('.ranking-result')).toContainText('Q1'); assert.equal((await rankCalls()).length, 1);
  assert.deepEqual((await page.evaluate(id => window.qidu.journalRanking(id, false), journalId)).ranking, rankBaseline.ranking); assert.ok(!(await page.locator('body').innerText()).includes(secret));
  checks.push('Provider metric reflecting the configured test secret is rejected before IPC/cache; prior safe cache retained');

  await close(); await launch(); await openInfo(journalId); await app.evaluate(() => { globalThis.__p1RankMode = '429'; });
  await click('更新级别'); await expect(pubInfo().getByRole('alert')).toContainText('显示上次结果');
  assert.deepEqual((await page.evaluate(id => window.qidu.journalRanking(id, false), journalId)).ranking, rankBaseline.ranking);
  checks.push('Injected HTTP429 refresh preserves previously safe cache');

  stage = 'unavailable secure storage and key removal';
  await app.evaluate(() => { globalThis.__p1VaultOff = true; }); await openSettings(); await expect(page.locator('.research-settings')).toContainText('不会改用明文'); await expect(page.getByLabel('easyScholar 密钥', { exact: true })).toBeDisabled();
  const unavailable = await page.evaluate(async () => { try { await window.qidu.setEasyScholarKey('unavailable-test-key'); return null; } catch (error) { return error.message; } }); assert.match(unavailable, /安全存储不可用/);
  await click('清除已保存密钥'); await expect(page.locator('.research-settings')).toContainText('已清除'); await click('关闭设置');
  await app.evaluate(() => { globalThis.__p1VaultOff = false; }); await openSettings(); await page.getByLabel('easyScholar 密钥', { exact: true }).fill(secret); await click('保存密钥'); await expect(page.locator('.research-settings')).toContainText('已保存，将自动补全期刊级别'); await click('关闭设置');
  checks.push('Injected secure-storage unavailable state disables input/save and rejects IPC save, never plaintext fallback; stored key may be cleared and safely reconfigured');

  stage = 'real PDF reading annotation and synthetic long/image/corrupt offline cases';
  await app.evaluate(() => { globalThis.__p1Offline = true; });
  await closeDetail(); await drop([paths['truncated.pdf']]); await finishedImport();
  await expect.poll(async () => (await snapshot()).papers.find(paper => paper.filename === 'truncated.pdf')?.metadataStatus?.state, { timeout: 30000 }).toBe('error');
  await openInfo(sourceId); await click('打开文献');
  const firstPage = page.getByRole('region', { name: 'PDF 第 1 页', exact: true }); await expect(firstPage).toHaveAttribute('aria-busy', 'false'); await expect(firstPage.locator('canvas')).toBeVisible(); await expect(firstPage.locator('.reader-text-host')).toContainText(title);
  await drop([paths['invalid.pdf']], '.reader-text-host'); assert.equal((await snapshot()).papers.length, 7);
  await page.locator('.textLayer span').filter({ hasText: title }).first().evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); element.closest('.textLayer').dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); document.dispatchEvent(new Event('selectionchange')); });
  await click('保存高亮'); await expect.poll(async () => (await snapshot()).annotations.length).toBe(1);
  const annotation = (await snapshot()).annotations[0]; assert.equal(annotation.sha256, sourceHash); assert.equal(annotation.page, 1); assert.ok(annotation.rects.length && annotation.rects.every(rect => rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 1.00001 && rect.y + rect.height <= 1.00001));
  await click('下一页'); await expect(page.getByRole('region', { name: 'PDF 第 2 页', exact: true })).toHaveAttribute('aria-busy', 'false'); await expect.poll(async () => (await paperById(sourceId)).lastPage).toBe(2); await screenshot('actual-pdf-reading'); await click('返回文献库'); await closeDetail();
  const longPaper = (await snapshot()).papers.find(paper => paper.filename === 'long-24-pages.pdf'); await openInfo(longPaper.id); await click('打开文献'); await page.getByLabel('页码，输入后按回车跳转').fill('24'); await page.getByLabel('页码，输入后按回车跳转').press('Enter'); await expect(page.getByRole('region', { name: 'PDF 第 24 页', exact: true })).toHaveAttribute('aria-busy', 'false'); await screenshot('synthetic-long-page24'); await click('返回文献库'); await closeDetail();
  await page.locator('[data-import-collection="' + topicA + '"]').click(); await page.getByLabel('专题笔记标题', { exact: true }).fill('P1 evidence question'); await page.getByLabel('专题笔记正文', { exact: true }).fill('PRIVATE-P1-NOTE topic integrity survives restart and backup'); await click('保存专题笔记'); await expect.poll(async () => (await snapshot()).topicNotes.length).toBe(1);
  await page.getByRole('button', { name: /^全部文献/ }).click();
  await click('全文检索'); await click('建立全文索引'); await expect(page.locator('.index-progress')).toContainText('索引任务已结束', { timeout: 60000 }); await expect(page.locator('.index-progress')).toContainText('无文字层 1 篇'); await expect(page.locator('.index-progress')).toContainText('失败 1 项');
  assert.ok((await snapshot()).textIndexes.some(index => index.paperId === sourceId && index.sha256 === sourceHash));
  await page.getByLabel('全文检索', { exact: true }).fill('attention'); await click('全文搜索'); await expect(page.getByRole('button', { name: '阅读匹配页', exact: true }).first()).toBeVisible(); await screenshot('offline-index-mixed-pdfs'); await click('关闭全文检索');
  checks.push('Actual immutable Attention PDF canvas/text and Range-created hash+page+rect highlight; page2 persists; synthetic 24-page last-page render, image-only no-text and truncated parser error distinguished by real offline PDF.js indexing');

  stage = 'restart BibTeX backup restore and topic integrity';
  savedState = await snapshot(); const preserved = retained(savedState); const indexBefore = savedState.textIndexes;
  await close(); await launch(); assert.deepEqual(retained(await snapshot()), preserved); assert.deepEqual((await snapshot()).textIndexes, indexBefore);
  const out = join(root, 'p1-library.bib'); await dialogs([], out); await page.locator('.export-menu summary').click(); await click('BIBTEX'); await expect.poll(async () => { try { return (await readFile(out, 'utf8')).length; } catch { return 0; } }).toBeGreaterThan(0);
  const bibtex = await readFile(out, 'utf8'); assert.ok(bibtex.includes(title)); assert.ok(bibtex.includes(generatedTitle)); assert.ok(!bibtex.includes(secret)); assert.ok(!bibtex.includes('Q1'));
  const backupRoot = join(root, 'backups'); await mkdir(backupRoot); await dialogs([backupRoot]); await click('设置'); await click('备份'); await expect.poll(async () => (await readdir(backupRoot)).length).toBe(1); backupPath = join(backupRoot, (await readdir(backupRoot))[0]);
  const manifest = await readFile(join(backupPath, 'manifest.json'), 'utf8'); assert.ok(!manifest.includes(secret)); assert.ok(!(await readdir(backupPath)).includes('research.sqlite')); await click('关闭设置');
  await page.evaluate(async id => { await window.qidu.saveNote(id, 'AFTER BACKUP mutation'); }, sourceId); assert.equal((await snapshot()).notes.length, savedState.notes.length + 1);
  await dialogs([backupPath]); await click('设置'); await click('恢复'); await expect.poll(async () => (await snapshot()).notes.length).toBe(savedState.notes.length); await click('关闭设置');
  assert.deepEqual(retained(await snapshot()), preserved); assert.equal((await snapshot()).textIndexes.length, 0, 'Derived text index deliberately rebuilt after restore'); assert.equal((await page.evaluate(() => window.qidu.researchSettings())).easyScholarConfigured, true);
  const restored = await snapshot(); const collectionIds = new Set(restored.collections.map(topic => topic.id)); assert.ok(restored.papers.every(paper => paper.collectionId === null || collectionIds.has(paper.collectionId))); assert.ok(restored.topicNotes.every(note => collectionIds.has(note.collectionId)));
  await openInfo(sourceId); await click('打开文献'); await expect(page.getByRole('region', { name: 'PDF 第 2 页', exact: true })).toHaveAttribute('aria-busy', 'false'); await click('返回文献库'); await closeDetail();
  await app.evaluate(() => { globalThis.__p1Offline = true; }); await click('全文检索'); await click('建立全文索引'); await expect(page.locator('.index-progress')).toContainText('索引任务已结束', { timeout: 60000 }); assert.ok((await snapshot()).textIndexes.some(index => index.paperId === sourceId)); await screenshot('restored-integrity');
  checks.push('Same isolated SQLite library restarts retaining notes/annotations/topic links/reader page and index; UI BibTeX exports formal titles not ranking; portable backup omits key DB; restore preserves originals and relationships then rebuilds derived index offline');
  await close();
  const emptyProfile = join(root, 'restore-empty-profile'); await mkdir(emptyProfile); await launch(emptyProfile);
  assert.equal((await snapshot()).papers.length, 0); assert.equal((await page.evaluate(() => window.qidu.researchSettings())).easyScholarConfigured, false);
  await dialogs([backupPath]); await click('设置'); await click('恢复');
  await expect.poll(async () => (await snapshot()).papers.length).toBe(savedState.papers.length); await click('关闭设置');
  assert.deepEqual(retained(await snapshot()), preserved);
  assert.equal((await page.evaluate(() => window.qidu.researchSettings())).easyScholarConfigured, false);
  assert.equal(hash(await readFile(join(emptyProfile, 'library', 'objects', sourceHash + '.pdf'))), sourceHash);
  await screenshot('second-empty-profile-restored');
  checks.push('Portable backup restores into a second empty isolated profile with all bibliographic fields, topics, notes and annotations; provider key excluded; PDF hash matches');
  await verifyOriginals(); assert.deepEqual(errors, []); await close();
  assert.ok(network.every(call => call.method === 'GET' && call.body === null && call.redirect === 'error'));
  checks.push('Original E:/1/Downloads/1706.03762v7.pdf and managed copy SHA256 unchanged; temporary QIDU_DATA_DIR only; Electron closed and no replacement web server');
} catch (error) {
  failure = error instanceof Error ? error.stack : String(error);
  if (page) { await screenshot('failure').catch(() => undefined); }
  await verifyOriginals().catch(error => { failure += '\nIntegrity: ' + String(error); });
} finally {
  if (app) {
    await app.evaluate(() => globalThis.__p1YieldRelease?.()).catch(() => undefined);
    await page?.evaluate(() => { window.confirm = () => true; }).catch(() => undefined);
    network.push(...(await allCalls().catch(() => []) ?? [])); external.push(...(await app.evaluate(() => globalThis.__p1External).catch(() => []) ?? []));
    const vault = await app.evaluate(() => globalThis.__p1Vault).catch(() => undefined); if (vault) vaultEvidence.push(vault);
    await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); }).catch(() => undefined);
    try { await app.close(); appClosed = true; } catch (error) { failure = (failure ?? '') + '\nClose: ' + String(error); } app = undefined;
  }
  const report = { runId, startedAt, finishedAt: new Date().toISOString(), archivedReportPath, completed: true, artifactHashes, screenshotHashes, passed: !failure, stage, error: failure, checks, errors, source, sourceHash, sourceUnchanged, copyUnchanged, isolatedDataDir: dataDir, observedProfiles: profiles, profileIsolationVerified: profiles.length > 0 && profiles.every(profile => profile === resolve(dataDir) || profile === resolve(join(root, 'restore-empty-profile'))), appClosed, liveEasyScholar: false, providerEvidence: 'Deterministic injected main fetch, not real easyScholar membership/ranking verification', dailyUseEvidence: 'One bounded native acceptance session, not long-term daily use; long/image/corrupt fixtures synthetic', networkCoverage: 'Main fetch calls only after hook installation; no renderer/system-wide or pre-hook network audit', nativeSafeStorage: vaultEvidence.some(vault => vault.encrypt > 0) && vaultEvidence.some(vault => vault.decrypt > 0), shellExternalIntercepted: shellHookInstalled, cancelled, vaultEvidence, drops, network, external, rankBaseline, backupPath, screenshots };
  let evidence = JSON.stringify(report, null, 2);
  if (evidence.includes(secret)) { failure = 'Evidence contained plaintext test key; redacted before persistence'; report.passed = false; report.error = failure; evidence = JSON.stringify(report, null, 2).split(secret).join('[REDACTED]'); }
  await writeFile(archivedReportPath, evidence); await writeFile(reportPath, evidence);
  console.log(JSON.stringify({ passed: !failure, stage, checks: checks.length, reportPath, sourceHash, sourceUnchanged, copyUnchanged, screenshots, error: failure }, null, 2));
}
if (failure) process.exitCode = 1;
