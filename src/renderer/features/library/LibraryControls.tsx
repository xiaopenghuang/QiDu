import type { ReactNode } from 'react';
export function Icon({ name }: { name: 'book' | 'plus' | 'search' | 'star' | 'folder' | 'arrow' }) {
  const paths = { book: 'M3 4h6l3 2 3-2h6v15h-6l-3 2-3-2H3z M12 6v15', plus: 'M12 4v16 M4 12h16', search: 'M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0', star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z', folder: 'M3 5h7l2 3h9v12H3z', arrow: 'M4 12h16 M14 6l6 6-6 6' };
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
export function Button({ children, onClick, disabled, className = '' }: { children: ReactNode; onClick(): void; disabled?: boolean; className?: string }) { return <button type="button" className={className} onClick={onClick} disabled={disabled}>{children}</button>; }
