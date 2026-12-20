# Contributing to Whorl

Whorl has one maintainer, so the fastest way to get a change in is to open an issue
first and agree on the approach there. A pull request that settles an agreed issue gets
reviewed. One that arrives unannounced may wait or be closed, however good it is.

## Set up

You need Node 24 or later and pnpm 11. The `packageManager` field in `package.json`
pins the pnpm version, and Corepack picks it up.

```sh
pnpm install
pnpm check
```

`pnpm check` runs lint, build, typecheck, the type-aware lint and the tests. Run it
before you open a pull request, because the pull request checks run the same command.
`pnpm test:postgres` runs the Postgres tests in a throwaway Docker container.

## Make a change

- **Start from an issue.** Enhancement issues say what is missing, what it needs, and
  which docs pages to update. Issues labelled
  [good first issue](https://github.com/rrharvey/whorl/labels/good%20first%20issue) are
  small and self-contained.
- **Keep the change general.** Whorl serves any host, so names, tests and examples use
  Whorl's own terms and made-up hosts such as a weather tool or a notes app.
- **Update the docs in the same pull request.** `pnpm docs:affected` lists the pages
  whose code your branch changed. Read each one and fix what your change made wrong.
  [`docs/writing.md`](./docs/writing.md) is the voice guide, and `pnpm docs:check`
  enforces its mechanical rules.
- **Record a choice.** A change that settles a design question adds a short record in
  [`docs/decisions/`](./docs/decisions/README.md).
- **Say which version bump it carries.** Merging a version bump publishes every package,
  so the pull request template asks for it.

## Changes written with coding agents

Much of Whorl is written with coding agents, and contributions written that way are
welcome. The bar is the same as for any change. You have read the diff, `pnpm check`
passes, and the pull request explains what changed in your own words. `CLAUDE.md` holds
the rules an agent working in this repository follows, so point yours at it.

## Report a bug or ask a question

Use the issue templates. Report a security problem privately through
[GitHub's advisory form](https://github.com/rrharvey/whorl/security/advisories/new), and
do not open a public issue.

Everyone taking part follows the [code of conduct](./CODE_OF_CONDUCT.md).
