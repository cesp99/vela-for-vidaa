// Settings: a title on the water, and one column of rows. Rows either change
// something where they are, open a list of choices, or simply tell you.

import type { LauncherBridge } from '../bridge/bridge';
import type { Action } from '../core/input';
import type { Sea } from '../core/prefs';
import { onPrefs, prefs, reduced, setPref } from '../core/prefs';
import type { ViewFn } from '../core/views';
import { Spring } from '../core/spring';
import { clamp, h } from '../home/dom';
import type { Home } from '../home/index';
import { link } from '../link/tvLink';
import { version } from '../../package.json';
import { Column } from './pane';
import type { Row } from './pane';
import { bare, phonePage, phonesInShort } from './phone';

export interface Page {
  title: string;
  rows(): Row[];
  /** Said when no row has something to say. */
  line?(): string;
  /** The row to start on. */
  start?(): string;
  /** Anything that is not a row. Rebuilt whenever `key` changes. */
  extra?: { key(): string; build(side: HTMLElement): void };
  /** You moved to another row, or have just come in. */
  moved?(): void;
}

const SEAS: Array<{ id: Sea; label: string; line: string }> = [
  { id: 'auto', label: 'Follows the day', line: 'Changes with the light outside.' },
  { id: 'dawn', label: 'Dawn', line: 'The sun is about to come up.' },
  { id: 'day', label: 'Day', line: 'Overcast, and bright all round.' },
  { id: 'dusk', label: 'Dusk', line: 'The last light, low over the water.' },
  { id: 'night', label: 'Night', line: 'The darkest of the four.' }
];
const RESTS = [1, 5, 10, 30, 0];
const restLabel = (m: number): string => (m === 0 ? 'Never' : m === 1 ? 'After 1 minute' : 'After ' + m + ' minutes');

export type Open = (id: string) => void;

function pages(bridge: LauncherBridge, open: Open, refresh: () => void): Record<string, Page> {
  const info = bridge.systemInfo();
  const pic = bridge.picture;
  const net = bridge.network;
  const pretend = bridge.isMock ? ' In this preview no real TV changes.' : '';

  const root: Page = {
    title: 'Settings',
    rows: () => [
      { id: 'phone', label: 'Phone remote', value: phonesInShort(),
        line: 'Move, type and arrange the tiles from your phone.', ok: () => open('phone') },
      { id: 'sea', label: 'Sea', value: SEAS.filter((s) => s.id === prefs.sea)[0].label,
        line: 'The light behind the tiles.', ok: () => open('sea') },
      { id: 'movement', label: 'Movement', value: prefs.motion ? 'Full' : 'Reduced',
        line: prefs.motion ? 'Tiles and pages glide into place.' : 'Things fade in and out instead of moving.',
        ok: () => setPref('motion', !prefs.motion) },
      { id: 'rest', label: 'Rest', value: restLabel(prefs.rest),
        line: 'When nobody is using the remote, only the sea and the clock stay.', ok: () => open('rest') },
      { id: 'picture', label: 'Picture', value: pic ? pic.mode() : '',
        line: 'How this TV shows its picture.', ok: () => open('picture') },
      { id: 'network', label: 'Network', value: net ? net.connection() : '',
        line: 'How this TV is connected.', ok: () => open('network') },
      { id: 'about', label: 'About', value: info.model,
        line: 'This TV, and the version of Vela on it.', ok: () => open('about') }
    ]
  };

  const sea: Page = {
    title: 'Sea',
    start: () => prefs.sea,
    rows: () => SEAS.map((s) => ({
      id: s.id, label: s.label, line: s.line, mark: prefs.sea === s.id, ok: () => setPref('sea', s.id)
    }))
  };

  const rest: Page = {
    title: 'Rest',
    start: () => String(prefs.rest),
    line: () => 'The tiles sink away and leave the sea and the clock. Any key brings them back.',
    rows: () => RESTS.map((m) => ({
      id: String(m), label: restLabel(m), mark: prefs.rest === m, ok: () => setPref('rest', m)
    }))
  };

  const picture: Page = {
    title: 'Picture',
    line: () => 'For now, picture settings are in the TV’s own menu.',
    rows: () => !pic ? [] : [
      { id: 'mode', label: 'Mode', value: pic.mode(),
        line: 'Colour and contrast in one step.' + pretend, ok: () => open('mode') },
      { id: 'backlight', label: 'Backlight', value: String(pic.backlight()), level: pic.backlight() / 100,
        line: 'How bright the panel is. Left and right change it.' + pretend,
        step: (d) => { pic.setBacklight(clamp(pic.backlight() + d * 10, 0, 100)); refresh(); } }
    ]
  };
  const mode: Page = {
    title: 'Mode',
    start: () => (pic ? pic.mode() : ''),
    line: () => 'Colour and contrast in one step.',
    rows: () => !pic ? [] : pic.modes.map((m) => ({
      id: m, label: m, mark: pic.mode() === m, ok: () => { pic.setMode(m); refresh(); }
    }))
  };

  const network: Page = {
    title: 'Network',
    line: () => {
      const p = link.pair();
      return (p && !p.url ? 'There is no network. ' : '') + 'For now, Wi-Fi is set up in the TV’s own menu.';
    },
    rows: () => {
      const rows: Row[] = [];
      const p = link.pair();
      if (net) rows.push({ id: 'how', label: 'Connection', value: net.connection(),
        line: 'How this TV reaches the network.' + (bridge.isMock ? ' Made up for this preview.' : '') });
      if (p && p.url) rows.push({ id: 'address', label: 'Address', value: bare(p.url),
        line: 'Open it on a phone to use the remote.' + (net ? '' : ' Wi-Fi is set up in the TV’s own menu for now.') });
      return rows;
    }
  };

  const about: Page = {
    title: 'About',
    rows: () => [
      { id: 'name', label: 'Name', value: info.name, line: 'What other devices in the house call this TV.' },
      { id: 'model', label: 'Model', value: info.model, line: 'A Hisense television.' },
      { id: 'firmware', label: 'Firmware', value: info.firmware,
        line: 'The TV’s own software. Vela runs on top of it and leaves it as it is.' },
      { id: 'vela', label: 'Vela', value: version, line: 'This home screen.' }
    ].filter((r) => r.value)
  };

  return { settings: root, phone: phonePage(refresh), sea, rest, picture, mode, network, about };
}

// ---- One page of the stack, on screen ---------------------------------------
interface Shown {
  name: string;
  col: Column;
  update(): void;
  /** Move aside: -1 to the left (going deeper), 1 to the right (going back). */
  leave(to: -1 | 1): void;
}

/** Settings, or one of its pages when you come straight from Search. */
export function settingsView(bridge: LauncherBridge, home: Home, first: string): ViewFn {
  return (container, close) => {
    const book = pages(bridge, (id) => push(id), () => cur.update());
    const back: Array<{ name: string; row: string }> = [];
    let cur: Shown;

    function show(name: string, dir: -1 | 0 | 1, row?: string): Shown {
      const page = book[name];
      if (page.moved) page.moved(); // nothing asked on the last visit still stands
      const el = h('div', 'pg-sheet');
      const title = h('div', 'pg-title');
      title.textContent = page.title;
      const line = h('div', 'pg-line');
      const side = h('div', 'pg-side');
      el.append(title, line, side);
      container.appendChild(el);

      const hint = new Spring(1).configure(0.3, 1);
      hint.onUpdate = (v) => { line.style.opacity = clamp(v, 0, 1).toFixed(3); };
      const say = (): void => {
        const r = col.current();
        const text = (r && r.line) || (page.line ? page.line() : '');
        if (text === line.textContent) return;
        const had = !!line.textContent;
        line.textContent = text;
        if (had) hint.snap(0).set(1);
      };
      const col = new Column(home, el, {
        floor: 1026,
        max: 7,
        moved: () => { if (page.moved) page.moved(); say(); }
      });
      let key = '';
      const update = (): void => {
        col.set(page.rows());
        if (col.at < 0 && col.count()) col.focus(Math.max(0, col.find(row || (page.start ? page.start() : ''))), true);
        say();
        const next = page.extra ? page.extra.key() : '';
        if (page.extra && next !== key) {
          side.textContent = '';
          page.extra.build(side);
        }
        el.classList.toggle('has-side', !!side.firstChild);
        key = next;
      };

      // 0 = off to its side, 1 = here. Leaving is quicker than arriving.
      const p = new Spring(dir ? 0 : 1).configure(0.4, 1);
      let from: number = dir;
      let gone = false;
      p.onUpdate = (v) => {
        el.style.opacity = clamp(gone ? 1 - (1 - v) * 2.5 : (v - 0.4) / 0.6, 0, 1).toFixed(3);
        el.style.transform = reduced()
          ? ''
          : 'translate3d(calc(var(--u) * ' + ((1 - v) * from * 54).toFixed(2) + '),0,0)';
        if (gone && v < 0.02) {
          p.onUpdate = null;
          p.snap(0);
          container.removeChild(el);
        }
      };
      update();
      if (dir) p.snap(0).set(1);
      return {
        name,
        col,
        update,
        leave(to): void {
          gone = true;
          from = to;
          el.style.pointerEvents = 'none';
          col.off();
          if (p.value < 0.02) p.snap(0);
          else p.set(0);
        }
      };
    }

    const turn = (name: string, dir: -1 | 1, row?: string): void => {
      cur.leave(dir === 1 ? -1 : 1);
      cur = show(name, dir, row);
    };
    function push(name: string): void {
      const r = cur.col.current();
      back.push({ name: cur.name, row: r ? r.id : '' });
      turn(name, 1);
    }

    cur = show(first, 0);
    const again = (): void => cur.update();
    const stop = [link.onChange(again), onPrefs(again)];

    return {
      handle(a: Action): void {
        const row = cur.col.current();
        if (a === 'back' || a === 'menu') {
          const to = back.pop();
          if (to) turn(to.name, -1, to.row);
          else close();
        } else if (a === 'up') cur.col.move(-1);
        else if (a === 'down') cur.col.move(1);
        else if (a === 'select') cur.col.ok();
        else if ((a === 'left' || a === 'right') && row && row.step) row.step(a === 'right' ? 1 : -1);
      },
      destroy(): void {
        cur.col.off();
        stop.forEach((f) => f());
      }
    };
  };
}
