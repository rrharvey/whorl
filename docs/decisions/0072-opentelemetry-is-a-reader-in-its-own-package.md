# 0072. OpenTelemetry is a reader of the log, in its own package

**Status:** accepted. Recorded on 2026-12-22, when `@rharvey/whorl-opentelemetry` was added
for [#113](https://github.com/rrharvey/whorl/issues/113).

## Context

Teams that already run a tracing service want an agent's runs in it, beside their other
traces. OpenTelemetry is the standard those services accept, and it has draft conventions
for AI work. A host could build spans from diagnostics records, but every host would write
the same mapping.

## Decision

A package of its own holds a [projection](../glossary.md#projection) that turns each run, model
call and tool call into a span.

- **It reads the log.** The turn loop does not change, and a run never waits on tracing.
- **Ids are hashes of log ids.** A restarted reader, a second machine and a sub-run's own
  stream all reach the same span id, so parents and children join up with nothing shared.
- **It saves its place.** A restart sends what finished meanwhile. An age limit of an hour
  stops a new reader from sending a whole database.
- **The host builds the tracer provider.** The package depends only on
  `@opentelemetry/api`, so the exporter and the SDK version are the host's choice.
- **Content is off.** Tool content goes out only by tag. Error messages have their own
  switch, because a message can quote content and carries no tags.

## Consequences

- The host has to give the provider the package's id generator. The reader fails with a
  message that says so when it does not.
- A span appears when its work ends, so a run in progress shows only its finished calls.
- The conventions are still in development. A later version may rename attributes.

## Options rejected

- **Spans made inside the turn loop.** A run paused on one machine and finished on another
  has no live span to end, and tracing code would sit in the loop.
- **A sink for diagnostics.** Diagnostics keeps no place in the log, so a restart would lose
  every run it missed.
- **Putting it in the core package.** The core has no outside dependency.
- **Shipping an exporter.** It would tie each Whorl release to one SDK version.
