import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      'cloudflare:workers': fileURLToPath(
        new URL('./src/test-cloudflare-workers.ts', import.meta.url),
      ),
    },
  },
  test: {
    globals: true,
    // Some tests fill a ledger up to its limits, which takes seconds on a busy machine.
    testTimeout: 30_000,
    server: { deps: { inline: ['@cloudflare/workers-oauth-provider'] } },
  },
})
