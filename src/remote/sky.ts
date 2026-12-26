// The words in the sky: one name at a time. The old one leaves the way you
// swiped, the new one comes in from the other side. While the TV has a text
// field open they are that field: they change where they stand.

import { Spring } from '../core/spring';
import type { Dir } from './swipe';
import { clamp, h, reduced } from './dom';
import { onView, view } from './viewport';

interface Name {
  el: HTMLElement;
  text: HTMLElement;
  x: Spring;
  y: Spring;
  o: Spring;
  says: string;
  run: HTMLElement | null; // the text being written, when this is a field
}

export interface Sky {
  el: HTMLElement;
  /** `kind` 'name' is large, 'line' is a quiet sentence. Empty text clears. */
  say(text: string, kind: 'name' | 'line', from?: Dir | null): void;
  /** What is being written, or the field's name, quietly, while it is empty. */
  type(label: string, value: string): void;
}

const VEC: Record<Dir, [number, number]> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };

const safe = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export function createSky(): Sky {
  const el = h('div', 'words');
  const said = h('p', 'sr');
  said.setAttribute('role', 'status');
  el.append(said);
  let cur: Name | null = null;
  let key = '';

  const fit = (n: Name): void => {
    n.text.style.fontSize = '';
    if (n.run) {
      // Too long for the sky: the end stays, the beginning sails off.
      // The caret stands outside the text, so it needs its own bit of room.
      n.run.style.transform = '';
      const end = n.run.lastElementChild!.getBoundingClientRect().right;
      const over = end - n.text.getBoundingClientRect().right;
      if (over > 0) n.run.style.transform = 'translate3d(' + (-over).toFixed(2) + 'px,0,0)';
      // On its side it ends in the open sky, not at the edge of the screen. Cut
      // it between two letters there: half a letter looks like a second caret.
      let cut = 0;
      const t = n.run.firstElementChild!.firstChild;
      if (over > 0 && t && view.wide && view.h <= 500) {
        const left = n.text.getBoundingClientRect().left;
        const r = document.createRange();
        for (let i = 0; i < t.textContent!.length && cut <= 0; i++) {
          r.setStart(t, i);
          r.setEnd(t, i + 1);
          cut = Math.max(0, r.getBoundingClientRect().left - left);
        }
      }
      n.text.style.setProperty('--cut', cut.toFixed(2) + 'px');
      return;
    }
    const room = Math.min(view.w - 48, 620);
    const has = n.text.offsetWidth;
    if (has > room) n.text.style.fontSize = (parseFloat(getComputedStyle(n.text).fontSize) * room) / has + 'px';
  };
  const refit = (): void => { if (cur) fit(cur); };
  onView(refit);
  // Measured before the typeface arrives, everything has the wrong width.
  if (document.fonts) void document.fonts.ready.then(refit);

  const say = (text: string, kind: 'name' | 'line', from?: Dir | null): void => {
    const k = kind + text;
    if (k === key) return;
    key = k;
    said.textContent = text;
    const v = from && !reduced() ? VEC[from] : [0, 0];

    if (cur) {
      const old = cur;
      old.o.configure(0.17, 1).set(0);
      old.x.set(v[0]);
      old.y.set(v[1]);
      old.o.onRest = () => { if (old !== cur) { old.x.snap(0); old.y.snap(0); old.el.remove(); } };
      cur = null;
    }
    if (!text) return;

    const box = h('div', 'word');
    box.setAttribute('aria-hidden', 'true');
    const m = kind === 'name' ? /^(HDMI) (\d)$/.exec(text) : null;
    const t = h('div', kind, m ? '<span>' + m[1] + '</span> ' + m[2] : safe(text));
    box.append(t);
    el.append(box);
    const n: Name = {
      el: box,
      text: t,
      x: new Spring(-v[0]).configure(0.38, 1),
      y: new Spring(-v[1]).configure(0.38, 1),
      o: new Spring(0).configure(0.26, 1),
      says: text,
      run: null
    };
    const draw = (): void => {
      box.style.transform =
        'translate3d(' + (n.x.value * Math.min(view.w * 0.27, 150)).toFixed(2) + 'px,' + (n.y.value * 46).toFixed(2) + 'px,0)';
    };
    n.x.onUpdate = n.y.onUpdate = draw;
    // Squared, so the two names are never readable on top of each other.
    n.o.onUpdate = (o) => { const c = clamp(o, 0, 1); box.style.opacity = (c * c).toFixed(3); };
    box.style.opacity = '0';
    draw();
    fit(n);
    n.x.set(0);
    n.y.set(0);
    n.o.set(1);
    cur = n;
  };

  return {
    el,
    say,
    type(label, value) {
      if (!cur || !cur.run) {
        // Coming from its own tile the name is already there, and only goes quiet.
        if (!cur || cur.says !== label) say(label, 'name');
        const n = cur!;
        n.x.set(0);
        n.text.classList.add('write');
        n.text.textContent = '';
        n.run = h('span', 'run');
        n.run.append(h('span', ''), h('i', 'caret'));
        n.text.append(n.run);
        n.run.firstElementChild!.textContent = label;
        void n.run.offsetWidth; // white first, then it fades to quiet
        key = 'field';
        said.textContent = '';
      }
      const n = cur!;
      n.text.classList.toggle('empty', !value);
      n.run!.firstElementChild!.textContent = value || label;
      // Steady while writing: the blink starts over with every letter.
      const caret = n.run!.lastElementChild as HTMLElement;
      caret.style.animation = 'none';
      void caret.offsetWidth;
      caret.style.animation = '';
      fit(n);
    }
  };
}
