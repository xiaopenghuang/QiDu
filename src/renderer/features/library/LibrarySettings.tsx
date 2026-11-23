import { useLayoutEffect, useRef, useState } from 'react';
import type { QiduAPI } from '../../../shared/contracts';
import { ResearchSettings } from '../research/ResearchSettings';
import { TranslationSettings } from './TranslationSettings';

interface LibrarySettingsProps {
  api: QiduAPI;
  open: boolean;
  busy: boolean;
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

export function LibrarySettings({ api, open, busy: externalBusy, message = '', isError = false, onClose, onBackup, onRestore, onImportLegacy }: LibrarySettingsProps) {
  const [researchBusy, setResearchBusy] = useState(false);
  const [translationBusy, setTranslationBusy] = useState(false);
  const busy = externalBusy || researchBusy || translationBusy;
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
    <div className="settings-actions">
      <button type="button" disabled={busy} onClick={() => { if (!busy) onBackup(); }}>备份</button>
      <button type="button" disabled={busy} onClick={() => { if (!busy) onRestore(); }}>恢复</button>
      <button type="button" disabled={busy} onClick={() => { if (!busy) onImportLegacy(); }}>导入旧版 JSON</button>
    </div>
    {message && <p className={isError ? 'settings-feedback error' : 'settings-feedback'} role={isError ? 'alert' : 'status'}>{message}</p>}
    {open && <TranslationSettings api={api} disabled={busy} onBusyChange={setTranslationBusy} />}
    {open && <ResearchSettings api={api} disabled={busy} onBusyChange={setResearchBusy} />}
  </dialog>;
}
