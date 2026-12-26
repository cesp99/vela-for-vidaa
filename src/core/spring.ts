// Vela spring engine.
//
// A single shared requestAnimationFrame loop (`ticker`) drives every active
// spring. Springs register themselves when they start moving and deregister
// when they settle, so an idle UI costs nothing. Springs are INTERRUPTIBLE:
// retargeting keeps the current value and velocity (no visible jump), and
// velocity can be handed off via `kick()`.
//
// Only `transform` and `opacity` should ever be driven by these springs
// (compositor-friendly), via the consumer's `onUpdate` callback.

import { meter } from './meter';

type TickCb = (dt: number) => void;

class Ticker {
  private cbs: TickCb[] = [];
  private running = false;
  private last = 0;
  private rafId = 0;

  add(cb: TickCb): void {
    if (this.cbs.indexOf(cb) !== -1) return;
    this.cbs.push(cb);
    if (!this.running) this.startLoop();
  }

  remove(cb: TickCb): void {
    const i = this.cbs.indexOf(cb);
    if (i !== -1) this.cbs.splice(i, 1);
    if (this.cbs.length === 0) this.stopLoop();
  }

  private startLoop(): void {
    this.running = true;
    this.last = now();
    this.rafId = requestAnimationFrame(this.frame);
  }

  private stopLoop(): void {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    meter.still();
  }

  private frame = (stamp: number): void => {
    if (!this.running) return;
    meter.frame(stamp);
    const t = now();
    // Clamp dt so a stalled tab / slow frame can't explode the integrator.
    let dt = (t - this.last) / 1000;
    this.last = t;
    if (dt > 0.064) dt = 0.064;
    if (dt < 0) dt = 0;
    // Iterate over a snapshot: callbacks may add/remove springs mid-tick.
    const snapshot = this.cbs.slice();
    for (let i = 0; i < snapshot.length; i++) snapshot[i](dt);
    if (this.running) this.rafId = requestAnimationFrame(this.frame);
  };
}

function now(): number {
  return typeof performance !== 'undefined' && performance.now
    ? performance.now()
    : Date.now();
}

export const ticker: {
  add(cb: (dt: number) => void): void;
  remove(cb: (dt: number) => void): void;
} = new Ticker();

export interface SpringOpts {
  response?: number;
  damping?: number;
}

const REST_DELTA = 0.001;
// Fixed-size physics substep for stability on slow frames.
const SUBSTEP = 1 / 240;

export class Spring {
  value: number;
  velocity = 0;
  target: number;
  onUpdate: ((v: number) => void) | null = null;
  onRest: (() => void) | null = null;

  private response: number;
  private damping: number;
  private fine = REST_DELTA;
  private active = false;
  private tick = (dt: number): void => this.step(dt);

  constructor(initial = 0, opts?: SpringOpts) {
    this.value = initial;
    this.target = initial;
    this.response = opts && opts.response != null ? opts.response : 0.35;
    this.damping = opts && opts.damping != null ? opts.damping : 1.0;
  }

  // response (seconds, settle speed) + damping ratio (1 = critically damped).
  // `fine` is the distance that no longer matters: a thousandth of an opacity, but
  // for a position in units a fiftieth, or it creeps on unseen for another second.
  configure(response: number, damping: number, fine = REST_DELTA): this {
    this.fine = fine;
    this.response = response;
    this.damping = damping;
    return this;
  }

  // Interruptible retarget: keeps the current value + velocity so motion
  // continues smoothly from wherever it is on screen right now.
  set(target: number): this {
    this.target = target;
    if (!this.isAtRest()) this.start();
    return this;
  }

  // Jump to a value immediately; zero velocity, no animation.
  snap(v: number): this {
    this.value = v;
    this.target = v;
    this.velocity = 0;
    this.stop();
    if (this.onUpdate) this.onUpdate(this.value);
    return this;
  }

  // Velocity handoff: add to the current velocity (e.g. from a flick).
  kick(v: number): this {
    this.velocity += v;
    this.start();
    return this;
  }

  private isAtRest(): boolean {
    return (
      Math.abs(this.value - this.target) < this.fine &&
      Math.abs(this.velocity) < (this.fine > REST_DELTA ? this.fine * 10 : REST_DELTA)
    );
  }

  private start(): void {
    if (this.active) return;
    this.active = true;
    ticker.add(this.tick);
  }

  private stop(): void {
    if (!this.active) return;
    this.active = false;
    ticker.remove(this.tick);
  }

  private step(dt: number): void {
    // Map designer params (response, damping ratio) to physics (stiffness,
    // damping coefficient) for an undamped angular frequency w = 2π/response.
    const w = (2 * Math.PI) / Math.max(this.response, 0.0001);
    const k = w * w; // stiffness
    const c = 2 * this.damping * w; // damping coefficient

    // Semi-implicit Euler, substepped for stability on slow frames.
    let remaining = dt;
    while (remaining > 0) {
      const h = remaining > SUBSTEP ? SUBSTEP : remaining;
      const x = this.value - this.target;
      const accel = -k * x - c * this.velocity;
      this.velocity += accel * h;
      this.value += this.velocity * h;
      remaining -= h;
    }

    if (this.isAtRest()) {
      this.value = this.target;
      this.velocity = 0;
      if (this.onUpdate) this.onUpdate(this.value);
      this.stop();
      if (this.onRest) this.onRest();
      return;
    }

    if (this.onUpdate) this.onUpdate(this.value);
  }
}
