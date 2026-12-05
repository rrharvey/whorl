# 0020. Diagnostics sends the shape of content, never the content

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`diagnostics-sampling.md`.

## Context

Diagnostics has the loosest delivery promise of any reader of the log. It also has the
least-known destination. The client's trust level is known, so the client can filter by
tag. A diagnostics destination is host code that usually sends data to another machine,
often one that another company runs.

## Decision

Diagnostics describes each content part by its media type, size, hash, and tags. It
never sends the part's bytes, a resolved reference, or its `preview`. Severity comes
from the event type in the diagnostics package. No event records a severity.

## Consequences

- No configuration value can send user messages to a third party.
- A host that truly needs content in its diagnostics writes a destination that reads the
  log itself. The decision then sits in host code, where a security review can see it.
- `preview` needs the most care. It is typed as an optional debugging aid and looks like
  metadata, but it holds content.
- The severity mapping can change in a point release, because no stored event depends
  on it.

## Options rejected

- **A configuration flag that reveals content.** It would be one edit away from sending
  user messages to an outside service.
- **A severity field on every event.** Severity is one reader's concern. Writing it into
  permanent events would tie that reader to the log's format.
