// Which sea is outside right now. Four renders of one scene (dawn, day, dusk,
// night) blend into each other around the real sunrise and sunset, estimated
// from the date alone so nothing has to be looked up or located.

export type Light = 'dawn' | 'day' | 'dusk' | 'night';
export interface Phase {
  a: Light;
  b: Light;
  mix: number; // 0 = all a, 1 = all b
}

const LAT = (43 * Math.PI) / 180;

export function phase(d: Date): Phase {
  const start = new Date(d.getFullYear(), 0, 0).getTime();
  const day = Math.floor((d.getTime() - start) / 86400000);
  const decl = ((-23.44 * Math.PI) / 180) * Math.cos((2 * Math.PI * (day + 10)) / 365);
  const cosH = Math.min(1, Math.max(-1, -Math.tan(LAT) * Math.tan(decl)));
  const half = (Math.acos(cosH) / (2 * Math.PI)) * 1440;
  const winter = new Date(d.getFullYear(), 0, 1).getTimezoneOffset();
  const noon = 732 + (winter - d.getTimezoneOffset());
  const rise = noon - half;
  const set = noon + half;
  const keys: Array<[number, Light]> = [
    [rise - 70, 'night'],
    [rise + 10, 'dawn'],
    [rise + 110, 'day'],
    [set - 110, 'day'],
    [set - 5, 'dusk'],
    [set + 70, 'night']
  ];
  const m = d.getHours() * 60 + d.getMinutes();
  if (m <= keys[0][0] || m >= keys[5][0]) return { a: 'night', b: 'night', mix: 0 };
  for (let i = 0; i < 5; i++) {
    const [t0, a] = keys[i];
    const [t1, b] = keys[i + 1];
    if (m <= t1) return { a, b, mix: (m - t0) / (t1 - t0) };
  }
  return { a: 'night', b: 'night', mix: 0 };
}

// The boat is the slowest clock in the house: it leaves the left of the frame
// at six in the morning, reaches the right at midnight, and sails home while
// everyone is asleep. Returns 0..1 across its course.
export function course(d: Date): number {
  const m = d.getHours() * 60 + d.getMinutes();
  return m >= 360 ? (m - 360) / 1080 : 1 - m / 360;
}
