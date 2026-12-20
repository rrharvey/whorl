# Whorl

An agent framework built on an append-only event log.

> **Status: Whorl 1.25.0.** The packages are published privately to GitHub Packages, and never to
> the public npm registry. The design and its current state are written down in
> [`docs/`](./docs). Start with [`docs/start-here.md`](./docs/start-here.md) for what whorl
> is, and [`docs/user-guide.md`](./docs/user-guide.md) to build an agent on it.

The core premise is that the event log is the source of truth, not a side effect of it.
Conversation state, audit records, metrics, and the client stream are all projections of
one ordered, durable log — so they can never quietly disagree with each other.

## Docs

[`docs/README.md`](./docs/README.md) is the index, grouped by what you are doing. These
four are the ones to start with:

| Document                                          | What it covers                                               |
| ------------------------------------------------- | ------------------------------------------------------------ |
| [`start-here.md`](./docs/start-here.md)           | What whorl is, the package map, and a five-minute first run  |
| [`user-guide.md`](./docs/user-guide.md)           | Building an agent: tools, slots, hooks, guardrails, skills   |
| [`how-a-turn-runs.md`](./docs/how-a-turn-runs.md) | One message in, one answer out, with every event it writes   |
| [`event-log.md`](./docs/event-log.md)             | Who writes the log, who reads it, and what each reader keeps |

The rest of `docs/` covers the events reference, storage, the Postgres driver, the
conversation tree, context assembly, metrics, diagnostics, the eval harness, hosting,
what whorl records, the client protocol, scaling, and the dev tools. The index lists every
page.

## Packages

| Package                                                   | What it holds                                                               |
| --------------------------------------------------------- | --------------------------------------------------------------------------- |
| [`whorl-events`](./packages/events)                       | The envelope, identifiers, ULIDs, content tags, and `ContentPart`           |
| [`whorl-tools`](./packages/tools)                         | The tool declaration, and how a replay matches its calls                    |
| [`whorl-slots`](./packages/slots)                         | Slot declarations, the operation set, and the fold over them                |
| [`whorl-log`](./packages/log)                             | The driver interface, the writer that owns `seq`, and projections           |
| [`whorl-sqlite`](./packages/sqlite)                       | The reference storage driver, on `node:sqlite`                              |
| [`whorl-postgres`](./packages/postgres)                   | A storage driver on Postgres, for many processes sharing one log            |
| [`whorl-memory`](./packages/memory)                       | A second driver, in memory, that proves the contract is portable            |
| [`whorl-conformance`](./packages/conformance)             | The kit that qualifies a storage driver                                     |
| [`whorl-store-conformance`](./packages/store-conformance) | The kit that qualifies a family of durable stores                           |
| [`whorl-conversation`](./packages/conversation)           | The conversation tree, and the commands that move its head                  |
| [`whorl-run`](./packages/run)                             | Assembly, the model interface, the two streams a turn writes                |
| [`whorl-client`](./packages/client)                       | What the least trusted consumer may see, and nothing else                   |
| [`whorl-audit`](./packages/audit)                         | What was done and on whose authority, kept for as long as it must           |
| [`whorl-metrics`](./packages/metrics)                     | Tokens, latency, and cost, derived from the log rather than in it           |
| [`whorl-eval`](./packages/eval)                           | Scorers over recorded runs, replay under a new setup, and experiments       |
| [`whorl-diagnostics`](./packages/diagnostics)             | Sampled traces, live deltas, and the faults that never become events        |
| [`whorl-sqlite-stores`](./packages/sqlite-stores)         | Durable rows for every projection and store, in the log's own file          |
| [`whorl-postgres-stores`](./packages/postgres-stores)     | The same stores, in the Postgres database the log lives in                  |
| [`whorl-http`](./packages/http)                           | An HTTP host over the client stream, on SSE                                 |
| [`whorl-browser`](./packages/browser)                     | The other end of that host: transport, and the tree it rebuilds             |
| [`whorl-anthropic`](./packages/anthropic)                 | The Anthropic renderer and model adapter                                    |
| [`whorl-openai`](./packages/openai)                       | The OpenAI renderer and model adapter, on the Responses API                 |
| [`whorl-agent`](./packages/agent)                         | `defineAgent`, `createAgent` and `tool`: one agent definition, run anywhere |
| [`whorl-devtools`](./packages/devtools)                   | The dev tools surface: one function library, an HTTP server, a CLI          |
| [`whorl-devtools-ui`](./packages/devtools-ui)             | The web UI skin for `whorl-devtools`, served by its `uiDir` option          |

Four packages have a runtime dependency, and every other package has none.
`whorl-anthropic` depends on `@anthropic-ai/sdk` and `whorl-openai` depends on `openai`, and
a host installs only the provider package it uses. `whorl-postgres` and `whorl-postgres-stores` depend on `pg`, the
Postgres client, and its type definitions, and a host that stays on SQLite never installs
them.

## Examples

[`examples/chat`](./examples/chat) is a terminal chat that uses the whole stack, and the
quickest way to see what a turn records. `pnpm chat` runs it; `/log` prints the run stream and
`/verify` rebuilds the payload from that record and checks it against the stored hash. `/cost`
and `/audit` read the two projections that follow the same log, each keeping its own place in
the same file. `/diag` reads the third reader, which is the one that is not a projection: it
writes to a file that rotates, keeps no place at all, and so can never hold up a deletion.

[`examples/recorded-tool`](./examples/recorded-tool) runs a weather tool in `whorl-dev` with a
scripted model and no API key. The tool records its three outside calls with the host recorder,
and the run report prices them and nests them under the tool call.

[`docs/start-here.md`](./docs/start-here.md#open-issues) links the open issues for what is
not built yet.

## Installing from GitHub Packages

Every package under `packages/` is published to GitHub Packages as
`@rrharvey/whorl-<name>`. The packages are private. They are linked to this repo and
share its visibility, so only an account that can read the repo can install them. None of
them is on the public npm registry.

A project that installs whorl needs one line in an `.npmrc` beside its `package.json`. It
sends every `@rrharvey` package to GitHub:

```ini
@rrharvey:registry=https://npm.pkg.github.com
```

The token goes in the user-level `~/.npmrc`, not the project's. pnpm doesn't expand
environment variables in credentials from a project `.npmrc`, because that file is
committed and a changed registry line could send the secret elsewhere. It ignores the line
with a warning and the install fails with a 401. In `~/.npmrc` it does expand them, so the
token itself stays in the environment:

```ini
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

`NODE_AUTH_TOKEN` must hold a token that can read packages. On a laptop, either use a
classic personal access token with the `read:packages` scope, or add the scope to the `gh`
CLI's login with `gh auth refresh -h github.com -s read:packages` and run
`NODE_AUTH_TOKEN=$(gh auth token) pnpm install`. The name `NODE_AUTH_TOKEN` keeps the
token away from the `gh` CLI, which reads `GITHUB_TOKEN` and would sign in with it.

In a GitHub Actions workflow of another repo, `actions/setup-node` with
`registry-url: https://npm.pkg.github.com` and `scope: '@rrharvey'` writes the auth line
into a user-level `.npmrc` it points pnpm at, so nothing else is needed. Set
`NODE_AUTH_TOKEN` to the job's own `secrets.GITHUB_TOKEN`. That works once each package's
settings grant the repo read access, and the job needs `permissions: packages: read`.

Then install what the host uses, the same way as any other package:

```sh
pnpm add @rrharvey/whorl-agent @rrharvey/whorl-anthropic
pnpm add -D @rrharvey/whorl-devtools @rrharvey/whorl-devtools-ui
```

`whorl-devtools-ui` holds the built web UI. `whorl-dev` looks for it in the host
project's own dependencies, so install it beside `whorl-devtools`.

## Releasing

All the packages share one version and are released together, so a host always installs
a set that was built and tested together. The version follows semantic versioning. A
major bump (1.0.0 to 2.0.0) marks a change a host must react to. A minor bump (1.0.0 to
1.1.0) adds something a host may use. A patch bump fixes something. Until the public
launch, a minor bump may also change the public surface, and such a PR carries the
`breaking` label so the change leads its release notes. The whorl packages
depend on each other with ranges like `^1.0.0`, which accept minor and patch releases. So
a host never mixes two major versions. A change to the storage schema is always a major
release, and it ships with a migration that runs when the database opens
([`docs/postgres.md`](./docs/postgres.md)).

To release, set the version, commit it, and merge it to `main`:

```sh
pnpm packages:version 1.1.0
git commit -am "Release 1.1.0"
```

The merge starts [`.github/workflows/publish-packages.yml`](./.github/workflows/publish-packages.yml). It
does nothing if the tag `v1.1.0` already exists, so a `package.json` change with no bump
publishes nothing. Otherwise it checks that every package carries the version, runs
`pnpm check`, builds the web UI, and runs `pnpm publish` on every package with the job's
own `GITHUB_TOKEN`. Then it pushes the tag `v1.1.0` on the commit it built. Nobody pushes
the tag by hand, so the tag cannot land on the wrong commit. Last, it creates a GitHub
release for the tag. GitHub writes the release notes from the titles of the pull requests
merged since the previous version, so a good PR title is the changelog entry.
[`.github/release.yml`](./.github/release.yml) groups them by each PR's label: `breaking`
for a change a host must react to, `enhancement`, `bug` and `documentation`. No commit
convention is needed. If a run
fails, rerun it from the Actions tab. It publishes only what is missing.

`pnpm publish` replaces each `workspace:^` and `catalog:` range with a real version in the
published `package.json`, so a host installs plain version ranges. Running the workflow by
hand from the Actions tab does everything except the upload.

Three guards keep the packages off the public npm registry. Each package's
`publishConfig.registry` names GitHub Packages, and pnpm publishes there even when the
command line names another registry. Each package's `prepublishOnly` script refuses a
publish that npm runs, because npm lets `--registry` win and would also publish the
`workspace:^` ranges as written. `pnpm lint` fails if a package loses either setting, or
if an example or the workspace root loses `"private": true`.

## Getting started

Requires [Node.js](https://nodejs.org) 24+ and [pnpm](https://pnpm.io) 11+. A
[dev container](./.devcontainer/devcontainer.json) is included; opening the repo in it
gives you the pinned toolchain with nothing to install locally.

```sh
pnpm install
pnpm check
```

`pnpm check` runs lint, build, typecheck, type-aware lint, and tests. It never calls a
provider: `*.live.test.ts` files are excluded from the default run rather than gated on a
key, so a test that costs money is not one environment variable away from every commit.
`pnpm test:live` is the opt-in, and reads `ANTHROPIC_API_KEY` (or `CLAUDE_API_KEY`) from a
`.env` at the repo root.

The Postgres tests skip unless `WHORL_POSTGRES_URL` names a server, so `pnpm check` needs
no database. `pnpm test:postgres` starts a throwaway Postgres container on port 54329,
runs those tests against it, and removes it. It needs Docker. With `WHORL_POSTGRES_URL`
already set, it skips the container and uses that server.

The "Pull request checks" workflow runs `pnpm check` and `pnpm test:postgres` on every
pull request. A docs-only pull request, where every file is under `docs/` or ends in
`.md`, runs only `pnpm lint`, because it cannot break the build or a test. The Postgres job points `WHORL_POSTGRES_URL` at a Postgres service container.
[`docs/postgres.md`](./docs/postgres.md#testing-it) has the details.

Individual steps:

```sh
pnpm build          # tsc --build across the workspace
pnpm watch          # incremental rebuild on change
pnpm test           # run the test suite once
pnpm test:watch     # re-run tests on change
pnpm test:live      # the tests that call a real provider — opt-in, costs money
pnpm test:postgres  # the Postgres tests, against a throwaway Docker container
pnpm typecheck      # type-check sources and tests
pnpm lint           # lint rules, formatting, and the package manifests
pnpm lint:types     # the lint rules that need type information (slower)
pnpm format         # apply fixes
pnpm clean          # remove build output
```

## Conventions

- **TypeScript** is strict, ESM-only, and NodeNext. `verbatimModuleSyntax` is on, so
  type-only imports need `import type`; relative imports need the `.js` extension.
- **Tests** live next to the code as `*.test.ts` and run under
  [Vitest](https://vitest.dev). The build excludes them from `dist`; `pnpm typecheck`
  type-checks them.
- **Linting and formatting** come from the [oxc](https://oxc.rs) toolchain — `oxlint` for
  rules, `oxfmt` for formatting. Don't hand-format; `pnpm format` decides.

## Adding a package

A package is `packages/<name>/` containing:

```
package.json          name "@rrharvey/whorl-<name>", "type": "module", the version every
                      other package carries, license "MIT", engines { node >=24.0.0 },
                      files ["dist"],
                      repository { type git, url git+https://github.com/rrharvey/whorl.git,
                                   directory packages/<name> },
                      publishConfig { registry https://npm.pkg.github.com },
                      exports "." -> { types: ./dist/index.d.ts, default: ./dist/index.js },
                      scripts: build "tsc --build", typecheck "tsc --project tsconfig.test.json",
                               prepublishOnly "node ../../scripts/packages.mjs guard-publish"
tsconfig.json         extends ../../tsconfig.base.json; rootDir src, outDir dist;
                      include ["src/**/*.ts"], exclude ["src/**/*.test.ts"];
                      add types ["node"] if the package imports node: builtins
tsconfig.test.json    extends ./tsconfig.json with noEmit + composite:false, exclude []
                      — this is what type-checks the tests
src/index.ts
```

Then add a reference to it in the root [`tsconfig.json`](./tsconfig.json) so `tsc --build`
picks it up, depend on siblings with `"workspace:^"`, and pull shared tools from the
`catalog:` in [`pnpm-workspace.yaml`](./pnpm-workspace.yaml) so versions stay in step.
`pnpm lint` runs [`scripts/packages.mjs`](./scripts/packages.mjs), which names any field the
new `package.json` is missing. The next release publishes the package, because every
package under `packages/` is published.

## Support and contributing

Whorl has one maintainer and no support contract. Issues and pull requests get answers
as time allows, and the issue templates help a report get one sooner.

- **Stability.** Until the public launch, any release may change the public surface,
  including a minor one. The release notes list those changes first, under "Breaking
  changes".
- **Roadmap.** The [milestones](https://github.com/rrharvey/whorl/milestones) list the
  planned work in order. Issues labelled
  [good first issue](https://github.com/rrharvey/whorl/labels/good%20first%20issue) are
  small places to start.
- **Contributing.** [`CONTRIBUTING.md`](./CONTRIBUTING.md) covers setup, checks and how a
  change gets in. Everyone follows the [code of conduct](./CODE_OF_CONDUCT.md).
- **Security.** [`SECURITY.md`](./SECURITY.md) says how to report a vulnerability and
  lists the known limits.
- **License.** Whorl is released under the [MIT License](./LICENSE).
