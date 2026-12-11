import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// The browser part of the admin portal (RFC 0051, RFC 0054). The server part serves the
// output, so each file is local: the fonts and the icons too.
export default defineConfig({
  root: import.meta.dirname,
  base: '/',
  plugins: [svelte()],
  build: {
    outDir: resolve(import.meta.dirname, '../../../build/portal/web'),
    emptyOutDir: true,
    // The icon font is about 5 MB. It is in assets/ with a hash, so a browser loads it once.
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1500,
  },
});
