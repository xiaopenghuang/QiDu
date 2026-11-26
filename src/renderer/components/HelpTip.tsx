import './help-tip.css';

interface HelpTipProps {
  text: string;
  id?: string;
  align?: 'center' | 'left' | 'right';
}

export function HelpTip({ text, id, align = 'center' }: HelpTipProps) {
  return (
    <span className={'qidu-help-tip is-' + align} tabIndex={0} role="note" aria-label={text}>
      <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" />
        <path d="M9.5 9.4a2.6 2.6 0 0 1 5 .8c0 1.7-2.5 2.2-2.5 3.6" />
        <path d="M12 17.2h.01" />
      </svg>
      <span id={id} className="qidu-help-popover">{text}</span>
    </span>
  );
}
