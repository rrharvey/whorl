# Whorl Agent Framework

## Commands

```sh
pnpm check          # lint + build + typecheck + type-aware lint + test — run before calling work done
pnpm build          # tsc --build across the workspace (solution-style project references)
pnpm typecheck      # per-package `tsc --project tsconfig.test.json` (sources *and* tests)
pnpm lint           # oxlint + oxfmt --check + package manifests + the docs check
pnpm docs:check     # links, names, ts examples, version text and history phrases in the docs
pnpm docs:generate  # rebuild the generated tables in event-types.md and client-protocol.md
pnpm docs:api       # rewrite docs/reference/api from the TSDoc comments
pnpm lint:types     # type-aware oxlint rules (slower, separate from `lint`)
pnpm format         # oxlint --fix && oxfmt — never hand-format
pnpm test           # vitest run
pnpm test:postgres  # the Postgres tests, in a throwaway Docker container (or WHORL_POSTGRES_URL if set) — skipped by `pnpm test`
pnpm clean          # tsc --build --clean plus dist/tsbuildinfo/coverage removal
pnpm packages:version 1.1.0  # set every package's version (releases are lockstep)
```

A hook auto-formats every file after Write/Edit/NotebookEdit. Don't run
`pnpm format` by hand after an edit — the hook already did it. Still run `pnpm check` yourself before calling a task done.

Single test file or case:

```sh
pnpm vitest run packages/<name>/src/foo.test.ts
pnpm vitest run -t 'gapless prefix'
```

Node 24+, pnpm 11 (`packageManager` is pinned). The dev container has both.

The "Pull request checks" workflow (`.github/workflows/pull-request-checks.yml`) runs
`pnpm check` and `pnpm test:postgres` on every PR. A merge to `main` starts no second
run. The Postgres job uses a service container and sets
`WHORL_POSTGRES_URL`, so the script starts no container of its own.

## Scope

Whorl is a standalone agent harness. Any host can build an agent on it, and
another-host is one host among them. Every change here has to make sense to a
host that has never heard of another-host.

- A change is named in whorl's own terms. A field is called `result` or
  `outcome`, never after one host's feature. Types, docs, comments, tests and
  commit messages carry no host's names, data or product rules.
- When a host needs something whorl lacks, whorl gains the general mechanism
  and the host supplies the specifics. Whorl hands a tool its run and tool
  call ids. The host decides what to record under them.
- A need that fits only one host stays in that host's code, and whorl stays as
  it is.
- Examples and tests use made-up hosts and tools, such as a weather tool or a
  notes app.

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
  `package.json` (`@rrharvey/whorl-<name>`), `tsconfig.json`, `tsconfig.test.json`, `src/index.ts`.
  Then add a `references` entry in the root `tsconfig.json` or `tsc --build` will not see it.
  Depend on siblings with `workspace:^`; take shared tool versions from the `catalog:` in
  `pnpm-workspace.yaml`, never a literal range. The `package.json` also carries the shared
  version, `files`, `repository` with its `directory`, `publishConfig.registry`
  (`https://npm.pkg.github.com`) and the `prepublishOnly` guard. `pnpm lint` names any
  that are missing.
- **Publishing** goes to GitHub Packages only, never the public npm registry. Every package
  under `packages/` is published, and `examples/*` and the root stay `"private": true`.
  Merging a version bump to `main` runs `.github/workflows/publish-packages.yml`, which publishes
  with `pnpm publish` so `workspace:^` and `catalog:` become real ranges, then pushes the
  `v<version>` tag. Never run `npm publish`, never publish by hand, and never push a
  release tag by hand. README's "Releasing" section has the steps.

## Writing style

These rules govern everything written for a reader: docs, READMEs, code comments,
and commit messages. `docs/user-guide.md` is the reference for the voice. Many
older pages in `docs/` were written before these rules, so don't copy their
style.

**Structure.**

- Every doc opens with a 200-250 word summary that carries the key points. It
  flows directly under the title with no heading of its own. Do not label it
  "TL;DR".
- Keep a doc well under 3,000 words. When one grows past that, split it into
  pages instead of compressing it.
- Put the why next to the what. Each rule sits beside its reason.
- Lead with the reader's goal. Say what a thing does for the reader and when to
  use it. Then say how it works.
- Use tables for lookups, never for explanations. A table cell holds a phrase.
  Anything that needs two sentences becomes a short heading with bullets under
  it.
- Docs describe what the code does today. The full reasons for a choice, the
  options that lost, and how the design got here go in a decision record in
  `docs/decisions/`, because a reader learning how Whorl works should not wade
  through its history. A doc keeps a one-sentence reason beside each rule and
  links the records behind it. Decision records are the one exception to the
  summary rule above. `docs/decisions/README.md` gives their format.
- Open questions, unbuilt features, to-dos, and known bugs go in GitHub issues,
  never in a doc, because a doc that tracks them goes stale. A doc may end with
  an "Open issues" section that links each issue with a few words and nothing
  more.
- An issue whose work changes what a doc says names that doc under
  **Docs to update**. The PR that settles the issue updates the doc and removes
  its line from "Open issues".
- `pnpm docs:check` fails on a broken link, a backticked name the source lacks, a
  `ts` example that does not compile, stale "Whorl x.y.z" text, and history phrases
  such as "used to". Setup an example needs but a reader does not goes in a
  `<!-- docs-check setup ... -->` comment right above it. Mark a deliberately
  incomplete example `ts partial`.
- The pages in `docs/reference/api/` and the tables between
  `<!-- generated: ... -->` and `<!-- end generated -->` are written from the
  code. Change the code or its TSDoc, then run `pnpm docs:api` or
  `pnpm docs:generate`. `pnpm check` fails when they are stale, and on an
  exported symbol with no TSDoc comment.
- A TSDoc comment says what the symbol does today. It never names a docs page,
  because the API pages are read without them, and never tells how the design
  got here.
- Reference an issue in a doc as a markdown link to its URL,
  `[#51](https://github.com/rrharvey/whorl/issues/51)`. A bare `#51` does not
  link inside a rendered file.

**Sentences.**

- Keep sentences short. Break a long sentence into two before reaching for
  punctuation to hold it together.
- No semicolons in prose. Write two sentences.
- Use a colon only to introduce a list, a code block, or a short definition.
  Never use one to splice two clauses that could stand as sentences.
- No em-dash asides. If a clause is worth saying, it gets its own sentence. An
  em-dash may survive only inside a table cell.
- Banned constructions, by name: "isn't just X, it's Y" and its variants ("not
  X — Y", "not only X but Y"), and "rather than". If the contrast matters, give
  the rejected option its own sentence.
- Name who acts: the actual class, package, service, person, or the reader.
  "The `LogWriter` assigns `seq` numbers," never "seq assignment happens in one
  place."
- Never make an option or a code value the subject of a sentence about what
  happens. "With `run`, the value is cleared when the turn ends," never "`run`
  drops it."
- Use normal word order: who acts, what they do, then why. Don't hang the point
  off a trailing "so a ... that ..." clause.
- Don't compress. Each sentence must make sense to someone who reads only that
  section. If it leans on a term or an idea from earlier, give the context
  again. Short sentences are the goal, and clipped fragments are not.
- Verbs over noun phrases. "Validates," never "performs validation."
- State decisions in plain past tense with the reason flat. "We use Postgres.
  We picked it because the tenant isolation story was simpler."

**Words.**

- No jargon. Replace every term of art with plain English, or introduce it with
  one familiar analogy on first use. Before finishing any piece of writing, do a
  full pass hunting every term a working developer wouldn't use in everyday
  speech, and define or replace it.
- Define a word the first time a page uses it, even a word Whorl uses
  everywhere, such as turn, step, slot, or hook. A reader may land on any page
  first.
- "Projection" is the one term the docs deliberately teach, via the git analogy.
  A projection is a view derived from the log the way a checked-out working tree
  is a convenient copy you can delete and rebuild from the commit history. The
  log wins every disagreement.
- Two words are banned outright. "Pseudonymous": say instead that records store
  stand-in IDs, never names or emails, and only the host holds the mapping to a
  person. "Fence"/"fenced": say instead that the new writer takes over and the
  old writer's next write is rejected. The second writer wins.
- Never assert what the law requires. Docs describe what the system does. The
  one allowed framing is "needs legal review, not an engineering decision."

**An example.** This text, from an early user guide, breaks most of the rules
above:

> `conversation` keeps a member until something changes it. `run` drops it when
> the turn ends, so a hook that writes on step 0 shows the source as it stood
> when each turn began. `local` is for sub-agents.

It uses words it never defines ("member", "step 0", "source"). It makes option
names the subjects. It buries the reason in a trailing clause, and it never says
when to pick which. The rewrite leads with what each option does for the reader:

> **How long the value lasts: `scope`**
>
> - `conversation`: the value stays until a hook or tool changes it. Use it for
>   things like a user's settings.
> - `run`: the value is cleared when the turn ends. Use it for anything that
>   goes stale. If your hook fills the slot on the first step of each turn, the
>   model always sees a fresh copy, never last turn's.
> - `local`: private state for a sub-agent. The parent agent never sees it.

**Code comments** must stand alone. Explain the fact in plain terms right there.
Don't make the reader go read a design doc or another file to understand what
the comment means. If a term needs a doc to make sense, either explain it inline
or don't use it.

**Responses** should summarize work in two to three sentences.
