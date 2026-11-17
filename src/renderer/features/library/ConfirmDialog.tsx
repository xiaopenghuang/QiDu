import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import './workspace-interactions.css';

interface Confirmation { title: string; message: string; confirmLabel?: string; danger?: boolean }
type Confirm = (request: string | Confirmation) => Promise<boolean>;
const Context = createContext<Confirm>(() => Promise.resolve(false));
export const useConfirm = () => useContext(Context);

/** One modal at a time; abandoned requests cancel rather than applying a stale action. */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Confirmation | null>(null);
  const resolve = useRef<((value: boolean) => void) | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useCallback<Confirm>(value => {
    if (resolve.current) return Promise.resolve(false);
    setRequest(typeof value === 'string' ? { title: '确认操作', message: value, confirmLabel: '继续' } : value);
    return new Promise(done => { resolve.current = done; });
  }, []);
  const finish = (accepted: boolean) => {
    const done = resolve.current; resolve.current = null;
    setRequest(null); done?.(accepted);
  };
  useLayoutEffect(() => {
    if (!request || !dialog.current) return;
    const element = dialog.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal(); cancel.current?.focus();
    return () => {
      element.close();
      if (previous?.isConnected && !previous.closest('[hidden], [inert]')) previous.focus({ preventScroll: true });
    };
  }, [request]);
  useLayoutEffect(() => () => { resolve.current?.(false); resolve.current = null; }, []);
  return <Context.Provider value={confirm}>{children}
    {request && <dialog ref={dialog} className="qidu-confirm" aria-labelledby="confirmation-title" aria-describedby="confirmation-message"
      onCancel={event => { event.preventDefault(); finish(false); }} onClick={event => { if (event.target === event.currentTarget) {
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) finish(false);
      } }}>
      <div className={'confirmation-symbol' + (request.danger ? ' danger' : '')} aria-hidden="true">{request.danger ? '!' : '?'}</div>
      <h2 id="confirmation-title">{request.title}</h2>
      <p id="confirmation-message">{request.message}</p>
      <div className="confirmation-actions"><button ref={cancel} type="button" onClick={() => finish(false)}>取消</button>
        <button type="button" className={request.danger ? 'confirm-danger' : 'primary'} onClick={() => finish(true)}>{request.confirmLabel ?? '确定'}</button></div>
    </dialog>}
  </Context.Provider>;
}
