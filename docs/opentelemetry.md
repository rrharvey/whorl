# Sending runs to OpenTelemetry

<!-- covers: packages/opentelemetry/src/** -->

If your app already sends traces to a service such as Grafana, Honeycomb or Datadog,
`@rharvey/whorl-opentelemetry` puts your agent's work there too. You can open a slow web request and
see the model calls and tool calls inside it, with how long each took, the tokens it used, and
whether it failed.

**No messages leave by default.** Only names, ids, times, token counts and error codes go out. A
tool's arguments and results go out only if you ask. A tracing service is often another company's,
and deleting a conversation in Whorl doesn't delete it there.

If you don't use a tracing service, [diagnostics](./diagnostics.md) writes to a file.

## How it fits in

OpenTelemetry is the common standard for this kind of data. It calls each timed piece of work a
span. Whorl names its spans by OpenTelemetry's own rules for AI, so a service with a special view
for agents can use it.

Your agent doesn't change, and never waits for this. The package reads the [log](./event-log.md)
after the fact and saves its place, so a restarted server sends what finished while it was down.

You set up the OpenTelemetry side with its own packages and hand it to Whorl. One setup can serve
the rest of your app as well.

## Setting it up

```sh
pnpm add @rharvey/whorl-opentelemetry @opentelemetry/api \
  @opentelemetry/sdk-trace @opentelemetry/resources @opentelemetry/exporter-trace-otlp-http
```

Build a tracer provider, the object that receives spans and sends them on:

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

Then add the reader to your server's [projections](./hosting.md#metrics-audit-and-tracing):

<!-- docs-check setup
import { createHttpHost, type HttpHostOptions } from '@rharvey/whorl/http'
import type { OpenTelemetryReaderConfig, SpanIds } from '@rharvey/whorl-opentelemetry'
declare const options: Omit<HttpHostOptions, 'projections'>
declare const ids: SpanIds
declare const tracerProvider: OpenTelemetryReaderConfig['tracerProvider']
-->

```ts
import { createOpenTelemetryReader } from '@rharvey/whorl-opentelemetry'

const host = createHttpHost({
  ...options,
  projections: (log) => [
    createOpenTelemetryReader({ ...log, tracerProvider, ids, onError: console.error }),
  ],
})
```

**Pass the same `ids` to both.** The reader stops with an error if the provider makes ids of its
own. When your server shuts down, close the host first, then call `tracerProvider.shutdown()` to
send what is waiting.

It works with versions 2 and 3 of the OpenTelemetry SDK. The example uses version 3.

## What you see

```text
invoke_agent weather
├─ chat claude-sonnet-5
├─ execute_tool get_forecast
└─ chat claude-sonnet-5
```

One run is one trace. A request with a `traceparent` header puts the run inside its caller's trace.
A run that waits for a person is one long span, wait included. A tool call that was declined has no
span, because it never ran.

| Span       | What it holds                                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| Every span | `gen_ai.operation.name`, `gen_ai.conversation.id`, `gen_ai.agent.name`, `whorl.run.id`                           |
| Run        | `whorl.tenant.id`, `whorl.principal.id`, `whorl.run.kind`, `whorl.run.parent_id`, `whorl.run.pauses`, all tokens |
| Model call | `gen_ai.provider.name`, `gen_ai.request.model`, its settings, finish reason, tokens, `whorl.model.retries`       |
| Tool call  | `gen_ai.tool.name`, `gen_ai.tool.call.id`, `whorl.tool.is_error`, `whorl.tool.fulfilled_by`                      |
| A failure  | `error.type`, with Whorl's error code                                                                            |

- **Input tokens include cached ones** here, by OpenTelemetry's rule.
  [Whorl's metrics](./metrics.md) count them apart.
- **A run the user stopped isn't an error.** It has `whorl.cancelled`.
- **There is no cost.** That is in metrics.

## Choosing what goes out

- **Tool arguments and results:** set `revealTags: ['tool-io']`.
- **Error messages:** set `revealErrorMessages`. They can quote content.
- **Messages and prompts:** never sent, and no setting changes that.
- **A share of the runs:** pass `sample: sampleRate(0.1)`, from
  `@rharvey/whorl/diagnostics/advanced`, for one in ten.

## Things to know

- A crash can lose the last few spans. The log still has the run.
- Spans older than an hour aren't sent, so turning this on doesn't send your whole history. Change
  that with `maxAgeMs`.
- Leave this reader out of the list
  [a deletion waits for](./deleting-a-conversation.md#the-readers-to-wait-for).
- OpenTelemetry's rules for AI are still changing. This package follows version 0.1.0.

The reasons are in [record 0072](./decisions/0072-opentelemetry-is-a-reader-in-its-own-package.md).
