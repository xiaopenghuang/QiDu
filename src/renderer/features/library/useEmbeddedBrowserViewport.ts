import { useLayoutEffect, useRef } from 'react';
import type { QiduAPI } from '../../../shared/contracts';

/** The renderer owns geometry only; remote pages never enter its DOM. */
export function useEmbeddedBrowserViewport(api: QiduAPI, visible: boolean, onError: (message: string) => void) {
  const viewport = useRef<HTMLDivElement>(null);
  const reportError = useRef(onError); reportError.current = onError;
  useLayoutEffect(() => {
    const element = viewport.current;
    let alive = true;
    let frame = 0;
    let lastBounds = '';
    const send = (bounds: { x: number; y: number; width: number; height: number } | null) => {
      const key = JSON.stringify(bounds);
      if (key === lastBounds) return;
      lastBounds = key;
      void api.embeddedBrowserSetBounds(bounds).catch((cause: unknown) => {
        if (alive) { lastBounds = ''; reportError.current(cause instanceof Error ? cause.message : '网页视图未能显示，请重试。'); }
      });
    };
    const sync = () => {
      frame = 0;
      if (!visible || !element || document.hidden || element.closest('[hidden], [inert]') || document.querySelector('dialog[open]')) { send(null); return; }
      const rect = element.getBoundingClientRect();
      const x = Math.max(0, Math.ceil(rect.left));
      const y = Math.max(0, Math.ceil(rect.top));
      const width = Math.max(0, Math.floor(Math.min(window.innerWidth, rect.right)) - x);
      const height = Math.max(0, Math.floor(Math.min(window.innerHeight, rect.bottom)) - y);
      send(width > 0 && height > 0 ? { x, y, width, height } : null);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };
    const resize = new ResizeObserver(schedule);
    if (element) resize.observe(element);
    const dialogs = new MutationObserver(schedule);
    dialogs.observe(document.body, { childList: true, attributes: true, attributeFilter: ['open', 'hidden', 'inert'], subtree: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      alive = false; cancelAnimationFrame(frame); resize.disconnect(); dialogs.disconnect();
      window.removeEventListener('resize', schedule); window.removeEventListener('scroll', schedule, true);
      document.removeEventListener('visibilitychange', sync);
      void api.embeddedBrowserSetBounds(null).catch(() => undefined);
    };
  }, [api, visible]);
  return viewport;
}
