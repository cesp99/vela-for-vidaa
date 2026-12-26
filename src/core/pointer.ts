// Some televisions move an arrow with the remote. It counts only while it is
// really travelling: a pointer left lying there must not take the focus back
// when tiles move underneath it, or because a hand trembled.

const FAR = 6; // pixels away from where it lay
const LULL = 700; // ms without moving, and it is lying again

let x = 0;
let y = 0;
let last = -Infinity;
let travelling = false;

window.addEventListener(
  'mousemove',
  (e) => {
    const t = Date.now();
    if (t - last > LULL) {
      if (last < 0) { x = e.screenX; y = e.screenY; } // where it was when we came
      travelling = false;
    }
    if (!travelling && Math.abs(e.screenX - x) + Math.abs(e.screenY - y) > FAR) travelling = true;
    if (travelling) { x = e.screenX; y = e.screenY; last = t; }
    else if (last < 0) last = 0;
  },
  true
);

/** Inside a mousemove handler: is the person moving it? */
export const pointing = (): boolean => travelling;
