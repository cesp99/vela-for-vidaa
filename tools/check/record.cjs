// The TV and the phone side by side, at an exact 60 fps on a virtual clock.
// One process per worker:  node tools/check/record.cjs <built pages> <worker> <workers> <outDir>
// then: ffmpeg -framerate 60 -i <outDir>/%05d.jpg -c:v libx264 -crf 17 -pix_fmt yuv420p out.mp4
const { firefox } = require('playwright-core');
const http = require('http'); const fs = require('fs'); const path = require('path');
const [, , WEB, W, N, OUT] = process.argv;
// What the finger does: swipes in the phone's own pixels, everything else by the
// name of what it touches, so a layout change cannot make it miss.
const line = (t0, t1, x0, y0, x1, y1) => ({ t0, t1, x0, y0, x1, y1 });
const on = (t0, name, more) => ({ t0, t1: t0 + 100, on: name, ...more });
const TOUCH = [
  line(900, 1130, 150, 520, 262, 512), // swipe right: HDMI 2
  line(2300, 2480, 205, 470, 210, 556), // down: Music
  line(3500, 3600, 262, 540, 150, 536), // quickly left: YouTube
  line(5000, 5080, 196, 560, 196, 560), // tap: opens it
  on(7000, 'Back'),
  on(8500, 'Tiles'),
  on(9500, 'Music', { t1: 11300, to: 'Live TV', hold: 480 }), // hold it, then drag it to the front
  on(12700, 'Search'),
  on(14300, 'a'), on(14560, 'i'), on(14860, 'r'),
  line(16300, 16380, 200, 420, 200, 420), // tap on the water: opens the best match
  on(18200, 'Home')
];
const END = 19800;
const WARM = 60; // frames each worker draws before its own part, so that fades already under way are right
const STAGE = `<!doctype html><meta charset=utf-8><style>*{box-sizing:border-box}body{margin:0;width:1920px;height:1080px;background:#1d1f22;overflow:hidden}
iframe{border:0;position:absolute;left:0;top:0;transform-origin:0 0}.tv,.ph{position:absolute;overflow:hidden;background:#000}
.tv{left:56px;top:158px;width:1358px;height:764px;border-radius:6px;box-shadow:0 0 0 7px #0a0a0b}.tv iframe{width:1920px;height:1080px;transform:scale(.70729)}
.ph{left:1470px;top:84px;width:394px;height:912px;border-radius:56px;box-shadow:0 0 0 9px #0a0a0b}.ph iframe{width:390px;height:903px;transform:scale(1.0102)}
#f{position:absolute;width:52px;height:52px;margin:-26px;border-radius:50%;background:rgba(255,255,255,.34);box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.55);opacity:0}</style>
<div class=tv><iframe name=tv src="/index.html"></iframe></div><div class=ph><iframe name=ph src="/remote.html"></iframe></div><div id=f></div>`;
const init = () => {
  let t = 0; const R = Date; const epoch = new R(2026, 11, 26, 21, 30, 0).getTime();
  window.Date = class extends R { constructor(...a) { a.length ? super(...a) : super(epoch + t); } static now() { return epoch + t; } };
  performance.now = () => t; window.__now = () => t; let raf = new Map(), tm = new Map(), id = 1;
  window.requestAnimationFrame = (cb) => (raf.set(++id, cb), id); window.cancelAnimationFrame = (i) => raf.delete(i);
  window.setTimeout = (cb, ms = 0, ...a) => (tm.set(++id, { at: t + Math.max(0, +ms || 0), cb, a }), id); window.clearTimeout = (i) => tm.delete(i); window.setInterval = () => 0;
  window.__step = (dt) => { t += dt; for (const [i, x] of [...tm].sort((a, b) => a[1].at - b[1].at)) if (x.at <= t && tm.delete(i)) x.cb(...x.a); const c = [...raf.values()]; raf.clear(); for (const f of c) f(t);
    for (const an of document.getAnimations()) { an.pause(); const e = an.effect.getComputedTiming().endTime; const n = (an.currentTime || 0) + dt; n >= e ? an.finish() : (an.currentTime = n); } };
  if (window === top) return;
  // The server, reduced to a wire between the two frames.
  const me = window.name; const hub = (top.__hub = top.__hub || { state: null }); const real = window.fetch;
  window.fetch = (u, o) => (/api\/session/.test(u) ? Promise.resolve(new Response(JSON.stringify({ signedIn: true, needsSetup: false, name: 'Living room' }))) : me === 'tv' ? Promise.resolve(new Response('', { headers: { vela: '1' } })) : real(u, o));
  const caps = { volume: true, power: true, source: false, app: false };
  window.WebSocket = class { constructor() { this.readyState = 0; hub[me] = this; Promise.resolve().then(() => { this.readyState = 1; this.onopen && this.onopen({}); if (me === 'ph') { this.get({ t: 'hello', name: 'Living room', caps, tv: true }); if (hub.state) this.get(hub.state); } else this.get({ t: 'pair', url: 'http://192.168.1.20:8352', code: null, phones: [{ id: 'a', name: 'iPhone', online: true, seen: 0 }], caps }); }); }
    get(m) { this.onmessage && this.onmessage({ data: JSON.stringify(m) }); } send(s) { const m = JSON.parse(s); if (me === 'tv') { if (m.t === 'state') { hub.state = m; hub.ph && hub.ph.get(m); } } else hub.tv && hub.tv.get(m); } close() {} addEventListener(k, f) { this['on' + k] = f; } };
  window.WebSocket.OPEN = 1;
};
(async () => {
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2' };
  const srv = http.createServer((q, s) => { const p = new URL(q.url, 'http://x').pathname; if (p === '/') { s.writeHead(200, { 'content-type': 'text/html' }); return s.end(STAGE); } fs.readFile(path.join(WEB, p), (e, b) => { s.writeHead(e ? 404 : 200, { 'content-type': TYPES[path.extname(p)] || 'application/json' }); s.end(e ? '' : b); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); fs.mkdirSync(OUT, { recursive: true });
  const b = await firefox.launch({ executablePath: process.env.FIREFOX || undefined, headless: true });
  const page = await (await b.newContext({ viewport: { width: 1920, height: 1080 }, hasTouch: true })).newPage(); page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.addInitScript(init); await page.goto('http://127.0.0.1:' + srv.address().port + '/', { waitUntil: 'load' }); await new Promise((r) => setTimeout(r, 1200));
  await page.evaluate((T) => {
    let now = 0; let on = null; const f = document.getElementById('f'); const dt = 1000 / 60; const ph = () => window.frames.ph;
    // Touches carry the film's clock, or a calm swipe recorded quickly turns into a flick.
    const fire = (type, x, y) => { const w = ph(); const el = on.el; const e = new w.PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 3, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1 }); Object.defineProperty(e, 'timeStamp', { value: w.__now() }); el.dispatchEvent(e); };
    const spot = (name) => {
      const d = ph().document; const seen = (b) => b.getClientRects().length && ph().getComputedStyle(b).visibility === 'visible' && b.getBoundingClientRect().width > 12;
      const b = [...d.querySelectorAll('[aria-label], button')].find((b) => (b.getAttribute('aria-label') || b.textContent.trim()) === name && seen(b));
      if (!b) throw new Error('nothing on the phone is called ' + name); const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2];
    };
    window.__frame = () => {
      now += dt; const s = T.find((s) => now >= s.t0 && now <= s.t1);
      if (s && s.on && s.x0 == null) { [s.x0, s.y0] = spot(s.on); [s.x1, s.y1] = s.to ? spot(s.to) : [s.x0, s.y0]; }
      const at = (s) => { const h = s.hold || 0; let p = Math.min(1, Math.max(0, (now - s.t0 - h) / Math.max(1, s.t1 - s.t0 - h - (h ? 260 : 0)))); if (h) p = p * p * (3 - 2 * p); return [s.x0 + (s.x1 - s.x0) * p, s.y0 + (s.y1 - s.y0) * p]; };
      if (s && !on) { const [x, y] = at(s); on = { s, el: ph().document.elementFromPoint(x, y) }; on.el.setPointerCapture = () => undefined; fire('pointerdown', x, y); }
      else if (s && on) { const [x, y] = at(s); fire('pointermove', x, y); }
      else if (on) { fire('pointerup', on.s.x1, on.s.y1); on.el.dispatchEvent(new (ph().MouseEvent)('click', { bubbles: true, cancelable: true, detail: 1 })); on = null; }
      if (s) { const [x, y] = at(s); f.style.left = 1470 + x * 1.0102 + 'px'; f.style.top = 84 + y * 1.0102 + 'px'; } const o = +f.style.opacity || 0; f.style.opacity = Math.max(0, Math.min(1, o + (s ? 0.2 : -0.09)));
      window.frames.ph.__step(dt); window.frames.tv.__step(dt);
    };
    for (let i = 0; i < 70; i++) { window.frames.tv.__step(dt); window.frames.ph.__step(dt); }
  }, TOUCH);
  await new Promise((r) => setTimeout(r, 300)); await page.evaluate(() => { for (let i = 0; i < 50; i++) { window.frames.tv.__step(16.67); window.frames.ph.__step(16.67); } });
  const total = Math.round(END / (1000 / 60)); const from = Math.floor((total * W) / N); const to = Math.floor((total * (+W + 1)) / N);
  for (let f = 0; f < to; f++) { await page.evaluate(() => window.__frame()); const shot = { type: 'jpeg', quality: 95 }; if (f >= from) await page.screenshot({ path: OUT + '/' + String(f).padStart(5, '0') + '.jpg', ...shot }); else if (f >= from - WARM) await page.screenshot(shot); }
  if (W === '0') console.log('frames', total); await b.close(); srv.close();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
