import { defaultExclude, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // `*.live.test.ts` talks to a real provider and costs real money. Nothing
    // about the default run should depend on a key being present, so they are
    // excluded here rather than gated at runtime. `pnpm test:live` runs them.
    exclude: [...defaultExclude, '**/*.live.test.ts'],
    passWithNoTests: true,
    // Two projects because the devtools UI needs a browser: its component tests
    // render Solid into a DOM, which every other package neither has nor
    // wants. Splitting them keeps the rest of the workspace on plain Node.
    projects: [
      {
        test: {
          name: 'node',
          include: ['packages/*/src/**/*.test.ts', 'examples/*/src/**/*.test.ts'],
          exclude: [...defaultExclude, '**/*.live.test.ts', 'packages/devtools/ui/**'],
        },
      },
      'packages/devtools/ui/vitest.config.ts',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['packages/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.ts', '**/*.test.tsx', '**/index.ts'],
    },
  },
})
