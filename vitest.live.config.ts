import { existsSync } from 'node:fs'
import { defineConfig } from 'vitest/config'

/**
 * The live tests: real requests, to a real provider, costing real money.
 *
 * They are a separate config rather than a flag inside the default one, so
 * `pnpm test` cannot reach them by accident. Only this file reads `.env`, which
 * means the default run never even sees a key.
 *
 * Missing `.env` is fine. The tests still skip without a key, so `pnpm test:live`
 * on a machine without one is a no-op rather than a failure.
 */
if (existsSync('.env')) process.loadEnvFile('.env')

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.live.test.ts'],
    passWithNoTests: true,
    // A real turn, over a network, on a model that may be thinking.
    testTimeout: 120_000,
  },
})
