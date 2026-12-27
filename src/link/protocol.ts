// The contract between the TV, the server that runs on it, and the phone.
// Spelled out in docs/REMOTE.md. Every message is one JSON object in one
// WebSocket text frame; `t` says which kind it is. Receivers ignore kinds and
// fields they do not know, so either side can be newer than the other.

import type { Kind } from '../data/catalog';

export type Light = 'dawn' | 'day' | 'dusk' | 'night';

export type Key =
  // moving around: handled by Vela while it is on screen
  | 'up' | 'down' | 'left' | 'right' | 'select' | 'back' | 'home' | 'menu'
  // the television itself: only offered when `caps` says so
  | 'volup' | 'voldown' | 'mute' | 'power';

// What the server can make the television do. All false until a driver for the
// set is connected; the phone never shows a control that would do nothing.
export interface Caps {
  volume: boolean; // volup, voldown, mute
  power: boolean;
  source: boolean; // really switch to tv, hdmi1..3, av
  app: boolean; // really open an app
}

export interface Tile {
  id: string;
  title: string;
  kind: Kind;
}

// What is on the TV right now. Sent whole, never as a difference.
export interface TvState {
  screen: string; // 'home', 'playing', or the name of an open page ('search', 'settings', ...)
  focus: string | null; // tile id under focus on the home screen
  playing: string | null; // tile id of the source or app that has the screen
  field: { label: string; value: string } | null; // text field waiting for input
  tiles: Tile[]; // home tiles in their current order
  light: Light; // which sea is showing
}

export interface PhoneInfo {
  id: string;
  name: string; // 'iPhone', 'Android phone', ...
  online: boolean;
  seen: number; // unix seconds
}

// What the TV's page finds out about the set it runs on. It ends up in the
// server's log on this machine and nowhere else: a television has no console, and
// this is how we learn whether it is smooth there.
export interface Report {
  engine: string; // navigator.userAgent
  w: number; // the page, in its own pixels
  h: number;
  dpr: number;
  full: boolean; // it has the whole screen
  frames: number; // drawn while something was moving, since the last report
  late: number; // of those, how many missed at least one refresh of the screen
  worst: number; // the longest gap between two of them, in ms
}

// ---- phone -> server ------------------------------------------------------
export type FromPhone =
  | { t: 'key'; k: Key }
  | { t: 'open'; id: string } // tap a tile
  | { t: 'text'; v: string; done?: boolean } // whole value of the field; done = submit
  | { t: 'order'; ids: string[] }; // new tile order

// ---- server -> phone ------------------------------------------------------
export type ToPhone =
  | { t: 'hello'; name: string; caps: Caps; tv: boolean } // tv = Vela is connected
  | { t: 'tv'; on: boolean; caps: Caps } // that changed
  | { t: 'state'; s: TvState }
  | { t: 'bye'; why: 'signed-out' }; // this phone was removed; go back to the lock

// ---- server -> TV ---------------------------------------------------------
export type ToTv =
  | { t: 'key'; k: Key }
  | { t: 'open'; id: string }
  | { t: 'text'; v: string; done?: boolean }
  | { t: 'order'; ids: string[] }
  | {
      t: 'pair';
      url: string; // what the phone should open, e.g. http://192.168.1.20:8352
      code: string | null; // one-time setup code; null once a password exists
      phones: PhoneInfo[];
      caps: Caps;
    };

// ---- TV -> server ---------------------------------------------------------
export type FromTv =
  | { t: 'state'; s: TvState }
  | { t: 'do'; what: 'source' | 'app'; id: string } // switch the real television
  | { t: 'report'; r: Report }
  | { t: 'forget'; id: string } // sign one phone out
  | { t: 'reset' }; // erase the password, sign every phone out, new setup code

// ---- HTTP (JSON, same origin) ---------------------------------------------
// GET  /api/session              -> Session
// POST /api/setup    SetupBody   -> 204 | 403 wrong code | 409 already set up | 422 too short or too common | 429 Locked
// POST /api/login    LoginBody   -> 204 | 403 wrong password | 409 not set up | 429 Locked
// POST /api/logout               -> 204
// GET  /ws/phone (cookie)        -> FromPhone / ToPhone
// GET  /ws/tv    (the TV only)   -> FromTv / ToTv
export interface Session {
  signedIn: boolean;
  needsSetup: boolean; // no password chosen yet
  name: string; // the TV's name
}
export interface SetupBody {
  code: string;
  password: string;
}
export interface LoginBody {
  password: string;
}
export interface Locked {
  retry: number; // seconds until another attempt is accepted
}
// For a new password only: one chosen under an older rule still signs in.
export const PASSWORD_MIN = 8;
