// Everything, in parallel: `npm run check`. Builds into a scratch folder, so
// dist/ and whatever is being served from it are left alone.
import { spawn, execFileSync } from 'node:child_process'; import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const root = path.resolve(import.meta.dirname, '../..'); const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vela-check-')); const web = tmp + '/web';
const TYPE = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
execFileSync('npx', ['tsc', '--noEmit'], { cwd: root, stdio: 'inherit' }); execFileSync('npx', ['vite', 'build', '--outDir', web, '--emptyOutDir', '--logLevel', 'warn'], { cwd: root, stdio: 'inherit' });
execFileSync('go', ['build', '-o', tmp + '/vela', '.'], { cwd: root + '/server', stdio: 'inherit' });
const files = http.createServer((q, s) => { const p = path.join(web, decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/$/, '/index.html')); fs.readFile(p, (e, b) => { s.writeHead(e ? 404 : 200, { 'content-type': TYPE[path.extname(p)] || 'application/octet-stream', 'content-length': e ? 0 : b.length }); s.end(e ? '' : b); }); });
await new Promise((r) => files.listen(0, '127.0.0.1', r)); const BASE = `http://127.0.0.1:${files.address().port}/`;
const run = (name, cmd, args, env = {}, cwd = root) => new Promise((done) => { const t = Date.now(); let out = ''; const c = spawn(cmd, args, { cwd, env: { ...process.env, BASE, ...env } }); c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d)); c.on('close', (code) => { console.log(`${code ? 'FAILED' : 'ok    '} ${name.padEnd(14)} ${((Date.now() - t) / 1000).toFixed(0)}s${code ? '\n' + out.split('\n').filter((l) => !/^ok /.test(l)).slice(-25).join('\n') : ''}`); done(code); }); });
const js = (f, ...a) => ['tools/check/' + f, ...a];
// Each of these is a browser. Six at a time, the longest first: with more, they
// slow each other down and nothing moves as it would.
const browsers = [
  ...[0, 1, 2, 3].map((i) => () => run('pages ' + (i + 1) + '/4', 'node', js('pages.cjs'), { SHARD: i + '/4' })),
  ...[0, 1, 2, 3].map((i) => () => run('phone ' + (i + 1) + '/4', 'node', js('phone.cjs'), { SHARD: i + '/4' })),
  () => run('end to end', 'node', js('e2e.cjs', tmp + '/vela', web)), () => run('home', 'node', js('nav.cjs'))
];
const codes = [];
await Promise.all([
  ...[0, 1, 2, 3, 4, 5].map(async () => { while (browsers.length) codes.push(await browsers.shift()()); }),
  run('server', 'go', ['test', '-count=1', './...'], {}, root + '/server').then((c) => codes.push(c))
]);
files.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(codes.some(Boolean) ? 1 : 0);
