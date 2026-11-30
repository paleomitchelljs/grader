/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';

const gitSha = (() => {
  try { return execSync('git rev-parse --short HEAD').toString().trim(); }
  catch { return 'unknown'; }
})();
const buildTime = new Date().toISOString();

export default defineConfig({
  base: '/grader/',
  define: {
    __GRADER_VERSION__: JSON.stringify(`${gitSha} ${buildTime}`),
  },
  build: {
    outDir: '../docs',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          opencv: ['@techstark/opencv-js'],
          pdfjs: ['pdfjs-dist'],
          pdflib: ['pdf-lib'],
        },
      },
    },
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['@techstark/opencv-js'],
  },
  test: {
    environment: 'node',
    setupFiles: ['test/setup.ts'],
    // OpenCV.js is an Emscripten module whose export is a self-resolving
    // thenable; awaiting it through vitest's module interop loops forever in
    // thenable assimilation and hangs the worker (starving even setTimeout).
    // Load it through a require() shim that strips `then` instead.
    alias: [
      { find: '@techstark/opencv-js', replacement: new URL('./test/opencv-node-shim.ts', import.meta.url).pathname },
    ],
    // OpenCV.js WASM init + full-page contour passes are slow; whole-sheet
    // tests routinely take a few seconds each.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
