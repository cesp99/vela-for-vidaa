// A small QR encoder: byte mode, error correction M, versions 1 to 6 (up to 106
// characters). An address with its setup code is about 32.

interface Size { data: number; blocks: number; ec: number }
// Codewords per block, number of blocks, correction codewords per block.
const SIZES: Size[] = [
  { data: 16, blocks: 1, ec: 10 },
  { data: 28, blocks: 1, ec: 16 },
  { data: 44, blocks: 1, ec: 26 },
  { data: 32, blocks: 2, ec: 18 },
  { data: 43, blocks: 2, ec: 24 },
  { data: 27, blocks: 4, ec: 16 }
];

// GF(256) with the QR polynomial.
const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x = x & 128 ? (x << 1) ^ 0x11d : x << 1;
}
const mul = (a: number, b: number): number => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function correction(data: number[], n: number): number[] {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = gen.concat(0);
    for (let j = 0; j < gen.length; j++) next[j + 1] ^= mul(gen[j], EXP[i]);
    gen = next;
  }
  const rem = data.concat(new Array(n).fill(0));
  for (let i = 0; i < data.length; i++) {
    const f = rem[i];
    if (f) for (let j = 0; j <= n; j++) rem[i + j] ^= mul(gen[j], f);
  }
  return rem.slice(data.length);
}

function codewords(bytes: number[], s: Size): number[] {
  const total = s.data * s.blocks;
  const bits: number[] = [];
  const put = (v: number, n: number): void => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(4, 4);
  put(bytes.length, 8);
  bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < total; pad ^= 0xec ^ 0x11) data.push(pad);

  const blocks: number[][] = [];
  for (let b = 0; b < s.blocks; b++) blocks.push(data.slice(b * s.data, (b + 1) * s.data));
  const ec = blocks.map((b) => correction(b, s.ec));
  const out: number[] = [];
  for (let i = 0; i < s.data; i++) blocks.forEach((b) => out.push(b[i]));
  for (let i = 0; i < s.ec; i++) ec.forEach((b) => out.push(b[i]));
  return out;
}

const MASKS: Array<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

/** Rows of modules, true = dark, without the quiet zone. Null if it is too long. */
export function qr(text: string): boolean[][] | null {
  const bytes = unescape(encodeURIComponent(text)).split('').map((c) => c.charCodeAt(0));
  let v = 0;
  while (v < SIZES.length && SIZES[v].data * SIZES[v].blocks < bytes.length + 2) v++;
  if (v === SIZES.length) return null;
  const n = 21 + v * 4;
  const grid: boolean[][] = [];
  const fixed: boolean[][] = [];
  for (let r = 0; r < n; r++) { grid.push(new Array(n).fill(false)); fixed.push(new Array(n).fill(false)); }
  const set = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    grid[r][c] = dark;
    fixed[r][c] = true;
  };

  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  [[3, 3], [3, n - 4], [n - 4, 3]].forEach(([cr, cc]) => {
    for (let r = -4; r <= 4; r++)
      for (let c = -4; c <= 4; c++) {
        const d = Math.max(Math.abs(r), Math.abs(c));
        set(cr + r, cc + c, d !== 2 && d !== 4);
      }
  });
  if (v > 0)
    for (let r = -2; r <= 2; r++)
      for (let c = -2; c <= 2; c++) set(n - 7 + r, n - 7 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);

  const format = (mask: number): void => {
    let rem = mask; // level M is 00, so the five data bits are just the mask
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const f = ((mask << 10) | rem) ^ 0x5412;
    const bit = (i: number): boolean => ((f >> i) & 1) === 1;
    for (let i = 0; i < 6; i++) set(i, 8, bit(i));
    set(7, 8, bit(6));
    set(8, 8, bit(7));
    set(8, 7, bit(8));
    for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));
    for (let i = 0; i < 8; i++) set(8, n - 1 - i, bit(i));
    for (let i = 8; i < 15; i++) set(n - 15 + i, 8, bit(i));
    set(n - 8, 8, true);
  };
  format(0); // reserves the places before the data goes in

  const words = codewords(bytes, SIZES[v]);
  let k = 0;
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) {
      const r = up ? n - 1 - i : i;
      for (let c = right; c > right - 2; c--) {
        if (fixed[r][c]) continue;
        grid[r][c] = k < words.length * 8 && ((words[k >> 3] >> (7 - (k & 7))) & 1) === 1;
        k++;
      }
    }
  }

  const flip = (m: number): void => {
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) if (!fixed[r][c] && MASKS[m](r, c)) grid[r][c] = !grid[r][c];
  };
  let best = 0;
  let least = Infinity;
  for (let m = 0; m < 8; m++) {
    flip(m);
    format(m);
    const p = penalty(grid);
    if (p < least) { least = p; best = m; }
    flip(m);
  }
  flip(best);
  format(best);
  return grid;
}

// How hard a pattern would be to read, by the standard's four rules.
function penalty(g: boolean[][]): number {
  const n = g.length;
  let p = 0;
  let dark = 0;
  const line = (at: (i: number) => boolean): void => {
    let run = 0;
    let s = '';
    for (let i = 0; i < n; i++) {
      run = i > 0 && at(i) === at(i - 1) ? run + 1 : 1;
      if (run === 5) p += 3;
      else if (run > 5) p++;
      s += at(i) ? '1' : '0';
    }
    for (let i = 0; i + 11 <= n; i++) {
      const w = s.slice(i, i + 11);
      if (w === '10111010000' || w === '00001011101') p += 40;
    }
  };
  for (let r = 0; r < n; r++) {
    line((i) => g[r][i]);
    line((i) => g[i][r]);
    for (let c = 0; c < n; c++) {
      if (g[r][c]) dark++;
      if (r && c && g[r][c] === g[r - 1][c] && g[r][c] === g[r][c - 1] && g[r][c] === g[r - 1][c - 1]) p += 3;
    }
  }
  return p + Math.floor(Math.abs((dark / (n * n)) * 100 - 50) / 5) * 10;
}

/** One path covering every dark module, in module units. */
export function qrPath(g: boolean[][]): string {
  let d = '';
  g.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      const from = c;
      while (row[c + 1]) c++;
      d += 'M' + from + ' ' + r + 'h' + (c + 1 - from) + 'v1H' + from + 'z';
    }
  });
  return d;
}
