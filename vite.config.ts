import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';
import { MENU_CREDITS_THEME, MENU_THEME } from './src/audio/audioConfig.ts';

const THEME_COLOR = '#1b252b';
const BACKGROUND_COLOR = '#0e1316';

export default defineConfig({
  build: {
    // Babylon.js core is large even when tree-shaken; it lives in its own long-cached chunk.
    chunkSizeWarningLimit: 1600,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'babylon', test: /node_modules[\\/]@babylonjs[\\/]/ }],
        },
      },
    },
  },
  plugins: [
    VitePWA({
      // Controlled updates: a new service worker waits until the player accepts the reload.
      registerType: 'prompt',
      // Registration is done manually from src/main.ts (production only).
      injectRegister: false,
      includeAssets: ['favicon.svg', 'icons/apple-touch-icon-180.png'],
      manifest: {
        id: '/',
        name: 'GREY WOLVES',
        short_name: 'Grey Wolves',
        description: 'A lightweight WWII naval simulator. Training prototype.',
        lang: 'en',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        display_override: ['fullscreen', 'standalone'],
        orientation: 'any',
        theme_color: THEME_COLOR,
        background_color: BACKGROUND_COLOR,
        categories: ['games', 'simulation'],
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // Versioned precache: every file gets a content revision; outdated caches are purged.
        globPatterns: [
          '**/*.{js,css,html,svg,png,webmanifest}',
          'assets/audio/sfx/**/*.mp3',
          // Menu music only: the ~75 MB patrol soundtrack streams and is optional offline.
          ...[MENU_THEME.file, MENU_CREDITS_THEME.file].map((file) => `assets/audio/${file}`),
          'AUDIO_CREDITS.md',
        ],
        // Vite hashes bundle names. Public MP3 names stay stable and need content revisions.
        dontCacheBustURLsMatching: /^assets\/(?!audio\/)/,
        cleanupOutdatedCaches: true,
        navigateFallback: 'index.html',
        // The Babylon chunk exceeds Workbox's 2 MiB default.
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
      },
      devOptions: { enabled: false },
    }),
  ],
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['tests/helpers/englishLocale.ts'],
    restoreMocks: true,
    // Heavy NullEngine integration tests take 3–5 s under a full parallel run (see DECISIONS).
    maxWorkers: 8,
    testTimeout: 15_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/main.ts', 'src/**/*.d.ts'],
      reporter: ['text', 'html'],
    },
  },
});
