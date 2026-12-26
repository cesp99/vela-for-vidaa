// One finger on the water. Decides, as early as it safely can, whether it is a
// tap or a swipe, and along which axis; reports every pixel on the way so the
// sail can follow.

export type Dir = 'left' | 'right' | 'up' | 'down';
export type Axis = 'x' | 'y' | null;

export interface Swipe {
  down(): void;
  /** Every movement, in pixels since the finger landed. */
  drag(dx: number, dy: number, axis: Axis): void;
  step(dir: Dir): void;
  tap(): void;
  /** Finger gone. Velocities in px/s. */
  end(vx: number, vy: number): void;
}

const SLOP = 10; // travel before it stops being a tap
const FIRST = 24; // travel to the first step
const STEP = 62; // travel to each further step
const TURN = 38; // coming back this far from the furthest point steps back
const LONG = 700; // a finger resting this long is not a tap
const DECAY = 0.98; // how far a flick carries: v/1000 * d/(1-d)
const CARRY = 3; // at most this many steps after the finger has left
const GAPS = [70, 95, 130]; // and they slow down, as something thrown does

const project = (v: number): number => ((v / 1000) * DECAY) / (1 - DECAY);

export function watchSwipe(el: HTMLElement, on: Swipe): { cancel(): void } {
  let id = -1;
  let x0 = 0;
  let y0 = 0;
  let t0 = 0;
  let axis: Axis = null;
  let steps = 0;
  let sign = 0; // way of the last step
  let ref = 0; // where the last step happened
  let far = 0; // furthest point since then
  let trail: Array<{ x: number; y: number; t: number }> = [];
  let carry = 0;

  const dirOf = (s: number): Dir => (axis === 'x' ? (s > 0 ? 'right' : 'left') : s > 0 ? 'down' : 'up');
  const step = (s: number, at: number): void => {
    steps++;
    sign = s;
    ref = far = at;
    on.step(dirOf(s));
  };

  const speed = (now: number): [number, number] => {
    const recent = trail.filter((p) => now - p.t <= 90);
    if (recent.length < 2) return [0, 0];
    const a = recent[0];
    const b = recent[recent.length - 1];
    const dt = Math.max(8, b.t - a.t) / 1000;
    return [(b.x - a.x) / dt, (b.y - a.y) / dt];
  };

  el.addEventListener('pointerdown', (e) => {
    // Only the first finger counts; a second one is a palm or a mistake.
    if (!e.isPrimary || e.button > 0) return;
    window.clearTimeout(carry); // touching stops what the last flick left running
    try { el.setPointerCapture(e.pointerId); } catch (_e) { /* already gone */ }
    id = e.pointerId;
    x0 = e.clientX;
    y0 = e.clientY;
    t0 = e.timeStamp;
    axis = null;
    steps = sign = ref = far = 0;
    trail = [{ x: x0, y: y0, t: t0 }];
    on.down();
  });

  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const dx = e.clientX - x0;
    const dy = e.clientY - y0;
    trail.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
    if (trail.length > 24) trail.shift();
    if (!axis && Math.hypot(dx, dy) > SLOP) axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    on.drag(dx, dy, axis);
    if (!axis) return;

    const at = axis === 'x' ? dx : dy;
    if (!steps) {
      if (Math.abs(at) >= FIRST) step(Math.sign(at), Math.sign(at) * FIRST);
    }
    if (!steps) return;
    if ((at - far) * sign > 0) far = at;
    if ((far - at) * sign >= TURN) step(-sign, at);
    while ((at - ref) * sign >= STEP) step(sign, ref + sign * STEP);
  });

  const finish = (e: PointerEvent, kept: boolean): void => {
    if (e.pointerId !== id) return;
    id = -1;
    const [vx, vy] = kept ? speed(e.timeStamp) : [0, 0];
    on.end(axis === 'y' ? 0 : vx, axis === 'x' ? 0 : vy);
    // The system took the finger (a call, an edge gesture): that was not for us.
    if (!kept) return;
    if (!axis) {
      if (e.timeStamp - t0 < LONG) on.tap();
      return;
    }
    const v = axis === 'x' ? vx : vy;
    const at = axis === 'x' ? e.clientX - x0 : e.clientY - y0;
    if (!steps) {
      // Too short to have stepped, but thrown.
      if (Math.abs(at + project(v)) >= FIRST && Math.sign(v) === Math.sign(at)) step(Math.sign(v), at);
    }
    if (!steps || Math.sign(v) !== sign) return;
    let left = Math.min(CARRY, Math.floor(Math.abs(project(v)) / STEP));
    let i = 0;
    const next = (): void => {
      if (!left--) return;
      carry = window.setTimeout(() => { on.step(dirOf(sign)); next(); }, GAPS[i++]);
    };
    next();
  };
  el.addEventListener('pointerup', (e) => finish(e, true));
  el.addEventListener('pointercancel', (e) => finish(e, false));

  return { cancel: () => window.clearTimeout(carry) };
}
