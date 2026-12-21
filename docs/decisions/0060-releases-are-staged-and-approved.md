# 0060. Releases are staged on npm and approved with 2FA

**Status:** accepted. Recorded on 2026-12-21, before the first npm release.

## Context

Trusted publishing ([0059](./0059-packages-are-published-to-npm.md)) removes the stored npm
token, but a workflow that can publish directly still ships whatever it builds. A
compromised dependency, action or GitHub account could then release a bad version with no
person involved. npm added staged publishing in 2026: an upload waits until a maintainer
approves it with two-factor authentication. Staging can also create a package that does
not exist yet, which removes the one case that needed a token. Tokens that skip 2FA lose
direct publish in early 2027.

## Decision

The publish workflow stages every release, and a maintainer approves it on npmjs.com.

- Each package trusts `publish-packages.yml` in the `npm` environment, for `stage publish`
  only. The environment only deploys from `main`.
- A build job installs, checks, builds and packs. A publish job with the OIDC permission
  installs nothing, runs no package scripts, and stages the packed tarballs.
- Every action is pinned to a commit SHA, Dependabot proposes new pins after a three-day
  wait, the release uses no dependency cache, and checkout keeps no git token.
- A new package is created by staging its first version from a maintainer's machine after
  `npm login` and approving it. Rejecting a package's first stage deletes the package, so
  that version ships without provenance.
- Each package's publishing access is "require two-factor authentication and disallow
  tokens".

## Consequences

- No npm token exists anywhere, and a release needs the maintainer's second factor.
- Each release takes one extra step: approving the staged batch.
- A new package's first version is built on a maintainer's machine and has no provenance.
- The tag and GitHub release are written when the version is staged. A rejected version
  keeps its tag, and the next bump skips that number.

## Options rejected

- **Publish directly from the workflow:** no approval step, so a compromised run releases
  on its own.
- **A token for each new package's first release:** a long-lived secret in the repository,
  and the token type it needs stops publishing in 2027.
- **A required reviewer on the GitHub environment:** approves the run, not the built
  package, and adds a second approval for one person.
