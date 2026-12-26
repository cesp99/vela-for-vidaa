// Pages: Settings, Search and the like. One is open at a time. A page is a
// clear frame over the sea, laid out on the same 1920 x 1080 grid as the home,
// with nothing behind it: what is on screen makes room, the page surfaces.
//
// Closing hands the remote back at once. The page finishes leaving by itself,
// so nothing ever waits for an animation.

import type { Action } from './input';
import { reduced } from './prefs';
import { Spring } from './spring';

export interface ViewController {
  handle(a: Action): void;
  /** Called the moment the page closes, while it is still fading. */
  destroy?(): void;
}

export type ViewFn = (container: HTMLElement, close: () => void) => ViewController;

interface Entry {
  fn: ViewFn;
  rise: number; // how far below its place it surfaces from; negative = from above
}
interface Open {
  name: string;
  frame: HTMLElement;
  body: HTMLElement;
  ctrl: ViewController;
  p: Spring;
}

const registry: Record<string, Entry> = {};
const watchers: Array<(name: string | null) => void> = [];
let top: Open | null = null;

// The page's own layer, for a page that has no #overlay (Vela inside the
// television's shell builds one beside the home).
let own: HTMLElement | null = null;

export function setLayer(el: HTMLElement): void {
  own = el;
}

const layer = (): HTMLElement => {
  if (own) return own;
  let el = document.getElementById('overlay');
  if (!el) {
    el = document.createElement('div');
    el.id = 'overlay';
    document.body.appendChild(el);
    own = el;
  }
  return el;
};

export function registerView(name: string, fn: ViewFn, rise = 34): void {
  registry[name] = { fn, rise };
}

export function isViewOpen(): boolean {
  return !!top;
}

/** Name of the open page, or null on the home screen. */
export function currentView(): string | null {
  return top && top.name;
}

export function onViewChange(cb: (name: string | null) => void): void {
  watchers.push(cb);
}

export function routeToView(a: Action): void {
  if (top) top.ctrl.handle(a);
}

export function openView(name: string): void {
  const entry = registry[name];
  if (!entry || top) return;
  const frame = document.createElement('div');
  frame.className = 'look pg';
  const body = document.createElement('div');
  body.className = 'pg-body';
  frame.appendChild(body);
  // With a pointer, the open sea is the way back.
  frame.addEventListener('click', (e) => {
    if (top && top.frame === frame && !(e.target as Element).closest('.pg-pane,.pg-qr')) routeToView('back');
  });
  layer().appendChild(frame);
  layer().style.display = 'block';

  const p = new Spring(0).configure(0.42, 1);
  p.onUpdate = (v) => {
    // The tiles are gone before the page can be read, so no two words cross.
    body.style.opacity = Math.min(1, Math.max(0, (v - 0.45) / 0.55)).toFixed(3);
    body.style.transform = reduced()
      ? ''
      : 'translate3d(0,calc(var(--u) * ' + ((1 - v) * entry.rise).toFixed(2) + '),0)';
  };
  p.snap(0);
  top = { name, frame, body, ctrl: entry.fn(body, closeView), p };
  p.set(1);
  watchers.forEach((w) => w(name));
}

export function closeView(): void {
  if (!top) return;
  const { frame, ctrl, p } = top;
  top = null;
  frame.style.pointerEvents = 'none';
  if (ctrl.destroy) ctrl.destroy();
  const draw = p.onUpdate;
  p.onUpdate = (v) => {
    if (draw) draw(v);
    if (v > 0.02) return;
    // Out of sight already; do not wait for the last thousandth.
    p.onUpdate = null;
    p.snap(0);
    if (frame.parentNode) frame.parentNode.removeChild(frame);
    if (!layer().firstChild) layer().style.display = 'none';
  };
  p.configure(0.28, 1).set(0);
  if (p.value <= 0.02) p.snap(0);
  watchers.forEach((w) => w(null));
}
