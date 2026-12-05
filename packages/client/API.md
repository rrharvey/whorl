# @rrharvey/whorl-client API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-client.md) has the full comments.

- interface `CaughtUpData`: The `data` of the `caught-up` frame: the version this connection speaks.
- const `CLIENT_PROTOCOL_HEADER: "Whorl-Protocol"`: The request and response header that names the protocol version.
- const `CLIENT_PROTOCOL_VERSION: 1`: The version of the client protocol this code speaks.
- type `ClientContent`: One content part as a client sees it: shown in full, shown as a reference, or redacted.
- interface `ClientEvent`: A redacted envelope.
- interface `ClientMessageNode`: A message node as a client receives it, with content the client may not see already removed.
- interface `ClientModelResponseCompletedPayload`: What a client receives in `model.response.completed`.
- interface `ClientModelResponseFailedPayload`: What a `*.failed` payload carries, everywhere.
- interface `ClientProjectionOptions`: Which content tags a client may see.
- interface `ClientProviderReasoning`: The model's reasoning block, as a client receives it.
- interface `ClientRunCancelledPayload`: What a client receives in `run.cancelled`.
- interface `ClientRunStartedPayload`: What a client receives in `run.started`.
- interface `ClientToolCall`: A tool call on an assistant message, as a client receives it.
- interface `ClientToolCallCompletedPayload`: What a client receives in `tool.call.completed`.
- interface `ClientToolCallFailedPayload`: What a `*.failed` payload carries, everywhere.
- interface `ClientToolCallRequestedPayload`: What a client receives in `tool.call.requested`.
- interface `ClientToolCallStartedPayload`: What a client receives in `tool.call.started`.
- const `DEFAULT_REVEAL_TAGS: ReadonlySet<ContentTag>`: What a client sees with no host override: the user's own words and the model's own output.
- function `parseProtocolVersion(value: string | null): number | undefined`: Reads a `Whorl-Protocol` header value.
- function `projectContent(part: ContentPart, revealTags: ReadonlySet<"user-content" | "model-output" | "internal" | "tool-io" | "secret">): ClientContent`: Redacts one piece of content for the client sink.
- function `projectMessageNode(node: MessageNode, revealTags: ReadonlySet<"user-content" | "model-output" | "internal" | "tool-io" | "secret">): ClientMessageNode`: Turns a stored message node into what a client may see.
- interface `RedactedContent`: Metadata only.
- function `toClientEvent(event: WhorlEvent, options: ClientProjectionOptions): ClientEvent | undefined`: Turns one raw event into what the client-stream sink may forward, or `undefined` when the event is not client surface at all.
- const `UNSUPPORTED_PROTOCOL: "unsupported-protocol"`: The `error` code in the body of a 406 refusal.
- interface `UnsupportedProtocolBody`: The body of a 406: the refusal code and every version the host can speak.
- interface `VisibleInlineContent`: Inline text, revealed.
- interface `VisibleRefContent`: A reference, revealed.
