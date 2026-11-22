/**
 * Mirrors PDF.js TextLayerBuilder's `endOfContent` guard so dragging across whitespace
 * between lines or columns in multi-column PDFs (e.g., Elsevier Abstract -> Introduction)
 * does not snap the Chromium DOM selection to the end of the page.
 */
const textLayers = new Map<HTMLDivElement, HTMLDivElement>();
let selectionChangeAC: AbortController | null = null;
let isFirefoxOrModernChromium: boolean | undefined;

function detectBrowserNativeGuard(sampleLayer: HTMLDivElement): boolean {
  if (isFirefoxOrModernChromium !== undefined) return isFirefoxOrModernChromium;
  if (getComputedStyle(sampleLayer).getPropertyValue('-moz-user-select') === 'none') {
    isFirefoxOrModernChromium = true;
    return true;
  }
  const nav = navigator as Navigator & { userAgentData?: { brands?: Array<{ brand: string; version: string }> } };
  const chromiumBrand = nav.userAgentData?.brands?.find(item => item.brand === 'Chromium')?.version;
  const chromiumMatch = chromiumBrand ?? /\bChrome\/(\d+)\b/.exec(navigator.userAgent)?.[1];
  isFirefoxOrModernChromium = Boolean(chromiumMatch) && Number.parseInt(chromiumMatch!, 10) >= 148;
  return isFirefoxOrModernChromium;
}

function resetTextLayer(end: HTMLDivElement, textLayer: HTMLDivElement): void {
  // If the live DOM Range endpoint landed on `end` (e.g., releasing the mouse in whitespace),
  // pin that boundary to `end`'s current slot in its parent before moving `end` back to the tail,
  // otherwise appending `end` would stretch the selection to the end of the page.
  const selection = document.getSelection();
  if (selection && selection.rangeCount > 0) {
    for (let i = 0; i < selection.rangeCount; i++) {
      const range = selection.getRangeAt(i);
      const parent = end.parentNode;
      if (!parent) break;
      if (range.startContainer === end) {
        const index = Array.prototype.indexOf.call(parent.childNodes, end);
        if (index >= 0) range.setStart(parent, index);
      }
      if (range.endContainer === end) {
        const index = Array.prototype.indexOf.call(parent.childNodes, end);
        if (index >= 0) range.setEnd(parent, index);
      }
    }
  }
  if (end.parentNode !== textLayer || textLayer.lastChild !== end) {
    textLayer.append(end);
  }
  end.style.width = '';
  end.style.height = '';
  end.style.userSelect = '';
  textLayer.classList.remove('selecting');
}

function enableGlobalSelectionListener(): void {
  if (selectionChangeAC) return;
  selectionChangeAC = new AbortController();
  const { signal } = selectionChangeAC;

  let isPointerDown = false;
  let prevRange: Range | null = null;

  const resetAll = () => {
    textLayers.forEach(resetTextLayer);
    prevRange = null;
  };

  document.addEventListener('pointerdown', () => {
    isPointerDown = true;
  }, { signal });

  document.addEventListener('pointerup', () => {
    isPointerDown = false;
    resetAll();
  }, { signal });

  window.addEventListener('blur', () => {
    isPointerDown = false;
    resetAll();
  }, { signal });

  document.addEventListener('keyup', () => {
    if (!isPointerDown) resetAll();
  }, { signal });

  document.addEventListener('selectionchange', () => {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) {
      resetAll();
      return;
    }

    const activeTextLayers = new Set<HTMLDivElement>();
    for (let i = 0; i < selection.rangeCount; i++) {
      const range = selection.getRangeAt(i);
      if (range.collapsed && !isPointerDown) continue;
      for (const textLayerDiv of textLayers.keys()) {
        if (!activeTextLayers.has(textLayerDiv) && range.intersectsNode(textLayerDiv)) {
          activeTextLayers.add(textLayerDiv);
        }
      }
    }

    for (const [textLayerDiv, endDiv] of textLayers) {
      if (activeTextLayers.has(textLayerDiv)) {
        textLayerDiv.classList.add('selecting');
      } else {
        resetTextLayer(endDiv, textLayerDiv);
      }
    }

    if (activeTextLayers.size === 0) {
      prevRange = null;
      return;
    }

    const firstLayer = textLayers.keys().next().value;
    if (!firstLayer || detectBrowserNativeGuard(firstLayer)) return;

    const range = selection.getRangeAt(0);
    let modifyStart = false;
    if (prevRange) {
      try {
        modifyStart =
          range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
          range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0;
      } catch {
        modifyStart = false;
      }
    }

    let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
    if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
    if (anchor instanceof HTMLElement && anchor.classList.contains('highlight')) anchor = anchor.parentNode;

    if (!modifyStart && range.endOffset === 0 && anchor) {
      let cursor: Node | null = anchor;
      while (cursor) {
        while (cursor && !cursor.previousSibling) {
          cursor = cursor.parentNode;
          if (cursor instanceof HTMLElement && cursor.classList.contains('textLayer')) {
            cursor = null;
            break;
          }
        }
        if (!cursor) break;
        cursor = cursor.previousSibling;
        if (cursor && cursor.childNodes.length > 0) {
          anchor = cursor;
          break;
        }
      }
    }

    const anchorElement = anchor instanceof HTMLElement ? anchor : anchor?.parentElement ?? null;
    const parentTextLayer = anchorElement?.closest<HTMLDivElement>('.textLayer') ?? null;
    const endDiv = parentTextLayer ? textLayers.get(parentTextLayer) : undefined;
    if (
      endDiv &&
      parentTextLayer &&
      anchorElement &&
      anchorElement !== parentTextLayer &&
      anchorElement !== endDiv &&
      anchorElement.parentElement
    ) {
      endDiv.style.width = parentTextLayer.style.width || '100%';
      endDiv.style.height = parentTextLayer.style.height || '100%';
      endDiv.style.userSelect = 'text';
      anchorElement.parentElement.insertBefore(endDiv, modifyStart ? anchorElement : anchorElement.nextSibling);
    }

    prevRange = range.cloneRange();
  }, { signal });
}

export function registerTextLayerSelection(textLayer: HTMLDivElement, endOfContent: HTMLDivElement): () => void {
  const onMouseDown = () => {
    textLayer.classList.add('selecting');
  };
  textLayer.addEventListener('mousedown', onMouseDown);
  textLayers.set(textLayer, endOfContent);
  enableGlobalSelectionListener();
  return () => {
    textLayer.removeEventListener('mousedown', onMouseDown);
    textLayers.delete(textLayer);
    if (textLayers.size === 0) {
      selectionChangeAC?.abort();
      selectionChangeAC = null;
    }
  };
}
