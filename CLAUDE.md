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

Single test file or case:

```sh
pnpm vitest run packages/<name>/src/foo.test.ts
pnpm vitest run -t 'gapless prefix'
```

Node 22.12+, pnpm 11 (`packageManager` is pinned). The dev container has both.

## Repo conventions

- **TypeScript**: strict, ESM-only, NodeNext, `verbatimModuleSyntax` + `erasableSyntaxOnly` +
  `isolatedModules`. So: `import type` for type-only imports, `.js` extensions on relative
  imports, no enums/parameter properties/namespaces. Also on: `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noUnusedLocals/Parameters`.
- **Tests** are `*.test.ts` beside the source. `tsconfig.json` excludes them from `dist`;
  `tsconfig.test.json` is what type-checks them. Vitest only collects
  `packages/*/src/**/*.test.ts`.
- **Adding a package** (see README for the exact file contents): `packages/<name>/` with
  `package.json` (`@rharvey/whorl-<name>`), `tsconfig.json`, `tsconfig.test.json`, `src/index.ts`.
  Then add a `references` entry in the root `tsconfig.json` or `tsc --build` will not see it.
  Depend on siblings with `workspace:^`; take shared tool versions from the `catalog:` in
  `pnpm-workspace.yaml`, never a literal range.

## Writing style

Applies to docs, code comments, commit messages, and chat replies.

- Plain language over academic language. Short words, short sentences, active voice.
- Say the thing directly. No throat-clearing ("It is worth noting that…"), no hedging
  where you actually know the answer.
- Skip the filler adjectives — "robust", "seamless", "comprehensive", "leverage",
  "utilize", "facilitate". Use "use", "add", "fix".
- Explain jargon the first time it shows up, or pick a simpler word instead.
- Comments say *why*, not *what* — the code already says what.
- Concrete beats abstract: name the file, the function, the flag.

