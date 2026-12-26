// What the viewer chose, kept on the TV. Everything here takes effect the
// moment it changes; nothing needs a restart.

import { HOME, cleanOrder } from '../data/catalog';

export type Sea = 'auto' | 'dawn' | 'day' | 'dusk' | 'night';

export interface Prefs {
  sea: Sea; // 'auto' follows the real time of day
  motion: boolean; // false = fades instead of movement
  rest: number; // minutes before the tiles sink away; 0 = never
  order: string[]; // home tiles, by id
}

const KEY = 'vela.prefs';
const DEFAULTS: Prefs = { sea: 'auto', motion: true, rest: 5, order: HOME.map((d) => d.id) };
const SEAS: Sea[] = ['auto', 'dawn', 'day', 'dusk', 'night'];

function load(): Prefs {
  let raw: Partial<Prefs> = {};
  try {
    raw = JSON.parse(window.localStorage.getItem(KEY) || '{}') || {};
  } catch (_e) {
    // A damaged or blocked store is the same as an empty one.
  }
  return {
    sea: SEAS.indexOf(raw.sea as Sea) >= 0 ? (raw.sea as Sea) : DEFAULTS.sea,
    motion: typeof raw.motion === 'boolean' ? raw.motion : DEFAULTS.motion,
    rest: typeof raw.rest === 'number' && raw.rest >= 0 ? raw.rest : DEFAULTS.rest,
    order: cleanOrder(raw.order)
  };
}

const watchers: Array<(p: Prefs) => void> = [];
export const prefs: Prefs = load();

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  prefs[key] = value;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch (_e) {
    // Still applies for this session.
  }
  watchers.slice().forEach((w) => w(prefs));
}

// Returns an unsubscribe.
export function onPrefs(cb: (p: Prefs) => void): () => void {
  watchers.push(cb);
  return () => {
    const i = watchers.indexOf(cb);
    if (i >= 0) watchers.splice(i, 1);
  };
}

// Less motion if either the system or the viewer asked for it.
export function reduced(): boolean {
  return (
    !prefs.motion ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  );
}
