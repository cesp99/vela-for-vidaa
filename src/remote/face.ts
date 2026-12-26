// A tile's face, set exactly as on the TV: sources and YouTube in type, the rest with a mark.

import type { Tile, TvState } from '../link/protocol';
import { dest } from '../data/catalog';
import { glyphs } from '../data/marks';

const safe = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export function face(t: Tile): string {
  const m = /^(HDMI) (\d)$/.exec(t.title);
  if (m) return '<div class="src"><span>' + m[1] + '</span> ' + m[2] + '</div>';
  if (t.kind === 'input' || !glyphs[t.id]) return '<div class="src">' + safe(t.title) + '</div>';
  return '<div class="app"><i>' + glyphs[t.id] + '</i>' + safe(t.title) + '</div>';
}

/** The tile the TV is on, if it is on one. */
export function current(s: TvState): string | null {
  return s.playing || (s.screen === 'home' ? s.focus : s.screen);
}

/** The one name that says where you are. */
export function title(s: TvState): string {
  const id = current(s);
  if (!id) return '';
  for (const t of s.tiles) if (t.id === id) return t.title;
  const d = dest(id);
  return d ? d.title : id.charAt(0).toUpperCase() + id.slice(1);
}
