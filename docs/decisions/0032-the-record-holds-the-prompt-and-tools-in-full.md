# 0032. The context record holds the prompt and the tools in full

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`context-record.md`.

## Context

A rebuild of a past request needs the system prompt and the tool schemas, because both
are part of the bytes sent. The record could hold a version string for each and leave
the text to a registry, or hold the text itself.

## Decision

`context.assembled` holds the system prompt text and each tool's name, description and
input schema. To keep the record small, it writes them in full on a run's first step, on
every change, and every N steps, with a hash-and-position pointer between. A change is
detected by hash. `systemPromptVersion` and `toolSchemaVersions` stay, to answer "which
release was this" without comparing text.

The general rule: settings that change the rendered bytes go in the record. Settings that
only change which messages survive stay out, because their effects are recorded as
deviations.

## Consequences

- A rebuild needs nothing from outside the log.
- An edited schema is recorded even if nobody bumped its version.
- A recorded prompt is a lasting copy of whatever it contains. A credential templated
  into a prompt stays in the log and in any eval case taken from it.

## Options rejected

- **A version string only.** A host that templates a user name, a tenant or a date into
  its prompt would have to bump the version on every change. When it forgets, nothing
  fails until a hash will not verify months later, with no way to tell whether the log or
  the template is wrong.
