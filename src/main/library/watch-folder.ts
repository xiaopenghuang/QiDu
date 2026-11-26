import { existsSync, lstatSync, readdirSync, readFileSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { ImportReport } from '../../shared/contracts';
import type { WatchFolderEvent, WatchFolderPatch, WatchFolderSettings } from '../../shared/watch-folder';

export interface WatchFolderDeps {
  importFiles(filePaths: string[], collectionId: string | null): Promise<ImportReport>;
  onImported?(event: WatchFolderEvent): void;
  stabilityMs?: number;
  pollIntervalMs?: number;
}

interface StoredConfig {
  enabled: boolean;
  folderPath: string;
  collectionId: string | null;
}

const DEFAULT_STABILITY_MS = 600;
const DEFAULT_POLL_MS = 15_000;
const MAX_BATCH_PER_SCAN = 20;

export class WatchFolderService {
  private readonly configPath: string;
  private readonly deps: WatchFolderDeps;
  private readonly stabilityMs: number;
  private readonly pollIntervalMs: number;
  private config: StoredConfig = { enabled: false, folderPath: '', collectionId: null };
  private autoImportedCount = 0;
  private lastImportedAt: string | null = null;
  private lastError: string | null = null;
  private watcher: FSWatcher | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private scanning = false;
  private pendingRescan = false;
  private stopped = false;
  private readonly processed = new Map<string, string>(); // path -> `${size}:${mtimeMs}`

  constructor(dataDir: string, deps: WatchFolderDeps) {
    this.configPath = join(dataDir, 'watch-folder.json');
    this.deps = deps;
    this.stabilityMs = deps.stabilityMs ?? DEFAULT_STABILITY_MS;
    this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_MS;
    this.loadConfig();
  }

  private loadConfig(): void {
    try {
      if (!existsSync(this.configPath)) return;
      const raw = JSON.parse(readFileSync(this.configPath, 'utf8')) as Partial<StoredConfig>;
      this.config = {
        enabled: raw.enabled === true,
        folderPath: typeof raw.folderPath === 'string' ? raw.folderPath.trim().slice(0, 1024) : '',
        collectionId: typeof raw.collectionId === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(raw.collectionId) ? raw.collectionId : null,
      };
    } catch {
      this.config = { enabled: false, folderPath: '', collectionId: null };
    }
  }

  private saveConfig(): void {
    try {
      writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
    } catch { /* ignore persistence failure on read-only path */ }
  }

  settings(): WatchFolderSettings {
    return {
      enabled: this.config.enabled,
      folderPath: this.config.folderPath,
      collectionId: this.config.collectionId,
      autoImportedCount: this.autoImportedCount,
      lastImportedAt: this.lastImportedAt,
      lastError: this.lastError,
    };
  }

  updateSettings(patch: WatchFolderPatch): WatchFolderSettings {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('监听文件夹配置无效');
    }
    const next: StoredConfig = { ...this.config };
    if (typeof patch.folderPath === 'string') {
      const clean = patch.folderPath.trim().slice(0, 1024);
      if (clean) {
        const resolved = resolve(clean);
        if (!existsSync(resolved) || lstatSync(resolved).isSymbolicLink() || !lstatSync(resolved).isDirectory()) {
          throw new Error('监听路径必须是存在的普通文件夹');
        }
        if (resolved !== next.folderPath) this.processed.clear();
        next.folderPath = resolved;
      } else {
        next.folderPath = '';
        next.enabled = false;
        this.processed.clear();
      }
    }
    if (patch.collectionId !== undefined) {
      if (patch.collectionId !== null && (typeof patch.collectionId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(patch.collectionId))) {
        throw new Error('目标专题标识无效');
      }
      next.collectionId = patch.collectionId;
    }
    if (typeof patch.enabled === 'boolean') {
      if (patch.enabled && !next.folderPath) {
        throw new Error('请先选择需要监听的本地文件夹');
      }
      next.enabled = patch.enabled;
    }

    this.config = next;
    this.lastError = null;
    this.saveConfig();
    this.restartWatcher();
    return this.settings();
  }

  start(): void {
    this.stopped = false;
    this.restartWatcher();
  }

  stop(): void {
    this.stopped = true;
    this.teardownWatcher();
  }

  private teardownWatcher(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.watcher) {
      try { this.watcher.close(); } catch { /* ignore */ }
      this.watcher = null;
    }
  }

  private restartWatcher(): void {
    this.teardownWatcher();
    if (this.stopped || !this.config.enabled || !this.config.folderPath) return;

    const targetDir = this.config.folderPath;
    if (!existsSync(targetDir) || lstatSync(targetDir).isSymbolicLink() || !lstatSync(targetDir).isDirectory()) {
      this.lastError = '监听文件夹不存在或不可访问';
      return;
    }

    try {
      this.watcher = watch(targetDir, { persistent: false }, (_eventType, filename) => {
        if (this.stopped) return;
        if (filename && extname(String(filename)).toLowerCase() !== '.pdf') return;
        this.scheduleScan();
      });
      this.watcher.on('error', err => {
        this.lastError = err instanceof Error ? err.message : '监听文件夹异常';
      });
    } catch (cause) {
      this.lastError = cause instanceof Error ? cause.message : '无法启动文件夹监听';
    }

    if (this.pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => {
        if (!this.stopped) void this.scanNow();
      }, this.pollIntervalMs);
      this.pollTimer.unref?.();
    }

    this.scheduleScan();
  }

  private scheduleScan(): void {
    if (this.stopped) return;
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.scanNow();
    }, Math.max(120, this.stabilityMs));
  }

  async scanNow(): Promise<WatchFolderEvent | null> {
    if (this.stopped || !this.config.enabled || !this.config.folderPath) return null;
    if (this.scanning) {
      this.pendingRescan = true;
      return null;
    }
    const targetDir = this.config.folderPath;
    if (!existsSync(targetDir)) return null;

    this.scanning = true;
    try {
      const entries = readdirSync(targetDir);
      const candidates: Array<{ fullPath: string; size: number; mtimeMs: number }> = [];
      for (const name of entries) {
        if (extname(name).toLowerCase() !== '.pdf') continue;
        const fullPath = join(targetDir, name);
        try {
          const ls = lstatSync(fullPath);
          if (ls.isSymbolicLink() || !ls.isFile() || ls.size < 8) continue;
          const stamp = `${ls.size}:${Math.floor(ls.mtimeMs)}`;
          if (this.processed.get(fullPath) === stamp) continue;
          candidates.push({ fullPath, size: ls.size, mtimeMs: ls.mtimeMs });
          if (candidates.length >= MAX_BATCH_PER_SCAN) break;
        } catch { /* file may still be moving */ }
      }

      if (candidates.length === 0) return null;

      // Wait briefly and verify each file's size is stable (not mid-download)
      if (this.stabilityMs > 0) {
        await new Promise<void>(r => setTimeout(r, this.stabilityMs));
      }
      if (this.stopped || !this.config.enabled || this.config.folderPath !== targetDir) return null;

      const readyPaths: string[] = [];
      for (const item of candidates) {
        try {
          const st = statSync(item.fullPath);
          if (!st.isFile() || st.size !== item.size || st.size < 8) continue;
          readyPaths.push(item.fullPath);
          this.processed.set(item.fullPath, `${st.size}:${Math.floor(st.mtimeMs)}`);
        } catch { /* disappeared or locked */ }
      }

      if (readyPaths.length === 0) return null;

      const report = await this.deps.importFiles(readyPaths, this.config.collectionId);
      const event: WatchFolderEvent = {
        imported: report.imported,
        duplicates: report.duplicates,
        errors: report.errors,
        folderPath: targetDir,
      };
      if (report.imported > 0) {
        this.autoImportedCount += report.imported;
        this.lastImportedAt = new Date().toISOString();
        this.lastError = null;
        this.deps.onImported?.(event);
      } else if (report.errors.length > 0) {
        this.lastError = report.errors[0];
      }
      return event;
    } catch (cause) {
      this.lastError = cause instanceof Error ? cause.message : '自动导入失败';
      return null;
    } finally {
      this.scanning = false;
      if (this.pendingRescan && !this.stopped) {
        this.pendingRescan = false;
        this.scheduleScan();
      }
    }
  }
}
