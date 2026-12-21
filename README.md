# Whorl

An agent framework built on an append-only event log.

> **Status: Whorl 0.1.0.** The packages are published to the public npm registry. While the
> version starts with 0, a minor release may change the public surface. The design and its
> current state are written down in [`docs/`](./docs). Start with
> [`docs/start-here.md`](./docs/start-here.md) for what whorl is, and
> [`docs/user-guide.md`](./docs/user-guide.md) to build an agent on it.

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

Six packages, released together under one version. Everything with no outside
dependency is in `@rrharvey/whorl`, so a host installs one package and imports each part
from its own entry. The rest are split off because they need an outside library.

| Package                                   | What it holds                                                               |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| [`@rrharvey/whorl`](./packages/whorl)     | The agent harness: define an agent, run its turns, store, serve, score them |
| [`whorl-anthropic`](./packages/anthropic) | The Anthropic renderer and model adapter, on `@anthropic-ai/sdk`            |
| [`whorl-openai`](./packages/openai)       | The OpenAI renderer and model adapter, on the Responses API, on `openai`    |
| [`whorl-postgres`](./packages/postgres)   | A storage driver and the durable stores on Postgres, on `pg`                |
| [`whorl-devtools`](./packages/devtools)   | `whorl-dev`, the `whorl` CLI, and the web UI they serve                     |
| [`whorl-testing`](./packages/testing)     | The kits that qualify a storage driver and a family of stores, on `vitest`  |

`@rrharvey/whorl` has one entry per part:

| Entry                           | What it holds                                                               |
| ------------------------------- | --------------------------------------------------------------------------- |
| `@rrharvey/whorl`               | `defineAgent`, `createAgent` and `tool`: one agent definition, run anywhere |
| `@rrharvey/whorl/events`        | The envelope, identifiers, ULIDs, content tags, and `ContentPart`           |
| `@rrharvey/whorl/tools`         | The tool declaration, and how a replay matches its calls                    |
| `@rrharvey/whorl/slots`         | Slot declarations, the operation set, and the fold over them                |
| `@rrharvey/whorl/log`           | The driver interface, the writer that owns `seq`, and projections           |
| `@rrharvey/whorl/sqlite`        | The reference storage driver, on `node:sqlite`                              |
| `@rrharvey/whorl/memory`        | A second driver, in memory, that proves the contract is portable            |
| `@rrharvey/whorl/conversation`  | The conversation tree, and the commands that move its head                  |
| `@rrharvey/whorl/run`           | Assembly, the model interface, the two streams a turn writes                |
| `@rrharvey/whorl/testing`       | A scripted model for tests, with no API key                                 |
| `@rrharvey/whorl/client`        | What the least trusted consumer may see, and nothing else                   |
| `@rrharvey/whorl/audit`         | What was done and on whose authority, kept for as long as it must           |
| `@rrharvey/whorl/metrics`       | Tokens, latency, and cost, derived from the log rather than in it           |
| `@rrharvey/whorl/eval`          | Scorers over recorded runs, replay under a new setup, and experiments       |
| `@rrharvey/whorl/diagnostics`   | Sampled traces, live deltas, and the faults that never become events        |
| `@rrharvey/whorl/sqlite-stores` | Durable rows for every projection and store, in the log's own file          |
| `@rrharvey/whorl/http`          | An HTTP host over the client stream, on SSE                                 |
| `@rrharvey/whorl/browser`       | The other end of that host: transport, and the tree it rebuilds             |

### Stable and advanced exports

Every export carries one of three tiers, so a host knows which imports a minor release
may break.

- **Stable** exports live in the entries above. They keep their shape until the next major
  release. They are what the docs and examples use, plus every type those exports mention.
- **Advanced** exports live in an entry of the same name with `/advanced` on the end, such
  as `@rrharvey/whorl/run/advanced`. They are what a provider, a storage driver or Whorl's
  own dev tools build on, and they may change in any minor release. The import path shows
  a reviewer that the host has opted in.
- **Internal** exports are for Whorl's own modules and are in no entry.

Each package's `API.md` lists its exports by entry, and `pnpm lint` fails when an export's
`@stable`, `@advanced` or `@internal` tag does not match the entry it is in.
[Record 0057](./docs/decisions/0057-exports-carry-a-stability-tier.md) explains the split.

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

[`examples/web-host`](./examples/web-host) serves an agent to a browser page: `createHttpHost`
with an identity resolver, SQLite or Postgres, a secret hash key, the metrics and audit
projections, and `@rrharvey/whorl/browser` loaded with no bundler. Its README lists every
place a real deployment must change.

[`docs/start-here.md`](./docs/start-here.md#open-issues) links the open issues for what is
not built yet.

## Installing

Every package under `packages/` is published to the public npm registry, as
`@rrharvey/whorl` or `@rrharvey/whorl-<name>`, so no token or `.npmrc` is needed.
Install what the host uses:

```sh
pnpm add @rrharvey/whorl @rrharvey/whorl-anthropic
pnpm add -D @rrharvey/whorl-devtools
```

`whorl-devtools` carries the built web UI that `whorl-dev` serves.

## Releasing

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

To release, set the version, commit it, and merge it to `main`:

```sh
pnpm packages:version 0.2.0
git commit -am "Release 0.2.0"
```

The merge starts
[`.github/workflows/publish-packages.yml`](./.github/workflows/publish-packages.yml). It
does nothing if the tag `v0.2.0` already exists, so a `package.json` change with no bump
publishes nothing. Otherwise it checks that every package carries the version, runs `pnpm
check`, builds the web UI, and runs `pnpm publish` on every package. npm trusts the workflow
by name (trusted publishing), so the upload signs in with a short-lived token GitHub issues
to that run, and npm shows which commit built each version. Then it pushes the tag `v0.2.0`
on the commit it built. Nobody pushes the tag by hand, so the tag cannot land on the wrong
commit. Last, it creates a GitHub release for the tag. GitHub writes the release notes from
the titles of the pull requests merged since the previous version, so a good PR title is the
changelog entry. [`.github/release.yml`](./.github/release.yml) groups them by each PR's
label: `breaking` for a change a host must react to, `enhancement`, `bug` and
`documentation`. No commit convention is needed. If a run fails, rerun it from the Actions
tab. It publishes only what is missing.

`pnpm publish` replaces each `workspace:^` and `catalog:` range with a real version in the
published `package.json`, so a host installs plain version ranges. Running the workflow by
hand from the Actions tab does everything except the upload.

Each package's `publishConfig` names the npm registry, so a machine whose `.npmrc` sends
`@rrharvey` elsewhere still publishes to npm, and sets `access` to `public`, because npm
makes a new scoped package private otherwise. Each package's `prepublishOnly` script
refuses a publish that npm runs, because npm would publish the `workspace:^` ranges as
written. `pnpm lint` fails if a package loses any of these
settings, or if an example or the workspace root loses `"private": true`.

### A package's first release

npm can only trust the workflow for a package that already exists. So the first release of
a new package signs in with a token instead:

1. On npmjs.com, create a granular access token with read and write access to
   `@rrharvey` packages and "Bypass two-factor authentication" ticked, since the workflow
   cannot answer a 2FA prompt. Store it as the repo's `NPM_TOKEN` Actions secret.
2. Merge the version bump. The workflow publishes with the token.
3. Make each package trust the workflow. With npm 11.15 or later, run this for each new
   package:

   ```sh
   npm trust github @rrharvey/whorl --repo rrharvey/whorl --file publish-packages.yml --allow-publish
   ```

4. Delete the `NPM_TOKEN` secret and revoke the token. Later releases need neither.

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

Code that needs no outside library goes into `@rrharvey/whorl` as a new entry, not a new
package: a folder under `packages/whorl/src/` with an `index.ts`, and a line for it in
that package's `exports`. A new package is only for code that brings an outside
dependency, so a host that does not use it never installs that dependency.

A package is `packages/<name>/` containing:

```
package.json          name "@rrharvey/whorl-<name>", "type": "module", the version every
                      other package carries, license "MIT", engines { node >=24.0.0 },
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
