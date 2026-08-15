# Whorl Agent Framework

## Commands

```sh
pnpm check          # lint + build + typecheck + type-aware lint + test — run before calling work done
pnpm build          # tsc --build across the workspace (solution-style project references)
pnpm typecheck      # per-package `tsc --project tsconfig.test.json` (sources *and* tests)
pnpm lint           # oxlint + oxfmt --check
pnpm lint:types     # type-aware oxlint rules (slower, separate from `lint`)
pnpm format         # oxlint --fix && oxfmt — never hand-format
pnpm test           # vitest run
pnpm clean          # tsc --build --clean plus dist/tsbuildinfo/coverage removal
```

A hook auto-formats every file after Write/Edit/NotebookEdit. Don't run
`pnpm format` by hand after an edit — the hook already did it. Still run `pnpm check` yourself before calling a task done.

Single test file or case:

```sh
pnpm vitest run packages/<name>/src/foo.test.ts
pnpm vitest run -t 'gapless prefix'
```

Node 24+, pnpm 11 (`packageManager` is pinned). The dev container has both.

## Repo conventions

- **TypeScript**: strict, ESM-only, NodeNext, `verbatimModuleSyntax` + `erasableSyntaxOnly` +
  `isolatedModules`. So: `import type` for type-only imports, `.js` extensions on relative
  imports, no enums/parameter properties/namespaces. Also on: `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noUnusedLocals/Parameters`.
- **Tests** are `*.test.ts` beside the source. `tsconfig.json` excludes them from `dist`;
  `tsconfig.test.json` is what type-checks them. Vitest only collects
  `packages/*/src/**/*.test.ts`. Helpers shared between test files go in `*.test-support.ts`,
  which the package's `tsconfig.json` must also exclude — vitest does not collect it, and the
  name keeps it out of `dist` alongside the tests.
- **Adding a package** (see README for the exact file contents): `packages/<name>/` with
  `package.json` (`@rharvey/whorl-<name>`), `tsconfig.json`, `tsconfig.test.json`, `src/index.ts`.
  Then add a `references` entry in the root `tsconfig.json` or `tsc --build` will not see it.
  Depend on siblings with `workspace:^`; take shared tool versions from the `catalog:` in
  `pnpm-workspace.yaml`, never a literal range.

## Writing style

Use simple language. No jargon.

Code comments must stand alone. Explain the fact in plain terms right there —
don't make the reader go read a design doc, a taxonomy, or another file to
understand what the comment means. If a term needs a doc to make sense,
either explain it inline or don't use it.

Keep explainations about what you did to three sentences. If there's more to say ask for permission.
