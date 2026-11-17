import { _electron as electron, expect } from '@playwright/test';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';

const live = process.argv.includes('--live');
const query = '压裂砂堵风险预警';
const root = await mkdtemp(join(tmpdir(), 'qidu-discovery-ui-'));
const out = resolve('reports', 'discovery-ui-' + Date.now()); await mkdir(out, { recursive: true });
const profile = join(root, 'profile'); await mkdir(profile);
const env = { ...process.env, QIDU_DATA_DIR: profile }; delete env.ELECTRON_RUN_AS_NODE;
const report = { mode: live ? 'real-network' : 'deterministic-provider-fixtures', checks: [], errors: [], cleanup: false };
const save = () => writeFile(join(out, 'acceptance.json'), JSON.stringify(report, null, 2));
let app, page;
const bootstrap = join(root, 'bootstrap.cjs');
function mocks() {
  globalThis.fetch = async input => {
    if (new URL(input).hostname === 'api.openalex.org') return new Response(JSON.stringify({ meta: { count: 539 }, results: [
      { id: 'https://openalex.org/W123', doi: 'https://doi.org/10.1000/discovery', title: 'Hydraulic fracture simulation', publication_year: 2025, type: 'article', authorships: [{ author: { display_name: 'Fixture Author' } }], primary_location: { version: 'publishedVersion', source: { display_name: 'Fixture Journal' } }, biblio: {}, abstract_inverted_index: { '压裂过程中砂堵的风险识别与预警。': [0] } },
      { id: 'https://openalex.org/W124', doi: 'https://doi.org/10.1000/noise', title: '房地产风险预警研究', publication_year: 2025, type: 'article', authorships: [], primary_location: {}, biblio: {} },
    ] }), { headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ status: 'ok', message: { 'total-results': 58874, items: [{ DOI: '10.1000/irrelevant', title: ['房地产财务风险预警浅析'], type: 'journal-article' }] } }), { headers: { 'content-type': 'application/json' } });
  };
}
await writeFile(bootstrap, (live ? '' : '(' + mocks.toString() + ')();\n') + 'if (process.env.QIDU_DISCOVERY_OFFLINE === "1") globalThis.fetch = async () => { throw new Error("Offline acceptance"); };\nrequire(' + JSON.stringify(resolve('dist/main/index.cjs')) + ');\n');
async function launch(offline = false) {
  app = await electron.launch({ executablePath: electronPath, args: [bootstrap, '--user-data-dir=' + join(root, 'chromium')], cwd: resolve('.'), env: { ...env, QIDU_DISCOVERY_OFFLINE: offline ? '1' : '0' }, timeout: 20000 });
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on('pageerror', error => report.errors.push(error.message));
  await page.getByRole('button', { name: '学术搜索', exact: true }).click();
  await page.getByRole('tab', { name: '文献检索', exact: true }).click();
}
async function close() {
  if (!app) return;
  const instance = app; app = null; let timer;
  try { await Promise.race([instance.close(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Close timeout')), 10000); })]); }
  catch (error) { instance.process().kill(); throw error; } finally { clearTimeout(timer); }
}
try {
  await launch(); const panel = page.locator('#academic-panel-search');
  await expect(panel.getByLabel('检索来源', { exact: true })).toHaveValue('openalex');
  await panel.getByLabel('检索方式', { exact: true }).selectOption('keyword');
  await panel.getByLabel('检索关键词', { exact: true }).fill(query);
  await expect(panel.locator('.academic-keyword-preview')).toHaveText('匹配词：压裂 · 砂堵 · 风险 · 预警');
  await panel.getByRole('button', { name: '检索文献', exact: true }).click();
  await expect(panel.locator('.academic-results-heading')).toContainText('全部关键词匹配', { timeout: 20000 });
  const cards = panel.getByRole('article'); assert.ok(await cards.count() > 0, 'Expected at least one evidence-matched result');
  await expect(cards.first().locator('.academic-source-badge')).toHaveText('OpenAlex');
  await expect(cards.first().locator('.academic-match-evidence')).toContainText('摘要匹配');
  const titles = await cards.getByRole('heading').allTextContents(); assert.ok(titles.every(title => !/房地产|心肌梗死/.test(title)));
  const initial = await page.evaluate(async query => window.qidu.searchAcademic({ query, source: 'openalex', mode: 'keyword' }), query);
  report.checks.push({ name: 'OpenAlex matching and provenance', page: initial }); await save();
  await cards.first().getByRole('button', { name: '保存书目', exact: true }).click();
  await expect(cards.first().getByRole('button', { name: '已保存', exact: true })).toBeDisabled();
  const saved = await page.evaluate(() => window.qidu.savedReferences()); assert.equal(saved.length, 1); assert.equal(saved[0].result.source, 'openalex');
  for (const width of [800, 1280]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 850), width);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    const geometry = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth })); assert.ok(geometry.scrollWidth <= geometry.width);
    await page.screenshot({ path: join(out, 'openalex-' + width + '.png') });
  }
  await panel.getByLabel('检索来源', { exact: true }).selectOption('crossref');
  await panel.getByRole('button', { name: '检索文献', exact: true }).click();
  await expect(panel.locator('.academic-results-heading')).toContainText('0 条全部关键词匹配', { timeout: 20000 });
  await expect(cards).toHaveCount(0); await expect(panel.getByRole('navigation', { name: '检索结果分页' })).toHaveCount(0);
  await page.screenshot({ path: join(out, 'crossref-filtered.png') });
  report.checks.push({ name: 'Crossref unrelated candidates excluded', text: await panel.innerText() }); await save();
  await close(); await launch(true); await page.getByRole('tab', { name: /^已保存书目/ }).click();
  const stored = await page.evaluate(() => window.qidu.savedReferences()); assert.deepEqual(stored, saved);
  await expect(page.locator('#academic-panel-saved').getByRole('article').locator('.academic-source-badge')).toHaveText('OpenAlex');
  await page.screenshot({ path: join(out, 'saved-after-restart.png') });
  report.checks.push({ name: 'OpenAlex offline snapshot retained across restart', source: stored[0].result.source });
  assert.deepEqual(report.errors, []); report.passed = true;
} catch (cause) { report.passed = false; report.error = String(cause.stack ?? cause); process.exitCode = 1; if (page && app) await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {}); }
finally {
  await close();
  const rel = relative(resolve(tmpdir()), resolve(root)); if (!rel || rel.startsWith('..') || isAbsolute(rel) || !rel.startsWith('qidu-discovery-ui-')) throw new Error('Unexpected cleanup path');
  await rm(root, { recursive: true, force: true, maxRetries: 3 }); report.cleanup = true; await save();
  console.log(JSON.stringify({ out, passed: report.passed, error: report.error, checks: report.checks.map(check => check.name) }));
}
