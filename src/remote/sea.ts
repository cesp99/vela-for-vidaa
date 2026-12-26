// The sea and the sail. The sail is the only feedback the remote has: it goes
// where the finger goes, along the water. Sideways it drifts and heels; up it
// sails off toward the horizon and gets smaller, down it comes nearer, exactly
// as something floating on that plane would.

import { Spring } from '../core/spring';
import type { Light } from '../link/protocol';
import type { Axis } from './swipe';
import { h, reduced } from './dom';
import { onView, view } from './viewport';

import seaDawn from '../assets/phone/sea-dawn.webp';
import seaDay from '../assets/phone/sea-day.webp';
import seaDusk from '../assets/phone/sea-dusk.webp';
import seaNight from '../assets/phone/sea-night.webp';
import boatDawn from '../assets/phone/boat-dawn.webp';
import boatDay from '../assets/phone/boat-day.webp';
import boatDusk from '../assets/phone/boat-dusk.webp';
import boatNight from '../assets/phone/boat-night.webp';

const SEA: Record<Light, string> = { dawn: seaDawn, day: seaDay, dusk: seaDusk, night: seaNight };
const BOAT: Record<Light, string> = { dawn: boatDawn, day: boatDay, dusk: boatDusk, night: boatNight };
// The top row of each picture, for the browser's own bars.
const TOP: Record<Light, string> = { dawn: '#424243', day: '#494f55', dusk: '#333539', night: '#1f2226' };

// The pictures, in their own pixels.
const PW = 1170;
const PH = 2532;
const HORIZON = 962;
const BW = 702;
const BH = 633;
const PIVOT_X = 351; // where the mast meets the water, inside the boat picture
const PIVOT_Y = 436;
const BELOW = 107; // the hull's distance below the horizon

const PULL = 0.55; // how much of the finger's way the sail goes, at first
const HEEL = 15; // degrees, at the very limit

// Follows less and less the further it is taken, and never passes `max`.
const band = (d: number, max: number): number => (d * PULL * max) / (max + PULL * Math.abs(d));
const unband = (x: number, max: number): number => {
  const a = Math.min(Math.abs(x), max * 0.98);
  return (Math.sign(x) * (a * max)) / (PULL * (max - a));
};

export interface Sea {
  el: HTMLElement;
  light(l: Light): void;
  /** Is there anyone out there? No sail when there is no TV. */
  sail(on: boolean): void;
  hold(): void;
  drag(dx: number, dy: number, axis: Axis): void;
  release(vx: number, vy: number): void;
  dip(): void;
  /** Something was refused. */
  shake(): void;
  /** Bring the water up to this line and the sail to one side, or null: as ever. */
  raise(line: number | null): void;
  /** One step was taken. Only says so when nothing may move. */
  tick(): void;
}

export function createSea(): Sea {
  const el = h('div', 'sea');
  const skies = {} as Record<Light, HTMLImageElement>;
  const boat = h('div', 'boat');
  const boats = {} as Record<Light, HTMLElement>;
  el.append(boat);

  // Pictures arrive only when their light does.
  const picture = (src: string, cls: string): HTMLImageElement => {
    const i = h('img', cls);
    i.alt = '';
    i.draggable = false;
    i.decoding = 'async';
    i.src = src;
    return i;
  };
  let now: Light | null = null;
  const light = (l: Light): void => {
    if (l === now) return;
    now = l;
    document.documentElement.dataset.light = l;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', TOP[l]);
    if (!skies[l]) {
      const sky = picture(SEA[l], 'sky ' + l);
      const b = h('div', 'hull');
      const over = picture(BOAT[l], 'over');
      const under = picture(BOAT[l], 'under');
      b.append(over, under);
      skies[l] = sky;
      boats[l] = b;
      el.insertBefore(sky, boat);
      boat.append(b);
      place();
    }
    // The newest light lies on top and fades in over the old one, so the sea
    // never dims toward black in between.
    const sky = skies[l];
    el.insertBefore(sky, boat);
    void sky.offsetWidth;
    const show = (): void => {
      if (now !== l) return;
      (Object.keys(skies) as Light[]).forEach((k) => {
        skies[k].classList.toggle('on', k === l);
        boats[k].classList.toggle('on', k === l);
      });
    };
    if (sky.complete) show();
    else sky.addEventListener('load', show, { once: true });
  };

  let reachX = 100;
  let reachUp = 14;
  let reachDown = 22;
  let depth = 36;
  const place = (): void => {
    const { w, h: H, wide } = view;
    const horizon = H * (wide ? 0.5 : 0.38);
    const s = Math.max(w / PW, horizon / HORIZON, (H - horizon) / (PH - HORIZON));
    // On a screen wider than the picture, flatten it a little before cutting
    // any off: water does not mind, and the dark top of the sky stays behind
    // the words.
    const v = Math.max(horizon / HORIZON, (H - horizon) / (PH - HORIZON), s * (wide ? 0.45 : 0.8));
    const b = wide ? Math.min(s, (H * 0.25) / 307) : s;
    for (const k of Object.keys(skies) as Light[]) {
      const i = skies[k];
      i.style.width = PW * s + 'px';
      i.style.height = PH * v + 'px';
      i.style.left = (w - PW * s) / 2 + 'px';
      i.style.top = horizon - HORIZON * v + 'px';
    }
    depth = BELOW * b;
    boat.style.width = BW * b + 'px';
    boat.style.height = BH * b + 'px';
    boat.style.left = w / 2 - PIVOT_X * b + 'px';
    boat.style.top = horizon + depth - PIVOT_Y * b + 'px';
    if (line != null) {
      // The hull just above the line, the mast clear of the top.
      const b2 = Math.min(b, (line - 32) / 307);
      upK = b2 / b;
      upX = w * 0.32;
      upY = horizon + depth - (line - 4);
      lift = horizon - (line - 4 - BELOW * b2);
    }
    reachX = Math.min(w * 0.3, 170);
    reachUp = depth * 0.42;
    reachDown = depth * 0.62;
  };

  const x = new Spring(0);
  const y = new Spring(0);
  const lean = new Spring(0);
  const bob = new Spring(0);
  const there = new Spring(1).configure(0.6, 1);
  const wink = new Spring(1).configure(0.3, 1);
  const rise = new Spring(0).configure(0.5, 1);
  let line: number | null = null;
  let upK = 1;
  let upX = 0;
  let upY = 0;
  let lift = 0;
  const draw = (): void => {
    const r = rise.value;
    const k = (1 + y.value / depth) * (1 + (upK - 1) * r);
    boat.style.transform =
      'translate3d(' + (x.value + upX * r).toFixed(2) + 'px,' + (y.value + bob.value - upY * r).toFixed(2) + 'px,0) scale(' + k.toFixed(4) + ')';
    // Above the water it heels; its reflection heels the other way.
    boat.style.setProperty('--lean', lean.value.toFixed(2) + 'deg');
    boat.style.setProperty('--back', (-lean.value).toFixed(2) + 'deg');
  };
  const fade = (): void => { boat.style.opacity = (Math.max(0, Math.min(1, there.value)) * wink.value).toFixed(3); };
  x.onUpdate = y.onUpdate = lean.onUpdate = bob.onUpdate = draw;
  rise.onUpdate = (r) => {
    draw();
    for (const k of Object.keys(skies) as Light[]) skies[k].style.transform = r ? 'translate3d(0,' + (-lift * r).toFixed(2) + 'px,0)' : '';
  };
  there.onUpdate = wink.onUpdate = fade;
  onView(() => { place(); draw(); });

  // Where the finger would have to be for the sail to be where it is now: taking
  // hold of it halfway back home does not make it jump.
  let blank = 0;
  let gx = 0;
  let gy = 0;
  const reachY = (d: number): number => (d < 0 ? reachUp : reachDown);

  return {
    el,
    light,
    sail: (on) => { there.set(on ? 1 : 0); },
    hold() {
      if (reduced()) return;
      x.snap(x.value);
      y.snap(y.value);
      gx = unband(x.value, reachX);
      gy = unband(y.value, reachY(y.value));
      bob.configure(0.16, 1).set(1.5);
    },
    drag(dx, dy, axis) {
      if (reduced()) return;
      if (axis !== 'y') x.snap(band(gx + dx, reachX));
      else x.configure(0.3, 1).set(0);
      if (axis !== 'x') y.snap(band(gy + dy, reachY(gy + dy)));
      else y.configure(0.3, 1).set(0);
      // The sail is a moment behind the hull, as it is on the water.
      lean.configure(0.32, 0.72).set((x.value / reachX) * HEEL);
      if (axis) bob.set(0);
    },
    release(vx, vy) {
      if (reduced()) return;
      const near = (v: number, at: number, max: number): number => v * PULL * Math.pow(1 - Math.min(Math.abs(at) / max, 1), 2);
      x.configure(0.62, 0.78).kick(near(vx, x.value, reachX)).set(0);
      y.configure(0.55, 0.86).kick(near(vy, y.value, reachY(y.value))).set(0);
      lean.configure(0.7, 0.55).set(0);
      bob.configure(0.4, 0.8).set(0);
    },
    dip() {
      if (reduced()) { wink.snap(0.45); wink.set(1); return; }
      bob.configure(0.42, 0.62).kick(210).set(0);
    },
    shake() {
      if (reduced()) { wink.snap(0.45); wink.set(1); return; }
      lean.configure(0.34, 0.24).kick(130).set(0);
    },
    raise(l) {
      if (l === line) return;
      const turn = (l == null) !== (line == null);
      if (l == null) {
        // Keep the old measure until the water is back down.
        line = null;
      } else { line = l; place(); }
      el.classList.toggle('raised', l != null);
      if (!turn) { rise.onUpdate!(rise.value); return; }
      if (!reduced()) { rise.set(l == null ? 0 : 1); return; }
      // Nothing travels: the sea fades out and is there again.
      el.classList.add('blank');
      window.clearTimeout(blank);
      blank = window.setTimeout(() => {
        rise.snap(line == null ? 0 : 1);
        el.classList.remove('blank');
      }, 180);
    },
    tick() {
      if (reduced()) { wink.snap(0.45); wink.set(1); }
    }
  };
}
