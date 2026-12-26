// Fits the 1920 x 1080 frame into whatever window there is. A television's
// browser may keep an address bar or report its own idea of pixels, so nothing
// here assumes a size or a shape: the frame is as large as it can be, centred on
// whole pixels, and the sea goes on past it to the edges.

/** The window, measured in the frame's own units. `u` is one unit in CSS pixels. */
export const win = { u: 1, w: 1920, h: 1080 };

// The point the sea grows from when it has to: the middle of the horizon.
const CX = 960;
const CY = 463;

const watchers: Array<() => void> = [];
export function onFit(cb: () => void): void {
  watchers.push(cb);
}

function fit(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (!w || !h) return; // some browsers say 0 before the first layout
  const u = Math.min(w / 1920, h / 1080);
  const dpr = window.devicePixelRatio || 1;
  const whole = (v: number): string => Math.round(v * dpr) / dpr + 'px';
  win.u = u;
  win.w = w / u;
  win.h = h / u;
  // How much larger the sea is than its picture, whose edges are 16 and 9 units
  // outside the frame and must stay outside the window while it pans.
  const ex = (win.w - 1920) / 2;
  const ey = (win.h - 1080) / 2;
  const c = Math.max(1, (CX + ex + 16) / 976, (CY + ey + 6) / (CY + 9), (1080 - CY + ey + 6) / (1089 - CY));
  const s = document.documentElement.style;
  s.setProperty('--u', u + 'px');
  s.setProperty('--left', whole((w - 1920 * u) / 2));
  s.setProperty('--top', whole((h - 1080 * u) / 2));
  s.setProperty('--sea', String(c));
  s.setProperty('--sea-x', CX * (1 - c) * u + 'px');
  s.setProperty('--sea-y', CY * (1 - c) * u + 'px');
  watchers.forEach((f) => f());
}

window.addEventListener('resize', fit);
fit();
