// Every place Vela can take you. The first ten are the tiles on the home
// screen, in their default order; the rest are pages you reach through
// Settings or Search. Glyphs for each id live in `marks.ts`.

export type Kind = 'input' | 'app' | 'system';

export interface Dest {
  id: string;
  title: string;
  subtitle: string;
  kind: Kind;
}

export const HOME: Dest[] = [
  { id: 'tv', title: 'Live TV', subtitle: 'Antenna', kind: 'input' },
  { id: 'hdmi1', title: 'HDMI 1', subtitle: 'Input', kind: 'input' },
  { id: 'hdmi2', title: 'HDMI 2', subtitle: 'Input', kind: 'input' },
  { id: 'hdmi3', title: 'HDMI 3', subtitle: 'Input', kind: 'input' },
  { id: 'av', title: 'AV', subtitle: 'Composite input', kind: 'input' },
  { id: 'youtube', title: 'YouTube', subtitle: 'App', kind: 'app' },
  { id: 'airplay', title: 'AirPlay', subtitle: 'From an iPhone, iPad or Mac', kind: 'app' },
  { id: 'music', title: 'Music', subtitle: 'App', kind: 'app' },
  { id: 'search', title: 'Search', subtitle: 'Find anything on this TV', kind: 'system' },
  { id: 'settings', title: 'Settings', subtitle: 'Phone remote, sea, picture', kind: 'system' }
];

export const PAGES: Dest[] = [
  { id: 'phone', title: 'Phone remote', subtitle: 'Use your phone as the remote', kind: 'system' },
  { id: 'sea', title: 'Sea', subtitle: 'The light behind the tiles', kind: 'system' },
  { id: 'rest', title: 'Rest', subtitle: 'When the tiles sink away', kind: 'system' },
  { id: 'picture', title: 'Picture', subtitle: 'Mode and backlight', kind: 'system' },
  { id: 'network', title: 'Network', subtitle: 'Wi-Fi and address', kind: 'system' },
  { id: 'about', title: 'About', subtitle: 'This TV and Vela', kind: 'system' }
];

export const ALL: Dest[] = HOME.concat(PAGES);

export function dest(id: string): Dest | null {
  for (const d of ALL) if (d.id === id) return d;
  return null;
}

// Any list of ids becomes a complete, valid home order: unknown ids are
// dropped, missing ones keep their default place at the end.
export function cleanOrder(ids: unknown): string[] {
  const known = HOME.map((d) => d.id);
  const out: string[] = [];
  if (Array.isArray(ids))
    for (const id of ids) if (known.indexOf(id) >= 0 && out.indexOf(id) < 0) out.push(id);
  for (const id of known) if (out.indexOf(id) < 0) out.push(id);
  return out;
}
