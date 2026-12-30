# 0084. A host record holds a model call in one small shape of its own

**Status:** accepted. Recorded on 2026-12-30, from
[#220](https://github.com/rrharvey/whorl/issues/220).

## Context

A host record had one `payload`, shown as one JSON tree. A host that recorded a model call its tool
made could only put the provider's request and response bodies there. The dev tools could not tell
what was asked from what was answered, and each provider's body looked different. A paid search had
no place for its query and its results either.

## Decision

- A record gains `input`, `output` and `modelCall`, beside `payload`.
- `modelCall` holds a request, a response, each attempt that was sent again, and a failure. The
  request is the system text, the messages, the tool names and the settings.
- A message part is text, a tool call, a tool result, or `other` with the provider's word for it.
  The kinds and field names match the parts Whorl renders. Ids are plain strings.
- Each provider package exports readers that turn its own bodies into that shape. A reader answers
  `undefined` for a body it can't read.
- The recorder keeps text only with `keepPayloads`. It always keeps the stop reason, status codes
  and retry timing.
- The dev tools draw the request under a line saying the host's code wrote it down.

## Consequences

- A record is stored as JSON, so no store's table changes.
- A host with its own table of bodies fills `modelCall` when it answers, and stores nothing new.
- A host that keeps no text still sees that a call was cut off or retried.
- An image in a host's model call shows as its type only.
- A streamed response has to be put together by the host before a reader can take it.

## Options rejected

- **Reuse the payload of `context.assembled`.** It is a recipe for rebuilding a request: a head
  node, slot members, versions and a hash. A host has a provider's body and none of those.
- **Reuse `RenderedPart` for the parts.** It needs branded ids, and its media part holds a file's
  bytes, which would bloat a record.
- **Reuse `ContentPart`, the log's part.** Every part needs a hash, a size and tags. A host would
  compute them for nothing.
- **Read provider bodies in core or in the dev tools.** Core would then know each provider's wire
  format, and a new provider would mean a change to core.
- **Keep an error's message by default.** A provider's error can quote the request it refused.
