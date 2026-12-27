# Contributing to Whorl

Whorl has one maintainer, so the fastest way to get a change in is to open an issue
first and agree on the approach there. A pull request that settles an agreed issue gets
reviewed. One that arrives unannounced may wait or be closed, however good it is.

## Set up

You need Node 24 or later and pnpm 12. The `packageManager` field in `package.json`
pins the pnpm version, and Corepack picks it up. A
[dev container](./.devcontainer/devcontainer.json) is included, and opening the
repository in it gives you the pinned toolchain with nothing to install locally.

```sh
pnpm install
pnpm check
```

`pnpm check` runs lint, build, typecheck, the type-aware lint and the tests. Run it
before you open a pull request, because the pull request checks run the same
steps.

`pnpm check` never calls a model provider. The `*.live.test.ts` files are left out of the
default run, so a test that costs money is never one environment variable away from every
commit. `pnpm test:live` runs them, and reads `ANTHROPIC_API_KEY` (or `CLAUDE_API_KEY`)
from a `.env` at the repository root.

The Postgres tests skip unless `WHORL_POSTGRES_URL` names a server, so `pnpm check` needs
no database. `pnpm test:postgres` starts a throwaway Postgres container on port 54329,
runs those tests against it, and removes it. It needs Docker. With `WHORL_POSTGRES_URL`
already set, it uses that server instead.

The "Pull request checks" workflow runs `pnpm lint` on every pull request. It builds and
runs the unit tests only when a file they can read changed: code under `packages/` or
`examples/`, a file at the repository root, or the workflow. The Postgres tests run only
when the Postgres package, a package it depends on, or shared config changed. Shared config
is a file at the root, or any package's `package.json` or `tsconfig.json`.
Markdown files never count.

`UNIT_TEST_FILES` and `POSTGRES_TEST_FILES` in the workflow hold the two lists. Each job
deletes every file its list leaves out before it runs the tests. If your test passes locally
and fails there on a missing file, add that file to the list.

### Commands

```sh
pnpm build          # tsc --build across the workspace
pnpm watch          # incremental rebuild on change
pnpm test           # run the test suite once
pnpm test:watch     # re-run tests on change
pnpm test:live      # the tests that call a real provider, opt-in, costs money
pnpm test:postgres  # the Postgres tests, against a throwaway Docker container
pnpm typecheck      # type-check sources and tests
pnpm lint           # lint rules, formatting, package manifests, the docs and the homepage
pnpm lint:types     # the lint rules that need type information (slower)
pnpm docs:affected  # the docs pages whose code your branch changed
pnpm site:build     # the homepage, written to site/dist to open in a browser
pnpm format         # apply fixes
pnpm clean          # remove build output
```

### Conventions

- **TypeScript** is strict, ESM-only, and NodeNext. `verbatimModuleSyntax` is on, so
  type-only imports need `import type`, and relative imports need the `.js` extension.
- **Tests** live next to the code as `*.test.ts` and run under
  [Vitest](https://vitest.dev). The build leaves them out of `dist`, and
  `pnpm typecheck` type-checks them.
- **Linting and formatting** come from the [oxc](https://oxc.rs) toolchain: `oxlint` for
  rules and `oxfmt` for formatting. Don't hand-format. `pnpm format` decides.
- **Every export has a tier.** Its TSDoc comment carries `@stable`, `@advanced` or
  `@internal`. Stable exports go in a part's own entry, advanced ones in the entry of the
  same name ending in `/advanced`, and internal ones in neither. A new export starts
  advanced unless the docs or examples use it. Each package's `API.md` lists its exports,
  and `pnpm lint` fails when a tag does not match its entry.
  [Record 0057](./docs/decisions/0057-exports-carry-a-stability-tier.md) explains the
  split.

## Make a change

- **Start from an issue.** Enhancement issues say what is missing, what it needs, and
  which docs pages to update. Issues labelled
  [good first issue](https://github.com/rrharvey/whorl/labels/good%20first%20issue) are
  small and self-contained.
- **Keep the change general.** Whorl serves any host, so names, tests and examples use
  Whorl's own terms and made-up hosts such as a weather tool or a notes app.
- **Update the docs in the same pull request.** `pnpm docs:affected` lists the pages
  whose code your branch changed. Read each one and fix what your change made wrong.
  If you use a coding agent, its `docs-review` skill does this with you.
  [`docs/writing.md`](./docs/writing.md) is the voice guide, and `pnpm docs:check`
  enforces its mechanical rules.
- **Keep the homepage in step.** The page in `site/` repeats the README's install commands
  and first example, and `pnpm lint` fails when they differ. A merge to `main` that changes
  the page publishes it to [whorl.rharv.com](https://whorl.rharv.com/).
- **Record a choice.** A change that settles a design question adds a short record in
  [`docs/decisions/`](./docs/decisions/README.md).
- **Leave the version alone.** A feature or fix PR never changes the version. Merged work
  waits on `main` until the maintainer cuts a release, so releases come in batches, not one
  per PR. Label a PR that changes the public surface `breaking`, so it leads the next
  release's notes.

## Add a package

Code that needs no outside library goes into `@rharvey/whorl` as a new entry, not a new
package: a folder under `packages/whorl/src/` with an `index.ts`, and a line for it in
that package's `exports`. A new package is only for code that brings an outside
dependency, so a host that does not use it never installs that dependency.

A package is `packages/<name>/` containing:

```
package.json          name "@rharvey/whorl-<name>", "type": "module", the version every
                      other package carries, license "MIT", engines { node >=24.0.0 },
                      a description and keywords people would search npm for, starting
                      from the keywords every package shares,
                      homepage https://whorl.rharv.com/,
                      files ["dist"],
                      repository { type git, url git+https://github.com/rrharvey/whorl.git,
                                   directory packages/<name> },
                      publishConfig { access public, registry https://registry.npmjs.org/ },
                      exports "." -> { types: ./dist/index.d.ts, default: ./dist/index.js },
                      scripts: build "tsc --build", typecheck "tsc --project tsconfig.test.json",
                               prepublishOnly "node ../../scripts/packages.mjs guard-publish"
tsconfig.json         extends ../../tsconfig.base.json; rootDir src, outDir dist;
                      include ["src/**/*.ts"], exclude ["src/**/*.test.ts"];
                      add types ["node"] if the package imports node: builtins
tsconfig.test.json    extends ./tsconfig.json with noEmit + composite:false, exclude []
                      (this is what type-checks the tests)
README.md             what the package does, how to install it, a short example; npm shows
                      it on the package's page, so every link is a full URL
src/index.ts
```

The core package's README is generated from the repository README, with every link made a
full URL. Edit `README.md`, then run `pnpm docs:generate`. `pnpm lint` fails while the copy
is stale.

Then add a reference to it in the root [`tsconfig.json`](./tsconfig.json) so `tsc --build`
picks it up, depend on siblings with `"workspace:^"`, and pull shared tools from the
`catalog:` in [`pnpm-workspace.yaml`](./pnpm-workspace.yaml) so versions stay in step.
`pnpm lint` runs [`scripts/packages.mjs`](./scripts/packages.mjs), which names any field the
new `package.json` is missing. The next release publishes the package, because every
package under `packages/` is published.

## Changes written with coding agents

Much of Whorl is written with coding agents, and contributions written that way are
welcome. The bar is the same as for any change. You have read the diff, `pnpm check`
passes, and the pull request explains what changed in your own words.

[`AGENTS.md`](./AGENTS.md) holds the rules an agent follows in this repository. Codex, GitHub
Copilot's coding agent and others read it on their own, and Claude Code reads it through
`CLAUDE.md`. Gemini CLI needs a `.gemini/settings.json` with
`{ "context": { "fileName": "AGENTS.md" } }`. For any other agent, tell it to read
`AGENTS.md` first.

`.agents/skills/` holds step-by-step instructions for common jobs. Run `change-review` before
you open a pull request: it checks your branch against the rules `pnpm check` cannot judge.
Many agents find the skills there. With one that doesn't, ask it to follow the skill's
`SKILL.md`. Claude Code finds them through links in `.claude/skills/`. On Windows, turn on
symlinks in Git before you clone, or use the dev container, or the links arrive as plain text
files.

## Releasing (for maintainers)

All the packages share one version and are released together, so a host always installs a
set that was built and tested together. The version follows semantic versioning. While it
starts with 0, as in 0.4.0, the public surface is still settling: a minor bump (0.4.0 to
0.5.0) may change it, and a patch bump adds or fixes something without breaking a host. A PR
that changes the public surface carries the `breaking` label so the change leads its release
notes. The whorl packages depend on each other with ranges like `^0.4.0`, which accept only
patch releases of 0.4, so a host never mixes two minor versions. From 1.0.0 the usual rules
apply: a major bump for a change a host must react to, a minor bump for something new, a
patch bump for a fix. A change to the storage schema always ships with a migration that runs
when the database opens: bump the driver's or stores' schema version, add one step for the
new number to that schema's migrations, and test it by opening a database the previous
version wrote ([`docs/storage.md`](./docs/storage.md),
[`docs/postgres.md`](./docs/postgres.md)).

Releases are batched. Feature and fix PRs merge to `main` with no version change, and the
maintainer decides when the work collected there is worth a release. Then one release PR
sets the version and writes the release notes:

```sh
pnpm packages:version 0.3.0   # also adds an empty "## 0.3.0" section to CHANGELOG.md
# write the notes under "## 0.3.0" in CHANGELOG.md
git commit -am "Release 0.3.0"
```

Pick the bump from the PRs merged since the last release: any `breaking` label means a minor
bump while the version starts with 0. The notes are for a host deciding whether to upgrade:
what they gain, and what they must change, breaking changes first. A few short paragraphs is
plenty, because the GitHub release lists every pull request under them. The workflow refuses
to stage a version whose section in [`CHANGELOG.md`](./CHANGELOG.md) is empty. Merge the
release PR to `main`.

The merge starts
[`.github/workflows/publish-packages.yml`](./.github/workflows/publish-packages.yml). It
does nothing if the tag for the version, such as `v0.3.0`, already exists, so a `package.json` change with no bump
releases nothing. Otherwise a build job checks that every package carries the version, runs
`pnpm check`, builds the web UI, and packs every package. A separate publish job stages the
packed tarballs on npm. Then the workflow pushes that tag on the commit it built and
creates a GitHub release for it. Nobody pushes the tag by hand, so the tag cannot land on the
wrong commit.

A staged version is not installable yet. To release it, open the Staged Packages tab on
npmjs.com, check that the versions came from the expected commit, and approve the batch with
two-factor authentication. If something looks wrong, reject it and bump the version again,
because a version number cannot be staged twice.

The GitHub release opens with the version's notes from `CHANGELOG.md`, then lists the titles of
the pull requests merged since the previous version, so a good PR title still matters.
[`.github/release.yml`](./.github/release.yml) groups them by each PR's label: `breaking`
for a change a host must react to, `enhancement`, `bug` and `documentation`. No commit
convention is needed. Running the workflow by hand from the Actions tab does everything
except the upload, the tag and the release.

### Why a release needs two steps

The workflow is built so that a stolen credential or a bad dependency cannot ship a version
on its own.

- No npm token exists. npm trusts the workflow by name (trusted publishing), only in the
  repository's `npm` environment, which only `main` can deploy to. The upload signs in with
  a short-lived token GitHub issues to that run, and npm shows which commit built each
  version (provenance).
- The trust allows staging only. A version goes live when a maintainer approves it with
  2FA, so a run someone tampered with can stage a bad version but cannot release it.
- Install, checks and build run in a job that cannot get an npm token. The publish job
  installs nothing and runs no package scripts.
- Every action is pinned to a commit SHA, the release uses no dependency cache, and
  checkout keeps no git token. [`.github/dependabot.yml`](./.github/dependabot.yml) proposes
  new pins after a three-day wait.

`pnpm pack` replaces each `workspace:^` and `catalog:` range with a real version in the
packed `package.json`, so a host installs plain version ranges. Each package's
`publishConfig` names the npm registry, so a machine whose `.npmrc` sends `@rharvey`
elsewhere still publishes to npm, and sets `access` to `public`, because npm makes a new
scoped package private otherwise. Each package's `prepublishOnly` script refuses a publish
that npm runs, because npm would publish the `workspace:^` ranges as written. `pnpm lint`
fails if a package loses any of these settings, or if an example or the workspace root
loses `"private": true`.

### A new package's first release

npm can only trust the workflow for a package that already exists, so a maintainer creates
a new package by releasing its first version from their own machine. No token is involved.

1. Run `npm login` (npm 11.15 or later), which signs in through the browser with 2FA.
2. Check out the release PR's branch, which has the version bump, before the PR is merged.
   Build and stage the new package. pnpm turns its `workspace:^` ranges into versions:

   ```sh
   pnpm install && pnpm build
   pnpm --filter @rharvey/whorl-<name> stage publish --no-git-checks
   ```

3. Approve the stage on npmjs.com. Rejecting it would delete the new package again. This
   first version has no provenance, because it was not built by the workflow.
4. Make the package refuse tokens:

   ```sh
   npm access set mfa=publish @rharvey/whorl-<name>
   ```

5. Merge the release PR. The workflow skips any version already on npm, stages the rest,
   and pushes the tag.
6. Just before you merge the next release PR, make the package trust the workflow, for
   staging only:

   ```sh
   npm trust github @rharvey/whorl-<name> --repo rrharvey/whorl --file publish-packages.yml --env npm --allow-stage-publish --yes
   ```

   npm drops a new trust that no run publishes with inside two days. This release skips the
   package, so a trust made now would expire unused.

## Report a bug or ask a question

Use the issue templates. To report a security problem, follow
[`SECURITY.md`](./SECURITY.md) and do not open a public issue.

Everyone taking part follows the [code of conduct](./CODE_OF_CONDUCT.md).
