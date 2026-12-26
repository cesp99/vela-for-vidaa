// The TV's side of the phone remote: one WebSocket to the server that also
// served this page. See docs/REMOTE.md. Without that server Vela is a plain web
// page, works the same, and says nothing about it.

import type { Action } from '../core/input';
import { meter } from '../core/meter';
import { isWhole } from '../core/screen';
import { getField, onField } from '../core/textfield';
import { closeView, currentView, onViewChange } from '../core/views';
import { setPref } from '../core/prefs';
import { cleanOrder, dest } from '../data/catalog';
import type { Home } from '../home/index';
import type { FromTv, ToTv, TvState } from './protocol';
import { served } from './served';
import { embed } from '../core/embed';

export type Pair = Extract<ToTv, { t: 'pair' }>;

export interface LinkHost {
  home: Home;
  /** The path of a key from the real remote. */
  press(a: Action): void;
  /** Someone is here: end the rest, restart the idle clock. */
  wake(): void;
}

let socket: WebSocket | null = null;
let last: Pair | null = null;
let elsewhere = false;
const watchers: Array<() => void> = [];
const changed = (): void => watchers.slice().forEach((w) => w());

const send = (m: FromTv): void => {
  if (socket && socket.readyState === 1) socket.send(JSON.stringify(m));
};

/** What the Phone remote page needs to know. */
export const link = {
  /** The last word from the server, or null while there is no server to ask. */
  pair: (): Pair | null => (socket ? last : null),
  /** Another screen running Vela has taken over the phones. */
  elsewhere: (): boolean => elsewhere,
  onChange: (cb: () => void): (() => void) => {
    watchers.push(cb);
    return () => {
      const i = watchers.indexOf(cb);
      if (i >= 0) watchers.splice(i, 1);
    };
  },
  /** Can the server really make the television do this? */
  can: (what: 'source' | 'app'): boolean => !!socket && !!last && last.caps[what],
  phoneHere: (): boolean => !!socket && !!last && last.phones.some((p) => p.online),
  forget: (id: string): void => send({ t: 'forget', id }),
  reset: (): void => send({ t: 'reset' })
};

const REPLACED = 4001; // the server's close code when a newer launcher connects

const MOVES: Record<string, Action> = {
  up: 'up', down: 'down', left: 'left', right: 'right', select: 'select', back: 'back', home: 'home', menu: 'menu'
};

export function startLink(host: LinkHost): void {
  const { home } = host;

  // ---- What the phone sees ------------------------------------------------
  const state = (): TvState => {
    const playing = home.playing();
    const page = currentView();
    const f = getField();
    return {
      screen: page || (playing ? 'playing' : 'home'),
      focus: page || playing ? null : home.focused(),
      playing,
      field: f && { label: f.label, value: f.value() },
      tiles: home.order().map((id) => {
        const d = dest(id)!;
        return { id, title: d.title, kind: d.kind };
      }),
      light: home.light()
    };
  };
  let sent = '';
  let at = 0;
  let timer = 0;
  const flush = (): void => {
    timer = 0;
    const s = state();
    const now = JSON.stringify(s);
    if (now === sent || !socket) return;
    sent = now;
    at = Date.now();
    send({ t: 'state', s });
  };
  // Whole states, never closer than 50 ms apart; the last one always goes out.
  const soon = (): void => {
    if (socket && !timer) timer = window.setTimeout(flush, Math.max(0, 50 - (Date.now() - at)));
  };

  // ---- The real television follows the tiles ------------------------------
  let was: string | null = null;
  home.onChange(() => {
    const id = home.playing();
    if (id !== was) {
      was = id;
      const d = id && dest(id);
      if (d && last) {
        if (d.kind === 'input' && last.caps.source) send({ t: 'do', what: 'source', id: d.id });
        if (d.kind === 'app' && last.caps.app) send({ t: 'do', what: 'app', id: d.id });
      }
    }
    soon();
  });
  onViewChange(soon);
  onField(soon);

  // ---- How smooth it was ---------------------------------------------------
  // Once soon after the first movement, then at most once a minute, and only
  // when something has moved since.
  let told = -Infinity;
  let telling = 0;
  const tell = (): void => {
    if (!socket || telling || !meter.any()) return;
    telling = window.setTimeout(() => {
      telling = 0;
      if (meter.moving()) return; // the end of this movement asks again
      meter.learn(() => {
        if (!socket || telling || !meter.any() || Date.now() - told < 60000) return;
        told = Date.now();
        send({
          t: 'report',
          r: {
            engine: navigator.userAgent,
            w: window.innerWidth,
            h: window.innerHeight,
            dpr: window.devicePixelRatio || 1,
            full: isWhole(),
            ...meter.take()
          }
        });
      });
    }, Math.max(600, 60000 - (Date.now() - told)));
  };
  meter.onStill(tell);

  // ---- What the phone asks for --------------------------------------------
  const take = (m: ToTv): void => {
    if (m.t === 'pair') {
      last = m;
      changed();
    } else if (m.t === 'key') {
      if (MOVES[m.k]) host.press(MOVES[m.k]);
    } else if (m.t === 'open') {
      host.wake();
      if (!dest(m.id) || currentView() === m.id) return;
      closeView();
      home.open(m.id);
    } else if (m.t === 'text') {
      host.wake();
      if (!getField()) {
        if (!m.v) return;
        closeView();
        home.open('search');
      }
      const f = getField();
      if (!f) return;
      f.set(String(m.v));
      if (m.done) f.submit();
    } else if (m.t === 'order') {
      host.wake();
      setPref('order', cleanOrder(m.ids));
    }
  };

  // ---- The connection -----------------------------------------------------
  let tries = 0;
  let joining = false;
  const again = (): void => {
    window.setTimeout(connect, Math.min(30000, 1000 * Math.pow(2, tries++)) * (0.8 + Math.random() * 0.4));
  };

  function connect(): void {
    const ws = new WebSocket(origin.replace(/^http/, 'ws') + '/ws/tv');
    ws.onopen = () => {
      joining = false;
      socket = ws;
      elsewhere = false;
      last = null;
      tries = 0;
      sent = '';
      flush();
      tell();
    };
    ws.onmessage = (e) => {
      let m: ToTv;
      try {
        m = JSON.parse(String(e.data));
      } catch (_e) {
        return;
      }
      if (m && typeof m === 'object') take(m);
    };
    ws.onclose = (e) => {
      joining = false;
      const lost = socket === ws;
      if (lost) socket = null;
      // One screen at a time. Coming straight back would push the other one off
      // again, and so on for ever, so wait until this screen is used.
      elsewhere = e.code === REPLACED;
      if (lost || elsewhere) changed();
      if (!elsewhere) again();
    };
  }
  const used = (): void => {
    if (!elsewhere || joining) return;
    joining = true; // until this attempt opens or closes
    connect();
  };
  window.addEventListener('keydown', used, true);
  window.addEventListener('pointerdown', used, true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) used(); });

  // A refused WebSocket is an error in the console that no code can catch, so
  // only try where a Vela server sent this page. Inside the television's shell
  // the page is the shell's, and the server is the one on the television.
  const origin = embed ? embed.origin : window.location.origin;
  served.then((yes) => { if (yes || embed) connect(); });
}
