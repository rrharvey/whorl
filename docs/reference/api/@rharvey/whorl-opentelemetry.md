# @rharvey/whorl-opentelemetry

Sends Whorl's runs to OpenTelemetry.

`createOpenTelemetryReader` follows the log and turns each run, model call
and tool call into a span, using the names in the OpenTelemetry GenAI
semantic conventions. The host supplies the tracer provider, so spans go
wherever the host's exporter sends them.

Spans carry names, timings, token counts and outcomes. They carry no prompt,
reply or tool data unless the host lists the content tags that may leave.

## Classes

### SpanIds

**`Stable`**

The id generator to give an OpenTelemetry tracer provider, so that Whorl's
spans carry ids worked out from the log.

Make one, pass it as the provider's `idGenerator`, and pass the same object
to [createOpenTelemetryReader](#createopentelemetryreader) as `ids`. Every other span the provider
makes still gets a random id, so one provider can serve the whole
application.

#### Constructors

##### Constructor

```ts
new SpanIds(): SpanIds;
```

###### Returns

[`SpanIds`](#spanids)

#### Methods

##### generateSpanId()

```ts
readonly generateSpanId(): string;
```

Called by the tracer provider for each new span.

###### Returns

`string`

##### generateTraceId()

```ts
readonly generateTraceId(): string;
```

Called by the tracer provider for each new trace.

###### Returns

`string`

##### use()

```ts
use<T>(next, start): T;
```

**`Internal`**

Runs `start` with these ids next in line. A tracer asks for ids before
`startSpan` returns, so no other span can take them.

###### Type Parameters

###### T

`T`

###### Parameters

###### next

`NextIds`

###### start

() => `T`

###### Returns

`T`

## Interfaces

### OpenTelemetryReaderConfig

**`Stable`**

What the OpenTelemetry reader needs: the driver, the shared hub, a tracer
provider, and the [SpanIds](#spanids) that provider was given.

#### Properties

##### discoveryIntervalMs?

```ts
readonly discoveryIntervalMs?: number;
```

How often a followed conversation asks for new run streams. Defaults to 1s.

##### driver

```ts
readonly driver: StorageDriver;
```

##### hub

```ts
readonly hub: StreamHub;
```

##### ids

```ts
readonly ids: SpanIds;
```

The same object the provider has as its `idGenerator`.

##### maxAgeMs?

```ts
readonly maxAgeMs?: number;
```

A span that ended longer ago than this is not sent, in milliseconds.
Defaults to one hour. It stops a reader added to an existing database from
sending every run the database holds.

##### now?

```ts
readonly now?: () => number;
```

Injectable so a test gets fixed timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### onError?

```ts
readonly onError?: (error, stream?) => void;
```

Called when a stream stops advancing, and when the provider throws.

###### Parameters

###### error

`unknown`

###### stream?

[`StreamId`](whorl/log.md#streamid)

###### Returns

`void`

##### reader?

```ts
readonly reader?: string;
```

The name checkpoints are saved under. Defaults to `opentelemetry`.

##### revealErrorMessages?

```ts
readonly revealErrorMessages?: boolean;
```

Whether a failed span carries the error's message beside its code.
Defaults to false, because a message can quote content, such as the start
of a reply that was not valid JSON or whatever a tool put in its error.

##### revealTags?

```ts
readonly revealTags?: ReadonlySet<"user-content" | "model-output" | "internal" | "tool-io" | "secret">;
```

Which kinds of tool content may leave, by content tag. Defaults to none.
With `tool-io`, a tool call's span carries its arguments and its result. A
part goes out only when every one of its tags is listed, and a part with no
tags never does.

##### sample?

```ts
readonly sample?: (traceId) => boolean;
```

Keeps or drops whole traces by Whorl's trace id. Defaults to keeping every
one. `sampleRate` from `@rharvey/whorl/diagnostics/advanced` makes one from
a fraction. The provider's own sampler is asked as well.

###### Parameters

###### traceId

[`TraceId`](whorl/events.md#traceid)

###### Returns

`boolean`

##### tracerProvider

```ts
readonly tracerProvider: TracerProvider;
```

Where spans go. The host builds it with its own exporter, processor and
resource, and with `ids` as its `idGenerator`. The host also flushes it
and shuts it down, after it stops this reader.

## Variables

### GENAI\_CONVENTIONS\_VERSION

```ts
const GENAI_CONVENTIONS_VERSION: "0.1.0" = '0.1.0';
```

**`Stable`**

The version of the OpenTelemetry GenAI semantic conventions the spans
follow. OpenTelemetry still marks these conventions as in development, so
attribute names may change with a later version.

## Functions

### createOpenTelemetryReader()

```ts
function createOpenTelemetryReader(config): Projection;
```

**`Stable`**

Creates the OpenTelemetry reader. It follows each conversation's runs and
sends one span per run, model call and tool call, named and labelled by the
OpenTelemetry GenAI semantic conventions.

It never slows a run. It reads what the run already wrote, and hands each
finished span to the provider without waiting for it to be sent.

#### Parameters

##### config

[`OpenTelemetryReaderConfig`](#opentelemetryreaderconfig)

#### Returns

[`Projection`](whorl/log.md#projection)
