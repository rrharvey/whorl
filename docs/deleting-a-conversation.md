# Deleting a conversation

<!-- covers: packages/whorl/src/conversation/destroy.ts packages/whorl/src/log/gate.ts packages/whorl/src/eval/erasure.ts packages/devtools/src/deletion.ts -->

Deletion is where "the [log](./glossary.md#log) is forever" collides with "someone asked us to erase their
data." So it takes more than a `DELETE` statement. Deletion happens in two steps. The
mark hides the [conversation](./glossary.md#conversation) immediately, which keeps the promise the person actually
cares about. The destroy step physically erases it later, and it waits until every
registered view of the log has read past everything being deleted. The gap between the
two steps exists to protect the audit trail: audit reads the log like any other reader,
readers lag, and an immediate physical delete could destroy records a lagging audit
reader had not captured yet.

What survives destruction: audit's own copy of the deletion mark, kept in a store built
to outlive the conversation, with stand-in IDs and no names or emails in it.

This page assumes the mental model from [`event-log.md`](./event-log.md): one log,
[projections](./glossary.md#projection) reading it.

## Step 1: Mark

The conversation writer appends one [event](./glossary.md#event), `conversation.deletion.marked`, to the
conversation's own stream. The moment it lands, the content is invisible to users and
never enters a model prompt again. The mark also freezes the conversation: the [writer](./glossary.md#writer)
refuses every later write, and no run may start or resume. Without the freeze, the
stream would keep growing and step 2 would never catch up.

## Step 2: Destroy

The driver physically removes the content, the [blobs](./glossary.md#blob), and the log records. But first,
every registered projection has to confirm it has read past everything being deleted.
Every [stream](./glossary.md#stream) under the conversation counts, because a [run](./glossary.md#run)'s own stream holds most of
what audit wants.

Destruction waits on the slowest reader's **checkpoint**, its saved bookmark of how far
through the log it has read. A reader that never saved a bookmark counts as "has not
read it yet," never as "does not care."

## Deleting from the dev tools

The dev tools run both steps back to back. The conversation header's Delete button asks
first, then marks the conversation with reason `user-request` and destroys it as soon as
every reader has read past the mark. `whorl conversations delete <id>` does the same
from the CLI, and `whorl conversations destroy` tries again for every conversation that
is still marked. `whorl health` lists them.

The register the dev tools pass is the host's `readers` option, from `createAgent` or the
dev tools config. When the host names none, it is every reader that has saved a place on
any stream in the database, so a reader nobody listed still holds the deletion up. A
reader that has never saved a place is not seen, and one the host has retired keeps
holding deletions up until the host names the readers it still runs. An empty list
waits for none. [`devtools.md`](./devtools.md#deleting-a-conversation)
has the screen and the commands.

## The details

- **A deadline changes the label, and nothing else.** You can tell step 2 how long to
  wait. When the deadline passes, the outcome reports "overdue" instead of "behind,"
  naming the readers that hold the gate. Nothing gets destroyed past a lagging reader,
  because the hole that would leave can never be refilled: the records you would rebuild
  from are the records being destroyed. If you truly want to proceed, you unregister the
  reader. A person makes that call on purpose. A timeout never makes it as a side
  effect. The clock starts at the mark, because that is when the obligation began.
- **Nothing schedules step 2. A [host](./glossary.md#host) asks for it.** Forgotten deletions still surface:
  listing a [tenant](./glossary.md#tenant) (one customer's isolated space) reports every mark still standing and
  how long each has waited, so "did a deletion get stuck?" always has an answer. When to
  ask is the host's call, like every other schedule in the framework.
- **Destruction writes no event.** It removes every stream in the conversation,
  including the stream that would need to hold the record. What survives: audit's copy
  of the mark, and the tombstone the driver keeps so the destroyed streams can never
  come back. The trail proves a deletion was requested and names who asked for it. The
  bytes being gone follows mechanically from the gate.
- **Audit keeps stand-in IDs, never identities.** Audit records identify actors by
  host-issued stand-in IDs. For the arguments and result of a tool call they keep a size and
  a hash, never the content. The hash is a plain one unless the content was tagged `secret`,
  so a short, guessable value can be found by hashing guesses
  ([`content-parts.md`](./content-parts.md#keyed-hashes)). When someone asks for their
  data to be deleted, the host starts by deleting its own mapping from stand-in ID to
  person. Nobody edits audit records. What survives is still a per-person trail under a
  stand-in ID.
- **Eval datasets never hold up a deletion.** A dataset case copies the content it needs
  at capture time. A regression suite survives the conversation it came from, and no
  lagging dataset store keeps a deleted person's bytes alive.
- **A destroyed conversation takes no new streams.** The driver refuses to open one, and
  refuses a blob, because the tombstones on the conversation's other streams answer for
  a stream that never existed. A run that starts after the destroy cannot put records
  back.
- **The destroy step calls the host's erasers after the streams are gone.** A store that
  copied content out of the log, such as a host recorder, goes in `erasers`, and each one
  removes its rows for the conversation. The outcome's `erased` says how many rows each
  removed, or the error one threw, and one failure does not stop the rest. Calling the
  destroy step again on a conversation already gone runs the erasers again, so a retry
  finishes what a failed one left. The metrics and audit stores keep their rows, because
  those hold no content ([`host-records.md`](./host-records.md)).
- **Blob cleanup is the destroy step itself.** Every blob address starts with the
  conversation it belongs to, so destroying the conversation removes its blobs in the
  same stroke.
