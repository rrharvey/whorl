# Whorl Agent Framework

## Commands

```sh
pnpm check          # lint + build + typecheck + type-aware lint + test — run before calling work done
pnpm build          # tsc --build across the workspace (solution-style project references)
pnpm typecheck      # per-package `tsc --project tsconfig.test.json` (sources *and* tests)
pnpm lint           # oxlint + oxfmt --check + package manifests + the docs check + the homepage check
pnpm site:build     # write the homepage (site/) to site/dist — published to GitHub Pages from main
pnpm docs:check     # links, names, ts examples, version text and history phrases in the docs
pnpm docs:generate  # rebuild the generated tables in event-types.md and client-protocol.md
pnpm docs:api       # rewrite docs/reference/api and each package's API.md from the TSDoc comments
pnpm docs:affected  # list the docs pages whose code this branch changed — the docs-review skill starts here
pnpm lint:types     # type-aware oxlint rules (slower, separate from `lint`)
pnpm format         # oxlint --fix && oxfmt — never hand-format
pnpm test           # vitest run
pnpm test:postgres  # the Postgres tests, in a throwaway Docker container (or WHORL_POSTGRES_URL if set) — skipped by `pnpm test`
pnpm clean          # tsc --build --clean plus dist/tsbuildinfo/coverage removal
pnpm packages:version 1.1.0  # set every package's version (releases are lockstep)
```

Before calling a task done, run `pnpm format`, then `pnpm check`. `pnpm check` fails on an
unformatted file.

Single test file or case:

```sh
pnpm vitest run packages/<name>/src/foo.test.ts
pnpm vitest run -t 'gapless prefix'
```

Node 24+, pnpm 12 (`packageManager` is pinned). The dev container has both.

The "Pull request checks" workflow (`.github/workflows/pull-request-checks.yml`) runs
lint on every PR. It runs the build, typecheck and unit tests only when a file under
`packages/` or `examples/`, a file at the repository root, or the workflow changed. It runs
the Postgres tests only when `packages/postgres`, `packages/testing`, `packages/whorl` or
shared config changed: a root file, or any package's `package.json` or `tsconfig.json`. `.md` files never count. `UNIT_TEST_FILES` and
`POSTGRES_TEST_FILES` in the workflow hold the lists. Each job deletes every file its list
leaves out before it tests, so a test that reads an unlisted file fails until you list it. A merge to `main` starts no second run. The Postgres job uses a service container and sets
`WHORL_POSTGRES_URL`, so the script starts no container of its own.

## Scope

Whorl is a standalone agent harness. Any host can build an agent on it, and
no host is special. Every change here has to make sense to a host that has
never heard of the host that asked for it.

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

## Before you write code

- **Agree on a significant change first.** Start from an issue that settles the approach, or
  show a short design and wait for a yes. A pull request that arrives without one may be
  closed, because Whorl has one maintainer. A small fix needs no design.
- **Stay provider-neutral.** Core code, designs and docs never assume one model provider. What
  only one provider does lives in that provider's package, because a host may use any of them.
- **Test every change in behavior.** Add automated tests that fail without the change. The
  maintainer does not check features by hand, so an untested one is unverified.
- **The dev tools show the exact text sent to the model.** Never tidy, shorten or relabel it,
  because a developer debugging a prompt needs to see what the model saw.

## Repo conventions

- **TypeScript**: strict, ESM-only, NodeNext, `verbatimModuleSyntax` + `erasableSyntaxOnly` +
  `isolatedModules`. So: `import type` for type-only imports, `.js` extensions on relative
  imports, no enums/parameter properties/namespaces. Also on: `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noUnusedLocals/Parameters`.
- **Tests** are `*.test.ts` beside the source. `tsconfig.json` excludes them from `dist`;
  `tsconfig.test.json` is what type-checks them. Vitest only collects
  `packages/*/src/**/*.test.ts` and `examples/*/src/**/*.test.ts`. Helpers shared between test files go in `*.test-support.ts`,
  which the package's `tsconfig.json` must also exclude — vitest does not collect it, and the
  name keeps it out of `dist` alongside the tests.
- **One core package.** Code with no outside dependency lives in `@rharvey/whorl`
  (`packages/whorl/src/<part>/`), one `exports` entry per part, and its parts import
  each other by relative path. A new package is only for code that needs an outside
  library, such as `whorl-react`. The conformance kits live in `whorl-testing`, and the tests that run them
  against the SQLite and memory drivers live there too, so `whorl` has no dependency on it.
- **Every export has a tier.** Tag its TSDoc comment `@stable`, `@advanced` or `@internal`.
  Stable exports go in a part's own entry (`src/<part>/index.ts`), advanced ones in its
  `src/<part>/advanced.ts` entry, and internal ones in neither: other parts import them by
  module path. A new export starts advanced unless the docs or examples use it.
  `pnpm docs:api:check` fails on a missing tag or one that does not match its entry.
- **Changing a table** of a driver or a store family means bumping its schema version and
  adding one `SchemaMigration` for the new number to that schema's migrations list, with a
  test that opens a database the previous version wrote. Never tell a host to delete or
  drop a database: the log is the only copy of a conversation.
- **Adding a package** (see CONTRIBUTING.md for the exact file contents): `packages/<name>/` with
  `package.json` (`@rharvey/whorl-<name>`), `tsconfig.json`, `tsconfig.test.json`, `src/index.ts`.
  Then add a `references` entry in the root `tsconfig.json` or `tsc --build` will not see it.
  Depend on siblings with `workspace:^`; take shared tool versions from the `catalog:` in
  `pnpm-workspace.yaml`, never a literal range. The `package.json` also carries the shared
  version, a `description`, `keywords` and `homepage` for npm search, `files`, `repository` with
  its `directory`, `publishConfig` (`access: "public"`, `registry: "https://registry.npmjs.org/"`)
  and the `prepublishOnly` guard. The package also needs a `README.md` whose links are full
  URLs, because npm shows it and cannot follow a relative link. `pnpm lint` names any that are missing.
- **Publishing** goes to the public npm registry, through trusted publishing from the
  workflow. Every package under `packages/` is published, and `examples/*` and the root stay `"private": true`.
  Releases are batched: a feature or fix PR never changes the version, and a release PR that
  sets it (`pnpm packages:version`) and writes that version's notes in `CHANGELOG.md` is opened
  only when the maintainer asks for a release.
  Merging that release PR to `main` runs `.github/workflows/publish-packages.yml`, which packs
  with `pnpm pack` so `workspace:^` and `catalog:` become real ranges, stages the tarballs on
  npm from a job that installs nothing, then pushes the `v<version>` tag. A maintainer
  approves the staged versions on npmjs.com with 2FA. No npm token exists. Never run
  `npm publish`, never publish or approve by hand for someone, never push a release tag by
  hand, and pin every action to a full commit SHA. CONTRIBUTING.md's "Releasing" section has
  the steps, including a new package's first release.

## Skills

A skill is a folder in `.agents/skills/` whose `SKILL.md` holds the steps for one job. Any
agent that reads skills can run it, and any other can follow the file.

- `docs-review` finds sentences in the docs that the code contradicts, and fixes them.
- `change-review` checks a branch or pull request against the rules `pnpm check` cannot judge.
- `reader-test` reads one docs page as a newcomer would and reports where they get stuck.

To add one, use only the `name` and `description` fields at the top, and write the steps for
any agent, with no tool or placeholder that only one product has. Then link it for Claude Code,
which looks in its own folder: `ln -s ../../.agents/skills/<name> .claude/skills/<name>`.
`pnpm docs:check` fails when the link is missing.

## Writing style

These rules govern everything written for a reader: docs, READMEs, code comments,
and commit messages. `docs/add-a-tool.md` is the reference for the voice. Many
older pages in `docs/` were written before these rules, so don't copy their
style.

**Structure.**

- Every doc opens with a summary of about 100 words that carries the key
  points, because a longer one repeats the page. It flows directly under the
  title with no heading of its own. Do not label it "TL;DR".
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
  `ts` example that does not compile, stale "Whorl x.y.z" text, history phrases
  such as "used to", and a page in `docs/` with no `<!-- covers: ... -->` comment
  naming the code it describes. Setup an example needs but a reader does not goes in a
  `<!-- docs-check setup ... -->` comment right above it. Mark a deliberately
  incomplete example `ts partial`.
- The pages in `docs/reference/api/` and the tables between
  `<!-- generated: ... -->` and `<!-- end generated -->` are written from the
  code. Change the code or its TSDoc, then run `pnpm docs:api` or
  `pnpm docs:generate`. `pnpm check` fails when they are stale, and on an
  exported symbol with no TSDoc comment. `packages/whorl/README.md` is generated
  from the root `README.md` the same way: edit the root one only.
- Before opening a pull request that changes code, run the `docs-review` skill. It starts from
  `pnpm docs:affected`, which lists the pages whose code the branch changed, then checks
  what they say against the code. A new page names its code in a `covers` comment under its
  title.
- Each package's `API.md` lists its exports. `pnpm docs:api` writes it, and a
  changed line there is a change to the package's public surface.
- A TSDoc comment says what the symbol does today. It never names a docs page,
  because the API pages are read without them, and never tells how the design
  got here.
- Reference an issue in a doc as a markdown link to its URL,
  `[#43](https://github.com/rrharvey/whorl/issues/43)`. A bare `#43` does not
  link inside a rendered file.

**Voice.** [`docs/writing.md`](docs/writing.md) is the guide: six targets and one
example per kind of page. Read it before writing a page. The docs check enforces the
mechanical rules. It fails on the two banned words, "pseudonymous" and "fence", and
warns on semicolons in prose, em-dash asides and `rather than`
(`node scripts/docs.mjs check --warnings` lists each one).

**Code comments** must stand alone. Explain the fact in plain terms right there.
Don't make the reader go read a design doc or another file to understand what
the comment means. If a term needs a doc to make sense, either explain it inline
or don't use it.
