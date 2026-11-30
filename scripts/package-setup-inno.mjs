/**
 * Compiles a standalone Windows graphical installer (`Qidu-Setup-<version>-win32-x64-<label>.exe`)
 * from an already-verified offline release directory using local Inno Setup 6 (`ISCC.exe`).
 *
 * Usage:
 *   node scripts/package-setup-inno.mjs --release release/qidu-0.1.0-win32-x64-20261130-r1 [--iscc "G:\\Inno Setup 6\\ISCC.exe"]
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    release: { type: 'string' },
    iscc: { type: 'string' },
    output: { type: 'string' },
    help: { type: 'boolean' },
  },
  strict: true,
});

if (values.help || !values.release) {
  console.log('Usage: node scripts/package-setup-inno.mjs --release release/<release-folder> [--output <dir>] [--iscc <path-to-ISCC.exe>]');
  process.exit(values.help ? 0 : 1);
}

if (process.platform !== 'win32') {
  throw new Error('Inno Setup packaging requires Windows.');
}

function findIscc(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.INNO_SETUP_ISCC,
    'G:\\Inno Setup 6\\ISCC.exe',
    'D:\\Inno Setup 6\\ISCC.exe',
    'E:\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('未找到 Inno Setup 6 编译器（ISCC.exe），请通过 --iscc 参数指定路径。');
}

async function sha256File(filePath) {
  return new Promise((res, rej) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => res(hash.digest('hex')));
    stream.on('error', rej);
  });
}

const isccExe = findIscc(values.iscc);
const releaseDir = resolve(workspace, values.release);
const receiptPath = join(releaseDir, 'package-result.json');
if (!existsSync(receiptPath)) {
  throw new Error(`未找到发布回执：${receiptPath}`);
}

const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
const bundleDir = resolve(receipt.bundle);
if (!existsSync(join(bundleDir, 'Qidu.exe'))) {
  throw new Error(`未找到有效程序目录：${bundleDir}`);
}

const releaseName = basename(releaseDir);
const outputDir = values.output ? resolve(workspace, values.output) : releaseDir;
const outputBaseFilename = releaseName.replace(/^qidu-/, 'Qidu-Setup-');
const issPath = join(workspace, 'scripts/inno/qidu.iss');
const iconPath = join(workspace, 'assets/icons/qidu-icon.ico');

// Ensure qidu.iss is written with UTF-8 BOM so Inno Setup 6 parses Chinese messages cleanly
const issRaw = await readFile(issPath, 'utf8');
if (!issRaw.startsWith('\uFEFF')) {
  await writeFile(issPath, '\uFEFF' + issRaw, 'utf8');
}

console.log(`Using Inno Setup compiler: ${isccExe}`);
console.log(`Compiling ${outputBaseFilename}.exe from ${bundleDir} -> ${outputDir}...`);

execFileSync(
  isccExe,
  [
    `/DAppVersion=${receipt.version}`,
    `/DSourceDir=${bundleDir}`,
    `/DIconPath=${iconPath}`,
    `/DOutputDir=${outputDir}`,
    `/DOutputBaseFilename=${outputBaseFilename}`,
    issPath,
  ],
  { stdio: 'inherit' },
);

const setupExePath = join(outputDir, `${outputBaseFilename}.exe`);
if (!existsSync(setupExePath)) {
  throw new Error(`编译完成但未找到输出安装程序：${setupExePath}`);
}

const setupSha256 = await sha256File(setupExePath);
const setupBytes = statSync(setupExePath).size;
const result = {
  built: true,
  version: receipt.version,
  compiler: isccExe,
  setupExe: setupExePath,
  setupBytes,
  setupMB: Number((setupBytes / 1024 / 1024).toFixed(1)),
  setupSha256,
  sourceManifestSha256: receipt.manifestSha256,
};

await writeFile(join(releaseDir, 'setup-result.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(result, null, 2));
