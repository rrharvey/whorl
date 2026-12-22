# @rharvey/whorl-opentelemetry API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rharvey/whorl-opentelemetry.md) has the full comments.

Entries whose names end in `/advanced` hold the advanced exports, which may change in any
minor release. Every other entry holds stable exports, which keep their shape until the next
major release.

- function `createOpenTelemetryReader(config: OpenTelemetryReaderConfig): Projection`: Creates the OpenTelemetry reader.
- const `GENAI_CONVENTIONS_VERSION: "0.1.0"`: The version of the OpenTelemetry GenAI semantic conventions the spans follow.
- interface `OpenTelemetryReaderConfig`: What the OpenTelemetry reader needs: the driver, the shared hub, a tracer provider, and the SpanIds that provider was given.
- class `SpanIds`: The id generator to give an OpenTelemetry tracer provider, so that Whorl's spans carry ids worked out from the log.
