// The whole thing at once: the real server, the TV page and the phone page.
// node tools/check/e2e.cjs <vela binary> [built pages]      (starts and stops its own server;
// without a folder, the pages built into the binary)
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { launch, finger, line } = require('./phone.cjs');
const [, , BIN, WEB] = process.argv;
const PORT = 18352 + (process.pid % 500); const BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'vela-e2e-'));
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
let bad = 0; let count = 0; let server;
const ok = (n, got, want) => { count++; if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log('  FAIL', n, '| got', JSON.stringify(got), '| want', JSON.stringify(want)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function start() {
  server = spawn(BIN, ['--port', String(PORT), '--data', DATA, ...(WEB ? ['--web', WEB] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d)); server.log = () => log;
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/api/session')).ok) return; } catch { /* not yet */ } await sleep(100); }
  throw new Error('server did not start: ' + log);
}
const stop = () => new Promise((r) => { server.once('exit', r); server.kill('SIGTERM'); });
// Ask again until it is so, or time runs out: real sockets have their own pace.
async function until(name, ask, want, ms = 4000) { const end = Date.now() + ms; let got; do { got = await ask(); if (JSON.stringify(got) === JSON.stringify(want)) break; await sleep(60); } while (Date.now() < end); ok(name, got, want); }

(async () => {
  await start(); const b = await launch(); const errs = [];
  const open = async (url, o) => { const ctx = await b.newContext(o); const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && !/Forbidden|403|422|429|401|can.t establish|interrupted/i.test(m.text()) && errs.push(m.text())); await p.goto(url, { waitUntil: 'load' }); await p.evaluate(() => document.fonts.ready.then(() => 1)); return p; };
  const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, userAgent: IPHONE };
  const word = (p) => p.evaluate(() => { const w = [...document.querySelectorAll('.word')].pop(); return w ? w.textContent.trim() : ''; });
  const screen = (p) => p.evaluate(() => document.getElementById('app').dataset.screen);
  const swipe = (p, dx, dy) => finger(p, line(195, 480, 195 + dx, 480 + dy, 260), { rest: 160 });
  const tap = (p) => finger(p, [[0, 195, 480], [60, 195, 480]]);
  const press = (p, name) => p.getByRole('button', { name, exact: true }).click();
  const key = async (p, name) => { const r = await p.locator('[aria-label="' + name + '"]').last().boundingBox(); const at = [r.x + r.width / 2, r.y + r.height / 2]; await finger(p, [[0, ...at], [50, ...at]]); };

  // ---- first time ------------------------------------------------------------
  const tv = await open(BASE + '/', { viewport: { width: 1920, height: 1080 } }); await sleep(500);
  const vela = (f, ...a) => tv.evaluate(([f, a]) => window.vela[f](...a), [f, a]);
  const text = () => tv.evaluate(() => (document.getElementById('overlay') || {}).innerText || '');
  const keys = async (s, ms = 260) => { for (const k of s.split(' ')) { await tv.keyboard.press(k); await sleep(k === 'Enter' ? 700 : ms); } };
  await keys('ArrowDown ArrowRight ArrowRight ArrowRight ArrowRight Enter Enter');
  let code = ''; for (let i = 0; i < 40 && !code; i++) { const m = /\b(\d{3})\s?(\d{3})\b/.exec((await text()).replace(/\d+\.\d+\.\d+\.\d+(:\d+)?/g, '')); if (m) code = m[1] + m[2]; else await sleep(100); }
  ok('the TV shows a six digit code', code.length, 6);
  const shot = path.join(DATA, 'qr.png'); await tv.screenshot({ path: shot });
  let qr = null; try { qr = execFileSync('zbarimg', ['-q', '--raw', shot]).toString().trim(); } catch { /* no decoder here */ }
  if (qr) ok('the QR code says the same', [new URL(qr).port, new URL(qr).hash], [String(PORT), '#' + code]);
  const ph = await open(BASE + '/remote#' + code, mobile); await until('phone asks to choose', () => screen(ph), 'lock');
  ok('the code leaves the address bar', await ph.evaluate(() => location.hash), '');
  const field = ph.locator('.lock input'); await field.fill('harbour'); await field.press('Enter'); await sleep(500); ok('seven letters are not enough', await screen(ph), 'lock');
  await field.fill('Password123'); await field.press('Enter'); await until('nor is what everybody picks', () => ph.evaluate(() => document.querySelector('.lock').innerText + document.querySelector('.lock input').placeholder).then((s) => /Too easy to guess/.test(s)), true);
  await field.fill('quiet harbour'); await field.press('Enter'); await until('signed in', () => screen(ph), 'pad');
  await until('TV lists the phone', async () => /iPhone/.test(await text()) && !(await text()).includes(code.slice(0, 3) + ' ' + code.slice(3)), true);
  await until('phone knows the page', () => word(ph), 'Settings');

  // ---- using it ---------------------------------------------------------------
  await press(ph, 'Home'); await until('Home closes the pages', () => tv.evaluate(() => getComputedStyle(document.getElementById('overlay')).display), 'none'); ok('and focus is where it was', await vela('focused'), 'settings');
  await swipe(ph, 0, -40); await until('swipe up', () => vela('focused'), 'av'); await until('and the phone agrees', () => word(ph), 'AV');
  await swipe(ph, -95, 0); await until('swipe left twice in one go', () => vela('focused'), 'hdmi2'); await until('phone follows', () => word(ph), 'HDMI 2');
  await tap(ph); await until('tap opens it', () => vela('playing'), 'hdmi2'); await press(ph, 'Back'); await until('Back returns', () => vela('playing'), null);
  await press(ph, 'Tiles').catch(async () => ph.locator('.pad button').first().click()); await until('tiles', () => screen(ph), 'tiles'); await sleep(500);
  await ph.getByRole('button', { name: 'Search', exact: true }).click(); await until('a tile opens on the TV', async () => (await vela('focused')) + ' ' + (await word(ph)), 'search Search');
  await until('back on the remote', () => screen(ph), 'pad'); await sleep(500);
  for (const k of ['a', 'i', 'r']) await key(ph, k); await until('its own keys type on the TV', async () => /^air\s/.test(await text()) && /AirPlay/.test(await text()), true); await until('and in the sky', () => word(ph), 'air');
  await key(ph, 'Delete'); await until('delete', async () => /^ai\s/.test(await text()), true); await tap(ph); await until('a tap opens the best result', () => vela('playing'), 'airplay'); await press(ph, 'Back'); await until('and Back leaves it', () => vela('playing'), null);
  await vela('open', 'search'); await sleep(900); for (const k of ['h', 'd', '3'].slice(0, 2)) await key(ph, k); await until('opened on the TV, the keys are there too', async () => /HDMI 1/.test(await text()), true); await swipe(ph, 0, 40); await sleep(300); await key(ph, 'Return'); await until('a swipe picks, Return opens', () => vela('playing'), 'hdmi2');
  await press(ph, 'Home'); await until('Home stops playing', () => vela('playing'), null);

  // ---- rearranging --------------------------------------------------------------
  await sleep(500); await press(ph, 'Tiles').catch(async () => ph.locator('.pad button').first().click()); await sleep(700);
  const mid = async (n) => { const r = await ph.getByRole('button', { name: n, exact: true }).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  const [x0, y0] = await mid('Music'); const [x1, y1] = await mid('Live TV');
  await finger(ph, [[0, x0, y0], [450, x0, y0], ...line(x0, y0, x1, y1, 500).map(([t, x, y]) => [t + 480, x, y]), [1250, x1, y1]]);
  await until('the TV follows a dragged tile', async () => (await vela('order')).slice(0, 3), ['music', 'tv', 'hdmi1']);
  await tv.reload(); await sleep(900); ok('and remembers it', (await vela('order')).slice(0, 3), ['music', 'tv', 'hdmi1']);
  await until('phone recovers when the TV page reloads', () => word(ph), 'Music', 6000);

  // ---- the lock -------------------------------------------------------------------
  const other = await open(BASE + '/remote', mobile); await until('a second phone meets the lock', () => screen(other), 'lock'); const guess = other.locator('.lock input');
  const notice = () => other.evaluate(() => [...document.querySelectorAll('.lock input')].map((i) => i.placeholder).join() + document.querySelector('.lock').innerText);
  for (let i = 0; i < 6; i++) { await guess.fill('wrong ' + i); await guess.press('Enter'); if (!i) await until('it says the password is wrong', async () => /Wrong password/.test(await notice()), true); await sleep(650); }
  await until('after five wrong guesses it has to wait', async () => /Wait 0:[0-3]\d/.test(await notice()), true);
  await press(ph, 'Home').catch(() => undefined); await swipe(ph, 40, 0); await until('the first phone is not bothered', () => vela('focused'), 'tv');

  // ---- bad days --------------------------------------------------------------------
  await stop(); await until('phone says so when the server is gone', () => word(ph), 'No connection to the TV', 8000);
  await start(); await until('and comes back signed in', () => word(ph), 'Live TV', 15000); ok('still signed in', await screen(ph), 'pad');
  await swipe(ph, 40, 0); await until('and working', () => vela('focused'), 'hdmi1', 8000);
  await vela('open', 'settings'); await sleep(900); await keys('Enter'); await sleep(400); await keys('ArrowDown ArrowDown Enter'); await until('Reset asks first', async () => /Sign every phone out/.test(await text()), true); ok('nothing yet', await screen(ph), 'pad');
  await keys('Enter'); await until('then the phone is out', () => screen(ph), 'lock'); await until('and the TV shows a new code', async () => { const m = /\b(\d{3})\s?(\d{3})\b/.exec((await text()).replace(/\d+\.\d+\.\d+\.\d+(:\d+)?/g, '')); return !!m && m[1] + m[2] !== code; }, true);
  await stop(); await start(); ok('a restart does not undo it', (await (await fetch(BASE + '/api/session')).json()).needsSetup, true);
  ok('no errors on any page', errs, []); ok('nothing secret in the log', /quiet harbour|\b\d{6}\b/.test(server.log()), false);
  console.log(bad ? bad + ' of ' + count + ' FAILED' : 'end to end: all ' + count + ' checks passed'); await b.close(); await stop(); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
})().catch(async (e) => { console.error('ERR', e.message.split('\n').slice(0, 3).join(' | ')); if (server) server.kill(); process.exit(1); });
