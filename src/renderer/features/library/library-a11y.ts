/** Shared keyboard behavior; unhandled keys leave native behavior untouched. */
export function nextTabIndex(index: number, key: string, length: number): number {
  if (length <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowRight') return (index + 1 + length) % length;
  if (key === 'ArrowLeft') return (index - 1 + length) % length;
  return -1;
}

export function selectionCheckState(selected: number, total: number): { checked: boolean; mixed: boolean } {
  return { checked: total > 0 && selected === total, mixed: selected > 0 && selected < total };
}

export function canFocus(element: HTMLElement | null): element is HTMLElement {
  return !!element && element.isConnected && !element.closest('[hidden], [inert]') && !element.matches(':disabled') && element.getClientRects().length > 0;
}

/** Includes native disclosure controls and respects roving tabindex/disabled fieldsets. */
export function tabStops(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('button, input:not([type="hidden"]), select, textarea, a[href], summary, [tabindex], [contenteditable="true"]'))
    .filter(element => element.tabIndex >= 0 && canFocus(element))
    .sort((left, right) => (left.tabIndex > 0 ? left.tabIndex : Infinity) - (right.tabIndex > 0 ? right.tabIndex : Infinity));
}

export interface FocusHandoff {
  complete(target: () => HTMLElement | null): void;
  cancel(): void;
}

/**
 * Capture before an explicit edit/cancel/delete. Confirmation focus is temporary;
 * other focus or pointer/keyboard navigation permanently cancels this handoff.
 * Finish after writes/refresh and lock release; the frame waits for React's commit.
 */
export function createFocusHandoff(origin: HTMLElement | null): FocusHandoff {
  if (!origin) return { complete() {}, cancel() {} };
  const doc = origin.ownerDocument;
  const view = doc.defaultView;
  if (!view) return { complete() {}, cancel() {} };
  let cancelled = false;
  let finished = false;
  let frame: number | null = null;
  const ownsFocus = (target: EventTarget | null) => target === origin || (target instanceof view.Node && origin.contains(target));
  const confirmation = (target: EventTarget | null) => target instanceof view.Element && !!target.closest('dialog.qidu-confirm[open]');
  const moved = (event: Event) => {
    if ((event.type === 'focusin' && event.target === doc.body) || ownsFocus(event.target) || confirmation(event.target)) return;
    cancelled = true;
  };
  const cleanup = () => {
    doc.removeEventListener('focusin', moved, true);
    doc.removeEventListener('pointerdown', moved, true);
    doc.removeEventListener('keydown', moved, true);
  };
  // A caller cannot claim focus already owned by an unrelated control.
  cancelled = doc.activeElement !== doc.body && !ownsFocus(doc.activeElement) && !confirmation(doc.activeElement);
  doc.addEventListener('focusin', moved, true);
  doc.addEventListener('pointerdown', moved, true);
  doc.addEventListener('keydown', moved, true);
  return {
    complete(target) {
      if (finished) return;
      finished = true;
      frame = view.requestAnimationFrame(() => {
        cleanup(); frame = null;
        if (cancelled) return;
        const active = doc.activeElement;
        if (active !== doc.body && active && !ownsFocus(active) && !confirmation(active)) return;
        const next = target();
        const modal = doc.querySelector('dialog[open]');
        if (canFocus(next) && (!modal || modal.contains(next))) next.focus();
      });
    },
    cancel() { cancelled = true; finished = true; cleanup(); if (frame !== null) view.cancelAnimationFrame(frame); },
  };
}

/** Prefer the adjacent remaining card, then a stable editor/panel fallback. */
export function nextCardTarget(origin: HTMLElement, cardSelector: string, fallback: () => HTMLElement | null): () => HTMLElement | null {
  const card = origin.closest<HTMLElement>(cardSelector);
  const siblings = card?.parentElement ? Array.from(card.parentElement.children).filter((element): element is HTMLElement => element instanceof origin.ownerDocument.defaultView!.HTMLElement && element.matches(cardSelector)) : [];
  const index = card ? siblings.indexOf(card) : -1;
  const adjacent = [siblings[index + 1], siblings[index - 1]];
  return () => {
    for (const candidate of adjacent) {
      if (!canFocus(candidate)) continue;
      const target = tabStops(candidate)[0];
      if (target) return target;
    }
    return fallback();
  };
}
