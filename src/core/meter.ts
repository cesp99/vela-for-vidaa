// How smooth the screen really is, for a television we cannot attach tools to.
// While something moves, one number per frame goes into an array that already
// exists. Everything else waits until nothing moves.

const LOG = new Float32Array(8192); // over a minute, even at 120 Hz
let n = 0;
let last = 0; // the previous frame of this movement, 0 = none
let on = false;
let refresh = 0; // ms between two refreshes of this screen, 0 = not known yet
const watchers: Array<() => void> = [];

export const meter = {
  /** Someone is using it. Loading the page is not movement worth judging. */
  begin(): void {
    on = true;
  },
  /** The ticker drew a frame. `t` is the time the browser gives the frame. */
  frame(t: number): void {
    if (on && last && n < LOG.length) LOG[n++] = t - last;
    last = t;
  },
  /** The ticker has nothing left to move. */
  still(): void {
    last = 0;
    if (n) watchers.forEach((w) => w());
  },
  onStill(cb: () => void): void {
    watchers.push(cb);
  },
  moving: (): boolean => last > 0,
  any: (): boolean => n > 0,

  /** Find out how often this screen refreshes: frames with nothing to draw. */
  learn(done: () => void): void {
    if (refresh) return done();
    const gaps: number[] = [];
    let was = 0;
    const next = (t: number): void => {
      if (was) gaps.push(t - was);
      was = t;
      if (gaps.length < 24) requestAnimationFrame(next);
      else {
        // The middle one: a single late or early frame says nothing.
        refresh = gaps.sort((a, b) => a - b)[12];
        done();
      }
    };
    requestAnimationFrame(next);
  },

  /** What was measured since the last time, and start again. */
  take(): { frames: number; late: number; worst: number } {
    let late = 0;
    let worst = 0;
    for (let i = 0; i < n; i++) {
      if (LOG[i] > refresh * 1.5) late++;
      if (LOG[i] > worst) worst = LOG[i];
    }
    const out = { frames: n, late, worst: Math.round(worst * 10) / 10 };
    n = 0;
    return out;
  }
};

// A page out of sight draws nothing, and that gap is not a late frame.
document.addEventListener('visibilitychange', () => { last = 0; });
