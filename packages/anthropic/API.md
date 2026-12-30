# @rharvey/whorl-anthropic API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rharvey/whorl-anthropic.md) has the full comments.

Entries whose names end in `/advanced` hold the advanced exports, which may change in any
minor release. Every other entry holds stable exports, which keep their shape until the next
major release.

- function `anthropicAdapter(options: AnthropicAdapterOptions): ModelAdapter`: A model adapter that sends requests to Anthropic's Messages API, streams the answer, and retries errors the API marks as retriable.
- interface `AnthropicAdapterOptions`: Settings for anthropicAdapter.
- function `anthropicProvider(options: AnthropicAdapterOptions): ModelProvider`: Anthropic as one value: the Messages API renderer and an adapter built from `options`.
- const `anthropicRenderer: Renderer`: Turns the blocks an assembly policy chose into a request body for Anthropic's Messages API.
- const `DEFAULT_MODEL: "claude-sonnet-5"`: What the model is called when the caller does not say.
- interface `MessagesClient`: The whole of the SDK this adapter uses.
- function `readMessagesRequest(body: unknown): HostModelRequest | undefined`: Reads the request body of a Messages API call into the shape a host record holds for a model call.
- function `readMessagesResponse(body: unknown): HostModelResponse | undefined`: Reads the response body of a Messages API call into the shape a host record holds for a model call.

## @rharvey/whorl-anthropic/advanced

Advanced. Imported from `@rharvey/whorl-anthropic/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl-anthropic/advanced.md) has the full comments.

- const `PROVIDER_ID: "anthropic"`: The provider id this package writes on every request and response it handles.
- const `RENDERER_VERSION: "anthropic/messages@8"`: Lands on `context.assembled` as `rendererVersion`.
