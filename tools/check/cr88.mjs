// Drive a real Chromium 88 (the TV's engine generation) over CDP: screenshots plus
// main-thread cost per frame at a 6x CPU slowdown. Get the browser once from
// commondatastorage.googleapis.com/chromium-browser-snapshots/Linux_x64/827102/chrome-linux.zip
// CHROME88=<path to its chrome> node tools/check/cr88.mjs <look> 'RRDLU|E' <outPrefix> <debugPort>
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const [, , look, keys, out, port] = process.argv;
const CHROME = process.env.CHROME88;
if (!CHROME) { console.error('Set CHROME88 to a Chromium 88 binary, see the top of this file.'); process.exit(1); }
const BASE = process.env.BASE || 'http://localhost:4173/';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vela-cr88-')); process.on('exit', () => { c.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
const c = spawn(CHROME, ['--headless', '--no-sandbox', '--hide-scrollbars', '--remote-debugging-port=' + port, '--user-data-dir=' + dir, '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tabs; for (let i = 0; i < 40; i++) { try { tabs = await (await fetch('http://127.0.0.1:' + port + '/json')).json(); if (tabs.length) break; } catch {} await sleep(150); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const wait = new Map(); const errs = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { wait.get(d.id)(d.result ?? d.error); wait.delete(d.id); } else if (d.method === 'Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errs.push(JSON.stringify(d.params.args[0])); };
const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
await send('Page.enable'); await send('Runtime.enable'); await send('Performance.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE + '?t=21:30&look=' + look }); await sleep(1800);
const CODE = { L: 37, U: 38, R: 39, D: 40, E: 13, B: 8 };
const press = async (k) => { const v = CODE[k] ?? k.charCodeAt(0); for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: v, nativeVirtualKeyCode: v }); };
const metrics = async () => Object.fromEntries((await send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
await send('Emulation.setCPUThrottlingRate', { rate: 6 });
await send('Runtime.evaluate', { expression: 'window.__n=0;(function f(){window.__n++;requestAnimationFrame(f)})()' });
const a = await metrics(); for (const k of keys.split('')) { if (k === '|') break; await press(k); await sleep(240); } await sleep(500); const b = await metrics();
const n = (await send('Runtime.evaluate', { expression: 'window.__n' })).result.value;
await send('Emulation.setCPUThrottlingRate', { rate: 1 }); await sleep(700);
const shot = async (f) => fs.writeFileSync(f, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
await shot(out + '-a.png');
const rest = keys.split('|')[1] || ''; for (const k of rest.split('')) { await press(k); await sleep(130); } await shot(out + '-b.png'); await sleep(1500); await shot(out + '-c.png');
const ms = (k) => ((b[k] - a[k]) * 1000 / n).toFixed(2);
console.log(look.padEnd(9), 'frames', n, '| per frame at 6x slowdown: script', ms('ScriptDuration'), 'style', ms('RecalcStyleDuration'), 'layout', ms('LayoutDuration'), 'ms | heap', (b.JSHeapUsedSize / 1e6).toFixed(1), 'MB | errors', errs.length ? errs : 'none');
ws.close(); await new Promise((r) => { c.on('exit', r); c.kill(); });
