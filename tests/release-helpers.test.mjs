import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { ELECTRON_RUNTIME_FILES, MANIFEST, QIDU_VERSION_PATTERN, REQUIRED_FILES, assertRelativePath, collectDependencies, copyTree, inside, inventory, listFiles, sha256, validateElectronRuntime, validateRelease, writeZip } from '../scripts/package-release-lib.mjs';
import { powershellScripts } from '../scripts/package-powershell.mjs';
const releaseRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../release');
async function temporary(t) {
  await mkdir(releaseRoot, { recursive: true }); const root = await mkdtemp(join(releaseRoot, '.helper-test-'));
  t.after(async () => { assert.ok(inside(root, releaseRoot)); await rm(root, { recursive: true, force: true }); }); return root;
}
async function json(path, value) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, JSON.stringify(value)); }
async function fixture(root, version = '0.1.0') {
  for (const path of REQUIRED_FILES) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), 'fixture ' + path); }
  await json(join(root, 'resources/app/package.json'), { name: 'qidu', version, type: 'module', main: 'dist/main/index.cjs' });
  for (const [path, content] of Object.entries(powershellScripts)) await writeFile(join(root, path), content);
  const manifest = { format: 'qidu-release', formatVersion: 1, application: { name: 'qidu', version, executable: 'Qidu.exe', entry: 'resources/app/dist/main/index.cjs', dataIdentity: 'qidu' }, runtime: { platform: 'win32', arch: 'x64' }, files: await inventory(root) };
  await json(join(root, MANIFEST), manifest); return manifest;
}
const semverCases = [
  ['0.2.0-beta.1', '0.2.0-beta.2', 1], ['0.2.0-beta.2', '0.2.0-beta.1', -1],
  ['0.2.0-beta.2', '0.2.0-beta.10', 1], ['0.2.0-beta.10', '0.2.0-beta.2', -1],
  ['0.2.0-beta.1', '0.2.0-rc.1', 1], ['0.2.0-rc.1', '0.2.0-beta.1', -1],
  ['0.2.0-alpha', '0.2.0-alpha.1', 1], ['0.2.0-alpha.1', '0.2.0-alpha', -1],
  ['0.2.0-alpha.1', '0.2.0-alpha.beta', 1], ['0.2.0-alpha.beta', '0.2.0-alpha.1', -1],
  ['0.2.0-Alpha', '0.2.0-alpha', 1], ['0.2.0-alpha', '0.2.0-Alpha', -1],
  ['0.2.0-beta.999999999999999999999999999999', '0.2.0-beta.1000000000000000000000000000000', 1],
  ['0.2.0-beta.1000000000000000000000000000000', '0.2.0-beta.999999999999999999999999999999', -1],
  ['0.2.0-rc.1', '0.2.0', 1], ['0.2.0', '0.2.0-rc.1', -1],
  ['0.2.0', '0.3.0-alpha.1', 1], ['0.3.0-alpha.1', '0.2.0', -1],
  ['0.2.9', '0.2.10', 1], ['0.2.10', '0.2.9', -1],
  ['999999999999999999999999999999.0.0', '1000000000000000000000000000000.0.0', 1],
  ['0.2.0-beta.1', '0.2.0-beta.1', 0], ['0.2.0', '0.2.0', 0]
].map(([previous, next, order]) => ({ previous, next, order }));
function invokePowerShell(script, args = [], env = {}) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60000 });
}
async function setFixtureVersion(root, version) {
  const manifest = JSON.parse(await readFile(join(root, MANIFEST), 'utf8')); manifest.application.version = version;
  await json(join(root, 'resources/app/package.json'), { name: 'qidu', version, type: 'module', main: 'dist/main/index.cjs' });
  manifest.files = await inventory(root, [MANIFEST]); await json(join(root, MANIFEST), manifest); return sha256(join(root, MANIFEST));
}
async function runtimeFixture(root) {
  for (const path of ELECTRON_RUNTIME_FILES) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), 'runtime fixture ' + path); }
  await writeFile(join(root, 'version'), '45.3.1');
  const executable = Buffer.alloc(70); executable.writeUInt16LE(0x5a4d, 0); executable.writeUInt32LE(64, 60); executable.writeUInt32LE(0x4550, 64); executable.writeUInt16LE(0x8664, 68);
  await writeFile(join(root, 'electron.exe'), executable); return executable;
}
test('release version format accepts SemVer identifiers without enabling build metadata', () => {
  for (const version of ['0.2.0', '0.2.0-beta.0', '0.2.0-alpha-beta.1', '0.2.0-1.alpha', '0.2.0-beta.999999999999999999999999999999', '0.2.0-01a']) assert.ok(QIDU_VERSION_PATTERN.test(version), version);
  for (const version of ['01.2.0', '0.02.0', '0.2.00', '0.2.0-beta.01', '0.2.0-beta..1', '0.2.0-', '0.2.0+build.1']) assert.equal(QIDU_VERSION_PATTERN.test(version), false, version);
});
test('runtime and both verifiers share the observed Electron 45.3.1 Windows payload', () => {
  assert.deepEqual([...ELECTRON_RUNTIME_FILES], ['icudtl.dat', 'resources.pak', 'chrome_100_percent.pak', 'chrome_200_percent.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'ffmpeg.dll', 'd3dcompiler_47.dll', 'dxcompiler.dll', 'electron_wer.dll', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll', 'locales/en-US.pak', 'locales/zh-CN.pak', 'LICENSE', 'LICENSES.chromium.html']);
  assert.equal(new Set(REQUIRED_FILES).size, REQUIRED_FILES.length);
  for (const path of ELECTRON_RUNTIME_FILES) assert.ok(REQUIRED_FILES.includes(path), path);
  const required = powershellScripts['Qidu.Release.ps1'].match(/foreach \(\$required in @\(([^\n]+)\)\)/);
  assert.ok(required); assert.deepEqual([...required[1].matchAll(/'([^']+)'/g)].map(match => match[1]), REQUIRED_FILES);
});
test('runtime preflight requires every nonempty payload file before PE/version acceptance', async t => {
  const root = await temporary(t); await runtimeFixture(root); assert.equal(await validateElectronRuntime(root, '45.3.1'), '45.3.1');
  for (const path of ELECTRON_RUNTIME_FILES) {
    const full = join(root, path), content = await readFile(full); await rm(full);
    await assert.rejects(validateElectronRuntime(root, '45.3.1'), error => /missing or empty/.test(error.message) && error.message.endsWith(path));
    await writeFile(full, ''); await assert.rejects(validateElectronRuntime(root, '45.3.1'), error => /missing or empty/.test(error.message) && error.message.endsWith(path));
    await writeFile(full, content);
  }
});
test('runtime preflight retains PE x64, version and junction protections', async t => {
  const root = await temporary(t), executable = await runtimeFixture(root);
  await assert.rejects(validateElectronRuntime(root, '45.3.0'), /version mismatch/);
  await writeFile(join(root, 'electron.exe'), 'not PE'); await assert.rejects(validateElectronRuntime(root, '45.3.1'), /not PE/);
  executable.writeUInt16LE(0x14c, 68); await writeFile(join(root, 'electron.exe'), executable); await assert.rejects(validateElectronRuntime(root, '45.3.1'), /Windows x64/);
  executable.writeUInt16LE(0x8664, 68); await writeFile(join(root, 'electron.exe'), executable.subarray(0, 69)); await assert.rejects(validateElectronRuntime(root, '45.3.1'), /Windows x64/);
  const locales = join(root, 'locales'), linked = join(root, 'linked-locales'); await mkdir(linked); await rm(locales, { recursive: true });
  await symlink(linked, locales, process.platform === 'win32' ? 'junction' : 'dir'); await assert.rejects(validateElectronRuntime(root, '45.3.1'), /Links\/junctions/);
});
test('release paths reject traversal, drive/ADS, Windows reserved names and controls', () => {
  for (const path of ['../a', '/a', 'a//b', 'a/./b', 'a/../b', 'C:/a', 'a\\b', 'file:stream', 'CON', 'nul.txt', 'a/COM1.dll', 'a.', 'a ', 'a\0b', 'a?b', '']) assert.throws(() => assertRelativePath(path), /Unsafe/);
  for (const path of ['resources/app/dist/main/index.cjs', 'locales/zh-CN.pak', '@napi-rs/canvas/file.js', '栖读/file.txt']) assert.equal(assertRelativePath(path), path);
});
test('containment handles siblings and prefix collisions', () => {
  const root = resolve('release/a'); assert.ok(inside(join(root, 'child'), root)); assert.ok(inside(root, root)); assert.equal(inside(resolve('release/ab'), root), false); assert.equal(inside(resolve('release/b'), root), false);
});
test('copying is exclusive and strips maps only when requested', async t => {
  const root = await temporary(t), source = join(root, 'source'), target = join(root, 'target'); await mkdir(source); await writeFile(join(source, 'file.js'), 'hello'); await writeFile(join(source, 'file.js.map'), '{}');
  await copyTree(source, target, { omitMaps: true }); assert.deepEqual((await listFiles(target)).map(file => file.path), ['file.js']); await assert.rejects(copyTree(source, target), /EEXIST/);
});
test('inventory and copying reject user secrets/database files', async t => {
  const root = await temporary(t), source = join(root, 'source'); await mkdir(source); await writeFile(join(source, 'library.sqlite-wal'), 'private'); await assert.rejects(inventory(source), /Private data/); await assert.rejects(copyTree(source, join(root, 'copied')), /Private data/);
});
test('links and junctions cannot enter release manifests or copied trees', async t => {
  const root = await temporary(t), source = join(root, 'source'), folder = join(source, 'folder'); await mkdir(folder, { recursive: true }); await writeFile(join(folder, 'ok'), 'ok'); await symlink(folder, join(source, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(listFiles(source), /Links\/junctions/); await assert.rejects(copyTree(source, join(root, 'copy')), /Links\/junctions/);
});
test('production closure keeps transitive, nested, peer and matching optional packages, excludes Electron downloader', async t => {
  const root = await temporary(t), manifest = { dependencies: { electron: '1.0.0', one: '1.0.0' } }, packages = { '': manifest };
  const definitions = [
    ['node_modules/one', { name: 'one', version: '1.0.0', dependencies: { two: '1.0.0' }, optionalDependencies: { native: '1.0.0', absent: '1.0.0', other: '1.0.0' }, peerDependencies: { peer: '1.0.0' } }],
    ['node_modules/one/node_modules/two', { name: 'two', version: '1.0.0', dependencies: { three: '1.0.0' } }],
    ['node_modules/three', { name: 'three', version: '1.0.0' }], ['node_modules/peer', { name: 'peer', version: '1.0.0' }],
    ['node_modules/native', { name: 'native', version: '1.0.0', os: ['win32'], cpu: ['x64'] }], ['node_modules/other', { name: 'other', version: '1.0.0', os: ['linux'] }]
  ];
  for (const [path, value] of definitions) { await json(join(root, path, 'package.json'), value); packages[path] = { version: value.version }; }
  const result = await collectDependencies(root, manifest, { lockfileVersion: 3, packages });
  assert.deepEqual(result.packages.map(pkg => pkg.name).sort(), ['native', 'one', 'peer', 'three', 'two']); assert.equal(result.omitted.length, 2); assert.ok(!result.packages.some(pkg => pkg.name === 'electron'));
});
test('closure rejects absent required deps and stale lock/install versions', async t => {
  const root = await temporary(t), manifest = { dependencies: { required: '1.0.0' } }, lock = { lockfileVersion: 3, packages: { '': manifest, 'node_modules/required': { version: '1.0.0' } } };
  await assert.rejects(collectDependencies(root, manifest, lock), /missing/); await json(join(root, 'node_modules/required/package.json'), { name: 'required', version: '2.0.0' }); await assert.rejects(collectDependencies(root, manifest, lock), /mismatch/);
  await assert.rejects(collectDependencies(root, { dependencies: {} }, lock), /root dependency mismatch/);
});
test('manifest verifies every file and trusted external digest', async t => {
  const root = await temporary(t); await fixture(root); const digest = await sha256(join(root, MANIFEST)); assert.equal((await validateRelease(root, digest)).fileCount, REQUIRED_FILES.length);
  await assert.rejects(validateRelease(root, '0'.repeat(64)), /manifest SHA/); await writeFile(join(root, 'Qidu.exe'), 'tampered'); await assert.rejects(validateRelease(root), /integrity mismatch/);
});
test('manifest rejects additional, missing and duplicate case-insensitive entries', async t => {
  const root = await temporary(t), manifest = await fixture(root); await writeFile(join(root, 'untracked.txt'), 'extra'); await assert.rejects(validateRelease(root), /Unexpected/); await rm(join(root, 'untracked.txt'));
  manifest.files.push({ ...manifest.files[0], path: manifest.files[0].path.toUpperCase() }); await json(join(root, MANIFEST), manifest); await assert.rejects(validateRelease(root), /Malformed/);
});
test('manifest rejects deleted ICU/locales and empty required files even with fresh matching hashes', async t => {
  const root = await temporary(t), manifest = await fixture(root);
  for (const path of ['icudtl.dat', 'locales/en-US.pak', 'locales/zh-CN.pak', 'LICENSE']) {
    const full = join(root, path), content = await readFile(full); await rm(full);
    await assert.rejects(validateRelease(root), /Unexpected or missing/);
    manifest.files = await inventory(root, [MANIFEST]); await json(join(root, MANIFEST), manifest);
    await assert.rejects(validateRelease(root), error => /missing or empty/.test(error.message) && error.message.endsWith(path));
    await writeFile(full, ''); manifest.files = await inventory(root, [MANIFEST]); await json(join(root, MANIFEST), manifest);
    await assert.rejects(validateRelease(root), error => /missing or empty/.test(error.message) && error.message.endsWith(path));
    await writeFile(full, content); manifest.files = await inventory(root, [MANIFEST]); await json(join(root, MANIFEST), manifest);
  }
  assert.equal((await validateRelease(root)).fileCount, REQUIRED_FILES.length);
});
test('manifest rejects app identity that would silently move userData', async t => {
  const root = await temporary(t), manifest = await fixture(root); await json(join(root, 'resources/app/package.json'), { name: 'qidu', productName: '栖读', version: '0.1.0', main: 'dist/main/index.cjs' }); manifest.files = await inventory(root, [MANIFEST]); await json(join(root, MANIFEST), manifest); await assert.rejects(validateRelease(root), /identity mismatch/);
});
test('ZIP uses UTF-8, safe relative paths and valid deflated content', async t => {
  const root = await temporary(t), source = join(root, 'source'); await mkdir(source); const contents = { 'hello.txt': 'hello world', '栖读.txt': 'unicode path', 'empty': '' };
  for (const [path, value] of Object.entries(contents)) await writeFile(join(source, path), value); const path = join(root, 'out.zip'), receipt = await writeZip(source, path, 'qidu-test'); assert.equal(receipt.entries, 3);
  const zip = await readFile(path), end = zip.length - 22; assert.equal(zip.readUInt32LE(end), 0x06054b50); let cursor = zip.readUInt32LE(end + 16);
  for (let index = 0; index < 3; index++) {
    assert.equal(zip.readUInt32LE(cursor), 0x02014b50); assert.equal(zip.readUInt16LE(cursor + 8), 0x808); const length = zip.readUInt16LE(cursor + 28), name = zip.subarray(cursor + 46, cursor + 46 + length).toString('utf8'), local = zip.readUInt32LE(cursor + 42), compressed = zip.readUInt32LE(cursor + 20); assert.ok(name.startsWith('qidu-test/'));
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), value = inflateRawSync(zip.subarray(start, start + compressed)).toString('utf8'); assert.equal(value, contents[name.slice('qidu-test/'.length)]); cursor += 46 + length;
  }
  assert.equal(receipt.sha256, await sha256(path)); await assert.rejects(writeZip(source, path, 'qidu-test'), /EEXIST/);
});
test('native release smoke refuses to run without explicit launch authorization', () => {
  const script = resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/verify-release-app.mjs');
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 30000 });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /authorization are required/);
  const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(help.status, 0); assert.match(help.stdout, /run-native-app/); assert.match(help.stdout, /installs the verified real package/); assert.match(help.stdout, /replaces the same version/); assert.match(help.stdout, /uninstalls/);
});
test('Windows PowerShell parses generated scripts and verifies fixture integrity', { skip: process.platform !== 'win32' }, async t => {
  const root = await temporary(t), bundle = join(root, 'bundle'); await mkdir(bundle); await fixture(bundle);
  const script = join(root, 'parse.ps1');
  await writeFile(script, powershellScripts['Qidu.Release.ps1'] + '\n$expectedCount = ' + REQUIRED_FILES.length + '\n' + String.raw`
foreach ($file in Get-ChildItem -LiteralPath $env:QIDU_TEST_BUNDLE -Filter '*.ps1') {
  $tokens = $null; $errors = $null
  [Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors) | Out-Null
  if ($errors.Count -gt 0) { throw ($errors | Out-String) }
}
$result = Read-QiduRelease $env:QIDU_TEST_BUNDLE
if ($result.FileCount -ne $expectedCount) { throw 'Incorrect fixture file inventory.' }
Write-Output 'verified-fixture'
`);
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', env: { ...process.env, QIDU_TEST_BUNDLE: bundle }, timeout: 60000 });
  assert.equal(result.status, 0, result.stdout + result.stderr); assert.match(result.stdout, /verified-fixture/);
});
test('original Windows PowerShell SemVer helpers sort numeric, ASCII, length, release and equal versions', { skip: process.platform !== 'win32' }, async t => {
  const root = await temporary(t), bundle = join(root, 'bundle'); await mkdir(bundle); await fixture(bundle);
  const script = join(root, 'semver.ps1'); await writeFile(script, String.raw`
. (Join-Path $env:QIDU_TEST_BUNDLE 'Qidu.Release.ps1')
$cases = $env:QIDU_SEMVER_CASES | ConvertFrom-Json
foreach ($case in $cases) {
  $actual = Compare-QiduSemVer $case.next $case.previous
  if ($actual -ne $case.order) { throw ('Incorrect SemVer order: ' + $case.previous + ' -> ' + $case.next + ': ' + $actual) }
  if ((Compare-QiduSemVer $case.previous $case.next) -ne -$case.order) { throw 'SemVer ordering must be symmetric.' }
}
foreach ($invalid in @('01.2.0', '0.2.0-beta.01', '0.2.0-beta..1', '0.2.0+build.1')) {
  $rejected = $false; try { ConvertTo-QiduSemVer $invalid | Out-Null } catch { $rejected = $true }
  if (-not $rejected) { throw ('Invalid version accepted: ' + $invalid) }
}
Write-Output ('verified-semver-cases:' + $cases.Count)
`);
  const result = invokePowerShell(script, [], { QIDU_TEST_BUNDLE: bundle, QIDU_SEMVER_CASES: JSON.stringify(semverCases) });
  assert.equal(result.status, 0, result.stdout + result.stderr); assert.ok(result.stdout.includes('verified-semver-cases:' + semverCases.length));
});
test('original Windows PowerShell verifier rejects missing ICU/locales and empty required runtime files', { skip: process.platform !== 'win32' }, async t => {
  const root = await temporary(t), bundle = join(root, 'bundle'); await mkdir(bundle); const manifest = await fixture(bundle);
  const verify = () => invokePowerShell(join(bundle, 'Verify-Qidu.ps1'), ['-Directory', bundle, '-ExpectedManifestSha256', '0'.repeat(64)]);
  let result = verify(); assert.notEqual(result.status, 0); assert.match(result.stderr, /manifest SHA-256 mismatch/);
  for (const path of ['icudtl.dat', 'locales/en-US.pak', 'locales/zh-CN.pak', 'LICENSE']) {
    const full = join(bundle, path), content = await readFile(full); await rm(full);
    result = invokePowerShell(join(bundle, 'Verify-Qidu.ps1'), ['-Directory', bundle]); assert.notEqual(result.status, 0); assert.match(result.stderr, /Unexpected or missing/);
    manifest.files = await inventory(bundle, [MANIFEST]); await json(join(bundle, MANIFEST), manifest);
    result = invokePowerShell(join(bundle, 'Verify-Qidu.ps1'), ['-Directory', bundle]); assert.notEqual(result.status, 0); assert.ok(result.stderr.includes('Missing or empty required file: ' + path), result.stderr);
    await writeFile(full, ''); manifest.files = await inventory(bundle, [MANIFEST]); await json(join(bundle, MANIFEST), manifest);
    result = invokePowerShell(join(bundle, 'Verify-Qidu.ps1'), ['-Directory', bundle]); assert.notEqual(result.status, 0); assert.ok(result.stderr.includes('Missing or empty required file: ' + path), result.stderr);
    await writeFile(full, content); manifest.files = await inventory(bundle, [MANIFEST]); await json(join(bundle, MANIFEST), manifest);
  }
  result = invokePowerShell(join(bundle, 'Verify-Qidu.ps1'), ['-Directory', bundle, '-ExpectedManifestSha256', await sha256(join(bundle, MANIFEST))]); assert.equal(result.status, 0, result.stdout + result.stderr);
});
test('original Windows installer fixtures accept upgrades/equality and refuse SemVer downgrades before writing', { skip: process.platform !== 'win32' }, async t => {
  const probe = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(probe.status, 0, probe.stderr); if (probe.stdout.trim() === 'True') { t.skip('Host is elevated: original user-level installer refuses elevation; SemVer helper coverage still runs.'); return; }
  const root = await temporary(t), source = join(root, 'source'), target = join(root, 'installed'), profile = join(root, 'profile');
  for (const folder of [source, target, profile]) await mkdir(folder); await fixture(source); await fixture(target); await writeFile(join(profile, 'library.sqlite'), 'profile-sentinel');
  for (const { previous, next, order } of semverCases) {
    await setFixtureVersion(target, previous); const sourceHash = await setFixtureVersion(source, next), targetHash = await sha256(join(target, MANIFEST));
    const result = invokePowerShell(join(source, 'Install-Qidu.ps1'), ['-Destination', target, '-ExpectedManifestSha256', sourceHash, '-Replace'], { QIDU_DATA_DIR: profile }), context = previous + ' -> ' + next + ': ' + result.stdout + result.stderr;
    if (order < 0) { assert.notEqual(result.status, 0, context); assert.match(result.stderr, /Application downgrade refused/, context); }
    else { assert.equal(result.status, 0, context); const preview = JSON.parse(result.stdout); assert.equal(preview.Preview, true); assert.equal(preview.Version, next); assert.equal(preview.Replace, true); }
    assert.equal(await sha256(join(target, MANIFEST)), targetHash, context); assert.equal(await readFile(join(profile, 'library.sqlite'), 'utf8'), 'profile-sentinel');
  }
});
test('Windows user-level script installs, replaces and uninstalls only explicit isolated program targets', { skip: process.platform !== 'win32' }, async t => {
  const root = await temporary(t), first = join(root, 'first'), second = join(root, 'second'), target = join(root, 'installed'), profile = join(root, 'profile');
  for (const folder of [first, second, profile]) await mkdir(folder); await fixture(first); await fixture(second, '0.2.0'); await writeFile(join(profile, 'library.sqlite'), 'profile-sentinel');
  const firstHash = await sha256(join(first, MANIFEST)), secondHash = await sha256(join(second, MANIFEST));
  const probe = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(probe.status, 0, probe.stderr);
  if (probe.stdout.trim() === 'True') { t.skip('Host is elevated: user-level Apply correctly disallows elevation; fixture apply must run in a non-elevated Windows session.'); return; }
  const env = { ...process.env, QIDU_DATA_DIR: profile };
  function invoke(bundle, filename, args) { return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(bundle, filename), ...args], { encoding: 'utf8', env, timeout: 60000 }); }
  let result = invoke(first, 'Install-Qidu.ps1', ['-Destination', target, '-ExpectedManifestSha256', firstHash]); assert.equal(result.status, 0, result.stdout + result.stderr); await assert.rejects(readFile(join(target, MANIFEST)), /ENOENT/);
  result = invoke(first, 'Install-Qidu.ps1', ['-Destination', target, '-ExpectedManifestSha256', firstHash, '-Apply']); assert.equal(result.status, 0, result.stdout + result.stderr); assert.equal((await validateRelease(target)).manifest.application.version, '0.1.0');
  result = invoke(second, 'Install-Qidu.ps1', ['-Destination', target, '-ExpectedManifestSha256', secondHash, '-Apply']); assert.notEqual(result.status, 0); assert.match(result.stderr, /-Replace/);
  result = invoke(second, 'Install-Qidu.ps1', ['-Destination', target, '-ExpectedManifestSha256', secondHash, '-Replace', '-Apply']); assert.equal(result.status, 0, result.stdout + result.stderr); assert.equal((await validateRelease(target)).manifest.application.version, '0.2.0');
  result = invoke(second, 'Install-Qidu.ps1', ['-Destination', target, '-ExpectedManifestSha256', secondHash, '-Replace', '-Apply']); assert.equal(result.status, 0, result.stdout + result.stderr);
  const replacement = JSON.parse(result.stdout); assert.equal(replacement.Version, '0.2.0'); assert.ok(inside(replacement.PreviousProgram, root)); assert.equal((await validateRelease(replacement.PreviousProgram)).manifest.application.version, '0.2.0'); assert.equal(await readFile(join(profile, 'library.sqlite'), 'utf8'), 'profile-sentinel');
  result = invoke(first, 'Install-Qidu.ps1', ['-Destination', target, '-ExpectedManifestSha256', firstHash, '-Replace', '-Apply']); assert.notEqual(result.status, 0); assert.match(result.stderr, /downgrade/);
  const foreign = join(root, 'foreign'); await mkdir(foreign); await writeFile(join(foreign, 'not-qidu.txt'), 'keep'); result = invoke(first, 'Install-Qidu.ps1', ['-Destination', foreign, '-ExpectedManifestSha256', firstHash, '-Apply']); assert.notEqual(result.status, 0); assert.equal(await readFile(join(foreign, 'not-qidu.txt'), 'utf8'), 'keep');
  result = invoke(second, 'Uninstall-Qidu.ps1', ['-Destination', target, '-ExpectedManifestSha256', secondHash, '-Apply']); assert.equal(result.status, 0, result.stdout + result.stderr); await assert.rejects(readFile(join(target, MANIFEST)), /ENOENT/); assert.equal(await readFile(join(profile, 'library.sqlite'), 'utf8'), 'profile-sentinel');
});
