/** A retained reader may be hidden and reactivated while an older worker request is pending. */
export interface ReaderNavigationGate {
  setAvailable(available: boolean): void;
  begin(): number | null;
  isCurrent(request: number): boolean;
  invalidate(): void;
}

export function createReaderNavigationGate(): ReaderNavigationGate {
  let available = false;
  let generation = 0;
  return {
    setAvailable(next) {
      if (available !== next) { available = next; generation++; }
    },
    begin() { return available ? ++generation : null; },
    isCurrent(request) { return available && request === generation; },
    invalidate() { generation++; },
  };
}
