import type { ReactNode } from 'react';

export type ReaderIconName =
  | 'home'
  | 'plus'
  | 'back'
  | 'prev'
  | 'next'
  | 'minus'
  | 'zoomIn'
  | 'hand'
  | 'select'
  | 'area'
  | 'fitWidth'
  | 'fitPage'
  | 'rotateLeft'
  | 'rotateRight'
  | 'sidebar'
  | 'outline'
  | 'thumbnails'
  | 'search'
  | 'highlight'
  | 'underline'
  | 'squiggly'
  | 'strikethrough'
  | 'comment'
  | 'note'
  | 'copy'
  | 'quote'
  | 'academic'
  | 'trash'
  | 'edit'
  | 'close'
  | 'theme'
  | 'twoPage'
  | 'continuous'
  | 'singlePage'
  | 'historyBack'
  | 'historyForward'
  | 'help'
  | 'translate'
  | 'refresh'
  | 'camera'
  | 'sparkles';

const paths: Record<ReaderIconName, ReactNode> = {
  home: <path d="M3 10.5 12 3l9 7.5M5.5 9.5V20h5v-5.5h3V20h5V9.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  back: <path d="M19 12H5M11 6l-6 6 6 6" />,
  prev: <path d="M15 6l-6 6 6 6" />,
  next: <path d="M9 6l6 6-6 6" />,
  minus: <path d="M5 12h14" />,
  zoomIn: <path d="M12 5v14M5 12h14" />,
  hand: <path d="M18 11V6a1.5 1.5 0 0 0-3 0v4M15 10V4.5a1.5 1.5 0 0 0-3 0V10M12 10V5.5a1.5 1.5 0 0 0-3 0V12l-1.8-1.8a1.5 1.5 0 1 0-2.1 2.1L9.5 18a5 5 0 0 0 3.5 1.5h1.5a4.5 4.5 0 0 0 4.5-4.5v-4a1.5 1.5 0 0 0-1-1.4" />,
  select: <path d="M9 4h6M12 4v16M9 20h6" />,
  area: <><rect x="4" y="4" width="16" height="16" rx="2" strokeDasharray="3 2.5" /><path d="M9 12h6M12 9v6" /></>,
  fitWidth: <path d="M4 5v14M20 5v14M8 12h8M10.5 9.5 8 12l2.5 2.5M13.5 9.5 16 12l-2.5 2.5" />,
  fitPage: <><rect x="5" y="3.5" width="14" height="17" rx="1.5" /><path d="M9 8h6M9 12h6M9 16h4" /></>,
  rotateLeft: <path d="M9 5 5 9l4 4M5 9h8a6 6 0 1 1-4.9 9.5" />,
  rotateRight: <path d="M15 5l4 4-4 4M19 9h-8a6 6 0 1 0 4.9 9.5" />,
  sidebar: <><rect x="3.5" y="4" width="17" height="16" rx="2" /><path d="M9 4v16" /></>,
  outline: <path d="M5 6h14M5 12h10M5 18h12" />,
  thumbnails: <><rect x="4" y="4" width="6.5" height="7" rx="1" /><rect x="13.5" y="4" width="6.5" height="7" rx="1" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  highlight: <><path d="m14.5 4.5 5 5-9.5 9.5H5v-5z" /><path d="M4 21h16" /></>,
  underline: <><path d="M7 4v7a5 5 0 0 0 10 0V4" /><path d="M5 20h14" /></>,
  squiggly: <><path d="M7.5 15 12 4.5 16.5 15M9 12h6" /><path d="M4 19.5c1.3-1.4 2.7-1.4 4 0s2.7 1.4 4 0 2.7-1.4 4 0 2.7 1.4 4 0" /></>,
  strikethrough: <><path d="M16.5 7.5A4.2 4.2 0 0 0 12 5c-2.5 0-4.2 1.2-4.2 3 0 1.4.9 2.2 2.7 2.8M7.2 16.5A4.6 4.6 0 0 0 12 19c2.7 0 4.5-1.3 4.5-3.2 0-1.1-.5-1.9-1.5-2.5" /><path d="M4 12h16" /></>,
  comment: <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9A1.5 1.5 0 0 1 18.5 16H10l-4.5 3.5V16H5.5A1.5 1.5 0 0 1 4 14.5z" />,
  note: <><path d="M6 3.5h9l4 4V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z" /><path d="M15 3.5V8h4M8.5 12h7M8.5 16h5" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="1.8" /><path d="M6 15H5a1.8 1.8 0 0 1-1.8-1.8V5A1.8 1.8 0 0 1 5 3.2h8.2A1.8 1.8 0 0 1 15 5v1" /></>,
  quote: <path d="M9.5 7H6a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h2v1.5A2.5 2.5 0 0 1 5.5 18M19.5 7H16a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h2v1.5a2.5 2.5 0 0 1-2.5 2.5" />,
  academic: <><path d="m2.5 9.5 9.5-4.5 9.5 4.5L12 14z" /><path d="M6.5 11.5v5c0 1.4 2.5 2.5 5.5 2.5s5.5-1.1 5.5-2.5v-5" /></>,
  trash: <><path d="M4 7h16M9.5 4h5M7 7l.8 12.2a1.5 1.5 0 0 0 1.5 1.3h5.4a1.5 1.5 0 0 0 1.5-1.3L17 7" /><path d="M10 11v6M14 11v6" /></>,
  edit: <><path d="M15.5 4.5 19.5 8.5 8.5 19.5H4.5v-4z" /><path d="M13 7l4 4" /></>,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  theme: <><circle cx="12" cy="12" r="4" /><path d="M12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  twoPage: <><rect x="3" y="4.5" width="8" height="15" rx="1.2" /><rect x="13" y="4.5" width="8" height="15" rx="1.2" /></>,
  continuous: <><rect x="5.5" y="2.5" width="13" height="8" rx="1.2" /><rect x="5.5" y="13.5" width="13" height="8" rx="1.2" /></>,
  singlePage: <rect x="5.5" y="3.5" width="13" height="17" rx="1.5" />,
  historyBack: <path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />,
  historyForward: <path d="m15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 0 1 4.8.8c0 1.6-2.3 2.1-2.3 3.4M12 17.2h.01" /></>,
  translate: <><path d="M4 6h9M8.5 4v2M5.5 6c.5 3 2.5 5.5 5.5 7M11.5 6c-.8 3-2.8 5.5-6.5 7" /><path d="M13.5 19l3.2-8 3.3 8M14.7 16.2h4.1" /></>,
  refresh: <><path d="M20 6v5h-5" /><path d="M19.2 14.5A7.5 7.5 0 1 1 17 7.2L20 11" /></>,
  camera: <><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.4-2h5.8l1.4 2h2.2A1.5 1.5 0 0 1 20 8.5v9A1.5 1.5 0 0 1 18.5 19h-13A1.5 1.5 0 0 1 4 17.5z" /><circle cx="12" cy="13" r="3.2" /></>,
  sparkles: <><path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z" /><path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" /></>,
};

export function ReaderIcon({ name, size = 16 }: { name: ReaderIconName; size?: number }) {
  return (
    <svg className="reader-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}
