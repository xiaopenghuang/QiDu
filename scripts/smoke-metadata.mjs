import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect } from '@playwright/test';
import electronPath from 'electron';

// Preserve the historic entry point. The shared automatic acceptance covers the
// real English 10-page PDF, exact identity/PMLR, immutable source, persistence,
// all three exports, and pending rename/read. It closes its app before returning.
await import('./smoke-automatic-metadata.mjs');

// Additional legacy regression coverage stays here instead of being discarded:
// no-text filename privacy, cosmetic personal names, and 429 versus no match.
// These synthetic private names ALWAYS use a stub, even with --live above.
const root = await mkdtemp(join(tmpdir(), 'qidu-metadata-privacy-'));
const dataDir = join(root, 'user-data');
const env = { ...process.env, QIDU_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
const checks = []; const errors = []; let app; let page;
const snapshot = () => page.evaluate(() => window.qidu.snapshot());
const calls = () => app.evaluate(() => globalThis.__metadataPrivacyCalls);
const current = async filename => (await snapshot()).papers.find(paper => paper.filename === filename);
const click = name => page.getByRole('button', { name, exact: true }).click();
async function importFile(path) {
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
  await click('导入 PDF');
}
async function openPaper(name) {
  await page.locator('.paper-row').filter({ hasText: name }).click();
  await page.getByRole('tab', { name: '信息', exact: true }).click();
}
function blankPdf(title = 'Private Project Label') {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>', '<< /Length 3 >>\nstream\nq Q\nendstream', '<< /Title (' + title + ') >>'];
  let pdf = '%PDF-1.7\n'; const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n'; });
  const xref = Buffer.byteLength(pdf); pdf += 'xref\n0 6\n0000000000 65535 f \n';
  offsets.slice(1).forEach(offset => { pdf += String(offset).padStart(10, '0') + ' 00000 n \n'; });
  return Buffer.from(pdf + 'trailer\n<< /Size 6 /Root 1 0 R /Info 5 0 R >>\nstartxref\n' + xref + '\n%%EOF');
}
try {
  app = await _electron.launch({ executablePath: electronPath, args: ['.'], cwd: resolve('.'), env, timeout: 60000 });
  await app.evaluate(() => {
    globalThis.__metadataPrivacyCalls = []; globalThis.__metadataPrivacyMode = 'rate-limit';
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input)); globalThis.__metadataPrivacyCalls.push({ url: url.href, redirect: init?.redirect, credentials: init?.credentials });
      if (url.origin !== 'https://api.openalex.org' || url.searchParams.get('search.title') !== 'Confirmed New Scientific Paper') throw new Error('Unexpected private-name network query: ' + url.href);
      if (globalThis.__metadataPrivacyMode === 'rate-limit') return new Response('{}', { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '60' } });
      const unrelated = { id: 'https://openalex.org/W1', title: 'A completely unrelated review', publication_year: 2024, type: 'article', authorships: [] };
      return new Response(JSON.stringify({ meta: { count: 1 }, results: [unrelated] }), { headers: { 'content-type': 'application/json' } });
    };
  });
  page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
  const blankPath = join(root, 'Private Project Label.pdf'); const blankBytes = blankPdf(); await writeFile(blankPath, blankBytes);
  await importFile(blankPath); await expect(page.locator('.paper-row')).toHaveCount(1);
  await expect.poll(async () => (await current('Private Project Label.pdf'))?.metadataStatus?.state, { timeout: 30000 }).toBe('partial');
  // PDF provenance also records extraction of page count; it does not make an empty formal title queryable.
  let placeholder = await current('Private Project Label.pdf'); assert.equal(placeholder.title, 'Private Project Label'); assert.equal(placeholder.bibliographicTitle, ''); assert.equal(placeholder.titleSource, 'pdf'); assert.equal(placeholder.pageCount, 1); assert.deepEqual(await calls(), []);
  await openPaper('Private Project Label'); await expect(page.getByRole('region', { name: '论文信息', exact: true })).toContainText('未识别');
  await click('重试识别');
  await expect.poll(async () => (await current('Private Project Label.pdf'))?.metadataStatus?.state).toBe('partial');
  placeholder = await current('Private Project Label.pdf'); assert.equal(placeholder.title, 'Private Project Label'); assert.equal(placeholder.bibliographicTitle, ''); assert.equal(placeholder.pageCount, 1); assert.deepEqual(await calls(), []);
  checks.push('no-text filename-shaped PDF Info title never becomes an automatic query');

  // Reproduce a pre-provenance row only in this test-created database, never user data.
  const fixtureDb = new DatabaseSync(join(dataDir, 'library', 'library.sqlite'));
  fixtureDb.prepare("UPDATE papers SET payload=json_remove(payload, '$.titleSource', '$.bibliographicTitle') WHERE id=?").run(placeholder.id); fixtureDb.close();
  await page.reload(); await openPaper('Private Project Label');
  await page.getByLabel('名称', { exact: true }).fill('Private Project Label!'); await page.getByLabel('名称', { exact: true }).press('Enter');
  await expect.poll(async () => (await current('Private Project Label.pdf'))?.title).toBe('Private Project Label!');
  placeholder = await current('Private Project Label.pdf'); assert.equal(placeholder.title, 'Private Project Label!'); assert.equal(placeholder.bibliographicTitle, ''); assert.equal(placeholder.pageCount, 1); assert.notEqual(placeholder.titleSource, 'manual');
  await click('重试识别'); await expect.poll(async () => (await current('Private Project Label.pdf'))?.metadataStatus?.state).toBe('partial');
  placeholder = await current('Private Project Label.pdf'); assert.equal(placeholder.title, 'Private Project Label!'); assert.equal(placeholder.bibliographicTitle, ''); assert.equal(placeholder.pageCount, 1); assert.deepEqual(await calls(), []); await click('关闭详情');
  checks.push('legacy missing provenance and cosmetic autosaved name remain private placeholders');

  const formalTitle = 'Confirmed New Scientific Paper'; const unmatchedPath = join(root, 'unmatched-bibliography.pdf'); const unmatchedBytes = blankPdf(formalTitle); await writeFile(unmatchedPath, unmatchedBytes);
  await importFile(unmatchedPath); await expect(page.locator('.paper-row')).toHaveCount(2);
  await expect.poll(async () => (await current('unmatched-bibliography.pdf'))?.metadataStatus?.state, { timeout: 30000 }).toBe('error');
  await openPaper('unmatched-bibliography'); const info = page.getByRole('region', { name: '论文信息', exact: true });
  await expect(info).toContainText('HTTP 429'); await expect(info).toContainText(formalTitle); await expect(page.getByLabel('名称', { exact: true })).toBeEnabled(); await expect(page.getByRole('button', { name: '打开文献', exact: true })).toBeEnabled();
  assert.equal((await current('unmatched-bibliography.pdf')).bibliographicTitle, formalTitle);
  await app.evaluate(() => { globalThis.__metadataPrivacyMode = 'no-match'; }); await click('重试识别');
  await expect.poll(async () => (await current('unmatched-bibliography.pdf'))?.metadataStatus?.state, { timeout: 30000 }).toBe('partial');
  await expect(info).not.toContainText('HTTP 429'); await expect(info).not.toContainText('A completely unrelated review'); await expect(info).toContainText(formalTitle);
  await expect(page.getByRole('button', { name: /采用/ })).toHaveCount(0);
  const unmatched = await current('unmatched-bibliography.pdf'); assert.equal(unmatched.bibliographicTitle, formalTitle); assert.equal(unmatched.titleSource, 'pdf'); assert.equal(unmatched.title, 'unmatched-bibliography');
  const network = await calls(); assert.ok(network.length >= 2); assert.ok(network.every(call => new URL(call.url).searchParams.get('search.title') === formalTitle && call.redirect === 'error' && call.credentials === 'omit'));
  checks.push('429 errors differ from unmatched identities while local information and editor usability remain intact');
  for (const [path, bytes] of [[blankPath, blankBytes], [unmatchedPath, unmatchedBytes]]) assert.equal(createHash('sha256').update(await readFile(path)).digest('hex'), createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(errors, []);
  const result = { passed: true, checks, errors, isolatedDataDir: dataDir, actualUserDatabaseAccessed: false, sourceUnchanged: true, network };
  await writeFile(resolve('reports/metadata-privacy.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2));
} catch (error) {
  await page?.screenshot({ path: resolve('reports/metadata-privacy-failure.png') }).catch(() => undefined);
  await writeFile(resolve('reports/metadata-privacy.json'), JSON.stringify({ passed: false, checks, errors, error: String(error) }, null, 2)); throw error;
} finally {
  if (app) { await page?.evaluate(() => { window.confirm = () => true; }).catch(() => undefined); await app.close(); }
}
