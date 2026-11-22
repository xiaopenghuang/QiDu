import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, lstat, mkdir, open, readdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createDeflateRaw } from 'node:zlib';
import { Transform } from 'node:stream';
import { once } from 'node:events';

export const MANIFEST = 'release-manifest.json';
// SemVer without build metadata: source and release manifests intentionally reject '+'.
export const QIDU_VERSION_PATTERN = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?$/;
// Observed Electron 45.3.1 Windows x64 payload; executable/version are checked separately.
export const ELECTRON_RUNTIME_FILES = Object.freeze(['icudtl.dat', 'resources.pak', 'chrome_100_percent.pak',
  'chrome_200_percent.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'ffmpeg.dll',
  'd3dcompiler_47.dll', 'dxcompiler.dll', 'electron_wer.dll', 'vk_swiftshader.dll',
  'vk_swiftshader_icd.json', 'vulkan-1.dll', 'locales/en-US.pak', 'locales/zh-CN.pak', 'LICENSE', 'LICENSES.chromium.html']);
export const REQUIRED_FILES = ['Qidu.exe', ...ELECTRON_RUNTIME_FILES, 'resources/app/package.json', 'resources/app/dist/main/index.cjs',
  'resources/app/dist/preload/index.cjs', 'resources/app/dist/renderer/index.html',
  'resources/app/node_modules/pdfjs-dist/package.json', 'resources/app/node_modules/pdfjs-dist/legacy/build/pdf.mjs',
  'resources/app/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
  'resources/app/node_modules/citeproc/package.json', 'resources/app/node_modules/citeproc/citeproc_commonjs.js',
  'resources/app/node_modules/@napi-rs/canvas/package.json', 'resources/app/node_modules/@napi-rs/canvas-win32-x64-msvc/package.json',
  'resources/app/node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node', 'resources/app/node_modules/@napi-rs/canvas-win32-x64-msvc/icudtl.dat',
  'THIRD-PARTY-LICENSES.md', 'RELEASING.md', 'Verify-Qidu.ps1', 'Install-Qidu.ps1', 'Uninstall-Qidu.ps1', 'Qidu.Release.ps1'];
const PRIVATE_FILE = /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|[^/]*\.(?:sqlite(?:-[^/]*)?|db|pem|key))$/i;
const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
export function assertRelativePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || isAbsolute(value) || value.length > 240) throw new Error('Unsafe release path: ' + value);
  for (const part of value.split('/')) {
    if (!part || part === '.' || part === '..' || /[\x00-\x1f<>:"|?*]/.test(part) || /[. ]$/.test(part) || RESERVED.test(part)) throw new Error('Unsafe release path: ' + value);
  }
  return value;
}
export function inside(child, parent) {
  const value = relative(resolve(parent), resolve(child));
  return value === '' || (!value.startsWith('..' + sep) && value !== '..' && !isAbsolute(value));
}
export async function assertNoLinks(path) {
  let current = resolve(path);
  while (true) {
    try { if ((await lstat(current)).isSymbolicLink()) throw new Error('Links/junctions are forbidden: ' + current); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = dirname(current); if (parent === current) break; current = parent;
  }
}
export async function listFiles(root) {
  await assertNoLinks(root); const result = [];
  async function visit(folder, prefix) {
    const entries = await readdir(folder, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const item of entries) {
      const name = assertRelativePath(prefix + item.name), path = join(folder, item.name), stat = await lstat(path);
      if (stat.isSymbolicLink()) throw new Error('Links/junctions are forbidden: ' + path);
      if (stat.isDirectory()) await visit(path, name + '/');
      else if (stat.isFile()) result.push({ path: name, size: stat.size });
      else throw new Error('Special files are forbidden: ' + path);
    }
  }
  await visit(root, ''); return result.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}
export async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
export async function inventory(root, exclude = []) {
  const excluded = new Set(exclude), keys = new Set();
  const files = (await listFiles(root)).filter(file => !excluded.has(file.path));
  for (const file of files) {
    const key = file.path.toLowerCase();
    if (keys.has(key)) throw new Error('Case-insensitive release path collision: ' + file.path);
    if (PRIVATE_FILE.test(file.path)) throw new Error('Private data cannot enter release: ' + file.path);
    keys.add(key); file.sha256 = await sha256(join(root, file.path));
  }
  return files;
}
export async function copyTree(source, target, { omitMaps = false, omitNodeModules = false } = {}) {
  if (inside(target, source) || inside(source, target)) throw new Error('Copy source and destination must not overlap');
  await assertNoLinks(source); await assertNoLinks(target); await mkdir(target, { recursive: true });
  for (const item of await readdir(source, { withFileTypes: true })) {
    assertRelativePath(item.name);
    if (item.name === '.git' || (omitNodeModules && item.name === 'node_modules') || (omitMaps && item.name.endsWith('.map'))) continue;
    const from = join(source, item.name), to = join(target, item.name), stat = await lstat(from);
    if (stat.isSymbolicLink()) throw new Error('Links/junctions are forbidden: ' + from);
    if (stat.isDirectory()) await copyTree(from, to, { omitMaps, omitNodeModules });
    else if (stat.isFile()) {
      if (PRIVATE_FILE.test(item.name)) throw new Error('Private data cannot enter release: ' + from);
      await copyFile(from, to, 1);
    } else throw new Error('Special files are forbidden: ' + from);
  }
}
export async function readJson(path) { return JSON.parse(await readFile(path, 'utf8')); }
function compatible(values, current) {
  if (!values) return true;
  if (!Array.isArray(values) || !values.every(value => typeof value === 'string')) throw new Error('Malformed platform metadata');
  if (values.includes('!' + current)) return false;
  const positive = values.filter(value => !value.startsWith('!'));
  return !positive.length || positive.includes(current);
}
export async function collectDependencies(workspace, rootManifest, lock, platform = 'win32', arch = 'x64') {
  const modules = resolve(workspace, 'node_modules'), receipts = [], omitted = [], seen = new Set();
  if (lock.lockfileVersion !== 3 || !lock.packages) throw new Error('A v3 package lock is required');
  for (const field of ['dependencies', 'optionalDependencies']) {
    if (JSON.stringify(Object.entries(rootManifest[field] ?? {}).sort()) !== JSON.stringify(Object.entries(lock.packages['']?.[field] ?? {}).sort())) throw new Error('Manifest/lock root dependency mismatch: ' + field);
  }
  async function locate(name, parent) {
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name)) throw new Error('Invalid dependency name: ' + name);
    let current = parent;
    while (inside(current, workspace)) {
      const candidate = join(current, 'node_modules', name);
      try { await access(join(candidate, 'package.json')); return candidate; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (resolve(current) === resolve(workspace)) break; current = dirname(current);
    }
    return null;
  }
  async function visit(name, parent, optional) {
    const path = await locate(name, parent);
    if (!path) { if (optional) { omitted.push({ name, reason: 'not-installed', parent: relative(workspace, parent).replaceAll('\\', '/') }); return; } throw new Error('Required production dependency is missing: ' + name); }
    if (!inside(path, modules)) throw new Error('Dependency outside workspace node_modules: ' + path);
    await assertNoLinks(path); const manifest = await readJson(join(path, 'package.json'));
    if (!compatible(manifest.os, platform) || !compatible(manifest.cpu, arch)) {
      if (!optional) throw new Error('Required dependency has incompatible platform: ' + name);
      omitted.push({ name, reason: 'different-platform', version: manifest.version }); return;
    }
    const key = relative(workspace, path).replaceAll('\\', '/');
    if (seen.has(key)) return; seen.add(key);
    if (manifest.name !== name || lock.packages[key]?.version !== manifest.version || lock.packages[key]?.link) throw new Error('Installed dependency/lock mismatch: ' + key);
    receipts.push({ name, version: manifest.version, path: key, source: path });
    const optionalNames = manifest.optionalDependencies ?? {};
    for (const dependency of Object.keys(manifest.dependencies ?? {}).sort()) await visit(dependency, path, Object.hasOwn(optionalNames, dependency));
    for (const dependency of Object.keys(optionalNames).sort()) if (!Object.hasOwn(manifest.dependencies ?? {}, dependency)) await visit(dependency, path, true);
    for (const dependency of Object.keys(manifest.peerDependencies ?? {}).sort()) await visit(dependency, path, manifest.peerDependenciesMeta?.[dependency]?.optional === true);
  }
  // Electron is the copied executable runtime, not its npm downloader/CLI dependency tree.
  const optional = rootManifest.optionalDependencies ?? {};
  for (const name of Object.keys(rootManifest.dependencies ?? {}).sort()) if (name !== 'electron') await visit(name, workspace, Object.hasOwn(optional, name));
  for (const name of Object.keys(optional).sort()) if (name !== 'electron' && !Object.hasOwn(rootManifest.dependencies ?? {}, name)) await visit(name, workspace, true);
  return { packages: receipts.sort((a, b) => a.path.localeCompare(b.path, 'en')), omitted };
}
export async function validateElectronRuntime(root, expectedVersion) {
  await assertNoLinks(root);
  for (const path of ['electron.exe', 'version', ...ELECTRON_RUNTIME_FILES]) {
    await assertNoLinks(join(root, path));
    let stat;
    try { stat = await lstat(join(root, path)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!stat?.isFile() || stat.size <= 0) throw new Error('Required Electron runtime file is missing or empty: ' + path);
  }
  const version = (await readFile(join(root, 'version'), 'utf8')).trim();
  if (version !== expectedVersion) throw new Error('Electron runtime/installed manifest version mismatch.');
  // Read the PE header without executing or importing the Electron npm downloader.
  const executable = await open(join(root, 'electron.exe'), 'r');
  try {
    const dos = Buffer.alloc(64);
    if ((await executable.read(dos, 0, 64, 0)).bytesRead !== 64 || dos.readUInt16LE(0) !== 0x5a4d) throw new Error('Electron executable is not PE.');
    const pe = Buffer.alloc(6);
    if ((await executable.read(pe, 0, 6, dos.readUInt32LE(60))).bytesRead !== 6 || pe.readUInt32LE(0) !== 0x4550 || pe.readUInt16LE(4) !== 0x8664) throw new Error('Only Windows x64 Electron runtimes are accepted.');
  } finally { await executable.close(); }
  return version;
}
export async function validateRelease(root, expectedManifestSha256) {
  await assertNoLinks(root); const manifestPath = join(root, MANIFEST); await assertNoLinks(manifestPath);
  const digest = await sha256(manifestPath);
  if (expectedManifestSha256 && digest !== expectedManifestSha256.toLowerCase()) throw new Error('Release manifest SHA-256 mismatch');
  const manifest = await readJson(manifestPath);
  if (manifest.format !== 'qidu-release' || manifest.formatVersion !== 1 || manifest.application?.name !== 'qidu' ||
      manifest.application?.executable !== 'Qidu.exe' || manifest.application?.entry !== 'resources/app/dist/main/index.cjs' ||
      manifest.application?.dataIdentity !== 'qidu' || manifest.runtime?.platform !== 'win32' || manifest.runtime?.arch !== 'x64' ||
      !QIDU_VERSION_PATTERN.test(manifest.application?.version ?? '')) throw new Error('Not a supported Qidu Windows release');
  if (!Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > 20000) throw new Error('Malformed release file inventory');
  const expected = new Map();
  for (const file of manifest.files) {
    assertRelativePath(file.path); const key = file.path.toLowerCase();
    if (key === MANIFEST.toLowerCase() || expected.has(key) || PRIVATE_FILE.test(file.path) || !Number.isSafeInteger(file.size) || file.size < 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('Malformed release file entry: ' + file.path);
    expected.set(key, file);
  }
  for (const path of REQUIRED_FILES) {
    const file = expected.get(path.toLowerCase());
    if (!file || file.size <= 0) throw new Error('Required release file is missing or empty: ' + path);
  }
  const actual = await inventory(root, [MANIFEST]);
  if (actual.length !== expected.size) throw new Error('Unexpected or missing release files');
  for (const file of actual) {
    const recorded = expected.get(file.path.toLowerCase());
    if (!recorded || file.path !== recorded.path || file.size !== recorded.size || file.sha256 !== recorded.sha256) throw new Error('Release file integrity mismatch: ' + file.path);
  }
  const app = await readJson(join(root, 'resources/app/package.json'));
  if (app.name !== 'qidu' || app.version !== manifest.application.version || app.main !== 'dist/main/index.cjs' || app.productName) throw new Error('Runtime application identity mismatch');
  return { manifest, manifestSha256: digest, fileCount: actual.length, bytes: actual.reduce((sum, file) => sum + file.size, 0) };
}
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0;
});
function updateCrc(crc, bytes) { for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8); return crc >>> 0; }
export async function writeZip(root, destination, prefix) {
  assertRelativePath(prefix); await assertNoLinks(root); await assertNoLinks(destination);
  const files = await listFiles(root);
  if (files.length > 65535) throw new Error('ZIP entry limit exceeded');
  const stream = createWriteStream(destination, { flags: 'wx' }), directory = []; let offset = 0;
  let outputError; stream.on('error', error => { outputError = error; });
  async function write(bytes) {
    if (outputError) throw outputError;
    if (offset + bytes.length > 0xffffffff) throw new Error('ZIP64 is required for this release size');
    offset += bytes.length; if (!stream.write(bytes)) await once(stream, 'drain');
  }
  try {
    for (const file of files) {
      const name = Buffer.from(assertRelativePath(prefix + '/' + file.path), 'utf8'), start = offset;
      if (name.length > 65535 || file.size > 0xffffffff) throw new Error('ZIP64 file limit exceeded');
      const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x808, 6);
      header.writeUInt16LE(8, 8); header.writeUInt16LE(33, 12); header.writeUInt16LE(name.length, 26);
      await write(header); await write(name); let crc = 0xffffffff, size = 0, compressed = 0;
      const measure = new Transform({ transform(chunk, encoding, callback) { crc = updateCrc(crc, chunk); size += chunk.length; callback(null, chunk); } });
      const source = createReadStream(join(root, file.path)), deflate = createDeflateRaw({ level: 6 });
      source.on('error', error => deflate.destroy(error)); measure.on('error', error => deflate.destroy(error));
      source.pipe(measure).pipe(deflate);
      try { for await (const chunk of deflate) { compressed += chunk.length; await write(chunk); } }
      finally { source.destroy(); measure.destroy(); deflate.destroy(); }
      if (size !== file.size || compressed > 0xffffffff) throw new Error('File changed during ZIP creation: ' + file.path);
      crc = (crc ^ 0xffffffff) >>> 0;
      const descriptor = Buffer.alloc(16); descriptor.writeUInt32LE(0x08074b50); descriptor.writeUInt32LE(crc, 4); descriptor.writeUInt32LE(compressed, 8); descriptor.writeUInt32LE(size, 12); await write(descriptor);
      const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x808, 8);
      central.writeUInt16LE(8, 10); central.writeUInt16LE(33, 14); central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed, 20); central.writeUInt32LE(size, 24);
      central.writeUInt16LE(name.length, 28); central.writeUInt32LE(start, 42); directory.push(Buffer.concat([central, name]));
    }
    const start = offset; for (const entry of directory) await write(entry);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(offset - start, 12); end.writeUInt32LE(start, 16);
    await write(end); stream.end(); await once(stream, 'close'); if (outputError) throw outputError;
  } catch (error) { stream.destroy(); throw error; }
  return { entries: files.length, bytes: offset, sha256: await sha256(destination) };
}
