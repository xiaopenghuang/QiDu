export interface PdfSearchContext {
  document: object | null;
  active: boolean;
  blocked: boolean;
  term: string;
}
export interface PdfSearchToken { readonly generation: number }

/** Preserve the last actually published snapshot, even if React has a queued result. */
export function createPdfSearchPublication<T>(initial: T) {
  let published = initial;
  return { read(next: T, blocked: boolean): T { if (!blocked) published = next; return published; } };
}

/** Update synchronously during render, before effect cleanup or queued worker messages. */
export function createPdfSearchGate() {
  let context: PdfSearchContext = { document: null, active: false, blocked: false, term: '' };
  let generation = 0;
  const eligible = () => context.document !== null && context.active && !context.blocked;
  return {
    update(next: PdfSearchContext): void {
      if (next.document !== context.document || next.active !== context.active || next.blocked !== context.blocked || next.term !== context.term) generation++;
      context = next;
    },
    capture(): PdfSearchToken { return { generation }; },
    isCurrent(token: PdfSearchToken): boolean { return eligible() && token.generation === generation; },
    isEligible(): boolean { return eligible(); },
  };
}
