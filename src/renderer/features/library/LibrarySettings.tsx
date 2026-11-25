import { useLayoutEffect, useRef, useState } from 'react';
import type { Collection, QiduAPI } from '../../../shared/contracts';
import type { AppThemeMode } from '../reader/reader-preferences';
import { ResearchSettings } from '../research/ResearchSettings';
import { TranslationSettings } from './TranslationSettings';
import { WatchFolderSettings } from './WatchFolderSettings';

interface LibrarySettingsProps {
  api: QiduAPI;
  collections?: readonly Collection[];
  open: boolean;
  busy: boolean;
  appTheme?: AppThemeMode;
  onChangeAppTheme?(next: AppThemeMode): void;
  message?: string;
  isError?: boolean;
  onClose(): void;
  onBackup(): void;
  onRestore(): void;
  onImportLegacy(): void;
}

function restoreFocus(target: HTMLElement | null) {
  if (target?.isConnected) target.focus({ preventScroll: true });
}

export function LibrarySettings({ api, collections = [], open, busy: externalBusy, appTheme = 'light', onChangeAppTheme, message = '', isError = false, onClose, onBackup, onRestore, onImportLegacy }: LibrarySettingsProps) {
  const [researchBusy, setResearchBusy] = useState(false);
  const [translationBusy, setTranslationBusy] = useState(false);
  const [watchBusy, setWatchBusy] = useState(false);
  const busy = externalBusy || researchBusy || translationBusy || watchBusy;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const controlledCloseEvents = useRef(0);
  const notifiedClose = useRef(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;

    const focused = dialog.ownerDocument.activeElement;
    returnFocusRef.current = focused instanceof HTMLElement && !dialog.contains(focused) ? focused : null;
    notifiedClose.current = false;
    if (!dialog.open) dialog.showModal();

    return () => {
      if (dialog.open) {
        // close events are queued; count them so Strict Mode/reopening cannot notify the parent.
        controlledCloseEvents.current += 1;
        dialog.close();
      }
      restoreFocus(returnFocusRef.current);
      returnFocusRef.current = null;
    };
  }, [open]);

  const requestClose = () => {
    if (!busy && dialogRef.current?.open) dialogRef.current.close();
  };

  return <dialog ref={dialogRef} className="library-settings" aria-label="设置" aria-busy={busy}
    onCancel={event => {
      event.preventDefault();
      requestClose();
    }}
    onClose={event => {
      if (controlledCloseEvents.current > 0) {
        controlledCloseEvents.current -= 1;
        return;
      }
      const dialog = event.currentTarget;
      if (!open || dialog.open || notifiedClose.current) return;
      // A native/programmatic close cannot be cancelled; restore the modal while an action is busy.
      if (busy) {
        dialog.showModal();
        return;
      }
      notifiedClose.current = true;
      restoreFocus(returnFocusRef.current);
      returnFocusRef.current = null;
      onClose();
    }}>
    <header className="settings-header">
      <h2>设置</h2>
      <button type="button" aria-label="关闭设置" disabled={busy} onClick={requestClose}>关闭</button>
    </header>
    {onChangeAppTheme && (
      <section className="settings-theme-section" aria-label="界面外观主题">
        <span className="settings-theme-label">界面外观</span>
        <div className="settings-theme-group" role="group" aria-label="选择外观主题">
          {([['light', '浅色 · 静墨纸白'], ['dark', '深色 · 静墨深岩'], ['system', '跟随系统']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={appTheme === id ? 'is-active' : ''}
              aria-pressed={appTheme === id}
              disabled={busy}
              onClick={() => onChangeAppTheme(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </section>
    )}
    <div className="settings-actions">
      <button type="button" disabled={busy} onClick={() => { if (!busy) onBackup(); }}>备份</button>
      <button type="button" disabled={busy} onClick={() => { if (!busy) onRestore(); }}>恢复</button>
      <button type="button" disabled={busy} onClick={() => { if (!busy) onImportLegacy(); }}>导入旧版 JSON</button>
    </div>
    {message && <p className={isError ? 'settings-feedback error' : 'settings-feedback'} role={isError ? 'alert' : 'status'}>{message}</p>}
    {open && <WatchFolderSettings api={api} collections={collections} disabled={busy} onBusyChange={setWatchBusy} />}
    {open && <TranslationSettings api={api} disabled={busy} onBusyChange={setTranslationBusy} />}
    {open && <ResearchSettings api={api} disabled={busy} onBusyChange={setResearchBusy} />}
  </dialog>;
}
