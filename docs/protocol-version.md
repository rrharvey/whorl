# The protocol version

The client protocol in [`client-protocol.md`](./client-protocol.md) has a version
number, so a [host](./glossary.md#host) knows which protocol each client speaks. The number is a plain whole
number, and today it is 1. A client names it on every request and every [stream](./glossary.md#stream)
connection in one header, `Whorl-Protocol: 1`. The host answers every request with the
same header, and the stream repeats the version in its `caught-up` frame.

The version matters once a native client ships. An installed iOS or Android app keeps
running old code for months. Without a version, the only safe change to the protocol is
one every old client already ignores, and an old app that met any other change would just
see [events](./glossary.md#event) it cannot fold.

A host refuses a request that names no version, or one it cannot speak, with a 406 and a
body listing the versions it can. It checks the header before it asks who is calling and
before the route runs, so nothing is read or written. An app compares its own version to
that list. When every listed version is newer, the app is out of date, and it tells its
user to update.

The version stays the same for a change every client already ignores, such as a new field
or a new event type. It goes up when a field is removed or renamed, or when an event
comes to mean something else. The JSON Schema describes version 1, and every fixture names
the version it proves.

## The header

A client sends the version as plain digits with no leading zero:

```
Whorl-Protocol: 1
```

We put the version in a header so every route carries it the same way. The stream, the
writes, and `GET /runs/{runId}` all take it, and no request body or query parameter
changes shape for it. A header name is not case-sensitive, so `whorl-protocol` works too.
The browser's built-in `EventSource` cannot set a header, and whorl-browser reads the
stream with `fetch` for that reason and for identity headers.

`Whorl-Protocol` is not one of the headers a browser may send across origins without
asking first. So a cross-origin page sends a preflight before each request, and the host
lists the header in `Access-Control-Allow-Headers`. A page that already sends an
`Authorization` header paid that cost already.

## The refusal

A request with no `Whorl-Protocol` header, a value that is not plain digits, or a version
the host cannot serve gets this answer on every route:

```
HTTP/1.1 406 Not Acceptable
Content-Type: application/json
Whorl-Protocol: 1

{"error":"unsupported-protocol","supported":[1]}
```

`supported` lists every version the host speaks, and it is never empty. The schema calls
this body `UnsupportedProtocol`. A refused stream answers the same way, with a JSON body
and no events.

The host checks the version before identity. An app too old to be served hears "update",
and never a 401 it could not fix by signing in again. A request with no version is refused
too. A client that forgot the header would otherwise speak whatever version the host
guessed, and break without warning when that guess changed.

We picked 406 because no other answer in the protocol uses it. A client can tell the
refusal apart by its status alone, and the `error` code confirms it.

Retrying cannot fix a 406. A client stops reconnecting the stream, fails the write, and
shows the user why. When every number in `supported` is higher than the client's own
version, the client is out of date and the user needs a newer app. When the client's
version is the higher one, the host is the one behind, and the same request may work
after the host is upgraded.

## What the host sends back

Every answer carries `Whorl-Protocol` with the version the host served. That covers the
202s and 200s, every refusal, and the stream response. On a 406, the header names the
newest version the host speaks. The host lists the header in
`Access-Control-Expose-Headers`, because a browser hides other response headers from a
cross-origin page.

The `caught-up` frame says the same thing inside the stream:

```
event: caught-up
data: {"protocol":1}
```

A client that never reads response headers can check the version there once per
connection.

## When the version goes up

The rule follows from what a client must already do. A client ignores fields and event
types it does not recognize, so adding one is safe for every client in the field. These
changes keep the version:

- A new field on an event, a frame, or an HTTP body.
- A new event type.
- A new value in a list the protocol says may grow, such as a [branch](./glossary.md#branch) `reason`.
- A new route.

Any change an old client would misread needs a new version:

- Removing or renaming a field.
- Changing a field's type or what its value means.
- Changing what an event means, or what a client must do when one arrives.
- Changing a status code or an `error` code a client acts on.

`whorl-http` speaks only version 1 today, so `supported` is `[1]`. A host that keeps
serving an older version beside a newer one, while old apps are still installed, lists
both.

## What a client sends and handles

A client in any language does four things:

1. Sends `Whorl-Protocol: 1` on every request and every stream connection, beside
   whatever credential the host asks for.
2. Treats a 406 with `error` set to `unsupported-protocol` as final. It does not retry
   or reconnect.
3. Compares its own version to `supported`, and asks the user to update when every
   listed version is higher.
4. Ignores fields and event types it does not know, which is what lets the version stay
   the same through additions.

The fixtures in `packages/browser/protocol/fixtures/` each carry a top-level `protocol`
field. A client replaying one sends that version on every connection, and every
`caught-up` frame in the file repeats it.

## The reference client

`whorl-browser` sends the header on every request and stream connection. It sets the
header last, so a `headers` option cannot claim a version the code does not speak. A 406
reaches a write's caller as an `UnsupportedProtocolError`, with `supported` and an
`outdated` flag that is true when the client is the one behind. On the stream, the client
stops reconnecting, sets `connectionStatus` to `closed`, and puts the same error in the
state's `unsupportedProtocol` field, so a UI can say why nothing will arrive.

The version number and the header name live in `whorl-client` as
`CLIENT_PROTOCOL_VERSION` and `CLIENT_PROTOCOL_HEADER`. Both the host and the reference
client import them from there, so the two cannot disagree.
