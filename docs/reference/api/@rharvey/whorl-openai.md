# @rharvey/whorl-openai

OpenAI and the hosts that copy its API. Each provider is a renderer that
builds a request and an adapter that sends one.

- `openaiProvider()` speaks the Responses API. Use it for OpenAI's own models.
- `chatCompletionsProvider()` speaks Chat Completions. Use it for every other
  host: Ollama, LM Studio, vLLM, Groq, OpenRouter, DeepSeek and the like.

The renderers are exports of their own on purpose. Rebuilding a historical
request to check its `renderedHash` needs the renderer and nothing else: no
API key, no network, no client.

## Interfaces

### ChatCompletionsAdapterOptions

**`Stable`**

Settings for [chatCompletionsAdapter](#chatcompletionsadapter).

#### Extended by

- [`ChatCompletionsProviderOptions`](#chatcompletionsprovideroptions)

#### Properties

##### apiKey?

```ts
readonly apiKey?: string;
```

The host's key. Never read from the environment, so an OpenAI key is
never sent to another host. Left out, the request carries no
`Authorization` header, which suits a local server.

##### baseURL?

```ts
readonly baseURL?: string;
```

Where the host serves the API, such as `http://localhost:11434/v1`.

##### client?

```ts
readonly client?: ChatCompletionsClient;
```

Bring your own client, for a proxy or a test double. `baseURL` and `apiKey` are then unused.

##### maxRetries?

```ts
readonly maxRetries?: number;
```

Attempts after the first. Defaults to 2.

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timing. Defaults to `Date.now`.

###### Returns

`number`

##### providerId

```ts
readonly providerId: string;
```

The name this host goes by in Whorl's records, such as `ollama` or
`groq`. It must match the renderer's.

##### random?

```ts
readonly random?: () => number;
```

Jitter source for the backoff, injectable like `now`. Defaults to `Math.random`.

###### Returns

`number`

##### sleep?

```ts
readonly sleep?: (ms, signal?) => Promise<void>;
```

Injectable so tests never actually wait. Defaults to an abortable `setTimeout`.

###### Parameters

###### ms

`number`

###### signal?

`AbortSignal`

###### Returns

`Promise`\<`void`\>

***

### ChatCompletionsClient

**`Stable`**

The whole of the SDK this adapter uses. A real `OpenAI` client satisfies it
structurally, and a test can supply it without a network.

#### Properties

##### chat

```ts
readonly chat: object;
```

###### completions

```ts
readonly completions: object;
```

###### completions.create()

```ts
create(params, options?): PromiseLike<AsyncIterable<ChatCompletionChunk, any, any>>;
```

###### Parameters

###### params

`ChatCompletionCreateParamsStreaming`

###### options?

###### maxRetries?

`number`

###### signal?

`AbortSignal`

###### Returns

`PromiseLike`\<`AsyncIterable`\<`ChatCompletionChunk`, `any`, `any`\>\>

***

### ChatCompletionsProviderOptions

**`Stable`**

Settings for [chatCompletionsProvider](#chatcompletionsprovider): the adapter's, plus how a
step's reply schema goes out.

#### Extends

- [`ChatCompletionsAdapterOptions`](#chatcompletionsadapteroptions)

#### Properties

##### apiKey?

```ts
readonly apiKey?: string;
```

The host's key. Never read from the environment, so an OpenAI key is
never sent to another host. Left out, the request carries no
`Authorization` header, which suits a local server.

###### Inherited from

[`ChatCompletionsAdapterOptions`](#chatcompletionsadapteroptions).[`apiKey`](#apikey)

##### baseURL?

```ts
readonly baseURL?: string;
```

Where the host serves the API, such as `http://localhost:11434/v1`.

###### Inherited from

[`ChatCompletionsAdapterOptions`](#chatcompletionsadapteroptions).[`baseURL`](#baseurl)

##### client?

```ts
readonly client?: ChatCompletionsClient;
```

Bring your own client, for a proxy or a test double. `baseURL` and `apiKey` are then unused.

###### Inherited from

[`ChatCompletionsAdapterOptions`](#chatcompletionsadapteroptions).[`client`](#client)

##### maxRetries?

```ts
readonly maxRetries?: number;
```

Attempts after the first. Defaults to 2.

###### Inherited from

[`ChatCompletionsAdapterOptions`](#chatcompletionsadapteroptions).[`maxRetries`](#maxretries)

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timing. Defaults to `Date.now`.

###### Returns

`number`

###### Inherited from

[`ChatCompletionsAdapterOptions`](#chatcompletionsadapteroptions).[`now`](#now)

##### providerId

```ts
readonly providerId: string;
```

The name this host goes by in Whorl's records, such as `ollama` or
`groq`. It must match the renderer's.

###### Inherited from

[`ChatCompletionsAdapterOptions`](#chatcompletionsadapteroptions).[`providerId`](#providerid)

##### random?

```ts
readonly random?: () => number;
```

Jitter source for the backoff, injectable like `now`. Defaults to `Math.random`.

###### Returns

`number`

###### Inherited from

[`ChatCompletionsAdapterOptions`](#chatcompletionsadapteroptions).[`random`](#random)

##### replyFormat?

```ts
readonly replyFormat?: ReplyFormat;
```

`json-schema`, the default, holds the model to a step's reply schema.
`json-object` holds it only to JSON, for hosts such as DeepSeek that offer
nothing else. The host's prompt then has to describe the shape.

##### sleep?

```ts
readonly sleep?: (ms, signal?) => Promise<void>;
```

Injectable so tests never actually wait. Defaults to an abortable `setTimeout`.

###### Parameters

###### ms

`number`

###### signal?

`AbortSignal`

###### Returns

`Promise`\<`void`\>

###### Inherited from

[`ChatCompletionsAdapterOptions`](#chatcompletionsadapteroptions).[`sleep`](#sleep)

***

### ChatCompletionsRendererOptions

**`Stable`**

Settings for [chatCompletionsRenderer](#chatcompletionsrenderer).

#### Properties

##### providerId

```ts
readonly providerId: string;
```

The name this host goes by in Whorl's records, such as `ollama` or
`groq`. Price sheets look a price up by this name and the model's.

##### replyFormat?

```ts
readonly replyFormat?: ReplyFormat;
```

How a step's reply schema goes out. `json-schema`, the default, holds the
model to the schema. `json-object`, for hosts that offer nothing else,
holds it only to JSON.

***

### OpenAIAdapterOptions

**`Stable`**

Settings for [openaiAdapter](#openaiadapter).

#### Properties

##### apiKey?

```ts
readonly apiKey?: string;
```

Falls back to `OPENAI_API_KEY`, the way the SDK does.

##### client?

```ts
readonly client?: ResponsesClient;
```

Bring your own, for a base URL, another OpenAI-compatible host, or a test double.

##### maxRetries?

```ts
readonly maxRetries?: number;
```

Attempts after the first. Defaults to 2.

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timing. Defaults to `Date.now`.

###### Returns

`number`

##### random?

```ts
readonly random?: () => number;
```

Jitter source for the backoff, injectable like `now`. Defaults to `Math.random`.

###### Returns

`number`

##### sleep?

```ts
readonly sleep?: (ms, signal?) => Promise<void>;
```

Injectable so tests never actually wait. Defaults to an abortable `setTimeout`.

###### Parameters

###### ms

`number`

###### signal?

`AbortSignal`

###### Returns

`Promise`\<`void`\>

***

### ResponsesClient

**`Stable`**

The whole of the SDK this adapter uses.

Stated as an interface rather than taking `OpenAI` itself, so the surface we
depend on is written down and a test can supply it without a network. A real
client satisfies it structurally.

#### Properties

##### responses

```ts
readonly responses: object;
```

###### create()

```ts
create(params, options?): PromiseLike<AsyncIterable<ResponseStreamEvent, any, any>>;
```

###### Parameters

###### params

`ResponseCreateParamsStreaming`

###### options?

###### maxRetries?

`number`

###### signal?

`AbortSignal`

###### Returns

`PromiseLike`\<`AsyncIterable`\<`ResponseStreamEvent`, `any`, `any`\>\>

## Type Aliases

### ReplyFormat

```ts
type ReplyFormat = "json-schema" | "json-object";
```

**`Stable`**

How a Chat Completions request asks for a JSON reply.

## Variables

### DEFAULT\_MODEL

```ts
const DEFAULT_MODEL: "gpt-6.2-sol" = 'gpt-6.2-sol';
```

**`Stable`**

What the model is called when the caller does not say.

***

### openaiRenderer

```ts
const openaiRenderer: Renderer;
```

**`Stable`**

Turns the blocks an assembly policy chose into a request body for OpenAI's Responses API.

## Functions

### chatCompletionsAdapter()

```ts
function chatCompletionsAdapter(options): ModelAdapter;
```

**`Stable`**

A model adapter that sends requests to a Chat Completions host, streams the
answer, and retries errors worth another try.

#### Parameters

##### options

[`ChatCompletionsAdapterOptions`](#chatcompletionsadapteroptions)

#### Returns

[`ModelAdapter`](whorl/run.md#modeladapter)

***

### chatCompletionsProvider()

```ts
function chatCompletionsProvider(options): ModelProvider;
```

**`Stable`**

Any host that speaks the Chat Completions format, such as Ollama, LM Studio,
vLLM, Groq, OpenRouter or DeepSeek, as one value: the renderer and an
adapter for the host at `options.baseURL`, both under `options.providerId`.

#### Parameters

##### options

[`ChatCompletionsProviderOptions`](#chatcompletionsprovideroptions)

#### Returns

[`ModelProvider`](whorl/run.md#modelprovider)

***

### chatCompletionsRenderer()

```ts
function chatCompletionsRenderer(options): Renderer;
```

**`Stable`**

Turns the blocks an assembly policy chose into a Chat Completions request
body, for any host that speaks that format.

#### Parameters

##### options

[`ChatCompletionsRendererOptions`](#chatcompletionsrendereroptions)

#### Returns

[`Renderer`](whorl/run.md#renderer-2)

***

### openaiAdapter()

```ts
function openaiAdapter(options?): ModelAdapter;
```

**`Stable`**

A model adapter that sends requests to OpenAI's Responses API, streams the
answer, and retries errors the API marks as retriable.

#### Parameters

##### options?

[`OpenAIAdapterOptions`](#openaiadapteroptions) = `{}`

#### Returns

[`ModelAdapter`](whorl/run.md#modeladapter)

***

### openaiProvider()

```ts
function openaiProvider(options?): ModelProvider;
```

**`Stable`**

OpenAI as one value: the Responses API renderer and an adapter built from
`options`. The adapter reads `OPENAI_API_KEY` when `options.apiKey` is left
out. Use it for OpenAI's own models.

#### Parameters

##### options?

[`OpenAIAdapterOptions`](#openaiadapteroptions) = `{}`

#### Returns

[`ModelProvider`](whorl/run.md#modelprovider)

***

### readChatCompletionsRequest()

```ts
function readChatCompletionsRequest(body): HostModelRequest | undefined;
```

**`Stable`**

Reads the request body of a Chat Completions call into the shape a host
record holds for a model call. Answers `undefined` for a body with no list
of messages. A system message stays in the list where the request had it.

#### Parameters

##### body

`unknown`

#### Returns

[`HostModelRequest`](whorl/metrics.md#hostmodelrequest) \| `undefined`

***

### readChatCompletionsResponse()

```ts
function readChatCompletionsResponse(body): HostModelResponse | undefined;
```

**`Stable`**

Reads the response body of a Chat Completions call into the shape a host
record holds for a model call. It reads the first choice, and answers
`undefined` for a body with none.

#### Parameters

##### body

`unknown`

#### Returns

[`HostModelResponse`](whorl/metrics.md#hostmodelresponse) \| `undefined`

***

### readResponsesRequest()

```ts
function readResponsesRequest(body): HostModelRequest | undefined;
```

**`Stable`**

Reads the request body of a Responses API call into the shape a host record
holds for a model call. Answers `undefined` for a body with no `input`.

#### Parameters

##### body

`unknown`

#### Returns

[`HostModelRequest`](whorl/metrics.md#hostmodelrequest) \| `undefined`

***

### readResponsesResponse()

```ts
function readResponsesResponse(body): HostModelResponse | undefined;
```

**`Stable`**

Reads the response body of a Responses API call into the shape a host record
holds for a model call. Answers `undefined` for a body with no `output` list.

#### Parameters

##### body

`unknown`

#### Returns

[`HostModelResponse`](whorl/metrics.md#hostmodelresponse) \| `undefined`

***

### takesCacheMarks()

```ts
function takesCacheMarks(model): boolean;
```

**`Stable`**

Whether this model takes `prompt_cache_breakpoint`.

#### Parameters

##### model

`string`

#### Returns

`boolean`
