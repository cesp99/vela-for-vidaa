// Settings, Phone remote. Three states: no server, a code to set a phone up
// with, or the phones that are signed in.

import { hhmm, now } from '../core/clock';
import { h } from '../home/dom';
import { link } from '../link/tvLink';
import type { PhoneInfo } from '../link/protocol';
import { qr, qrPath } from './qr';
import type { Row } from './pane';
import type { Page } from './settings';

/** The address as a person would type it. */
export const bare = (url: string): string => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** For the row that leads here. */
export function phonesInShort(): string {
  const p = link.pair();
  if (!p) return link.elsewhere() ? 'On another screen' : 'Not available';
  if (!p.url) return 'No network';
  if (p.code) return 'Not set up';
  const n = p.phones.length;
  return n === 0 ? 'No phones' : n === 1 ? '1 phone' : n + ' phones';
}

function seen(p: PhoneInfo): string {
  if (p.online) return 'Connected now';
  const d = new Date(p.seen * 1000);
  const midnight = new Date(now().getTime());
  midnight.setHours(0, 0, 0, 0);
  const days = Math.ceil((midnight.getTime() - d.getTime()) / 86400000);
  if (days <= 0) return 'Seen at ' + hhmm(d);
  if (days === 1) return 'Seen yesterday';
  return 'Seen ' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
}

export function phonePage(refresh: () => void): Page {
  // The row waiting for a second OK, and since when.
  let asking = '';
  let since = 0;
  const twice = (id: string, act: () => void): (() => void) => () => {
    if (asking !== id) {
      asking = id;
      since = Date.now();
    } else if (Date.now() - since > 350) {
      asking = '';
      act();
    }
    refresh();
  };

  return {
    title: 'Phone remote',
    moved: () => {
      if (!asking) return;
      asking = '';
      refresh();
    },
    line: () => {
      const p = link.pair();
      if (!p)
        return link.elsewhere()
          ? 'Phones are controlling Vela on another screen. Press any key to bring them back to this one.'
          : 'Phones cannot connect, because Vela’s server is not running.';
      if (!p.url) return OFFLINE;
      if (p.code) return 'Point your phone’s camera at the square. Or open this address and type the code.';
      return '';
    },
    rows: () => {
      const p = link.pair();
      if (!p || p.code) return [];
      const add = !p.url ? OFFLINE : 'To add a phone, open ' + bare(p.url) + ' on it and enter your password.';
      const rows: Row[] = p.phones.map((f) => {
        const ask = asking === f.id;
        return {
          id: f.id,
          label: ask ? 'Remove ' + f.name + '?' : f.name,
          value: ask ? 'OK' : seen(f),
          line: ask ? 'It will need the password to come back.' : add,
          ok: twice(f.id, () => link.forget(f.id))
        };
      });
      const ask = asking === '*';
      rows.push({
        id: '*',
        label: ask ? 'Sign every phone out?' : 'Reset',
        value: ask ? 'OK' : '',
        line: ask
          ? 'The password is erased and a new code appears here.'
          : p.phones.length ? 'For a forgotten password, or to start again.' : add,
        ok: twice('*', () => link.reset())
      });
      return rows;
    },
    extra: {
      key: () => {
        const p = link.pair();
        return p && p.code && p.url ? p.url + p.code : '';
      },
      build: (side) => {
        const p = link.pair();
        if (!p || !p.code || !p.url) return;
        const g = qr(p.url.replace(/\/$/, '') + '/#' + p.code);
        if (g) {
          const n = g.length;
          const m = Math.floor(SQUARE / (n + 8)); // whole pixels per module, so the edges stay sharp
          const tile = h('div', 'pg-qr',
            '<svg viewBox="0 0 ' + n + ' ' + n + '" role="img" aria-label="QR code"><path d="' + qrPath(g) + '"/></svg>');
          (tile.firstChild as SVGElement).style.width =
            (tile.firstChild as SVGElement).style.height = 'calc(var(--u) * ' + n * m + ')';
          side.appendChild(tile);
        }
        const address = h('div', 'pg-address');
        address.textContent = bare(p.url);
        const code = h('div', 'pg-code');
        code.textContent = p.code.slice(0, 3) + ' ' + p.code.slice(3);
        side.append(address, code);
      }
    }
  };
}

const OFFLINE = 'There is no network, so phones cannot reach this TV.';
const SQUARE = 674; // the same block the rows stand in
