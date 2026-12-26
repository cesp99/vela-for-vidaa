// What every page is made of: a pane of the tiles' dark glass that turns white
// when you are on it, and a column of them.

import { Spring } from '../core/spring';
import { pointing } from '../core/pointer';
import { reduced } from '../core/prefs';
import { glyphs } from '../data/marks';
import { clamp, go, h } from '../home/dom';
import type { Glass, Home } from '../home/index';

export class Pane {
  el: HTMLElement;
  private faces: HTMLElement[];
  private glass: Glass;
  private on = new Spring(0).configure(0.2, 1);
  private size = new Spring(1).configure(0.34, 0.78);

  /** `lift` is how much it grows when you are on it. */
  constructor(home: Home, parent: HTMLElement, cls: string, private lift: number) {
    this.el = h('div', 'pg-pane ' + cls);
    this.glass = home.glass(this.el);
    const dark = h('div', 'sl-face pg-dark');
    const lit = h('div', 'sl-face sl-lit');
    this.faces = [dark, lit];
    this.el.append(dark, lit);
    parent.appendChild(this.el);
    this.on.onUpdate = (v) => {
      lit.style.opacity = clamp(v, 0, 1).toFixed(3);
      dark.style.opacity = clamp(1 - v * 2.4, 0, 1).toFixed(3);
    };
    this.size.onUpdate = (v) => { lit.style.transform = 'scale(' + v.toFixed(4) + ')'; };
  }

  /** The dark and the lit face carry the same lettering. */
  fill(write: (face: HTMLElement) => void): this {
    this.faces.forEach(write);
    return this;
  }

  at(x: number, y: number): this {
    this.el.style.transform =
      'translate3d(calc(var(--u) * ' + x.toFixed(2) + '),calc(var(--u) * ' + y.toFixed(2) + '),0)';
    this.glass.at(x, y);
    return this;
  }

  light(on: boolean, now = false): void {
    this.el.style.zIndex = on ? '1' : '0';
    this.faces[1].style.willChange = on ? 'transform, opacity' : ''; // one layer, not one per pane
    if (now) {
      this.on.snap(on ? 1 : 0);
      this.size.snap(on ? this.lift : 1);
    } else {
      go(this.on, on ? 1 : 0);
      go(this.size, on ? this.lift : 1);
    }
  }

  /** The press, and the answer to a key that leads nowhere. */
  nudge(): void {
    if (!reduced()) this.size.kick(-0.55);
  }

  pointer(over: () => void, press: (e: MouseEvent) => void): this {
    this.el.addEventListener('mousemove', () => { if (pointing()) over(); });
    this.el.addEventListener('click', (e) => { over(); press(e); });
    return this;
  }

  off(): void {
    this.glass.off();
  }
}

export interface Row {
  id: string;
  label: string;
  value?: string;
  /** This is the current choice. */
  mark?: boolean;
  /** 0 to 1, drawn as a bar beside the value. */
  level?: number;
  /** What the page says about the row while you are on it. */
  line?: string;
  ok?(): void;
  step?(d: -1 | 1): void;
}

const W = 674;
const H = 84;
const PITCH = (W - H) / 6; // seven rows make a square: 674 by 674
const X = 1149; // the home grid's fourth column

/** Height of a column of `n` rows. */
export const tall = (n: number): number => (n - 1) * PITCH + H;

interface Live { row: Row; pane: Pane }

export class Column {
  at = -1;
  private live: Live[] = [];
  private top = 0;
  private offset = new Spring(0).configure(0.36, 1);

  /**
   * At most `max` rows are in view and the last of them stands on `floor`. Up to
   * four rows start level with the title, so a short list never sinks away.
   */
  constructor(
    private home: Home,
    private parent: HTMLElement,
    private opt: { floor: number; max: number; moved(): void }
  ) {
    this.offset.onUpdate = () => this.place();
  }

  /** Rows with a known id are updated where they are; the rest come and go. */
  set(rows: Row[]): void {
    const held = this.current();
    const old = this.live;
    this.live = rows.map((row) => {
      const same = old.filter((l) => l.row.id === row.id)[0];
      return { row, pane: same ? same.pane : this.make(row.id) };
    });
    old.forEach((l) => {
      if (this.live.some((n) => n.pane === l.pane)) return;
      l.pane.off();
      this.parent.removeChild(l.pane.el);
    });
    this.live.forEach((l) => l.pane.fill((f) => write(f, l.row)));
    this.top = this.opt.floor - tall(clamp(rows.length, 4, this.opt.max));
    if (this.at >= 0) {
      let i = held ? this.find(held.id) : -1;
      if (i < 0) i = Math.min(this.at, rows.length - 1);
      this.at = i;
      this.live.forEach((l, k) => l.pane.light(k === i));
      if (!held || i < 0 || this.live[i].row.id !== held.id) this.opt.moved();
    }
    this.scroll();
    this.place();
  }

  private make(id: string): Pane {
    const pane = new Pane(this.home, this.parent, 'pg-row', 1.035);
    pane.pointer(
      // The rows peeking in above and below take a click to come nearer. If
      // hovering did it, the list would run away under the pointer.
      () => { if (this.inView(this.find(id))) this.focus(this.find(id)); },
      (e) => {
        if (this.find(id) !== this.at) return this.focus(this.find(id));
        // On a row with a bar, a click on either side of its end moves it there.
        const row = this.current();
        if (!row || !row.step) return this.ok();
        const end = pane.el.querySelector('.sl-lit .pg-bar i') as HTMLElement;
        row.step(e.clientX > end.getBoundingClientRect().right ? 1 : -1);
      }
    );
    return pane;
  }

  private inView(i: number): boolean {
    const k = i - this.offset.target;
    return k >= 0 && k < this.opt.max;
  }

  find(id: string): number {
    for (let i = 0; i < this.live.length; i++) if (this.live[i].row.id === id) return i;
    return -1;
  }

  current(): Row | null {
    return this.at >= 0 && this.live[this.at] ? this.live[this.at].row : null;
  }

  count(): number {
    return this.live.length;
  }

  focus(i: number, now = false): void {
    if (i === this.at || i >= this.live.length) return;
    if (this.at >= 0 && this.live[this.at]) this.live[this.at].pane.light(false, now);
    this.at = i;
    if (i >= 0) this.live[i].pane.light(true, now);
    this.scroll();
    this.opt.moved();
  }

  move(d: -1 | 1): void {
    const next = this.at + d;
    if (next < 0 || next >= this.live.length) this.nudge();
    else this.focus(next);
  }

  nudge(): void {
    if (this.at >= 0) this.live[this.at].pane.nudge();
  }

  ok(): void {
    const row = this.current();
    if (!row || !row.ok) return;
    this.nudge();
    row.ok();
  }

  /** Which row is beside this height, among those in view. */
  beside(y: number): number {
    const i = Math.round((y - this.top) / PITCH + this.offset.target);
    return clamp(i, 0, this.live.length - 1);
  }

  /** Middle of the focused row. */
  y(): number {
    return this.top + (this.at - this.offset.target) * PITCH + H / 2;
  }

  off(): void {
    this.live.forEach((l) => l.pane.off());
  }

  private scroll(): void {
    const room = Math.max(0, this.live.length - this.opt.max);
    let o = clamp(this.offset.target, 0, room);
    if (this.at >= 0) o = clamp(o, this.at - this.opt.max + 1, this.at);
    if (o !== this.offset.target) go(this.offset, o);
  }

  // The row below the window runs off the screen and the one above it is faint,
  // which is how you can tell there are more, and where a pointer finds them.
  private place(): void {
    this.live.forEach((l, i) => {
      const k = i - this.offset.value;
      l.pane.at(X, this.top + k * PITCH);
      l.pane.el.style.opacity = (k >= 0 ? 1 : clamp(1 + k * 0.7, 0, 1) * clamp((k + 1.4) * 2.5, 0, 1)).toFixed(3);
      l.pane.el.style.visibility = k < -1.4 || k > this.opt.max + 1 ? 'hidden' : 'visible';
    });
  }
}

function write(face: HTMLElement, row: Row): void {
  if (!face.firstChild) {
    face.append(h('div', 'pg-label'), h('div', 'pg-bar', '<i></i>'), h('div', 'pg-value'));
  }
  const [label, bar, value] = Array.prototype.slice.call(face.children) as HTMLElement[];
  label.textContent = row.label;
  value.classList.toggle('is-mark', !!row.mark);
  if (row.mark) value.innerHTML = glyphs.check;
  else value.textContent = row.value || '';
  face.classList.toggle('is-level', row.level != null);
  (bar.firstChild as HTMLElement).style.transform = 'scaleX(' + (row.level || 0).toFixed(3) + ')';
}
