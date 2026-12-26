import { defineConfig } from 'vite';

// Two pages: index.html runs on the TV (its engine is roughly Chromium 87/88),
// remote.html runs on the phone. `base` is relative so both load from any path.
export default defineConfig({
  base: './',
  build: {
    target: 'chrome87',
    cssTarget: 'chrome87',
    assetsInlineLimit: 8192,
    rollupOptions: { input: { index: 'index.html', remote: 'remote.html' } }
  },
  server: { host: true }
});
