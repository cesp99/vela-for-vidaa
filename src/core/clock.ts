// One wall clock for the whole app, aligned to the minute.

import { ticker } from './spring';

// `?t=21:30` pins the time so a given hour can be previewed.
const pinned = /^(\d{1,2}):(\d{2})$/.exec(
  new URLSearchParams(window.location.search).get('t') || ''
);

export function now(): Date {
  const d = new Date();
  if (pinned) d.setHours(+pinned[1], +pinned[2], 0, 0);
  return d;
}

const watchers: Array<(d: Date) => void> = [];
let lapse = -1;
let running = false;

// Calls back straight away and then on every minute. Returns an unsubscribe.
export function onMinute(cb: (d: Date) => void): () => void {
  watchers.push(cb);
  cb(now());
  if (!running) {
    running = true;
    const tick = (): void => {
      if (lapse < 0) watchers.slice().forEach((w) => w(now()));
      window.setTimeout(tick, 60020 - (Date.now() % 60000));
    };
    window.setTimeout(tick, 60020 - (Date.now() % 60000));
  }
  return (): void => {
    const i = watchers.indexOf(cb);
    if (i >= 0) watchers.splice(i, 1);
  };
}

// Preview only: play a whole day in twelve seconds, starting from now.
export function playDay(): void {
  if (lapse >= 0) return;
  const from = now().getTime();
  lapse = 0;
  const step = (dt: number): void => {
    lapse += dt / 12;
    const over = lapse >= 1;
    const d = over ? now() : new Date(from + lapse * 86400000);
    if (over) {
      ticker.remove(step);
      lapse = -1;
    }
    watchers.slice().forEach((w) => w(d));
  };
  ticker.add(step);
}

export function hhmm(d: Date): string {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

export function shortDate(d: Date): string {
  return d
    .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
    .replace(',', '');
}
