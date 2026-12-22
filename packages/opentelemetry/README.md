# @rharvey/whorl-opentelemetry

Sends the work of a [Whorl](https://www.npmjs.com/package/@rharvey/whorl) agent to
OpenTelemetry. Each run becomes a trace in the tracing service you already use, with a span
for every model call and tool call. Names follow OpenTelemetry's GenAI conventions, version
0.1.0, which are still in development.

- **It never slows a run.** It reads the log after the fact.
- **No content leaves by default.** Messages and prompts are never sent. Tool arguments,
  tool results and error messages go only when you turn them on.
- **It works with your own setup.** You bring the tracer provider and exporter, on version 2
  or 3 of the OpenTelemetry SDK.

```sh
pnpm add @rharvey/whorl @rharvey/whorl-opentelemetry @opentelemetry/api \
  @opentelemetry/sdk-trace @opentelemetry/exporter-trace-otlp-http
```

```ts partial
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { createOpenTelemetryReader, SpanIds } from '@rharvey/whorl-opentelemetry'

const ids = new SpanIds()
const tracerProvider = new TracerProvider({
  idGenerator: ids, // the same object the reader gets
  spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
})

// `driver` and `hub` are the ones your host already has.
const spans = createOpenTelemetryReader({ driver, hub, tracerProvider, ids })
await spans.followConversation({ tenantId, conversationId })
```

[The OpenTelemetry page](https://github.com/rrharvey/whorl/blob/main/docs/opentelemetry.md)
covers setup and what each span holds, and the
[API reference](https://github.com/rrharvey/whorl/blob/main/docs/reference/api/@rharvey/whorl-opentelemetry.md)
lists every export. Released together with the other Whorl packages under one version. MIT
License.
