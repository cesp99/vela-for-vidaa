// Search: what you type on the water, the keys under it, results beside them.
// The four rows of keys and the first four results share their lines, so left
// and right cross straight over.

import type { Action } from '../core/input';
import { setField } from '../core/textfield';
import type { TextField } from '../core/textfield';
import type { ViewFn } from '../core/views';
import { ALL } from '../data/catalog';
import type { Dest } from '../data/catalog';
import { glyphs } from '../data/marks';
import { h } from '../home/dom';
import type { Home } from '../home/index';
import { link } from '../link/tvLink';
import { Column, Pane, tall } from './pane';

const ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl<', 'zxcvbnm_'];
const KW = 90;
const KH = 84;
const PX = (1025 - KW) / 9; // ten keys across the first three tiles
const PY = (tall(4) - KH) / 3;
const X = 96;
const Y = 1026 - tall(4);

// Other words people use for a place. Only from three letters on, or one letter
// would find half the TV.
const ALSO: Record<string, string> = {
  tv: 'antenna channels', av: 'composite', airplay: 'mirror iphone', network: 'wifi internet address',
  phone: 'qr password', picture: 'display brightness backlight', sea: 'background wallpaper light',
  rest: 'screensaver sleep', about: 'version model firmware'
};
const plain = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function find(query: string): Dest[] {
  const q = plain(query);
  if (!q) return [];
  const rank = (d: Dest): number => {
    if (plain(d.title).indexOf(q) === 0) return 0;
    if (d.title.split(' ').some((w) => plain(w).indexOf(q) === 0)) return 1;
    if (q.length > 1 && plain(d.title).indexOf(q) > 0) return 2;
    if (q.length > 2 && (ALSO[d.id] || '').split(' ').some((w) => w.indexOf(q) === 0)) return 3;
    return -1;
  };
  return ALL.filter((d) => d.id !== 'search')
    .map((d, i) => ({ d, i, r: rank(d) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.d);
}

const what = (d: Dest): string =>
  d.kind === 'input' ? 'Source' : d.kind === 'app' ? 'App' : d.id === 'settings' ? '' : 'Settings';

interface Key { pane: Pane; r: number; c: number; span: number; press(): void }

export function searchView(home: Home): ViewFn {
  return (container, close) => {
    let query = '';
    const el = h('div', 'pg-sheet pg-search');
    const title = h('div', 'pg-title');
    const text = h('span', '');
    const run = h('div', 'pg-run');
    run.append(text, h('i', 'pg-caret'));
    title.appendChild(run);
    const note = h('div', 'pg-note');
    el.append(title, note);
    container.appendChild(el);

    const col = new Column(home, el, { floor: 1026, max: 4, moved: () => {
      // However you got onto a result, the key you were on goes dark.
      if (!typing || col.at < 0) return;
      typing = false;
      key.pane.light(false);
    } });

    // ---- Keys -------------------------------------------------------------
    const keys: Key[] = [];
    ROWS.forEach((row, r) => row.split('').forEach((ch, c) => {
      const span = ch === '_' ? 3 : 1;
      const pane = new Pane(home, el, 'pg-key', span > 1 ? 1.05 : 1.12).at(X + c * PX, Y + r * PY);
      pane.el.style.width = 'calc(var(--u) * ' + (KW + (span - 1) * PX).toFixed(2) + ')';
      pane.fill((f) => {
        if (ch === '<') f.innerHTML = '<i>' + glyphs.backspace + '</i>';
        else f.textContent = ch === '_' ? 'space' : ch;
      });
      const press = (): void => set(ch === '<' ? query.slice(0, -1) : query + (ch === '_' ? ' ' : ch));
      const k: Key = { pane, r, c, span, press };
      pane.pointer(() => onKey(k), () => { pane.nudge(); press(); });
      keys.push(k);
    }));
    const keyAt = (r: number, c: number): Key =>
      keys.filter((k) => k.r === r && c >= k.c && c < k.c + k.span)[0];
    let key: Key = keyAt(2, 4);
    let column = 4; // where you came from, kept while crossing the wide key
    let typing = true; // on the keys, not on the results
    key.pane.light(true, true);

    function onKey(k: Key): void {
      if (typing && k === key) return;
      if (typing) key.pane.light(false);
      else col.focus(-1);
      typing = true;
      key = k;
      key.pane.light(true);
    }

    // ---- Text and results ---------------------------------------------------
    const field: TextField = {
      label: 'Search',
      value: () => query,
      set: typed,
      submit: () => {
        if (!typing) return col.ok();
        const hit = find(query)[0];
        if (hit) go(hit);
      }
    };
    const go = (d: Dest): void => {
      close();
      home.open(d.id);
    };
    function draw(): void {
      text.textContent = query || 'Search';
      title.classList.toggle('is-empty', !query);
      // Longer than the line: keep the end you are typing in view.
      const over = Math.max(0, run.offsetWidth - title.clientWidth);
      run.style.transform = over ? 'translateX(' + -over + 'px)' : '';
      const hits = find(query);
      col.set(hits.map((d) => ({ id: d.id, label: d.title, value: what(d), ok: () => go(d) })));
      if (!typing && !hits.length) { typing = true; key.pane.light(true); }
      note.textContent = hits.length
        ? ''
        : query.trim()
          ? 'Nothing here is called “' + query.trim() + '”.'
          : link.phoneHere()
            ? 'Find a source, an app or a setting. Your phone can type here too.'
            : 'Find a source, an app or a setting.';
    }
    function set(v: string): void {
      query = v.slice(0, 60);
      draw();
      setField(field);
    }
    // From a phone. Nobody is on the keys here then, so the best result is lit and
    // OK opens it. The same text again leaves you on the result you moved to.
    function typed(v: string): void {
      if (v.slice(0, 60) === query) return;
      set(v);
      if (!col.count()) return;
      if (typing) key.pane.light(false);
      typing = false;
      col.focus(0);
    }
    draw();
    setField(field);
    const stop = link.onChange(draw);

    // ---- Moving -------------------------------------------------------------
    function handle(a: Action): void {
      if (a === 'back' || a === 'menu') close();
      else if (!typing) {
        if (a === 'up') col.move(-1);
        else if (a === 'down') col.move(1);
        else if (a === 'select') col.ok();
        else if (a === 'left') {
          // Back to the keys on the same line, at the edge you crossed.
          const r = Math.min(3, Math.max(0, Math.round((col.y() - KH / 2 - Y) / PY)));
          column = 9;
          onKey(keyAt(r, 9));
        } else col.nudge();
      } else if (a === 'select') {
        key.pane.nudge();
        key.press();
      } else if (a === 'up' || a === 'down') {
        const k = keyAt(key.r + (a === 'down' ? 1 : -1), column);
        k ? onKey(k) : key.pane.nudge();
      } else {
        const c = a === 'right' ? key.c + key.span : key.c - 1;
        const k = keyAt(key.r, c);
        if (k) {
          onKey(k);
          column = k.c;
        } else if (a === 'right' && col.count()) {
          const row = col.beside(Y + key.r * PY);
          key.pane.light(false);
          typing = false;
          col.focus(row);
        } else key.pane.nudge();
      }
    }

    return {
      handle,
      destroy(): void {
        setField(null);
        stop();
        col.off();
        keys.forEach((k) => k.pane.off());
      }
    };
  };
}
