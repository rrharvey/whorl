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

Node 24+, pnpm 11 (`packageManager` is pinned). The dev container has both.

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

Applies to docs, code comments, commit messages, and chat replies, including explanations of
code you just wrote.

**One idea per sentence.** This rule fixes most of the others. A sentence with a colon or a
dash in the middle and full clauses on both sides is two sentences. Split it.

**Commas do not join clauses.** Three full clauses on commas is three sentences, even under
25 words. Split them.

**Countable limits.** Under 25 words per sentence. Under four sentences per paragraph. At
most one dash per paragraph, and prefer none.

**The point comes first.** State the conclusion, then the reason. Never the other way round.

**Write it as you would say it.** Read each sentence aloud. Nobody says "the fork is a fact
the tree's shape shows anyway" at a whiteboard. Nobody opens with "two details worth naming".

**One relative clause per sentence.** "The fields the tree's shape depends on" stacks three
nouns before the verb lands. Name the fields, or add the missing "that".

**Verbs, not noun phrases.** "Branding turns a transposed field into a compile error" makes
a noun do a verb's job. "Branding makes a swapped pair a compile error" does not.

**Explain jargon on first use**, or pick a plainer word. "An oracle", "a materialized
reference", "redundant by construction" each need a sentence of explanation or a rewrite.

**Cut on sight:** robust, seamless, comprehensive, leverage, utilize, facilitate, holistic,
ensure that, it is worth noting that, importantly, simply, just, quietly, worth naming, as
such, the whole point, is a fact, rather than being. Say use, add, fix.

**Comments say _why_.** The code already says what.

**Name the thing.** The file, the function, the flag. Not "the relevant module".

### Reread before you finish

Not optional. First drafts do not come out obeying these rules, so the rules only take
effect on the second pass. Check each sentence: under 25 words, one main clause, one
relative clause, point first. Then read the paragraph aloud.

Before:

> Two details worth naming. `readMessageNode` checks only the fields the tree's shape
> depends on and hands the payload through by reference, like `parseEnvelope` does, so a
> field a newer producer added survives into the tree. And a `branch.created` whose reason
> this build does not recognize keeps its fork point rather than being dropped — must-ignore
> is written about unknown types and fields, an unknown value in a known field is neither,
> and the fork is a fact the tree's shape shows anyway.

Every sentence there is grammatical. Each one also carries three claims wired together with
commas. The reader has to hold all three to reach the end.

After:

> `readMessageNode` checks four fields: `nodeId`, `parentNodeId`, `role`, and `parts`. It
> returns the payload by reference, so fields it never reads still reach the tree.
>
> `applyBranchCreated` keeps a `reason` it does not recognize. Must-ignore covers unknown
> types and unknown fields, not unknown values in known fields. So `BranchPoint.reason` is
> typed `string`, and `BranchReason` lists only what this build writes.
