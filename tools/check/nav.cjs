// Drives the home with real key presses and checks where focus lands.
// node tools/check/nav.cjs            (needs a build served on BASE)
const { firefox } = require('playwright-core');
const BASE = process.env.BASE || 'http://localhost:4173/';
const FF = process.env.FIREFOX || undefined;
let bad = 0;
const ok = (n, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log('  FAIL', n, '| got', JSON.stringify(got), '| want', JSON.stringify(want)); } };
(async () => {
  const b = await firefox.launch({ executablePath: FF, headless: true });
  const page = await (await b.newContext({ viewport: { width: 1920, height: 1080 } })).newPage(); const errs = [];
  page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await page.goto(BASE, { waitUntil: 'load' }); await page.waitForTimeout(700);
  const K = { L: 'ArrowLeft', R: 'ArrowRight', U: 'ArrowUp', D: 'ArrowDown', E: 'Enter', B: 'Backspace' };
  const go = async (s, ms = 600) => { for (const c of s) await page.keyboard.press(K[c]); await page.waitForTimeout(ms); };
  const v = (f, ...a) => page.evaluate(([f, a]) => window.vela[f](...a), [f, a]);
  // the tile that LOOKS focused, so state and pixels are checked against each other
  const lit = () => page.evaluate(() => { const o = [...document.querySelectorAll('.sl-lit')]; const m = o.reduce((a, e) => (+e.style.opacity || 0) > (+a.style.opacity || 0) ? e : a, o[0]); return m.textContent.trim() || 'YouTube'; });
  const overlay = () => page.evaluate(() => getComputedStyle(document.getElementById('overlay')).display === 'block');
  const at = async () => [await v('focused'), await lit()];
  ok('starts on Live TV', await at(), ['tv', 'Live TV']);
  await go('L'); ok('left edge', await at(), ['tv', 'Live TV']); await go('RR'); ok('right twice', await at(), ['hdmi2', 'HDMI 2']);
  await go('D'); ok('down keeps the column', await at(), ['music', 'Music']); await go('DRRRR'); ok('bottom right corner', await at(), ['settings', 'Settings']);
  await go('E'); ok('Settings opens', await overlay(), true); await go('B', 800); ok('Back closes it', await overlay(), false); ok('focus kept', await at(), ['settings', 'Settings']);
  await go('ULLL'); await go('E', 900); ok('OK launches', await v('playing'), 'hdmi1'); await go('RRD'); ok('arrows ignored while playing', await v('focused'), 'hdmi1');
  await v('open', 'youtube'); await page.waitForTimeout(700); ok('switch while playing', [await v('playing'), await v('focused')], ['youtube', 'youtube']);
  ok('name on stage follows', await page.evaluate(() => (document.querySelector('.sl-rider') || {}).textContent), 'YouTube');
  await go('B', 1000); ok('Back returns', await v('playing'), null); ok('to the new tile', await at(), ['youtube', 'YouTube']);
  await v('setOrder', ['youtube', 'hdmi2', 'nonsense', 'hdmi2', 'tv']); await page.waitForTimeout(900);
  ok('order is repaired', await v('order'), ['youtube', 'hdmi2', 'tv', 'hdmi1', 'hdmi3', 'av', 'airplay', 'music', 'search', 'settings']);
  ok('focus follows its tile', await at(), ['youtube', 'YouTube']); await go('R'); ok('navigation uses the new order', await at(), ['hdmi2', 'HDMI 2']);
  const spots = await page.evaluate(() => [...document.querySelectorAll('.sl-tile')].map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y); })); ok('ten tiles, ten places', new Set(spots).size, 10);
  await v('rest', true); await page.waitForTimeout(2600); ok('tiles gone at rest', await page.evaluate(() => getComputedStyle(document.querySelector('.sl-deck')).visibility), 'hidden');
  await v('rest', false); await page.waitForTimeout(1200); ok('tiles back', await page.evaluate(() => getComputedStyle(document.querySelector('.sl-deck')).visibility), 'visible');
  await v('open', 'search'); await page.waitForTimeout(500); ok('open() reaches pages', await overlay(), true); await go('B', 700);
  for (let i = 0; i < 6; i++) await go('RDLUEBRRDDEBLLUU', 0); await go('BB', 1400); ok('settles after mashing', [await v('playing'), await overlay()], [null, false]);
  ok('no errors', errs, []); console.log(bad ? bad + ' FAILED' : 'home: all checks passed'); await b.close(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
