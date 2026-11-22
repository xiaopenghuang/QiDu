import { execFileSync } from 'node:child_process';
import { copyFile, lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MANIFEST, QIDU_VERSION_PATTERN, assertNoLinks, assertRelativePath, collectDependencies, copyTree, inside, inventory, listFiles, readJson, sha256, validateElectronRuntime, validateRelease, writeZip } from './package-release-lib.mjs';
import { powershellScripts } from './package-powershell.mjs';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { label: { type: 'string' }, 'confirm-build': { type: 'boolean' }, 'electron-dist': { type: 'string' }, help: { type: 'boolean' } }, strict: true });
if (values.help) {
  console.log('node scripts/package-windows.mjs --label <unique-build-id> --confirm-build [--electron-dist <local-runtime-directory>]');
  console.log('Consumes a frozen successful build; never runs a build, downloads dependencies, launches Electron or touches userData.');
} else {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This release assembler requires a Windows x64 host.');
  if (!values['confirm-build']) throw new Error('Freeze source/dependencies and run check/test/build, then pass --confirm-build.');
  if (!values.label || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(values.label)) throw new Error('A unique lower-case --label is required (maximum 48 characters).');
  const manifest = await readJson(join(workspace, 'package.json')), lock = await readJson(join(workspace, 'package-lock.json'));
  if (manifest.name !== 'qidu' || !QIDU_VERSION_PATTERN.test(manifest.version)) throw new Error('Unexpected source application identity/version.');
  const electronPackage = await readJson(join(workspace, 'node_modules/electron/package.json'));
  if (electronPackage.version !== manifest.dependencies?.electron || electronPackage.version !== lock.packages?.['node_modules/electron']?.version) throw new Error('Electron manifest/lock/install version mismatch.');
  const runtime = resolve(values['electron-dist'] ?? join(workspace, 'node_modules/electron/dist')); await assertNoLinks(runtime);
  const runtimeVersion = await validateElectronRuntime(runtime, electronPackage.version);
  const closure = await collectDependencies(workspace, manifest, lock);
  for (const name of ['pdfjs-dist', '@napi-rs/canvas', '@napi-rs/canvas-win32-x64-msvc']) if (!closure.packages.some(pkg => pkg.name === name)) throw new Error('Required PDF/native runtime package missing: ' + name);
  const dist = join(workspace, 'dist'); await assertNoLinks(dist);
  for (const path of ['main/index.cjs', 'preload/index.cjs', 'renderer/index.html']) if (!(await lstat(join(dist, path))).isFile()) throw new Error('Built entry missing: ' + path);
  const pdfPackage = closure.packages.find(pkg => pkg.name === 'pdfjs-dist');
  for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
    const source = await inventory(join(pdfPackage.source, folder)), built = await inventory(join(dist, 'renderer/pdf-assets', folder));
    if (JSON.stringify(source) !== JSON.stringify(built)) throw new Error('Built PDF assets differ from dependency: ' + folder);
  }
  if (!(await listFiles(join(dist, 'renderer/assets'))).some(file => /(^|\/)pdf\.worker[^/]*\.mjs$/.test(file.path))) throw new Error('Renderer PDF worker is missing.');
  // Required notices are supplied by the citation/dependency integration; no silent omission.
  const notices = join(workspace, 'docs/THIRD-PARTY-LICENSES.md'); await assertNoLinks(notices); await readFile(notices);
  const name = assertRelativePath('qidu-' + manifest.version + '-win32-x64-' + values.label), releases = join(workspace, 'release');
  await assertNoLinks(releases); await mkdir(releases, { recursive: true });
  const destination = join(releases, name); if (!inside(destination, releases)) throw new Error('Output escaped workspace release directory.');
  await mkdir(destination); // No recursive/existing version directory is ever reused.
  const bundle = join(destination, name); await mkdir(bundle);
  console.log('Assembling new release: ' + destination);
  await copyTree(runtime, bundle);
  await rename(join(bundle, 'electron.exe'), join(bundle, 'Qidu.exe'));
  const defaultApp = join(bundle, 'resources/default_app.asar');
  try { await unlink(defaultApp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const appRoot = join(bundle, 'resources/app'); await mkdir(appRoot);
  await copyTree(dist, join(appRoot, 'dist'), { omitMaps: true });
  for (const pkg of closure.packages) await copyTree(pkg.source, join(appRoot, pkg.path), { omitMaps: true, omitNodeModules: true });
  const runtimeManifest = { name: 'qidu', version: manifest.version, private: true, type: 'module', main: 'dist/main/index.cjs', description: manifest.description, dependencies: Object.fromEntries(closure.packages.filter(pkg => !pkg.path.slice('node_modules/'.length).includes('/node_modules/')).map(pkg => [pkg.name, pkg.version])) };
  await writeFile(join(appRoot, 'package.json'), JSON.stringify(runtimeManifest, null, 2) + '\n', { flag: 'wx' });
  await copyFile(notices, join(bundle, 'THIRD-PARTY-LICENSES.md'), 1);
  await copyFile(join(workspace, 'docs/RELEASING.md'), join(bundle, 'RELEASING.md'), 1);
  for (const [filename, content] of Object.entries(powershellScripts)) await writeFile(join(bundle, filename), content.replaceAll('\n', '\r\n'), { flag: 'wx' });
  const files = await inventory(bundle), git = args => execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim();
  const sourceState = { commit: git(['rev-parse', 'HEAD']), dirty: git(['status', '--porcelain', '--untracked-files=normal']) };
  const releaseManifest = { format: 'qidu-release', formatVersion: 1, createdAt: new Date().toISOString(), label: values.label,
    application: { name: 'qidu', displayName: '栖读', version: manifest.version, executable: 'Qidu.exe', entry: 'resources/app/dist/main/index.cjs', dataIdentity: 'qidu' },
    runtime: { electron: runtimeVersion, platform: 'win32', arch: 'x64', originalExecutableSha256: await sha256(join(runtime, 'electron.exe')) },
    build: { explicitlyConfirmed: true, source: sourceState, packageLockSha256: await sha256(join(workspace, 'package-lock.json')), signed: false, autoUpdate: false },
    dependencies: closure.packages.map(({ name, version, path }) => ({ name, version, path })), omittedOptionalDependencies: closure.omitted, files };
  await writeFile(join(bundle, MANIFEST), JSON.stringify(releaseManifest, null, 2) + '\n', { flag: 'wx' });
  const verified = await validateRelease(bundle);
  const zipPath = join(destination, name + '.zip'), zip = await writeZip(bundle, zipPath, name);
  // Recheck source directory after compression; a concurrent mutation cannot pass unnoticed.
  await validateRelease(bundle, verified.manifestSha256);
  await writeFile(join(destination, 'SHA256SUMS.txt'), zip.sha256 + '  ' + name + '.zip\n' + verified.manifestSha256 + '  ' + name + '/' + MANIFEST + '\n', { flag: 'wx' });
  const receipt = { packaged: true, version: manifest.version, electron: runtimeVersion, bundle, zip: zipPath, zipSha256: zip.sha256, manifestSha256: verified.manifestSha256, files: verified.fileCount, unpackedBytes: verified.bytes, zipBytes: zip.bytes, signed: false, nativeApplicationTested: false, installerTested: false };
  await writeFile(join(destination, 'package-result.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify(receipt, null, 2));
}
