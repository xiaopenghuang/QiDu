import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { basename, extname, isAbsolute } from 'node:path';
import { setImmediate as yieldToMain } from 'node:timers/promises';
import type { ImportOptions, ImportProgress, ImportReport } from '../../shared/contracts';

/** Held until the entire batch settles, including a requested cancellation. */
export class FileOperationGate {
  private active = false;
  get busy(): boolean { return this.active; }
  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active) throw new Error('文件操作正在进行，请稍后重试');
    this.active = true;
    try { return await work(); } finally { this.active = false; }
  }
}

function pathsFrom(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10000) throw new Error('请选择 1 至 10000 个 PDF 文件');
  return value.map((path: unknown) => {
    if (typeof path !== 'string' || path.length > 32768 || path.includes('\0') || !isAbsolute(path)) throw new Error('导入文件路径无效');
    return path;
  });
}
function assertPdfFile(path: string): void {
  if (extname(path).toLowerCase() !== '.pdf') throw new Error('请选择 PDF 文件');
  // Reject folders and links; do not pass devices or arbitrary filesystem entries to readFileSync.
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('请选择常规 PDF 文件');
}
function copyReport(report: ImportReport): ImportReport {
  return { ...report, errors: [...report.errors], paperIds: [...(report.paperIds ?? [])], ...(report.warnings ? { warnings: [...report.warnings] } : {}) };
}

interface BatchDependencies {
  validateOptions?(options: ImportOptions): void;
  importOne(path: string, options: ImportOptions): ImportReport;
  enqueue?(paperId: string, online: boolean): void;
  yieldToMain?(): Promise<void>;
}

/** Each synchronous file import commits independently; cancellation never rolls back committed papers. */
export class ImportBatchRunner {
  private progress: ImportProgress | null = null;
  private cancelRequested = false;
  constructor(private readonly dependencies: BatchDependencies) {}

  snapshot(): ImportProgress | null {
    return this.progress ? { ...this.progress, report: copyReport(this.progress.report) } : null;
  }
  cancel(batchId: string): void {
    if (this.progress?.state === 'running' && this.progress.batchId === batchId) this.cancelRequested = true;
  }
  async run(value: unknown, options: ImportOptions = {}): Promise<ImportReport> {
    if (this.progress?.state === 'running') throw new Error('已有 PDF 正在导入');
    const paths = pathsFrom(value);
    const batchId = options.batchId ?? randomUUID();
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(batchId)) throw new Error('导入批次标识无效');
    // Control-only batchId must never reach the strict library options validator.
    const libraryOptions: ImportOptions = { collectionId: options.collectionId ?? null, online: options.online !== false };
    this.dependencies.validateOptions?.(libraryOptions);
    const report: ImportReport = { imported: 0, duplicates: 0, errors: [], paperIds: [], total: paths.length, processed: 0, cancelled: false };
    this.cancelRequested = false;
    const progress: ImportProgress = { batchId, state: 'running', total: paths.length, processed: 0, current: basename(paths[0]), report };
    this.progress = progress;
    const yieldMain = this.dependencies.yieldToMain ?? yieldToMain;
    try {
      // Give the renderer a chance to observe/cancel even before the first file.
      await yieldMain();
      for (const path of paths) {
        if (this.cancelRequested) break;
        progress.current = basename(path);
        try {
          assertPdfFile(path);
          const one = this.dependencies.importOne(path, libraryOptions);
          report.imported += one.imported; report.duplicates += one.duplicates;
          report.errors.push(...one.errors); report.paperIds!.push(...(one.paperIds ?? []));
          if (one.warnings?.length) (report.warnings ??= []).push(...one.warnings);
          if (one.recognized !== undefined) report.recognized = (report.recognized ?? 0) + one.recognized;
          if (one.enriched !== undefined) report.enriched = (report.enriched ?? 0) + one.enriched;
          for (const paperId of one.paperIds ?? []) {
            try { this.dependencies.enqueue?.(paperId, libraryOptions.online !== false); }
            catch { (report.warnings ??= []).push(basename(path) + ': 已导入，自动识别未启动，请稍后重试'); }
          }
        } catch {
          // Neither platform fs errors nor unexpected importer exceptions may leak absolute paths.
          report.errors.push(basename(path) + ': 文件不是常规 PDF，或读取、存储失败');
        }
        progress.processed++; report.processed = progress.processed;
        await yieldMain();
      }
    } finally {
      report.cancelled = this.cancelRequested && progress.processed < progress.total;
      progress.state = report.cancelled ? 'cancelled' : 'completed';
      progress.current = '';
    }
    return copyReport(report);
  }
}
