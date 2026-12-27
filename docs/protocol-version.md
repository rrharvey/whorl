# The protocol version

<!-- covers: packages/whorl/src/client/protocol.ts packages/whorl/src/http/host.ts packages/whorl/src/browser/transport.ts -->

A Whorl [host](./glossary.md#host) talks to client apps, such as a web page or a phone
app, over HTTP. That client protocol, described in
[`client-protocol.md`](./client-protocol.md), has a version number, so the host knows
which protocol each client speaks. The
number is a plain whole number, and today it is 1. A client names it on every request and
every [stream](./glossary.md#stream) connection in one header, `Whorl-Protocol: 1`. The
host answers every request with the same header. The stream also repeats the version in
its `caught-up` message, which it sends once it has replayed everything the client
missed.

The version matters once a native client ships. An installed iOS or Android app keeps
running old code for months. Without a version, the only safe change to the protocol is
one every old client already ignores. An old app that met any other change would see
[events](./glossary.md#event) it cannot read.

A host refuses a request that names no version, or one it cannot speak, with a 406 and a
body listing the versions it can. It checks the header before it asks who is calling and
before the route runs, so nothing is read or written. An app compares its own version to
that list. When every listed version is newer, the app is out of date, and it tells its
user to update.

The version stays the same for a change every client already ignores, such as a new field
or a new event type. It goes up when a field is removed or renamed, or when an event
comes to mean something else. The protocol's JSON Schema describes version 1. Each
recorded test conversation that a client can check itself against names the version it
proves.

## The header

A client sends the version as plain digits with no leading zero, `Whorl-Protocol: 1`.
The version is a header, so every route carries it the same way, and no body or query
changes shape for it. A cross-origin page sends a preflight request for it. A host that lets
the page in with `allowedOrigins` lists the header in `Access-Control-Allow-Headers` and
`Access-Control-Expose-Headers`.

## The refusal

A request with no header, a value that is not plain digits, or a version the host cannot
serve gets this answer on every route:

```
HTTP/1.1 406 Not Acceptable
Content-Type: application/json
Whorl-Protocol: 1

{"error":"unsupported-protocol","supported":[1]}
```

`supported` lists every version the host speaks, and it is never empty. A refused stream
answers the same way, with no events. No other answer in the protocol uses 406, so a
client can tell the refusal apart by its status alone.

The host checks the version before identity. An app too old to be served hears "update",
never a 401 it could not fix by signing in again. A request with no version is refused
too, because a client that forgot the header would otherwise break without warning when
the host's guess changed.

Retrying cannot fix a 406. A client stops reconnecting, fails the write, and shows the
user why. When every number in `supported` is higher than the client's own, the user needs
a newer app. When the client's is higher, the host is behind, and the request may work
after the host is upgraded.

## When the version goes up

A client ignores fields and event types it does not recognize, so these changes keep the
version:

- A new field on an event, a frame, or an HTTP body.
- A new event type.
- A new value in a list the protocol says may grow, such as a
  [branch](./glossary.md#branch) `reason`.
- A new route.

Any change an old client would misread needs a new version:

- Removing or renaming a field.
- Changing a field's type or what its value means.
- Changing what an event means, or what a client must do when one arrives.
- Changing a status code or an `error` code a client acts on.

A host that serves an older version beside a newer one, while old apps are still
installed, lists both in `supported`.

## The reference client

`@rharvey/whorl/browser` sets the header last on every request, so a `headers` option cannot claim
a version the code does not speak. A 406 reaches a write's caller as an
`UnsupportedProtocolError`, with `supported` and an `outdated` flag that is true when the
client is the one behind. On the stream, the client stops reconnecting, sets
`connectionStatus` to `closed`, and puts the same error in the state's
`unsupportedProtocol` field.

The version number and the header name live in `@rharvey/whorl/client` as
`CLIENT_PROTOCOL_VERSION` and `CLIENT_PROTOCOL_HEADER`. The host and the reference client
both import them from there, so the two cannot disagree.
