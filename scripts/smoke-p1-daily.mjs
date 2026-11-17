import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { basename, join, resolve, relative, isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';
import { _electron, expect } from '@playwright/test';
import electronPath from 'electron';

// Real topical PDFs are read only. Synthetic records are seeded ONLY into this new isolated library.
const workspace = resolve('.');
const root = await mkdtemp(join(tmpdir(), 'qidu-p1-daily-'));
const profile = join(root, 'profile');
const out = join(workspace, 'reports', 'p1-daily-' + Date.now()); await mkdir(out, { recursive: true });
const sources = [
  'E:/1/Downloads/1-s2.0-S0952197625009352-main.pdf',
  'E:/1/Downloads/基于深度学习的页岩油井压裂砂堵预警模型研究_吴杨思嘉.pdf',
  'E:/1/Downloads/基于滑动窗口的水力压裂井底压力实时计算研究_孟磊峰.pdf',
  'E:/1/Downloads/机理和智能融合下压裂泵压预测及应用_李格轩.pdf',
];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const originalHashes = await Promise.all(sources.map(async path => ({ path, sha256: hash(await readFile(path)) })));
const report = { passed: false, workflowPassed: false, metadataFindings: [], startedAt: new Date().toISOString(), checks: [], timings: [], errors: [], originalHashes,
  methodology: '4 actual hydraulic-fracturing PDFs through production import/PDF.js/IPC/SQLite; provider transport disabled before startup; 1000 synthetic records and real generated PDF assets seeded with application closed for scale-only measurements, not a bulk-import benchmark.',
  budgetsMs: { startup: 15000, search: 2500, details: 2500 }, cleanup: false };
const persist = () => writeFile(join(out, 'acceptance.json'), JSON.stringify(report, null, 2));
const bootstrap = join(root, 'bootstrap.cjs');
await writeFile(bootstrap, 'globalThis.fetch = async () => { throw new Error("Offline P1 daily acceptance"); };\nrequire(' + JSON.stringify(join(workspace, 'dist/main/index.cjs')) + ');\n');
const env = { ...process.env, QIDU_DATA_DIR: profile }; delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const button = name => page.getByRole('button', { name, exact: true });
const row = id => page.locator('[data-paper-id="' + id + '"]');
async function launch(expectedCount = 0) {
  const started = performance.now();
  app = await _electron.launch({ executablePath: electronPath, args: [bootstrap], cwd: workspace, env, timeout: 30000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 1440, height: 1000 }));
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on('pageerror', error => report.errors.push(error.message));
  assert.equal(resolve(await app.evaluate(({ app }) => app.getPath('userData'))), resolve(profile));
  await expect(page.locator('.paper-row')).toHaveCount(expectedCount, { timeout: 20000 });
  return performance.now() - started;
}
async function close() {
  if (!app) return;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy()));
  await app.close(); app = undefined;
}
async function dialogs(openPaths = [], savePath = '') {
  await app.evaluate(({ dialog }, { openPaths, savePath }) => {
    dialog.showOpenDialog = async () => ({ canceled: !openPaths.length, filePaths: openPaths });
    dialog.showSaveDialog = async () => ({ canceled: !savePath, filePath: savePath });
  }, { openPaths, savePath });
}
function syntheticPdf() {
  const stream = 'BT /F1 18 Tf 48 740 Td (Synthetic scale acceptance record) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let text = '%PDF-1.7\n'; const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(text)); text += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(text); text += 'xref\n0 6\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) text += String(offset).padStart(10, '0') + ' 00000 n \n';
  return text + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
}
await persist();
try {
  await launch();
  const topicName = '压裂压力与砂堵预警 · 验收 / LongUnbrokenResearchTopicName1234567890';
  await button('新建专题').click(); await page.getByLabel('专题名称', { exact: true }).fill(topicName); await button('创建').click();
  const topicButton = page.locator('.collection-nav .nav-item').filter({ hasText: topicName });
  const sidebarWidth = page.getByRole('separator', { name: '调整侧边栏宽度', exact: true });
  for (const key of ['ArrowLeft', 'ArrowLeft', 'End']) {
    await sidebarWidth.press(key);
    await expect.poll(() => page.locator('.sidebar').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(topicButton.locator('.collection-label')).toHaveAttribute('title', topicName);
    await topicButton.focus();
    await expect(topicButton.locator('.collection-label')).toHaveCSS('white-space', 'normal');
    await expect.poll(() => page.locator('.sidebar').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await button('切换侧边栏宽度').click();
  await page.screenshot({ path: join(out, 'long-topic-sidebar.png') });
  report.checks.push('Long Chinese/Latin topic names fit 160–340px sidebars; keyboard focus exposes full label without horizontal scrolling');
  await dialogs(sources); await button('导入 PDF').click();
  await expect.poll(async () => (await snapshot()).papers.length, { timeout: 60000 }).toBe(4);
  await expect.poll(async () => (await snapshot()).papers.every(paper => ['ready', 'partial', 'error'].includes(paper.metadataStatus?.state)), { timeout: 90000 }).toBe(true);
  const initial = await snapshot();
  report.recognition = initial.papers.map(paper => ({ filename: paper.filename, title: paper.bibliographicTitle, authors: paper.authors, year: paper.year, doi: paper.doi, venue: paper.venue, pages: paper.pageCount, state: paper.metadataStatus?.state }));
  // Expectations verified against visible source pages, not inferred from filenames or provider guesses.
  const expectedMetadata = [
    { filename: basename(sources[1]), title: '基于深度学习的页岩油井压裂砂堵预警模型研究', authors: '吴杨思嘉', year: 2026 },
    { filename: basename(sources[2]), title: '基于滑动窗口的水力压裂井底压力实时计算研究', authors: '孟磊峰，张帅，王军平，何建，徐亚军，盛茂', year: 2025, venue: '石油机械', doi: '10.12473/cpm.202403097' },
  ];
  const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s,;，；、]+/g, '');
  for (const expected of expectedMetadata) {
    const actual = report.recognition.find(paper => paper.filename === expected.filename);
    const mismatches = Object.entries(expected).filter(([key, value]) => key !== 'filename' && normalize(actual?.[key]) !== normalize(value)).map(([field, expected]) => ({ field, expected, actual: actual?.[field] ?? null }));
    if (mismatches.length) report.metadataFindings.push({ filename: expected.filename, mismatches });
  }
  const journal = initial.papers.find(paper => paper.filename === basename(sources[2]));
  assert.equal(journal.bibliography?.type, 'article-journal'); assert.equal(journal.bibliography?.version, 'published');
  assert.equal(journal.bibliography?.volume, '53'); assert.equal(journal.bibliography?.issue, '4'); assert.equal(journal.bibliography?.pages, '96-100');
  assert.equal(journal.bibliography?.authors.length, 6);
  const thesis = initial.papers.find(paper => paper.filename === basename(sources[1]));
  assert.equal(thesis.bibliography?.type, 'unknown'); assert.equal(thesis.venue, '', 'A university must not become a journal');
  assert.equal(thesis.metadataStatus?.state, 'partial', 'Recognized thesis must not show total failure when offline');
  assert.ok(initial.papers.every(paper => paper.collectionId === initial.collections[0].id && paper.pageCount > 1));
  report.checks.push('Four actual topical PDFs imported offline into the selected collection'); await persist();
  if (await button('关闭导入报告').isVisible()) await button('关闭导入报告').click();
  for (const paper of initial.papers) {
    await row(paper.id).locator('.paper-select').click(); await button('打开文献').click();
    const pageInput = page.getByLabel('页码，输入后按回车跳转');
    await expect(page.locator('.reader-page')).toHaveAttribute('aria-busy', 'false', { timeout: 30000 });
    await expect(page.locator('.reader-page canvas')).toBeVisible();
    await page.screenshot({ path: join(out, 'first-page-' + paper.id + '.png') });
    await pageInput.fill(String(paper.pageCount)); await pageInput.press('Enter');
    await expect(page.getByRole('region', { name: 'PDF 第 ' + paper.pageCount + ' 页', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 30000 });
    await button('阅读笔记').click(); const notes = page.locator('.reader-notes');
    const text = '真实专题验收笔记：' + paper.filename;
    await notes.getByLabel('论文笔记正文', { exact: true }).fill(text); await notes.getByRole('button', { name: '保存笔记', exact: true }).click();
    await expect.poll(async () => (await snapshot()).notes.some(note => note.paperId === paper.id && note.text === text)).toBe(true);
    await page.screenshot({ path: join(out, 'real-paper-' + paper.id + '.png') });
    await button('返回文献库').click(); await button('关闭详情').click();
  }
  report.checks.push('All four actual PDFs render first/last pages and save independent reader notes');
  await dialogs(sources); await button('导入 PDF').click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.importProgress()))?.report.duplicates).toBe(4);
  assert.equal((await snapshot()).papers.length, 4);
  const beforeRestart = await snapshot(); await close(); await launch(4);
  const reopened = await snapshot();
  assert.deepEqual(reopened, beforeRestart);
  for (const paper of reopened.papers) assert.equal(paper.lastPage, paper.pageCount);
  report.checks.push('All four duplicate imports rejected by hash; complete snapshot and last-page positions survive offline restart');
  // Recreate the exact pre-fix records while preserving notes, filing and reading positions.
  await close();
  const legacyDb = new DatabaseSync(join(profile, 'library', 'library.sqlite'));
  const legacyIds = [];
  try {
    for (const source of sources.slice(1, 3)) {
      const original = reopened.papers.find(paper => paper.filename === basename(source)); assert.ok(original);
      const legacy = { ...original, bibliographicTitle: source === sources[1] ? 'Northeast Petroleum University' : original.bibliographicTitle,
        titleSource: 'pdf', authors: '', year: null, venue: '', doi: '', metadataStatus: { state: 'error', online: false },
        bibliography: { type: 'unknown', version: 'unknown', authors: [], volume: '', issue: '', pages: '', publisher: '', url: '', source: 'pdf' } };
      legacyDb.prepare('UPDATE papers SET payload=? WHERE id=?').run(JSON.stringify(legacy), original.id); legacyIds.push(original.id);
    }
  } finally { legacyDb.close(); }
  await launch(4);
  for (const id of legacyIds) {
    const expected = reopened.papers.find(paper => paper.id === id);
    await row(id).locator('.paper-select').click(); await page.getByRole('tab', { name: '信息', exact: true }).click(); await button('重试识别').click();
    await expect.poll(async () => {
      const actual = (await snapshot()).papers.find(paper => paper.id === id);
      return ['bibliographicTitle', 'authors', 'year', 'venue', 'doi', 'lastPage', 'collectionId'].every(field => actual[field] === expected[field]);
    }, { timeout: 30000 }).toBe(true);
    const information = page.getByRole('region', { name: '论文信息', exact: true });
    await expect(information).toContainText(expected.bibliographicTitle);
    for (const author of expected.authors.split(/[，,;；]/).map(name => name.trim()).filter(Boolean)) await expect(information).toContainText(author);
    await expect(information).toContainText(String(expected.year));
    if (expected.doi) await expect(information).toContainText(expected.doi);
    await expect.poll(async () => ['ready', 'partial', 'error'].includes((await snapshot()).papers.find(paper => paper.id === id).metadataStatus?.state)).toBe(true);
    assert.equal((await snapshot()).papers.find(paper => paper.id === id).metadataStatus?.state, 'partial');
    await expect(information).toContainText('信息不完整');
    await page.screenshot({ path: join(out, 'repaired-existing-' + id + '.png') }); await button('关闭详情').click();
  }
  assert.deepEqual((await snapshot()).notes, reopened.notes);
  report.checks.push('Existing wrong school-title and incomplete journal records repaired through Retry identification; notes and positions preserved without reimport');
  await page.locator('.export-menu summary').click(); const bibPath = join(out, 'real-topic.bib'); await dialogs([], bibPath); await button('BIBTEX').click();
  await expect.poll(async () => { try { return (await readFile(bibPath, 'utf8')).length; } catch { return 0; } }).toBeGreaterThan(100);
  const bib = await readFile(bibPath, 'utf8'); assert.equal((bib.match(/^@/gm) ?? []).length, 4);
  for (const paper of reopened.papers) assert.ok(bib.includes(paper.doi) || !paper.doi);
  report.checks.push('Actual topic BibTeX export contains all four records and their recognized DOIs');
  await close();

  const db = new DatabaseSync(join(profile, 'library', 'library.sqlite'));
  const syntheticIds = []; const now = new Date().toISOString(); const pdf = syntheticPdf();
  try {
    db.exec('PRAGMA foreign_keys=ON; BEGIN');
    const insert = db.prepare('INSERT INTO papers(id,sha256,collection_id,status,starred,updated_at,payload,deleted_at) VALUES(?,?,NULL,?,0,?,?,NULL)');
    const insertNote = db.prepare('INSERT INTO notes(id,paper_id,payload) VALUES(?,?,?)');
    for (let index = 0; index < 1000; index++) {
      const id = randomUUID(), suffix = String(index).padStart(5, '0'); syntheticIds.push(id);
      const bytes = Buffer.from(pdf + '% synthetic-record-' + suffix + '\n'), sha256 = hash(bytes);
      await writeFile(join(profile, 'library', 'objects', sha256 + '.pdf'), bytes);
      const paper = { id, sha256, title: 'SYN-' + suffix, bibliographicTitle: index < 2 ? 'Synthetic identical title' : 'Synthetic scale record ' + suffix,
        authors: 'Synthetic Author', year: 2025, venue: '', doi: '', tags: ['synthetic'], collectionId: null, starred: false, status: 'unread',
        filename: 'synthetic-' + suffix + '.pdf', addedAt: now, updatedAt: now, pageCount: 1, lastPage: 1, titleSource: 'manual', metadataStatus: { state: 'partial', online: false } };
      insert.run(id, sha256, 'unread', now, JSON.stringify(paper));
      for (let n = 0; n < 2; n++) { const note = { id: randomUUID(), paperId: id, text: 'SYN-NOTE-' + suffix + '-' + n, createdAt: now, updatedAt: now }; insertNote.run(note.id, id, JSON.stringify(note)); }
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; } finally { db.close(); }
  const startup = await launch(1004); report.timings.push({ name: '1004 records / 2004 notes: cold application start to rendered list', ms: Math.round(startup) }); await persist();
  assert.ok(startup < report.budgetsMs.startup, 'Large-library startup exceeded local acceptance budget');
  const query = page.getByLabel('检索文献、笔记和批注', { exact: true });
  for (const term of ['SYN-00999', 'SYN-NOTE-00500-1', 'SYN-00010']) {
    const start = performance.now(); await query.fill(term); await expect(page.locator('.paper-row')).toHaveCount(1);
    const ms = performance.now() - start; report.timings.push({ name: 'Search ' + term, ms: Math.round(ms) });
    assert.ok(ms < report.budgetsMs.search, 'Large-library search exceeded local acceptance budget');
  }
  await query.fill('Synthetic identical title'); await expect(page.locator('.paper-row')).toHaveCount(2);
  for (const id of syntheticIds.slice(0, 2)) {
    const start = performance.now(); await row(id).locator('.paper-select').click(); await expect(page.locator('.detail-shell')).toBeVisible();
    report.timings.push({ name: 'Open same-title record details', ms: Math.round(performance.now() - start) });
    assert.ok(performance.now() - start < report.budgetsMs.details);
    await page.getByRole('tab', { name: '笔记', exact: true }).click();
    const prefix = 'SYN-NOTE-' + String(syntheticIds.indexOf(id)).padStart(5, '0');
    await expect(page.locator('.notes-editor .note-card')).toHaveCount(2); await expect(page.locator('.notes-editor')).toContainText(prefix);
    await button('关闭详情').click();
  }
  report.checks.push('1004 records/2004 notes: measured startup, title/note filtering, and same-title records with distinct notes');
  await query.fill(''); await expect(page.locator('.paper-row')).toHaveCount(1004);
  await page.screenshot({ path: join(out, 'large-library.png') });
  const scaleState = await snapshot(); assert.equal(scaleState.papers.length, 1004); assert.equal(scaleState.notes.length, 2004);
  await close();
  for (const item of originalHashes) {
    assert.equal(hash(await readFile(item.path)), item.sha256);
    assert.equal(hash(await readFile(join(profile, 'library', 'objects', item.sha256 + '.pdf'))), item.sha256);
  }
  report.checks.push('All original PDFs and managed copies retain exact SHA256');
  assert.deepEqual(report.errors, []); report.workflowPassed = true;
  report.passed = report.metadataFindings.length === 0;
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  report.error = String(error.stack ?? error); process.exitCode = 1;
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
} finally {
  await close();
  const resolved = await realpath(root), parent = await realpath(tmpdir()), rel = relative(parent, resolved);
  assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel) && basename(resolved).startsWith('qidu-p1-daily-'));
  await rm(resolved, { recursive: true, force: true }); report.cleanup = true;
  report.finishedAt = new Date().toISOString(); await persist();
  console.log(JSON.stringify({ passed: report.passed, workflowPassed: report.workflowPassed, metadataFindings: report.metadataFindings, checks: report.checks, timings: report.timings, error: report.error, reportPath: join(out, 'acceptance.json') }, null, 2));
}
