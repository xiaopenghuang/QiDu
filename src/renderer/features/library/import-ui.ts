import type { Collection, ImportProgress, ImportReport } from '../../../shared/contracts';
import { PAPER_DRAG_TYPE } from './library-selection';

type DragTransfer = Pick<DataTransfer, 'types' | 'files'>;

/** Protected dragover data exposes types but not necessarily the FileList yet. */
export function isExternalFileDrag(transfer: DragTransfer | null, localDrag = false): boolean {
  return !!transfer && !localDrag && !transfer.types.includes(PAPER_DRAG_TYPE)
    && (transfer.types.includes('Files') || transfer.files.length > 0);
}

export function partitionDroppedPdfs(files: readonly File[]): { files: File[]; errors: string[] } {
  const accepted: File[] = []; const errors: string[] = [];
  for (const file of files) {
    if (!/\.pdf$/i.test(file.name)) errors.push(file.name + '：仅支持本地 PDF 文件，不支持文件夹或其他格式。');
    else if (!file.size) errors.push(file.name + '：文件为空或是文件夹，未导入。');
    else accepted.push(file);
  }
  if (!files.length) errors.push('未找到本地文件。请从文件管理器拖入 PDF，不支持网页链接。');
  return { files: accepted, errors };
}

export function importCollectionId(filter: string, targetId: string | undefined, collections: readonly Collection[]): string | null {
  const id = targetId ?? (filter.startsWith('collection:') ? filter.slice(11) : undefined);
  return id && collections.some(collection => collection.id === id) ? id : null;
}

export interface ImportDropContext {
  reading: boolean; busy: boolean; saving: boolean; modal: boolean; targetBlocked: boolean; inDropZone: boolean;
}
export function importDropBlockReason(context: ImportDropContext): string | null {
  if (context.reading) return '阅读中不会导入文件，请返回文献库后重试。';
  if (context.modal) return '请先关闭设置或对话框，再拖入 PDF。';
  if (context.busy || context.saving) return '正在处理或保存，请等待当前任务结束后再导入。';
  if (context.targetBlocked) return '此位置不接受文件，请将 PDF 拖到文献列表或目标专题。';
  if (!context.inDropZone) return '请将 PDF 拖到文献列表或目标专题；也可使用“导入 PDF”。';
  return null;
}

/** Capture on window: even rejected files/URLs cannot navigate the desktop shell. */
export function attachExternalDropGuard(target: EventTarget, handlers: {
  over(event: DragEvent): void; drop(event: DragEvent): void; leave(): void;
}): () => void {
  let localDrag = false;
  const start = () => { localDrag = true; };
  const end = () => { localDrag = false; handlers.leave(); };
  const isInternal = (event: DragEvent) => localDrag || !!event.dataTransfer?.types.includes(PAPER_DRAG_TYPE);
  const over: EventListener = raw => {
    const event = raw as DragEvent;
    if (isInternal(event)) return;
    event.preventDefault();
    handlers.over(event);
  };
  const drop: EventListener = raw => {
    const event = raw as DragEvent;
    const internal = isInternal(event); localDrag = false;
    // Preserve native text dragging and let library collection handlers own local drops.
    handlers.leave();
    if (internal) return;
    event.preventDefault(); event.stopPropagation(); handlers.drop(event);
  };
  const leave: EventListener = raw => { if (!(raw as DragEvent).relatedTarget) handlers.leave(); };
  target.addEventListener('dragstart', start, { capture: true });
  target.addEventListener('dragend', end, { capture: true });
  target.addEventListener('dragover', over, { capture: true });
  target.addEventListener('drop', drop, { capture: true });
  target.addEventListener('dragleave', leave, { capture: true });
  target.addEventListener('blur', end, { capture: true });
  return () => {
    target.removeEventListener('dragstart', start, { capture: true });
    target.removeEventListener('dragend', end, { capture: true });
    target.removeEventListener('dragover', over, { capture: true });
    target.removeEventListener('drop', drop, { capture: true });
    target.removeEventListener('dragleave', leave, { capture: true });
    target.removeEventListener('blur', end, { capture: true });
  };
}

export function finalImportProgress(batchId: string, report: ImportReport): ImportProgress {
  const processed = report.processed ?? report.imported + report.duplicates + report.errors.length;
  return { batchId, state: report.cancelled ? 'cancelled' : 'completed', total: report.total ?? processed, processed, current: '', report };
}
export function importReportSummary(report: ImportReport): string {
  const progress = finalImportProgress('', report);
  return (report.cancelled ? '导入已取消' : '导入完成') + '：已导入 ' + report.imported + ' 篇，重复 ' + report.duplicates + ' 篇，失败 ' + report.errors.length + ' 项。'
    + (report.cancelled ? '已处理 ' + progress.processed + ' / ' + progress.total + ' 项；已成功导入的文献保留，论文信息继续在后台获取。' : '论文信息会在后台自动获取，现在就可以阅读。');
}

/** Completed feedback is transient; cancelling also invalidates an already queued callback. */
export function startImportFeedbackAutoClose(options: {
  state: ImportProgress['state'] | 'failed'; hasIssues?: boolean; onClose(): void;
  schedule?(next: () => void, delay: number): () => void;
}): () => void {
  if (options.state === 'running') return () => {};
  const delay = options.state === 'completed' && !options.hasIssues ? 5_000 : 12_000;
  const schedule = options.schedule ?? ((next, milliseconds) => { const timer = setTimeout(next, milliseconds); return () => clearTimeout(timer); });
  let stopped = false;
  const cancel = schedule(() => { if (!stopped) { stopped = true; options.onClose(); } }, delay);
  return () => { stopped = true; cancel(); };
}

/** One single-flight poller per UUID. Cleanup also invalidates an already pending read. */
export function startImportProgressPolling(options: {
  batchId: string; read(): Promise<ImportProgress | null>; onProgress(progress: ImportProgress): void;
  onError(message: string): void; schedule?(next: () => void): () => void;
}): () => void {
  let stopped = false; let cancelNext: (() => void) | undefined;
  const schedule = options.schedule ?? (next => { const timer = setTimeout(next, 250); return () => clearTimeout(timer); });
  const stop = () => { stopped = true; cancelNext?.(); cancelNext = undefined; };
  const poll = async () => {
    if (stopped) return;
    try {
      const progress = await options.read();
      if (stopped) return;
      if (progress?.batchId === options.batchId) {
        options.onProgress(progress);
        if (progress.state !== 'running') { stop(); return; }
      }
    } catch (error) {
      if (!stopped) options.onError('无法更新导入进度：' + (error instanceof Error ? error.message : String(error)));
    }
    if (!stopped) cancelNext = schedule(() => { cancelNext = undefined; void poll(); });
  };
  void poll();
  return stop;
}
