// The phone remote, checked in a real browser against a pretend TV.
//   node tools/check/phone.cjs                  runs every check (needs a build served on BASE)
//   SHARD=0/3 node tools/check/phone.cjs        every third one, to run in parallel
//   node tools/check/phone.cjs shots <dir> [390x844,night ...]   pictures of every state
const { firefox } = require('playwright-core');
const fs = require('fs');
const BASE = (process.env.BASE || 'http://localhost:4173/').replace(/(remote\.html)?$/, 'remote.html');
const HOST = new URL(BASE).host;

const TILES = [
  ['tv', 'Live TV', 'input'], ['hdmi1', 'HDMI 1', 'input'], ['hdmi2', 'HDMI 2', 'input'], ['hdmi3', 'HDMI 3', 'input'],
  ['av', 'AV', 'input'], ['youtube', 'YouTube', 'app'], ['airplay', 'AirPlay', 'app'], ['music', 'Music', 'app'],
  ['search', 'Search', 'system'], ['settings', 'Settings', 'system']
].map(([id, title, kind]) => ({ id, title, kind }));
const NONE = { volume: false, power: false, source: false, app: false };
const FULL = { volume: true, power: true, source: true, app: true };

// A server and a TV in one: remembers what the phone said, answers like Vela.
function pretend(o = {}) {
  const f = {
    signedIn: true, needsSetup: false, name: 'Living room', password: 'sailing', code: '482913', reachable: true,
    tvOn: true, caps: NONE, tries: 0, lock: 0, got: [], posts: [], sockets: [], opened: 0, react: true,
    state: { screen: 'home', focus: 'hdmi1', playing: null, field: null, tiles: TILES, light: 'night' }, ...o
  };
  f.push = (patch) => { f.state = { ...f.state, ...patch }; f.sockets.forEach((s) => s.send(JSON.stringify({ t: 'state', s: f.state }))); };
  f.tell = (m) => f.sockets.forEach((s) => s.send(JSON.stringify(m)));
  f.keys = () => f.got.filter((m) => m.t === 'key').map((m) => m.k).join(' ');
  f.cut = () => { const s = f.sockets; f.sockets = []; s.forEach((x) => x.close({ code: 1001 })); };
  const act = (m) => {
    if (!f.react) return;
    const s = f.state;
    const ids = s.tiles.map((t) => t.id);
    if (m.t === 'key' && s.screen === 'home') {
      const i = ids.indexOf(s.focus), c = i % 5;
      const to = m.k === 'left' && c > 0 ? i - 1 : m.k === 'right' && c < 4 ? i + 1 : m.k === 'up' && i > 4 ? i - 5 : m.k === 'down' && i < 5 ? i + 5 : i;
      if (m.k === 'select') f.push({ playing: s.focus, screen: 'playing' });
      else if (to !== i) f.push({ focus: ids[to] });
    } else if (m.t === 'key' && (m.k === 'back' || m.k === 'home')) f.push({ playing: null, screen: 'home', field: null });
    else if (m.t === 'open') f.push({ focus: m.id, playing: m.id, screen: 'playing' });
    else if (m.t === 'text' && s.field) f.push({ field: { ...s.field, value: m.v } });
    else if (m.t === 'order') f.push({ tiles: m.ids.map((id) => TILES.find((t) => t.id === id)) });
  };
  f.install = async (page) => {
    await page.route('**/api/**', async (r) => {
      if (!f.reachable) return r.abort();
      const what = new URL(r.request().url()).pathname.split('/').pop();
      if (what === 'session') return r.fulfill({ json: { signedIn: f.signedIn, needsSetup: f.needsSetup, name: f.name } });
      if (what === 'logout') { f.signedIn = false; f.cut(); return r.fulfill({ status: 204 }); }
      const b = r.request().postDataJSON();
      f.posts.push([what, b]);
      if (f.lock) return r.fulfill({ status: 429, json: { retry: f.lock } });
      if (what === 'setup') {
        if (b.code !== f.code) return r.fulfill({ status: 403 });
        if (/^password/i.test(b.password)) return r.fulfill({ status: 422 });
        f.password = b.password; f.needsSetup = false;
      } else if (b.password !== f.password) return r.fulfill({ status: 403 });
      f.signedIn = true;
      return r.fulfill({ status: 204 });
    });
    await page.routeWebSocket(/\/ws\/phone$/, (ws) => {
      f.opened++;
      if (!f.reachable || !f.signedIn) { ws.close({ code: 1011 }); return; }
      f.sockets.push(ws);
      ws.onMessage((t) => { const m = JSON.parse(t); f.got.push(m); act(m); });
      ws.onClose(() => { f.sockets = f.sockets.filter((x) => x !== ws); });
      ws.send(JSON.stringify({ t: 'hello', name: f.name, caps: f.caps, tv: f.tvOn }));
      if (f.tvOn) ws.send(JSON.stringify({ t: 'state', s: f.state }));
    });
  };
  return f;
}

// Moves the browser's clock to a given hour of a winter day.
const NOON = (hr) => { const R = Date; const off = new R(2026, 11, 26, hr, 40).getTime() - R.now(); window.Date = class extends R { constructor(...a) { a.length ? super(...a) : super(R.now() + off); } static now() { return R.now() + off; } }; };
const launch = () => firefox.launch({ executablePath: process.env.FIREFOX || undefined, headless: true });
async function phone(b, f, o = {}) {
  const ctx = await b.newContext({ viewport: { width: o.w || 390, height: o.h || 844 }, deviceScaleFactor: o.dpr || 1, hasTouch: true, reducedMotion: o.calm ? 'reduce' : 'no-preference' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('[pageerror]', e.message); process.exitCode = 1; });
  await page.addInitScript(() => { window.__buzz = []; navigator.vibrate = (n) => (window.__buzz.push(n), true); });
  if (o.init) await page.addInitScript(o.init);
  await f.install(page);
  await page.goto(BASE + (o.hash || ''), { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready.then(() => 1));
  await page.waitForTimeout(o.wait == null ? 500 : o.wait);
  return page;
}
// A finger with an exact clock: [[ms, x, y], ...]. Timestamps are written into
// the events, so speeds are what they say however busy this machine is.
const finger = async (page, pts, o = {}) => { await touch(page, pts, o); await page.waitForTimeout(40); }; // the wait is for the socket
const touch = (page, pts, o) => page.evaluate(async ([pts, o]) => {
  const el = document.elementFromPoint(pts[0][1], pts[0][2]);
  const t0 = performance.now();
  const fire = (type, x, y, t, id = 7, primary = true) => {
    const e = new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: 'touch', isPrimary: primary, clientX: x, clientY: y, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1 });
    Object.defineProperty(e, 'timeStamp', { value: t0 + t });
    el.dispatchEvent(e);
  };
  for (let i = 0; i < pts.length; i++) {
    const [t, x, y] = pts[i];
    const late = t0 + t - performance.now();
    if (late > 1) await new Promise((r) => setTimeout(r, late));
    fire(i === 0 ? 'pointerdown' : 'pointermove', x, y, t);
    if (o.second === i) { fire('pointerdown', 60, 300, t, 8, false); fire('pointermove', 60, 500, t, 8, false); fire('pointerup', 60, 500, t, 8, false); }
  }
  if (o.keep) return;
  const [t, x, y] = pts[pts.length - 1];
  fire(o.cancel ? 'pointercancel' : 'pointerup', x, y, t + (o.rest || 0));
}, [pts, o]);
const line = (x0, y0, x1, y1, ms, n = Math.max(2, Math.round(ms / 16))) =>
  Array.from({ length: n + 1 }, (_, i) => [(ms * i) / n, x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);
// Several fingers at once: [[ms, 'down' | 'move' | 'up' | 'cancel', finger, x, y], ...].
const hands = async (page, acts) => {
  await page.evaluate(async (acts) => {
    const t0 = performance.now(), on = {};
    for (const [t, type, id, x, y] of acts) {
      const late = t0 + t - performance.now();
      if (late > 1) await new Promise((r) => setTimeout(r, late));
      if (type === 'down') on[id] = { el: document.elementFromPoint(x, y), first: !Object.keys(on).length };
      on[id].el.dispatchEvent(new PointerEvent('pointer' + type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: on[id].first, clientX: x, clientY: y }));
      if (type === 'up' || type === 'cancel') delete on[id];
    }
  }, acts);
  await page.waitForTimeout(40);
};
// A phone's own keyboard, as a page gets to see it.
const FAKE_KB = () => {
  const v = new EventTarget();
  v.height = innerHeight; v.offsetTop = 0;
  Object.defineProperty(window, 'visualViewport', { value: v });
  window.__kb = (n) => { v.height = innerHeight - n; v.dispatchEvent(new Event('resize')); };
};
const keyed = (name) => '.keys button[aria-label="' + name + '"]';
const middle = async (page, sel) => { const r = await page.locator(sel).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
const word = (page) => page.evaluate(() => { const w = [...document.querySelectorAll('.word')].pop(); return w ? w.textContent : ''; });
const tile = (name) => '.grid button[aria-label="' + name + '"]';

// ---------------------------------------------------------------- checks --------
const checks = {
  async 'slow drag: early first step, then one per 62 px, and back'(b) {
    const f = pretend(), p = await phone(b, f);
    await finger(p, line(80, 480, 100, 480, 200), { rest: 200 }); // 20 px: neither tap nor step
    eq(f.keys(), '');
    f.push({ focus: 'tv' });
    await finger(p, line(60, 480, 86, 480, 300), { rest: 200 });
    eq(f.keys(), 'right');
    f.got.length = 0;
    f.push({ focus: 'tv' });
    await finger(p, line(60, 480, 60 + 24 + 62 * 2 + 5, 480, 900), { rest: 200 });
    eq(f.keys(), 'right right right');
    f.got.length = 0;
    const there = line(60, 480, 150, 480, 500);
    await finger(p, there.concat(line(150, 480, 108, 480, 300).map(([t, x, y]) => [t + 520, x, y])), { rest: 200 });
    eq(f.keys(), 'right right left');
  },
  async 'flick: short one steps once, fast one carries further'(b) {
    const f = pretend({ react: false }), p = await phone(b, f);
    await finger(p, line(200, 480, 160, 480, 50)); // 800 px/s
    await p.waitForTimeout(400);
    eq(f.keys(), 'left');
    f.got.length = 0;
    await finger(p, line(60, 480, 78, 480, 30)); // too short to step, but thrown
    await p.waitForTimeout(300);
    eq(f.keys(), 'right');
    f.got.length = 0;
    await finger(p, line(340, 480, 240, 480, 40)); // 2500 px/s
    const early = f.keys().split(' ').length;
    await p.waitForTimeout(400);
    eq(f.keys(), 'left left left');
    ok(early < 3, 'the extra steps come one after another');
    f.got.length = 0;
    await finger(p, line(340, 480, 240, 480, 40)); // caught: touching stops the run
    await finger(p, [[0, 200, 480]], { cancel: true });
    await p.waitForTimeout(400);
    ok(f.keys().split(' ').length <= 2, 'a touch stops the run');
  },
  async 'diagonal: one axis per gesture'(b) {
    const f = pretend({ react: false }), p = await phone(b, f);
    await finger(p, line(100, 400, 180, 460, 500), { rest: 200 });
    eq(f.keys(), 'right');
    f.got.length = 0;
    // starts down, then wanders far to the right: still vertical
    await finger(p, line(100, 400, 104, 430, 200).concat(line(104, 430, 300, 440, 400).map(([t, x, y]) => [t + 210, x, y])), { rest: 200 });
    eq(f.keys(), 'down');
  },
  async 'tap is OK; a swipe that returns, a long rest and a taken finger are not'(b) {
    const f = pretend({ react: false }), p = await phone(b, f);
    await p.touchscreen.tap(200, 450);
    await p.waitForTimeout(80);
    eq(f.keys(), 'select');
    f.got.length = 0;
    await finger(p, line(200, 450, 218, 450, 100).concat(line(218, 450, 200, 450, 100).map(([t, x, y]) => [t + 110, x, y])), { rest: 200 });
    await finger(p, [[0, 200, 450]], { rest: 900 });
    await finger(p, [[0, 200, 450]], { cancel: true });
    await finger(p, line(200, 450, 218, 450, 20), { cancel: true });
    await p.waitForTimeout(80);
    eq(f.keys(), '');
    await finger(p, line(1, 450, 40, 450, 300), { rest: 200 }); // from the very edge
    eq(f.keys(), 'right');
    f.got.length = 0;
    await finger(p, line(280, 800, 280, 700, 10)); // starts on Home, not on the water
    await p.waitForTimeout(80);
    eq(f.keys(), '');
  },
  async 'second finger is ignored'(b) {
    const f = pretend({ react: false }), p = await phone(b, f);
    await finger(p, line(100, 450, 130, 450, 200), { second: 4, rest: 200 });
    eq(f.keys(), 'right');
    f.got.length = 0;
    await finger(p, [[0, 200, 450], [40, 201, 450]], { second: 1 });
    eq(f.keys(), 'select');
  },
  async 'sail follows, resists, inherits speed, comes home'(b) {
    const f = pretend({ react: false }), p = await phone(b, f);
    const at = () => p.evaluate(() => { const m = new DOMMatrix(document.querySelector('.boat').style.transform); return { x: m.e, y: m.f, k: m.a }; });
    await finger(p, line(100, 450, 140, 450, 200), { keep: true });
    const a = await at();
    ok(a.x > 12 && a.x < 30, 'damped: 40 px of finger, ' + a.x.toFixed(1) + ' of sail');
    await finger(p, line(100, 450, 380, 450, 200), { keep: true });
    const c = await at();
    ok(c.x > 60 && c.x < 390 * 0.3, 'resists: 280 px of finger, ' + c.x.toFixed(1));
    const before = c.x;
    await finger(p, [[0, 200, 450]], { cancel: true });
    ok(Math.abs((await at()).x - before) < 30, 'taking hold does not make it jump');
    await p.waitForTimeout(1600);
    const h = await at();
    ok(Math.abs(h.x) < 0.5 && Math.abs(h.y) < 0.5, 'home again');
    await finger(p, line(200, 500, 200, 380, 200), { keep: true });
    const u = await at();
    ok(u.k < 0.85 && u.y < 0, 'up is away: scale ' + u.k.toFixed(2));
  },
  async 'buttons: exact messages, lit on touch, cancelled by sliding off, volume repeats'(b) {
    const f = pretend({ react: false, caps: FULL }), p = await phone(b, f);
    const [bx, by] = await middle(p, '[aria-label="Back"]');
    await finger(p, [[0, bx, by]], { keep: true });
    ok(await p.evaluate(() => document.querySelector('[aria-label="Back"]').classList.contains('lit')), 'white on touch down');
    eq(f.keys(), '');
    await finger(p, [[0, bx, by]]);
    eq(f.keys(), 'back');
    await finger(p, line(bx, by, bx, by - 200, 60));
    eq(f.keys(), 'back');
    for (const n of ['Home', 'Mute', 'Power']) { const [x, y] = await middle(p, '[aria-label="' + n + '"]'); await p.touchscreen.tap(x, y); }
    await p.waitForTimeout(60);
    eq(f.keys(), 'back home mute power');
    f.got.length = 0;
    const [vx, vy] = await middle(p, '[aria-label="Volume up"]');
    await finger(p, [[0, vx, vy], [960, vx, vy]]);
    const n = f.keys().split(' ');
    ok(n.length >= 4 && n.length <= 6 && n.every((k) => k === 'volup'), 'held 960 ms: ' + n.length + ' steps');
    await p.waitForTimeout(300);
    eq(f.keys().split(' ').length, n.length);
    f.got.length = 0;
    await p.focus('[aria-label="Back"]');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(50);
    eq(f.keys(), 'back');
  },
  async 'name: from the TV only, leaves the way you swiped'(b) {
    const f = pretend({ react: false }), p = await phone(b, f);
    eq(await word(p), 'HDMI 1');
    await finger(p, line(100, 450, 140, 450, 60), { rest: 200 });
    await p.waitForTimeout(150);
    eq(await word(p), 'HDMI 1');
    f.push({ focus: 'hdmi2' });
    await p.waitForTimeout(60);
    const xs = await p.evaluate(() => [...document.querySelectorAll('.word')].map((w) => new DOMMatrix(w.style.transform).e));
    ok(xs.length === 2 && xs[0] > 0 && xs[1] < 0, 'old to the right, new from the left: ' + xs.map((x) => x.toFixed(0)));
    f.push({ screen: 'playing', playing: 'youtube' });
    await p.waitForTimeout(500);
    eq(await word(p), 'YouTube');
    f.push({ screen: 'network', playing: null });
    await p.waitForTimeout(500);
    eq(await word(p), 'Network');
    eq(await p.evaluate(() => document.querySelectorAll('.word').length), 1);
    eq(await p.evaluate(() => document.querySelector('.words [role=status]').textContent), 'Network');
  },
  async 'keyboard: there at once, in the volume bar\'s place, Back and Home unmoved'(b) {
    for (const [w, h] of [[390, 844], [320, 568], [844, 390], [667, 375]]) {
      const f = pretend({ react: false, caps: FULL }), p = await phone(b, f, { w, h });
      const where = async () => JSON.stringify([await p.locator('[aria-label="Back"]').boundingBox(), await p.locator('[aria-label="Home"]').boundingBox()]);
      const before = await where();
      ok(!(await p.locator('.keys').isVisible()), 'no field, no keyboard');
      f.push({ screen: 'search', field: { label: 'Search', value: '' } });
      await p.waitForTimeout(700);
      ok(await p.locator('.keys').isVisible(), 'field, keyboard');
      eq(await where(), before);
      eq(await p.locator('[aria-label="Mute"]').isVisible(), w > h); // on its side there is room for both
      eq(await p.evaluate(() => [...document.querySelectorAll('.keys button')].map((k) => k.getAttribute('aria-label')).join(' ')),
        '1 2 3 4 5 6 7 8 9 0 q w e r t y u i o p a s d f g h j k l Delete z x c v b n m Space Return');
      eq(await p.evaluate(() => document.activeElement.tagName), 'BODY'); // nothing asked for the phone's own
      eq(await p.evaluate(() => document.querySelectorAll('.keys, .keys *').length && [...document.querySelectorAll('.keys *')].filter((e) => getComputedStyle(e).backdropFilter !== 'none').length), 0);
      const boat = await p.evaluate(() => { const o = document.querySelector('.over').getBoundingClientRect(), k = document.querySelector('.keys').getBoundingClientRect(), n = document.querySelector('.run').getBoundingClientRect(); const m = o.left + o.width / 2, hull = o.top + o.height * 0.689, mast = o.top + o.height * 0.207; return { clear: hull <= k.top + 1, top: mast, aside: n.bottom < mast || n.right < m - o.width * 0.15 }; });
      ok(boat.clear && boat.top > 0 && boat.aside, w + 'x' + h + ' the sail has room ' + JSON.stringify(boat));
      f.push({ screen: 'home', field: null });
      await p.waitForTimeout(700);
      ok(!(await p.locator('.keys').isVisible()) && await p.locator('[aria-label="Mute"]').isVisible(), 'and gone again');
      await p.context().close();
    }
  },
  async 'keyboard: writes in the sky, white on touch, counts on release'(b) {
    const f = pretend({ react: false }), p = await phone(b, f);
    f.push({ focus: 'search' });
    await p.waitForTimeout(500);
    await p.evaluate(() => { window.__w = document.querySelector('.word'); });
    f.push({ screen: 'search', field: { label: 'Search', value: '' } });
    await p.waitForTimeout(400);
    eq(await word(p), 'Search');
    ok(await p.evaluate(() => window.__w === document.querySelector('.word') && document.querySelectorAll('.word').length === 1), 'the name stays where it was');
    ok(await p.evaluate(() => +getComputedStyle(document.querySelector('.run')).opacity < 0.7), 'and goes quiet');
    const at = async (n) => middle(p, keyed(n));
    const [ax, ay] = await at('a');
    await hands(p, [[0, 'down', 7, ax, ay]]);
    ok(await p.evaluate(() => document.querySelector('.keys .lit').getAttribute('aria-label')) === 'a', 'white at once');
    eq(f.got.length, 0);
    await hands(p, [[0, 'down', 7, ax, ay], [30, 'up', 7, ax, ay]]);
    // (the finger before it never lifted: landing again counts it)
    eq(await word(p), 'aa');
    f.got.length = 0;
    const [sx, sy] = await at('s');
    await hands(p, [[0, 'down', 7, ax, ay], [20, 'move', 7, sx, sy], [40, 'up', 7, sx, sy]]);
    eq(await word(p), 'aas');
    eq(JSON.stringify(f.got), JSON.stringify([{ t: 'text', v: 'aas' }]));
    ok(await p.evaluate(() => document.querySelectorAll('.word').length === 1 && !document.querySelector('.keys .lit')), 'in place, and dark again');
    for (const n of ['Space', '1']) await p.locator(keyed(n)).tap();
    eq(await word(p), 'aas 1');
    await hands(p, [[0, 'down', 7, ax, ay], [20, 'move', 7, ax, ay - 260], [40, 'up', 7, ax, ay - 260]]);
    eq(await word(p), 'aas 1'); // changed its mind
    ok((await p.evaluate(() => window.__buzz.length)) >= 5, 'felt');
    f.got.length = 0;
    await p.locator(keyed('Return')).tap();
    await p.waitForTimeout(50);
    eq(JSON.stringify(f.got), JSON.stringify([{ t: 'text', v: 'aas 1', done: true }]));
    f.got.length = 0;
    await finger(p, line(100, 420, 140, 420, 200), { rest: 200 });
    await p.touchscreen.tap(200, 420);
    await p.waitForTimeout(60);
    eq(f.keys(), 'right select');
    eq(await word(p), 'aas 1');
  },
  async 'keyboard: no dead gaps, out to the edges'(b) {
    const f = pretend({ react: false, state: { ...pretend().state, screen: 'search', field: { label: 'Search', value: '' } } }), p = await phone(b, f);
    const r = await p.locator('.keys').boundingBox();
    const cw = (r.width - 10) / 10;
    const rh = (r.height - 10) / 4;
    const say = async (x, y) => { const was = await word(p); await hands(p, [[0, 'down', 7, x, y], [5, 'up', 7, x, y]]); const is = await word(p); return is.slice(was === 'Search' ? 0 : was.length); };
    eq(await say(1, r.y + 5 + rh * 1.5), 'q'); // the very edge of the glass of the phone
    eq(await say(r.x + r.width + 12, r.y + 5 + rh * 1.5), 'p');
    eq(await say(190, r.y - 4), '5');
    eq(await say(r.x + 5 + cw * 0.99, r.y + 5 + rh * 1.99), 'q');
    eq(await say(r.x + 5 + cw * 1.01, r.y + 5 + rh * 2.01), 's');
    eq(await say(r.x + 5 + cw * 3.5, r.y + r.height + 4), 'v');
    eq(await say(r.x + 5 + cw * 8.9, r.y + r.height - 12), ' ');
  },
  async 'keyboard: two quick thumbs lose nothing and swap nothing'(b) {
    const f = pretend({ react: false, state: { ...pretend().state, screen: 'search', field: { label: 'Search', value: '' } } }), p = await phone(b, f);
    const text = 'the quick brown fox jumps over 13 lazy dogs';
    const at = {};
    for (const c of new Set(text)) at[c] = await middle(p, keyed(c === ' ' ? 'Space' : c));
    // each thumb lands 45 ms after the other and stays for 80: always overlapping
    const acts = [];
    [...text].forEach((c, i) => { acts.push([i * 45, 'down', i % 2, ...at[c]], [i * 45 + 80, 'up', i % 2, ...at[c]]); });
    await hands(p, acts.sort((a, b) => a[0] - b[0]));
    eq(await word(p), text);
    eq(f.got.map((m) => m.v).join('|'), [...text].map((_, i) => text.slice(0, i + 1)).join('|'));
    // the second one lifts first
    await hands(p, [[0, 'down', 1, ...at.a], [30, 'down', 2, ...at.b], [60, 'up', 2, ...at.b], [90, 'up', 1, ...at.a]]);
    eq((await word(p)).slice(-2), 'ab');
  },
  async 'keyboard: delete at once and again while held'(b) {
    const f = pretend({ state: { ...pretend().state, screen: 'search', field: { label: 'Search', value: 'antenna channels' } } }), p = await phone(b, f);
    const d = await middle(p, keyed('Delete')), a = await middle(p, keyed('k'));
    await hands(p, [[0, 'down', 1, ...d]]);
    eq(await word(p), 'antenna channel');
    await hands(p, [[0, 'down', 1, ...d], [10, 'up', 1, ...d]]);
    eq(await word(p), 'antenna channe');
    await hands(p, [[0, 'down', 1, ...d], [700, 'up', 1, ...d]]);
    const left = (await word(p)).length;
    ok(left >= 8 && left <= 11, 'held 700 ms: ' + (14 - left) + ' gone');
    await p.waitForTimeout(250);
    eq((await word(p)).length, left);
    // sliding off stops it, and types nothing where it ends
    await hands(p, [[0, 'down', 1, ...d], [20, 'move', 1, ...a], [700, 'up', 1, ...a]]);
    eq((await word(p)).length, left - 1);
    await hands(p, [[0, 'down', 1, ...d], [3000, 'up', 1, ...d]]);
    eq(await word(p), 'Search');
  },
  async 'text: your writing wins over its echo, the TV\'s keys show here'(b) {
    const f = pretend({ react: false, state: { ...pretend().state, screen: 'search', field: { label: 'Search', value: '' } } }), p = await phone(b, f);
    const hear = async (value) => { f.push({ field: { label: 'Search', value } }); await p.waitForTimeout(40); };
    for (const c of 'air') await p.locator(keyed(c)).tap();
    await hear(''); // from before it heard anything
    eq(await word(p), 'air');
    await hear('a');
    eq(await word(p), 'air');
    await hear('air');
    await hear('airp'); // somebody at the TV
    eq(await word(p), 'airp');
    await p.locator(keyed('l')).tap();
    eq(f.got[f.got.length - 1].v, 'airpl');
    await hear('airp');
    eq(await word(p), 'airpl');
    await p.waitForTimeout(1700); // the TV did not take it: then the TV is right
    eq(await word(p), 'airp');
    // a hiccup in the line: nothing written is lost, the newest goes out after
    f.got.length = 0;
    f.cut();
    await p.locator(keyed('l')).tap();
    await p.locator(keyed('a')).tap();
    await p.waitForTimeout(900);
    eq(await word(p), 'airpla');
    eq(JSON.stringify(f.got), JSON.stringify([{ t: 'text', v: 'airpla' }]));
  },
  async 'text: a real keyboard simply works'(b) {
    const f = pretend({ react: false }), p = await phone(b, f);
    await p.keyboard.type('no');
    f.push({ screen: 'search', field: { label: 'Search', value: '' } });
    await p.waitForTimeout(300);
    await p.keyboard.type('hdmi 12');
    await p.keyboard.press('Backspace');
    await p.keyboard.press('Control+a');
    await p.waitForTimeout(40);
    eq(await word(p), 'hdmi 1');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(40);
    eq(JSON.stringify(f.got[f.got.length - 1]), JSON.stringify({ t: 'text', v: 'hdmi 1', done: true }));
    f.got.length = 0;
    await p.focus('[aria-label="Back"]'); // reached with Tab, Enter means the button
    await p.keyboard.press('Tab');
    await p.keyboard.press('Shift+Tab');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(40);
    eq(JSON.stringify(f.got), JSON.stringify([{ t: 'key', k: 'back' }]));
  },
  async 'text: long ones keep their end and the caret in view, on every size'(b) {
    for (const [w, h] of [[320, 568], [360, 740], [390, 844], [430, 932], [768, 1024], [844, 390], [667, 375], [568, 320], [1440, 900]]) {
      const long = 'the quick brown fox jumps over 13 lazy dogs and then some more';
      const f = pretend({ state: { ...pretend().state, screen: 'search', field: { label: 'Search', value: long } } }), p = await phone(b, f, { w, h, wait: 900, init: FAKE_KB });
      const look = () => p.evaluate(() => {
        const run = document.querySelector('.run'), t = run.firstElementChild.firstChild, c = document.querySelector('.caret').getBoundingClientRect();
        const r = document.createRange(); r.setStart(t, t.length - 1); r.setEnd(t, t.length);
        const l = r.getBoundingClientRect(), box = document.querySelector('.write').getBoundingClientRect();
        const o = document.querySelector('.over').getBoundingClientRect(), back = document.querySelector('[aria-label="Home"]').getBoundingClientRect();
        return { caret: [c.left, c.right, c.top, c.bottom], last: [l.left, l.right], box: [box.left, box.right], sail: o.left + o.width * 0.35, edge: back.right };
      });
      const check = (m, what) => {
        const short = w > h && h <= 500;
        const limit = short ? m.sail : w - 20;
        ok(m.caret[0] >= m.box[0] && m.caret[1] <= m.box[1] + 0.5 && m.caret[1] <= limit + 0.5 && m.caret[2] >= 0, what + ' caret inside ' + JSON.stringify(m));
        ok(m.caret[1] > m.box[1] - 1.5, what + ' and right at the margin');
        ok(m.last[0] > m.box[0] && m.last[1] <= m.caret[0] + 1, what + ' last letter whole');
      };
      check(await look(), w + 'x' + h);
      await p.locator(keyed('x')).tap();
      check(await look(), w + 'x' + h + ' one more');
      if (w < 1000) {
        const i = p.locator('.pad input');
        await i.click();
        const kb = h > w ? Math.round(h * 0.42) : Math.round(h * 0.52);
        await p.evaluate((n) => window.__kb(n), kb);
        await p.keyboard.type('yz');
        await p.waitForTimeout(350);
        const m = await look();
        check(m, w + 'x' + h + ' with the phone\'s keys');
        ok(m.caret[3] < h - kb, 'above them');
        ok((await word(p)).endsWith('morexyz'), 'writes at the end');
        if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/long-phone-keys-' + w + '.png', clip: { x: 0, y: 0, width: w, height: h - kb } });
      }
      await p.context().close();
    }
  },
  async 'the phone\'s own keyboard: from the words, ours gives way and returns'(b) {
    for (const [w, h, kb] of [[390, 844, 336], [320, 568, 253]]) {
      const f = pretend({ signedIn: false }), p = await phone(b, f, { w, h, init: FAKE_KB });
      await p.locator('.lock input').click();
      await p.evaluate((n) => window.__kb(n), kb);
      await p.waitForTimeout(400);
      const r = await p.locator('.lock .field').boundingBox();
      ok(Math.abs(r.y + r.height - (h - kb - 12)) < 1.5, 'the lock rides on it: ' + (r.y + r.height).toFixed(0) + ' of ' + (h - kb));
      ok((await p.locator('.name').boundingBox()).y + 40 < r.y, 'name still in view');
      await p.context().close();
    }
    const f = pretend({ react: false, caps: FULL, state: { ...pretend().state, screen: 'search', field: { label: 'Search', value: 'a' } } }), p = await phone(b, f, { init: FAKE_KB });
    const i = p.locator('.pad input');
    eq(await i.getAttribute('aria-label'), 'Search');
    eq(await i.inputValue(), 'a');
    ok(await i.evaluate((e) => parseFloat(getComputedStyle(e).fontSize) >= 16), 'iOS will not zoom');
    const n = await p.locator('.name').boundingBox();
    await p.touchscreen.tap(n.x + n.width / 2, n.y + n.height / 2);
    eq(await p.evaluate(() => document.activeElement.tagName), 'INPUT');
    await p.evaluate(() => window.__kb(336));
    await p.waitForTimeout(300);
    ok(!(await p.locator('.keys').isVisible()), 'ours gives way');
    await p.keyboard.type('\u00e9b');
    eq(await word(p), 'a\u00e9b');
    f.got.length = 0;
    await p.touchscreen.tap(200, 420);
    await p.evaluate(() => window.__kb(0));
    await p.waitForTimeout(400);
    eq(f.got.length, 0); // that tap only put it away
    ok(await p.locator('.keys').isVisible(), 'and returns');
    await p.locator(keyed('Delete')).tap();
    eq(await word(p), 'a\u00e9');
    eq(await i.inputValue(), 'a\u00e9');
    await i.click();
    await p.keyboard.press('Enter');
    await p.waitForTimeout(60);
    eq(JSON.stringify(f.got.pop()), JSON.stringify({ t: 'text', v: 'a\u00e9', done: true }));
  },
  async 'first time: code from the address, removed from it'(b) {
    const f = pretend({ signedIn: false, needsSetup: true }), p = await phone(b, f, { hash: '#482913' });
    ok(!p.url().includes('#'), 'address bar is clean: ' + p.url());
    eq(await p.locator('.lock input').getAttribute('placeholder'), 'Choose a password');
    await p.locator('.lock input').click();
    await p.keyboard.type('sailing');
    await p.keyboard.press('Enter');
    eq(await p.locator('.lock input').getAttribute('placeholder'), 'At least 8 characters');
    eq(f.posts.length, 0);
    await p.keyboard.type('password1');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(150);
    eq(await p.locator('.lock input').getAttribute('placeholder'), 'Too easy to guess');
    await p.setViewportSize({ width: 360, height: 740 });
    ok(await p.locator('.lock input').evaluate((i) => {
      const s = getComputedStyle(i), c = document.createElement('canvas').getContext('2d');
      c.font = s.fontWeight + ' ' + s.fontSize + ' ' + s.fontFamily;
      return c.measureText(i.placeholder).width <= i.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    }), 'and it fits a small phone');
    await p.setViewportSize({ width: 390, height: 844 });
    f.posts.length = 0;
    await p.keyboard.type('longer one');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(500);
    eq(JSON.stringify(f.posts), JSON.stringify([['setup', { code: '482913', password: 'longer one' }]]));
    eq(await word(p), 'HDMI 1');
    ok(!(await p.locator('.lock').isVisible()), 'in');
  },
  async 'first time: code typed, wrong once'(b) {
    const f = pretend({ signedIn: false, needsSetup: true }), p = await phone(b, f);
    const i = p.locator('.lock input');
    eq(await i.getAttribute('placeholder'), 'Code shown on the TV');
    eq(await i.getAttribute('inputmode'), 'numeric');
    await i.click();
    await p.keyboard.type('11x1111');
    eq(await i.getAttribute('placeholder'), 'Choose a password');
    await p.keyboard.type('longer one');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(200);
    eq(await i.getAttribute('placeholder'), 'Wrong code');
    await p.keyboard.type('482913');
    await p.keyboard.type('longer one');
    await p.locator('.go').click();
    await p.waitForTimeout(400);
    eq(await word(p), 'HDMI 1');
  },
  async 'login: wrong, locked out with a countdown, then in'(b) {
    const f = pretend({ signedIn: false }), p = await phone(b, f);
    const i = p.locator('.lock input');
    eq(await word(p), 'Living room');
    eq(await i.getAttribute('type'), 'password');
    await i.click();
    await p.keyboard.type('nope');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(150);
    eq(await i.getAttribute('placeholder'), 'Wrong password');
    eq(await i.inputValue(), '');
    f.lock = 3;
    await p.keyboard.type('nope');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(150);
    eq(await i.getAttribute('placeholder'), 'Too many tries. Wait 0:03');
    ok(await i.isDisabled(), 'closed while waiting');
    await p.waitForTimeout(1200);
    eq(await i.getAttribute('placeholder'), 'Too many tries. Wait 0:02');
    await p.waitForTimeout(2200);
    eq(await i.getAttribute('placeholder'), 'Password');
    f.lock = 0;
    await i.click();
    await p.keyboard.type('sailing'); // shorter than a new one may be
    await p.keyboard.press('Enter');
    await p.waitForTimeout(400);
    eq(await word(p), 'HDMI 1');
  },
  async 'lock with no connection says so, keeps what was typed, recovers'(b) {
    const f = pretend({ signedIn: false }), p = await phone(b, f);
    const i = p.locator('.lock input');
    await i.click();
    await p.keyboard.type('sailing');
    f.reachable = false;
    await p.keyboard.press('Enter');
    await p.waitForTimeout(300);
    eq(await word(p), 'No connection to the TV');
    f.reachable = true;
    await p.waitForTimeout(2300);
    eq(await word(p), 'Living room');
    eq(await i.inputValue(), 'sailing');
  },
  async 'line drops: says so, holds back, sends nothing late, returns'(b) {
    const f = pretend({ caps: FULL }), p = await phone(b, f);
    f.reachable = false;
    f.cut();
    await p.waitForTimeout(300);
    eq(await word(p), 'HDMI 1'); // a hiccup is not worth a word
    await p.touchscreen.tap(200, 450);
    await finger(p, line(100, 450, 200, 450, 60));
    await p.waitForTimeout(1300);
    eq(await word(p), 'No connection to the TV');
    ok(await p.locator('[aria-label="Back"]').isDisabled(), 'Back is held back');
    ok(await p.locator('[aria-label="Volume up"]').isDisabled(), 'so is the volume');
    f.reachable = true;
    await p.waitForTimeout(3200);
    eq(await word(p), 'HDMI 1');
    eq(f.got.length, 0);
    ok(!(await p.locator('[aria-label="Back"]').isDisabled()), 'and back');
  },
  async 'wakes at once'(b) {
    const f = pretend(), p = await phone(b, f);
    const sleep = (hidden) => p.evaluate((h) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
    await sleep(true);
    f.reachable = false;
    f.cut();
    await p.waitForTimeout(3300);
    f.reachable = true;
    f.push({ focus: 'music' });
    const n = f.opened;
    await sleep(false);
    await p.waitForTimeout(250);
    ok(f.opened > n, 'dials again');
    eq(await word(p), 'Music');
  },
  async 'Vela closed on the TV: says so, volume still works'(b) {
    const f = pretend({ caps: FULL }), p = await phone(b, f);
    f.tvOn = false;
    f.tell({ t: 'tv', on: false, caps: FULL });
    await p.waitForTimeout(500);
    eq(await word(p), 'Vela is not open on the TV');
    await p.touchscreen.tap(200, 450);
    const [x, y] = await middle(p, '[aria-label="Volume down"]');
    await p.touchscreen.tap(x, y);
    await p.waitForTimeout(60);
    eq(f.keys(), 'voldown');
    ok(await p.locator('[aria-label="Tiles"]').isDisabled(), 'no tiles to show');
    f.tell({ t: 'tv', on: true, caps: NONE });
    f.push({});
    await p.waitForTimeout(500);
    eq(await word(p), 'HDMI 1');
    ok(!(await p.locator('.volume').isVisible()), 'no volume without a driver');
  },
  async 'tiles: columns are the TV rows, tap goes there and returns'(b) {
    const f = pretend(), p = await phone(b, f);
    await p.locator('[aria-label="Tiles"]').tap();
    await p.waitForTimeout(350);
    const at = async (n) => p.locator(tile(n)).boundingBox();
    const [tv, av, yt, st] = [await at('Live TV'), await at('AV'), await at('YouTube'), await at('Settings')];
    ok(tv.x === av.x && av.y > tv.y && yt.y === tv.y && yt.x > tv.x && st.x === yt.x && st.y === av.y, 'two columns of five');
    eq(await p.evaluate(() => [...document.querySelectorAll('.grid .lit')].map((e) => e.getAttribute('aria-label')).join()), 'HDMI 1');
    await p.locator(tile('Music')).tap();
    await p.waitForTimeout(450);
    eq(JSON.stringify(f.got), '[{"t":"open","id":"music"}]');
    eq(await p.evaluate(() => document.getElementById('app').dataset.screen), 'pad');
    eq(await word(p), 'Music');
    await p.locator('[aria-label="Tiles"]').tap();
    await p.waitForTimeout(100);
    await p.goBack(); // the phone's own back gesture
    await p.waitForTimeout(100);
    eq(await p.evaluate(() => document.getElementById('app').dataset.screen), 'pad');
    await p.setViewportSize({ width: 844, height: 390 });
    await p.locator('[aria-label="Tiles"]').tap();
    await p.waitForTimeout(350);
    const [a, c, d] = [await at('Live TV'), await at('AV'), await at('YouTube')];
    ok(a.y === c.y && c.x > a.x && d.x === a.x && d.y > a.y, 'on its side: two rows of five');
  },
  async 'tiles: hold and drag rearranges, sent once on letting go'(b) {
    const f = pretend(), p = await phone(b, f);
    await p.locator('[aria-label="Tiles"]').tap();
    await p.waitForTimeout(350);
    const [x0, y0] = await middle(p, tile('YouTube'));
    const [x1, y1] = await middle(p, tile('Live TV'));
    // moving off before it lifts does nothing at all
    await finger(p, line(x0, y0, x1, y1, 120));
    await p.waitForTimeout(500);
    eq(f.got.length, 0);
    await finger(p, [[0, x0 + 30, y0 + 10], ...line(x0 + 30, y0 + 10, x1 + 30, y1 + 10, 300).map(([t, x, y]) => [t + 480, x, y])], { keep: true });
    await p.waitForTimeout(400);
    const r = await p.locator(tile('YouTube')).boundingBox();
    ok(Math.abs(r.x + r.width / 2 - x1) < 2 && Math.abs(r.y + r.height / 2 - y1) < 2, 'stays under the finger where it was taken');
    eq(f.got.length, 0);
    await p.evaluate(([x, y]) => document.querySelector('.grid .up').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7, isPrimary: true, clientX: x, clientY: y })), [x1 + 30, y1 + 10]);
    await p.waitForTimeout(500);
    eq(JSON.stringify(f.got), JSON.stringify([{ t: 'order', ids: ['youtube', 'tv', 'hdmi1', 'hdmi2', 'hdmi3', 'av', 'airplay', 'music', 'search', 'settings'] }]));
    const y = await p.locator(tile('YouTube')).boundingBox();
    const t = await p.locator(tile('Live TV')).boundingBox();
    ok(y.x === t.x && y.y < t.y, 'and stands there');
  },
  async 'signing out, and being signed out'(b) {
    const f = pretend(), p = await phone(b, f);
    await p.locator('[aria-label="Tiles"]').tap();
    await p.waitForTimeout(300);
    await p.locator('[aria-label="Sign out"]').tap();
    await p.waitForTimeout(500);
    ok(await p.locator('.lock').isVisible(), 'back at the lock');
    const g = pretend(), q = await phone(b, g);
    g.signedIn = false;
    g.tell({ t: 'bye', why: 'signed-out' });
    await q.waitForTimeout(500);
    ok(await q.locator('.lock').isVisible(), 'told to leave');
    const o = pretend(), r = await phone(b, o); // refused at the door while reconnecting
    o.signedIn = false;
    o.cut();
    await r.waitForTimeout(900);
    ok(await r.locator('.lock').isVisible(), 'refused at the door');
  },
  async 'less motion: fades only'(b) {
    const f = pretend(), p = await phone(b, f, { calm: true });
    await finger(p, line(100, 450, 200, 450, 200), { keep: true });
    const m = await p.evaluate(() => { const t = new DOMMatrix(document.querySelector('.boat').style.transform); return [t.e, t.f, t.a, +document.querySelector('.boat').style.opacity]; });
    ok(m[0] === 0 && m[1] === 0 && m[2] === 1, 'the sail stays');
    ok(m[3] < 1, 'and answers by dimming: ' + m[3]);
    ok(await p.evaluate(() => [...document.querySelectorAll('.word')].every((w) => new DOMMatrix(w.style.transform).e === 0)), 'names cross-fade in place');
    f.push({ screen: 'search', field: { label: 'Search', value: 'a' } });
    await p.waitForTimeout(100);
    eq(await p.evaluate(() => getComputedStyle(document.querySelector('.caret')).animationName), 'none');
  },
  async 'fits from 320 px up, says nothing unknown out loud, weighs little'(b) {
    for (const [w, h] of [[320, 568], [360, 740], [390, 844], [430, 932], [768, 1024], [844, 390], [667, 375], [568, 320], [1440, 900]]) {
      const f = pretend({ caps: FULL }), p = await phone(b, f, { w, h, wait: 300 });
      f.push({ field: { label: 'Search', value: '' }, screen: 'search' });
      await p.waitForTimeout(300);
      const bad = await p.evaluate(() => {
        const out = [];
        const box = (s) => { const e = document.querySelector(s); return e.getBoundingClientRect(); };
        for (const s of ['.name', '.deck', '.keys', '[aria-label="Power"]', '.pad [aria-label="Tiles"]']) {
          const r = box(s);
          if (r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) out.push(s + ' outside');
        }
        if (box('.name').bottom > box('.keys').top) out.push('name meets keys');
        document.querySelectorAll('.pad button:not(.sr button):not(.key)').forEach((e) => { const r = e.getBoundingClientRect(); if (r.height < 44 || r.width < 44) out.push(e.getAttribute('aria-label') + ' small'); });
        document.querySelectorAll('.key').forEach((e) => { const r = e.getBoundingClientRect(); if (r.height < 36 || r.width < 27) out.push(e.getAttribute('aria-label') + ' small'); });
        if (document.documentElement.scrollHeight > innerHeight) out.push('scrolls');
        return out;
      });
      eq(w + 'x' + h + ' ' + bad.join(', '), w + 'x' + h + ' ');
      await p.context().close();
    }
    // the heaviest light, on both sides of the glass
    const f = pretend(), c = await b.newContext({ viewport: { width: 390, height: 844 } }), p = await c.newPage();
    f.state.light = 'day';
    await p.addInitScript(NOON, 12);
    let bytes = 0;
    await f.install(p);
    p.on('response', (r) => { if (r.url().includes(HOST) && !r.url().includes('/api/')) { bytes += +r.headers()['content-length'] || 0; if (process.env.LOUD) console.log('   ', r.headers()['content-length'], r.url().split('/').pop()); } });
    await p.goto(BASE, { waitUntil: 'load' });
    await p.waitForTimeout(900);
    ok(bytes > 100e3 && bytes < 300e3, 'loads ' + (bytes / 1000).toFixed(0) + ' KB before compression');
  }
};

let bad = 0;
let now = '';
const ok = (v, what) => { if (!v) { bad++; console.log('  FAIL', now, '|', what); } else if (process.env.LOUD) console.log('   ', what); };
const eq = (a, b) => { if (a !== b) { bad++; console.log('  FAIL', now, '| got', JSON.stringify(a), 'wanted', JSON.stringify(b)); } };

// ---------------------------------------------------------------- pictures ------
async function shots(b, dir, wants) {
  fs.mkdirSync(dir, { recursive: true });
  for (const want of wants) {
    const [size, light] = want.split(',');
    const [w, h] = size.split('x').map(Number);
    const st = (s) => ({ ...pretend().state, light, ...s });
    // The lock follows the real hour; the pretend one is moved to match.
    const hour = { night: 22, dawn: 7, day: 12, dusk: 16 }[light];
    const go = async (name, o, after, extra = {}) => {
      const f = pretend(o);
      const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: true });
      const p = await ctx.newPage();
      p.on('pageerror', (e) => console.log('[pageerror]', name, e.message));
      await p.addInitScript(NOON, hour);
      await f.install(p);
      await p.goto(BASE + (extra.hash || ''), { waitUntil: 'load' });
      await p.evaluate(() => document.fonts.ready.then(() => 1));
      await p.waitForTimeout(1300);
      if (after) await after(p, f);
      await p.screenshot({ path: dir + '/' + w + '-' + light + '-' + name + '.png' });
      await ctx.close();
    };
    const type = (t) => async (p) => { await p.locator('.lock input').click(); await p.keyboard.type(t); await p.keyboard.press('Enter'); await p.waitForTimeout(900); };
    const all = [
      ['lock-code', { signedIn: false, needsSetup: true }],
      ['lock-choose', { signedIn: false, needsSetup: true }, async (p) => { await p.locator('.lock input').click(); await p.keyboard.type('harbour'); await p.waitForTimeout(300); }, { hash: '#482913' }],
      ['lock', { signedIn: false }],
      ['lock-wrong', { signedIn: false }, type('nope')],
      ['lock-wait', { signedIn: false, lock: 28 }, type('nope')],
      ['lock-lost', { reachable: false }],
      ['home', { state: st({}) }],
      ['home-full', { state: st({}), caps: FULL }],
      ['press', { state: st({}), caps: FULL }, async (p) => { const [x, y] = await middle(p, '[aria-label="Home"]'); await finger(p, [[0, x, y]], { keep: true }); await p.waitForTimeout(200); }],
      ['swipe', { state: st({}), react: false }, async (p) => { await finger(p, line(120, h * 0.6, 260, h * 0.6, 200), { keep: true }); await p.waitForTimeout(400); }],
      ['playing', { state: st({ screen: 'playing', playing: 'youtube' }), caps: FULL }],
      ['page', { state: st({ screen: 'settings' }) }],
      ['field', { state: st({ screen: 'search', field: { label: 'Search', value: '' } }), caps: FULL }],
      ['typed', { state: st({ screen: 'search', field: { label: 'Search', value: 'air' } }), caps: FULL }],
      ['long', { state: st({ screen: 'search', field: { label: 'Search', value: 'the quick brown fox' } }) }],
      ['key', { state: st({ screen: 'search', field: { label: 'Search', value: 'air' } }), caps: FULL }, async (p) => { const [x, y] = await middle(p, keyed('p')); await finger(p, [[0, x, y]], { keep: true }); }],
      ['away', { tvOn: false, caps: FULL }],
      ['lost', { state: st({}), caps: FULL }, async (p, f) => { f.reachable = false; f.cut(); await p.waitForTimeout(2600); }],
      ['tiles', { state: st({}) }, async (p) => { await p.locator('[aria-label="Tiles"]').tap(); await p.waitForTimeout(500); }],
      ['drag', { state: st({}) }, async (p) => {
        await p.locator('[aria-label="Tiles"]').tap(); await p.waitForTimeout(400);
        const [x0, y0] = await middle(p, tile('Music')); const [x1, y1] = await middle(p, tile('HDMI 2'));
        await finger(p, [[0, x0, y0], ...line(x0, y0, (x0 + 2 * x1) / 3, y1 - 22, 300).map(([t, x, y]) => [t + 480, x, y])], { keep: true }); await p.waitForTimeout(160);
      }]
    ];
    const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
    await Promise.all([0, 1, 2, 3].map(async (k) => { for (let i = k; i < all.length; i += 4) if (!only || only.includes(all[i][0])) await go(...all[i]); }));
  }
}

module.exports = { pretend, launch, finger, line, FULL };
if (require.main === module) (async () => {
  const b = await launch();
  if (process.argv[2] === 'shots') await shots(b, process.argv[3], process.argv.length > 4 ? process.argv.slice(4) : ['390x844,night', '390x844,day', '360x740,night', '360x740,day']);
  else {
    const only = process.argv.slice(2).join(' ');
    const [part, of] = (process.env.SHARD || '0/1').split('/').map(Number);
    for (const [i, n] of Object.keys(checks).entries()) {
      if (i % of !== part || (only && !n.includes(only))) continue;
      now = n;
      const was = bad;
      const c = b.contexts();
      try { await checks[n](b); } catch (e) { bad++; console.log('  FAIL', n, '|', e.message.split('\n')[0]); }
      for (const x of b.contexts()) if (!c.includes(x)) await x.close();
      console.log(bad === was ? 'ok  ' : 'FAIL', n);
    }
    console.log(bad ? bad + ' failed' : 'all good');
    process.exitCode = bad ? 1 : 0;
  }
  await b.close();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
