import { cpSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { QiduStorageInfo } from '../../shared/agent';

const POINTER_FILENAME = 'storage-config.json';
const DATA_ENTRIES_TO_MIGRATE = [
  'library',
  'agent.sqlite',
  'agent.sqlite-wal',
  'agent.sqlite-shm',
  'translation.sqlite',
  'translation.sqlite-wal',
  'translation.sqlite-shm',
  'research.sqlite',
  'research.sqlite-wal',
  'research.sqlite-shm',
  'metadata-provider-cache.sqlite',
  'metadata-provider-cache.sqlite-wal',
  'metadata-provider-cache.sqlite-shm',
  'watch-folder.json',
] as const;

export function isOnWindowsSystemDrive(dirPath: string): boolean {
  if (process.platform !== 'win32') return false;
  const sysDrive = (process.env.SystemDrive || 'C:').replace(/[\\/]+$/, '').toUpperCase();
  const normalized = resolve(dirPath).toUpperCase();
  return normalized.startsWith(sysDrive + '\\') || normalized === sysDrive;
}

function sameNormalizedPath(a: string, b: string): boolean {
  const ra = resolve(a).replace(/[\\/]+$/, '');
  const rb = resolve(b).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function isNestedPath(parent: string, child: string): boolean {
  const rp = resolve(parent).replace(/[\\/]+$/, '') + sep;
  const rc = resolve(child).replace(/[\\/]+$/, '');
  if (process.platform === 'win32') {
    return rc.toLowerCase().startsWith(rp.toLowerCase());
  }
  return rc.startsWith(rp);
}

/**
 * Read the tiny storage-config.json pointer in pointerDir.
 * Returns null if no valid custom directory is configured.
 */
export function readConfiguredDataDir(pointerDir: string): string | null {
  try {
    const file = join(pointerDir, POINTER_FILENAME);
    if (!existsSync(file)) return null;
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { dataDir?: unknown };
    if (typeof parsed?.dataDir !== 'string') return null;
    const candidate = parsed.dataDir.trim();
    if (!candidate || !isAbsolute(candidate)) return null;
    return resolve(candidate);
  } catch {
    return null;
  }
}

/**
 * Determine the active data directory at startup.
 * If QIDU_DATA_DIR is set (tests / portable dev), never consult the pointer file.
 */
export function resolveStartupDataDir(defaultUserDataDir: string, envOverride?: string): {
  pointerDir: string;
  activeDataDir: string;
  configuredDataDir: string | null;
} {
  const pointerDir = resolve(defaultUserDataDir);
  if (envOverride && envOverride.trim()) {
    const forced = resolve(envOverride.trim());
    return { pointerDir, activeDataDir: forced, configuredDataDir: null };
  }
  const configured = readConfiguredDataDir(pointerDir);
  if (configured) {
    try {
      mkdirSync(configured, { recursive: true });
      return { pointerDir, activeDataDir: configured, configuredDataDir: configured };
    } catch {
      // Fallback safely to default userData if the removable/external drive is currently offline.
      return { pointerDir, activeDataDir: pointerDir, configuredDataDir: configured };
    }
  }
  return { pointerDir, activeDataDir: pointerDir, configuredDataDir: null };
}

export function buildStorageInfo(pointerDir: string, activeDataDir: string, envOverride?: string): QiduStorageInfo {
  const configuredDataDir = envOverride && envOverride.trim() ? null : readConfiguredDataDir(pointerDir);
  const restartRequired = Boolean(configuredDataDir && !sameNormalizedPath(configuredDataDir, activeDataDir));
  return {
    pointerDir: resolve(pointerDir),
    activeDataDir: resolve(activeDataDir),
    configuredDataDir,
    isSystemDrive: isOnWindowsSystemDrive(activeDataDir),
    restartRequired,
  };
}

/**
 * Point Qidu's heavy data storage (library PDFs + SQLite DBs) to a user-chosen folder (ideally non-C:).
 * Safely copies existing data files if the target does not already hold a Qidu library, never deleting originals.
 */
export function configureDataStorageDir(
  pointerDir: string,
  activeDataDir: string,
  targetDirRaw: string,
): { info: QiduStorageInfo; copiedEntries: number } {
  const trimmed = typeof targetDirRaw === 'string' ? targetDirRaw.trim() : '';
  if (!trimmed || !isAbsolute(trimmed)) {
    throw new Error('请选择有效的绝对路径文件夹');
  }
  const targetDir = resolve(trimmed);
  if (sameNormalizedPath(targetDir, activeDataDir)) {
    return { info: buildStorageInfo(pointerDir, activeDataDir), copiedEntries: 0 };
  }
  if (isNestedPath(activeDataDir, targetDir) || isNestedPath(targetDir, activeDataDir)) {
    throw new Error('目标目录不能与当前数据目录互相嵌套，请选择独立的文件夹');
  }

  mkdirSync(targetDir, { recursive: true });
  const stat = statSync(targetDir);
  if (!stat.isDirectory()) throw new Error('所选路径不是有效文件夹');

  // Verify writability before modifying pointer
  const probePath = join(targetDir, '.qidu-write-probe');
  writeFileSync(probePath, 'ok', 'utf8');
  try {
    // Copy existing Qidu data entries only if destination doesn't already have a library/DB
    const targetHasLibrary = existsSync(join(targetDir, 'library'));
    let copiedEntries = 0;
    if (!targetHasLibrary) {
      for (const entry of DATA_ENTRIES_TO_MIGRATE) {
        const src = join(activeDataDir, entry);
        const dst = join(targetDir, entry);
        if (!existsSync(src) || existsSync(dst)) continue;
        cpSync(src, dst, { recursive: true, force: false, errorOnExist: false });
        copiedEntries++;
      }
    }
    mkdirSync(pointerDir, { recursive: true });
    writeFileSync(
      join(pointerDir, POINTER_FILENAME),
      JSON.stringify({ dataDir: targetDir, updatedAt: new Date().toISOString() }, null, 2),
      'utf8',
    );
    return {
      info: buildStorageInfo(pointerDir, activeDataDir),
      copiedEntries,
    };
  } finally {
    try {
      if (existsSync(probePath)) {
        unlinkSync(probePath);
      }
    } catch { /* ignore */ }
  }
}
