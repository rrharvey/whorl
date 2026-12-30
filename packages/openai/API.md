# @rharvey/whorl-openai API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rharvey/whorl-openai.md) has the full comments.

Entries whose names end in `/advanced` hold the advanced exports, which may change in any
minor release. Every other entry holds stable exports, which keep their shape until the next
major release.

- function `chatCompletionsAdapter(options: ChatCompletionsAdapterOptions): ModelAdapter`: A model adapter that sends requests to a Chat Completions host, streams the answer, and retries errors worth another try.
- interface `ChatCompletionsAdapterOptions`: Settings for chatCompletionsAdapter.
- interface `ChatCompletionsClient`: The whole of the SDK this adapter uses.
- function `chatCompletionsProvider(options: ChatCompletionsProviderOptions): ModelProvider`: Any host that speaks the Chat Completions format, such as Ollama, LM Studio, vLLM, Groq, OpenRouter or DeepSeek, as one value: the renderer and an adapter for the host at `options.baseURL`, both under `options.providerId`.
- interface `ChatCompletionsProviderOptions`: Settings for chatCompletionsProvider: the adapter's, plus how a step's reply schema goes out.
- function `chatCompletionsRenderer(options: ChatCompletionsRendererOptions): Renderer`: Turns the blocks an assembly policy chose into a Chat Completions request body, for any host that speaks that format.
- interface `ChatCompletionsRendererOptions`: Settings for chatCompletionsRenderer.
- const `DEFAULT_MODEL: "gpt-6.2-sol"`: What the model is called when the caller does not say.
- function `openaiAdapter(options: OpenAIAdapterOptions): ModelAdapter`: A model adapter that sends requests to OpenAI's Responses API, streams the answer, and retries errors the API marks as retriable.
- interface `OpenAIAdapterOptions`: Settings for openaiAdapter.
- function `openaiProvider(options: OpenAIAdapterOptions): ModelProvider`: OpenAI as one value: the Responses API renderer and an adapter built from `options`.
- const `openaiRenderer: Renderer`: Turns the blocks an assembly policy chose into a request body for OpenAI's Responses API.
- function `readChatCompletionsRequest(body: unknown): HostModelRequest | undefined`: Reads the request body of a Chat Completions call into the shape a host record holds for a model call.
- function `readChatCompletionsResponse(body: unknown): HostModelResponse | undefined`: Reads the response body of a Chat Completions call into the shape a host record holds for a model call.
- function `readResponsesRequest(body: unknown): HostModelRequest | undefined`: Reads the request body of a Responses API call into the shape a host record holds for a model call.
- function `readResponsesResponse(body: unknown): HostModelResponse | undefined`: Reads the response body of a Responses API call into the shape a host record holds for a model call.
- type `ReplyFormat`: How a Chat Completions request asks for a JSON reply.
- interface `ResponsesClient`: The whole of the SDK this adapter uses.
- function `takesCacheMarks(model: string): boolean`: Whether this model takes `prompt_cache_breakpoint`.

## @rharvey/whorl-openai/advanced

Advanced. Imported from `@rharvey/whorl-openai/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl-openai/advanced.md) has the full comments.

- const `CHAT_JSON_OBJECT_RENDERER_VERSION: "openai/chat-completions+json-object@1"`: The version a renderer built with `replyFormat: 'json-object'` writes.
- const `CHAT_RENDERER_VERSION: "openai/chat-completions@1"`: Lands on `context.assembled` as `rendererVersion`.
- function `chatUsageOf(raw: unknown): ModelUsage | undefined`: Usage, normalized, with the host's own object carried verbatim beside it.
- const `PROVIDER_ID: "openai"`: The provider id this package writes on every request and response it handles.
- const `RENDERER_VERSION: "openai/responses@2"`: Lands on `context.assembled` as `rendererVersion`.
- class `ResponseFailedError`: A stream that ended badly in a way the SDK does not raise as an error of its own: a response the API ended as failed, an `error` event, a stream that stopped before the response did, or one that never reported usage.
- function `usageOf(raw: unknown): ModelUsage | undefined`: Usage, normalized, with the provider's own object carried verbatim beside it.
