# 0044. A strict tool's schema is checked for closed objects when it is defined

**Status:** accepted. Recorded on 2026-12-05, when tools gained `strict`.

## Context

A provider's strict mode guarantees that a tool call's arguments match the tool's input
schema. Anthropic's Messages API offers it as `strict: true` on a tool. Some newer
models also refuse a forced tool call, and strict mode with `auto` is how a host keeps
the guarantee a forced call gave.

Until now Whorl never looked inside an input schema. It handed the schema to the
provider and hashed it, and checking it would have meant tracking a spec Whorl does not
own. A strict schema has rules, though, and a schema that breaks them makes the provider
refuse every request that offers the tool. The host finds out mid-conversation.

## Decision

A tool declaration takes `strict?: boolean`. The record states it, and a renderer sends
it, only when it is true. A tool that never set it sends and records the same bytes it
did before.

When a tool is strict, `toolRegistry` and `parseToolDeclaration` check one rule: every
object in the schema sets `additionalProperties: false`. A tool that breaks it is a
startup error that names where the open object sits. Whorl checks no other rule of
strict mode.

## Consequences

- The commonest mistake fails when the agent is defined, never during a turn.
- `defineAgent` gets the check for free, because it builds a registry.
- The other limits of strict mode, such as refusing `minimum` or `maxLength`, still fail
  at the provider. The provider names the keyword, so the error is clear, but it comes
  later.
- Whorl still never validates a call's arguments at run time. With `strict`, the
  provider does it.

## Options rejected

- **Check no schema at all.** The open object is the mistake every provider's strict
  mode refuses, and finding it at startup costs one walk over the schema.
- **Check every rule of Anthropic's strict mode.** The keyword limits differ between
  providers and change over time. Whorl would be tracking a spec it does not own.
- **Validate arguments against the schema at run time.** The provider already
  guarantees them on a strict tool. On a loose tool, the tool's own code is the right
  place to check what it needs.
- **Write `strict: false` when a tool is not strict.** A key set to `false` is still
  bytes, and it would move the rendered hash of every host with tools.
