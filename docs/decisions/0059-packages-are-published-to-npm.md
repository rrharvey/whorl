# 0059. Packages are published to the public npm registry

**Status:** accepted. Recorded on 2026-12-21, when the repository went public.

## Context

The packages lived on GitHub Packages, linked to a private repository, so only accounts
that could read the repository could install them. Once the repository is public, that
registry still asks every user for a classic personal access token with `read:packages`
and an `.npmrc` line that sends the `@rrharvey` scope to GitHub, even to install a public
package. A newcomer trying Whorl for the first time would stop there.

## Decision

Every package goes to the public npm registry under the `@rharvey` scope, from the same
publish workflow. That is the maintainer's own npm user scope. The `@rrharvey` name on npm is
an organization that account cannot publish to, so the GitHub owner name could not carry over.

- npm trusts the workflow by name (trusted publishing), so no npm token is stored, and each
  version records the commit and workflow that built it.
- npm can only trust a workflow for a package that exists. How a new package gets created
  without a token, and how a release is approved, is in
  [0060](./0060-releases-are-staged-and-approved.md).
- Each package's `publishConfig` names the npm registry and `access: "public"`, because npm
  makes a new scoped package private otherwise.
- The version restarts at 0.1.0. While it starts with 0, a minor release may change the
  public surface. The old `v*` tags were deleted so the new tags do not collide with them.

## Consequences

- Installing takes one `pnpm add`, with no token or `.npmrc`.
- npm, CDNs and dependency bots see the packages like any others.
- The versions on GitHub Packages stay where they are and get no new releases.

## Options rejected

- **Publish to both registries:** two sources of truth for every version, and GitHub
  Packages would still need a token to install.
- **Keep GitHub Packages:** the token step above stays in every reader's way.
