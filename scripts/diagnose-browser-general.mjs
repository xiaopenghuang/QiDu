import { _electron as electron, expect } from '@playwright/test';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';

// Real production browser in an isolated profile; no proxy override or website mocks.
const root = await mkdtemp(join(tmpdir(), 'qidu-general-browser-'));
const output = resolve('reports', 'general-browser-' + Date.now());
await mkdir(output, { recursive: true });
const env = { ...process.env, QIDU_DATA_DIR: join(root, 'profile') }; delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const report = { observations: [], persistence: null, cleanup: false };
const save = () => writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
async function bounded(promise, ms = 10000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Observation timed out')), ms); })]); }
  finally { clearTimeout(timer); }
}
async function launch() {
  app = await electron.launch({ executablePath: electronPath, args: ['.', '--user-data-dir=' + join(root, 'chromium')], env, timeout: 20000 });
  page = await app.firstWindow(); page.setDefaultTimeout(10000);
  await page.getByRole('button', { name: '学术搜索', exact: true }).click();
  await expect(page.getByRole('tab', { name: '网页搜索', exact: true })).toHaveAttribute('aria-selected', 'true');
}
async function close() {
  if (!app) return;
  const closing = app; app = null;
  try { await bounded(closing.close()); } catch { closing.process().kill(); }
}
async function observe(label, url) {
  const observation = { label, requestedUrl: url }; report.observations.push(observation); await save();
  await page.getByRole('textbox', { name: '网页地址', exact: true }).fill(url);
  await page.getByRole('button', { name: '前往', exact: true }).click();
  try {
    await expect.poll(() => page.evaluate(async () => {
      const state = await window.qidu.embeddedBrowserState();
      return !!state.url && !state.loading;
    }), { timeout: 15000 }).toBe(true);
  } catch { observation.waitTimedOut = true; }
  observation.state = await page.evaluate(() => window.qidu.embeddedBrowserState());
  try {
    observation.content = await bounded(app.evaluate(async ({ BrowserWindow }, url) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(v => 'webContents' in v);
      return { proxy: await view.webContents.session.resolveProxy(url), body: await view.webContents.executeJavaScript('document.body?.innerText.slice(0, 1600) ?? ""'), storagePath: view.webContents.session.storagePath };
    }, url));
    const bytes = await bounded(app.evaluate(async ({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(v => 'webContents' in v);
      return (await view.webContents.capturePage()).toPNG().toString('base64');
    }));
    await writeFile(join(output, label + '-page.png'), Buffer.from(bytes, 'base64'));
    await page.screenshot({ path: join(output, label + '-shell.png'), timeout: 5000 });
  } catch (error) { observation.captureError = String(error); }
  observation.outcome = observation.state.error ? 'network-error' : /captcha|安全验证|异常流量|unusual traffic|verify you are human/i.test(observation.content?.body ?? '') ? 'website-verification' : observation.content?.body ? 'content-visible' : 'no-content-observed';
  await save(); console.log(label + ': ' + observation.outcome);
  await app.evaluate(({ BrowserWindow }) => { for (const view of BrowserWindow.getAllWindows()[0].contentView.children) if ('webContents' in view) view.webContents.stop(); });
}
try {
  await launch();
  // Set a synthetic cookie only in the isolated browser profile, then fully restart.
  await app.evaluate(async ({ session }) => {
    const browsing = session.fromPartition('persist:qidu-academic-browser');
    await browsing.cookies.set({ url: 'https://browser-fixture.example/', name: 'restart-check', value: 'retained', expirationDate: Date.now() / 1000 + 3600, secure: true, httpOnly: true });
    await browsing.cookies.flushStore();
  });
  await close(); await launch();
  report.persistence = await app.evaluate(async ({ session }) => {
    const browsing = session.fromPartition('persist:qidu-academic-browser');
    const cookies = await browsing.cookies.get({ url: 'https://browser-fixture.example/' });
    return { restored: cookies.some(cookie => cookie.name === 'restart-check' && cookie.value === 'retained'), storagePath: browsing.storagePath };
  });
  assert.equal(report.persistence.restored, true); await save();
  await observe('doi', 'https://doi.org/10.48550/arXiv.1706.03762');
  await observe('publisher', 'https://www.nature.com/articles/nature14539');
  await observe('scholar', 'https://scholar.google.com/scholar?q=research');
  await observe('cnki', 'https://kns.cnki.net/kns8s/defaultresult/index?kw=research');
} catch (error) { report.error = String(error.stack ?? error); process.exitCode = 1; }
finally {
  await close();
  // Only the mkdtemp profile belonging to this diagnostic may be removed.
  const rel = relative(resolve(tmpdir()), resolve(root));
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || !rel.startsWith('qidu-general-browser-')) throw new Error('Unexpected diagnostic cleanup path');
  await rm(root, { recursive: true, force: true, maxRetries: 3 }); report.cleanup = true;
  await save(); console.log(output);
}
