# Security

Report a vulnerability privately through
[GitHub's advisory form](https://github.com/rrharvey/whorl/security/advisories/new), not in
a public issue. Say which version you used and how to reproduce the problem. Whorl has one
maintainer, so expect a first answer within a week. A fix ships in the next release, and
its notes credit the reporter unless they ask not to be named.

Only the latest release gets security fixes.

## Known limits

These are how Whorl works today, not bugs to report. Read them before you serve real
users.

- **Everyone in a tenant can reach every conversation in it, unless you set `canAccess`.**
  The HTTP host keeps tenants apart by itself, and nothing finer. When users share a tenant,
  pass `canAccess: startedByCaller`, or your own check, to `createHttpHost`.
  [`docs/access-control.md`](./docs/access-control.md) shows each setup and what to test
  before you go live.
- **`canAccess` guards the HTTP routes only.** Code that opens the storage driver, and the
  tools your agent runs, reach what your server can reach. A tool checks its own caller.
- **A browser sees the arguments of tools a person answers for.** Those are client-side
  tools and tools with `needsApproval`. Everyone who may read the conversation receives
  them. Set `showArguments: false` on a tool whose arguments they must not see.
- **The identity resolver sees only the method, URL and headers.** It cannot read the
  body, the client certificate or the socket, so authentication must travel in a header
  such as `Authorization` ([#39](https://github.com/rrharvey/whorl/issues/39)).
- **`insecureLocalDevIdentity()` checks nothing.** It gives every request one fixed
  identity. It is for a laptop behind localhost and never for a deployed host.
- **The dev tools have no sign-in.** `whorl-dev` listens on `127.0.0.1` unless told
  otherwise, and anyone who can reach its port can read and change every conversation.
  Never bind it to a public address ([#27](https://github.com/rrharvey/whorl/issues/27)).
- **`allowedOrigins: '*'` opens the HTTP host to every website.** The host is
  same-origin only by default. With `'*'`, a page on any site can call it, so use it only
  when callers prove who they are with a token. Never combine it with
  `insecureLocalDevIdentity()`, which would let any website the user has open read and
  change conversations. A list of origins is the choice for cookies.
- **The secret key guards dropped secrets.** Whorl keeps only a keyed hash of content
  tagged `secret`. Anyone with the key and a copy of the log can test guesses against
  those values, so keep the key out of the database, out of git and in a secret store.
  Losing it only means nobody can check those hashes again.
  [`docs/secret-key.md`](./docs/secret-key.md) has the details.
- **The log keeps what it is given.** Only content tagged `secret` is dropped before it is
  written. Anything else a user or tool sends stays in the log until the conversation is
  destroyed, as [`docs/deleting-a-conversation.md`](./docs/deleting-a-conversation.md)
  describes.
