// Buttons that answer on touch down and act on release, with a little room to
// be imprecise. Sliding away takes the press back, sliding in again restores it.

interface Press {
  /** On release, or from a keyboard or screen reader. */
  tap?: () => void;
  /** At once, and again and again while held. */
  hold?: () => void;
}

// Browsers follow a touch with a click, and send it to whatever lies there by
// then, which after a change of screen is a different button. Only a click that
// did not come from a finger (keyboard, screen reader) means anything here.
let lifted = -1e9;
window.addEventListener('pointerup', () => { lifted = performance.now(); }, true);
export const ghost = (e: MouseEvent): boolean => e.detail > 0 && performance.now() - lifted < 700;

const ROOM = 14;
const WAIT = 420;
const EVERY = 130;

export function press(el: HTMLButtonElement, on: Press): void {
  let id = -1;
  let timer = 0;
  const lit = (yes: boolean): void => { el.classList.toggle('lit', yes); };
  const inside = (e: PointerEvent): boolean => {
    const r = el.getBoundingClientRect();
    return e.clientX > r.left - ROOM && e.clientX < r.right + ROOM && e.clientY > r.top - ROOM && e.clientY < r.bottom + ROOM;
  };
  const stop = (): void => {
    id = -1;
    window.clearTimeout(timer);
    lit(false);
  };
  const again = (ms: number): void => {
    timer = window.setTimeout(() => {
      if (el.disabled) return stop();
      on.hold!();
      again(EVERY);
    }, ms);
  };

  el.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button > 0 || el.disabled) return;
    try { el.setPointerCapture(e.pointerId); } catch (_e) { /* already gone */ }
    id = e.pointerId;
    lit(true);
    if (on.hold) { on.hold(); again(WAIT); }
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const yes = inside(e);
    lit(yes);
    if (!yes && on.hold) { window.clearTimeout(timer); }
  });
  el.addEventListener('pointerup', (e) => {
    if (e.pointerId !== id) return;
    const yes = inside(e) && !el.disabled;
    stop();
    if (yes && on.tap) on.tap();
  });
  el.addEventListener('pointercancel', stop);
  window.addEventListener('blur', stop);
  document.addEventListener('visibilitychange', stop);
  el.addEventListener('click', (e) => {
    if (ghost(e)) return;
    (on.tap || on.hold)!();
  });
}
