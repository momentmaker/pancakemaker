import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import path from 'path'
import fs from 'fs'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      devOptions: { enabled: false },
      manifest: {
        name: 'pancakemaker',
        short_name: 'pancakemaker',
        description:
          'Stack your expenses. Keep your data. Open-source, offline-first expense tracking.',
        theme_color: '#0a0a0f',
        background_color: '#0a0a0f',
        display: 'standalone',
        start_url: '/',
        icons: [
          {
            src: '/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: '/icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
          },
        ],
        shortcuts: [
          {
            name: 'Log expense',
            short_name: 'Log',
            url: '/?capture=1',
            icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,svg,woff2,wasm}'],
        // What a few PDFs need is kept once it was used, because all of it is over 1 MB.
        runtimeCaching: [
          {
            urlPattern: /\/assets\/[^/]+\.(?:bcmap|pfb)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'pdf-data',
              plugins: [
                {
                  // The site answers with its start page when a file is gone.
                  cacheWillUpdate: async ({ response }) =>
                    response.ok && !response.headers.get('Content-Type')?.includes('text/html')
                      ? response
                      : null,
                },
              ],
            },
          },
        ],
        navigateFallbackDenylist: [
          /\.wasm$/,
          /^\/auth\/verify/,
          /^\/(?:llms\.txt|ai-guide\.md|leaving-wave\.md)(?:\?|$)/,
        ],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
      },
    }),
  ],
  define: {
    __APP_VERSION__: JSON.stringify(
      JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf-8')).version,
    ),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  optimizeDeps: {
    exclude: ['wa-sqlite'],
  },
})
