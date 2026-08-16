import { defineConfig } from 'vite'

// Not part of tsconfig.json's `include` — Vite's esbuild loader runs this
// file directly, no `tsc` needed, so it stays outside the package's
// browser-only `types: []` config.

// Matches `serve.ts`'s default port, so `pnpm dev` proxies to a locally
// running `whorl-serve` without extra configuration.
const DEVTOOLS_SERVER = 'http://127.0.0.1:4319'

export default defineConfig({
  server: {
    proxy: {
      '/tenants': DEVTOOLS_SERVER,
      '/conversations': DEVTOOLS_SERVER,
      '/runs': DEVTOOLS_SERVER,
      '/health': DEVTOOLS_SERVER,
      '/replay': DEVTOOLS_SERVER,
      '/compare': DEVTOOLS_SERVER,
    },
  },
})
