// The line to the TV: one WebSocket that puts itself back together. Nothing is
// ever queued. A press that cannot go out now is gone, because a press that
// arrives ten seconds late is worse than none.

import type { Caps, FromPhone, Session, TvState, ToPhone } from '../link/protocol';

const url = (path: string): string => location.origin + path;

export async function session(): Promise<Session> {
  const r = await fetchFor(4000, '/api/session');
  if (!r.ok) throw new Error('session ' + r.status);
  return r.json() as Promise<Session>;
}

export function post(path: string, body?: object): Promise<Response> {
  // Checking a password is deliberately slow on the TV, so be patient here.
  return fetchFor(12000, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
}

function fetchFor(ms: number, path: string, init: RequestInit = {}): Promise<Response> {
  const c = new AbortController();
  const t = window.setTimeout(() => c.abort(), ms);
  return fetch(url(path), { ...init, cache: 'no-store', credentials: 'same-origin', signal: c.signal })
    .finally(() => window.clearTimeout(t));
}

// 'wait' only at the very start and through short hiccups: nothing to say yet.
export type Line = 'wait' | 'lost' | 'away' | 'on';

const RETRY = [250, 700, 1500, 3000, 5000];
const PATIENCE = 1200; // a hiccup shorter than this is not worth mentioning

export class Link {
  line: Line = 'wait';
  caps: Caps = { volume: false, power: false, source: false, app: false };
  name = '';
  state: TvState | null = null;

  private ws: WebSocket | null = null;
  private ready = false;
  private running = false;
  private tries = 0;
  private retry = 0;
  private slow = 0;
  private quiet = 0;
  private heard = 0;
  private probing = false;
  private hid = 0;

  constructor(private changed: () => void, private bye: () => void) {
    const wake = (): void => {
      if (document.visibilityState === 'hidden') { this.hid = Date.now(); return; }
      if (!this.running) return;
      // Phones cut the line in their sleep and often forget to say so.
      const slept = this.hid > 0 && Date.now() - this.hid > 3000;
      this.hid = 0;
      const dialling = !!this.ws && this.ws.readyState === 0;
      if (slept || (!this.ready && !dialling)) this.again();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    window.addEventListener('offline', () => { if (this.running) this.lose(); });
  }

  start(): void {
    this.running = true;
    this.line = 'wait';
    this.state = null;
    this.again();
  }

  stop(): void {
    this.running = false;
    this.drop();
    window.clearTimeout(this.retry);
    window.clearTimeout(this.quiet);
    this.quiet = 0;
  }

  /** True when it really went out. */
  send(m: FromPhone): boolean {
    const toTv = m.t !== 'key' || ['volup', 'voldown', 'mute', 'power'].indexOf(m.k) < 0;
    if (!this.ready || !this.ws || this.ws.readyState !== 1 || (toTv && this.line !== 'on')) return false;
    this.ws.send(JSON.stringify(m));
    this.probe();
    return true;
  }

  private drop(): void {
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    window.clearTimeout(this.slow);
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try { ws.close(); } catch (_e) { /* was never open */ }
    }
  }

  private again(): void {
    this.tries = 0;
    this.drop();
    this.open();
  }

  private open(): void {
    window.clearTimeout(this.retry);
    this.hush();
    const ws = new WebSocket(url('/ws/phone').replace(/^http/, 'ws'));
    this.ws = ws;
    this.slow = window.setTimeout(() => this.lose(), 5000);
    ws.onmessage = (e) => this.hear(String(e.data));
    ws.onclose = () => this.lose();
  }

  private lose(): void {
    const greeted = this.ready;
    this.drop();
    if (!this.running) return;
    this.hush();
    window.clearTimeout(this.retry);
    this.retry = window.setTimeout(() => {
      if (document.visibilityState !== 'hidden') this.open();
    }, RETRY[Math.min(this.tries++, RETRY.length - 1)]);
    // Refused before a word was said: perhaps this phone was signed out.
    if (!greeted) session().then((s) => { if (this.running && !s.signedIn) this.bye(); }, () => undefined);
  }

  // Give it a moment before telling anyone.
  private hush(): void {
    if (this.quiet || this.line === 'lost') return;
    this.quiet = window.setTimeout(() => {
      this.quiet = 0;
      this.line = 'lost';
      this.changed();
    }, PATIENCE);
  }

  private hear(text: string): void {
    let m: ToPhone;
    try { m = JSON.parse(text) as ToPhone; } catch (_e) { return; }
    this.heard = Date.now();
    if (m.t === 'hello') {
      window.clearTimeout(this.slow);
      window.clearTimeout(this.quiet);
      this.quiet = 0;
      this.tries = 0;
      this.ready = true;
      this.name = m.name;
      this.tv(m.tv, m.caps);
    } else if (m.t === 'tv') this.tv(m.on, m.caps);
    else if (m.t === 'state') {
      this.state = m.s;
      this.changed();
    } else if (m.t === 'bye') this.bye();
  }

  private tv(on: boolean, caps: Caps): void {
    this.caps = caps;
    this.line = on ? 'on' : 'away';
    if (!on) this.state = null;
    this.changed();
  }

  // A press normally changes something on the TV, and we hear about it. If we
  // hear nothing, ask, so a dead line is noticed while the thumb is still there.
  private probe(): void {
    if (this.probing) return;
    this.probing = true;
    const sent = Date.now();
    window.setTimeout(() => {
      if (this.heard >= sent || !this.ready) { this.probing = false; return; }
      const ws = this.ws;
      fetchFor(2500, '/api/session').then(
        () => { this.probing = false; },
        () => { this.probing = false; if (this.ws === ws) this.lose(); }
      );
    }, 1500);
  }
}
