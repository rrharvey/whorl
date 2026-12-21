# @rharvey/whorl-testing/providers

The kit that qualifies a model provider.

`runProviderConformance` takes a provider factory and a set of recorded
exchanges, and registers vitest cases that check the renderer writes the
recorded bytes and reads nothing else, and that the adapter streams deltas
in order, keeps what arrived when a stream breaks, normalizes usage, and
retries the way the run loop expects. `recordProviderFixture` makes a
fixture from one real call.

## Interfaces

### ExpectedResponse

**`Stable`**

What the adapter should make of a recorded response.

#### Properties

##### reasoning?

```ts
readonly reasoning?: boolean;
```

Whether the response carries reasoning to send back on the next step.

##### stopReason

```ts
readonly stopReason: StopReason;
```

##### text

```ts
readonly text: string;
```

The answer's text, every output part joined. Empty when the model only called tools.

##### toolCalls?

```ts
readonly toolCalls?: readonly ExpectedToolCall[];
```

##### usage

```ts
readonly usage: NormalizedUsage;
```

***

### ExpectedToolCall

**`Stable`**

A tool call the response should come to.

#### Properties

##### arguments

```ts
readonly arguments: string;
```

The arguments as JSON text, exactly as the model wrote them.

##### name

```ts
readonly name: string;
```

***

### FixtureInput

**`Stable`**

A request to record, with the name its fixture goes by.

#### Properties

##### input

```ts
readonly input: RenderInput;
```

##### name

```ts
readonly name: string;
```

***

### ProviderConformanceOptions

**`Stable`**

Settings for [runProviderConformance](#runproviderconformance).

#### Properties

##### errorBody?

```ts
readonly errorBody?: (status) => string;
```

The body of an error response at a given status, as the provider writes
one. Defaults to `{"error":{"type":"http_<status>","message":"status <status>"}}`
as JSON, which suits most HTTP APIs.

###### Parameters

###### status

`number`

###### Returns

`string`

##### fixtures

```ts
readonly fixtures: readonly ProviderFixture[];
```

The recorded exchanges. Between them they must hold one answer that
streams text and one that calls a tool.

***

### ProviderFixture

**`Stable`**

One recorded request and answer.

#### Properties

##### expected

```ts
readonly expected: ExpectedResponse;
```

##### input

```ts
readonly input: RenderInput;
```

What the renderer is given.

##### name

```ts
readonly name: string;
```

Names the case in the test output. Unique within a provider's fixtures.

##### request

```ts
readonly request: string;
```

The exact request body the renderer must write, as text.

##### response

```ts
readonly response: RecordedResponse;
```

The provider's answer to that request.

***

### ProviderHarness

**`Stable`**

What the kit hands a provider in place of the network, the clock and the
timer.

A provider factory builds its adapter with these. Every official SDK takes a
custom `fetch`, so an adapter built on one usually passes `fetch` to its
client and `sleep`, `now` and `random` to its retry loop.

#### Properties

##### fetch

```ts
readonly fetch: (input, init?) => Promise<Response>;
```

Plays back recorded responses. Pass it to the HTTP client the adapter uses.

###### Parameters

###### input

`string` \| `Request` \| `URL`

###### init?

`RequestInit`

###### Returns

`Promise`\<`Response`\>

##### now

```ts
readonly now: () => number;
```

A clock that moves forward one millisecond on each read.

###### Returns

`number`

##### random

```ts
readonly random: () => number;
```

Always 0, so a backoff with jitter waits a known time.

###### Returns

`number`

##### sleep

```ts
readonly sleep: (ms, signal?) => Promise<void>;
```

Resolves at once and records the wait. Use it for every wait between attempts.

###### Parameters

###### ms

`number`

###### signal?

`AbortSignal`

###### Returns

`Promise`\<`void`\>

***

### RecordedResponse

**`Stable`**

An HTTP response as the provider sent it.

#### Properties

##### body

```ts
readonly body: string;
```

The whole body, as text. A streamed answer is the stream's text, start to end.

##### headers?

```ts
readonly headers?: Readonly<Record<string, string>>;
```

Only the headers the adapter needs, usually just `content-type`.

##### status

```ts
readonly status: number;
```

## Type Aliases

### ProviderFactory

```ts
type ProviderFactory = (harness) => ModelProvider;
```

**`Stable`**

Builds a provider whose adapter talks through the harness. The kit calls it
once per case, so no state leaks from one case into the next.

#### Parameters

##### harness

[`ProviderHarness`](#providerharness)

#### Returns

[`ModelProvider`](../whorl/run.md#modelprovider)

## Functions

### providerFixtureInputs()

```ts
function providerFixtureInputs(model): readonly FixtureInput[];
```

**`Stable`**

The standard requests for a model: `text`, `tool-call` and `tool-result`.

#### Parameters

##### model

`string`

#### Returns

readonly [`FixtureInput`](#fixtureinput)[]

***

### readProviderFixtures()

```ts
function readProviderFixtures(directory): readonly ProviderFixture[];
```

**`Stable`**

Reads every `*.json` file in a folder as a fixture, sorted by file name.

#### Parameters

##### directory

`string` \| `URL`

#### Returns

readonly [`ProviderFixture`](#providerfixture)[]

***

### recordProviderFixture()

```ts
function recordProviderFixture(
   factory, 
   name, 
   input
): Promise<ProviderFixture>;
```

**`Stable`**

Sends one real request and returns it as a fixture.

The factory gets a harness whose `fetch` is the real one, wrapped to keep a
copy of the response. What the fixture expects is what the adapter made of
that response, so read a new fixture before committing it: the kit can only
hold an adapter to what the fixture says.

Only `content-type` is kept from the response headers, so request ids and
account details stay out of the file.

#### Parameters

##### factory

[`ProviderFactory`](#providerfactory)

##### name

`string`

##### input

[`RenderInput`](../whorl/run.md#renderinput)

#### Returns

`Promise`\<[`ProviderFixture`](#providerfixture)\>

***

### runProviderConformance()

```ts
function runProviderConformance(
   name, 
   factory, 
   options
): void;
```

**`Stable`**

Registers the provider conformance cases under one `describe` block.

#### Parameters

##### name

`string`

##### factory

[`ProviderFactory`](#providerfactory)

##### options

[`ProviderConformanceOptions`](#providerconformanceoptions)

#### Returns

`void`

***

### writeProviderFixture()

```ts
function writeProviderFixture(directory, fixture): string;
```

**`Stable`**

Writes a fixture as indented JSON with a trailing newline, the form
[readProviderFixtures](#readproviderfixtures) reads back.

#### Parameters

##### directory

`string` \| `URL`

##### fixture

[`ProviderFixture`](#providerfixture)

#### Returns

`string`
