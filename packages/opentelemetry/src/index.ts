/**
 * Sends Whorl's runs to OpenTelemetry.
 *
 * `createOpenTelemetryReader` follows the log and turns each run, model call
 * and tool call into a span, using the names in the OpenTelemetry GenAI
 * semantic conventions. The host supplies the tracer provider, so spans go
 * wherever the host's exporter sends them.
 *
 * Spans carry names, timings, token counts and outcomes. They carry no prompt,
 * reply or tool data unless the host lists the content tags that may leave.
 *
 * @packageDocumentation
 */

export { GENAI_CONVENTIONS_VERSION } from './conventions.js'
export { SpanIds } from './ids.js'
export { createOpenTelemetryReader, type OpenTelemetryReaderConfig } from './reader.js'
