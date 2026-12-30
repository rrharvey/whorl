# `@rharvey/whorl/events`

The event envelope, the identifiers it carries, content parts, and content tags.

Nothing here emits or stores events. This package holds the parts that have to be settled
before the first event is written, because events are never edited afterwards.

## The consumer contract

These are promises to your code. They are what lets Whorl add event types and fields without
breaking you, so they are written down here rather than left to be inferred.

Read them as obligations in both directions. Whorl promises not to break the shape you read.
You promise to read it the way described below.

### Ignore what you do not recognize

**Unknown event types are legal. Unknown fields are legal.** Skip them and carry on.

This is the whole reason the framework can grow. Adding a type or an optional field is never
a breaking change, so additions keep happening. Reject the unknown and every addition becomes
a major version, which in practice means additions stop.

`parseEnvelope` honors this. It checks the envelope and returns **the same object it was
given**, never a rebuilt copy. Rebuilding would silently drop any field a newer producer
added, which is the one thing must-ignore promises will not happen.

`decodeEvent` is the same check with the bytes read first. It never throws. Bytes that are
not JSON come back as issues, so one unreadable record cannot stop a reader folding past it.

### Deduplicate on `id`

**Delivery is at-least-once. The event `id` is your deduplication key.**

Duplicates are expected, not exceptional. Two sources produce them. A retry redelivers an
event you already have. And an eager echo delivers a durable event's copy on the transient
channel before its durable write lands, carrying the same `id` and the same payload.

A sink that double-counts on a retry or an echo is a consumer bug. It is not a delivery bug,
and the framework will not stop it happening.

### Tolerate a `causedBy` that points at nothing

**`causedBy` may name an event you never receive.** Handle it, do not crash on it.

Cause and effect cross streams, but the no-gaps guarantee holds only inside one stream. So a
pointer to an event that never became durable is legal. It is also a signal worth surfacing:
it usually means a tail was lost.

## Three conditions on those promises

### `ev` is the one exception to must-ignore

`ev` is the envelope version. It says which rules read the record, as opposed to `v`, which
says what shape one payload is.

**A reader that meets an `ev` above its own must refuse the record.** It must not skip the
field and guess.

Scope is worked out from whether `runId` is present. If that ever changes, a reader using the
old rule misreads all of history with no error to show for it. Refusing is the only safe
answer, and it is why the field rides on every event.

### Transient events may be dropped or coalesced

Events with `durability: 'transient'` never enter the durable log. The channel carrying them
is allowed to drop them. That is safe because there are only two kinds:

- **A delta is redundant.** It is a piece of text or of a tool's arguments, and a later durable
  event carries the whole.
- **Progress is advisory.** `run.progress` is a hint from the host's code about work that is
  still going on. No later event repeats it, and nothing depends on it.

**Never build state from transient events.** Build it from durable
ones, and treat the transient channel as a way to show progress sooner.

Deltas order locally only. Each carries `anchorId`, naming the model request or tool call
being streamed, and `deltaIndex`, counting from 0 per anchor. A gap in `deltaIndex` means
coalescing or a drop, both legal. Progress carries `index`, counting from 0 per run.

### Echoes are provisional until the durable copy lands

An eager echo is not yet a fact. A crash after the echo and before the flush orphans it: you
heard about an event the durable log never recorded.

Render on echoes if you want responsiveness. **Reconcile on reconnect.** Only the durable copy
is a fact.

## Reading the design

The arguments behind all of this live in [`docs/`](../../docs). The envelope and
the versioning rules are in [`event-types.md`](../../docs/event-types.md), whose
[four rules](../../docs/event-types.md#four-rules-for-reading-events) section is this contract's reasoning.
