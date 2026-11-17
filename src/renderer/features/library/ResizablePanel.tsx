import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import './workspace-interactions.css';

export function clampPanelWidth(width: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(max, width)));
}
export function usePanelWidth(key: string, initial: number, min: number, max: number) {
  const [width, setWidth] = useState(() => {
    try { const value = Number(localStorage.getItem('qidu.layout.' + key)); return Number.isFinite(value) && value >= min ? Math.min(value, 1000) : initial; }
    catch { return initial; }
  });
  const save = (value: number) => {
    const next = clampPanelWidth(value, min, max); setWidth(next);
    try { localStorage.setItem('qidu.layout.' + key, String(next)); } catch { /* Layout still works without storage. */ }
  };
  return { width: clampPanelWidth(width, min, max), save, min, max };
}
export function useWindowWidth() {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => { const resize = () => setWidth(window.innerWidth); window.addEventListener('resize', resize); return () => window.removeEventListener('resize', resize); }, []);
  return width;
}

export function ResizeHandle({ label, controls, side, width, min, max, threshold, onResize, onCollapse, disabled = false, className = '' }: {
  label: string; controls: string; side: 'left' | 'right'; width: number; min: number; max: number; threshold: number;
  onResize(width: number): void; onCollapse(): void; disabled?: boolean; className?: string;
}) {
  const [dragging, setDragging] = useState(false), [collapse, setCollapse] = useState(false);
  const drag = useRef<{ x: number; width: number; value: number; pointerId: number } | null>(null);
  const handle = useRef<HTMLDivElement>(null);
  const latest = useRef({ onResize, onCollapse }); latest.current = { onResize, onCollapse };
  const finish = (cancelled = false) => {
    const session = drag.current; if (!session) return;
    drag.current = null; setDragging(false); setCollapse(false);
    if (handle.current?.hasPointerCapture(session.pointerId)) handle.current.releasePointerCapture(session.pointerId);
    if (cancelled) latest.current.onResize(session.width);
    else if (session.value < threshold) { latest.current.onResize(session.width); latest.current.onCollapse(); }
  };
  useEffect(() => {
    if (!dragging) return;
    document.body.classList.add('resizing-panels');
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(true); } };
    window.addEventListener('keydown', escape, true);
    return () => { document.body.classList.remove('resizing-panels'); window.removeEventListener('keydown', escape, true); };
  }, [dragging]);
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = drag.current; if (!session || session.pointerId !== event.pointerId) return;
    session.value = session.width + (event.clientX - session.x) * (side === 'left' ? 1 : -1);
    setCollapse(session.value < threshold); onResize(clampPanelWidth(session.value, min, max));
  };
  return <div ref={handle} className={'panel-resizer ' + className} role="separator" aria-label={label} aria-orientation="vertical" aria-controls={controls}
    tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
    data-dragging={dragging || undefined} data-collapse={collapse || undefined} title="拖拽调整宽度，拖到边缘收起；方向键微调，Enter 收起"
    onPointerDown={event => { if (disabled || event.button !== 0) return; event.preventDefault(); event.currentTarget.focus();
      drag.current = { x: event.clientX, width, value: width, pointerId: event.pointerId }; event.currentTarget.setPointerCapture(event.pointerId); setDragging(true);
    }} onPointerMove={move} onPointerUp={() => finish()} onPointerCancel={() => finish(true)} onLostPointerCapture={() => finish(true)}
    onKeyDown={event => {
      if (disabled || dragging) return;
      if (event.key === 'Enter' || event.key === 'Home') { event.preventDefault(); onCollapse(); }
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault(); onResize(clampPanelWidth(width + (event.key === 'ArrowRight' ? 24 : -24) * (side === 'left' ? 1 : -1), min, max));
      } else if (event.key === 'End') { event.preventDefault(); onResize(max); }
    }}><span className="resize-grip" />{collapse && <span className="resize-hint">松开收起</span>}</div>;
}
