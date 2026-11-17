import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';
import electronPath from 'electron';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

// Actual source PDF only. No generated PDF or extraction mocks are used.
// Native dialogs and fault responses are controlled; --live first lookup uses native fetch.
// Every run creates a new isolated database. The source is opened read-only.
assert.ok(process.argv.slice(2).every(arg => arg === '--live') && process.argv.length <= 3, 'Only optional --live is accepted');
const live = process.argv.includes('--live');
const prefix = live ? 'arxiv-live-' : 'arxiv-';
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = await mkdtemp(join(tmpdir(), 'qidu-arxiv-'));
const dataDir = join(root, 'user-data');
const databasePath = join(dataDir, 'library', 'library.sqlite');
const reports = join(workspace, 'reports');
await mkdir(reports, { recursive: true });
const reportPath = join(reports, prefix + 'acceptance.json');
const title = 'Attention Is All You Need';
const names = ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit', 'Llion Jones', 'Aidan N. Gomez', 'Lukasz Kaiser', 'Illia Polosukhin'];
const doi = '10.48550/arxiv.1706.03762';
const nickname = '我的 Transformer 实际论文阅读记录';
const source = 'E:/1/Downloads/1706.03762v7.pdf';
const initialName = basename(source, '.pdf');
const hashFile = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const sourceHash = await hashFile(source);
const loading = getDocument({ data: new Uint8Array(await readFile(source)), useSystemFonts: true, isEvalSupported: false });
const sourceDoc = await loading.promise;
const pageCount = sourceDoc.numPages;
const sourceInfo = (await sourceDoc.getMetadata()).info;
const sourcePages = [];
for (let number = 1; number <= pageCount; number++) {
  const pdfPage = await sourceDoc.getPage(number);
  const content = await pdfPage.getTextContent();
  sourcePages.push({ page: number, text: content.items.filter(item => 'str' in item).map(item => item.str).join(' ') });
}
await loading.destroy();
assert.ok(pageCount > 1);
const env = { ...process.env, QIDU_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
const checks = [], errors = [], screenshots = [], network = [], retries = [];
const exported = {};
let app, page, id, retained, initialPaper, finalPaper, initialLookup, recoveredOffline, legacyBefore, legacyAfter;
let stage = 'launch';
let sourceUnchanged = false, importedCopyUnchanged = false;
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const current = async () => (await snapshot()).papers.find(paper => paper.sha256 === sourceHash);
const information = () => page.getByRole('region', { name: '论文信息', exact: true });
const nameInput = () => page.getByRole('textbox', { name: '名称', exact: true });
const click = name => page.getByRole('button', { name, exact: true }).click();
const calls = () => app.evaluate(() => globalThis.__arxivCalls);
async function screenshot(label) {
  const path = join(reports, prefix + label + '.png');
  await page.screenshot({ path }); screenshots.push(path);
}
async function openInformation() {
  await page.locator('.paper-row[data-paper-id="' + id + '"] .paper-select').click();
  await page.getByRole('tab', { name: '信息', exact: true }).click();
  await expect(information()).toBeVisible();
}
async function dialogs(paths = [], output = '') {
  await app.evaluate(({ dialog }, args) => {
    dialog.showOpenDialog = async () => ({ canceled: !args.paths.length, filePaths: args.paths });
    dialog.showSaveDialog = async () => ({ canceled: !args.output, filePath: args.output });
  }, { paths, output });
}
async function launch(mode, gate = false) {
  app = await _electron.launch({ executablePath: electronPath, args: ['.'], cwd: workspace, env, timeout: 60000 });
  await app.evaluate((_, args) => {
    globalThis.__arxivCalls = [];
    globalThis.__arxivHeld = false;
    let gateNext = args.gate;
    const nativeFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      const call = { mode: args.mode, url: url.href, method: init?.method ?? 'GET', redirect: init?.redirect, credentials: init?.credentials, body: init?.body ?? null };
      globalThis.__arxivCalls.push(call);
      if (!['https://api.openalex.org', 'https://api.crossref.org', 'https://proceedings.mlr.press'].includes(url.origin)) throw new Error('Unexpected metadata host: ' + url.href);
      if (call.method !== 'GET' || call.body !== null) throw new Error('Metadata request must be a bodyless GET');
      if (args.privateValues.some(value => decodeURIComponent(url.href).includes(value))) throw new Error('Private data in lookup URL');
      if (gateNext) {
        gateNext = false; globalThis.__arxivHeld = true;
        await new Promise((resolveGate, rejectGate) => {
          const abort = () => { globalThis.__arxivHeld = false; globalThis.__arxivRelease = undefined; rejectGate(new Error('Delayed fixture exceeded production timeout')); };
          if (init?.signal?.aborted) { abort(); return; }
          init?.signal?.addEventListener('abort', abort, { once: true });
          globalThis.__arxivRelease = () => { init?.signal?.removeEventListener('abort', abort); globalThis.__arxivHeld = false; globalThis.__arxivRelease = undefined; resolveGate(); };
        });
      }
      if (args.mode === 'live') {
        const response = await nativeFetch(input, init);
        call.live = true; call.status = response.status;
        if (response.ok && url.origin === 'https://api.openalex.org') {
          const body = await response.clone().json().catch(() => null);
          call.responseWorks = Array.isArray(body?.results) ? body.results.map(work => ({ id: work.id, title: work.title, doi: work.doi, type: work.type, publication_year: work.publication_year, authors: work.authorships?.map(item => item.author?.display_name), biblio: work.biblio, primary_location: work.primary_location })) : [];
        }
        return response;
      }
      const headers = { 'content-type': 'application/json' };
      if (args.mode === 'offline') throw new Error('Intentional offline acceptance');
      if (args.mode === 'rate-limit') return new Response('{}', { status: 429, headers: { ...headers, 'retry-after': '1' } });
      if (url.origin === 'https://proceedings.mlr.press') {
        if (args.mode !== 'publisher-warning' || url.pathname !== '/v1/not-attention.html') throw new Error('Unexpected publisher fixture URL');
        return new Response('<html><head><meta name="citation_title" content="Unrelated publisher paper"><meta name="citation_author" content="Unrelated Author"></head></html>', { headers: { 'content-type': 'text/html' } });
      }
      const selectedNames = args.mode === 'sparse' ? [] : args.mode === 'author-conflict' ? [...args.names.slice(0, 7), 'Different Person'] : args.names;
      const selectedYear = args.mode === 'sparse' ? null : 2017;
      if (url.origin === 'https://api.openalex.org') {
        if (url.searchParams.get('search.title') !== args.title) throw new Error('Unexpected OpenAlex title query');
        const work = {
          id: 'https://openalex.org/W2626778328', title: args.title, publication_year: selectedYear,
          doi: 'https://doi.org/' + args.doi, type: 'preprint',
          authorships: selectedNames.map(display_name => ({ author: { display_name } })),
          biblio: { volume: '30', issue: '99', first_page: '5998', last_page: '6008' },
          primary_location: { landing_page_url: 'https://arxiv.org/abs/1706.03762', version: 'submittedVersion', source: { display_name: 'Contaminated conference aggregate', host_organization_name: 'Contaminated Publisher' } },
          locations: args.mode === 'publisher-warning' ? [{ landing_page_url: 'https://proceedings.mlr.press/v1/not-attention.html', version: 'publishedVersion' }] : [],
        };
        const chapter = { id: 'https://openalex.org/W4415754031', title: args.title, publication_year: 2025, doi: 'https://doi.org/10.1201/9781003561460-19', type: 'book-chapter', authorships: ['J. M. Bishop', 'Gabriel Seiberth'].map(display_name => ({ author: { display_name } })), biblio: { first_page: '151', last_page: '163' }, primary_location: { version: 'publishedVersion', source: { display_name: 'Routledge eBooks', host_organization_name: 'Routledge' } }, locations: [] };
        const values = args.mode === 'no-match' ? [] : [chapter, work];
        call.responseWorks = values;
        return new Response(JSON.stringify({ meta: { count: values.length }, results: values }), { headers });
      }
      const queriedDoi = decodeURIComponent(url.pathname.replace('/works/', ''));
      if (queriedDoi !== args.doi) throw new Error('Unexpected Crossref DOI: ' + queriedDoi);
      if (args.mode === 'no-match') return new Response('{}', { status: 404, headers });
      const work = { DOI: args.doi, title: [args.title], type: 'posted-content', author: selectedNames.map(name => ({ name })),
        ...(selectedYear ? { issued: { 'date-parts': [[selectedYear]] } } : {}),
        'container-title': ['Contaminated conference aggregate'], volume: '30', issue: '99', page: '5998-6008', publisher: 'Contaminated Publisher' };
      return new Response(JSON.stringify({ status: 'ok', message: work }), { headers });
    };
  }, { mode, gate, title, names: initialPaper?.bibliography?.authors.map(author => author.literal) ?? names, doi, privateValues: [initialName, nickname, source, dataDir] });
  page = await app.firstWindow(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
  assert.equal(resolve(await app.evaluate(({ app }) => app.getPath('userData'))), resolve(dataDir));
}
async function close() {
  if (!app) return;
  network.push(...await calls());
  await app.close(); app = undefined; page = undefined;
}
function formalFields(paper) {
  return { title: paper.title, bibliographicTitle: paper.bibliographicTitle, authors: paper.authors, year: paper.year, doi: paper.doi,
    venue: paper.venue, type: paper.bibliography?.type, version: paper.bibliography?.version, orderedAuthors: paper.bibliography?.authors,
    volume: paper.bibliography?.volume, issue: paper.bibliography?.issue, pages: paper.bibliography?.pages, publisher: paper.bibliography?.publisher };
}
const normalizedAuthors = value => value.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[łŁ]/g, 'l').toLowerCase();
function assertPreprint(paper) {
  assert.ok(paper, 'fixture record exists');
  assert.equal(paper.title, nickname);
  assert.equal(paper.bibliographicTitle, title);
  assert.equal(paper.pageCount, pageCount, 'physical actual PDF pages stay separate from publication pages');
  assert.equal(normalizedAuthors(paper.authors), normalizedAuthors(names.join('; ')));
  assert.equal(paper.year, 2017);
  assert.equal(paper.doi, doi);
  assert.equal(paper.venue, '');
  assert.equal(paper.bibliography?.type, 'preprint');
  assert.equal(paper.bibliography?.version, 'preprint');
  assert.deepEqual(paper.bibliography?.authors.map(author => normalizedAuthors(author.literal ?? [author.given, author.family].filter(Boolean).join(' '))), names.map(normalizedAuthors));
  for (const key of ['volume', 'issue', 'pages', 'publisher']) assert.equal(paper.bibliography[key], '', 'preprint must not inherit publication ' + key);
}
async function assertPreprintUI() {
  await expect(information().locator('.metadata-status')).toHaveAttribute('data-state', 'partial');
  for (const value of ['Ashish Vaswani', 'Illia Polosukhin', '2017', doi, '预印本']) await expect(information()).toContainText(value);
  const row = page.locator('.paper-row[data-paper-id="' + id + '"]');
  await expect(row).toContainText('Ashish Vaswani');
  await expect(row).toContainText('2017');
  await expect(information().getByRole('button', { name: '重试识别', exact: true })).toBeEnabled();
}
function retainedData(state) {
  const paper = state.papers.find(value => value.id === id);
  return { management: { title: paper.title, tags: paper.tags, starred: paper.starred, status: paper.status, collectionId: paper.collectionId, lastPage: paper.lastPage, pageCount: paper.pageCount },
    collections: state.collections, notes: state.notes, annotations: state.annotations, topicNotes: state.topicNotes, textIndexes: state.textIndexes };
}
async function verifyOriginals() {
  sourceUnchanged = await hashFile(source) === sourceHash;
  assert.ok(sourceUnchanged, 'actual source PDF hash changed');
  if (id) {
    importedCopyUnchanged = await hashFile(join(dataDir, 'library', 'objects', sourceHash + '.pdf')) === sourceHash;
    assert.ok(importedCopyUnchanged, 'stored original PDF hash changed');
  }
}
try {
  await launch(live ? 'live' : 'complete', true);
  assert.equal((await snapshot()).papers.length, 0, 'library must start empty');
  assert.deepEqual(await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process })), { require: 'undefined', process: 'undefined' });
  stage = 'actual PDF fresh import';
  await dialogs([source]); await click('导入 PDF');
  await expect.poll(async () => (await current())?.id, { timeout: 15000 }).toBeTruthy(); id = (await current()).id;
  await expect.poll(() => app.evaluate(() => globalThis.__arxivHeld), { timeout: 15000 }).toBe(true);
  assert.equal((await current()).bibliographicTitle, title);
  assert.equal((await current()).doi, doi, 'production PDF extractor must recover arXiv stamp before network returns');
  assert.equal((await current()).authors, ''); assert.equal((await current()).year, null);
  assert.equal((await current()).title, initialName);
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeEnabled();
  await openInformation(); await nameInput().fill(nickname); await nameInput().press('Enter');
  await expect.poll(async () => (await current()).title).toBe(nickname);
  await screenshot('actual-local-identity');
  assert.equal(await app.evaluate(() => globalThis.__arxivHeld), true);
  await app.evaluate(() => globalThis.__arxivRelease());
  checks.push('Actual source PDF imports through PDF.js; arXiv stamp becomes DOI before network returns; name autosaves while request pending');

  stage = 'automatic preprint completion and notices';
  await expect.poll(async () => normalizedAuthors((await current())?.authors ?? ''), { timeout: 15000 }).toBe(normalizedAuthors(names.join('; ')));
  await expect.poll(async () => (await current())?.metadataStatus?.state).toBe('partial');
  initialPaper = await current(); assertPreprint(initialPaper);
  assert.match(initialPaper.metadataStatus.message, /预印本/);
  assert.equal(initialPaper.titleSource, 'openalex');
  await expect(information().locator('.metadata-status')).toHaveAttribute('data-state', 'partial');
  await expect(information()).toContainText('预印本');
  await expect(information()).toContainText('2017');
  await expect(information()).toContainText('Illia Polosukhin');
  await expect(information().getByRole('button', { name: '重试识别', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: /采用此信息|保存信息|保存论文信息/ })).toHaveCount(0);
  const lookup = initialLookup = await page.evaluate(({ id, title }) => window.qidu.lookupMetadata(id, { title, doi: '', titleConfirmed: true }), { id, title });
  assert.ok(lookup.notices?.some(value => value.includes('预印本')), 'preprint is informational notice, not warning');
  assert.equal(lookup.warnings?.length ?? 0, 0);
  assert.equal(lookup.candidates.length, 2, 'both exact same-title works must remain visible to identity gating');
  assert.ok(lookup.candidates.some(item => item.doi === '10.1201/9781003561460-19'));
  assert.ok(lookup.candidates.some(item => item.doi === doi));
  await assertPreprintUI();
  await screenshot('automatically-saved');
  checks.push('No adopt/save action: eight ordered authors, 2017 and arXiv DOI auto-persist; type/version preprint and partial notice visible');
  checks.push(live ? 'Live OpenAlex fetch auto-saves strict identity preprint without publication contamination; informational notices do not block' : 'Contaminated conference venue, volume30/issue99/pages5998-6008/publisher excluded; notices do not block auto-save');

  stage = 'render original and create retained user data';
  await click('打开文献');
  const firstPage = page.getByRole('region', { name: 'PDF 第 1 页', exact: true });
  await expect(firstPage).toHaveAttribute('aria-busy', 'false');
  await expect(firstPage.locator('canvas')).toBeVisible();
  await expect(firstPage.locator('.reader-text-host')).toContainText(title);
  await screenshot('actual-pdf-rendered');
  await click('下一页');
  await expect(page.getByRole('region', { name: 'PDF 第 2 页', exact: true })).toHaveAttribute('aria-busy', 'false');
  await expect.poll(async () => (await current()).lastPage).toBe(2);
  await click('返回文献库');
  await page.evaluate(async ({ id, sourceHash, title, pageCount, sourcePages }) => {
    const collection = await window.qidu.createCollection('预印本验收专题');
    await window.qidu.updatePaper(id, { tags: ['保留标签'], starred: true, status: 'reading', collectionId: collection.id });
    await window.qidu.saveNote(id, '识别重试必须保留的研究笔记');
    await window.qidu.saveTopicNote(collection.id, '预印本专题笔记', '正式发表版本尚未确认');
    await window.qidu.addAnnotation({ paperId: id, page: 1, kind: 'highlight', quote: title, comment: '', color: 'yellow', rects: [{ x: 0.1, y: 0.1, width: 0.65, height: 0.035 }] });
    await window.qidu.savePosition(id, 2, pageCount);
    await window.qidu.replaceTextIndex(id, sourceHash, sourcePages);
  }, { id, sourceHash, title, pageCount, sourcePages });
  retained = retainedData(await snapshot());
  checks.push('Actual PDF canvas/text renders; isolated library stores notes, annotations, collection/topic note, tags, favorite, reading state and text index');

  stage = 'legacy title-only source-pdf retry during offline lookup';
  await close();
  assert.equal(databasePath, join(root, 'user-data', 'library', 'library.sqlite'));
  const seed = new DatabaseSync(databasePath);
  try {
    const row = seed.prepare('SELECT payload FROM papers WHERE id=?').get(id);
    legacyBefore = JSON.parse(row.payload);
    Object.assign(legacyBefore, { bibliographicTitle: title, authors: '', year: null, venue: '', doi: '', titleSource: 'pdf', metadataStatus: { state: 'partial', message: '已保留现有论文信息；暂未找到可安全采用的唯一匹配记录' }, bibliography: { type: 'unknown', version: 'unknown', source: 'pdf', authors: [], volume: '', issue: '', pages: '', publisher: '', url: '' } });
    seed.prepare('UPDATE papers SET payload=? WHERE id=?').run(JSON.stringify(legacyBefore), id);
  } finally { seed.close(); }
  await launch('offline', true); await openInformation();
  assert.equal((await current()).doi, '');
  const legacyId = (await current()).id;
  await information().getByRole('button', { name: '重试识别', exact: true }).click();
  await expect.poll(() => app.evaluate(() => globalThis.__arxivHeld)).toBe(true);
  assert.equal((await current()).doi, doi, 'recovered arXiv DOI must persist before lookup can fail');
  await app.evaluate(() => globalThis.__arxivRelease());
  await expect.poll(async () => (await current()).metadataStatus?.state).toBe('error');
  recoveredOffline = await current();
  assert.equal(recoveredOffline.doi, doi); assert.equal(recoveredOffline.authors, ''); assert.equal(recoveredOffline.year, null);
  assert.deepEqual(retainedData(await snapshot()), retained);
  await expect(information().locator('.metadata-status')).toHaveAttribute('data-state', 'error');
  await expect(information()).toContainText(doi);
  await screenshot('legacy-offline-recovered-doi');
  checks.push('Isolated old title-only row retries without reimport; actual PDF arXiv DOI persists even when lookup is offline; all user data survives');

  stage = 'legacy recovered identity completes after restart and retry';
  await close(); await launch('complete', true); await openInformation();
  assert.equal((await current()).doi, doi);
  await information().getByRole('button', { name: '重试识别', exact: true }).click();
  await expect.poll(() => app.evaluate(() => globalThis.__arxivHeld)).toBe(true);
  await app.evaluate(() => globalThis.__arxivRelease());
  await expect.poll(async () => normalizedAuthors((await current()).authors), { timeout: 15000 }).toBe(normalizedAuthors(names.join('; ')));
  await expect.poll(async () => (await current()).metadataStatus?.state).toBe('partial');
  legacyAfter = await current(); assertPreprint(legacyAfter);
  assert.equal(legacyAfter.id, legacyId); assert.equal((await snapshot()).papers.length, 1);
  assert.deepEqual(retainedData(await snapshot()), retained);
  await assertPreprintUI();
  await screenshot('legacy-retry-completed');
  checks.push('Same old record completes eight authors/2017/preprint through explicit retry after restart, no reimport or duplicate; reading page2 notes annotations retained');

  // Restart the SAME new temporary library before every retry. This proves SQLite
  // persistence and removes production five-minute lookup caches naturally, rather
  // than mutating app clocks/cache internals or accidentally reusing a prior reply.
  for (const mode of ['sparse', 'no-match', 'rate-limit', 'author-conflict']) {
    stage = 'retry ' + mode;
    await close(); await launch(mode); await openInformation();
    assertPreprint(await current()); assert.deepEqual(retainedData(await snapshot()), retained);
    const before = await current();
    const beforeCalls = (await calls()).length;
    await information().getByRole('button', { name: '重试识别', exact: true }).click();
    await expect.poll(async () => (await calls()).length, { timeout: 15000 }).toBeGreaterThan(beforeCalls);
    await expect.poll(async () => (await current()).metadataStatus?.state, { timeout: 15000 }).toBe(mode === 'rate-limit' ? 'error' : 'partial');
    await expect(information().locator('.metadata-status')).toHaveAttribute('data-state', mode === 'rate-limit' ? 'error' : 'partial');
    const after = await current(); assertPreprint(after);
    assert.deepEqual(formalFields(after), formalFields(before), mode + ' cannot erase or contaminate stored citation fields');
    assert.deepEqual(retainedData(await snapshot()), retained, mode + ' cannot lose user/library data');
    if (mode === 'rate-limit') assert.match(after.metadataStatus.message, /HTTP 429/);
    await expect(information().getByRole('button', { name: '重试识别', exact: true })).toBeEnabled();
    retries.push({ mode, state: after.metadataStatus.state, message: after.metadataStatus.message, fieldsPreserved: true, userDataPreserved: true, requests: await calls() });
    checks.push(mode + ' retry issued fresh network request after restart; retained eight authors/year/DOI/preprint and all saved user data');
  }

  stage = 'reload and preprint export';
  await page.reload(); await openInformation(); finalPaper = await current(); assertPreprint(finalPaper);
  assert.deepEqual(retainedData(await snapshot()), retained);
  for (const format of ['bibtex', 'ris']) {
    const output = join(root, 'preprint.' + (format === 'bibtex' ? 'bib' : 'ris'));
    await dialogs([], output);
    assert.equal(await page.evaluate(({ id, format }) => window.qidu.exportLibrary(format, [id]), { id, format }), true);
    exported[format] = await readFile(output, 'utf8');
    assert.ok(exported[format].includes(title)); assert.ok(!exported[format].includes(nickname));
    assert.ok(exported[format].includes(doi));
    assert.ok(!exported[format].includes('5998')); assert.ok(!exported[format].includes('Contaminated'));
  }
  assert.match(exported.bibtex, /^@misc{/); assert.match(exported.bibtex, /note = {Preprint}/);
  assert.doesNotMatch(exported.bibtex, /(?:volume|number|pages|publisher|journal|booktitle) =/);
  assert.match(exported.ris, /^TY  - UNPB/); assert.match(exported.ris, /PY  - 2017/);
  assert.doesNotMatch(exported.ris, /^(?:VL|IS|SP|EP|PB|JO|T2)  - /m);
  assert.equal(exported.ris.split('\n').filter(line => line.startsWith('AU  - ')).length, 8);
  await screenshot('retained-after-retries');
  checks.push('Reload and repeated real Electron restarts retain metadata; BibTeX misc/Preprint and RIS UNPB use formal title/eight authors/year/arXiv DOI without publication volume/pages');

  stage = 'SQLite and immutable PDF audit';
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try { const row = db.prepare('SELECT payload FROM papers WHERE id=?').get(id); assert.deepEqual(JSON.parse(row.payload), finalPaper); }
  finally { db.close(); }
  await verifyOriginals(); assert.deepEqual(errors, []);
  await close();
  assert.ok(network.length >= 5);
  assert.ok(network.every(call => call.method === 'GET' && call.body === null && call.redirect === 'error' && call.credentials === 'omit'));
  checks.push('Readonly SQLite row equals public IPC snapshot; source and managed PDF SHA256 unchanged; no actual user DB touched; metadata transport contains no local path/name or PDF upload');
  const report = { passed: true, generatedFixture: false, pageCount, sourceInfo, liveInitialLookup: live, actualPaperPdfUsed: true, source, sourceHash, sourceUnchanged, importedCopyUnchanged, isolatedDataDir: dataDir, actualUserDatabaseAccessed: false, checks, errors, initialLookup, initialPaper, finalPaper, legacyBefore, recoveredOffline, legacyAfter, retained, retries, network, exported, screenshots };
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ passed: true, generatedFixture: false, pageCount, sourceInfo, liveInitialLookup: live, checks, reportPath, screenshots, sourceHash, sourceUnchanged, importedCopyUnchanged }, null, 2));
} catch (error) {
  if (page) await page.screenshot({ path: join(reports, prefix + 'failure.png') }).catch(() => undefined);
  let integrityError;
  try { await verifyOriginals(); } catch (failure) { integrityError = String(failure); }
  const failurePaper = page ? await current().catch(() => undefined) : undefined;
  if (live && page && id && !initialLookup) initialLookup = await page.evaluate(({ id, title }) => window.qidu.lookupMetadata(id, { title, doi: '', titleConfirmed: true }), { id, title }).catch(error => ({ error: String(error) }));
  if (app) network.push(...await calls().catch(() => []));
  await writeFile(reportPath, JSON.stringify({ failurePaper, passed: false, generatedFixture: false, pageCount, sourceInfo, liveInitialLookup: live, actualPaperPdfUsed: true, actualUserDatabaseAccessed: false, stage, error: error instanceof Error ? error.stack : String(error), integrityError, source, sourceHash, sourceUnchanged, importedCopyUnchanged, isolatedDataDir: dataDir, checks, errors, initialLookup, initialPaper, retries, network, screenshots }, null, 2));
  console.error('Actual arXiv smoke failed at: ' + stage + '; report: ' + reportPath); throw error;
} finally {
  await app?.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); }).catch(() => undefined);
  await app?.close().catch(() => undefined);
}
