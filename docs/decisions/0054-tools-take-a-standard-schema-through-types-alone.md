# 0054. Tools take a Standard Schema, through types alone

**Status:** accepted. Recorded on 2026-12-20, when `tool()` began taking a Standard Schema as `inputSchema`.

## Context

A tool's `inputSchema` was plain JSON Schema, and `run` got its arguments as an untyped
record. Nothing checked them unless the provider enforced `strict`. Teams that use Zod,
Valibot or ArkType write a schema once and expect typed, checked arguments from it.

## Decision

`tool()` and `clientTool()` take either plain JSON Schema or any schema that implements
Standard Schema together with its JSON Schema extension. Whorl writes the few types the
standard defines into `whorl-agent` itself, so neither a schema library nor the
standard's own package is a dependency. The JSON Schema the model is sent comes from the
schema's `jsonSchema.input` converter, in draft 2020-12, without its `$schema` key. A
server tool checks each call's arguments with the schema's `validate` before `run`, and a
failed check answers the model with an error result that says what was wrong.

## Consequences

- `run`'s arguments take the schema's output type, defaults filled in.
- The declaration still holds plain JSON Schema, so the context record, rebuilds and the
  dev tools see no change.
- A hand-written type argument such as `tool<Db>(...)` stops TypeScript from inferring
  the schema's type. A tool with a schema types its host value by annotating `context`.
- A library that implements only the validating half of the standard is refused when
  the tool is built, with a message naming the library.

## Options rejected

- **Depending on Zod.** It would tie every host to one library and its release cycle.
- **Converting schemas to JSON Schema inside Whorl.** Each library has its own types to
  walk, and the libraries already ship the converter the standard names.
- **Depending on `@standard-schema/spec`.** It holds only types, and the dozen lines
  Whorl needs are simpler to own than one more package to keep in step.
