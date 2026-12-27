# Sending runs to OpenTelemetry

<!-- covers: packages/opentelemetry/src/** -->

If your application already sends traces to a service such as Grafana, Honeycomb or
Datadog, `@rharvey/whorl-opentelemetry` puts your agent's work there too. Each
[run](./glossary.md#run) becomes a trace you can open beside the web request that started
it. It shows every model call and tool call, how long each took, how many tokens it used,
and whether it failed.

OpenTelemetry is the common standard for this data. It calls each timed piece of work a
span, and most tracing services accept its spans. The package names its spans by
OpenTelemetry's own rules for AI work, so a service with a view for AI agents can fill
that view from Whorl.

The package reads the [log](./glossary.md#log), so a run never waits for it and an agent
needs no change to use it. It saves its place, so a restarted server sends what finished
while it was down.

**No content leaves by default.** A span carries names, ids, times, token counts and
error codes. It never carries a message or a prompt. The arguments and results of tool
calls go out only when you ask for them, because a tracing service is often another
company's and Whorl cannot delete anything from it.

You choose where the spans go and how they are sent. You build the OpenTelemetry side
with OpenTelemetry's own packages, and hand it to Whorl. Any exporter works, and the same
setup can serve the rest of your application. For errors and streamed text in a file of
your own, use [diagnostics](./diagnostics.md) instead.

## Setting it up

Install the package, with OpenTelemetry's tracer and an exporter:

```sh
pnpm add @rharvey/whorl-opentelemetry @opentelemetry/api \
  @opentelemetry/sdk-trace @opentelemetry/resources @opentelemetry/exporter-trace-otlp-http
```

Build a tracer provider, the OpenTelemetry object that receives spans and sends them on:

```ts partial
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { SpanIds } from '@rharvey/whorl-opentelemetry'

const ids = new SpanIds()
const tracerProvider = new TracerProvider({
  resource: resourceFromAttributes({ 'service.name': 'notes' }),
  idGenerator: ids,
  // Sends to OTEL_EXPORTER_OTLP_ENDPOINT, or to localhost:4318 when that is unset.
  spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
})
```

Then give it to the reader, with the storage driver and `StreamHub` your
[host](./glossary.md#host) already has:

<!-- docs-check setup
import type { TenantId } from '@rharvey/whorl/events'
import type { ConversationId } from '@rharvey/whorl/events'
import type { StorageDriver, StreamHub } from '@rharvey/whorl/log'
import type { OpenTelemetryReaderConfig, SpanIds } from '@rharvey/whorl-opentelemetry'
declare const driver: StorageDriver
declare const hub: StreamHub
declare const ids: SpanIds
declare const tracerProvider: OpenTelemetryReaderConfig['tracerProvider']
declare const tenantId: TenantId
declare const conversationId: ConversationId
-->

```ts
import { createOpenTelemetryReader } from '@rharvey/whorl-opentelemetry'

const spans = createOpenTelemetryReader({
  driver,
  hub,
  tracerProvider,
  ids,
  onError: (error) => console.error('OpenTelemetry reader', error),
})

// On every request that touches the conversation. A repeat call does nothing.
await spans.followConversation({ tenantId, conversationId })
```

- **Pass the same `ids` to both.** The reader works out each span's id from the ids in the
  log, and the provider has to use them. The reader stops with an error on the first run
  when the provider makes ids of its own. Spans from the rest of your application still
  get random ids, so one provider can serve everything.
- **Follow each conversation your server handles.** A run sends nothing until its
  [conversation](./glossary.md#conversation) is followed.
  [Hosting](./hosting.md#metrics-audit-and-tracing) covers when to let go of one.
- **Shut down in order.** Call `spans.stop()` first, then `tracerProvider.shutdown()`,
  which sends what is still waiting.

The package needs only `@opentelemetry/api`, and works with versions 2 and 3 of the
OpenTelemetry SDK. The example uses version 3. In version 2 the provider is
BasicTracerProvider, and NodeSDK takes `idGenerator` in both.

## What you see

One run makes one trace:

```text
invoke_agent weather
├─ chat claude-sonnet-5
├─ execute_tool get_forecast
└─ chat claude-sonnet-5
```

A span is sent when its work ends. The run's own span comes last, so a long run shows its
calls first.

- **A [sub-run](./glossary.md#sub-run)**, such as a [compaction](./glossary.md#compaction),
  sits inside the run that started it.
- **A request with a `traceparent` header** joins its caller's trace, because the
  [HTTP host](./hosting.md) keeps the trace id from that header.
- **A run that pauses**, for an approval or a tool in the browser,
  stays one span, whichever machine finishes it. The span includes the wait.
- **A tool call that was denied** has no span, because the tool never ran.

## What a span holds

Every span carries the conversation id, the run id and the agent's name. The names below
that start with `gen_ai` come from OpenTelemetry's rules for AI work, and the ones that
start with `whorl` are Whorl's own.

| Span         | Attributes                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Every span   | `gen_ai.operation.name`, `gen_ai.conversation.id`, `gen_ai.agent.name`, `whorl.run.id`                                      |
| Run          | `whorl.tenant.id`, `whorl.principal.id`, `whorl.run.kind`, `whorl.run.parent_id`, `whorl.run.pauses`, total tokens          |
| Model call   | `gen_ai.provider.name`, `gen_ai.request.model`, the model settings, `gen_ai.response.finish_reasons`, `whorl.model.retries` |
| Its tokens   | `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, cached and reasoning tokens                                      |
| Tool call    | `gen_ai.tool.name`, `gen_ai.tool.call.id`, `whorl.tool.is_error`, `whorl.tool.fulfilled_by`                                 |
| A failed one | `error.type`, holding Whorl's error code                                                                                    |

- **Input tokens include cached ones.** That is OpenTelemetry's rule. Whorl's own
  [metrics](./metrics.md) count the two apart, so the numbers differ when a cache was used.
- **A cancelled run is not an error.** Somebody pressed stop, so its span has
  `whorl.cancelled` and does not count toward an error rate.
- **There is no cost.** Whorl works out cost from a price sheet, in
  [metrics](./metrics.md).

## What stays out

Three things can carry a user's words. Each is off, or never sent:

- **Messages, prompts and replies are never sent.** No setting sends them. The
  [dev tools](./devtools.md) show them from your own database.
- **Tool arguments and results** are sent when you list their
  [content tags](./event-types.md#what-every-event-carries) in `revealTags`. With `tool-io`, a tool call's span
  carries both. A piece of content goes out only when every tag on it is listed, so adding
  `tool-io` does not send a result that is also tagged `internal`.
- **Error messages** are sent when you set `revealErrorMessages`. A message can quote
  content, such as the start of a reply that was not valid JSON. The error code is enough
  to count and alert on.

[Tenant](./glossary.md#tenant) and [principal](./glossary.md#principal) ids do go out. They
are stand-in ids, and only your host maps one to a person. An agent or tool name goes out
as you wrote it.

**Deleting a conversation cannot reach your tracing service.** Set a short retention there.
This reader keeps nothing of its own to erase, so leave it out of the
[readers a deletion waits for](./deleting-a-conversation.md#the-readers-to-wait-for).

## Sending fewer

`sample` keeps or drops whole runs by trace id. `sampleRate` makes one from a fraction, and
gives diagnostics and spans the same answer for the same run:

<!-- docs-check setup
import type { StorageDriver, StreamHub } from '@rharvey/whorl/log'
import { createOpenTelemetryReader, type OpenTelemetryReaderConfig, type SpanIds } from '@rharvey/whorl-opentelemetry'
declare const driver: StorageDriver
declare const hub: StreamHub
declare const ids: SpanIds
declare const tracerProvider: OpenTelemetryReaderConfig['tracerProvider']
-->

```ts
import { sampleRate } from '@rharvey/whorl/diagnostics/advanced'

const spans = createOpenTelemetryReader({
  driver,
  hub,
  tracerProvider,
  ids,
  sample: sampleRate(0.1), // one run in ten
})
```

A sampler on the tracer provider works too, and both have to say yes.

## Restarts and old runs

The reader saves its place in the log as a [checkpoint](./glossary.md#checkpoint). After a
restart it carries on from there once the conversation is followed again.

- **A span can be lost.** The reader hands a finished span to the provider and moves on. A
  crash before the provider sends it loses that span. The log still has the run.
- **A span older than an hour is not sent.** Otherwise the first follow of an old
  conversation would send its whole history. Change the limit with `maxAgeMs`.
- **Two servers that follow one conversation send its spans twice.** Both copies have the
  same ids, and whether they show once depends on your tracing service. Follow a
  conversation only on the server that is running it.

## The version of the conventions

OpenTelemetry's rules for AI work are still in development, so names can change between
their versions. The package follows version 0.1.0, exported as
`GENAI_CONVENTIONS_VERSION`, and every span names that version in its schema URL.

The package departs from those rules in one place. They ask for tool arguments and results
as structured values, and the package sends JSON text, because version 2 of the SDK drops a
structured value.

## Decisions behind this page

- [0072](./decisions/0072-opentelemetry-is-a-reader-in-its-own-package.md): OpenTelemetry is
  a reader of the log, in a package of its own.
- [0019](./decisions/0019-sample-by-trace-and-keep-every-fault.md): sample by trace, and keep
  every fault.
