# 0007. Blobs live and die with their conversation

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`event-log.md`.

## Context

A blob is a stored chunk of content, such as a large message body, kept outside the
event that refers to it. Content that nothing refers to any more should be removed. The
usual ways to find it are a scan for references, or a count of references per blob. Both
are a subsystem of their own, with their own bugs.

## Decision

Every blob address starts with the conversation it belongs to. No event outside that
conversation can refer to its blobs. Destroying a conversation removes its whole blob
namespace in the same step. Whorl never removes a blob any other way.

## Consequences

- Whorl needs no reference scan, no reference counts and no grace window.
- A crash between writing a blob and writing the event that refers to it leaves an
  orphan blob. Nothing refers to it and nothing reads it. It stays until the conversation
  is destroyed. Orphans are rare and cost a few bytes.
- Whorl cannot erase one message's content while keeping the rest of the conversation.
  Adding that would need a way to tell whether any other event still refers to a blob.

## Options rejected

- **Reference counting or scanning.** Either one is a subsystem to build and keep
  correct, to recover a few bytes.
