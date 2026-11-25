import { useId } from 'react';

export type AgentLogoMotion = 'none' | 'idle' | 'thinking';

export interface AgentLogoMarkProps {
  size?: number;
  motion?: AgentLogoMotion;
  className?: string;
}

/**
 * Qidu Research Agent · 「流线栖羽」 frameless animated vector emblem.
 * Left sweeping feathers curve into the right open book page beneath a floating gold spark.
 */
export function AgentLogoMark({ size = 24, motion = 'none', className = '' }: AgentLogoMarkProps) {
  const uid = useId().replace(/:/g, '');
  const wingGradId = `qidu-wing-${uid}`;
  const pageGradId = `qidu-page-${uid}`;
  const starGradId = `qidu-star-${uid}`;

  const classes = [
    'agent-logo-mark',
    motion !== 'none' ? `is-${motion}` : '',
    className,
  ].filter(Boolean).join(' ');

  return (
    <svg
      className={classes}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={wingGradId} x1="18%" y1="18%" x2="62%" y2="85%">
          <stop offset="0%" stopColor="var(--agent-mark-dark, #164037)" />
          <stop offset="55%" stopColor="var(--agent-mark-mid, #215b4e)" />
          <stop offset="100%" stopColor="var(--agent-mark-light, #3a8573)" />
        </linearGradient>
        <linearGradient id={pageGradId} x1="46%" y1="36%" x2="84%" y2="78%">
          <stop offset="0%" stopColor="var(--agent-mark-mid, #215b4e)" />
          <stop offset="100%" stopColor="var(--agent-mark-soft, #4b9683)" />
        </linearGradient>
        <linearGradient id={starGradId} x1="35%" y1="15%" x2="65%" y2="85%">
          <stop offset="0%" stopColor="var(--agent-mark-gold-hi, #dcc082)" />
          <stop offset="100%" stopColor="var(--agent-mark-gold-lo, #b9934c)" />
        </linearGradient>
      </defs>

      {/* Top floating warm-gold 4-point spark */}
      <g className="agent-mark-star">
        <path
          d="M50 15.5 C51.2 21.8, 53.5 24.1, 59.8 25.3 C53.5 26.5, 51.2 28.8, 50 35.1 C48.8 28.8, 46.5 26.5, 40.2 25.3 C46.5 24.1, 48.8 21.8, 50 15.5 Z"
          fill={`url(#${starGradId})`}
        />
      </g>

      {/* Left flowing wing feathers + sweeping tail spine */}
      <g className="agent-mark-wing">
        <path
          className="agent-mark-feather-1"
          d="M22.5 19.5 C27 31, 37.5 35.5, 46.5 42.5 C55.5 49.5, 57.5 63.5, 46.5 74 C37.5 82.5, 25 83.5, 16.5 79 C27 80.2, 37.8 76.2, 44.2 68 C50.2 60.2, 49.2 50.8, 41 44.8 C30.5 37.2, 22.2 31.8, 22.5 19.5 Z"
          fill={`url(#${wingGradId})`}
        />
        <path
          className="agent-mark-feather-2"
          d="M20 34.5 C26 42.2, 36.2 44.2, 43.2 49.5 C46.4 52, 48.2 55.6, 47.2 59.5 C45 54.4, 40.2 51.4, 33 49.2 C25 46.6, 20 41.4, 20 34.5 Z"
          fill={`url(#${wingGradId})`}
        />
        <path
          className="agent-mark-feather-3"
          d="M26 49.5 C31 54.2, 38.2 55.4, 43.2 59.2 C45.8 61.2, 46.8 64.2, 45.6 67.2 C43.5 63.6, 39 61.2, 34 59.6 C28.5 57.6, 25.5 53.8, 26 49.5 Z"
          fill={`url(#${wingGradId})`}
        />
      </g>

      {/* Right open book page curve */}
      <g className="agent-mark-page">
        <path
          d="M52 45 C58.8 36.8, 69.5 34.6, 82.5 37.2 L77 73.5 C66.2 71.8, 57.2 73.8, 48.5 80 L44.2 80 C52.8 72.2, 62.6 67.6, 72.8 68.8 L76.8 42.4 C67.2 41, 59.4 43.5, 53.6 50 C53 48.2, 52.5 46.6, 52 45 Z"
          fill={`url(#${pageGradId})`}
        />
      </g>
    </svg>
  );
}
