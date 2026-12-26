// usage: node shot.cjs <url> <out.png> [w] [h] [waitMs] [keys,comma,separated]
const { firefox } = require('playwright-core');
(async () => {
  const [,, url, out, w='1920', h='1080', wait='900', keys=''] = process.argv;
  const b = await firefox.launch({ executablePath: process.env.FIREFOX || undefined, headless: true });
  const ctx = await b.newContext({ viewport:{width:+w,height:+h}, deviceScaleFactor:1 });
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type()==='error'||m.type()==='warning') console.log('[console]', m.type(), m.text().slice(0,300)); });
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  await page.goto(url, { waitUntil:'load' });
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(+wait);
  for (const k of keys.split(',').filter(Boolean)) { await page.keyboard.press(k); await page.waitForTimeout(420); }
  if (keys) await page.waitForTimeout(700);
  await page.screenshot({ path: out });
  await b.close();
})().catch(e=>{ console.error('ERR', e.message); process.exit(1); });
