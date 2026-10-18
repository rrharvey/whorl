# Eval datasets

A dataset is a store of test cases, and each case is one recorded exchange promoted out
of the operational log. A case holds the transcript up to the point where the run
started, the slot content its prompt held, the recorded tool answers a replay may use,
and what the run actually produced. Capture copies all of that into the dataset's own store, because log
retention is bounded and a regression suite must not be: a case that held references into
the log would age out beneath the suite that depends on it.

Copies do not dodge deletion. A sweep checks whether each case's source conversation has
been erased, and where it has, the case's copies are destroyed unless the host asserted
at capture time a reason to keep them that outlives erasure. No assertion, no capture:
the framework refuses to hold a copy of someone's content that nothing claims a reason to
hold. What counts as a valid reason is a legal question the framework does not answer.
Recording the assertion at capture means whichever answer arrives later is a filter over
existing rows, never a rebuild.

So a suite built by sampling production decays as users ask for their data to be deleted,
and that is correct behavior. Plan for it: keep the stable core of a suite synthetic or
explicitly consented, and treat production-sampled cases as a rotating group.

The replay machinery a case feeds is [`eval-replay.md`](./eval-replay.md). The
experiments that run whole datasets are [`eval-experiments.md`](./eval-experiments.md).

## What a case holds

A case is one exchange: the path up to the node the recorded run assembled its first
step against, plus everything that run appended. The entry point is the first context
record's `headNodeId`, never the message that triggered the run, because the two differ
whenever a pre-assembly hook appended something, and that message belongs in the copied
transcript.

| Field                             | Notes                                                                                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caseId`, `datasetId`, `tenantId` | Cases are immutable. A case never crosses a tenant: capture refuses a dataset in another one, the same outright refusal a replay makes              |
| `provenance`                      | Source tenant, conversation, run, and entry node; capture time and capturing principal. Recorded ids and nothing else                               |
| `basis`                           | The host's asserted reason to keep the copy, including whether it outlives erasure of the source. Capture refuses without one                       |
| `content.transcript`              | The source tree path up to the entry point, node ids stripped                                                                                       |
| `content.slots`                   | The slot members the prompt held at the entry point, in render order, copied out of the first context record                                        |
| `content.slotsChangedMidRun`      | Whether the run wrote its slot block again after that step. A case cannot carry those writes, so a replay refuses instead of sending a wrong prompt |
| `content.fixtures`                | The recorded tool call pairs a replay may answer from, sub-runs included                                                                            |
| `content.reference`               | Every message the run appended, the model's and the tools' alike, plus how it ended                                                                 |
| `content.blobs`                   | The bytes behind every blob-backed part above, keyed by content hash                                                                                |
| `sourceErasedAt`, `tombstone`     | Written when the sweep finds the source erased                                                                                                      |

**Everything erasable sits under one optional `content` field**, which is what makes
erasing a case structural instead of a rule spread over six fields: a reader that has
content has all of it, and a reader that has none cannot half-read an erased case.

**Reference outputs are not instructions.** Nothing replays them. A case that reproduces
them exactly and a case that departs are both valid runs, and which matters is a scorer's
decision. A case has no field for human-authored gold labels
([#74](https://github.com/rrharvey/whorl/issues/74)).

**The version is on the dataset, never the case.** A dataset starts at 1 and goes up by
one on every membership change, a case added or a case erased, because a score is
meaningless without the exact membership it ran over. Membership is kept as intervals, a
case belonging from the version it was added until the version it left, so "the
membership at version N" is a query, never a stored snapshot. Recording that a source was
erased is not a bump: the case is still in the dataset with the same copies, so nothing a
score ran over changed.

## The slot half of a case

**A case copies what the prompt held. It does not replay the source's operations.** The
obvious reading of "initial state," replaying the source conversation's slot operations,
was never possible: replaying needs the slot declarations, name, shape, scope, and
nothing in the record stores them. The rendered block in the first context record is the
answer instead, and it is exact for the thing that matters, because it is the members the
prompt actually had. The cost is stated instead of hidden: the block is post-budget, so a
case carries what the prompt held and never the full membership, and a variant that
raises `maxMembers` cannot recover members the recording evicted.

**A slot `ref` member stays a ref.** Resolving one into a value at capture would empty
the resolver versions the record names, and the configuration check would then read every
case-driven replay as misconfigured. A `ref` member points at host content outside the
framework, which slots pin by design, so the honest cost is that such a case is only as
reproducible as the host's resolver.

**A case's members are seeded as ordinary slot operations on the eval conversation,
written straight to its stream**, never through the writer that stages a slot write,
because that writer would re-run the resolver and pin whatever it says today, hiding the
very drift a pin exists to expose. Each seeded operation applies from the start of the
conversation, which is also the only thing that could work: the copied transcript gets
fresh node ids, so an anchor from the recording would name a node this tree does not
have.

**The declarations come from the caller, never the case.** What `maxMembers` is, which
renderer runs, who may write: that is configuration under test, and configuration is what
a variant varies. The case says what was in the slot. The request says what the slot is.
The two can disagree, so four disagreements are refused instead of producing a quietly
shorter prompt:

- a slot the case holds members for that the run does not declare
- a slot declared `run` or `local` scope, whose members would live on a stream that does
  not exist until the turn opens it
- a slot declared the other shape from the recording's, where the mismatched operation
  would be silently ignored
- a case whose run rewrote its slot block mid-run, which a case cannot carry at all

## Capture

**Fixtures copy, they do not pin.** A case takes its own copy of the content it needs at
capture, into the dataset's own store, so destroying the source conversation never waits
on a dataset and no lagging store keeps a deleted person's bytes alive. The fixture set
is the one the replay loader already builds, which drops a prior replay's own stand-ins
and misses, so a case holds the recorded pairs minus those.

**Copying blobs is nearly free**, because a blob's address is `blob:` plus the content
hash, with no conversation in it. A content part copied untouched resolves in whatever
conversation later holds those bytes under that hash, so nothing rewrites a part at
capture or at replay. The bytes travel beside the parts as their own hash-keyed list. A
`dropped` part is copied as it stands and never resolved: it says a secret was here and
was thrown away, so its absence is not a missing blob.

**Capture is all or nothing.** A blob it cannot read refuses the whole case, because a
hole would come back weeks later as a fixture miss inside a replay, which is exactly what
promoting the exchange was meant to prevent. Capture also refuses a source already marked
deleted, and checks again once the case is written, because an erasure can land while
capture is reading. On that one path the case exists, is recorded as erased, and its
copies are destroyed like any other, which beats a copy nobody knows to go back for.

**Sampled capture** is a rule over a list of recorded runs, like "one in every N
successful runs, every failed run," reusing the existing capture path. Nothing in it
holds a position or registers for anything, so a sampler that falls behind and loses a
run to destruction simply captures the next one. Capture deduplicates on the run and its
entry point, so running the rule twice writes nothing the second time.

## Deletion reaches datasets

**The sweep is a sweep, never a registration**, which is the opposite of what the design
first said. The obvious design, registering the dataset store as a reader so deletion
marks are delivered to it, is the failure this one avoids. A registered reader holds
destruction until it catches up, so a dataset that fell behind would keep a deleted
person's bytes in the log for as long as it stayed behind. There is also no name to
register: the store replays nothing and saves no position. What a sweep costs is
latency, a copy that outlives its source until the next sweep. What it buys is that a
copy can never delay an erasure. A registration also could not cover the case that
matters most. A conversation marked and destroyed before the store ever heard has no mark
left to deliver. A sweep still finds it, because a destroyed conversation reads as an
empty stream and a case is proof that stream was not always empty.

**What the sweep compares is two recorded facts**: the source is gone, and the host said
at capture whether this copy outlives that. Where the basis does not survive, the copies
are destroyed and the row, the provenance, the basis, and every score computed from the
case remain, and the dataset version bumps. A case kept under a surviving basis still
records `sourceErasedAt`, because "kept because the basis survives" and "never had an
erased source" must not be the same row. That is exactly the population a later legal
answer needs to be able to select. Whether the host's assertion was right is the legal
question, and it stays on the row with who asserted it and when.

**A case's copies live in the dataset store, never in a conversation of their own.** The
alternative reuses `putBlob` and `destroyConversation`, and it is wrong twice. Destroying
a conversation runs through the deletion gate, so a stuck audit reader would hold up an
erasure the dataset is obliged to perform. And dataset copies would show up in the
conversation listings, where a sweep sees them as ordinary conversations while the basis
justifying them sits somewhere that sweep cannot read. The driver's rule holds here too,
content half-erased is not erased, so the case row and the case's bytes go in one
transaction.

## What a plain replay copies

Mode 1, replaying from a run id, makes a copy of user content and has none of this
machinery, which is worth stating because the above makes it sound otherwise. The replay
copies the recorded transcript into its own conversation, and a fixture whose result
lived in a blob is written inline into the eval run's log. The deliberate part: that copy
is a conversation the caller named, and a conversation is the unit of deletion, so the
existing deletion mark reaches it with no new retention concept. Marking it deleted is
the caller's job.

For a case-driven replay, the eval conversation is fully derived state: the case is the
durable copy under a recorded basis, so the conversation a replay leaves behind can be
marked deleted once the scores are durable. Two things this does not reach, both
ordering. Re-scoring one specific run still needs that run's own log, because re-running
the case draws a fresh sample from a model whose output varies. And the divergence
comparison reads two run logs, never a case's stored reference outputs
([#63](https://github.com/rrharvey/whorl/issues/63)). So keep the source until taint is
computed. A perfect replay of a case whose source has been destroyed reads as tainted
from step 0.

## Open issues

- Reading stored reference outputs ([#63](https://github.com/rrharvey/whorl/issues/63))
- Gold labels on a case ([#74](https://github.com/rrharvey/whorl/issues/74))
