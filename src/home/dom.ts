import type { Spring } from '../core/spring';
import { reduced } from '../core/prefs';

export function h(tag: string, cls: string, html?: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// Drive a spring, or jump there when less motion is wanted.
export function go(s: Spring, target: number): void {
  if (reduced()) s.snap(target);
  else s.set(target);
}
