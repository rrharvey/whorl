# @rrharvey/whorl-openai API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-openai.md) has the full comments.

Entries whose names end in `/advanced` hold the advanced exports, which may change in any
minor release. Every other entry holds stable exports, which keep their shape until the next
major release.

- const `DEFAULT_MODEL: "gpt-6.2-sol"`: What the model is called when the caller does not say.
- function `openaiAdapter(options: OpenAIAdapterOptions): ModelAdapter`: A model adapter that sends requests to OpenAI's Responses API, streams the answer, and retries errors the API marks as retriable.
- interface `OpenAIAdapterOptions`: Settings for openaiAdapter.
- function `openaiProvider(options: OpenAIAdapterOptions): ModelProvider`: OpenAI as one value: the Responses API renderer and an adapter built from `options`.
- const `openaiRenderer: Renderer`: Turns the blocks an assembly policy chose into a request body for OpenAI's Responses API.
- interface `ResponsesClient`: The whole of the SDK this adapter uses.
- function `takesCacheMarks(model: string): boolean`: Whether this model takes `prompt_cache_breakpoint`.

## @rrharvey/whorl-openai/advanced

Advanced. Imported from `@rrharvey/whorl-openai/advanced`. The [reference page](../../docs/reference/api/@rrharvey/whorl-openai/advanced.md) has the full comments.

- const `PROVIDER_ID: "openai"`: The provider id this package writes on every request and response it handles.
- const `RENDERER_VERSION: "openai/responses@1"`: Lands on `context.assembled` as `rendererVersion`.
- class `ResponseFailedError`: A response the API ended as failed after it had started streaming, or an `error` event on the stream.
- function `usageOf(raw: unknown): ModelUsage | undefined`: Usage, normalized, with the provider's own object carried verbatim beside it.
