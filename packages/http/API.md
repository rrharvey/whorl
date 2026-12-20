# @rrharvey/whorl-http API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-http.md) has the full comments.

- function `createHttpHost(options: HttpHostOptions): HttpHost`: Builds an HTTP host that serves one or more agents over the client protocol.
- const `DEFAULT_MAX_BODY_BYTES: number`: The body cap a host gets when `maxBodyBytes` is unset: 1 MiB.
- interface `DeltaBus`: Fan-out for transient client events, as an interface so a host can swap in one that crosses processes (Redis, NATS).
- interface `HttpHost`: The same eight routes in two shapes, sharing one set of handlers, writers and stream tails.
- interface `HttpHostAgent`: One agent a host serves: what each of its turns and resumes runs with.
- type `HttpHostOptions`: Settings for createHttpHost: one agent, or several served side by side.
- interface `HttpHostSharedOptions`: What every host takes, however many agents it serves.
- class `IdentityRejectedError`: Thrown by a resolver to refuse a request.
- interface `IdentityRequest`: The parts of an incoming request a resolver may look at.
- type `IdentityResolver`: Turns a request into an identity, or throws `IdentityRejectedError` to refuse it.
- function `insecureLocalDevIdentity(identity: Partial<ResolvedIdentity>): IdentityResolver`: A resolver that gives every request the same fixed identity and checks nothing.
- interface `MultiAgentHostOptions`: A host that serves several named agents over one driver.
- interface `ResolvedIdentity`: The tenant every read and write of this request is confined to, and the principal recorded as the actor on everything it writes.
- class `RunBus`: Fan-out for transient client events, as an interface so a host can swap in one that crosses processes (Redis, NATS).
- type `RunBusListener`: Receives each streamed client event published under a key.
- interface `SingleAgentHostOptions`: A host that serves one agent, given inline.
