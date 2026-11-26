import type { ReactNode } from 'react';

export type LibraryIconName =
  | 'book'
  | 'library'
  | 'plus'
  | 'search'
  | 'star'
  | 'starFilled'
  | 'unread'
  | 'reading'
  | 'read'
  | 'trash'
  | 'folder'
  | 'arrow'
  | 'settings'
  | 'resize'
  | 'comment'
  | 'note'
  | 'sparkles'
  | 'comfortable'
  | 'compact'
  | 'panelLeft'
  | 'panelRight'
  | 'searchText';

const paths: Record<LibraryIconName, ReactNode> = {
  book: <path d="M3 4h6l3 2 3-2h6v15h-6l-3 2-3-2H3z M12 6v15" />,
  library: <><path d="M4 19.5V5a1.5 1.5 0 0 1 1.5-1.5H9a1.5 1.5 0 0 1 1.5 1.5v14.5" /><path d="M10.5 19.5V6.5A1.5 1.5 0 0 1 12 5h2.5A1.5 1.5 0 0 1 16 6.5v13" /><path d="m16 19.5 1.7-12.3a1.3 1.3 0 0 1 1.5-1.1l1.8.3a1.3 1.3 0 0 1 1.1 1.5l-1.7 11.6" /><path d="M3 20h18" /></>,
  plus: <path d="M12 4v16 M4 12h16" />,
  search: <path d="M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0" />,
  star: <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z" />,
  starFilled: <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z" fill="currentColor" />,
  unread: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2.5" fill="currentColor" /></>,
  reading: <><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H12v16H5.5A2.5 2.5 0 0 1 3 17.5z" /><path d="M21 6.5A2.5 2.5 0 0 0 18.5 4H12v16h6.5a2.5 2.5 0 0 0 2.5-2.5z" /></>,
  read: <><circle cx="12" cy="12" r="8.5" /><path d="m8.5 12.2 2.4 2.4 4.8-5" /></>,
  trash: <><path d="M4 7h16M9.5 4h5M7 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h5.4a1.5 1.5 0 0 0 1.5-1.4L17 7" /><path d="M10 11v5.5M14 11v5.5" /></>,
  folder: <path d="M3 5h7l2 3h9v12H3z" />,
  arrow: <path d="M4 12h16 M14 6l6 6-6 6" />,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>,
  resize: <path d="M5 5v14M19 5v14M9 12h6M11 10l-2 2 2 2M13 10l2 2-2 2" />,
  comment: <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9A1.5 1.5 0 0 1 18.5 16H10l-4.5 3.5V16H5.5A1.5 1.5 0 0 1 4 14.5z" />,
  note: <><path d="M6 3.5h9l4 4V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z" /><path d="M15 3.5V8h4M8.5 12h7M8.5 16h5" /></>,
  sparkles: <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3zM18.5 15l.8 2.2L21.5 18l-2.2.8-.8 2.2-.8-2.2L15.5 18l2.2-.8.8-2.2z" />,
  comfortable: <><rect x="4" y="4" width="16" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="16" height="6.5" rx="1.5" /></>,
  compact: <><path d="M4 6h16M4 10h16M4 14h16M4 18h16" /></>,
  panelLeft: <><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M9 4v16" /></>,
  panelRight: <><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M15 4v16" /></>,
  searchText: <><path d="M4 6h12M4 11h8M4 16h6" /><circle cx="16.5" cy="14.5" r="3" /><path d="m19 17 2 2" /></>,
};

export function Icon({ name, size = 16 }: { name: LibraryIconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

export function Button({ children, onClick, disabled, className = '' }: { children: ReactNode; onClick(): void; disabled?: boolean; className?: string }) {
  return <button type="button" className={className} onClick={onClick} disabled={disabled}>{children}</button>;
}
