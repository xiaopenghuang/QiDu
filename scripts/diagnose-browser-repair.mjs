import { _electron as electron } from '@playwright/test';
import electronPath from 'electron';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = await mkdtemp(join(tmpdir(), 'qidu-browser-diagnosis-'));
await mkdir(join(root, 'library'));
const out = 'reports/browser-repair-live-' + Date.now();
await mkdir(out, { recursive: true });
const env = { ...process.env, QIDU_DATA_DIR: join(root, 'library') };
delete env.ELECTRON_RUN_AS_NODE;
let app;
const report = { startedAt: new Date().toISOString(), stage: 'launch', observations: [], cleanup: false, cleanupErrors: [] };
const save = () => writeFile(out + '/report.json', JSON.stringify(report, null, 2));
async function bounded(work, ms = 10000) {
  let timer;
  try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Diagnostic operation timed out')), ms); })]); }
  finally { clearTimeout(timer); }
}
await save(); console.log(out);
try {
  app = await electron.launch({ executablePath: electronPath, args: ['.', '--user-data-dir=' + join(root, 'chromium')], env, timeout: 20000 });
  const page = await app.firstWindow({ timeout: 20000 });
  await page.waitForFunction(() => !!window.qidu, { timeout: 10000 });
  await app.evaluate(({ app }) => {
    globalThis.audit = [];
    app.on('web-contents-created', (_, wc) => {
      wc.on('will-frame-navigate', e => globalThis.audit.push({ event: 'navigate', url: e.url, main: e.isMainFrame }));
      wc.on('did-fail-load', (_, code, description, url, main) => globalThis.audit.push({ event: 'fail', code, description, url, main }));
      wc.on('will-redirect', (_, url, _inPlace, main) => globalThis.audit.push({ event: 'redirect', url, main }));
    });
  });
  for (const [engine, url] of [['google-scholar', 'https://scholar.google.com/scholar?q=research'], ['cnki', 'https://kns.cnki.net/kns8s/defaultresult/index?kw=research']]) {
    report.stage = engine; await save();
    await bounded(app.evaluate(() => { globalThis.audit = []; }));
    await bounded(page.evaluate(url => window.qidu.embeddedBrowserNavigate(url), url));
    const observation = { engine, proxy: await bounded(app.evaluate(async ({ BrowserWindow }, url) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(v => 'webContents' in v);
      return view.webContents.session.resolveProxy(url);
    }, url)) };
    report.observations.push(observation); await save();
    await new Promise(resolve => setTimeout(resolve, 12000));
    observation.state = await bounded(page.evaluate(() => window.qidu.embeddedBrowserState()));
    observation.events = await bounded(app.evaluate(() => globalThis.audit));
    await save();
    try {
      observation.body = await bounded(app.evaluate(async ({ BrowserWindow }) => {
        const view = BrowserWindow.getAllWindows()[0].contentView.children.find(v => 'webContents' in v);
        return view.webContents.executeJavaScript('document.body?.innerText.slice(0,1800)');
      }), 5000);
    } catch (error) { observation.bodyError = String(error); }
    await save();
    await bounded(page.evaluate(() => window.qidu.embeddedBrowserClose()));
  }
  report.stage = 'observed';
} catch (error) { report.error = String(error.stack || error); process.exitCode = 1; }
finally {
  await save();
  if (app) {
    try { await bounded(app.close(), 10000); }
    catch (error) { report.cleanupErrors.push(String(error)); app.process().kill(); }
  }
  try { await rm(root, { recursive: true, force: true, maxRetries: 3 }); report.cleanup = true; }
  catch (error) { report.cleanupErrors.push(String(error)); }
  await save(); console.log(JSON.stringify({ out, ...report }, null, 2));
}
