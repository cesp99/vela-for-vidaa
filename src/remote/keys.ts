// The keyboard: the TV's own keys on one sheet of glass. There are no gaps to
// miss, a touch belongs to the key it is nearest to. A letter counts when the
// finger lifts, so it can slide to the right one first, or when the next finger
// lands, so two quick thumbs always write in the order they came down.

import { glyphs } from '../data/marks';
import { button, h } from './dom';
import { ghost } from './press';

const ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl<', 'zxcvbnm__>'];
const NAMES: Record<string, string> = { '<': 'Delete', _: 'Space', '>': 'Return' };
const RETURN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true"><path d="m9 10-5 5 5 5"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/></svg>';

const LEAVE = 40; // this far off the sheet the finger has changed its mind
const WAIT = 400;
const EVERY = 85;

export interface KeysEvents {
  /** A finger came down on a key. */
  touch(): void;
  type(ch: string): void;
  erase(): void;
  enter(): void;
}

export interface Keys {
  el: HTMLElement;
  /** Forget every finger: the sheet is going away. */
  letGo(): void;
}

interface Finger {
  key: string | null;
  done: boolean; // it has had its effect, or never will
}

export function createKeys(on: KeysEvents): Keys {
  const el = h('div', 'glass keys');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Keyboard');
  const caps: Record<string, HTMLElement> = {};
  ROWS.join('').split('').forEach((ch) => {
    if (caps[ch]) return; // space is two places wide
    const face = ch === '<' ? glyphs.backspace : ch === '>' ? RETURN : ch === '_' ? 'space' : ch;
    const b = button('key' + (NAMES[ch] ? ' ' + NAMES[ch].toLowerCase() : ''), NAMES[ch] || ch, '<span>' + face + '</span>');
    if (!NAMES[ch]) b.dataset.ch = ch;
    // A real keyboard types by itself; nobody should tab through forty keys.
    b.tabIndex = -1;
    b.addEventListener('click', (e) => { if (!ghost(e)) act(ch); });
    caps[ch] = b;
    el.append(b);
  });

  const act = (ch: string): void => {
    if (ch === '<') on.erase();
    else if (ch === '>') on.enter();
    else on.type(ch === '_' ? ' ' : ch);
  };

  const fingers = new Map<number, Finger>();
  let timer = 0;
  const paint = (): void => {
    const lit: string[] = [];
    fingers.forEach((f) => { if (f.key && (!f.done || f.key === '<')) lit.push(f.key); });
    for (const ch in caps) caps[ch].classList.toggle('lit', lit.indexOf(ch) >= 0);
  };
  const at = (e: PointerEvent): string | null => {
    const r = el.getBoundingClientRect();
    if (e.clientY < r.top - LEAVE || e.clientY > r.bottom + LEAVE) return null;
    const pick = (v: number, from: number, size: number, n: number): number =>
      Math.max(0, Math.min(n - 1, Math.floor(((v - from) / size) * n)));
    const pad = el.clientWidth - 2 * inset();
    return ROWS[pick(e.clientY, r.top + inset(), r.height - 2 * inset(), 4)][pick(e.clientX, r.left + inset(), pad, 10)];
  };
  const inset = (): number => caps['1'].offsetLeft;
  // Whatever is still waiting for its finger to lift counts now.
  const settle = (): void => {
    window.clearTimeout(timer);
    fingers.forEach((f) => {
      if (f.key === '<' && f.done) f.key = null;
      if (!f.done && f.key) act(f.key);
      f.done = true;
    });
  };
  const again = (ms: number): void => {
    timer = window.setTimeout(() => { on.erase(); again(EVERY); }, ms);
  };

  el.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch (_e) { /* already gone */ }
    // A first finger means there are no others, whatever we remember.
    if (e.isPrimary && e.pointerType === 'touch') { settle(); fingers.clear(); }
    else settle();
    const key = at(e);
    const f: Finger = { key, done: false };
    fingers.set(e.pointerId, f);
    if (key) on.touch();
    if (key === '<') {
      f.done = true;
      on.erase();
      again(WAIT);
    }
    paint();
  });
  el.addEventListener('pointermove', (e) => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    const key = at(e);
    if (key === f.key) return;
    if (f.done) {
      // Slid off delete: it stops, and nothing else starts.
      if (f.key === '<') { window.clearTimeout(timer); f.key = null; }
    } else f.key = key;
    // Only one key is white while a finger looks for the right one.
    el.classList.add('sliding');
    paint();
  });
  el.addEventListener('pointerup', (e) => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    fingers.delete(e.pointerId);
    el.classList.remove('sliding');
    if (f.key === '<') window.clearTimeout(timer);
    if (!f.done && f.key) act(f.key);
    paint();
  });
  const letGo = (): void => {
    window.clearTimeout(timer);
    fingers.clear();
    paint();
  };
  el.addEventListener('pointercancel', (e) => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    if (f.key === '<') window.clearTimeout(timer);
    fingers.delete(e.pointerId);
    paint();
  });
  // Keep the focus where it is: a key is not a place to be.
  el.addEventListener('mousedown', (e) => e.preventDefault());
  window.addEventListener('blur', letGo);
  document.addEventListener('visibilitychange', letGo);

  return { el, letGo };
}
