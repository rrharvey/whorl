# 0038. Untagged content is sensitive, and tags say what content is

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`content-parts.md`.

## Context

Every piece of content in an event carries a list of tags. Readers such as the client,
the dev tools, diagnostics and audit decide what to show from those tags. The rule for
content with no tags had to be set before the first event was stored, because events are
permanent.

## Decision

- Content with no tags is treated as sensitive, and every reader withholds it.
- Five tags ship with Whorl, and Whorl stamps them when it writes an event. A host may
  change a tag only toward more restrictive.
- A tag says what the content is, such as `internal`. It never says who may see it.
- Content tagged `secret` keeps its size and a keyed hash, and Whorl drops the value
  before the write. Assembly puts a fixed marker in its place, worded by Whorl.

## Consequences

- Hiding too much from old records can be fixed later. Leaking it cannot.
- A user's screen can still show their own message, because Whorl tags it as it writes.
- Who may see what lives in each reader's policy, which can change without touching a
  record.

## Options rejected

- **Show untagged content by default.** Every untagged event would leak to the least
  trusted reader, with no way to take it back.
- **Tags that name who may see content,** such as `hide-from-client`. A permanent record
  would carry a rule that changes next quarter.
- **Let the host word the secret marker.** The recorded request hash would then depend on
  host text, and a rebuild could not reproduce it.
