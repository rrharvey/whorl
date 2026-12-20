# @rrharvey/whorl-openai

OpenAI: the renderer that builds a Responses API request, and the adapter
that sends one.

They are two exports on purpose. Rebuilding a historical request to check
its `renderedHash` needs the renderer and nothing else: no API key, no
network, no client.

## Interfaces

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
out.

#### Parameters

##### options?

[`OpenAIAdapterOptions`](#openaiadapteroptions) = `{}`

#### Returns

[`ModelProvider`](whorl/run.md#modelprovider)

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
