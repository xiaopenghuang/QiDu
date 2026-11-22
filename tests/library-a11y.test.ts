import assert from 'node:assert/strict';
import test from 'node:test';
import { canFocus, createFocusHandoff, nextCardTarget, nextTabIndex, selectionCheckState, tabStops } from '../src/renderer/features/library/library-a11y';

// A small, explicit DOM adapter exercises the production helper. It does not emulate
// Chromium layout, native showModal, React commits or the embedded WebContentsView.
class FixtureNode {}
class FixtureElement extends FixtureNode {
  parentElement: FixtureElement | null = null;
  children: FixtureElement[] = [];
  private connected = true;
  get isConnected(): boolean { return this.connected && this.parentElement?.isConnected !== false; }
  set isConnected(value: boolean) { this.connected = value; }
  hidden = false;
  inert = false;
  disabled = false;
  visible = true;
  open = false;
  tabIndex = 0;
  classes = new Set<string>();
  lastSelector = '';
  constructor(readonly ownerDocument: FixtureDocument, readonly tag = 'button') { super(); this.tabIndex = ['button', 'input', 'textarea', 'select', 'summary'].includes(tag) ? 0 : -1; }
  append(...children: FixtureElement[]) { for (const child of children) { child.parentElement = this; this.children.push(child); } }
  contains(node: unknown): boolean { return node === this || this.children.some(child => child.contains(node)); }
  matches(selector: string): boolean {
    if (selector === ':disabled') return this.disabled || this.parentElement?.matches(':disabled') === true;
    if (selector.startsWith('.')) return this.classes.has(selector.slice(1));
    return selector === this.tag;
  }
  closest(selector: string): FixtureElement | null {
    if (selector === '[hidden], [inert]' ? this.hidden || this.inert : selector === 'dialog.qidu-confirm[open]' ? this.tag === 'dialog' && this.open && this.classes.has('qidu-confirm') : this.matches(selector)) return this;
    return this.parentElement?.closest(selector) ?? null;
  }
  getClientRects() { return { length: this.visible ? 1 : 0 }; }
  querySelectorAll(selector: string): FixtureElement[] {
    this.lastSelector = selector;
    return this.children.flatMap(child => {
      const selected = ['button', 'input', 'textarea', 'select', 'summary'].includes(child.tag) || child.tabIndex >= 0;
      return [...(selected ? [child] : []), ...child.querySelectorAll(selector)];
    });
  }
  focus() { this.ownerDocument.activeElement = this; this.ownerDocument.emit('focusin', this); }
}
class FixtureDocument {
  body = new FixtureElement(this, 'body');
  activeElement: FixtureElement = this.body;
  modal: FixtureElement | null = null;
  listeners = new Map<string, Set<(event: Event) => void>>();
  frames = new Map<number, FrameRequestCallback>();
  nextFrame = 0;
  defaultView = {
    Node: FixtureNode, Element: FixtureElement, HTMLElement: FixtureElement,
    requestAnimationFrame: (callback: FrameRequestCallback) => { const id = ++this.nextFrame; this.frames.set(id, callback); return id; },
    cancelAnimationFrame: (id: number) => { this.frames.delete(id); },
  };
  addEventListener(type: string, listener: (event: Event) => void) { const listeners = this.listeners.get(type) ?? new Set(); listeners.add(listener); this.listeners.set(type, listeners); }
  removeEventListener(type: string, listener: (event: Event) => void) { this.listeners.get(type)?.delete(listener); }
  querySelector() { return this.modal?.open ? this.modal : null; }
  emit(type: string, target: FixtureElement) { const event = { type, target } as unknown as Event; for (const listener of this.listeners.get(type) ?? []) listener(event); }
  flush() { const frames = [...this.frames.values()]; this.frames.clear(); for (const callback of frames) callback(0); }
  get listenerCount() { return [...this.listeners.values()].reduce((sum, listeners) => sum + listeners.size, 0); }
}
const dom = (element: FixtureElement) => element as unknown as HTMLElement;
function fixture() {
  const doc = new FixtureDocument(); const origin = new FixtureElement(doc); const target = new FixtureElement(doc, 'textarea');
  doc.body.append(origin, target); origin.focus(); return { doc, origin, target };
}

test('tab arrows wrap; Home/End select boundaries; unhandled keys retain native behavior', () => {
  assert.equal(nextTabIndex(2, 'ArrowRight', 3), 0); assert.equal(nextTabIndex(0, 'ArrowLeft', 3), 2);
  assert.equal(nextTabIndex(1, 'Home', 3), 0); assert.equal(nextTabIndex(1, 'End', 3), 2);
  for (const key of ['Tab', 'Enter', 'ArrowDown']) assert.equal(nextTabIndex(1, key, 3), -1);
  assert.equal(nextTabIndex(0, 'Home', 0), -1);
});
test('selection distinguishes empty, partial and complete, including an empty result list', () => {
  assert.deepEqual(selectionCheckState(0, 0), { checked: false, mixed: false });
  assert.deepEqual(selectionCheckState(0, 3), { checked: false, mixed: false });
  assert.deepEqual(selectionCheckState(1, 3), { checked: false, mixed: true });
  assert.deepEqual(selectionCheckState(3, 3), { checked: true, mixed: false });
});
test('tab stop selector includes summary; roving, hidden, inert, disabled and disconnected controls are skipped', () => {
  const doc = new FixtureDocument(); const root = new FixtureElement(doc, 'section');
  const summary = new FixtureElement(doc, 'summary'); const tab = new FixtureElement(doc); tab.tabIndex = -1;
  const positive = new FixtureElement(doc); positive.tabIndex = 2;
  const fieldset = new FixtureElement(doc, 'fieldset'); fieldset.tabIndex = -1; fieldset.disabled = true; fieldset.append(new FixtureElement(doc));
  const hidden = new FixtureElement(doc); hidden.hidden = true;
  const inert = new FixtureElement(doc); inert.inert = true;
  const invisible = new FixtureElement(doc); invisible.visible = false;
  const removed = new FixtureElement(doc); removed.isConnected = false;
  root.append(summary, tab, fieldset, hidden, inert, invisible, removed, positive);
  assert.deepEqual(tabStops(dom(root)), [dom(positive), dom(summary)]);
  assert.match(root.lastSelector, /summary/); assert.ok(root.lastSelector.includes('[tabindex]'));
  assert.equal(canFocus(null), false);
});
test('a completed handoff waits a frame, supports removed origin and cleans listeners', () => {
  const { doc, origin, target } = fixture(); const handoff = createFocusHandoff(dom(origin));
  origin.isConnected = false; doc.activeElement = doc.body; handoff.complete(() => dom(target));
  assert.equal(doc.activeElement, doc.body); doc.flush(); assert.equal(doc.activeElement, target); assert.equal(doc.listenerCount, 0);
});
test('async handoff never steals focus after the user moved away, even if they returned', () => {
  const { doc, origin, target } = fixture(); const elsewhere = new FixtureElement(doc); const handoff = createFocusHandoff(dom(origin));
  elsewhere.focus(); origin.focus(); handoff.complete(() => dom(target)); doc.flush(); assert.equal(doc.activeElement, origin);
});
test('pointer or keyboard interaction elsewhere cancels before focus changes, including a body click', () => {
  for (const [type, body] of [['pointerdown', false], ['keydown', false], ['pointerdown', true]] as const) {
    const { doc, origin, target } = fixture(); const handoff = createFocusHandoff(dom(origin));
    doc.emit(type, body ? doc.body : new FixtureElement(doc)); handoff.complete(() => dom(target)); doc.flush(); assert.equal(doc.activeElement, origin);
  }
});
test('temporary qidu confirmation focus and restore do not cancel an explicit edit/delete handoff', () => {
  const { doc, origin, target } = fixture(); const confirm = new FixtureElement(doc, 'dialog'); confirm.classes.add('qidu-confirm'); confirm.open = true;
  const button = new FixtureElement(doc); confirm.append(button); doc.modal = confirm;
  const handoff = createFocusHandoff(dom(origin)); button.focus(); doc.emit('keydown', button); confirm.open = false; origin.focus();
  handoff.complete(() => dom(target)); doc.flush(); assert.equal(doc.activeElement, target);
});
test('open modal blocks a background focus target; a modal-local target remains allowed', () => {
  for (const inside of [false, true]) {
    const { doc, origin, target } = fixture(); const modal = new FixtureElement(doc, 'dialog'); modal.open = true; doc.modal = modal;
    if (inside) modal.append(target);
    const handoff = createFocusHandoff(dom(origin)); handoff.complete(() => dom(target)); doc.flush(); assert.equal(doc.activeElement, inside ? target : origin);
  }
});
test('invalid target and unrelated initial focus are not claimed; cancel clears a pending frame', () => {
  const { doc, origin, target } = fixture(); target.hidden = true;
  createFocusHandoff(dom(origin)).complete(() => dom(target)); doc.flush(); assert.equal(doc.activeElement, origin);
  target.hidden = false; target.focus(); createFocusHandoff(dom(origin)).complete(() => dom(origin)); doc.flush(); assert.equal(doc.activeElement, target);
  const handoff = createFocusHandoff(dom(target)); handoff.complete(() => dom(origin)); handoff.cancel(); doc.flush(); assert.equal(doc.activeElement, target); assert.equal(doc.listenerCount, 0);
});
test('card removal prefers next visible card, then previous, then a stable fallback', () => {
  const doc = new FixtureDocument(); const root = new FixtureElement(doc, 'section');
  const previous = new FixtureElement(doc, 'article'); const current = new FixtureElement(doc, 'article'); const next = new FixtureElement(doc, 'article');
  const previousButton = new FixtureElement(doc); const origin = new FixtureElement(doc); const nextButton = new FixtureElement(doc); const fallback = new FixtureElement(doc, 'textarea');
  previous.append(previousButton); current.append(origin); next.append(nextButton); root.append(previous, current, next);
  const target = nextCardTarget(dom(origin), 'article', () => dom(fallback));
  current.isConnected = false; assert.equal(target(), dom(nextButton)); next.hidden = true; assert.equal(target(), dom(previousButton)); previous.isConnected = false; assert.equal(target(), dom(fallback));
});
