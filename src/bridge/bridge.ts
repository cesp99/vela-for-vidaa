// The single boundary between Vela's screens and the television. A screen never
// talks to VIDAA directly.
//
// What the set can do is part of the type: a capability that is null does not
// exist, and the screens leave it out or say so. Nothing may pretend.

import type { Dest } from '../data/catalog';

export interface SystemInfo {
  model: string;
  firmware: string;
  name: string;
}

export interface Picture {
  modes: string[];
  mode(): string;
  setMode(m: string): void;
  backlight(): number; // 0 to 100
  setBacklight(v: number): void;
}

export interface LauncherBridge {
  isMock: boolean;
  systemInfo(): SystemInfo;
  /** Can it really get there? If not, the screen says so. */
  reaches(d: Dest): boolean;
  /** Go to a source or an app. */
  activate(d: Dest): void;
  picture: Picture | null;
  /** How the set is online, in words: 'Wi-Fi' or 'Cable'. */
  network: { connection(): string } | null;
  sound: { muted(): boolean; mute(on: boolean): void } | null;
  power: { off(): void } | null;
}
