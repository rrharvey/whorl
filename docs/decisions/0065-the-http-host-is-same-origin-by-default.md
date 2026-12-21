# 0065. The HTTP host is same-origin by default, and names the origins it allows

**Status:** accepted. Recorded on 2026-12-21, for
[#126](https://github.com/rrharvey/whorl/issues/126).

## Context

The HTTP host answered every request with `Access-Control-Allow-Origin: *`. A browser
sends no cookies to such a host, so a page on another site could only use a credential
it already held, such as a bearer token. Two kinds of host fell outside that:

- A host that signs users in with cookies needs its origins named and credentials
  allowed, which `*` cannot do, so it had to put its own CORS layer in front.
- A host that trusts where a request comes from, such as one on localhost behind
  `insecureLocalDevIdentity()`, needs no credential at all. With `*`, any website the
  developer has open could read and change its conversations.

## Decision

`createHttpHost` takes `allowedOrigins`:

- Unset or empty: the host sends no CORS headers, so only pages on its own origin can
  call it.
- `'*'`: any origin, with no credentials.
- A list of origins: a listed caller gets its origin back with
  `Access-Control-Allow-Credentials: true`, and every answer carries `Vary: Origin`.

Each entry is checked when the host is created. Every route requires the
`Whorl-Protocol` header, so a browser always sends a preflight first, and a refused
preflight stops the real request.

## Consequences

- A new host is safe on localhost and behind cookies without extra setup.
- A host whose pages live on another origin has to set `allowedOrigins`. This broke
  hosts that relied on `*`, which was acceptable one day after the first release.
- The host does not refuse a request from an unlisted origin itself. A browser enforces
  the answer, and a client outside a browser can send any `Origin` it likes anyway.

## Options rejected

- **Keep `*` as the default:** leaves a local dev host open to every website.
- **Answer 403 to an unlisted origin:** adds nothing a refused preflight does not
  already do, and breaks a same-origin page the host author left off the list.
