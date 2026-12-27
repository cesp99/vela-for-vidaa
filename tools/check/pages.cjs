// Drives every page behind the home, the phone link (with a pretend server), rest and
// reduced motion.   node tools/check/pages.cjs [group]     (needs a build served on BASE)
//   SHARD=0/4 node tools/check/pages.cjs      every fourth group, to run in parallel
const { firefox } = require('playwright-core');
const { execFileSync } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path');
const BASE = process.env.BASE || 'http://localhost:4173/';
const FF = process.env.FIREFOX || undefined;
const VERSION = require('../../package.json').version;
const K = { L: 'ArrowLeft', R: 'ArrowRight', U: 'ArrowUp', D: 'ArrowDown', E: 'Enter', B: 'Backspace', M: 'ContextMenu', H: 'Home' };
const TO_SETTINGS = 'DDRRRRE'; const TO_SEARCH = 'DDRRRE';
const NONE = { volume: false, power: false, source: false, app: false };
const seen = Math.floor(Date.now() / 1000);
const PHONES = [{ id: 'a', name: 'iPhone', online: true, seen }, { id: 'b', name: 'iPad', online: false, seen: seen - 86400 * 9 }];
const pair = (o) => ({ t: 'pair', url: 'http://192.168.1.20:8352', code: null, phones: [], caps: NONE, ...o });
let bad = 0; let count = 0; let browser;
const ok = (n, got, want) => { count++; if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log('  FAIL', n, '| got', JSON.stringify(got), '| want', JSON.stringify(want)); } };

// Ask until it is so: a busy machine draws fewer frames, and movement takes longer.
const until = async (get, want, ms = 9000) => { const end = Date.now() + ms; let v = await get(); while (JSON.stringify(v) !== JSON.stringify(want) && Date.now() < end) { await new Promise((r) => setTimeout(r, 100)); v = await get(); } return v; };

// A fresh TV. `server` is the first pair message, or nothing for a plain file server.
// `at` opens it under another address (nothing leaves this machine: every request to it is
// answered from BASE), `size` is [width, height, dpr], `init` runs before the page does,
// `clock` pins the time of day, which decides which seas are blending.
async function tv({ server, prefs, media, ua, at, size = [1920, 1080, 1], screen, init, clock } = {}) {
  const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: size[2], ...(screen ? { screen } : {}), ...(media || {}), ...(ua ? { userAgent: ua } : {}) });
  const page = await ctx.newPage(); const errs = []; const got = []; const box = { ws: null, tries: 0 };
  page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  if (prefs) await page.addInitScript((p) => { if (!localStorage.getItem('vela.prefs')) localStorage.setItem('vela.prefs', p); }, JSON.stringify(prefs));
  await page.routeWebSocket(/\/ws\/tv$/, (ws) => { box.tries++; box.ws = ws; ws.onMessage((m) => got.push({ ...JSON.parse(m), at: Date.now() })); if (server) ws.send(JSON.stringify(server)); });
  if (server) await page.route((u) => u.pathname === new URL(BASE).pathname, async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, headers: { ...res.headers(), vela: '1', 'content-security-policy': "default-src 'self' data:; connect-src 'self' ws:; style-src 'self' 'unsafe-inline'" } }); });
  if (init) await page.addInitScript(init);
  if (at) await page.route((u) => u.origin === at, async (r) => { const u = new URL(r.request().url()); if (server && u.pathname === '/api/session') return r.fulfill({ json: { signedIn: false, needsSetup: false, name: 'Bedroom' } }); const b = await ctx.request.get(new URL(u.pathname.slice(1), BASE).href); await r.fulfill({ status: b.status(), body: await b.body(), headers: { 'content-type': b.headers()['content-type'], ...(server ? { vela: '1' } : {}) } }); });
  await page.goto((at ? at + '/' : BASE) + (clock ? '?t=' + clock : ''), { waitUntil: 'load' }); await page.waitForTimeout(700);
  const t = {
    page, errs, got, box, wait: (ms) => page.waitForTimeout(ms),
    go: async (s, ms = 700) => { for (const c of s) { await page.keyboard.press(K[c]); if (c === 'E') await page.waitForTimeout(380); } await page.waitForTimeout(ms); },
    say: async (m, ms = 500) => { box.ws.send(JSON.stringify(m)); await page.waitForTimeout(ms); },
    // what is on screen, read from what is lit and opaque, not from state
    see: () => page.evaluate(() => {
      const sheet = [...document.querySelectorAll('.pg-sheet')].pop(); if (!sheet) return null;
      const op = (e) => +getComputedStyle(e).opacity;
      const rows = [...sheet.querySelectorAll('.pg-row')].sort((a, b) => a.getBoundingClientRect().y - b.getBoundingClientRect().y);
      const face = (r) => { const f = r.querySelector('.sl-lit'); return [f.querySelector('.pg-label').textContent, f.querySelector('.is-mark') ? '*' : f.querySelector('.pg-value').textContent]; };
      const lit = [...sheet.querySelectorAll('.pg-pane')].filter((r) => op(r.querySelector('.sl-lit')) > 0.5);
      return { title: sheet.querySelector('.pg-title').textContent, line: (sheet.querySelector('.pg-line,.pg-note') || {}).textContent, rows: rows.map(face), lit: lit.map((r) => (r.matches('.pg-row') ? face(r)[0] : r.querySelector('.sl-lit').textContent)), side: (sheet.querySelector('.pg-side') || {}).innerText || '' };
    }),
    open: () => page.evaluate(() => getComputedStyle(document.getElementById('overlay')).display === 'block'),
    deck: () => page.evaluate(() => getComputedStyle(document.querySelector('.sl-deck')).visibility),
    vela: (f, ...a) => page.evaluate(([f, a]) => window.vela[f](...a), [f, a]),
    last: (kind = 'state') => got.filter((m) => m.t === kind).pop(),
    // the tile that looks lit, and where things are for a pointer
    tile: () => page.evaluate(() => { const l = [...document.querySelectorAll('.sl-deck .sl-lit')].filter((e) => +e.style.opacity > 0.5); return l.map((e) => e.textContent.trim() || 'YouTube').join(); }),
    spot: (sel, text) => page.evaluate(([sel, text]) => { const e = [...document.querySelectorAll(sel)].filter((x) => { const f = x.querySelector('.sl-face') || x; return !text || (f.textContent.trim() || 'YouTube').indexOf(text) === 0; }).pop(); const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }, [sel, text]),
    hover: async (sel, text, ms = 500) => { const [x, y] = await t.spot(sel, text); await page.mouse.move(x - 30, y, { steps: 3 }); await page.mouse.move(x, y, { steps: 4 }); await page.waitForTimeout(ms); return [x, y]; },
    click: async (sel, text, ms = 800) => { const [x, y] = await t.hover(sel, text, 50); await page.mouse.click(x, y); await page.waitForTimeout(ms); },
    end: async (name) => { ok(name + ': no errors', errs, []); await ctx.close(); }
  };
  return t;
}

const groups = {
  async window() {
    for (const size of [[1920, 1080, 1], [1920, 940, 1], [1280, 720, 1.5], [960, 540, 2], [3840, 2160, 1], [1280, 800, 1], [1024, 768, 1]]) {
      const t = await tv({ size }); const n = size.join(' ');
      const boxes = () => t.page.evaluate(() => { const b = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }; const W = innerWidth, H = innerHeight; const covers = (s) => { const r = b(s); return r[0] <= 0.01 && r[1] <= 0.01 && r[2] >= W - 0.01 && r[3] >= H - 0.01; }; const f = b('.look'); const px = devicePixelRatio;
        const inside = [...document.querySelectorAll('.sl-tile,.sl-clock')].every((e) => { const r = e.getBoundingClientRect(); return r.left > 0 && r.top > 0 && r.right < W && r.bottom < H; });
        const sea = b('.sl-water'), boat = b('.sl-boat'); const fr = f[3] - f[1];
        return { sea: covers('.sl-water'), shell: covers('.shell'), frame: f[0] >= -0.01 && f[1] >= -0.01 && f[2] <= W + 0.6 && f[3] <= H + 0.6, shape: Math.abs((f[2] - f[0]) / fr - 16 / 9) < 0.002, mid: Math.abs(f[0] + f[2] - W) <= 1.01 && Math.abs(f[1] + f[3] - H) <= 1.01, whole: Math.abs(f[0] * px - Math.round(f[0] * px)) < 0.02 && Math.abs(f[1] * px - Math.round(f[1] * px)) < 0.02, inside, scroll: document.documentElement.scrollWidth > W || document.documentElement.scrollHeight > H,
          horizon: Math.abs(sea[1] + (sea[3] - sea[1]) * 0.43 - (f[1] + fr * 463.14 / 1080 + 3 * fr / 1080)) < 1, boat: Math.abs((boat[2] - boat[0]) / fr - 331.84 / 1080) < 0.003 }; });
      const good = { sea: true, shell: true, frame: true, shape: true, mid: true, whole: true, inside: true, scroll: false, horizon: true, boat: true };
      ok(n, await until(boxes, good), good); await t.go('RE', 300); ok(n + ': a source fills it', await until(() => t.page.evaluate(() => { const r = document.querySelector('.sl-gate').getBoundingClientRect(); return r.left < -innerWidth * 0.1 && r.top < -innerHeight * 0.1 && r.right > innerWidth * 1.1 && r.bottom > innerHeight * 1.1; }), true), true);
      await t.go('B', 900); await t.page.setViewportSize({ width: 1400, height: 700 }); await t.wait(300); ok(n + ': and follows a change', await until(boxes, good), good); await t.end('window ' + n);
    }
  },
  async whole() {
    const st = (t) => t.page.evaluate(() => !!document.fullscreenElement);
    let t = await tv({ screen: { width: 1920, height: 1080 }, size: [1600, 800, 1] }); ok('not before a press', await st(t), false); await t.go('R', 900); ok('the first key still moves', await t.tile(), 'HDMI 1'); // Firefox does not take an arrow for a press; Chromium does (cr88)
    await t.go('E', 900); ok('whole screen, and it opens', [await st(t), await t.vela('playing')], [true, 'hdmi1']); await t.page.evaluate(() => document.exitFullscreen()); await t.wait(500); await t.go('B', 900); ok('Back after leaving it', [await st(t), await t.vela('playing')], [false, null]); await t.go('R', 500); await t.go('E', 900); ok('does not ask again', [await st(t), await t.vela('playing')], [false, 'hdmi2']); await t.end('whole');
    t = await tv({ screen: { width: 1920, height: 1080 }, size: [1600, 800, 1] }); await t.click('.sl-tile', 'HDMI 2', 1000); ok('first click: whole screen, and it opens', [await st(t), await t.vela('playing')], [true, 'hdmi2']); await t.end('whole, click');
    for (const how of ['refused', 'throws', 'none']) {
      t = await tv({ screen: { width: 1920, height: 1080 }, size: [1600, 800, 1], init: `delete Element.prototype.requestFullscreen; delete Element.prototype.mozRequestFullScreen; window.asked = 0; ${how === 'none' ? '' : `Element.prototype.webkitRequestFullScreen = function () { window.asked++; ${how === 'throws' ? 'throw new Error("no")' : 'return Promise.reject(new TypeError("no"))'}; };`}` });
      await t.go('RR'); ok(how + ', quietly', [await t.page.evaluate(() => window.asked), await t.tile()], [how === 'none' ? 0 : 2, 'HDMI 2']); await t.end(how);
    }
    // a set whose Back only moves the browser's history
    t = await tv(); const back = async () => { await t.page.evaluate(() => history.back()); await t.wait(900); };
    await t.go(TO_SETTINGS + 'E'); await back(); ok('history back: one page', (await t.see()).title, 'Settings'); await back(); ok('then home', [await t.open(), await t.tile()], [false, 'Settings']); await t.go('UE', 900); await back(); ok('then out of a source', await t.vela('playing'), null); ok('still here', await t.page.evaluate(() => !!window.vela), true); await t.end('history');
  },
  async pointer() {
    const t = await tv({ server: pair({ phones: PHONES }) }); const m = t.page.mouse;
    await t.hover('.sl-tile', 'Music'); ok('hover lights a tile', [await t.tile(), await t.vela('focused')], ['Music', 'music']);
    await t.say({ t: 'key', k: 'up' }); ok('a phone takes over', await t.tile(), 'HDMI 2'); const [x, y] = await t.spot('.sl-tile', 'Music'); await m.move(x + 2, y + 1); await m.move(x, y); await t.wait(300); ok('a trembling pointer does not', await t.tile(), 'HDMI 2');
    await t.say({ t: 'order', ids: ['music', 'youtube', 'tv'] }, 900); ok('nor tiles moving under it', await t.tile(), 'HDMI 2');
    await t.click('.sl-tile', 'HDMI 3', 1000); ok('click opens', await t.vela('playing'), 'hdmi3'); await m.click(900, 300); await t.wait(900); ok('and a click returns', [await t.vela('playing'), await t.tile()], [null, 'HDMI 3']);
    await t.click('.sl-tile', 'Settings'); ok('a page', (await t.see()).title, 'Settings'); await t.hover('.pg-row', 'Rest'); ok('hover lights a row', (await t.see()).lit, ['Rest']); await t.say({ t: 'key', k: 'down' }); ok('a phone takes over the row', (await t.see()).lit, ['Picture']);
    await t.click('.pg-row', 'Rest'); await t.click('.pg-row', 'Never'); ok('click chooses', (await t.see()).rows.map((r) => r[1]), ['', '', '', '', '*']); await m.click(500, 300); await t.wait(700); ok('the sea is the way back', (await t.see()).title, 'Settings');
    await t.click('.pg-row', 'Picture'); await t.hover('.pg-row', 'Backlight'); const [bx, by] = await t.spot('.pg-row', 'Backlight'); await m.click(bx + 250, by); await t.wait(300); ok('brighter', (await t.see()).rows[1][1], '80'); await m.click(bx - 250, by); await m.click(bx - 250, by); await t.wait(300); ok('darker', (await t.see()).rows[1][1], '60'); await m.click(500, 300); await t.wait(600);
    await t.click('.pg-row', 'Phone'); await t.click('.pg-row', 'iPad'); await t.click('.pg-row', 'Remove'); ok('remove a phone', (t.last('forget') || {}).id, 'b');
    const many = Array.from({ length: 12 }, (_, i) => ({ ...PHONES[1], id: 'p' + i, name: 'Phone ' + (i + 10) })); await t.say(pair({ phones: many }), 700); for (let i = 0; i < 14; i++) { await m.wheel(0, 100); await t.wait(120); } await t.wait(500); ok('the wheel scrolls', (await t.see()).lit, ['Reset']);
    await t.hover('.pg-row', 'Phone 15'); ok('a list does not run from the pointer', (await t.see()).lit[0] !== 'Phone 15', true); await t.click('.pg-row', 'Phone 15'); ok('a click brings the row above', [(await t.see()).lit, (await t.see()).rows[5][0]], [['Phone 15'], 'Phone 15']); await m.click(500, 300); await t.wait(500); await m.click(500, 300); await t.wait(900); ok('home', [await t.open(), await t.tile()], [false, 'Settings']);
    await t.click('.sl-tile', 'Search'); for (const k of ['h', 'd', 'm', 'i', 'space', '2']) await t.click('.pg-key', k, 200); let s = await t.see(); ok('keys', [s.title, s.rows], ['hdmi 2', [['HDMI 2', 'Source']]]); await t.hover('.pg-row', 'HDMI 2'); ok('hover a result', (await t.see()).lit, ['HDMI 2']); await t.hover('.pg-key', 'q'); ok('and a key', (await t.see()).lit, ['q']);
    await t.say({ t: 'text', v: 'air' }, 600); ok('a phone types past the pointer', (await t.see()).lit, ['AirPlay']); await t.click('.pg-row', 'AirPlay', 1100); ok('click a result', [await t.vela('playing'), await t.open()], ['airplay', false]); await m.click(900, 300); await t.wait(900);
    await t.click('.sl-clock', '', 700); const q = () => t.page.evaluate(() => [...document.querySelectorAll('.pg-quick .sl-lit')].map((e) => e.lastChild.textContent)); ok('the clock opens the menu', await q(), ['On', 'Off']); await t.click('.pg-quick', 'Sound'); ok('muted', (await q())[0], 'Muted'); await m.click(500, 300); await t.wait(700); ok('closed', await t.open(), false); await t.end('pointer');
    const r = await tv({ prefs: { rest: 0.03 } }); await r.hover('.sl-tile', 'HDMI 1', 4500); ok('rests under a pointer', await r.deck(), 'hidden'); await r.page.mouse.down(); await r.page.mouse.up(); await r.wait(700); ok('a click that wakes is used up', [await r.deck(), await r.vela('playing')], ['visible', null]); await r.end('pointer rest');
  },
  async stranger() {
    // a television that does not say so: from a Vela server, under its address on the network
    const t = await tv({ server: pair({ phones: PHONES }), at: 'http://192.0.2.7:8352' }); const note = () => t.page.evaluate(() => document.querySelector('.stage-note').textContent);
    ok('not the preview', await t.page.evaluate(() => 'vela' in window), false); await t.go('RE', 900); ok('says it cannot', [await note(), t.last().s.playing, t.last('do')], ['Vela cannot switch to HDMI 1 yet. Press Back to return.', 'hdmi1', undefined]); await t.go('B', 900); ok('Back returns', [await t.tile(), t.last().s.screen], ['HDMI 1', 'home']);
    await t.say({ t: 'open', id: 'youtube' }, 900); ok('nor an app', await note(), 'Vela cannot open YouTube yet. Press Back to return.'); await t.say({ t: 'key', k: 'home' }, 700);
    await t.say(pair({ caps: { ...NONE, source: true } })); await t.say({ t: 'open', id: 'tv' }, 900); ok('says nothing once it can', [await note(), t.last('do').id], ['', 'tv']); await t.say({ t: 'key', k: 'home' }, 700); await t.say({ t: 'open', id: 'music' }, 900); ok('apps still not', await note(), 'Vela cannot open Music yet. Press Back to return.'); await t.say({ t: 'key', k: 'home' }, 700);
    await t.say({ t: 'open', id: 'settings' }, 800); const s = await t.see(); ok('nothing made up', [s.rows[4], s.rows[5]], [['Picture', ''], ['Network', '']]); await t.go('DDDDDDE'); ok('nor here: the server’s name for it, and no model', (await t.see()).rows, [['Name', 'Bedroom'], ['Vela', VERSION]]); await t.go('BB'); await t.go('M'); ok('menu key does nothing', await t.open(), false); await t.end('stranger');
    const p = await tv({ at: 'http://192.0.2.7:4173' }); ok('a plain file server is a preview anywhere', await p.page.evaluate(() => 'vela' in window), true); await p.end('preview');
  },
  async report() {
    const t = await tv({ server: pair({}), size: [1280, 720, 1.5] }); const all = () => t.got.filter((m) => m.t === 'report'); await t.wait(1500); ok('nothing before it is used', all().length, 0);
    await t.go('RRRL', 0); ok('one after the first movement', await until(() => all().length, 1, 15000), 1); const r = all()[0].r; ok('what it says', [Object.keys(r).sort(), r.w > 0, r.dpr, typeof r.full, /Firefox/.test(r.engine), r.frames > 20, r.late <= r.frames, r.worst > 0], [['dpr', 'engine', 'frames', 'full', 'h', 'late', 'w', 'worst'], true, 1.5, 'boolean', true, true, true, true]);
    await t.go('LRLR', 3300); ok('not another within a minute', all().length, 1); await t.end('report');
    // its own clock: a 50 Hz screen that misses one refresh in ten
    const slow = `(() => { let t = 0, n = 0, q = new Map(), id = 1; const R = requestAnimationFrame; let skip = 0; const jump = { v: 0 }; const D = Date.now; Date.now = () => D() + jump.v; window.__jump = (ms) => { jump.v += ms; }; window.requestAnimationFrame = (f) => (q.set(++id, f), id); window.cancelAnimationFrame = (i) => q.delete(i); window.__late = 0; setInterval(() => { t += 20; const c = [...q.values()]; if (!c.length) return; if (window.__busy && ++n % 10 === 0) { window.__late++; return; } q.clear(); c.forEach((f) => f(t)); }, 20); const S = setTimeout; window.setTimeout = (f, ms, ...a) => S(f, ms > 20000 && ms <= 60000 ? 1500 : ms, ...a); })();`;
    const u = await tv({ server: pair({}), init: slow }); await u.page.evaluate(() => { window.__busy = 1; }); await u.go('RRRLLL', 0); await u.wait(1300); await u.page.evaluate(() => { window.__busy = 0; }); await u.wait(2500); const got = u.got.filter((m) => m.t === 'report'); ok('learns 50 Hz and counts the misses', [got.length, got[0] && got[0].r.worst, got[0] && got[0].r.late > 0 && got[0].r.late <= (await u.page.evaluate(() => window.__late)) && got[0].r.late < got[0].r.frames / 3], [1, 40, true]);
    await u.page.evaluate(() => window.__jump(61000)); await u.go('R', 4000); const two = u.got.filter((m) => m.t === 'report'); ok('the next one a minute later', [two.length, two[1] && two[1].r.late, two[1] && two[1].r.worst], [2, 0, 20]); await u.page.evaluate(() => window.__jump(61000)); await u.wait(2500); ok('and none if nothing moved', u.got.filter((m) => m.t === 'report').length, 2); await u.end('report, slow');
  },
  async settings() {
    const t = await tv({ clock: '13:00' }); await t.go(TO_SETTINGS); let s = await t.see();
    ok('settings title', s.title, 'Settings');
    ok('settings rows', s.rows, [['Phone remote', 'Not available'], ['Sea', 'Follows the day'], ['Movement', 'Full'], ['Rest', 'After 5 minutes'], ['Picture', 'Standard'], ['Network', 'Wi-Fi'], ['About', '43A5FE']]);
    ok('one white row', s.lit, ['Phone remote']); ok('tiles sank', await t.deck(), 'hidden');
    await t.go('U'); ok('top edge', (await t.see()).lit, ['Phone remote']);
    await t.go('DE'); s = await t.see(); ok('sea', [s.title, s.rows[0], s.lit], ['Sea', ['Follows the day', '*'], ['Follows the day']]);
    await t.go('DDDDE', 300); ok('night chosen', await t.page.evaluate(() => JSON.parse(localStorage.getItem('vela.prefs')).sea), 'night'); ok('sea follows', await t.vela('light'), 'night');
    await t.go('UUE', 500); const mid = await t.page.evaluate(() => [...document.querySelectorAll('.sl-sky')].map((e) => +e.style.opacity)); ok('sea is mid fade', mid[1] === 1 && mid[3] > 0.05 && mid[3] < 0.98, true);
    ok('and arrives', await until(() => t.page.evaluate(() => [...document.querySelectorAll('.sl-sky')].map((e) => +e.style.opacity)), [0, 1, 0, 0], 20000), [0, 1, 0, 0]);
    await t.go('B'); s = await t.see(); ok('back to its row', [s.title, s.lit, s.rows[1][1]], ['Settings', ['Sea'], 'Day']);
    await t.go('DDE'); s = await t.see(); ok('rest starts on the choice', [s.title, s.lit], ['Rest', ['After 5 minutes']]); await t.go('DDDE'); await t.go('B'); ok('rest never', (await t.see()).rows[3][1], 'Never');
    await t.go('DE'); s = await t.see(); ok('picture', [s.title, s.rows], ['Picture', [['Mode', 'Standard'], ['Backlight', '70']]]);
    await t.go('DRR'); ok('backlight', (await t.see()).rows[1][1], '90'); await t.go('RRR'); ok('stops at 100', (await t.see()).rows[1][1], '100');
    await t.go('UEDE'); await t.go('B'); ok('mode', (await t.see()).rows[0][1], 'Cinema'); await t.go('B');
    await t.go('DE'); ok('network', [(await t.see()).title, (await t.see()).rows], ['Network', [['Connection', 'Wi-Fi']]]); await t.go('B');
    await t.go('DE'); ok('about', (await t.see()).rows, [['Name', 'Living room'], ['Model', '43A5FE'], ['Firmware', 'VIDAA 9.0.250930'], ['Vela', VERSION]]);
    await t.go('BB'); ok('closed', await t.open(), false); ok('tiles back', await t.deck(), 'visible'); ok('home focus kept', await t.vela('focused'), 'settings');
    await t.go('EE'); s = await t.see(); ok('no server, said once', [s.title, s.rows, s.line], ['Phone remote', [], 'Phones cannot connect, because Vela’s server is not running.']);
    await t.go('H'); ok('home key closes', await t.open(), false);
    for (let i = 0; i < 5; i++) await t.go('EDEBUBE', 0); await t.go('BBBB', 1200); ok('settles after mashing', [await t.open(), await t.page.evaluate(() => document.getElementById('overlay').children.length)], [false, 0]);
    ok('no link attempted', t.box.tries, 0); await t.end('settings');
  },
  async television() {
    // the TV's own browser: nothing may pretend
    const t = await tv({ ua: 'Mozilla/5.0 (Linux) AppleWebKit/537.36 Chrome/88.0 Safari/537.36 VIDAA/9.0 Hisense' }); await t.go(TO_SETTINGS); let s = await t.see();
    ok('no made-up values', [s.rows[4], s.rows[5]], [['Picture', ''], ['Network', '']]); await t.go('DDDDE'); s = await t.see(); ok('picture says so', [s.rows, s.line], [[], 'For now, picture settings are in the TV’s own menu.']);
    await t.go('BDE'); s = await t.see(); ok('network says so', [s.rows, s.line], [[], 'For now, Wi-Fi is set up in the TV’s own menu.']); await t.go('BDE'); ok('no name or model without asking', (await t.see()).rows, [['Vela', VERSION]]); await t.go('BB'); await t.go('M'); ok('menu key does nothing', await t.open(), false); await t.end('television');
  },
  async search() {
    const t = await tv(); await t.go(TO_SEARCH); let s = await t.see(); ok('starts on g', s.lit, ['g']); ok('hint', s.line, 'Find a source, an app or a setting.');
    await t.go('RE'); ok('typed h', (await t.see()).title, 'h'); s = await t.see(); ok('h finds HDMI', s.rows.map((r) => r[0]), ['HDMI 1', 'HDMI 2', 'HDMI 3']);
    await t.go('RRRR'); await t.go('R'); ok('across to the same line', (await t.see()).lit, ['HDMI 3']); await t.go('U'); ok('up a result', (await t.see()).lit, ['HDMI 2']);
    await t.go('L'); ok('back to the keys', (await t.see()).lit, ['p']); await t.go('DE'); ok('delete', (await t.see()).title, 'Search'); await t.go('D'); ok('down to space', (await t.see()).lit, ['space']); await t.go('L'); ok('left of space', (await t.see()).lit, ['m']);
    await t.go('LLLLLLU'); await t.go('E'); s = await t.see(); ok('a finds', s.rows.map((r) => r[0]), ['AV', 'AirPlay', 'About']);
    await t.go('UUU'); await t.go('E'); ok('nothing', (await t.see()).line, 'Nothing here is called “a1”.'); await t.go('B'); ok('back closes', await t.open(), false);
    await t.go('E'); await t.go('LLLUE'); await t.go('RRRRRRRR', 200); ok('w finds nothing', (await t.see()).rows, []); await t.go('B');
    await t.go('E'); await t.go('LLLLE'); await t.go('RRRRRRRRRR'); ok('a, third', (await t.see()).lit, ['About']); await t.go('UE', 1200); ok('opens through the home', [await t.vela('playing'), await t.open()], ['airplay', false]); await t.end('search');
  },
  async quick() {
    const t = await tv(); const q = () => t.page.evaluate(() => [...document.querySelectorAll('.pg-quick .sl-lit')].map((e) => [e.innerText.replace(/\s*\n\s*/g, ': '), +e.style.opacity > 0.5]));
    const white = () => t.page.evaluate(() => [...document.querySelectorAll('.sl-deck .sl-lit')].filter((e) => +e.style.opacity > 0.5).length);
    await t.go('M'); ok('two tiles', await q(), [['Sound: On', true], ['Sleep timer: Off', false]]); ok('tiles stay, none is white', [await t.deck(), await white()], ['visible', 0]);
    await t.go('E'); ok('muted', (await q())[0][0], 'Sound: Muted'); await t.go('RE'); ok('timer', await q(), [['Sound: Muted', false], ['Sleep timer: 15 minutes', true]]);
    await t.go('D'); ok('down closes', [await t.open(), await white()], [false, 1]); await t.go('E', 900); await t.go('M', 900); ok('menu leaves a source', [await t.vela('playing'), await t.open()], [null, false]); await t.end('quick');
  },
  async link() {
    let s; const t = await tv({ server: pair({ phones: PHONES, caps: { ...NONE, source: true } }) }); const st = () => t.last().s;
    ok('state on connecting', [st().screen, st().focus, st().playing, st().field, st().tiles.length], ['home', 'tv', null, null, 10]);
    await t.say({ t: 'key', k: 'right' }); ok('key moves', [await t.vela('focused'), st().focus], ['hdmi1', 'hdmi1']);
    await t.say({ t: 'key', k: 'select' }, 900); ok('OK plays', [st().screen, st().playing], ['playing', 'hdmi1']); const d = t.last('do'); ok('the TV is switched', d && [d.what, d.id], ['source', 'hdmi1']);
    await t.say({ t: 'open', id: 'youtube' }, 900); ok('open from any state', st().playing, 'youtube'); ok('apps are not switched', t.got.filter((m) => m.t === 'do').length, 1);
    await t.say({ t: 'key', k: 'home' }, 900); ok('home stops', [st().screen, st().playing], ['home', null]);
    await t.say({ t: 'open', id: 'settings' }, 800); ok('open a page', [st().screen, st().focus, (await t.see()).rows[0][1]], ['settings', null, '2 phones']); await t.say({ t: 'key', k: 'home' }, 800); ok('home closes it', st().screen, 'home');
    await t.say({ t: 'text', v: 'hd' }, 800); ok('text opens Search', [st().screen, st().field, (await t.see()).title], ['search', { label: 'Search', value: 'hd' }, 'hd']);
    ok('the best result is lit', (await t.see()).lit, ['HDMI 1']);
    await t.say({ t: 'text', v: '' }, 400); ok('with nothing typed the keys are', (await t.see()).lit, ['g']); ok('phone is mentioned', (await t.see()).line, 'Find a source, an app or a setting. Your phone can type here too.');
    await t.say({ t: 'text', v: 'a very long thing typed on a phone, far too long for the line' }, 400); ok('long text keeps its end', await t.page.evaluate(() => { const c = document.querySelector('.pg-caret').getBoundingClientRect(); const b = document.querySelector('.pg-title').getBoundingClientRect(); return c.right <= b.right + 1 && c.left > b.left; }), true);
    await t.say({ t: 'text', v: 'hdmi3', done: true }, 1100); ok('done opens the first', [st().playing, st().field], ['hdmi3', null]); await t.say({ t: 'key', k: 'back' }, 900);
    await t.say({ t: 'text', v: 'a' }, 700); await t.say({ t: 'text', v: 'ai' }, 300); await t.say({ t: 'key', k: 'select' }, 1100); ok('OK opens the lit result', st().playing, 'airplay'); await t.say({ t: 'key', k: 'back' }, 900);
    await t.say({ t: 'text', v: 'hd' }, 700); await t.say({ t: 'key', k: 'down' }, 400); ok('a swipe moves on from it', (await t.see()).lit, ['HDMI 2']); await t.say({ t: 'text', v: 'hd', done: true }, 1100); ok('and Return opens that one', st().playing, 'hdmi2'); await t.say({ t: 'key', k: 'back' }, 900);
    await t.say({ t: 'text', v: 'qqq' }, 700); s = await t.see(); ok('nothing found, nothing lit but the keys', [s.rows.length, s.lit], [0, ['g']]); await t.say({ t: 'key', k: 'home' }, 700);
    await t.say({ t: 'order', ids: ['music', 'tv'] }, 900); ok('order', [st().tiles[0].id, (await t.vela('order')).slice(0, 2), await t.page.evaluate(() => JSON.parse(localStorage.getItem('vela.prefs')).order[0])], ['music', ['music', 'tv'], 'music']);
    const before = t.got.length; const t0 = Date.now(); for (let i = 0; i < 60; i++) t.box.ws.send(JSON.stringify({ t: 'key', k: i % 2 ? 'left' : 'right' })); await t.say({ t: 'key', k: 'down' }, 700);
    ok('at most 20 a second', t.got.length - before <= 2 + (Date.now() - t0) / 50, true); ok('the last state arrives', st().focus, await t.vela('focused'));
    for (const m of ['nonsense', '{"t":"later"}', 'null', '{"t":"key","k":"volup"}', '{"t":"open","id":"nope"}']) t.box.ws.send(m); await t.wait(200);
    await t.say({ t: 'key', k: 'down' }, 200); const n = t.box.tries; await t.box.ws.close(); await t.wait(1700); ok('reconnects', t.box.tries, n + 1); ok('whole state again', t.last().s.tiles.length, 10); await t.end('link');
  },
  async screens() {
    // the server closes the older launcher with 4001 when a newer one connects
    const t = await tv({ server: pair({ phones: PHONES }) }); await t.go(TO_SETTINGS + 'E'); await t.box.ws.close({ code: 4001 }); await t.wait(3500); ok('stays away', t.box.tries, 1);
    ok('and says why', (await t.see()).line, 'Phones are controlling Vela on another screen. Press any key to bring them back to this one.');
    await t.go('U', 900); ok('one key brings it back, once', [t.box.tries, (await t.see()).rows.length], [2, 3]);
    await t.box.ws.close({ code: 4001 }); await t.wait(300); await t.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await t.wait(500); ok('so does showing the page', t.box.tries, 3);
    await t.box.ws.close({ code: 1001 }); await t.wait(1700); ok('any other close reconnects', t.box.tries, 4); await t.end('screens');
  },
  async offline() {
    const t = await tv({ server: pair({ url: '', code: '482913' }) }); await t.go(TO_SETTINGS); ok('no network, in short', (await t.see()).rows[0][1], 'No network');
    await t.go('E'); const s = await t.see(); ok('no code to scan', [s.line, s.side, s.rows, await t.page.locator('.pg-qr').count()], ['There is no network, so phones cannot reach this TV.', '', [], 0]);
    await t.say(pair({ url: 'http://192.168.1.20:8352', code: '482913' })); ok('comes with the network', await t.page.locator('.pg-qr').count(), 1); await t.end('offline');
  },
  async phones() {
    const t = await tv({ server: pair({ code: '482913' }) }); await t.go(TO_SETTINGS + 'E'); let s = await t.see();
    ok('setup', [s.title, s.rows, s.side.replace(/\s*\n\s*/g, '|')], ['Phone remote', [], '192.168.1.20:8352|482 913']); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vela-qr-'));
    let read = null; try { await t.page.locator('.pg-qr').screenshot({ path: dir + '/qr.png' }); read = execFileSync('zbarimg', ['-q', '--raw', dir + '/qr.png']).toString().trim(); } catch (e) { read = e.code === 'ENOENT' ? 'skipped' : 'unreadable'; } finally { fs.rmSync(dir, { recursive: true, force: true }); } if (read !== 'skipped') ok('the square on screen reads', read, 'http://192.168.1.20:8352/#482913');
    await t.say(pair({ phones: PHONES }), 700); s = await t.see(); ok('phones appear by themselves', [s.side, s.rows.map((r) => r[0]), s.rows[0][1], s.lit], ['', ['iPhone', 'iPad', 'Reset'], 'Connected now', ['iPhone']]); ok('last seen', /^Seen \d+ \w+$/.test(s.rows[1][1]), true);
    await t.go('DE'); ok('asks first', [(await t.see()).lit, t.last('forget')], [['Remove iPad?'], undefined]); await t.go('U'); ok('moving away cancels', (await t.see()).rows[1][0], 'iPad'); await t.go('DE'); await t.go('E'); ok('forget', t.last('forget').id, 'b');
    await t.say(pair({ phones: [PHONES[0]] })); ok('list follows', (await t.see()).rows.map((r) => r[0]), ['iPhone', 'Reset']);
    await t.go('DE'); ok('reset asks', [(await t.see()).lit, t.last('reset')], [['Sign every phone out?'], undefined]); await t.go('B'); await t.go('E'); ok('leaving cancels', (await t.see()).rows[1][0], 'Reset'); await t.go('DE'); await t.go('E'); ok('reset', !!t.last('reset'), true);
    await t.say(pair({ code: '000111' })); ok('new code', (await t.see()).side.includes('000 111'), true);
    await t.say(pair({ phones: Array.from({ length: 12 }, (_, i) => ({ ...PHONES[1], id: 'p' + i, name: 'Phone ' + i })) })); await t.go('D'.repeat(12)); s = await t.see(); const y = await t.page.evaluate(() => { const r = [...document.querySelectorAll('.pg-row')].filter((e) => +e.querySelector('.sl-lit').style.opacity > 0.5)[0].getBoundingClientRect(); return Math.round(r.bottom); }); ok('a long list scrolls', [s.lit, y], [['Reset'], 1026]);
    await t.go('B'); await t.go('DDDDDE'); ok('network shows the address', (await t.see()).rows[1], ['Address', '192.168.1.20:8352']); await t.end('phones');
  },
  async rest() {
    const t = await tv({ server: pair({}), prefs: { rest: 0.05 } }); await t.wait(5200); ok('tiles sink by themselves', await t.deck(), 'hidden');
    await t.go('R', 900); ok('waking uses the key', [await t.deck(), await t.vela('focused')], ['visible', 'tv']); await t.go('R', 300); ok('the next one works', await t.vela('focused'), 'hdmi1');
    await t.wait(5400); await t.say({ t: 'key', k: 'right' }, 900); ok('a phone wakes it the same way', [await t.deck(), await t.vela('focused')], ['visible', 'hdmi1']);
    await t.go('DDRRRE', 0); await t.wait(5800); ok('a page closes first', [await t.open(), await t.deck()], [false, 'hidden']); await t.say({ t: 'open', id: 'tv' }, 1000); ok('open wakes', await t.vela('playing'), 'tv');
    await t.wait(4500); await t.go('B', 900); ok('no rest while playing', [await t.deck(), await t.vela('playing')], ['visible', null]); await t.end('rest');
    const n = await tv({ prefs: { rest: 0 } }); await n.wait(2500); ok('never means never', await n.deck(), 'visible'); await n.end('never');
  },
  async reduced() {
    for (const o of [{ prefs: { motion: false } }, { media: { reducedMotion: 'reduce' } }]) {
      const t = await tv(o); const x = () => t.page.evaluate(() => [...document.querySelectorAll('.sl-boat')].filter((e) => e.style.visibility !== 'hidden')[0].style.transform);
      const seen = () => t.page.evaluate(() => new Promise((done) => { const out = new Set(); let n = 0; const f = () => { document.querySelectorAll('.pg-body,.pg-sheet,.sl-deck').forEach((e) => { const m = e.style.transform.match(/\* (-?[\d.]+)/g) || []; m.forEach((v) => out.add(parseFloat(v.slice(2)))); }); ++n < 40 ? requestAnimationFrame(f) : done([...out]); }; f(); }));
      const a = await x(); await t.go('DDRRRR', 200); let w = seen(); await t.go('E', 0); ok('page only fades', (await w).filter((v) => v), []); await t.wait(700); ok('sail is at its berth', (await x()) !== a, true);
      w = seen(); await t.go('DE', 0); ok('and between pages', (await w).filter((v) => v), []); await t.wait(400); ok('it all still works', (await t.see()).title, 'Sea'); await t.go('BB', 1000); ok('sail is back on course', [Math.abs(parseFloat((await x()).split('* ')[1]) - parseFloat(a.split('* ')[1])) < 4, await t.deck()], [true, 'visible']); // it sails on with the clock await t.end('reduced');
    }
  }
};

(async () => {
  browser = await firefox.launch({ executablePath: FF, headless: true });
  const want = process.argv.slice(2);
  const run = (g) => groups[g]().catch((e) => { bad++; console.log('  FAIL', g, 'stopped:', e.message.split('\n')[0]); });
  const [part, of] = (process.env.SHARD || '0/1').split('/').map(Number);
  const names = [...Object.keys(groups).filter((g) => g !== 'whole'), 'whole']; // it runs last, so it is counted last
  const todo = names.filter((g, i) => i % of === part && (!want.length || want.includes(g)));
  const queue = todo.filter((g) => g !== 'whole'); // a few at a time, or none of them moves as it would
  await Promise.all([0, 1, 2, 3, 4, 5].map(async () => { while (queue.length) await run(queue.shift()); }));
  if (todo.includes('whole')) await run('whole'); // one browser has one full screen, so alone
  console.log(bad ? bad + ' of ' + count + ' FAILED' : 'pages: all ' + count + ' checks passed'); await browser.close(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
