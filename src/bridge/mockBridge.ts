// A television made of variables, for the preview: everything answers, nothing
// real is touched, and it is forgotten on reload.

import type { LauncherBridge } from './bridge';

let mode = 'Standard';
let backlight = 70;
let muted = false;

// Standby is a black screen until a key is pressed.
function standby(): void {
  const black = document.createElement('div');
  black.className = 'mock-standby';
  black.style.cssText = 'position:fixed;inset:0;background:#000;z-index:9999';
  document.body.appendChild(black);
  const wake = (e: Event): void => {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.removeEventListener('keydown', wake, true);
    window.removeEventListener('click', wake, true);
    document.body.removeChild(black);
  };
  window.addEventListener('keydown', wake, true);
  window.addEventListener('click', wake, true);
}

export const mockBridge: LauncherBridge = {
  isMock: true,
  systemInfo: () => ({ model: '43A5FE', firmware: 'VIDAA 9.0.250930', name: 'Living room' }),
  reaches: () => true,
  activate: (d) => console.log('[preview] go to', d.id),
  picture: {
    modes: ['Standard', 'Cinema', 'Game', 'Vivid'],
    mode: () => mode,
    setMode: (m) => { mode = m; },
    backlight: () => backlight,
    setBacklight: (v) => { backlight = v; }
  },
  network: { connection: () => 'Wi-Fi' },
  sound: { muted: () => muted, mute: (on) => { muted = on; } },
  power: { off: standby }
};
