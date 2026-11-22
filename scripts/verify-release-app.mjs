import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { copyTree, inside, listFiles, sha256, validateRelease } from './package-release-lib.mjs';
import { acquireNativeSlot, alive, delay, errorInfo } from './p2-smoke-helpers.mjs';

const { values } = parseArgs({ options: { directory: { type: 'string' }, 'manifest-sha256': { type: 'string' }, 'run-native-app': { type: 'boolean' }, help: { type: 'boolean' } }, strict: true });
if (values.help) {
  console.log('node scripts/verify-release-app.mjs --directory <bundle> --manifest-sha256 <trusted-hash> --run-native-app');
  console.log('Explicitly installs the verified real package, launches installed EXE, replaces the same version, relaunches the same isolated profile, then uninstalls. Uses only a new isolated temp target.');
} else {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requires Windows x64.');
  if (!values['run-native-app'] || !values.directory || !/^[a-fA-F0-9]{64}$/.test(values['manifest-sha256'] ?? '')) throw new Error('Explicit bundle, trusted manifest hash and --run-native-app authorization are required.');
  const source = resolve(values.directory), verified = await validateRelease(source, values['manifest-sha256']);
  // Only the test driver needs local Node/Playwright. The application is installed by its unchanged packaged scripts, never electron npm CLI or project root.
  const { _electron: electron, expect } = await import('@playwright/test');
  const smokeBase = resolve(tmpdir());
  const root = await mkdtemp(join(smokeBase, 'qidu-release-smoke-'));
  const installerSource = join(root, 'source'), program = join(root, 'program'), data = join(root, 'profile'), chromium = join(root, 'chromium'), reports = join(root, 'reports');
  assert.ok(inside(root, smokeBase)); await mkdir(reports);
  const runId = 'release-app-' + process.pid + '-' + randomUUID();
  const checks = [], errors = [], pageErrors = [], consoleErrors = [], network = [], installerSteps = [], launches = [];
  let app; let page; let currentLaunch; let slot; let workflowComplete = false; let failure;
  async function deadline(action, milliseconds, label) {
    let timer;
    try { return await Promise.race([action(), new Promise((_, reject) => { timer = setTimeout(() => { const error = new Error(label + ' exceeded ' + milliseconds + 'ms'); error.code = 'QIDU_RELEASE_DRIVER_TIMEOUT'; reject(error); }, milliseconds); })]); }
    finally { clearTimeout(timer); }
  }
  const ownedPids = record => [...new Set([record.pid, ...record.observedPids].filter(pid => Number.isInteger(pid) && pid > 0))];
  function observeExit(record) {
    record.aliveAfterClose = ownedPids(record).filter(alive);
    record.allOwnedPidsExited = !!record.pid && record.processObservationComplete && record.finalProcessObservationComplete && record.exitObserved && record.aliveAfterClose.length === 0;
    return record.allOwnedPidsExited;
  }
  function requireClosed() {
    assert.equal(app, undefined, 'Installed target must not be replaced/uninstalled while its application is attached');
    assert.ok(launches.length > 0 && launches.every(record => observeExit(record) && record.normalClose && record.transport?.complete), 'Every owned launch must have a normal exit and complete post-launch observations before replace/uninstall');
  }
  const env = { ...process.env, QIDU_DATA_DIR: data, NODE_PATH: '', NODE_OPTIONS: '', PATH: process.env.SystemRoot + ';' + process.env.SystemRoot + '\\System32' };
  delete env.ELECTRON_RUN_AS_NODE;
  async function invokeInstaller(filename, args, step) {
    assert.ok(['Verify-Qidu.ps1', 'Install-Qidu.ps1', 'Uninstall-Qidu.ps1'].includes(filename));
    if (filename === 'Uninstall-Qidu.ps1' || args.includes('-Replace')) requireClosed();
    // No generated wrapper, altered manifest or reimplemented installer: execute the hash-verified original source script.
    await validateRelease(installerSource, verified.manifestSha256);
    const executable = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(installerSource, filename), ...args], { encoding: 'utf8', cwd: root, env, timeout: 300000, maxBuffer: 4 * 1024 * 1024 });
    const item = { step, script: filename, args, exitCode: result.status, signal: result.signal, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error?.message ?? null };
    installerSteps.push(item);
    await writeFile(join(reports, step + '.json'), JSON.stringify(item, null, 2) + '\n', { flag: 'wx' });
    assert.equal(result.status, 0, step + ': ' + item.error + '\n' + item.stdout + item.stderr);
    assert.equal(result.signal, null, step + ' interrupted');
    return JSON.parse(item.stdout.trim());
  }
  async function profileFiles(folder) {
    // Only this run's owned isolated library/backup. Unlike release inventory, SQLite files are allowed here.
    assert.ok(inside(folder, root));
    return Promise.all((await listFiles(folder)).map(async file => ({ ...file, sha256: await sha256(join(folder, file.path)) })));
  }
  function fixturePdf() {
    const objects = [null, '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>'];
    for (let page = 1; page <= 3; page++) {
      objects[page * 2 + 1] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> >> /Contents ' + (page * 2 + 2) + ' 0 R >>';
      const stream = 'BT /F1 16 Tf 48 760 Td (Qidu packaged offline evidence) Tj 0 -40 Td (Page ' + page + ' fixture for persistence) Tj ET';
      objects[page * 2 + 2] = '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream';
    }
    objects[9] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
    objects[10] = '<< /Title (Qidu packaged offline evidence) /Author (Alex Chen) >>';
    let pdf = '%PDF-1.7\n'; const offsets = [0];
    for (let id = 1; id < objects.length; id++) { offsets[id] = Buffer.byteLength(pdf); pdf += id + ' 0 obj\n' + objects[id] + '\nendobj\n'; }
    const xref = Buffer.byteLength(pdf); pdf += 'xref\n0 ' + objects.length + '\n0000000000 65535 f \n';
    for (const offset of offsets.slice(1)) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
    return pdf + 'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R /Info 10 0 R >>\nstartxref\n' + xref + '\n%%EOF';
  }
  const pdf = join(root, 'original-fixture.pdf'); let originalSha256;
  async function launch() {
    assert.equal(app, undefined);
    assert.ok(slot, 'A real shared native slot is required before launching the installed EXE');
    const record = { index: launches.length + 1, startedAt: new Date().toISOString(), executablePath: join(program, 'Qidu.exe'), args: ['--user-data-dir=' + chromium], pid: null, observedPids: [], processObservationComplete: false, exitObserved: false, normalClose: false, allOwnedPidsExited: false, transport: { complete: false, scope: 'Post-launch global.fetch replacement and Chromium defaultSession HTTP(S) hook only; captured production provider fetch and pre-hook traffic are not covered.' } };
    launches.push(record); currentLaunch = record;
    try {
      // Playwright owns its 60s spawn timeout; do not race a late assignment against final cleanup.
      app = await electron.launch({ executablePath: record.executablePath, args: record.args, cwd: program, env, timeout: 60000 });
      const child = app.process(); record.pid = child.pid;
      child.once('exit', (code, signal) => { record.exitObserved = true; record.exitCode = code; record.signal = signal; record.exitedAt = new Date().toISOString(); });
      if (child.exitCode !== null || child.signalCode !== null) { record.exitObserved = true; record.exitCode = child.exitCode; record.signal = child.signalCode; }
      return await deadline(async () => {
        const watched = new WeakSet();
        const watch = window => {
          if (watched.has(window)) return; watched.add(window);
          window.on('pageerror', error => pageErrors.push({ launch: record.index, ...errorInfo(error) }));
          window.on('console', message => { if (message.type() === 'error') consoleErrors.push({ launch: record.index, message: message.text() }); });
          window.on('request', request => { if (/^https?:/.test(request.url())) network.push({ launch: record.index, source: 'renderer-request-after-observer', url: request.url() }); });
        };
        app.context().on('page', watch); app.context().pages().forEach(watch);
        page = await app.firstWindow(); watch(page); page.setDefaultTimeout(25000);
        record.identity = await app.evaluate(({ app, BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0], preferences = win.webContents.getLastWebPreferences();
          return { name: app.getName(), path: app.getAppPath(), userData: app.getPath('userData'), sessionData: app.getPath('sessionData'), version: app.getVersion(), electron: process.versions.electron, pids: app.getAppMetrics().map(item => item.pid), preferences: { sandbox: preferences.sandbox, contextIsolation: preferences.contextIsolation, nodeIntegration: preferences.nodeIntegration, webSecurity: preferences.webSecurity } };
        });
        record.observedPids = [...new Set([record.pid, ...record.identity.pids])]; record.processObservationComplete = true;
        const identity = record.identity;
        assert.equal(identity.name, 'qidu'); assert.equal(resolve(identity.path), join(program, 'resources/app')); assert.equal(resolve(identity.userData), data); assert.ok(inside(resolve(identity.sessionData), root), 'Chromium sessionData escaped this run'); assert.equal(identity.version, verified.manifest.application.version); assert.equal(identity.electron, verified.manifest.runtime.electron);
        assert.deepEqual(identity.preferences, { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true });
        // This is installed after the unchanged packaged main has constructed its services.
        // A provider that already captured fetch is outside this hook; no OS air-gap or full transport claim.
        record.transport.installedAt = await app.evaluate(({ session }) => {
          globalThis.__qiduReleaseNetwork = { installedAt: new Date().toISOString(), mainFetch: [], chromium: [] };
          globalThis.fetch = async input => { globalThis.__qiduReleaseNetwork.mainFetch.push(String(input)); throw new Error('Release smoke post-launch fetch hook forbids network'); };
          session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => { globalThis.__qiduReleaseNetwork.chromium.push(details.url); callback({ cancel: true }); });
          return globalThis.__qiduReleaseNetwork.installedAt;
        });
        record.runtime = await app.evaluate(({ app }) => {
          const { createRequire } = process.getBuiltinModule('node:module'), { join } = process.getBuiltinModule('node:path'), require = createRequire(join(app.getAppPath(), 'package.json'));
          const sqlite = require('node:sqlite'), canvas = require('@napi-rs/canvas');
          return { sqlite: typeof sqlite.DatabaseSync, matrix: typeof canvas.DOMMatrix, canvas: require.resolve('@napi-rs/canvas'), native: require.resolve('@napi-rs/canvas-win32-x64-msvc'), pdfjs: require.resolve('pdfjs-dist/legacy/build/pdf.mjs'), citeproc: require.resolve('citeproc') };
        });
        const runtime = record.runtime; assert.equal(runtime.sqlite, 'function'); assert.equal(runtime.matrix, 'function');
        for (const name of ['canvas', 'native', 'pdfjs', 'citeproc']) assert.ok(inside(runtime[name], join(program, 'resources/app/node_modules')), name + ' escaped packaged dependency tree');
        await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeVisible();
        assert.equal(new URL(page.url()).protocol, 'file:');
        assert.deepEqual(await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process })), { require: 'undefined', process: 'undefined' });
        return page;
      }, 30000, 'Installed EXE startup evidence collection');
    } catch (error) { record.launchError = errorInfo(error); throw error; }
  }
  function evaluatePage(callback, argument) {
    const target = page;
    return deadline(() => target.evaluate(callback, argument), 45000, 'Installed renderer/IPC evidence');
  }
  async function dialogs(openPaths = [], savePath = '') {
    await deadline(() => app.evaluate(({ dialog }, input) => {
      dialog.showOpenDialog = async () => ({ canceled: !input.openPaths.length, filePaths: input.openPaths });
      dialog.showSaveDialog = async () => ({ canceled: !input.savePath, filePath: input.savePath });
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    }, { openPaths, savePath }), 10000, 'Injected installed-main dialog responses');
  }
  async function close(reason) {
    if (!app) return;
    const closing = app, record = currentLaunch, child = closing.process();
    let closeError; let settled = false;
    record.closeReason = reason; record.closeStartedAt = new Date().toISOString();
    try {
      await deadline(async () => {
        const pids = await closing.evaluate(({ app }) => app.getAppMetrics().map(item => item.pid));
        if (settled) throw new Error('Close deadline already settled');
        record.observedPids = [...new Set([...record.observedPids, ...pids])]; record.finalProcessObservationComplete = true;
        const observed = await closing.evaluate(() => globalThis.__qiduReleaseNetwork);
        if (settled) throw new Error('Close deadline already settled');
        assert.ok(observed && Array.isArray(observed.mainFetch) && Array.isArray(observed.chromium), 'Post-launch transport observation is unavailable');
        record.transport = { ...record.transport, ...observed, capturedAt: new Date().toISOString(), complete: true };
        for (const url of observed.mainFetch) network.push({ launch: record.index, source: 'post-launch-main-fetch-hook', url });
        for (const url of observed.chromium) network.push({ launch: record.index, source: 'post-launch-chromium-hook', url });
        assert.deepEqual(observed.mainFetch, [], 'Observed post-launch main fetch must remain unused'); assert.deepEqual(observed.chromium, [], 'Observed post-launch Chromium HTTP(S) must remain unused');
        await closing.close();
        for (let attempt = 0; attempt < 80 && (!record.exitObserved || ownedPids(record).some(alive)); attempt++) await delay(100);
        assert.ok(observeExit(record), 'Every observed owned process must exit');
        assert.equal(record.exitCode, 0, 'Installed main must close normally'); assert.equal(record.signal, null, 'Installed main must not be killed');
        if (!settled) record.normalClose = true;
      }, 30000, 'Installed EXE close including process metrics, transport and exit proof');
    } catch (error) {
      closeError = error; settled = true; record.closeError = errorInfo(error);
      // Never kill an arbitrary process tree, uninstall or delete the target on a failed close.
      if (child.pid === record.pid && child.exitCode === null && child.signalCode === null) {
        try { record.mainKillRequested = child.kill(); } catch (killError) { record.mainKillError = errorInfo(killError); }
      }
      try {
        await deadline(async () => { for (let attempt = 0; attempt < 80 && (!record.exitObserved || ownedPids(record).some(alive)); attempt++) await delay(100); }, 10000, 'Owned process proof after main-only kill');
      } catch (proofError) { record.exitProofError = errorInfo(proofError); }
      observeExit(record);
    } finally {
      settled = true; record.closedAt = new Date().toISOString(); app = undefined; page = undefined; currentLaunch = undefined;
    }
    if (closeError) throw closeError;
  }
  async function failureDiagnostics() {
    if (!app || !page || page.isClosed()) return;
    const diagnosticPage = page, diagnostic = { launch: currentLaunch.index, startedAt: new Date().toISOString() };
    let settled = false;
    try {
      await deadline(async () => {
        diagnostic.body = await diagnosticPage.locator('body').innerText();
        if (settled) return;
        await diagnosticPage.screenshot({ path: join(reports, 'failure.png'), timeout: 4000 });
        if (settled) return;
        diagnostic.snapshot = await diagnosticPage.evaluate(() => window.qidu.snapshot());
        if (settled) return;
        await writeFile(join(reports, 'failure-diagnostic.json'), JSON.stringify(diagnostic, null, 2) + '\n', { flag: 'wx' });
      }, 6000, 'Failed native diagnostics');
    } catch (error) { errors.push({ stage: 'failure-diagnostics', ...errorInfo(error) }); }
    finally { settled = true; }
  }
  const receipt = { passed: false, runId, startedAt: new Date().toISOString(), root, installerSource, program, isolatedUserData: data, chromiumUserData: chromium, installerSteps, launches, cleanup: { targetRetained: true, rootRetained: true, allOwnedPidsExited: false, normalCloses: false, transportRecordsComplete: false, slotReleased: false }, sameVersionReplacementTested: false, differentVersionUpgradeTested: false, cleanMachineTested: false, version: verified.manifest.application.version, electron: verified.manifest.runtime.electron, manifestSha256: verified.manifestSha256, originalSha256: null, checks, errors, pageErrors, consoleErrors, network, signed: false, publisherAuthenticated: false, observedPostLaunchNetworkZero: false, airGapTested: false, realUserLibraryUsed: false, installerTested: false, uninstallTested: false, libraryPreservedAfterUninstall: false,
    methodology: {
      executable: 'Direct installed hash-verified Qidu.exe; only --user-data-dir points into this run; no wrapper/bootstrap or production file changes.',
      nativeSlot: 'Shared owner-token atomic native slot; authorization flag is not a lock; never remove another/stale owner.',
      isolation: 'QIDU_DATA_DIR profile and Chromium --user-data-dir/sessionData contained under this fresh run root; same isolated profile reused for same-version replace.',
      network: 'Initial import is explicitly online:false. Post-launch global.fetch replacement and defaultSession HTTP(S) cancellation are installed after production constructors. Only observed post-hook traffic through the pre-close snapshot/attached renderer observers is recorded and required zero; previously captured provider fetch and pre-hook traffic are not fully observed/blocked.',
      failure: 'Bounded diagnostics and whole close; failed/timed-out close kills only this launch main PID and retains program/root. Slot releases only after all observed owned processes have proved exit.',
    }, notClaimed: ['complete main-provider transport capture or blocking', 'pre-hook network traffic coverage', 'OS firewall air-gap', 'different-version upgrade', 'clean Windows VM/account', 'code signing/SmartScreen'],
  };
  try {
    slot = await acquireNativeSlot(runId); receipt.nativeSlot = { path: slot.path, owner: slot.owner };
    await copyTree(source, installerSource); await mkdir(data); await mkdir(chromium);
    await validateRelease(installerSource, verified.manifestSha256);
    await writeFile(pdf, fixturePdf(), { flag: 'wx' }); originalSha256 = await sha256(pdf); receipt.originalSha256 = originalSha256;
    const trustedArgs = ['-Destination', program, '-ExpectedManifestSha256', verified.manifestSha256];
    const sourceCheck = await invokeInstaller('Verify-Qidu.ps1', ['-Directory', installerSource, '-ExpectedManifestSha256', verified.manifestSha256], '01-verify-source');
    assert.equal(sourceCheck.Passed, true);
    const installed = await invokeInstaller('Install-Qidu.ps1', [...trustedArgs, '-Apply'], '02-install');
    assert.equal(installed.Installed, true); assert.equal(resolve(installed.Destination), program); assert.equal(installed.Version, receipt.version); assert.equal(installed.PreviousProgram, null);
    await validateRelease(program, verified.manifestSha256); receipt.installerTested = true;
    page = await launch(); checks.push('unchanged packaged PowerShell installed actual package, launched installed EXE, critical dependency paths resolve inside package, stable identity, isolated userData, sandbox bridge');
    assert.equal((await evaluatePage(() => window.qidu.snapshot())).papers.length, 0);
    await dialogs([pdf]); const imported = await evaluatePage(() => window.qidu.importPdfs({ online: false })); assert.equal(imported?.imported, 1); assert.deepEqual(imported.errors, []);
    await expect.poll(async () => (await evaluatePage(() => window.qidu.snapshot())).papers[0]?.pageCount, { timeout: 30000 }).toBe(3);
    await expect.poll(async () => ['ready', 'partial'].includes((await evaluatePage(() => window.qidu.snapshot())).papers[0]?.metadataStatus?.state), { timeout: 30000 }).toBe(true);
    const paper = (await evaluatePage(() => window.qidu.snapshot())).papers[0]; assert.equal(paper.sha256, originalSha256);
    await page.reload(); await expect(page.locator('.paper-select').first()).toBeVisible({ timeout: 30000 });
    await page.getByRole('button', { name: /^全部文献/ }).click(); await page.locator('.paper-select').first().click(); await page.getByRole('button', { name: '打开文献', exact: true }).click();
    await expect(page.locator('.textLayer span').first()).toBeVisible({ timeout: 30000 }); await expect(page.locator('.reader-page canvas').first()).toBeVisible();
    const pixels = await page.locator('.reader-page canvas').first().evaluate(canvas => ({ width: canvas.width, height: canvas.height })); assert.ok(pixels.width > 100 && pixels.height > 100);
    await page.screenshot({ path: join(reports, 'packaged-reader.png') }); checks.push('offline three-page original PDF main metadata parsing and renderer worker/font/canvas screen');
    await evaluatePage(async id => {
      await window.qidu.saveNote(id, 'release-persistence-note');
      await window.qidu.addAnnotation({ paperId: id, page: 2, kind: 'comment', quote: 'packaged fixture', comment: 'release-persistence-anchor', color: 'yellow', rects: [{ x: .08, y: .1, width: .4, height: .05 }] });
      await window.qidu.savePosition(id, 2, 3);
    }, paper.id);
    const pageInput = page.getByLabel('页码，输入后按回车跳转'); await pageInput.fill('2'); await pageInput.press('Enter');
    await expect.poll(async () => (await evaluatePage(() => window.qidu.snapshot())).papers[0].lastPage, { timeout: 10000 }).toBe(2);
    const saved = await evaluatePage(() => window.qidu.snapshot()); assert.equal(saved.notes.length, 1); assert.equal(saved.annotations.length, 1); assert.equal(saved.annotations[0].sha256, originalSha256); assert.equal(saved.papers[0].lastPage, 2);
    for (const style of ['apa', 'ieee', 'gb-t-7714-2015-numeric']) {
      const result = await evaluatePage(({ id, style }) => window.qidu.previewCitations([id], { style }), { id: paper.id, style }); assert.ok(result.text.length > 0); assert.deepEqual(result.entryIds, [[paper.id]]);
    }
    await dialogs([], join(root, 'release-fixture.bib')); assert.equal(await evaluatePage(id => window.qidu.exportLibrary('bibtex', [id]), paper.id), true); assert.match(await readFile(join(root, 'release-fixture.bib'), 'utf8'), /Qidu/);
    await dialogs([root]); assert.equal(await evaluatePage(() => window.qidu.backup()), true); const backupName = (await readdir(root)).find(name => name.startsWith('qidu-backup-')); assert.ok(backupName);
    await evaluatePage(id => window.qidu.saveNote(id, 'post-backup-change'), paper.id); await dialogs([join(root, backupName)]); assert.equal(await evaluatePage(() => window.qidu.restore()), true);
    assert.deepEqual((await evaluatePage(() => window.qidu.snapshot())).notes.map(note => note.text), ['release-persistence-note']); checks.push('production narrow IPC writes, original-bound annotation/page, three embedded CSL styles, BibTeX file, backup/restore');
    await close('workflow-normal');
    const beforeReplacement = await profileFiles(data), backupBefore = await profileFiles(join(root, backupName));
    assert.ok(beforeReplacement.some(file => file.path === 'library/library.sqlite'), 'Isolated SQLite library was not created');
    await writeFile(join(reports, 'library-before-replacement.json'), JSON.stringify(beforeReplacement, null, 2) + '\n', { flag: 'wx' });
    const replaced = await invokeInstaller('Install-Qidu.ps1', [...trustedArgs, '-Replace', '-Apply'], '03-same-version-replace');
    assert.equal(replaced.Installed, true); assert.equal(replaced.Version, receipt.version); assert.equal(resolve(replaced.Destination), program);
    assert.ok(replaced.PreviousProgram && inside(replaced.PreviousProgram, root) && resolve(replaced.PreviousProgram) !== program);
    await validateRelease(replaced.PreviousProgram, verified.manifestSha256); await validateRelease(program, verified.manifestSha256);
    assert.deepEqual(await profileFiles(data), beforeReplacement); assert.deepEqual(await profileFiles(join(root, backupName)), backupBefore); assert.equal(await sha256(pdf), originalSha256);
    receipt.previousProgram = replaced.PreviousProgram; receipt.sameVersionReplacementTested = true;
    checks.push('same actual version -Replace retains byte-identical closed isolated profile, backup and original; verified previous program retained for rollback');
    page = await launch(); const restarted = await evaluatePage(() => window.qidu.snapshot());
    assert.equal(restarted.papers[0].id, paper.id); assert.equal(restarted.papers[0].lastPage, 2); assert.equal(restarted.notes[0].text, 'release-persistence-note'); assert.equal(restarted.annotations[0].comment, 'release-persistence-anchor'); assert.equal(restarted.annotations[0].sha256, originalSha256);
    const bytes = await evaluatePage(async id => Array.from(await window.qidu.readPdf(id)), paper.id); assert.deepEqual(Buffer.from(bytes), await readFile(pdf));
    await page.locator('.paper-select').first().click(); await page.getByRole('button', { name: '打开文献', exact: true }).click();
    await expect(page.locator('.reader-page canvas').first()).toBeVisible(); await expect(page.getByRole('spinbutton', { name: '页码，输入后按回车跳转', exact: true })).toHaveValue('2');
    await page.screenshot({ path: join(reports, 'installed-after-replace.png') }); await close('workflow-normal');
    assert.equal(await sha256(pdf), originalSha256); await validateRelease(program, verified.manifestSha256); assert.deepEqual(errors, []); assert.deepEqual(pageErrors, []); assert.deepEqual(consoleErrors, []); assert.deepEqual(network, []);
    assert.ok(launches.length === 2 && launches.every(record => observeExit(record) && record.normalClose && record.transport.complete)); receipt.observedPostLaunchNetworkZero = true;
    checks.push('installed EXE clean exit/same-version replacement/relaunch retains isolated library, notes, original-bound annotation and page; original byte-identical, packaged files unchanged, zero observed post-launch hook/renderer network requests and page/console errors');
    const beforeUninstall = await profileFiles(data);
    const uninstalled = await invokeInstaller('Uninstall-Qidu.ps1', [...trustedArgs, '-Apply'], '04-uninstall');
    assert.equal(uninstalled.Uninstalled, true); assert.equal(resolve(uninstalled.Destination), program);
    await assert.rejects(readdir(program), /ENOENT/); receipt.uninstallTested = true;
    assert.deepEqual(await profileFiles(data), beforeUninstall); assert.deepEqual(await profileFiles(join(root, backupName)), backupBefore); assert.equal(await sha256(pdf), originalSha256);
    await validateRelease(installerSource, verified.manifestSha256); await validateRelease(receipt.previousProgram, verified.manifestSha256);
    await writeFile(join(reports, 'library-after-uninstall.json'), JSON.stringify(await profileFiles(data), null, 2) + '\n', { flag: 'wx' });
    checks.push('original script uninstalled verified installed program only; isolated SQLite library, object PDF, backups, original fixture and previous program retained');
    receipt.installerTested = true; receipt.sameVersionReplacementTested = true; receipt.uninstallTested = true; receipt.libraryPreservedAfterUninstall = true;
    workflowComplete = true;
  } catch (error) {
    failure = errorInfo(error); errors.push({ stage: 'workflow', ...failure });
    await failureDiagnostics();
  } finally {
    try { await close('final-cleanup'); } catch (error) { errors.push({ stage: 'cleanup', ...errorInfo(error) }); }
    receipt.cleanup.allOwnedPidsExited = launches.every(observeExit);
    receipt.cleanup.normalCloses = launches.length > 0 && launches.every(record => record.normalClose);
    receipt.cleanup.transportRecordsComplete = launches.length > 0 && launches.every(record => record.transport.complete);
    receipt.cleanup.targetRetained = !receipt.uninstallTested;
    receipt.cleanup.retainedTargets = [root, data, chromium, receipt.previousProgram].filter(Boolean);
    if (slot && receipt.cleanup.allOwnedPidsExited) {
      try { await deadline(() => slot.release(), 10000, 'Owned native slot release'); receipt.cleanup.slotReleased = true; }
      catch (error) { errors.push({ stage: 'native-slot-release', ...errorInfo(error) }); receipt.cleanup.slotError = errorInfo(error); }
    } else if (slot) receipt.cleanup.slotRetainedReason = 'Owned process exit/metrics proof is incomplete; do not remove this slot automatically';
    receipt.failure = failure; receipt.finishedAt = new Date().toISOString();
    receipt.nativeApplicationAttempted = launches.length > 0;
    receipt.nativeApplicationTested = launches.some(record => !!record.pid && !!record.identity && !!record.runtime); receipt.processesExited = receipt.cleanup.allOwnedPidsExited;
    receipt.passed = workflowComplete && launches.length === 2 && receipt.cleanup.allOwnedPidsExited && receipt.cleanup.normalCloses && receipt.cleanup.transportRecordsComplete && receipt.cleanup.slotReleased && errors.length === 0 && pageErrors.length === 0 && consoleErrors.length === 0 && network.length === 0;
    try { await deadline(() => writeFile(join(reports, 'result.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' }), 10000, 'Final cleanup receipt publication'); }
    catch (error) { receipt.passed = false; receipt.reportWriteError = errorInfo(error); }
    console.log(JSON.stringify(receipt, null, 2));
    if (!receipt.passed) process.exitCode = 1;
  }
}
