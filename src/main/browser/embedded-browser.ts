import { app, dialog, session, WebContentsView, type BrowserWindow, type DownloadItem, type Referrer, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { EmbeddedBrowserBounds, EmbeddedBrowserDownload, EmbeddedBrowserState, ImportOptions, ImportReport } from '../../shared/contracts';
import { academicSearchUrl } from '../../shared/research';
import { academicBrowserUrl, allowedAcademicBrowserUrl, allowedAcademicBrowserFrameUrl, upgradeCnkiBrowserUrl, browserBounds } from './embedded-browser-policy';
import { browserPdfFilename, MAX_BROWSER_PDF_BYTES, saveBrowserPdf, validateBrowserPdf } from './embedded-browser-files';

import { browserLoadError, blockedBrowserNavigation } from './embedded-browser-errors';

interface DownloadRecord { state: EmbeddedBrowserDownload; path: string; item: DownloadItem; saveAs: boolean }
export class EmbeddedAcademicBrowser {
  private view: WebContentsView | null = null;
  private bounds: EmbeddedBrowserBounds | null = null;
  private readonly browsingSession: Session;
  private readonly temporaryRoot: string;
  private readonly downloads = new Map<string, DownloadRecord>();
  private readonly requestedDownloads = new Map<string, boolean>();
  private error: string | null = null;
  private disposed = false;
  private saveDialogOpen = false;
  constructor(private readonly owner: BrowserWindow, private readonly managedRoot: string) {
    this.temporaryRoot = mkdtempSync(join(app.getPath('temp'), 'qidu-academic-'));
    this.browsingSession = session.fromPartition('persist:qidu-academic-browser');
    this.browsingSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    this.browsingSession.setPermissionCheckHandler(() => false);
    this.browsingSession.setDevicePermissionHandler(() => false);
    this.browsingSession.on('will-download', (event, item, contents) => {
      if (!this.view || contents !== this.view.webContents || !item.getURLChain().every(allowedAcademicBrowserUrl) || !allowedAcademicBrowserUrl(item.getURL()) || this.downloads.size >= 100 || [...this.downloads.values()].filter(row => row.state.state === 'downloading').length >= 4) {
        event.preventDefault(); this.fail('已阻止来源不允许或超过数量限制的下载'); return;
      }
      if (item.getTotalBytes() > MAX_BROWSER_PDF_BYTES || (item.getMimeType() !== 'application/pdf' && !/\.pdf$/i.test(item.getFilename()))) {
        event.preventDefault(); this.fail('仅支持下载 200 MB 以内的 PDF'); return;
      }
      const id = randomUUID(), filename = browserPdfFilename(item.getFilename());
      const directory = join(this.temporaryRoot, id), path = join(directory, filename);
      try { mkdirSync(directory, { mode: 0o700 }); }
      catch { event.preventDefault(); this.fail('无法创建 PDF 临时下载目录'); return; }
      const saveAs = item.getURLChain().some(url => this.requestedDownloads.get(url) === true);
      for (const url of item.getURLChain()) this.requestedDownloads.delete(url);
      const record: DownloadRecord = { path, item, saveAs, state: { id, filename, state: 'downloading', receivedBytes: 0, totalBytes: item.getTotalBytes() } };
      this.downloads.set(id, record); item.setSavePath(path);
      item.on('updated', () => {
        record.state.receivedBytes = item.getReceivedBytes(); record.state.totalBytes = item.getTotalBytes();
        if (item.getReceivedBytes() > MAX_BROWSER_PDF_BYTES || item.getTotalBytes() > MAX_BROWSER_PDF_BYTES || !item.getURLChain().every(allowedAcademicBrowserUrl)) {
          record.state.error = '下载超过大小限制或跳转至不允许的来源'; item.cancel();
        }
        this.publish();
      });
      item.once('done', (_event, state) => { void this.finishDownload(record, state); });
      this.publish();
    });
    // Guard document navigation, not the website's resource graph. Chromium handles
    // mixed content, same-origin rules, data/blob assets and secure WebSockets.
    this.browsingSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      const upgraded = details.resourceType === 'mainFrame' ? upgradeCnkiBrowserUrl(details.url) : null;
      if (upgraded) { callback({ redirectURL: upgraded }); return; }
      const allowed = details.resourceType === 'mainFrame' ? allowedAcademicBrowserUrl(details.url)
        : details.resourceType === 'subFrame' ? allowedAcademicBrowserFrameUrl(details.url) : true;
      callback({ cancel: !allowed });
    });
    owner.on('resize', this.layout);
  }
  state(): EmbeddedBrowserState {
    const contents = this.view?.webContents;
    const live = contents && !contents.isDestroyed() ? contents : null;
    const url = live?.getURL() || '';
    return { open: !!live, engine: allowedAcademicBrowserUrl(url) ? academicBrowserUrl(url).engine : null, url, title: live?.getTitle() || '', loading: live?.isLoading() || false,
      canGoBack: live?.navigationHistory.canGoBack() || false, canGoForward: live?.navigationHistory.canGoForward() || false, error: this.error,
      downloads: [...this.downloads.values()].map(row => ({ ...row.state })) };
  }
  private publish(): void {
    if (!this.disposed && !this.owner.isDestroyed()) this.owner.webContents.send('qidu:embeddedBrowserStateChanged', this.state());
  }
  private fail(message: string): void { this.error = message; this.publish(); }
  private ensureView(): WebContentsView {
    if (this.disposed || this.owner.isDestroyed()) throw new Error('学术浏览器窗口已关闭');
    if (this.view) return this.view;
    const view = new WebContentsView({ webPreferences: { session: this.browsingSession, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, navigateOnDragDrop: false } });
    this.view = view; view.setVisible(false); this.owner.contentView.addChildView(view);
    const contents = view.webContents;
    contents.setWindowOpenHandler(({ url, referrer }) => {
      const destination = upgradeCnkiBrowserUrl(url) ?? url;
      // Retain Chromium's referrer and policy when routing a web popup to this view.
      // Do not derive a source from the address bar for noreferrer popups.
      if (allowedAcademicBrowserUrl(destination)) this.loadPage(destination, referrer);
      else this.fail(blockedBrowserNavigation(url));
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => this.guardNavigation(event, url, true));
    contents.on('will-frame-navigate', event => this.guardNavigation(event, event.url, event.isMainFrame));
    contents.on('will-redirect', (event, url, _inPlace, mainFrame) => this.guardNavigation(event, url, mainFrame));
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('did-start-loading', () => this.publish());
    contents.on('did-stop-loading', () => this.publish());
    contents.on('did-navigate', () => { this.error = null; this.publish(); });
    contents.on('did-navigate-in-page', () => this.publish());
    contents.on('page-title-updated', () => this.publish());
    contents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => { const message = browserLoadError(code); if (mainFrame && message && this.view === view) this.fail(message); });
    contents.on('render-process-gone', () => this.fail('学术网页进程已结束，请关闭后重新打开'));
    this.layout(); return view;
  }
  private guardNavigation(event: { preventDefault(): void }, url: string, mainFrame: boolean): void {
    const upgraded = mainFrame ? upgradeCnkiBrowserUrl(url) : null;
    if (upgraded) { event.preventDefault(); this.navigate(upgraded); return; }
    if (!(mainFrame ? allowedAcademicBrowserUrl(url) : allowedAcademicBrowserFrameUrl(url))) {
      event.preventDefault(); this.fail(blockedBrowserNavigation(url, !mainFrame));
    }
  }
  private readonly layout = (): void => {
    if (!this.view || this.owner.isDestroyed()) return;
    if (!this.bounds || this.saveDialogOpen) { this.view.setVisible(false); return; }
    const [width, height] = this.owner.getContentSize(), scale = this.owner.webContents.getZoomFactor();
    const x = Math.min(width, Math.round(this.bounds.x * scale)), y = Math.min(height, Math.round(this.bounds.y * scale));
    const clipped = { x, y, width: Math.max(0, Math.min(Math.round(this.bounds.width * scale), width - x)), height: Math.max(0, Math.min(Math.round(this.bounds.height * scale), height - y)) };
    this.view.setBounds(clipped); this.view.setVisible(clipped.width > 0 && clipped.height > 0);
  };
  setBounds(value: unknown): void { this.bounds = browserBounds(value); this.layout(); }
  open(request: unknown): EmbeddedBrowserState { return this.navigate(academicSearchUrl(request)); }
  navigate(value: unknown): EmbeddedBrowserState {
    const { url } = academicBrowserUrl(typeof value === 'string' ? upgradeCnkiBrowserUrl(value) ?? value : value);
    return this.loadPage(url);
  }
  private loadPage(url: string, referrer?: Referrer): EmbeddedBrowserState {
    const view = this.ensureView(); this.error = null;
    // did-fail-load preserves the actual network error. loadURL also rejects on normal
    // superseded navigation/downloads, which must not overwrite the current page state.
    void view.webContents.loadURL(url, referrer?.url ? { httpReferrer: referrer } : undefined).catch(() => {});
    this.publish(); return this.state();
  }
  back(): EmbeddedBrowserState { const wc = this.view?.webContents; if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); return this.state(); }
  forward(): EmbeddedBrowserState { const wc = this.view?.webContents; if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); return this.state(); }
  reload(): EmbeddedBrowserState { this.error = null; this.view?.webContents.reload(); return this.state(); }
  close(): EmbeddedBrowserState {
    const view = this.view; this.view = null; this.bounds = null; this.error = null;
    if (view) { if (!this.owner.isDestroyed()) this.owner.contentView.removeChildView(view); if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false }); }
    for (const record of this.downloads.values()) if (record.state.state === 'downloading') record.item.cancel();
    this.requestedDownloads.clear(); this.publish(); return this.state();
  }
  downloadPdf(value: unknown, saveAs: unknown = false): void {
    const { url } = academicBrowserUrl(value);
    if (typeof saveAs !== 'boolean') throw new Error('保存选项无效');
    if (!this.view) throw new Error('请先打开学术网页');
    if (this.requestedDownloads.size >= 20) throw new Error('待处理下载过多，请稍后重试');
    this.requestedDownloads.set(url, saveAs); this.view.webContents.downloadURL(url);
  }
  private async finishDownload(record: DownloadRecord, state: string): Promise<void> {
    if (this.disposed) return;
    record.state.receivedBytes = record.item.getReceivedBytes(); record.state.totalBytes = record.item.getTotalBytes();
    if (state !== 'completed') {
      record.state.state = record.state.error ? 'error' : 'cancelled'; rmSync(record.path, { force: true }); this.publish(); return;
    }
    try {
      validateBrowserPdf(record.path);
      record.state.state = 'completed';
      if (record.saveAs && this.saveDialogOpen) record.state.error = '另一个保存对话框尚未关闭；本次 PDF 已保留在临时下载中，可直接导入';
      if (record.saveAs && !this.saveDialogOpen && !this.owner.isDestroyed()) {
        this.saveDialogOpen = true; this.layout();
        try {
          const result = await dialog.showSaveDialog(this.owner, { title: '保存下载的 PDF（不覆盖已有文件）', defaultPath: record.state.filename.toLowerCase().endsWith('.pdf') ? record.state.filename : record.state.filename + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
          if (!this.disposed && !result.canceled && result.filePath) saveBrowserPdf(record.path, result.filePath, this.managedRoot);
        } catch { record.state.error = '另存失败：请选择文献库外的新文件名；临时 PDF 仍可导入'; }
        finally { this.saveDialogOpen = false; if (!this.disposed) this.layout(); }
      }
    } catch { record.state.state = 'error'; record.state.error = 'PDF 校验或保存失败：请确认是 PDF，并选择文献库外的新文件名'; }
    this.publish();
  }
  async importDownload(value: unknown, options: ImportOptions, importPdf: (path: string, options: ImportOptions) => Promise<ImportReport>): Promise<ImportReport> {
    if (typeof value !== 'string') throw new Error('下载标识无效');
    const record = this.downloads.get(value);
    if (!record || !['completed', 'imported'].includes(record.state.state)) throw new Error('请等待 PDF 下载完成');
    validateBrowserPdf(record.path);
    const report = await importPdf(record.path, options);
    if (report.imported + report.duplicates > 0) record.state.state = 'imported';
    this.publish(); return report;
  }
  dispose(): void {
    this.close(); this.disposed = true; this.owner.removeListener('resize', this.layout);
    this.browsingSession.webRequest.onBeforeRequest(null); this.browsingSession.removeAllListeners('will-download');
    try { rmSync(this.temporaryRoot, { recursive: true, force: true }); } catch { /* Chromium may still hold a cancelled download until process exit. */ }
  }
}
