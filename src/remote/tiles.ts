// The TV's ten tiles. Held upright the phone shows its two rows as two columns;
// turned on its side it shows them as they are.

import type { Tile, TvState } from '../link/protocol';
import { glyphs } from '../data/marks';
import { Spring } from '../core/spring';
import { button, buzz, clamp, h, move, reduced } from './dom';
import { current, face } from './face';
import { onView, view } from './viewport';
import { ghost, press } from './press';

const HOLD = 340; // resting this long lifts a tile
const SLOP = 10;
const ROOM = 12;
const GAP = 12;

interface Cell {
  tile: Tile;
  el: HTMLButtonElement;
  x: Spring;
  y: Spring;
  z: Spring;
}

export interface TilesEvents {
  open(id: string): void;
  order(ids: string[]): boolean;
  close(): void;
  leave(): void;
}

export interface Tiles {
  el: HTMLElement;
  update(s: TvState | null): void;
  /** The line dropped: put down whatever is in the hand. */
  letGo(): void;
}

export function createTiles(on: TilesEvents): Tiles {
  const el = h('div', 'screen tiles');
  const out = button('quiet', 'Sign out', 'Sign out');
  const close = button('mark tr', 'Close', glyphs.close);
  const grid = h('div', 'grid');
  press(out, { tap: on.leave });
  press(close, { tap: on.close });
  el.append(out, close, grid);

  const cells: Record<string, Cell> = {};
  let order: string[] = [];
  let seen = '';
  let at: string | null = null; // where the TV is
  let hand: string | null = null; // under the finger
  let up = false; // and lifted
  let mine = 0; // until when our own new order outranks the TV's

  // ---- places -----------------------------------------------------------------
  let tw = 0;
  let th = 0;
  let ox = 0;
  let oy = 0;
  let long = 5;
  const measure = (): void => {
    const W = grid.clientWidth;
    const H = grid.clientHeight;
    long = Math.max(1, Math.ceil(order.length / 2));
    const cols = view.wide ? long : 2;
    const rows = view.wide ? 2 : long;
    // The TV's own 5:3, as large as fits, and flatter only if it must be.
    tw = Math.min((W - GAP * (cols - 1)) / cols, view.wide ? 260 : 300);
    th = Math.min(tw * 0.6, (H - GAP * (rows - 1)) / rows);
    ox = (W - tw * cols - GAP * (cols - 1)) / 2;
    oy = (H - th * rows - GAP * (rows - 1)) / 2;
  };
  const spot = (i: number): [number, number] => {
    const line = Math.floor(i / long);
    const pos = i % long;
    const [c, r] = view.wide ? [pos, line] : [line, pos];
    return [ox + c * (tw + GAP), oy + r * (th + GAP)];
  };
  const slotAt = (x: number, y: number): number => {
    const c = Math.round((x - ox) / (tw + GAP));
    const r = Math.round((y - oy) / (th + GAP));
    const line = clamp(view.wide ? r : c, 0, 1);
    const pos = clamp(view.wide ? c : r, 0, long - 1);
    return Math.min(line * long + pos, order.length - 1);
  };
  const settle = (jump: boolean): void => {
    order.forEach((id, i) => {
      const c = cells[id];
      if (id === hand && up) return;
      const [x, y] = spot(i);
      if (jump) { c.x.snap(x); c.y.snap(y); }
      else {
        c.x.configure(0.42, 0.9);
        c.y.configure(0.42, 0.9);
        move(c.x, x);
        move(c.y, y);
      }
    });
  };
  const layout = (): void => {
    if (!order.length) return;
    measure();
    grid.style.setProperty('--tw', tw + 'px');
    grid.style.setProperty('--th', th + 'px');
    settle(true);
  };
  onView(layout);

  // White means "this one": the finger's tile while there is one, else the TV's.
  const paint = (): void => {
    const id = hand || at;
    for (const k of order) {
      cells[k].el.classList.toggle('lit', k === id);
      if (k === at) cells[k].el.setAttribute('aria-current', 'true');
      else cells[k].el.removeAttribute('aria-current');
    }
  };

  // ---- one finger ---------------------------------------------------------------
  const make = (tile: Tile): Cell => {
    const b = button('glass tile', tile.title, face(tile));
    const c: Cell = { tile, el: b, x: new Spring(0), y: new Spring(0), z: new Spring(1).configure(0.3, 0.8) };
    const draw = (): void => {
      b.style.transform =
        'translate3d(' + c.x.value.toFixed(2) + 'px,' + c.y.value.toFixed(2) + 'px,0) scale(' + c.z.value.toFixed(4) + ')';
    };
    c.x.onUpdate = c.y.onUpdate = c.z.onUpdate = draw;

    let id = -1;
    let timer = 0;
    let px = 0;
    let py = 0;
    let gx = 0; // where in the tile it was taken
    let gy = 0;
    let was = '';
    let trail: Array<{ x: number; y: number; t: number }> = [];

    const lift = (): void => {
      up = true;
      was = order.join();
      gx = px - c.x.value;
      gy = py - c.y.value;
      b.classList.add('up');
      if (!reduced()) c.z.set(1.06);
      buzz(14);
    };
    const end = (keep: boolean, now: number): void => {
      window.clearTimeout(timer);
      id = -1;
      if (hand !== tile.id) return;
      const lifted = up;
      hand = null;
      up = false;
      b.classList.remove('up');
      if (!lifted) { paint(); return; }
      if (!keep) order = was.split(',');
      settle(false);
      // Let go in motion, it arrives in motion.
      const recent = trail.filter((p) => now - p.t <= 90);
      if (keep && recent.length > 1 && !reduced()) {
        const a = recent[0];
        const z = recent[recent.length - 1];
        const dt = Math.max(8, z.t - a.t) / 1000;
        c.x.configure(0.4, 0.8).kick(clamp((z.x - a.x) / dt, -2500, 2500));
        c.y.configure(0.4, 0.8).kick(clamp((z.y - a.y) / dt, -2500, 2500));
      }
      move(c.z, 1);
      if (keep && order.join() !== was) {
        if (on.order(order.slice())) mine = Date.now() + 1500;
        else { order = was.split(','); settle(false); }
      }
      paint();
    };

    b.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button > 0) return;
      try { b.setPointerCapture(e.pointerId); } catch (_e) { /* already gone */ }
      id = e.pointerId;
      px = e.clientX;
      py = e.clientY;
      trail = [{ x: px, y: py, t: e.timeStamp }];
      hand = tile.id;
      paint();
      timer = window.setTimeout(lift, HOLD);
    });
    b.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      if (!up) {
        if (Math.hypot(e.clientX - px, e.clientY - py) > SLOP) window.clearTimeout(timer);
        // Slide off and it is let go, slide back and it is meant again.
        const r = b.getBoundingClientRect();
        const over = e.clientX > r.left - ROOM && e.clientX < r.right + ROOM && e.clientY > r.top - ROOM && e.clientY < r.bottom + ROOM;
        hand = over ? tile.id : null;
        paint();
        return;
      }
      trail.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
      if (trail.length > 24) trail.shift();
      c.x.snap(e.clientX - gx);
      c.y.snap(e.clientY - gy);
      const to = slotAt(c.x.value, c.y.value);
      const from = order.indexOf(tile.id);
      if (to !== from) {
        order.splice(from, 1);
        order.splice(to, 0, tile.id);
        buzz(6);
        settle(false);
      }
    });
    b.addEventListener('pointerup', (e) => {
      if (e.pointerId !== id) return;
      const tapped = hand === tile.id && !up;
      end(true, e.timeStamp);
      if (tapped) on.open(tile.id);
    });
    b.addEventListener('pointercancel', (e) => { if (e.pointerId === id) end(false, e.timeStamp); });
    b.addEventListener('click', (e) => { if (!ghost(e)) on.open(tile.id); });
    drops.push(() => { if (id >= 0) end(false, 0); });
    return c;
  };
  const drops: Array<() => void> = [];

  return {
    el,
    letGo: () => drops.forEach((f) => f()),
    update(s) {
      if (!s || !s.tiles.length) return;
      at = current(s);
      const ids = s.tiles.map((t) => t.id);
      const what = s.tiles.map((t) => t.id + '\t' + t.title).sort().join('\n');
      if (what !== seen) {
        // Different tiles altogether: only ever happens once, at the start.
        drops.forEach((f) => f());
        drops.length = 0;
        seen = what;
        grid.textContent = '';
        order = ids;
        s.tiles.forEach((t) => { cells[t.id] = make(t); });
        order.forEach((id) => grid.append(cells[id].el));
        layout();
      } else if (!up && ids.join() !== order.join() && Date.now() > mine) {
        order = ids;
        settle(false);
      }
      if (ids.join() === order.join()) mine = 0;
      paint();
    }
  };
}
