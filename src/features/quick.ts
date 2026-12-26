// The menu key: up to two tiles under the clock, for what this TV can really do.
// With nothing to offer the key does nothing.

import type { LauncherBridge } from '../bridge/bridge';
import type { ViewFn } from '../core/views';
import { h } from '../home/dom';
import type { Home } from '../home/index';
import { Pane } from './pane';

const SLEEP = [0, 15, 30, 60, 90]; // minutes
let until = 0; // when the TV goes off, 0 = no timer
let timer = 0;
let chosen = 0;

const left = (): string => {
  if (!until) return 'Off';
  const m = Math.max(1, Math.round((until - Date.now()) / 60000));
  return m === 1 ? '1 minute' : m + ' minutes';
};

interface Quick { label: string; value(): string; ok(): void }

export function quickActions(bridge: LauncherBridge): Quick[] {
  const { sound, power } = bridge;
  const out: Quick[] = [];
  if (sound)
    out.push({ label: 'Sound', value: () => (sound.muted() ? 'Muted' : 'On'), ok: () => sound.mute(!sound.muted()) });
  if (power)
    out.push({
      label: 'Sleep timer',
      value: left,
      ok: () => {
        chosen = until ? (chosen + 1) % SLEEP.length : 1;
        window.clearTimeout(timer);
        until = SLEEP[chosen] ? Date.now() + SLEEP[chosen] * 60000 : 0;
        if (until)
          timer = window.setTimeout(() => { until = 0; power.off(); }, SLEEP[chosen] * 60000);
      }
    });
  return out;
}

export function quickView(bridge: LauncherBridge, home: Home): ViewFn {
  return (container, close) => {
    const acts = quickActions(bridge);
    // The last columns of the home grid, so they hang from the clock's edge.
    const panes = acts.map((q, i) => {
      const p = new Pane(home, container, 'pg-quick', 1.1).at(1500 - (acts.length - 1 - i) * 351, 132);
      p.fill((f) => f.append(h('div', 'pg-quick-label', q.label), h('div', 'pg-quick-value')));
      p.pointer(() => to(i), press);
      return p;
    });
    const draw = (): void =>
      acts.forEach((q, i) => panes[i].fill((f) => { (f.lastChild as HTMLElement).textContent = q.value(); }));
    let at = 0;
    function to(i: number): void {
      if (i === at || !panes[i]) return;
      panes[at].light(false);
      at = i;
      panes[at].light(true);
    }
    function press(): void {
      panes[at].nudge();
      acts[at].ok();
      draw();
    }
    draw();
    panes[0].light(true, true);
    return {
      handle(a): void {
        if (a === 'back' || a === 'menu' || a === 'down') close();
        else if (a === 'select') press();
        else if (a === 'left' || a === 'right') {
          const i = at + (a === 'right' ? 1 : -1);
          panes[i] ? to(i) : panes[at].nudge();
        }
      },
      destroy: () => panes.forEach((p) => p.off())
    };
  };
}
