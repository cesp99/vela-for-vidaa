// The home screen. A sea fills the screen, ten tiles of dark glass sit on the
// water, and the one you are on turns white, like the sail.

import './frame.css';
import './sail.css';

import type { LauncherBridge } from '../bridge/bridge';
import type { Action } from '../core/input';
import type { Dest } from '../data/catalog';
import { HOME, cleanOrder } from '../data/catalog';
import { hhmm, now, onMinute, shortDate } from '../core/clock';
import { onFit, win } from '../core/fit';
import { pointing } from '../core/pointer';
import { onPrefs, prefs, reduced } from '../core/prefs';
import { Spring } from '../core/spring';
import { openView } from '../core/views';
import { glyphs } from '../data/marks';
import { course, phase } from './daylight';
import type { Light } from './daylight';
import { clamp, go, h } from './dom';
import { createStage } from './stage';

import seaDawn from '../assets/sail/sea-dawn.webp';
import seaDay from '../assets/sail/sea-day.webp';
import seaDusk from '../assets/sail/sea-dusk.webp';
import seaNight from '../assets/sail/sea-night.webp';
import boatDawn from '../assets/sail/boat-dawn.webp';
import boatDay from '../assets/sail/boat-day.webp';
import boatDusk from '../assets/sail/boat-dusk.webp';
import boatNight from '../assets/sail/boat-night.webp';
import glassDawn from '../assets/sail/glass-dawn.png';
import glassDay from '../assets/sail/glass-day.png';
import glassDusk from '../assets/sail/glass-dusk.png';
import glassNight from '../assets/sail/glass-night.png';

const SEA: Record<Light, string> = { dawn: seaDawn, day: seaDay, dusk: seaDusk, night: seaNight };
const BOAT: Record<Light, string> = { dawn: boatDawn, day: boatDay, dusk: boatDusk, night: boatNight };
const GLASS: Record<Light, string> = { dawn: glassDawn, day: glassDay, dusk: glassDusk, night: glassNight };
const LIGHTS: Light[] = ['dawn', 'day', 'dusk', 'night'];

export interface Home {
  el: HTMLElement;
  handle(a: Action): void;
  start(): void;
  /** Go somewhere as if it had been picked on screen, from any state. */
  open(id: string): void;
  /** Leave whatever is playing and show the tiles. */
  showTiles(): void;
  /** Tiles sink away and only the sea and the clock remain. */
  rest(on: boolean): void;
  order(): string[];
  /** Tiles glide to their new places. Unknown or missing ids are repaired. */
  setOrder(ids: string[]): void;
  focused(): string;
  playing(): string | null;
  /** Which sea is showing, for anything that wants to match it. */
  light(): Light;
  onChange(cb: () => void): void;
  /** Make room for something else: 'page' sinks the tiles, holds the sea back
   *  and brings the sail to the open side; 'glance' only takes the white off. */
  away(how: Away): void;
  /** Fill an element with the tiles' own glass. (x, y) is its place on the frame. */
  glass(el: HTMLElement): Glass;
}
export type Away = 'page' | 'glance' | null;
export interface Glass {
  at(x: number, y: number): void;
  off(): void;
}

// 1080p geometry. Five columns, two rows, tvOS' own 5:3 icon shape.
const COLS = 5;
const TW = 323;
const TH = 194;
const GAP = 28;
const X0 = 96;
const Y0 = 610;
const LIFT = 1.1;
const HUSH = 0.34; // how far the sea is held back behind a page, so text reads; the sail is not
const slotX = (i: number): number => X0 + (i % COLS) * (TW + GAP);
const slotY = (i: number): number => Y0 + Math.floor(i / COLS) * (TH + GAP);

export function face(d: Dest): string {
  if (d.kind === 'input' || !glyphs[d.id]) {
    const m = /^(HDMI) (\d)$/.exec(d.title);
    return '<div class="sl-src">' + (m ? '<span>' + m[1] + '</span> ' + m[2] : d.title) + '</div>';
  }
  return '<div class="sl-app"><i>' + glyphs[d.id] + '</i>' + d.title + '</div>';
}

interface Cell {
  dest: Dest;
  el: HTMLElement;
  lit: HTMLElement;
  on: Spring;
  size: Spring;
  lean: Spring;
  x: Spring;
  y: Spring;
}

export function createHome(bridge: LauncherBridge): Home {
  const shell = h('div', 'shell');
  const root = h('div', 'look sl');
  shell.appendChild(root);
  const u = (): number => win.u;
  const listeners: Array<() => void> = [];
  const changed = (): void => listeners.forEach((f) => f());

  // ---- The sea ------------------------------------------------------------
  const sea = h('div', 'sl-sea');
  const skies = {} as Record<Light, HTMLElement>;
  const boats = {} as Record<Light, HTMLElement>;
  LIGHTS.forEach((l) => { skies[l] = h('div', 'sl-sky'); });
  LIGHTS.forEach((l) => { boats[l] = h('div', 'sl-boat'); });
  const water = h('div', 'sl-water');
  LIGHTS.forEach((l) => water.appendChild(skies[l]));
  sea.appendChild(water);
  LIGHTS.forEach((l) => sea.appendChild(boats[l]));
  root.appendChild(sea);

  let sx = 0;
  let sy = 0;
  let sz = 1;
  const drawSea = (): void => {
    const k = u();
    sea.style.transform =
      'translate3d(' + (sx * k).toFixed(2) + 'px,' + (sy * k).toFixed(2) + 'px,0) scale(' + sz.toFixed(4) + ')';
  };
  const panX = new Spring(0).configure(0.9, 1, 0.02);
  const panY = new Spring(0).configure(0.9, 1, 0.02);
  const dive = new Spring(0).configure(0.55, 1);
  panX.onUpdate = (v) => { sx = v; drawSea(); };
  panY.onUpdate = (v) => { sy = v; drawSea(); };
  dive.onUpdate = (p) => { sz = 1 + p * 0.07; drawSea(); };

  // ---- Light --------------------------------------------------------------
  const glass: Array<Record<Light, HTMLElement>> = [];
  let mix = LIGHTS.map(() => 0); // how much of each light is on screen, adding up to 1
  const show = (n: HTMLElement, url: string, o: number): void => {
    if (o > 0 && !n.style.backgroundImage) n.style.backgroundImage = 'url(' + url + ')';
    n.style.opacity = o.toFixed(3);
    n.style.visibility = o > 0 ? 'visible' : 'hidden';
  };
  // Paint order is LIGHTS; each one fades in over those below it, which stay
  // solid, so the picture never dips toward black halfway.
  const cover = (i: number): number =>
    mix[i] > 0 ? mix[i] / mix.slice(0, i + 1).reduce((a, b) => a + b, 0) : 0;
  const stain = (g: Record<Light, HTMLElement>): void =>
    LIGHTS.forEach((l, i) => show(g[l], GLASS[l], cover(i)));

  // Glass is a pre-blurred copy of the same sea, lined up with the screen.
  // It looks like backdrop blur and costs the TV nothing.
  function glaze(el: HTMLElement): Glass {
    const g = {} as Record<Light, HTMLElement>;
    LIGHTS.forEach((l) => { g[l] = h('div', 'sl-glass'); el.appendChild(g[l]); });
    glass.push(g);
    stain(g);
    return {
      at: (x, y) => {
        const p =
          'calc(var(--sea-x) - var(--u) * ' + x.toFixed(2) + ') calc(var(--sea-y) - var(--u) * ' + y.toFixed(2) + ')';
        LIGHTS.forEach((l) => { g[l].style.backgroundPosition = p; });
      },
      off: () => {
        const i = glass.indexOf(g);
        if (i >= 0) glass.splice(i, 1);
      }
    };
  }

  // ---- Tiles --------------------------------------------------------------
  const deck = h('div', 'sl-deck');
  root.appendChild(deck);
  const byId: Record<string, Cell> = {};
  let order = prefs.order.slice();

  HOME.forEach((d) => {
    const slot = order.indexOf(d.id);
    const el = h('div', 'sl-tile');
    const g = glaze(el);
    const dark = h('div', 'sl-face', face(d));
    const lit = h('div', 'sl-face sl-lit', face(d));
    el.append(dark, lit);
    deck.appendChild(el);

    const c: Cell = {
      dest: d,
      el,
      lit,
      on: new Spring(0).configure(0.2, 1),
      size: new Spring(1).configure(0.34, 0.78),
      lean: new Spring(0).configure(0.36, 0.8, 0.02),
      x: new Spring(slotX(slot)).configure(0.5, 0.86, 0.02),
      y: new Spring(slotY(slot)).configure(0.5, 0.86, 0.02)
    };
    byId[d.id] = c;
    const draw = (): void => {
      lit.style.transform =
        'translate3d(' + (c.lean.value * u()).toFixed(2) + 'px,0,0) scale(' + c.size.value.toFixed(4) + ')';
    };
    // Positions are written in screen units, so they need no measuring and
    // survive a resize.
    const place = (): void => {
      el.style.transform =
        'translate3d(calc(var(--u) * ' + c.x.value.toFixed(2) + '),calc(var(--u) * ' + c.y.value.toFixed(2) + '),0)';
      g.at(c.x.value, c.y.value);
    };
    // The dark lettering is gone before the light one is half in, so the two
    // never show through each other.
    c.on.onUpdate = (v) => {
      lit.style.opacity = clamp(v, 0, 1).toFixed(3);
      dark.style.opacity = clamp(1 - v * 2.4, 0, 1).toFixed(3);
    };
    c.size.onUpdate = draw;
    c.lean.onUpdate = draw;
    c.x.onUpdate = place;
    c.y.onUpdate = place;
    place();
    el.addEventListener('click', () => { if (!stage.playing()) { focus(order.indexOf(d.id)); launch(); } });
    el.addEventListener('mousemove', () => { if (pointing() && !stage.playing()) focus(order.indexOf(d.id)); });
  });
  const cell = (slot: number): Cell => byId[order[slot]];

  // ---- Clock and light ----------------------------------------------------
  const clock = h('div', 'sl-clock');
  const date = h('span', 'sl-date');
  const time = h('span', 'sl-time');
  clock.append(date, time);
  // What the menu key opens hangs from the clock; a pointer finds it there.
  clock.addEventListener('click', () => { if (!stage.playing()) openView('quick'); });
  root.appendChild(clock);

  // Everything on screen that depends on the light, for the mix as it is now.
  let hull = 1;
  const tint = (w: number[]): void => {
    mix = w;
    LIGHTS.forEach((l, i) => {
      show(skies[l], SEA[l], cover(i));
      show(boats[l], BOAT[l], cover(i) * hull);
    });
    glass.forEach(stain);
  };
  // The boat keeps to its course, or to the open water beside a page.
  let along = 0;
  const berth = new Spring(0).configure(1.1, 1);
  const sail = (): void => {
    const x = 60 + along * (1320 - 800 * berth.value);
    LIGHTS.forEach((l) => {
      boats[l].style.transform = 'translate3d(calc(var(--u) * ' + x.toFixed(1) + '),0,0)';
    });
  };
  berth.onUpdate = sail;

  const outside = (d: Date): number[] => {
    const p = prefs.sea === 'auto' ? phase(d) : { a: prefs.sea, b: prefs.sea, mix: 0 };
    return LIGHTS.map((l) => (l === p.a ? 1 - p.mix : 0) + (l === p.b ? p.mix : 0));
  };
  let light: Light = 'night';
  let from = mix;
  let to = mix;
  const tide = new Spring(1).configure(4.5, 1);
  tide.onUpdate = (p) => {
    // The last half percent cannot be seen, and costs a full screen every frame.
    if (p > 0.995 && p < 1) { tide.snap(1); return; }
    tint(to.map((w, i) => (p >= 1 ? w : from[i] + (w - from[i]) * p)));
    if (p >= 1) LIGHTS.forEach((l) => { skies[l].style.willChange = ''; });
  };
  const paint = (d: Date): void => {
    date.textContent = shortDate(d);
    time.textContent = hhmm(d);
    along = course(d);
    sail();
    to = outside(d);
    if (tide.value === 1) tint(to);
    const next = LIGHTS[to.indexOf(Math.max.apply(null, to))];
    if (next !== light) { light = next; changed(); }
  };
  onMinute(paint);

  // Choosing another sea is a slow change of light, once its picture is ready.
  let seaPref = prefs.sea;
  let turn = 0;
  const relight = (): void => {
    const mine = ++turn;
    const img = new Image();
    const begin = (): void => {
      if (mine !== turn) return;
      from = mix.slice();
      LIGHTS.forEach((l) => { skies[l].style.willChange = 'opacity'; });
      tide.snap(0);
      paint(now());
      tide.set(1);
    };
    const w = outside(now());
    img.src = SEA[LIGHTS[w.indexOf(Math.max.apply(null, w))]];
    img.decode().then(begin, begin);
  };
  onPrefs(() => {
    if (prefs.sea !== seaPref) { seaPref = prefs.sea; relight(); }
    if (prefs.order.join() !== order.join()) arrange(prefs.order);
  });

  // ---- Focus --------------------------------------------------------------
  let at = -1;
  function focus(slot: number, dir?: Action): void {
    if (slot === at) return;
    if (at >= 0) {
      const old = cell(at);
      go(old.on, 0);
      go(old.size, 1);
      go(old.lean, 0);
      old.el.style.zIndex = '1';
    }
    at = slot;
    const c = cell(slot);
    c.el.style.zIndex = '2';
    // Arrive from the side you came from, then settle.
    if (!reduced() && (dir === 'left' || dir === 'right')) c.lean.snap(dir === 'right' ? -26 : 26);
    go(c.on, 1);
    go(c.size, LIFT);
    go(c.lean, 0);
    look(slot);
    changed();
  }

  // The camera turns a hair toward what you are looking at.
  function look(slot: number): void {
    go(panX, (2 - (slot % COLS)) * 7);
    go(panY, slot < COLS ? 3 : -3);
  }

  function bump(dir: Action): void {
    if (reduced()) return;
    if (dir === 'left' || dir === 'right') cell(at).lean.kick(dir === 'right' ? 520 : -520);
    else cell(at).size.kick(-0.9);
  }

  function arrange(ids: string[]): void {
    const held = at >= 0 ? order[at] : null;
    order = cleanOrder(ids);
    order.forEach((id, slot) => {
      go(byId[id].x, slotX(slot));
      go(byId[id].y, slotY(slot));
    });
    // Focus belongs to the tile, not to the place it stood in.
    if (held) { at = order.indexOf(held); look(at); }
    changed();
  }

  // ---- Launch: the tile opens until it is the whole screen ----------------
  const stage = createStage(bridge);
  // With a pointer, anywhere on the stage is the way back.
  stage.el.addEventListener('click', () => showTiles());
  const gate = h('div', 'sl-gate');
  const rider = h('div', 'sl-rider');
  root.append(gate, rider, stage.el);
  const grow = new Spring(0).configure(0.5, 1);
  grow.onUpdate = (raw) => {
    const k = u();
    // First the tile turns black where it stands, then it opens. Doing one
    // after the other keeps the two letterings from crossing.
    const o = clamp(raw * 22, 0, 1);
    const p = clamp((raw - 0.045) / 0.955, 0, 1);
    (cell(at).lit.firstElementChild as HTMLElement).style.opacity = raw > 0.0005 ? '0' : '1';
    const cx = slotX(at) + TW / 2;
    const cy = slotY(at) + TH / 2;
    const wide = (TW * LIFT) / 1920;
    const tall = (TH * LIFT) / 1080;
    const over = 1.26; // past the edges of the window, so its round corners are outside
    gate.style.opacity = o.toFixed(3);
    gate.style.transform =
      'translate3d(' + ((cx - 960) * (1 - p) * k).toFixed(2) + 'px,' +
      ((cy - 540) * (1 - p) * k).toFixed(2) + 'px,0) scale(' +
      (wide + (over * win.w / 1920 - wide) * p).toFixed(4) + ',' + (tall + (over * win.h / 1080 - tall) * p).toFixed(4) + ')';
    // The name stays with you: from the tile to the middle of the screen.
    rider.style.opacity = o.toFixed(3);
    rider.style.transform =
      'translate3d(' + ((cx + (960 - cx) * p - TW / 2) * k).toFixed(2) + 'px,' +
      ((cy + (508 - cy) * p - TH / 2) * k).toFixed(2) + 'px,0) scale(' + (LIFT + 0.12 * p).toFixed(4) + ')';
  };

  function launch(): void {
    const c = cell(at);
    if (c.dest.kind === 'system') {
      openView(c.dest.id);
      return;
    }
    rider.innerHTML = face(c.dest);
    if (!reduced()) c.size.kick(-1.6);
    stage.enter(c.dest);
    go(grow, 1);
    go(dive, 1);
    changed();
  }

  function showTiles(): void {
    if (!stage.playing()) return;
    stage.leave();
    go(grow, 0);
    go(dive, 0);
    changed();
  }

  function open(id: string): void {
    const slot = order.indexOf(id);
    if (slot < 0) {
      showTiles();
      openView(id);
      return;
    }
    const was = stage.playing();
    if (was && was.id === id) return;
    if (was) {
      // Changing channel: the screen is already open, so only the name changes,
      // and closing it later returns to the new tile.
      const old = cell(at);
      (old.lit.firstElementChild as HTMLElement).style.opacity = '1';
      if (byId[id].dest.kind === 'system') showTiles();
    }
    focus(slot);
    launch();
  }

  // ---- Rest and pages: the tiles sink away --------------------------------
  let resting = false;
  let paged = false;
  const ebb = new Spring(0).configure(0.9, 1);
  ebb.onUpdate = (p) => {
    deck.style.opacity = clamp(1 - p * 1.15, 0, 1).toFixed(3);
    deck.style.transform = 'translate3d(0,calc(var(--u) * ' + (reduced() ? 0 : p * 46).toFixed(2) + '),0)';
    deck.style.visibility = p > 0.985 ? 'hidden' : 'visible';
  };
  const sink = (): void => { ebb.configure(resting ? 1.6 : paged ? 0.36 : 0.5, 1).set(resting || paged ? 1 : 0); };

  const hush = new Spring(0).configure(0.6, 1);
  hush.onUpdate = (p) => { water.style.opacity = (1 - p * HUSH).toFixed(3); };
  hush.onRest = () => { water.style.willChange = ''; };
  // With less motion the boat does not cross the water: it fades out and in.
  const veil = new Spring(1).configure(0.3, 1);
  veil.onUpdate = (v) => { hull = clamp(v, 0, 1); tint(mix); };
  veil.onRest = () => { if (veil.value === 0) { berth.snap(paged ? 1 : 0); veil.set(1); } };

  function away(how: Away): void {
    const page = how === 'page';
    if (at >= 0) {
      go(cell(at).on, how === 'glance' ? 0 : 1);
      go(cell(at).size, how === 'glance' ? 1 : LIFT);
    }
    if (page === paged) return;
    paged = page;
    sink();
    water.style.willChange = 'opacity';
    hush.set(page ? 1 : 0);
    if (reduced()) veil.set(0);
    else berth.set(page ? 1 : 0);
  }

  function handle(a: Action): void {
    if (stage.playing()) {
      if (a === 'back' || a === 'menu') showTiles();
      return;
    }
    const col = at % COLS;
    if (a === 'select') launch();
    else if (a === 'left') col > 0 ? focus(at - 1, a) : bump(a);
    else if (a === 'right') col < COLS - 1 ? focus(at + 1, a) : bump(a);
    else if (a === 'up') at >= COLS ? focus(at - COLS, a) : bump(a);
    else if (a === 'down') at < COLS ? focus(at + COLS, a) : bump(a);
  }

  // The few things written in pixels rather than in units.
  onFit(() => {
    drawSea();
    HOME.forEach((d) => { const s = byId[d.id].size; if (s.onUpdate) s.onUpdate(s.value); });
    if (stage.playing() && grow.onUpdate) grow.onUpdate(grow.value);
  });

  return {
    el: shell,
    handle,
    start: () => focus(0),
    open,
    showTiles,
    rest: (on) => { resting = on; sink(); },
    order: () => order.slice(),
    setOrder: arrange,
    focused: () => order[Math.max(0, at)],
    playing: () => { const d = stage.playing(); return d ? d.id : null; },
    light: () => light,
    onChange: (cb) => { listeners.push(cb); },
    away,
    glass: glaze
  };
}
