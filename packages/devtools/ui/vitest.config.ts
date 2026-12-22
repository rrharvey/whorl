import { defineConfig } from 'vitest/config'
import solid from 'vite-plugin-solid'

// Separate from vite.config.ts so the dev server's proxy and prebundle
// settings stay out of the test run. `vite-plugin-solid` has to be in *this*
// config, not merely installed: it only rewrites Solid's export conditions
// when it is loaded by the config running the tests, and without that a
// component renders against Solid's server build and never mounts.

// Not part of tsconfig.json's `include` — Vite's esbuild loader runs this
// file directly, no `tsc` needed, so it stays outside the package's
// browser-only `types: []` config.

export default defineConfig({
  plugins: [solid()],
  test: {
    name: 'devtools-ui',
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    // Vitest empties every CSS import unless told not to, and the color tests read style.css.
    css: true,
  },
})
