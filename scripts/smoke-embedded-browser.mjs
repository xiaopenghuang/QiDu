import { _electron as electron, expect } from '@playwright/test';
import electronPath from 'electron';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Requires lead buildready plus the exclusive native Electron slot.
// node scripts/smoke-embedded-browser.mjs --buildready [--live-network]
const flags = new Set(process.argv.slice(2));
if (!flags.has('--buildready')) {
  console.log('Prepared only: no Electron launched. Wait for lead buildready and exclusive slot.');
  process.exit(0);
}
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const reportDir = join(cwd, 'reports', 'embedded-browser-' + runId);
await mkdir(reportDir, { recursive: true });
const reportPath = join(reportDir, 'acceptance.json');
const report = {
  schemaVersion: 1, runId, startedAt: new Date().toISOString(), status: 'running', passed: false,
  methodology: {
    mode: 'local-https-simulation',
    screenshotNote: 'Playwright shell screenshots exclude the native child surface; matching -native.png files capture WebContentsView pixels separately. Bounds evidence verifies their placement.',
    statement: 'Five-source HTTPS pages/PDF bytes are LOCAL SIMULATIONS using session.protocol.handle, not real website access evidence.',
    native: 'Production WebContentsView, preload/IPC, navigation policy, real DownloadItem lifecycle, PDF validation and explicit import.',
    alterations: ['Isolated QIDU_DATA_DIR and Chromium user-data-dir', 'HTTPS mock responses on remote session', 'Read-only native lifecycle observers'],
  },
  checks: [], sourceRequests: [], nativeEvents: [], pageErrors: [], screenshots: [], liveNetwork: [], cleanup: {},
};
let app; let page; let isolatedRoot; let mainId;
const planned = ['launch-isolated', 'five-source-requests', 'google-verification-routing', 'cnki-https-upgrade', 'native-view-security', 'publisher-doi-navigation', 'navigation-back-forward-reload', 'popup-routing', 'popup-download-referrer', 'blocked-navigation', 'view-bounds-and-hide', 'native-pdf-download-explicit-import', 'duplicate-pdf-import', 'non-pdf-rejected', 'draft-retained', 'close-reopen'];
const errorDetails = error => ({ name: error?.name ?? 'Error', message: String(error?.message ?? error), stack: error?.stack });
async function persist() { await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n'); }
async function check(name, work) {
  const entry = { name, status: 'running', startedAt: new Date().toISOString() }; report.checks.push(entry); await persist();
  try { entry.evidence = await work(); entry.status = 'passed'; }
  catch (error) { entry.status = 'failed'; entry.error = errorDetails(error); throw error; }
  finally { entry.finishedAt = new Date().toISOString(); await persist(); }
}
function fixturePdf() {
  const text = 'BT /F1 16 Tf 48 740 Td (Embedded browser native download fixture) Tj 0 -30 Td (Original generated PDF for Qidu acceptance.) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length ' + Buffer.byteLength(text) + ' >>\nstream\n' + text + '\nendstream', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.7\n'; const offsets = [0];
  for (let i = 0; i < objects.length; i++) { offsets.push(Buffer.byteLength(pdf)); pdf += (i + 1) + ' 0 obj\n' + objects[i] + '\nendobj\n'; }
  const xref = Buffer.byteLength(pdf); pdf += 'xref\n0 6\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  return pdf + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
}
const browserState = () => page.evaluate(() => window.qidu.embeddedBrowserState());
const library = () => page.evaluate(() => window.qidu.snapshot());
const panel = () => page.locator('#academic-web-panel');
const button = name => panel().getByRole('button', { name, exact: true });
const address = () => panel().getByRole('textbox', { name: '网页地址', exact: true });
async function openBrowser() {
  await page.getByRole('button', { name: '学术搜索', exact: true }).click();
  await page.getByRole('tab', { name: '网页搜索', exact: true }).click(); await expect(panel()).toBeVisible();
}
async function waitUrl(url) { await expect.poll(async () => { const s = await browserState(); return s.url === url && !s.loading; }, { timeout: 20000 }).toBe(true); }
async function navigate(url) { await address().fill(url); await button('前往').click(); await waitUrl(url); }
async function nativeView() {
  return app.evaluate(({ BrowserWindow }, id) => {
    const owner = BrowserWindow.getAllWindows().find(win => win.webContents.id === id);
    return { windowCount: BrowserWindow.getAllWindows().length, contentSize: owner.getContentSize(), zoom: owner.webContents.getZoomFactor(),
      views: owner.contentView.children.filter(view => 'webContents' in view && view.webContents.id !== id).map(view => ({ id: view.webContents.id, kind: view.constructor.name, visible: view.getVisible(), bounds: view.getBounds(), url: view.webContents.getURL() })) };
  }, mainId);
}
async function remoteEval(source) {
  return app.evaluate(({ BrowserWindow }, { id, source }) => {
    const owner = BrowserWindow.getAllWindows().find(win => win.webContents.id === id);
    const view = owner.contentView.children.find(view => 'webContents' in view && view.webContents.id !== id);
    if (!view) throw new Error('Native WebContentsView missing'); return view.webContents.executeJavaScript(source, true);
  }, { id: mainId, source });
}
async function nativeVisible(value) { await expect.poll(async () => (await nativeView()).views.some(view => view.visible)).toBe(value); }
async function boundsEvidence() {
  await nativeVisible(true); let evidence;
  await expect.poll(async () => {
    const dom = await panel().locator('[data-browser-viewport=true]').evaluate(el => { const r = el.getBoundingClientRect(); const x = Math.max(0, Math.ceil(r.left)); const y = Math.max(0, Math.ceil(r.top)); return { x, y, width: Math.max(0, Math.floor(Math.min(innerWidth, r.right)) - x), height: Math.max(0, Math.floor(Math.min(innerHeight, r.bottom)) - y) }; });
    const native = await nativeView(); evidence = { dom, native }; const view = native.views[0];
    return !!view && view.visible && Object.entries(dom).every(([key, value]) => Math.abs(view.bounds[key] - Math.round(value * native.zoom)) <= 2);
  }).toBe(true); return evidence;
}
async function screenshot(name) {
  const path = join(reportDir, name + '.png'); await page.screenshot({ path }); report.screenshots.push(path);
  const data = await app.evaluate(({ BrowserWindow }, id) => { const owner = BrowserWindow.getAllWindows().find(win => win.webContents.id === id); const view = owner?.contentView.children.find(view => 'webContents' in view && view.webContents.id !== id); return view?.webContents.capturePage().then(image => image.toPNG().toString('base64')) ?? null; }, mainId);
  if (data) { const path = join(reportDir, name + '-native.png'); await writeFile(path, Buffer.from(data, 'base64')); report.screenshots.push(path); }
}
async function collectNative() {
  const data = await app.evaluate(() => ({ requests: globalThis.__embeddedSmoke?.requests ?? [], events: globalThis.__embeddedSmoke?.events ?? [], paths: globalThis.__embeddedSmoke?.paths ?? [] }));
  report.sourceRequests = data.requests; report.nativeEvents = data.events; report.downloadTemporaryPaths = data.paths;
}
await persist();
try {
  await check('launch-isolated', async () => {
    isolatedRoot = await mkdtemp(join(tmpdir(), 'qidu-embedded-browser-'));
    const dataDir = join(isolatedRoot, 'library'); const userData = join(isolatedRoot, 'chromium'); await mkdir(dataDir); await mkdir(userData);
    report.isolation = { root: isolatedRoot, dataDir, chromiumUserData: userData };
    const env = { ...process.env, QIDU_DATA_DIR: dataDir }; delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ executablePath: electronPath, args: ['.', '--user-data-dir=' + userData], cwd, env, timeout: 60000 });
    page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on('pageerror', error => report.pageErrors.push(error.message));
    await expect.poll(() => page.evaluate(() => typeof window.qidu?.embeddedBrowserOpen)).toBe('function');
    mainId = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.id);
    await app.evaluate(({ app }, { mainId, pdf }) => {
      const audit = globalThis.__embeddedSmoke = { requests: [], events: [], paths: [], sessions: [], contents: [] };
      const allowed = new Set(['www.google.com', 'www.recaptcha.net', 'scholar.google.com', 'www.semanticscholar.org', 'pubmed.ncbi.nlm.nih.gov', 'arxiv.org', 'kns.cnki.net', 'doi.org', 'publisher.example.org', 'login.library.example.edu']);
      app.on('web-contents-created', (_event, wc) => {
        if (wc.id === mainId) return;
        audit.contents.push(wc);
        wc.on('did-fail-load', (_event, code, description, url, mainFrame) => audit.events.push({ event: 'did-fail-load', code, description, url, mainFrame }));
        if (audit.sessions.includes(wc.session)) return;
        audit.sessions.push(wc.session);
        wc.session.protocol.handle('https', request => {
          const url = new URL(request.url); audit.requests.push({ url: url.href, method: request.method, mode: 'local-simulation' });
          if (!allowed.has(url.hostname)) return new Response('Blocked by deterministic harness', { status: 403 });
          const headers = { 'cache-control': 'no-store' };
          if (url.hostname === 'doi.org') return new Response(null, { status: 302, headers: { ...headers, location: 'https://publisher.example.org/article' } });
          if (url.hostname === 'publisher.example.org' && url.pathname === '/article') return new Response('<html><head><title>Publisher article</title></head><body><h1>Publisher article</h1><iframe src="https://login.library.example.edu/widget"></iframe><a id="publisher-pdf" href="/fixture.pdf">Read PDF</a></body></html>', { headers: { ...headers, 'content-type': 'text/html' } });
          if (url.hostname === 'kns.cnki.net' && url.pathname === '/legacy-redirect') return new Response(null, { status: 302, headers: { ...headers, location: 'http://kns.cnki.net/legacy-destination?from=redirect' } });
          if (url.hostname === 'kns.cnki.net' && url.pathname === '/download-source') return new Response('<a id="source-pdf" href="/source-required.pdf" target="_blank">PDF in new tab</a><a id="private-popup" href="/private-popup" target="_blank" rel="noreferrer">Private popup</a>', { headers: { ...headers, 'content-type': 'text/html' } });
          if (url.hostname === 'kns.cnki.net' && url.pathname === '/source-required.pdf') {
            // Electron exposes navigation's referrer on Request, not in its Headers collection.
            audit.requests.at(-1).referrer = request.referrer;
            if (request.referrer !== 'https://kns.cnki.net/download-source') return new Response(null, { status: 302, headers: { ...headers, location: '/source-rejected' } });
            return new Response(pdf, { headers: { ...headers, 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="popup-source-fixture.pdf"' } });
          }
          if (url.hostname === 'kns.cnki.net' && url.pathname === '/private-popup') audit.privatePopupReferrer = request.referrer;
          if (url.hostname === 'scholar.google.com' && url.pathname === '/verification-fixture') return new Response(null, { status: 302, headers: { ...headers, location: 'https://www.google.com/sorry/index?continue=https%3A%2F%2Fscholar.google.com%2Fscholar' } });
          if (url.hostname === 'www.google.com' && url.pathname === '/sorry/index') return new Response('<html><body>Local verification fixture<iframe src="https://www.google.com/recaptcha/api2/anchor?k=fixture"></iframe><iframe src="https://www.recaptcha.net/recaptcha/api2/bframe?k=fixture"></iframe><a id="return" href="https://scholar.google.com/scholar?q=verified-fixture">Return</a></body></html>', { headers: { ...headers, 'content-type': 'text/html' } });
          if (url.pathname === '/fixture.pdf' || url.pathname === '/duplicate.pdf') return new Response(pdf, { headers: { ...headers, 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="' + (url.pathname === '/fixture.pdf' ? 'native-fixture.pdf' : 'native-duplicate.pdf') + '"' } });
          if (url.pathname === '/fake.pdf') return new Response('<html>Not a PDF</html>', { headers: { ...headers, 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="fake.pdf"' } });
          if (url.pathname === '/not-pdf.txt') return new Response('Non PDF attachment', { headers: { ...headers, 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="not-pdf.txt"' } });
          const html = '<!doctype html><html><head><meta charset="utf-8"><title>Local simulation ' + url.hostname + url.pathname + '</title></head><body><h1>Local HTTPS fixture, not the real website</h1><a id="next" href="/second">Second page</a><a id="popup" href="https://arxiv.org/popup" target="_blank">Popup</a><a id="pdf" href="/fixture.pdf">PDF attachment</a><a id="duplicate" href="/duplicate.pdf">Duplicate PDF</a><a id="fake" href="/fake.pdf">Disguised non-PDF</a><a id="text" href="/not-pdf.txt">Text attachment</a><a id="blocked" href="file:///C:/Windows/win.ini">Blocked file</a></body></html>';
          return new Response(html, { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
        });
        wc.session.prependListener('will-download', (_event, item, source) => {
          const key = { url: item.getURL(), filename: item.getFilename(), mime: item.getMimeType(), sourceId: source?.id }; audit.events.push({ event: 'will-download', ...key });
          item.on('updated', (_event, state) => audit.events.push({ event: 'updated', ...key, state, receivedBytes: item.getReceivedBytes() }));
          item.once('done', (_event, state) => { const path = item.getSavePath(); if (path) audit.paths.push(path); audit.events.push({ event: 'done', ...key, state, receivedBytes: item.getReceivedBytes(), totalBytes: item.getTotalBytes() }); });
        });
      });
    }, { mainId, pdf: fixturePdf() });
    await openBrowser(); return { mainWebContentsId: mainId, isolatedRoot };
  });
  await check('five-source-requests', async () => {
    const sources = [['google-scholar', 'scholar.google.com', '/scholar', 'q'], ['semantic-scholar', 'www.semanticscholar.org', '/search', 'q'], ['pubmed', 'pubmed.ncbi.nlm.nih.gov', '/', 'term'], ['arxiv', 'arxiv.org', '/search/', 'query'], ['cnki', 'kns.cnki.net', '/kns8s/defaultresult/index', 'kw']];
    const evidence = [];
    for (const [engine, host, path, param] of sources) {
      const query = 'Qidu native 验收 ' + engine;
      await panel().getByRole('combobox', { name: '搜索来源', exact: true }).selectOption(engine); await panel().getByRole('searchbox', { name: '学术检索词', exact: true }).fill(query); await button('搜索').click();
      const url = new URL('https://' + host + path); url.searchParams.set(param, query); if (engine === 'arxiv') url.searchParams.set('searchtype', 'all');
      await waitUrl(url.href); await expect.poll(() => app.evaluate(({}, expected) => globalThis.__embeddedSmoke.requests.some(item => item.url === expected), url.href)).toBe(true);
      await expect(panel().getByRole('searchbox', { name: '学术检索词', exact: true })).toHaveValue(query);
      const state = await browserState(); assert.equal(state.engine, engine); assert.equal(state.error, null); evidence.push({ engine, url: state.url, title: state.title });
    } return evidence;
  });
  await check('google-verification-routing', async () => {
    await address().fill('https://scholar.google.com/verification-fixture'); await button('前往').click();
    await waitUrl('https://www.google.com/sorry/index?continue=https%3A%2F%2Fscholar.google.com%2Fscholar');
    const state = await browserState(); assert.equal(state.error, null); assert.equal(state.engine, 'google-scholar');
    const frames = await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows().find(w => w.webContents.id === id).contentView.children.find(v => 'webContents' in v && v.webContents.id !== id).webContents.mainFrame.framesInSubtree.map(f => f.url), mainId);
    assert.ok(frames.includes('https://www.google.com/recaptcha/api2/anchor?k=fixture'));
    assert.ok(frames.includes('https://www.recaptcha.net/recaptcha/api2/bframe?k=fixture'));
    await remoteEval('document.querySelector("#return").click(); true'); await waitUrl('https://scholar.google.com/scholar?q=verified-fixture');
    return { state, frames, returnState: await browserState() };
  });
  await check('cnki-https-upgrade', async () => {
    await navigate('https://kns.cnki.net/start');
    await remoteEval('location.href = "http://kns.cnki.net/legacy-destination?from=link"; true');
    await waitUrl('https://kns.cnki.net/legacy-destination?from=link');
    assert.equal((await browserState()).error, null);
    await address().fill('https://kns.cnki.net/legacy-redirect'); await button('前往').click();
    await waitUrl('https://kns.cnki.net/legacy-destination?from=redirect');
    assert.equal((await browserState()).error, null);
    return { state: await browserState(), scope: 'Exact CNKI HTTP links and redirects upgrade to HTTPS' };
  });
  await check('native-view-security', async () => {
    const native = await nativeView(); assert.equal(native.views.length, 1); assert.equal(native.views[0].kind, 'WebContentsView');
    const remote = await remoteEval('({ qidu: typeof window.qidu, require: typeof window.require, process: typeof window.process, module: typeof window.module })');
    assert.deepEqual(remote, { qidu: 'undefined', require: 'undefined', process: 'undefined', module: 'undefined' });
    const prefs = await app.evaluate(({ webContents }, id) => { const p = webContents.fromId(id).getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, preload: p.preload ?? null, webSecurity: p.webSecurity }; }, native.views[0].id);
    assert.equal(prefs.sandbox, true); assert.equal(prefs.contextIsolation, true); assert.equal(prefs.nodeIntegration, false); assert.ok(!prefs.preload); assert.equal(prefs.webSecurity, true); return { native, remote, prefs };
  });
  await check('publisher-doi-navigation', async () => {
    await address().fill('https://doi.org/10.1234/native-fixture'); await button('前往').click();
    await waitUrl('https://publisher.example.org/article');
    const state = await browserState(); assert.equal(state.error, null); assert.equal(state.engine, null);
    await expect.poll(() => remoteEval('Array.from(document.querySelectorAll("iframe")).map(frame => frame.src)')).toEqual(['https://login.library.example.edu/widget']);
    const frames = await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows().find(w => w.webContents.id === id).contentView.children.find(v => 'webContents' in v && v.webContents.id !== id).webContents.mainFrame.framesInSubtree.map(f => f.url), mainId);
    assert.ok(frames.includes('https://login.library.example.edu/widget'));
    await remoteEval('localStorage.setItem("qidu-browser-fixture", "retained"); true');
    await button('关闭网页').click(); await navigate('https://publisher.example.org/article');
    assert.equal(await remoteEval('localStorage.getItem("qidu-browser-fixture")'), 'retained');
    return { state, frames, retainedAfterClose: true };
  });
  await check('navigation-back-forward-reload', async () => {
    await navigate('https://kns.cnki.net/verify/home');
    await expect(button('重新显示验证')).toBeVisible();
    const verifyRequests = await app.evaluate(() => globalThis.__embeddedSmoke.requests.filter(row => row.url === 'https://kns.cnki.net/verify/home').length);
    await button('重新显示验证').click();
    await expect.poll(() => app.evaluate(() => globalThis.__embeddedSmoke.requests.filter(row => row.url === 'https://kns.cnki.net/verify/home').length)).toBeGreaterThan(verifyRequests);
    const queryDraft = await panel().getByRole('searchbox', { name: '学术检索词', exact: true }).inputValue();
    await navigate('https://arxiv.org/first'); await expect(panel().getByRole('searchbox', { name: '学术检索词', exact: true })).toHaveValue(queryDraft); await remoteEval('document.querySelector("#next").click(); true'); await waitUrl('https://arxiv.org/second');
    await button('返回上一页').click(); await waitUrl('https://arxiv.org/first'); await button('前进下一页').click(); await waitUrl('https://arxiv.org/second');
    const before = await app.evaluate(() => globalThis.__embeddedSmoke.requests.filter(row => row.url === 'https://arxiv.org/second').length);
    await button('刷新网页').click(); await expect.poll(() => app.evaluate(() => globalThis.__embeddedSmoke.requests.filter(row => row.url === 'https://arxiv.org/second').length)).toBeGreaterThan(before);
    await waitUrl('https://arxiv.org/second'); return { state: await browserState(), reloadRequestsBefore: before };
  });
  await check('popup-routing', async () => {
    const before = await nativeView(); await remoteEval('document.querySelector("#popup").click(); true'); await waitUrl('https://arxiv.org/popup');
    await remoteEval('window.open("https://arxiv.org/popup-two"); true'); await waitUrl('https://arxiv.org/popup-two');
    await remoteEval('window.open("https://publisher.example.org/popup"); true'); await waitUrl('https://publisher.example.org/popup');
    for (const url of ['javascript:alert(1)', 'file:///C:/Windows/win.ini']) {
      await remoteEval('window.open(' + JSON.stringify(url) + '); true');
      await expect.poll(async () => (await browserState()).error).toMatch(/阻止|允许|安全/);
      assert.equal((await browserState()).url, 'https://publisher.example.org/popup');
    }
    const after = await nativeView(); assert.equal(after.windowCount, 1); assert.equal(after.views.length, 1); assert.equal(after.views[0].id, before.views[0].id);
    return { policy: 'Ordinary publisher popup routed to existing view; local/executable popup denied', before, after };
  });
  await check('popup-download-referrer', async () => {
    const source = 'https://kns.cnki.net/download-source';
    await navigate(source);
    await remoteEval('document.querySelector("#source-pdf").click(); true');
    await expect.poll(async () => {
      const state = await browserState();
      return state.downloads.find(row => row.filename === 'popup-source-fixture.pdf')?.state ?? (state.url.endsWith('/source-rejected') ? 'source-rejected' : 'pending');
    }, { timeout: 5000 }).toBe('completed');
    assert.equal((await browserState()).url, source, 'The attachment must leave its source page in place');
    await remoteEval('document.querySelector("#private-popup").click(); true');
    await waitUrl('https://kns.cnki.net/private-popup');
    assert.equal(await app.evaluate(() => globalThis.__embeddedSmoke.privatePopupReferrer), '', 'Do not synthesize a referrer when the page requests noreferrer');
    return { downloaded: true, preservedNoReferrer: true };
  });
  await check('blocked-navigation', async () => {
    const before = (await browserState()).url; const rejected = [];
    for (const url of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'data:text/html,unsafe', 'ms-settings:privacy', 'https://user:password@arxiv.org/']) {
      const outcome = await page.evaluate(async url => { try { await window.qidu.embeddedBrowserNavigate(url); return { rejected: false }; } catch (error) { return { rejected: true, message: String(error.message) }; } }, url);
      assert.equal(outcome.rejected, true, url); assert.equal((await browserState()).url, before); rejected.push({ url, ...outcome });
    }
    await remoteEval('document.querySelector("#blocked").click(); true'); assert.equal((await browserState()).url, before); return rejected;
  });
  await check('view-bounds-and-hide', async () => {
    await navigate('https://publisher.example.org/article');
    const geometry = [];
    for (const size of [[1706, 900], [1280, 900], [1024, 768], [800, 600]]) { await app.evaluate(({ BrowserWindow }, { id, size }) => BrowserWindow.getAllWindows().find(win => win.webContents.id === id).setSize(...size), { id: mainId, size }); geometry.push({ requestedWindowSize: size, ...await boundsEvidence() }); await screenshot('layout-' + size[0]); }
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows().find(win => win.webContents.id === id).setSize(1280, 900), mainId);
    await page.getByRole('button', { name: '设置', exact: true }).click(); const settings = page.getByRole('dialog', { name: '设置', exact: true }); await expect(settings).toBeVisible(); await nativeVisible(false);
    await settings.getByRole('button', { name: '关闭设置', exact: true }).click(); await nativeVisible(true);
    await page.getByRole('tab', { name: '文献检索', exact: true }).click(); await nativeVisible(false); await page.getByRole('tab', { name: '网页搜索', exact: true }).click(); await nativeVisible(true);
    await button('返回文献库').click(); await nativeVisible(false); await openBrowser(); await nativeVisible(true);
    await address().focus();
    const focus = await address().evaluate(el => ({ inputOutline: getComputedStyle(el).outlineStyle, containerOutline: getComputedStyle(el.closest('label')).outlineStyle, inputBorder: getComputedStyle(el).borderTopWidth, containerShadow: getComputedStyle(el.closest('label')).boxShadow }));
    assert.equal(focus.inputOutline, 'none'); assert.equal(focus.inputBorder, '0px'); assert.equal(focus.containerOutline, 'none'); assert.ok(focus.containerShadow.includes('inset'));
    await screenshot('browser-and-bounds'); return { geometry, hiddenScenarios: ['settings dialog', 'internal search tab', 'library scene'], restored: await boundsEvidence() };
  });
  await check('native-pdf-download-explicit-import', async () => {
    await navigate('https://publisher.example.org/downloads'); const before = (await library()).papers.length; await remoteEval('document.querySelector("#pdf").click(); true');
    await expect.poll(async () => (await browserState()).downloads.find(row => row.filename === 'native-fixture.pdf')?.state, { timeout: 30000 }).toBe('completed');
    const download = (await browserState()).downloads.find(row => row.filename === 'native-fixture.pdf'); assert.equal((await library()).papers.length, before, 'Download must not implicitly import');
    assert.ok(download.receivedBytes > 0); assert.ok(!Object.keys(download).some(key => /path/i.test(key)));
    const toggle = panel().locator('button[aria-controls="academic-browser-downloads"]'); if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await page.getByRole('region', { name: '网页下载', exact: true }).locator('li').filter({ hasText: 'native-fixture.pdf' }).getByRole('button', { name: '导入文献库', exact: true }).click();
    await expect.poll(async () => (await library()).papers.length).toBe(before + 1); await expect.poll(async () => (await browserState()).downloads.find(row => row.id === download.id)?.state).toBe('imported');
    await collectNative(); const events = report.nativeEvents.filter(row => row.filename === 'native-fixture.pdf');
    assert.ok(events.some(row => row.event === 'will-download')); assert.ok(events.some(row => row.event === 'updated')); assert.ok(events.some(row => row.event === 'done' && row.state === 'completed'));
    const originalSha256 = createHash('sha256').update(fixturePdf()).digest('hex');
    const importedPaper = (await library()).papers.find(paper => paper.sha256 === originalSha256); assert.ok(importedPaper, 'Imported original PDF hash must match untouched download fixture');
    assert.equal(importedPaper.filename, 'native-fixture.pdf', 'Import retains readable download filename');
    assert.ok(importedPaper.title.trim() && !/^[0-9a-f]{8}-[0-9a-f-]{27,}/i.test(importedPaper.title), 'Title must not fall back to an internal UUID');
    const originalBytes = await page.evaluate(async id => Array.from(await window.qidu.readPdf(id)), importedPaper.id);
    const storedOriginalSha256 = createHash('sha256').update(Buffer.from(originalBytes)).digest('hex'); assert.equal(storedOriginalSha256, originalSha256);
    await screenshot('pdf-explicit-import'); return { beforeCount: before, afterCount: (await library()).papers.length, originalSha256, storedOriginalSha256, importedPaperId: importedPaper.id, importedFilename: importedPaper.filename, importedTitle: importedPaper.title, download, nativeLifecycle: events };
  });
  await check('duplicate-pdf-import', async () => {
    const before = (await library()).papers.length; await remoteEval('document.querySelector("#duplicate").click(); true');
    await expect.poll(async () => (await browserState()).downloads.find(row => row.filename === 'native-duplicate.pdf')?.state, { timeout: 30000 }).toBe('completed');
    await page.getByRole('region', { name: '网页下载', exact: true }).locator('li').filter({ hasText: 'native-duplicate.pdf' }).getByRole('button', { name: '导入文献库', exact: true }).click();
    await expect(panel().locator('.academic-search-feedback')).toContainText('重复 1 篇'); assert.equal((await library()).papers.length, before);
    return { paperCount: before, feedback: await panel().locator('.academic-search-feedback').innerText() };
  });
  await check('non-pdf-rejected', async () => {
    const before = (await library()).papers.length; await remoteEval('document.querySelector("#fake").click(); true');
    await expect.poll(async () => (await browserState()).downloads.find(row => row.filename === 'fake.pdf')?.state, { timeout: 30000 }).toBe('error');
    const invalid = (await browserState()).downloads.find(row => row.filename === 'fake.pdf');
    const result = await page.evaluate(async id => { try { await window.qidu.embeddedBrowserImportDownload(id, { online: false }); return 'unexpected-success'; } catch (error) { return String(error.message); } }, invalid.id); assert.notEqual(result, 'unexpected-success');
    await remoteEval('document.querySelector("#text").click(); true'); await expect.poll(async () => (await browserState()).error).toMatch(/PDF/); assert.equal((await library()).papers.length, before);
    await expect(page.getByRole('region', { name: '网页下载', exact: true }).locator('li').filter({ hasText: 'fake.pdf' }).getByRole('button', { name: '导入文献库', exact: true })).toHaveCount(0);
    return { invalid, rejectedImport: result, plainTextError: (await browserState()).error, paperCount: before };
  });
  await check('draft-retained', async () => {
    await button('返回文献库').click(); await page.locator('.paper-select').first().click(); await page.getByRole('tab', { name: '笔记', exact: true }).click();
    const draft = 'Unsaved note retained across native browser navigation and settings'; await page.getByLabel('记录你的理解', { exact: true }).fill(draft); const before = await library();
    await openBrowser(); await navigate('https://arxiv.org/draft-check'); await address().fill('Unsubmitted browser address draft');
    await page.getByRole('tab', { name: '文献检索', exact: true }).click(); await nativeVisible(false); await page.getByRole('tab', { name: '网页搜索', exact: true }).click(); await expect(address()).toHaveValue('Unsubmitted browser address draft');
    await button('返回文献库').click(); await page.locator('.paper-select').first().click(); await page.getByRole('tab', { name: '笔记', exact: true }).click(); await expect(page.getByLabel('记录你的理解', { exact: true })).toHaveValue(draft);
    const after = await library(); assert.deepEqual(after.notes, before.notes); await screenshot('draft-preserved'); await page.getByLabel('记录你的理解', { exact: true }).fill('');
    return { noteDraft: draft, browserAddressDraft: 'Unsubmitted browser address draft', savedNoteCount: after.notes.length };
  });
  await check('close-reopen', async () => {
    await openBrowser(); await button('关闭网页').click(); await expect.poll(async () => (await browserState()).open).toBe(false); assert.equal((await nativeView()).views.length, 0);
    await navigate('https://arxiv.org/reopened'); await nativeVisible(true); assert.equal((await nativeView()).views.length, 1); return await browserState();
  });
  if (flags.has('--live-network')) {
    await app.evaluate(() => { for (const session of globalThis.__embeddedSmoke.sessions) session.protocol.unhandle('https'); });
    for (const [engine, url] of [['arxiv', 'https://arxiv.org/search/?query=local+first+research&searchtype=all'], ['cnki', 'https://kns.cnki.net/kns8s/defaultresult/index?kw=%E7%A7%91%E7%A0%94']]) {
      const observation = { engine, requestedUrl: url, mode: 'real-network' };
      try {
        await page.evaluate(url => window.qidu.embeddedBrowserNavigate(url), url);
        await expect.poll(async () => { const state = await browserState(); return !state.loading && (state.url === url || !!state.error); }, { timeout: 15000 }).toBe(true);
        observation.state = await browserState(); observation.body = await remoteEval('document.body?.innerText.slice(0, 1200) ?? ""');
        observation.outcome = observation.state.error ? 'network-or-site-limited' : /captcha|verify|人机|验证|登录|login/i.test(observation.body) ? 'site-access-gated' : 'page-loaded';
      } catch (error) { observation.outcome = 'network-or-site-limited'; observation.error = errorDetails(error); }
      try {
        observation.state = await browserState(); observation.body = await remoteEval('document.body?.innerText.slice(0, 1200) ?? ""');
        if (/captcha|verify|人机|验证|登录|login/i.test(observation.state.title + observation.body)) observation.outcome = 'site-access-gated';
        await screenshot('live-' + engine);
      } catch (error) { observation.captureError = errorDetails(error); }
      observation.limit = 'Unauthenticated page-load only; no login, CAPTCHA bypass, institutional/subscription access or real full-text download.'; report.liveNetwork.push(observation);
      await app.evaluate(() => { for (const wc of globalThis.__embeddedSmoke.contents) if (!wc.isDestroyed()) wc.stop(); }); await persist();
    }
  } else report.liveNetwork.push({ outcome: 'not-attempted', reason: 'Pass --live-network for optional Google/CNKI observations.' });
  assert.deepEqual(report.pageErrors, []); report.passed = true; report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = errorDetails(error); process.exitCode = 1;
  if (page) { try { await screenshot('failure'); } catch (error) { report.screenshotError = errorDetails(error); } try { await writeFile(join(reportDir, 'failure-dom.txt'), await page.locator('body').innerText()); } catch {} }
} finally {
  for (const name of planned) if (!report.checks.some(check => check.name === name)) report.checks.push({ name, status: 'not-run', reason: 'Earlier acceptance check failed.' });
  if (app) {
    try { await collectNative(); } catch (error) { report.cleanup.collectError = errorDetails(error); }
    const child = app.process();
    try {
      await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); });
      let timer; try { await Promise.race([app.close(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Electron close timed out')), 15000); })]); } finally { clearTimeout(timer); }
      report.cleanup.electronClosed = true;
    } catch (error) { report.cleanup.closeError = errorDetails(error); child.kill(); report.cleanup.forcedExactChild = child.pid; }
    report.cleanup.processExited = child.exitCode !== null || child.signalCode !== null;
  }
  const exists = async path => { try { await access(path); return true; } catch { return false; } };
  report.cleanup.downloadPathsRemoved = [];
  for (const path of report.downloadTemporaryPaths ?? []) report.cleanup.downloadPathsRemoved.push({ path, removed: !await exists(path) });
  if (isolatedRoot) { try { await rm(isolatedRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); report.cleanup.isolatedRootRemoved = !await exists(isolatedRoot); } catch (error) { report.cleanup.rootRemovalError = errorDetails(error); } }
  if (report.cleanup.closeError || (app && !report.cleanup.processExited) || report.cleanup.rootRemovalError || report.cleanup.downloadPathsRemoved.some(row => !row.removed)) { report.passed = false; report.status = 'failed'; process.exitCode = 1; }
  report.finishedAt = new Date().toISOString(); await persist();
  console.log(JSON.stringify({ passed: report.passed, status: report.status, report: reportPath, checks: report.checks.map(({ name, status }) => ({ name, status })), cleanup: report.cleanup }, null, 2));
}
