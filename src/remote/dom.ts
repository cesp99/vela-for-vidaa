import type { Spring } from '../core/spring';

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, html?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
export const reduced = (): boolean => calm.matches;

/** Movement: a spring, or simply being there when less motion is wanted. */
export function move(s: Spring, target: number): void {
  if (reduced()) s.snap(target);
  else s.set(target);
}

export function buzz(ms: number): void {
  // Safari has no vibration; there the sail is the whole answer.
  if (navigator.vibrate) navigator.vibrate(ms);
}

export function button(cls: string, label: string, html: string): HTMLButtonElement {
  const b = h('button', cls, html);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  return b;
}
