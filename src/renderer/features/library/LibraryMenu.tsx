import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { nextMenuIndex } from './library-selection';
import { canFocus, createFocusHandoff } from './library-a11y';

export interface LibraryMenuItem { id: string; label: string; onSelect(): void; danger?: boolean; disabled?: boolean; group?: string }
export interface LibraryMenuProps { x: number; y: number; label: string; items: LibraryMenuItem[]; returnFocus: HTMLElement | null; onClose(): void }
export function LibraryMenu({ x, y, label, items, returnFocus, onClose }: LibraryMenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  const [position, setPosition] = useState({ x, y });
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    setPosition({ x: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)), y: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) });
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [x, y]);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !menu.current?.contains(event.target)) close.current(); };
    const resize = () => close.current();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', resize);
      // Never steal focus from an outside click or a newly opened modal.
      if (document.activeElement === document.body && returnFocus?.isConnected && !returnFocus.closest('[hidden], [inert]') && returnFocus.getClientRects().length) returnFocus.focus();
    };
  }, [returnFocus]);
  return createPortal(<div ref={menu} role="menu" aria-label={label} className="library-context-menu" style={{ left: position.x, top: position.y }} onContextMenu={event => event.preventDefault()} onKeyDown={event => {
    if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') event.preventDefault(); close.current(); if (returnFocus?.isConnected) returnFocus.focus(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    buttons[nextMenuIndex(buttons.findIndex(button => button === document.activeElement), event.key, buttons.length)]?.focus();
  }}>
    {items.map((item, index) => <div key={item.id}>{item.group && item.group !== items[index - 1]?.group && <div className="library-menu-group" role="presentation">{item.group}</div>}<button type="button" role="menuitem" tabIndex={-1} disabled={item.disabled} className={item.danger ? 'danger' : ''} onClick={() => { close.current(); item.onSelect(); }}>{item.label}</button></div>)}
  </div>, document.body);
}

export function CollectionRenameDialog({ name, busy, returnFocus, onCancel, onRename }: { name: string; busy: boolean; returnFocus: HTMLElement | null; onCancel(): void; onRename(name: string): Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(name);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  useEffect(() => { const element = dialog.current; element?.showModal(); input.current?.select(); return () => { element?.close(); requestAnimationFrame(() => { if (document.activeElement === document.body && canFocus(returnFocus) && !document.querySelector('dialog[open]')) returnFocus.focus(); }); }; }, [returnFocus]);
  return <dialog ref={dialog} className="collection-rename-dialog" aria-label="重命名专题" aria-busy={busy} aria-describedby={error ? "rename-collection-error" : undefined} onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <form onSubmit={async event => {
      event.preventDefault(); if (busy || submitting.current || !value.trim()) return;
      submitting.current = true; setError('');
      const focus = createFocusHandoff(document.activeElement instanceof HTMLElement ? document.activeElement : input.current);
      try { await onRename(value.trim()); focus.cancel(); }
      catch (cause) { setError(cause instanceof Error ? cause.message : '重命名失败，请重试。'); focus.complete(() => input.current); }
      finally { submitting.current = false; }
    }}>
      <h2>重命名专题</h2><label htmlFor="rename-collection">专题名称</label><input ref={input} id="rename-collection" value={value} maxLength={120} required disabled={busy} aria-describedby={error ? "rename-collection-error" : undefined} onChange={event => { setValue(event.target.value); setError(''); }} />
      {error && <p id="rename-collection-error" role="alert">{error}</p>}
      <div><button type="button" disabled={busy} onClick={onCancel}>取消</button><button type="submit" disabled={busy || !value.trim()} className="primary">重命名</button></div>
    </form>
  </dialog>;
}
