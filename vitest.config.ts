import { defaultExclude, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts'],
    // `*.live.test.ts` talks to a real provider and costs real money. Nothing
    // about the default run should depend on a key being present, so they are
    // excluded here rather than gated at runtime. `pnpm test:live` runs them.
    exclude: [...defaultExclude, '**/*.live.test.ts'],
    passWithNoTests: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/index.ts'],
    },
  },
})
