import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// What the built page may load: only its own files, the pictures and videos main serves (media:), and what main hands
// over as text (data: a voice sample, a thumbnail). Only in the build: the dev server needs inline scripts and a
// socket for its hot reload.
const contentPolicy = {
  name: 'content-policy',
  apply: 'build',
  transformIndexHtml: () => [{
    tag: 'meta',
    attrs: {
      'http-equiv': 'Content-Security-Policy',
      content: "default-src 'self'; img-src 'self' data: media:; media-src media: data:; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
    },
    injectTo: 'head-prepend',
  }],
};

export default defineConfig({
  plugins: [react(), contentPolicy],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      external: ['electron'],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  optimizeDeps: {
    exclude: ['@huggingface/transformers'],
  },
  server: {
    port: 5173,
  },
});
