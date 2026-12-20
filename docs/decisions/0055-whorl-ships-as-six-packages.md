# 0055. Whorl ships as six packages, with one entry per part

**Status:** accepted. Recorded on 2026-12-20, when the 25 packages were merged.

## Context

Whorl was 25 packages, one per part: events, log, run, the SQLite driver, the HTTP host
and so on. A host building an agent installed half a dozen of them and had to know which
part held which name. Every package also needed its own manifest, tsconfig and `API.md`,
and pnpm only let a host import packages its own `package.json` listed, so a first agent
needed several installs before it ran. The packages are released together under one
version, so splitting them bought a host nothing.

## Decision

Everything with no outside dependency is one package, `@rrharvey/whorl`. Each former
package is a folder under `packages/whorl/src/` and an entry in its `exports`, such as
`@rrharvey/whorl/run`, and the agent facade is the package's root entry. Five packages
stay separate because each brings an outside library: `whorl-anthropic`, `whorl-openai`,
`whorl-postgres` (driver and stores, on `pg`), `whorl-devtools` (server, CLI and the built
web UI) and `whorl-testing` (both conformance kits, on `vitest`).

## Consequences

- A host installs `@rrharvey/whorl` and a provider, and imports each part from its entry.
- A host on SQLite never installs `pg`, a host on one provider never installs the other's
  SDK, and a production install never pulls in `vitest`.
- The parts of `@rrharvey/whorl` import each other by relative path, so they build as one
  TypeScript project.
- The tests that run the conformance kits against the SQLite and memory drivers live in
  `whorl-testing`, so `whorl` does not depend on the package that depends on it.
- The web UI is built into `whorl-devtools/ui/dist`, so `whorl-dev` finds it without the
  host installing a second package.

## Options rejected

- **Keeping 25 packages.** Releases were already one bump, so the split only cost hosts
  installs and cost upkeep manifests.
- **One package for everything.** Every host would install `pg`, both provider SDKs and
  `vitest`, whatever it used.
