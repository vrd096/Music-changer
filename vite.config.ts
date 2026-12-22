import { defineConfig, transformWithEsbuild } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { resolve } from 'path';

const src = (p: string) => resolve(__dirname, 'src', p);
const isDev = process.env.NODE_ENV === 'development';

export default defineConfig({
  root: 'src',
  plugins: [
    react(),
    tailwindcss(),
    viteStaticCopy({
      targets: [
        { src: 'manifest.json', dest: '.' },
        { src: '_locales', dest: '.' },
        { src: '_locales/no/messages.json', dest: '_locales/nb' },
        { src: 'assets/icons', dest: 'assets' },
        ...(isDev ? [{ src: 'assets/debug/audio-worklet-test.js', dest: 'assets/debug' }] : []),
        {
          src: 'worklets/*.js',
          dest: '.',
          transform: async (content, filename) => {
            if (isDev) return content;
            const result = await transformWithEsbuild(content, filename, {
              loader: 'js',
              minify: true,
              sourcemap: false,
              legalComments: 'inline',
            });
            return result.code;
          },
        },
        { src: 'rules.json', dest: '.' },
        { src: 'rb.wasm', dest: '.' },
      ],
    }),
  ],
  resolve: {
    alias: {
      '@': src(''),
      '@shared': src('shared'),
      '@background': src('background'),
      '@content': src('content'),
      '@popup': src('popup'),
      '@sidepanel': src('sidepanel'),
    },
  },
  build: {
    sourcemap: false,
    minify: isDev ? false : 'esbuild',
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        'service-worker': src('background/service-worker.ts'),
        'popup/index': src('popup/index.html'),
        'sidepanel/index': src('sidepanel/index.html'),
        'tabcapture/tabcapture': src('tabcapture/tabcapture.html'),
        'offscreen/offscreen': src('offscreen/offscreen.html'),
        ...(isDev ? { 'assets/debug/debug': src('assets/debug/debug.html') } : {}),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: '[name].[hash].js',
        assetFileNames: '[name].[ext]',
      },
    },
  },
});
