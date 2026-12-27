// The lock: one field, and everything it has to say is said inside it.

import { PASSWORD_MIN } from '../link/protocol';
import type { Locked } from '../link/protocol';
import { button, h } from './dom';
import { onView, view } from './viewport';
import { post } from './link';
import { press } from './press';

type Ask = 'code' | 'choose' | 'password';

const ASK: Record<Ask, string> = {
  code: 'Code shown on the TV',
  choose: 'Choose a password',
  password: 'Password'
};
const ARROW =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>';

export interface Lock {
  el: HTMLElement;
  open(needsSetup: boolean, note?: string): void;
  /** No connection: the field waits. */
  hold(yes: boolean): void;
}

export interface LockEvents {
  entered(): void;
  /** The TV's idea of things changed under us; look again. */
  stale(note?: string): void;
  unreachable(): void;
  refused(): void;
}

export function createLock(on: LockEvents): Lock {
  const el = h('form', 'screen lock');
  const box = h('div', 'glass field');
  const go = button('go', 'Continue', ARROW);
  const alert = h('p', 'sr');
  alert.setAttribute('role', 'alert');
  box.append(go);
  el.append(box, alert);

  let input = h('input', '');
  let ask: Ask = 'password';
  let code = '';
  let busy = false;
  let held = false;
  let until = 0;
  let timer = 0;

  const sync = (): void => {
    const locked = until > 0;
    input.disabled = locked || held;
    box.classList.toggle('held', held);
    box.classList.toggle('ready', !!input.value && !locked && !held);
  };

  // A fresh field for every question, so the phone brings the right keyboard
  // and the open one carries over.
  const put = (a: Ask, note?: string): void => {
    ask = a;
    const had = document.activeElement === input;
    const n = h('input', '');
    n.type = a === 'password' ? 'password' : 'text';
    n.inputMode = a === 'code' ? 'numeric' : 'text';
    n.autocomplete = a === 'code' ? 'one-time-code' : a === 'choose' ? 'new-password' : 'current-password';
    n.setAttribute('autocapitalize', 'none');
    n.setAttribute('autocorrect', 'off');
    n.spellcheck = false;
    n.enterKeyHint = a === 'code' ? 'next' : 'go';
    n.maxLength = a === 'code' ? 6 : 128;
    n.name = a;
    n.setAttribute('aria-label', ASK[a]);
    n.addEventListener('input', () => {
      if (ask === 'code') {
        n.value = n.value.replace(/\D/g, '');
        if (n.value.length === 6) { submit(); return; }
      }
      if (n.value) alert.textContent = '';
      sync();
    });
    box.insertBefore(n, go);
    if (had) n.focus();
    if (input.isConnected) input.remove();
    input = n;
    tell(note);
  };
  const tell = (note?: string): void => {
    input.placeholder = note || ASK[ask];
    if (alert.textContent !== (note || '')) alert.textContent = note || '';
    sync();
  };
  const no = (note: string): void => {
    input.value = '';
    tell(note);
    on.refused();
  };

  // Counted against the clock, so a phone that slept through it is right.
  const wait = (seconds: number): void => {
    until = Date.now() + seconds * 1000;
    input.value = '';
    window.clearInterval(timer);
    const show = (): void => {
      const s = Math.ceil((until - Date.now()) / 1000);
      if (s <= 0) {
        window.clearInterval(timer);
        until = 0;
        tell();
        return;
      }
      input.placeholder = 'Too many tries. Wait ' + Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
    };
    alert.textContent = 'Too many tries. Wait ' + seconds + ' seconds';
    show();
    sync();
    timer = window.setInterval(show, 250);
  };

  async function submit(): Promise<void> {
    const v = input.value;
    if (busy || held || until || !v) return;
    if (ask === 'code') {
      if (v.length !== 6) { no('Six digits, shown on the TV'); return; }
      code = v;
      put('choose');
      return;
    }
    if (ask === 'choose' && Array.from(v).length < PASSWORD_MIN) { no('At least ' + PASSWORD_MIN + ' characters'); return; }
    busy = true;
    box.classList.add('busy');
    try {
      const r = await (ask === 'choose'
        ? post('/api/setup', { code, password: v })
        : post('/api/login', { password: v }));
      if (r.ok) {
        input.blur();
        on.entered();
      } else if (r.status === 429) {
        const l = (await r.json().catch(() => ({ retry: 30 }))) as Locked;
        wait(l.retry > 0 ? l.retry : 30);
        on.refused();
      } else if (r.status === 403) {
        if (ask === 'choose') { code = ''; put('code', 'Wrong code'); on.refused(); }
        else no('Wrong password');
      } else if (r.status === 409) on.stale(ask === 'choose' ? 'Password already chosen' : undefined);
      else if (r.status === 422) no('Too easy to guess'); // the length was checked above
      else no('The TV did not answer');
    } catch (_e) {
      on.unreachable();
    }
    busy = false;
    box.classList.remove('busy');
    sync();
  }
  el.addEventListener('submit', (e) => { e.preventDefault(); void submit(); });
  press(go, { tap: () => void submit() });

  const lift = (): void => {
    const below = view.h - (box.offsetTop + box.offsetHeight);
    box.style.transform = view.kb ? 'translate3d(0,' + -Math.max(0, view.kb + 12 - below) + 'px,0)' : '';
  };
  onView(lift);

  return {
    el,
    open(needsSetup, note) {
      if (!needsSetup) { put('password', note); return; }
      // The address in the QR code ends in # and the code, so seeing the TV is
      // enough. It is taken out of the address at once.
      const m = /^#(?:code=)?(\d{6})$/.exec(location.hash);
      if (m) {
        code = m[1];
        history.replaceState(history.state, '', location.pathname + location.search);
      }
      put(code ? 'choose' : 'code', note);
    },
    hold(yes) { held = yes; sync(); }
  };
}
