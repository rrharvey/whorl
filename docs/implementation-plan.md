# Implementation plan

Companion to `event-log.md`, `storage-driver.md`, `event-taxonomy.md`,
`conversation-and-context.md`, `metrics-and-cost.md`, `diagnostics.md`, `eval-harness.md`, and
`scaling.md`. Nothing here changes a design decision. This document answers one question: given
those eight, what order do we build things in, and what has to be right before we write the
first real event?

The design docs argue. This one sequences.

**All seven stages below are built, so this document is now a record rather than a plan.** What
it still does is hold the arguments the build found — the "what X settled" sections under each
stage, which are where a decision made in code rather than in a design doc lives. What is
deferred is listed at the end of each companion document, each entry with the thing that would
end it.

---

## The rule that decides most of the ordering

**Write the permanent stuff down from day one. Build the things that read it whenever you
want.**

The design docs keep saying this in different words. Events are forever. Tags can't be
backfilled. `principal` can't be reconstructed later. Turn that around and it becomes a
build plan:

- Any field that has to live in a permanent event goes in v0 — **even if nothing reads it
  yet.**
- Any code that _consumes_ those fields can trail by months, because must-ignore makes
  additions non-breaking.

So the reconstruction engine, the audit projection, the metrics price sheet, and the eval
scorers are all late. But the fields they need — `renderedHash`, recipe versions, content
tags, `usage` — are all early, quietly being written into events nobody reads yet.

The cost of being wrong is lopsided, which is why the rule is worth following even when a
field looks like dead weight. A field written early and never used costs a few bytes per
event. A field skipped and needed later costs every event ever written.

---

## Where we are

**Updated 2026-08-15.** The day-one list is closed, and so is the sequence. **All seven stages
are built.** Mode 0, observational scoring, is in `packages/eval`, and its scores are durable —
`SqliteEvalStore` joined the audit and metrics tables in `packages/sqlite-stores`, which is what
lets a scoring reader hold a checkpoint and gate a deletion. Mode 1, counterfactual replay, is
built beside it: a turn may carry a fulfiller that answers every tool call, so a recorded run
re-runs with the model live and no tool running at all, and a comparison over the two logs
afterwards says where the replay departed from its recording. Mode 2 is built in both halves: a
recorded exchange can be promoted into a case that holds its own copies, a dataset versions its
membership, a case-driven replay runs a prompt a bare replay refuses, a sweep carries an erasure
of the source into every copy of it — and an experiment declares a dataset, a baseline, variants,
trials and a spend ceiling it cannot be written without, runs the multiplication one trial at a
time, and reports what came out as distributions with no winner in them. Blob GC, the last thing
open under stage 6, closed with the blob store: it is the namespace drop inside
`destroyConversation` and not a subsystem of its own. The rest of this section is the record of
how the early stages got there.

**Every schema version was reset to 1 on 2026-08-16.** Nothing is published, so the numbers the
build climbed through recorded nothing anyone can hold: no reader outside this repo ever saw a
`context.assembled` v4 or a database at `user_version` 4, and no code ever branched on a version
value. The reset covers the payload versions in `packages/run` and `packages/conversation`, the
driver's `PRAGMA user_version`, and `STORE_SCHEMA_VERSION` with the `KNOWN_DRIVER_VERSIONS` that
has to move with it. Delete any development database and let it rebuild. The version history
written below is still the record of which shape changes happened and why; it is no longer the
record of what number is in the code. Left alone deliberately, because they version a derivation
rather than a schema, and each is written into permanent rows as a value a reader compares
against: a row already on disk would otherwise claim a derivation it did not come from.
`AUDIT_FILTER_VERSION`, `SUMMARY_VERSION`, `TAINT_VERSION`, `METRICS_VERSION`,
`DEFAULT_POLICY_VERSION`, the `FRAMEWORK_*` strings, and `RENDERER_VERSION`.

**What "built" means here, said plainly, because the alternative reading is flattering and
wrong.** Every stage's pieces exist, are tested, and do what the design documents say. That is
not the same as finished. Nothing outside the tests wires any of the late machinery end to end:
capture is a function a host calls on no schedule, and so are the sweep and the experiment
runner. Several named things are deliberately not built and each carries the trigger that would
end the deferral — `simulate` and `live` miss policies, the `matcher` and `positional` match
tiers, LLM judges and `judgeRunId`, content checks on a run's output, simulated users,
multi-turn cases, dashboards, online eval. Two defects are recorded rather than closed: an
experiment's cost query misses the spend of any sub-run inside an eval run, and a run whose
process dies mid-request is spend nothing meters. Each document's "Still to decide" is the
current list, and every entry on it names what would end it. The sequencing job this plan exists
to do is over; the design is not finished, and saying so is cheaper than discovering it.

A pass over every companion document's "Still to decide" closed eleven of them on the same day.
Two of those were builds this plan carries, and both are now done. The three conversation
commands that had no HTTP route — create a branch, move the path, mark deleted — have one each,
so all four commands are reachable and `packages/http` has eight routes. And the four rendering
changes landed together as `whorl/default@3`, which also took the Anthropic renderer to
`anthropic/messages@2`. Every other one made something smaller — the pass added no subsystem and
removed several. What is left open is listed at the end of each document, each with the thing that
would end the deferral.

`packages/events` holds the envelope, branded identifiers, ULIDs, the five content tags,
`ContentPart`, and a hand-written envelope parser with no dependencies. `packages/tools`
holds the tool declaration and the canonicalization rules that go with it. The consumer
contract is published in `packages/events/README.md`.

Stage 1 added three more. `packages/log` holds the storage driver interface and the writer
above it: one ordered buffer, per-scope `seq`, and `flushThrough`. `packages/sqlite` is the
reference driver on `node:sqlite`, with every stream in one database. `packages/conformance`
is the kit that qualifies a driver, and the reference driver passes it.

Stage 2 added `packages/conversation`, the tree and the commands that move its head. It also
added the one event encoder the system gets, `packages/events/src/codec.ts`. Before it, no
event had ever been encoded and the log had only ever been fed fake bytes. `pnpm check`
passes across all six packages.

Stage 2 closed the last two day-one rows. Content tags are applied at emit, because stage 2
is the first emitter. `expectedHeadNodeId` rides all three head-touching commands.

Stage 3 added two more. `packages/run` holds the run-scoped event types, the model and
renderer interfaces, `whorl/default@1`, the run writer, and the step loop.
`packages/anthropic` is one implementation of the two provider seams, and the first package
in the repo with a runtime dependency. What that stage settled is recorded under stage 3
below rather than here, because all of it is now permanent surface.

Stage 1 also found a gap and then closed it. Nothing could list a conversation's runs,
because `run.*` events are run-scoped and the conversation stream never records that a run
started. The driver now answers that with `listStreams`, and answers "which conversations are
this person's" with `listConversations`. Both are argued in `storage-driver.md`, including the one
place the driver holds a fact with meaning rather than opaque bytes.

An audit of the same kind then found two more, and both are closed. A reader had nowhere to
record how far it had folded. Stage 6 needs that twice over. A restarted projection has to
resume, and two-phase deletion destroys a record only once every projection has passed it.

The driver now holds a reader's place with `loadCheckpoint`, `saveCheckpoint`, and
`listCheckpoints`. The second gap was the entry point. Every query took a tenant as an
argument, so a process that did not create the data could not find its way in. `listTenants`
answers that. Both are argued in `storage-driver.md`.

All four of these are required driver methods. Adding one after other people have written
drivers breaks them, which is why they are settled now while one driver exists.

Reading the log is at-least-once, which is a well-worn shape. `storage-driver.md` names the
standard toolbox that goes with it, and held three questions open rather than deciding them
by accident during stage 6: reader liveness against the deletion watermark, read-your-writes
for the client, and how a projection gets rebuilt. All three closed in stage 6, and that
document keeps the arguments beside the answers.

One design decision was added while building that this plan did not originally call for:
the envelope carries `ev`, an envelope version, argued in the taxonomy. The day-one table
has been amended to include it.

**Four fields on `context.assembled` were renamed** before anything wrote one:
`promptTemplateVersion` to `systemPromptVersion`, `policyVersion` to
`assemblyPolicyVersion`, `serializerVersion` to `rendererVersion`, and `tokenizerVersion` to
`budgetEstimatorVersion`. Each was named after one way of filling a role rather than the role
itself. The renames were free until stage 3 wrote the first `context.assembled` and are
permanent now, which is why they went in when they did. Stage 3 added `model` and
`providerId` to the same table on the same reasoning, and got them in just before the
window closed.

**`context.assembled` is at v3.** The design change that put the system prompt text in the
record was written down before it was built, so v1 records exist that name a prompt version and
leave the text somewhere else. v2 recorded the text with an amortization built just for it —
`systemPromptHash`, `systemPromptSeq`, `systemPromptRestatementSteps` — plus the two config
flags that change the rendered bytes, `includeDate` and `includeInterrupted`. v3, taken during
stage 4, replaced the per-field cluster with one shape before a second one got stamped out:
every oversized recipe field is `Restated<T>` — the value and its hash in full, the hash and
the `seq` of the last full statement in between — with one `restatementSteps` object carrying
a cadence per field. `systemPrompt` and the newly recorded `tools` use it now; `slots` joins
when slots exist. The hash rides the full statement as well as the pointer on purpose: the
loop tracks "last full statement" for every restated field without knowing how any of them is
hashed, and a reader checks a pointer against the statement it names instead of trusting the
join.

The restatement needed a seam that stage 3 had no use for: `AssemblyInput` carries `stepIndex`
and `prior`, the last full statement of each restated field. The loop threads them, rather
than the policy keeping a field, because a policy with state would make two runs sharing one
policy object restate on each other's cadence.

Two related calls belong in this record. The back-reference to a full statement is a `seq`,
because a reader folding forward already tracks one and an event `id` would need an index. And
how often a full statement is forced is host policy, riding the recipe as `restatementSteps`
so a reader knows how far back a pointer may reach.

**v4 is taken.** The pointer amortizes repetition within a run, and none across runs: every
run states each restated field in full at least once, so a conversation of many short runs
paid prompt size times run count. A full statement's value is now size-gated the way
`ContentPart` already is — in the event when small, in the conversation's blob namespace when
large, the cutoff host policy. The three calls that travelled with it, settled in
`event-taxonomy.md` and `event-log.md`, all held: blob addresses are scoped to the conversation
(the unit of deletion), blob GC is the deletion cascade itself with crash-orphans left to ride
along, and dataset stores copy on pin instead of gating destruction. The pointer side of
`Restated` did not change. See the v4 section below for what else rode the bump, and what did
not.

Choices made in code that no design doc covers, recorded here because the code is the only
other place they exist:

- **`seq` starts at 1**, so 0 stays free as the writer's "no events yet" sentinel. The
  parser enforces it.
- **`principalId()` rejects any value containing `@`**, as a blunt guard against a raw
  identity being passed where a host-issued pseudonym belongs.
- **Scope is validated by field presence**, matching the taxonomy: `stepId` and
  `parentRunId` are refused on the conversation scope, `toolCallId` is allowed there so
  `tool.call.expired` can outlive its run.
- **`parseEnvelope` returns the same object reference**, not a rebuilt one, so fields from
  a newer producer survive must-ignore.
- **ULIDs are not monotonic within a millisecond.** Two events minted in the same
  millisecond sort arbitrarily by `id`. `seq` is the ordering authority, so nothing should
  depend on `id` order — but nothing currently stops it either.
- **The tool declaration is two types, and the eval spec is three.** A declaration is
  effectful or read-only; the eval spec beside it is effectful, replayable, or offline. So "an
  effectful tool may only `fail` or `simulate`" and "only a `safeToReplayLive` tool may go
  `live`" stay compile errors rather than review comments, and pairing the two in a handler
  makes "an effectful tool carries an effectful spec" one too. Stage 7 added a third rule the
  same way: the miss policy and the result a `stub` answers with are one union, so a spec that
  declares `stub` and nothing to stub with does not compile.
- **`parseToolDeclaration` rejects unknown fields**, where `parseEnvelope` ignores them.
  Must-ignore is a promise about permanent events from someone else's producer. A
  declaration is local config, so a typo should fail at startup instead of becoming a
  matching bug found weeks later.
- **The tool declaration reserves `suspensionTimeoutMs`.** Nothing reads it. It is not settled
  whether the timeout is global, per-tool, or host-configured, and the field is
  there so that answer never has to be retrofitted onto declarations hosts already wrote.
- **Stream keys length-prefix every segment.** The identifier constructors permit `/`, so
  joining tenant, conversation, and run with a separator alone would let a crafted id name
  someone else's stream.
- **A writer that fails a flush refuses everything after it.** The buffer's standing relative
  to disk is unknown once an append fails, so writing the next record would land it on top of
  a hole. Both later flushes and later appends throw the original error.
- **Every reference-driver method is `async`**, though `node:sqlite` is synchronous. A method
  typed as returning a promise that throws synchronously skips every caller's `catch`.
- **The reference driver stamps `PRAGMA user_version`** and refuses a database written by a
  different schema. Nothing is published, so there is no migration path — the error says to
  delete the development database and let it rebuild.
- **`listConversations` defaults to 100.** An unbounded listing of a whole tenant is a
  footgun, and no caller has a reason to want one. A caller that wants the whole tenant pages
  it instead, with `order: 'id'` and `after` — added later, and argued in `storage-driver.md`.
- **A reader is named by a plain string**, such as `audit`. It is not a branded identifier,
  because a checkpoint call has only one string argument and nothing to swap it with. The
  name has to be stable across restarts, so never derive it from a process id.
- **A checkpoint may move backwards.** Rebuilding a projection means folding it again from
  the start, and the driver cannot tell a rebuild from a mistake. Backwards is also the safe
  direction, since it only delays a deletion.
- **Checkpoints have no foreign key to the stream table.** A checkpoint outlives the stream
  it names, and deletion has to see a stale row rather than have it vanish underneath.
- **The event encoder does not canonicalize.** It is `JSON.stringify` and a `TextEncoder`.
  Nothing hashes a whole event record, so sorting keys would cost every encode and buy
  nothing. `canonicalize` in `packages/tools` is for tool arguments and stays there.
- **A conversation's commands run one at a time.** They queue on a promise chain, so the head
  a command checks is the head the previous one left. Checking against a tree that a flush in
  flight is about to change would make `expectedHeadNodeId` a coin toss.
- **A command that names a node the tree never had throws.** It does not return a rejection.
  The tree is append-only, so a node a caller ever saw is still there. Naming one that is not
  is a bug in the caller, not a race it lost.
- **The fold keeps a `branch.created` reason it does not recognize.** Must-ignore is written
  about unknown types and unknown fields. A new value in a known field is neither, and
  dropping the fork point over one would lose a fact the tree's shape still shows.

---

## What must be right before the first real event

Short list, and mostly cheap — it's an afternoon of type definitions plus a page of
contract text. It is just unfixable if skipped.

| Thing                                                                                                                                                                                  | Why it can't wait                                                                                                                                                                             | Status                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The full envelope — `id`, `type`, `ev`, `v`, `conversationId`, `seq`, `ts`, correlation ids, `causedBy`, `tenantId`, `durability`, `initiator`, `principal`, `fulfilledBy`             | Events are permanent; "who was it" and "which conversation" can't be backfilled                                                                                                               | **done** — `packages/events/src/envelope.ts`, parsed by `parse.ts`                         |
| The five content tags, applied mechanically at emit, untagged = restricted                                                                                                             | Pre-tag events are permanent, so the meaning of _absent_ must be fixed now                                                                                                                    | **done** — vocabulary in `tags.ts`, applied at emit by `packages/conversation/src/emit.ts` |
| `expectedHeadNodeId` on every head-touching command                                                                                                                                    | Client-visible API — adding a required field to a shipped command set breaks every client                                                                                                     | **done** — on all three commands in `packages/conversation/src/commands.ts`                |
| Tool declaration fields: `effectful`, `honorsIdempotencyKey` — and the opt-in eval spec beside them: `identityFields`, canonicalization rules, `safeToReplayLive`, default miss policy | Host-authored surface. A tool that skips the eval spec matches at exact-only and fails on a miss until someone writes one — the accepted price of keeping basic tool authoring free of replay | **done** — `declaration.ts` and `eval.ts`, with `canonicalize.ts` and `parse.ts`           |
| Consumer contract text: must-ignore, dedupe on `id`, tolerate dangling `causedBy`                                                                                                      | These are promises to other people's code. Adding them later means renegotiating with everyone                                                                                                | **done** — published in `packages/events/README.md`; the taxonomy keeps the argument       |
| Per-run streams and `parentRunId`                                                                                                                                                      | Sub-runs show up much earlier than expected — see the traps below                                                                                                                             | **done** — `parentRunId` is in the envelope; the streams are `StreamId` in `packages/log`  |

Everything else can move.

---

## The stages

### Stage 1 — The log, alone

**State: built.** The reference driver is `node:sqlite`, which Node 24 ships built in. So
the driver gets real transactions and an atomic compare-and-set for the fencing epoch, and
it needs nothing installed to get them. Two methods move data, `open` and `read`.
Three find things, `listStreams`, `listConversations`, and `listTenants`. Three hold a
reader's place, `loadCheckpoint`, `saveCheckpoint`, and `listCheckpoints`. All of it is
argued in `storage-driver.md`. `append` hangs off the handle `open` returns, and does not return
until the batch is durable. The epoch is a monotonic integer the driver enforces. Every
stream lives in one database.

Single writer. Per-scope `seq`. One ordered buffer. The single primitive: "flush through
seq N and wait." Epoch fencing, per the driver contract in the taxonomy. All of it sits in
`packages/log`, with the driver behind an interface and the reference driver in
`packages/sqlite`.

It was built with a **fake event producer** — no agent loop, no model, no tools. The
conformance kit shoves records at a driver and kills the process at bad moments.
`crash.test.ts` spawns a child, SIGKILLs it mid-run, and checks that what survived is a
gapless prefix and that a resumed writer continues from the durable tail.

This went first because it is the riskiest component and the only one where a subtle bug
breaks everything downstream _silently_. Resume, write-ahead intent, and idempotency
reconciliation all read this. If the gapless-prefix property is only mostly true, nothing
above it works and nothing above it will tell you.

**Done when:** the conformance kit passes against the reference driver, including two live
handles fighting over one stream. It does.

### Stage 2 — Tree and conversation scope

**State: built.** It closed the day-one `expectedHeadNodeId` item and the content-tag item
with it.

`packages/conversation` holds the node types, the three event payloads, the fold that
rebuilds the tree, and the writer that applies commands. Its tests run against the real
SQLite driver on an in-memory database, not a fake one.

Three shape decisions were settled before the work started, and all three shipped as written.

- **One package, `@rharvey/whorl-conversation`.** Splitting the pure types from the writer
  doubles the scaffolding for code that only ever ships together. `packages/log` already
  pairs a driver interface with the writer above it.
- **Only the head-touching commands got designed.** `appendMessage`, `createBranch`, and
  `movePath` are what `commands.ts` holds. Each carries `expectedHeadNodeId`, typed
  `NodeId | undefined` on a required key so a caller cannot forget it. Cancellation, approval
  resolution, and suspension replies wait for the stages that need them, so the inbound
  command surface stays open in part.
- **The message node carries its full shape.** `MessageNode` in `node.ts` is role,
  `ContentPart[]`, `parentNodeId`, the `interrupted` marker, and the provider-bound reasoning
  slot from `conversation-and-context.md`. Nothing reads the slot until stage 3. It is there because a node
  written without it is written without it forever.

Four more decisions were taken while planning, and each fixed something permanent.

- **A message append moves the head.** `path.moved` is written only when the pointer moves
  and nothing is appended. The taxonomy states the rule, because a fold written in another
  language has to know it.
- **`LogWriter.append` also accepts `(seq) => Uint8Array`.** An event's `seq` lives inside its
  own encoded bytes, and the writer is what assigns `seq`. The mint callback breaks that
  circle without teaching `packages/log` what an event is.
- **A stale-head rejection is returned, not evented.** The taxonomy leaves evented rejections unsettled,
  and its type list has no type for one. Adding a type is a taxonomy change,
  better made when audit exists to read it.
- **`branch.created` carries a `reason`**, one of `edit`, `regenerate`, `retry`, or `fork`.
  It is what audit reads to answer "the user edited this message and regenerated". A
  vocabulary in a permanent event has to be fixed before the first event.

The tree is a reader of the log from its first line of code, per the first ordering trap
below. `ConversationWriter` folds with the same `applyEvent` a cold reader uses, so there is
one code path and nothing to keep in step.

**Done when:** the collision cases from `conversation-and-context.md` all produce the right winner
and the right rejection. They do. `writer.test.ts` covers a fork from an old node, a send
from a stale tab, a resume that arrives after the user rewound, two concurrent sends where
one has to lose, and a reopen that rebuilds the same tree.

### Stage 3 — The walking skeleton

**State: built.** Open call C was closed first — `default-assembly-policy.md` is the policy
this stage implements, so the stage implemented a specification rather than discovering one.

One assembly, one model call, one message appended, log written, client reading it.
Default assembly policy only — chronological transcript, slot block at a fixed position,
budget truncation under a declared estimator with drops recorded in `deviations[]`. No
tools. No slots. No compaction.

It added `packages/run` — the run-scoped event types, the model and renderer interfaces,
the default policy, the run writer, and the step loop — and `packages/anthropic`, which is
one implementation of the two provider seams.

**Done when:** a real conversation happens end to end and the recorded `context.assembled`
looks like something a future reconstructor could actually use. That is
`packages/anthropic/src/live.test.ts`, gated on `ANTHROPIC_API_KEY`.

#### What the stage settled

**A run borrows the conversation writer. It never opens its own handle on the conversation
stream.** `open` bumps the epoch and `append` refuses a stale one, so a second writer on a
live conversation fences the one already holding it and the next user message throws.
Two things fall out and both are good: the assistant message goes through
`appendMessage`, which already awaits its flush, so tier 1 costs nothing extra; and a stale
head there comes back as a result rather than a throw, which is the real case of a user
forking while the model streams.

**The message flushes before the run stream's batch.** So `message.appended.causedBy`
briefly points at a buffered event, and a crash in that window leaves a durable message
whose cause never became durable. The taxonomy says that is legal and is itself a sign a
tail was lost. Flushing the run stream first would cost a third fsync for a guarantee the
design already declined.

**`initiator` is `system` for everything the loop does on its own** — the run, the step,
the assembly, and the request it sent. `model` only where the model did something: the
response events, their deltas, and the assistant message.

**A `*.failed` payload is `{ code, message, retriable? }`**, the same shape everywhere. No
document fixed it, so stage 3 did. `retriable` is optional because "we do not know" is a
real answer and is not "no".

**`model.response.completed` carries `stopReason` and not the output; its failed sibling
carries the output.** On success the output is a message, so writing it twice would double
the cost of every turn to say the same thing. On failure there may be no message — a stale
head loses that race — and the event is then the only record any of it existed.

**The hard-limit check lives in the loop, not the policy.** The payload it measures does
not exist until the renderer has run, and a loop between measuring and deciding would put a
decision back inside the render pass. `context.assembled` is written even when the step
then fails that check: a step that failed for being too big is exactly the case someone
will want to read back.

**The policy has three methods, not two.** `replay` applies recorded deviations without
running the estimator, and it is what makes the decide/render split checkable:
`replay(input, config, decide(...).deviations)` equals `decide(...).blocks`.

**`whorl/chars-4` rounds up.** Under-counting lets a payload through that the provider then
refuses, which is a failure with no useful record. Over-counting evicts one message too
many, which is visible in `deviations[]`.

**A `ref` part fails the step.** The policy doc says to resolve it and resolvers arrive with
slots. A placeholder that only looks like the content is the silent divergence this design
exists to stop.

**The secret tombstone's exact wording lands here**, since the taxonomy gives the spirit and
one example and fixes it as host-uncontrollable so that `renderedHash` covers it.

**The first runtime dependency.** `packages/anthropic` depends on `@anthropic-ai/sdk`.
Every other package still depends on nothing, and a host shipping its own provider package
never installs it.

Two things stage 3 declined to invent. It does not loop — with no tools, nothing can ask for
a second step. And it does not regenerate: a stale head is recorded as a step failure, not
retried under a policy nobody has argued for.

### Stage 4 — Tools

**State: built.** Pass 1 shipped the `tool.call.*` lifecycle, the tier-1 barrier, derived
idempotency keys, unpaired-call resolution, the loop that loops, and resume reconciliation.
Pass 2 shipped suspension and expiry on top of it.

The suspension timeout is answered, ahead of the pass that reads it: a host default in run
config, overridden by a tool's reserved `suspensionTimeoutMs`, with a framework fallback under
both. The taxonomy carries the argument. It is recorded now because it was the item marked "this
blocks the tool contract", and the field hosts already write does not have to change shape.

**Done when (pass 1):** killing the process between intent and outcome reconciles correctly for
both kinds of tool. `packages/run/src/crash.test.ts` does exactly that, with a real SIGKILL
between the barrier flush and the handler returning.

**Done when (pass 2):** a client-side tool suspends a run, the process could exit at `run.paused`,
and a separate call resumes it — completing the step and continuing, rejecting a stale head as an
abandoned branch, or expiring a call that waited too long. `packages/run/src/suspend.test.ts`
covers all three, plus both denial branches (`unknown-tool`, `unregistered-tool`) a client-side
call can be mistaken for.

#### What pass 1 settled

**The tree holds a call and its result as two nodes, never one.** `ToolCall` sits on the
assistant node that asked; the answer is a separate `tool` node underneath, carrying
`toolCallId` and `isError`. Two nodes because they are two facts written at two different
times, and a run can crash between them. `conversation-and-context.md` already required the
store to accept a call with no result, and this is the shape that makes that natural rather
than an exception.

**Tool arguments are a `ContentPart`, so they get hashed, measured, and drop-at-emit for free.**
A plain string would have had none of those. The rule that credentials never travel in tool
arguments now has a mechanism behind it: `tagNodeAtEmit` runs over every call's arguments, and
a `secret` tag turns them into a tombstone before they reach the log.

**The idempotency key is derived, not random** — `sha256(runId, stepIndex, toolCallId)`, hashed
as a JSON array so no rearrangement of the three can collide. A resumed process mints the
identical key from the log alone. It is still written into `tool.call.started`, because derived
and recorded answer different questions: one is how to retry, the other is how a person tells
whether two attempts were the same attempt.

**`tool.call.started` records `effectful` and `honorsIdempotencyKey` in its payload.**
Reconciliation reads the declaration as it was, not as it is now. A tool that has since flipped
its promise must not change what an old dangling intent means.

**`tool.call.denied` covers "the framework said no", `tool.call.failed` covers "the tool
broke".** Pass 1 denies an unknown tool name and unparsable arguments. Both still produce a
`tool` node with `isError`, because a model that cannot see its mistake cannot correct it — and
a call with no result is a transcript providers refuse.

**Unpaired calls are resolved before eviction, not after.** The eviction search has to measure
what would actually go out, and a synthesized result is not free. Eviction cannot create a new
unpaired call: `groupBlocks` already keeps a call and its result in one group.

**`decide` and `replay` share one transcript builder.** `decide` computes the unpaired plan;
`replay` reads the same plan back off the recorded deviations. That is what stops "what we did"
and "what we say we did" from drifting — and it is why `replay` rebuilds the _recorded_ wording
of a synthesized result rather than today's constant.

**`tool.arguments.delta` anchors on `model.request.started`, not `tool.call.started`.** The
taxonomy names the latter for tool deltas, and it has to be the former here: the arguments
arrive while the model is still answering, before the call has even been requested. Which call
they belong to rides the envelope's `toolCallId`.

**`maxSteps` defaults to 20.** A model that calls a tool, reads the result, and calls it again
forever is a real failure mode. Hitting the cap is a `step.failed` with code `max-steps`.

#### The gap pass 1 briefly left open, now closed

Pass 1 first recorded only `toolSchemaVersions` — the taxonomy's field, and an explainability
input. But the schemas go into the payload and so into `renderedHash`, and a version string
cannot rebuild them; a reconstructor would have needed a registry that turns `name@version`
back into a schema, with a forgotten version bump as the quiet failure. **That was the same
gap `systemPrompt` had**, and it is closed the same way: the record states the request-facing
slice of each declaration — name, description, input schema — as a restated field, `tools`,
under the shared `Restated` shape that `context.assembled` v3 introduced. Restatement is
triggered by the content hash, so an edited schema restates itself, bump or no bump.

`examples/chat`'s `/verify` now rebuilds the tools from the record alone — its own registry is
not consulted, which is the point.

#### What pass 2 settled

**Client-side is a declared field, `clientSide`, not inferred from "offered but unregistered".**
The inference reads the same for two different situations: a tool the host meant to hand to a
client, and a tool the host forgot to register a handler for. The two want opposite behavior —
one should suspend and wait, the other should fail loudly at the call site — so the declaration
says which one a host means. A declared, unregistered, non-`clientSide` tool denies as
`unregistered-tool`, a new code next to pass 1's `unknown-tool`, so a misconfiguration is
diagnosable apart from a model inventing a name.

**`run.paused` records the head, not just the step.** The taxonomy says resume proposes
"continue from node X" through the same `expectedHeadNodeId` mechanism as every other
head-touching command. Deriving X by walking the tree from the suspended call backward would
work, but `run.paused` already runs at the moment the answer is known — the loop has just
appended the assistant message and finished however many calls came before the one that
suspended — so it is cheaper and more direct to record `head` on the event itself. Resume then
reads it straight off the log with no tree walk, and a fork while suspended is caught by the
same stale-head check every other command uses, because the recorded head simply stops matching
the tree's actual one.

**Trailing calls in a suspended batch need no resume-side handling.** If the model asked for
calls after the one that suspended, they were never requested — the per-call loop returns the
moment one call suspends. But pass 1's `planUnpaired` already treats any `ToolCall` with no
answering `tool` node as unpaired at the next assembly, regardless of why it has no answer. So a
trailing call becomes an ordinary unpaired-call synthesis or drop on the step resume produces,
not a case resume has to know about.

**The step loop is one function, `runSteps`, called by both `runTurn` and `resumeTurn`.** Before
pass 2, the loop lived inside `runTurn` and started only at step 0 with nothing prior. Extracting
it — parameterized on where to start, rather than always step 0 — was done as its own change,
verified against the full suite before `resumeTurn` was written on top of it, specifically so a
refactor of tested code and new suspension logic would never be one failure with two candidate
causes. `runTurn` still opens the run and writes `run.started`; `resumeTurn` still does its own
reconciliation first; neither owns the other's setup.

**Resume validates before it opens anything.** A resume attempt naming the wrong call, or a
run that is not paused at all, is answered by reading the run stream — no `openRun`, so nothing
is fenced. Only a resume that is actually going to proceed bumps the run stream's epoch, exactly
where the taxonomy's zombie-fencing argument expects it: a stalled process that wakes up later
fails its next write instead of racing a resume that turned out to be invalid.

**Expiry was checked on resume, not swept proactively.** A sweeper would need to open a writer on
a conversation stream a live host process might already hold, fencing it — a coordination problem
the design docs didn't settle. Checking `waitedMs` against the three-layer timeout at the moment a
resume arrives was taken as enough, and a proactive sweep was left for whenever that coordination
got designed.

**That was wrong, and the sweep is now built.** The taxonomy's requirement is that suspensions
expire "otherwise runs accumulate forever waiting on clients that closed the tab" — and a client
that closed the tab sends no resume, so the resume-time check never fires for the one case the
requirement is about. It covers a client that comes back late, which was never the problem.

The blocker dissolved rather than got solved, because it was a property of one shape of sweeper.
`findExpiredSuspensions` opens nothing: it reads run streams and reports the calls past their
deadline. `expireSuspension` does the writing through a `ConversationWriter` the caller already
holds. That is the split `checkDeletionGate` and `destroyMarkedConversation` already use for the
same reason, and borrowing the caller's writer is what `compactRange` already does. A host sweeps
its own conversations with the writers it is already holding, so there is nobody to fence.

Three things the build settled.

**Both paths measure through one function.** `measureSuspension` is what a resume and a sweep both
call, so a call cannot be inside its deadline to one and past it to the other. The clock is when
the call started rather than when the run paused, because those differ by however many earlier
calls in the same batch ran first, and a call should be measured from when it began waiting.

**An expiry now ends the run, and that fixed three things at once.** Expiry used to write only the
conversation-scoped `tool.call.expired`, leaving the run stream on `run.paused` forever — so
`reconcile`, `GET /runs/:id`, and any search for open spans all still called the run suspended,
because all three read the run stream and none would ever meet a conversation event. It now writes
`run.failed` with code `suspension-expired` after the conversation event, never before: a crash
between the two leaves the state this build had before, so the ordering costs visibility and never
correctness. It also makes expiry idempotent with nothing checking for a duplicate, since an ended
run is suspended on nothing.

`reconcile` clears the pause on any terminal run event for the same reason. `dangling` is
deliberately not cleared with it — a run really can end holding a call whose result was never
written, and that gap is what reconciliation exists to find.

**Opening the run stream at expiry is the one place this departs from "validation opens
nothing."** That rule protects a resume that turns out to be _wrong_ from fencing a process that
was in the right. An expiry is not a wrong resume; it is a decision that the run is over, and a
stalled process waking up to continue an expired call is exactly what should be fenced.

**No scheduler ships with it.** The framework computes and the host decides when to ask — the same
call `findStalledRuns` makes for itself, and the same one the deletion deadline makes.

**`tool.call.expired`'s version travels on its own constant, `TOOL_CALL_EXPIRED_VERSION`, not in
`RUN_EVENT_VERSIONS`.** That table is keyed by `RunEventType`, and a conversation-scoped event
isn't one — forcing it in would have meant a table keyed by two different kinds of type for one
entry.

**`ConversationWriter` gained one generic write path, `recordEvent`.** `tool.call.expired` is
conversation-scoped but its type lives in `packages/run`, which `packages/conversation` must not
depend on. `recordEvent(type, version, payload, context)` takes a plain `string` and `unknown`
rather than being generic over them — nothing downstream needed the literal type back, so a type
parameter used only once would have been exactly that: unnecessary. It shares the same tier-1
flush every other command uses, touches no tree state, and takes no `expectedHeadNodeId`, because
it never moves the head. The same seam is there for whatever conversation-scoped event needs a
writer next.

### Stage 5 — Slots, resolvers, proposal hook

**State: built.** Pass 1 shipped slot declarations, the operation set, the
framework-owned fold, permission checks, and writes made while no run is active. Pass 2
shipped resolvers, pinning, and slot content actually reaching the model. Pass 3 shipped
the pre-assembly hook, a run-stream slot-write path for it to write through, and
compaction as a sub-run it can trigger.

Register and set shapes only. Sequence stays deferred. Slot declarations, declared
ordering, framework-owned reducers, host-supplied resolvers under the resolver contract.
Pinning and hashing. The pre-assembly hook. Compaction as a sub-run.

**Done when:** a coding-agent-shaped host can declare an open-files slot and a retrieval
hook without touching the raw transform hook. (This bar is met once pass 3, the
pre-assembly hook, ships — passes 1 and 2 build up to it.)

**Done when (pass 1):** a host can declare a slot, add or remove a member while no run is
active, have a disallowed change recorded with the reason it was refused, reload the
conversation and get the same state back, and — after forking to an earlier point in the
conversation — no longer see a change that was made on the branch left behind.
`packages/slots/src/*.test.ts` covers the declaration, the operation fold, and the
permission checks on their own; `packages/run/src/state.test.ts` covers writing, reading
back, and the fork case together.

**Done when (pass 2):** a host can declare a `ref` slot, add a member with a resolver
behind it, and have that member's text actually reach the model — pinned at write time,
re-resolved and checked at every step, and recorded on `context.assembled` well enough
that a reader can tell what was shown without re-running anything. If the thing the `ref`
points at changes after it was pinned, the model still sees the current version, but the
step says so rather than staying silent about it or refusing to run.
`packages/run/src/slot-assembly.test.ts` covers resolution, pinning, and drift on their
own; `packages/run/src/state.test.ts` covers a `ref` member's pin being written and a
denied write never calling the resolver; `packages/run/src/default.test.ts` covers the
slot block rendering, restatement, and the drift deviation; `packages/run/src/loop.test.ts`
covers a full turn where a declared slot's content reaches the model.

**Done when (pass 3):** a host's pre-assembly hook can declare a retrieval-style hook
that queries something impure, pins what it finds, and has that write reach the very
next `decide` call — and can trigger compaction of a range as a real sub-run whose
summary reaches the model in place of the range it replaced, with the original messages
never removed from storage and a fork to before the compaction never seeing it.
`packages/run/src/state.test.ts` and `slot-assembly.test.ts` cover the run-stream
write/fold path on their own; `packages/run/src/hook.test.ts` covers the emitter's
local-fold-threading in isolation; `packages/run/src/compaction.test.ts` covers
`resolveActiveSubstitutions` finding a compaction across run streams and a fork
abandoning one, and `compactRange` producing a real child sub-run, refusing an invalid or
unbalanced range, and writing no `context.compacted` when the child fails;
`packages/run/src/loop.test.ts` covers a full turn where a hook's slot write and a hook's
triggered compaction each reach the model, including the literal wording of the stage's
own done-bar above.

#### What pass 1 settled

**A slot's own identity is just its declared name.** There's no separate generated ID for
a slot, the way there is for a conversation node or a run — the name in `slot "<name>"`
already is the thing other code refers to, and inventing a second ID next to it would just
be one more thing to keep in sync with no benefit. The same goes for a member inside a
`set`-shaped slot: what makes two adds "the same member" is a plain string key the caller
supplies (a file path, for instance), not a framework-generated one.

**A slot change is recorded with the conversation node it was made against, not just a
sequence number.** Reading the taxonomy closely: a conversation's state is worked out by
walking the tree from the point in question, not by replaying every event in the order it
was written. If a change were only ordered by when it was written, forking the
conversation to an earlier point and asking "what does this slot look like here" could
wrongly include a change made on a branch nobody is using anymore. So every slot-change
event records which node was current when it was written, and reading a slot's state back
only counts changes whose recorded node is still on the path being asked about. This field
has to be there from the very first event ever written, since it can't be added to an old
one later. `packages/conversation` gained one small helper for this,
`selectByPath` — it takes any list of items with a node reference on them and returns only
the ones still reachable from a given point, in the right order — and it doesn't need to
know anything about what a "slot" is to do that.

**Where a slot change happened — the whole conversation, just one run, or just one run's
private work — is written on the event itself**, since a run's own changes and a run's
private changes are both written to that run's own stream, and nothing else about the
event tells them apart.

**The event type names and their shapes live in `packages/run`, not
`packages/conversation`** — the same reasoning already used for `tool.call.expired`:
`packages/conversation` isn't allowed to depend on the package that defines what a slot
is, so whichever package does the writing has to be the one that names the event. Two new
files, `state-writer.ts` and `state-reader.ts`, hold that: one checks an operation and
writes it down as accepted or refused, the other reads a slot's history back off the log
and rebuilds its current state.

**Writing a slot change while a run is active is not built yet.** Pass 1 only covers
changes made with no run running — the common case for pass 1's own test, a user directly
changing something. A run needs its own way to write these events, which doesn't exist
yet and is left for the pre-assembly hook in pass 3, its first real caller.

#### What pass 2 settled

**A `ref` member now carries a `versionId` and a `contentHash`.** `versionId` says which
version of the outside thing it points to, and the caller supplies it. `contentHash` is
what the resolver produced from it, and the framework fills that in when the write
happens — never the caller. Both have to be on the event from the start, since neither can
be added to an old one later. This is the same "unbackfillable field" reasoning stage 1
already used for `expectedHeadNodeId`. `context.state.appended` and `context.state.denied`
moved from version 1 to version 2 for it, the same way `context.assembled` has moved
versions before.

**A denied write never calls the resolver.** Checking permission happens first; only a
write the framework is about to accept gets pinned. So a `context.state.denied` record
carries the member as the caller wrote it, with no `contentHash` — a separate, smaller
type, `AttemptedSlotMember`, rather than reusing the pinned one with an optional field.
Otherwise an unauthorized write could trigger a resolver call before the framework has
said no.

**Resolvers run once per step, right before `decide`, not inside it.** `decide` has to
stay synchronous — that was already true before pass 2, and a real resolver (reading a
file, calling a service) is not. So a new step, `resolveTurnSlots`, runs first: it folds
each declared slot's state, runs its resolver for every `ref` member, and hands `decide`
already-resolved text through a new `slots` field on `AssemblyInput`. `replay` takes the
same field, so reconstruction supplies its own resolved slots the same way it already
supplies its own `path`.

**There's no cache yet, on purpose.** Every step re-resolves every member from scratch.
That's not free, but it means every step is also a check that nothing changed underneath —
the resolver's fresh output is compared to the `contentHash` that was pinned when the
member was written. A cache is worth building once a real resolver is slow enough or a
slot big enough to make that cost matter, and it wasn't invented ahead of that need.

**A resolver whose output no longer matches its pin does not fail the step — it becomes a
deviation.** `conversation-and-context.md` is explicit that staleness should be "a visible,
recorded state rather than silent drift," and the model still needs a real answer to keep
going. So a mismatch renders the fresh content (never the stale pinned one — there is
nothing to render it from, only its hash), records `slot-member-drifted` in
`deviations[]` with both hashes, and downgrades `contextIntegrity` to `snapshot-only` for
that step, the same downgrade a resolver that calls a live service already gets to declare
about itself. Once the blob store lands (v4, not yet taken) a resolver reads a pinned
snapshot instead of the live source, and this case stops happening in practice — until
then, it is expected and handled, not a bug. The one thing that does still fail the step:
a `ref` member with no declared resolver, no registered resolver, or no pin to check
against at all. Those are configuration mistakes, not staleness.

**`context.assembled`'s `slots` field records the pin, not the resolved text.** This is
the opposite choice from `systemPrompt` and `tools`, which record the literal bytes
because a version string alone can't rebuild them. A slot's `ref` member is different: the
resolver contract already commits to being re-runnable against a pinned `(ref, versionId)`
to check a `contentHash`, so recording the pin is enough, and it keeps the event smaller.
No new field or version bump was needed for this — `slots` was already reserved on
`context.assembled` v3, waiting for slots to exist.

**Restatement watches the pin, not the rendered content — so drift alone never forces a
full statement.** `tools` restates in full the moment a schema's hash changes, bump or no
bump. A `slots` entry can't work that way: the hash it's keyed on is the pin, and drift by
definition is the pin staying put while the resolved text moves. So a drifted member can
still be a `Restated` pointer on a later step, pointing back at a hash that no longer
describes what was actually shown. That's not a bug — `deviations[]` is what carries "the
bytes moved" on the step where it happened, and `contextIntegrity: 'snapshot-only'` says so
too. But it does mean a reader who only checks whether `slots` restated in full will miss
drift; the deviation is the signal to watch, not the pointer.

**This makes a slot-bearing payload verifiable only by a host holding its resolvers,
unlike `systemPrompt` and `tools`.** Stage 4 built `examples/chat`'s `/verify` specifically
so tool schemas rebuild from the record alone, no registry consulted. A `ref` slot member
cannot get the same treatment — its text was never recorded, only its pin — so rebuilding
it means actually running the named resolver again. `examples/chat` declares no slots, so
its `/verify` passes `slots: []` and never meets this; a host that does declare slots
takes on a narrower reconstruction guarantee than `systemPrompt` and `tools` have, and
that is a deliberate trade for keeping every step's record small rather than a gap nobody
decided on.

**Only `insertion` ordering is built.** A `SlotOrder` of `recency` or `rank` can still be
declared, but resolving a slot with one now fails the step rather than silently sorting
the wrong way. This was the same treatment `budget.evict` got in pass 1 — declared and
carried, not read — until a later pass built the budget; see below.

A later look found that the two are not deferred for the same reason, and the difference
matters if anyone plans on them. `recency` is buildable whenever somebody wants it: the fold
would have to record when each member was last written, which it does not today, and the one
real decision is which end of the prompt the most recent member belongs at — a decision the
`whorl/slot-order-recency@1` version string exists to make visible, so guessing it now is the
expensive move rather than the cheap one. `rank` is a different thing. It names a member field
to sort by, and a member has no field to name: it is a ref and a version, or a piece of content
whose fields are its media type, size, hash and tags. `rank` is therefore not unbuilt but
unexpressible, and building it starts with a new field on `context.state.appended` and a
version bump — a permanent shape change, which is the class of decision this plan makes
deliberately and never by accident. `conversation-and-context.md` promises the syntax, so this
is written down where a reader meets the promise.

**Tombstones are not built either.** `onRemoved` stays a declared field nothing reads yet.
This was first written down as waiting on host policy — "how loudly" — and that was the wrong
reason. `onRemoved` is itself the whether, `tombstone` against `silent`, and the wording is
settled by the same argument that fixes the secret tombstone's: text a host chooses is text
`renderedHash` covers but no version names, so the framework picks it. A later look found
three real reasons, and the first one alone defers the feature past this stage.

**A tombstone cannot be recorded on `context.assembled` as the field is shaped.** The `slots`
field holds a `RenderedSlotMember` per member, and its `member` is a `RecordedSlotMember`,
which is a pinned `ref` or an inline `value` — both of which carry content. A tombstone has
none. Recording one needs a third variant, and skipping the record is not an option: the
tombstone's text goes into the rendered bytes, `renderedHash` covers those bytes, and `slots`
is what a rebuild reads to reproduce them. Nor can an optional flag beside the old pin do it
under must-ignore — a reader that ignored the flag would render the removed member's content
as though it were still there, which is worse than not rendering it. That is a reading-rules
change, so it is a `context.assembled` v4, and it lands with the blob store's pass alongside
`rank` rather than on its own.

**The fold has no position to render the marker at.** `foldSlotOperation` does
`members.delete(key)`, so a removed member leaves no trace in the folded state, and "a brief
marker at the position" has no position. This one needs no permanent change — the removals are
already on the log, in order — but it does change `SetState`'s shape, which every fold consumer
sees.

**A `state.clear` makes tombstones unbounded.** One clear of a five-hundred-member slot would
put five hundred markers in the prompt, on every step after it, forever. This is the same
failure the slot budget's deviation had and it is a layer up, where there is no obvious bounded
answer: a count reads as nothing to a model, and the marker exists to be read by one.

#### What pass 3 settled

**A run-scope fold needs more than a driver read, because `LogWriter` drops a record out
of its own buffer the moment it becomes durable.** Nothing on the run stream is durable
until `flushThrough` runs, and the loop only flushes at a handful of barriers — so a plain
disk read of a run's own stream, mid-step, would miss whatever that same step just wrote.
`RunWriter` now keeps `ownEvents`, every durable event it has ever staged, flushed or not,
for its whole lifetime. `foldRunSlotState` and the proposal emitter both fold from a
merge of a driver read (for a resumed run's prior history) and `ownEvents` (for what this
session staged), deduped by `seq`. This is what makes "the very next step sees a mid-run
write" true with no second flush point added to the run — the plan's own constraint.

**`RunWriter.recordEvent` is the run-stream escape hatch, shaped like `stage` rather than
like `ConversationWriter.recordEvent`.** Sync and buffered, not async-and-flushed: a run
stages many of these across one step and already batches everything else through one
flush per step. It takes `initiator` as an explicit argument rather than a table lookup,
because a slot operation's initiator varies per call — system for a hook, model for an
augmenting tool, user for a direct mid-run write — which a fixed `Record<RunEventType,
Initiator>` can't express. `context.state.appended`/`denied` become the first genuinely
dual-scope event types for it, typed via `DurableEvent` rather than a shape of their own.

**A slot operation's own actor is now recorded on the payload, separately from the
envelope's `initiator`.** Before pass 3 the two were always the same value — every write
came straight from a direct host call whose context matched the operation. The
pre-assembly hook breaks that: the loop stages everything a hook proposes under
`initiator: 'system'` on the envelope, even when the operation itself says `model` or
`user` (whoever `checkOperation` actually gated `addBy`/`removeBy` against). Leaving that
second value unrecorded would have made it permanently unrecoverable the moment a hook
first used it, so `ContextStateFields` gained its own `initiator` field and
`CONTEXT_STATE_APPENDED_VERSION`/`DENIED_VERSION` moved to 3 for it. A record from before
that bump has no such field; reading one back falls to the envelope's `initiator`, which
is exactly right for every record old enough to have been written before the two values
could ever disagree.

**The pre-assembly hook only ever sees a shared, in-memory slot-state cache — never a
re-read — within one step.** The emitter seeds a `FoldedSlotState` per declared slot once,
from whatever's on disk plus `ownEvents`, then updates it in place with the slots
package's pure `foldSlotOperation` after every accepted write. Two `propose` calls
against the same slot, in one hook or across several hooks in one step, see each other's
effect immediately. `checkOperation` — reached through `appendSlotOperation`/
`appendSlotOperationToRun` — always runs against state that already reflects everything
this step has written so far.

**`headBefore` moves to after the hooks run, not before.** A hook's own `appendMessage`,
or a compaction it triggers, moves the conversation head. Capturing the pre-hook head and
checking the model's eventual answer against it would make every step with an active hook
fail as a stale head, even though nothing actually raced.

**A hook-skip deviation and a hook's provenance are loop-computed, and never reach
`AssemblyPolicy`.** Neither changes the rendered bytes, so neither belongs in
`AssemblyInput` — `decide`/`replay` stay ignorant of hooks entirely. The loop prepends
`proposal-hook-skipped` deviations onto whatever `decide` returned and splices
`proposalHookVersions` alongside, right where `context.assembled` gets staged.

**A substitution range needs no `anchor` field, unlike a slot operation.** A summary node
is always positioned structurally after the range it replaces, so a substitution's
`toNodeId` being on the path already implies the whole range is; `selectByPath`'s ordering
machinery isn't needed because a substitution is either wholly live or wholly abandoned,
never partially ordered against another one. `resolveActiveSubstitutions` has to discover
`context.compacted` across every run stream `StorageDriver.listStreams` names, since the
event is run-scoped only and a later run has no run-local memory of an earlier one's
compaction.

**Compaction's flush is the one deliberate exception to "a run's own events buffer until
step end."** `compactRange` flushes `context.compacted` through immediately, unlike
everything else a run stages. `resolveActiveSubstitutions` is a plain disk read with no
`ownEvents`-style in-memory fallback, so without this flush the very next step on the
_same_ run would not see the compaction it just produced — the one place in this pass
where the buffering discipline pass 1 set (one fsync per step) is deliberately not what
compaction wants, and the tradeoff is one extra fsync per compaction, not per step.

**Compaction is `runTurn` reused, not reimplemented.** `compactRange` builds a small
`AssemblyPolicy` that delegates to `DEFAULT_POLICY.decide`/`.replay` against a path sliced
to the requested range, wrapping the result with a leading instructions block and its own
`assemblyPolicyId`/`Version`. Every other field — restatement, hashes, tool bookkeeping —
stays complete and honest for free. The child borrows the same `ConversationWriter` the
parent has rather than opening a second handle, and its summary becomes the new head
through the child's own ordinary `appendMessage`, which is what lets partial and
hierarchical compaction compose with no special-casing: each later compaction targets a
later range, earlier summaries stay put, and a fork back to before a compaction naturally
never sees it.

**A substitution splices in at the node level, before `planUnpaired` runs, not at the
block level.** The summary `MessageNode` replaces the range's nodes in the list
`inPlay(...)` returns; unpaired-call handling, grouping, and eviction then run unmodified
against the spliced list, exactly as if the summary had always been there.

**`compactRange` refuses a range that would split a tool call from its result** —
`unbalanced-range`, one of the two checks it runs before ever starting the child turn
(the other, `invalid-range`, is `fromNodeId`/`toNodeId` not both being an ancestor-or-self
pair on the current path). A range whose `toNodeId` lands between an assistant node's
tool call and that call's answer would otherwise compact the call away into the summary
while leaving the answer on the parent's future path uncompacted — a `tool-result` block
with no `tool-call` before it, which every provider refuses. This was a gap in the pass's
original sketch, closed during review rather than left accidental.

#### What the slot budget settled

**`budget` is built, and it turned out to need no new permanent shape.** `maxMembers` and
`evict: 'oldest'` now decide how many of a set slot's members reach the prompt. Three things
made it small enough to do in one pass.

The trim lives in `resolveTurnSlots`, before any resolver runs. That was not only about cost —
though it is the difference between a thousand resolver calls a step and twenty — it is also
what makes the rest of assembly need no changes at all: `decide` gets a list that is already
the right length, so the slot block stays the thing that is never evicted.

Nothing new was written on `context.assembled`. A recipe field would have meant a v4 bump,
which is the blob store's pass, not this one. `deviations[]` is an open vocabulary by design,
so `slot-budget-evicted` — slot, `evictedCount`, `maxMembers` — costs no bump, and
`assemblyPolicyVersion` already answers "did the eviction code change".

The deviation carries a count and not the keys, and that is the one place this shape could
have gone wrong quietly. It is written on every step a slot stays over, so keys would put a
record on the log whose size grows with the slot: a thousand members against a budget of
twenty is nine hundred and eighty names, on every step of every run, forever. The `evicted`
deviation for messages does not have this problem — it names what one step dropped from a
path assembly already held. A count is bounded, and the identity is not lost: the members
that went are the oldest `evictedCount` of the slot at that step's head, which is the same
fold a rebuild has to do anyway.

`contextIntegrity` stays `reconstructible`. Which members fit follows from the declaration and
the tree, so a rebuild reaches the same answer; drift is the case where it does not, which is
why drift alone downgrades. But it stays reconstructible in a narrower way than an evicted
message does: an `evicted` deviation names the nodes and `replay` applies them, whereas the
budget trim happened before the policy ever ran, so `replay` re-decides it and gets the same
bytes only while `maxMembers` is what it was. That is the same narrower guarantee slots already
took by pinning a `ref` instead of recording its text.

**`evict` is now a closed set with one member in it, and `maxMembers` is refused on a
register slot.** `evict` was a free string; nothing in the repo had ever written a value
other than `oldest`. Least-recently-used is the obvious second one and is blocked on exactly
what `recency` ordering is blocked on — nothing records when a member was last written — so
naming it in the type would have promised something no fold can answer. A register slot holds
one value, so "at most twenty of it" is a typo rather than a policy, and `parseSlotDeclaration`
says so instead of carrying a field nothing reads.

**A budget bounds the prompt, not the log.** Every accepted operation is still permanent and
every step still folds all of them. A slot somebody adds to forever costs a growing fold
forever; what the budget stops is it costing a growing prompt. Bounding the storage is
compaction's job, not this one's.

**Four rendering decisions shipped together as `whorl/default@3`.** Each one changes the bytes
that go out, so shipping them separately would have spent three version bumps on one afternoon's
work. They are argued in [`default-assembly-policy.md`](./default-assembly-policy.md), and what
each one turned into is:

- `slotBlockPosition`, `after` or `before`, defaulting to `after` and recorded in the recipe.
  The host decides what reaches the model at every rung of the ladder, not only at the rung
  where it has written its own policy.
- One `data` part per slot member instead of one per slot, sourced by the member's key and
  falling back to the slot's name. `packages/anthropic/src/render.ts` already wrapped one
  element per part, so the renderer needed no change for this one.
- A member renderer on the slot declaration, under the resolver discipline — pure, declared,
  versioned, named in the recipe, and downgrading to `snapshot-only` if it cannot promise that.
- One cache breakpoint at the end of the stable prefix, named by the policy and written by the
  renderer. It is derived from the layout rather than fixed at a position, so it stays correct
  when a host moves the slot block and tells that host what the move cost.

A fifth change rode along, because the second one made it necessary: the budget estimate now
charges the provider's wrapper around each data part. The next section is what the build settled.

#### What `whorl/default@3` settled

**Three new fields on `context.assembled`, and none of them moved it to v5.**
`slotBlockPosition`, `memberRendererVersions`, and `cacheBreakpoint` are all optional and all
additive, and must-ignore makes an addition non-breaking: an older reader skips a key it does not
know and reads the rest. What would have forced a bump is the tempting alternative — putting
member renderers into `resolverVersions[]`, which today means "every resolver that ran" and
nothing else. Widening it would change what an existing field says for every reader already using
it, and that is the break, not the extra key. It is the same line the tombstone decision drew
under v4 below: a version number is cheap, and a shape people have already read is not.

**A renderer that never ran was about to be recorded as having run, and it would have been
wrong forever without anything failing.** The first cut of `memberRendererVersions` named every
slot that declared a renderer and held any members at all. But two kinds of member never reach a
renderer — a `secret` part, and one whose bytes were dropped before the log, both of which render
the framework's fixed tombstone — so a slot holding nothing but secrets named a renderer that had
not written a byte. With `reconstructible: false` on that renderer, it also stamped
`snapshot-only` on a step whose slot bytes were the framework's own text. The fix is one predicate
used by both the text path and the record, so what is written down cannot disagree with what ran.
The same predicate keeps a `ref` nothing resolved away from host code, which matters for a
different reason: without it, a renderer would ship a placeholder where the assembly error used to
be, turning a loud failure into a quiet one.

**`decide` and `replay` had two new chances to drift apart, and each got one function instead of
two.** The order of the three regions is `layout()`; where the cache breakpoint goes is
`findBreakpoint()`; both passes call both. The two passes have to produce identical bytes, and a
rule written in two places is a rule that can be edited in one. Sharing the function is also what
makes the lockstep test worth having — it checks that the same inputs give the same blocks, rather
than checking that somebody remembered to make the same edit twice.

**`replay` reads `slotBlockPosition` from the config it is handed, not from the record.** Same
posture it already takes for `includeDate`, `includeInterrupted`, and the system prompt. The
recipe records the field so a reconstructor can build the right config in the first place, not so
`replay` can read it back out. Getting this backwards would look like it worked, because the two
agree on every step whose config has not changed — which is every step anyone would test.

**The stable prefix could not be defined the way the companion document defined it.**
`default-assembly-policy.md` said the `after` prefix was the system prompt plus every transcript
node budget eviction cannot reach. Eviction is oldest first, so the nodes it cannot reach are the
newest ones, at the end of the transcript — a set that is never a front, which collapses the
definition to the system prompt alone whenever eviction is live. What was built asks a yes-or-no
question instead: did anything get dropped this step. Nothing dropped means the front of the
transcript is untouched and the cut goes at the end of it; something dropped means the front moved
and the cut falls back to the system region. The document now says that.

**"Dropped", not "over budget".** A path where everything left is pinned can be over its target
with nothing having been trimmed, and a transcript nothing left is as stable as one that was never
near the limit. `decide` reads the eviction result's `dropped` list. `replay` reads whether an
`evicted` deviation is present at all, rather than the node ids on it, because `decide` writes that
deviation exactly when something left — so the two still agree about a record whose node ids a
reader could not parse.

**The wrapper around a data part stopped being a rounding error once there was one per member.**
The budget estimate never counted the tag a provider wraps a data part in, on the argument that
the headroom absorbs a few bytes. That was a few bytes per slot. It is a few bytes per member now,
so a slot of many small members can clear the eviction search and then fail the hard-limit check —
where, by design, there is no second eviction round to save it. The estimate charges a fixed
allowance for the tag. It is a floor rather than an exact number, because a source name containing
a quote costs more to escape, and it is wrong in the safe direction.

**The system parameter is an array now, always, and that is what took the Anthropic renderer to
`anthropic/messages@2`.** `cache_control` goes on a content block, and the breakpoint moves
between the system region and the end of the transcript as eviction fires and stops. A shape that
changed along with the flag would rewrite the system bytes from one step to the next for a reason
that has nothing to do with the prompt, so there is one shape and one code path. The golden-hash
test is what turned this into a decision instead of a surprise — it failed, the new bytes were
written out by hand, and only the hash was taken from the failure.

**A member renderer can declare itself non-reconstructible; a resolver still cannot, and that
asymmetry was left standing.** `Resolver` is `{ id, version, resolve }` and nothing more, so the
only thing that marks a step `snapshot-only` on a resolver's account is drift, which the policy
works out for itself. Adding the flag to `Resolver` for symmetry was refused as a rider: it is
host-implemented surface, the asymmetry breaks nothing today, and a permanent field added because
it looked tidy beside a new one is how surface grows. Recorded here so the next reader knows the
gap is a decision and not an oversight, and so the trigger is written down — the first resolver
that genuinely cannot promise the same bytes twice.

#### What the two `replay` bugs settled

**Both bugs were the same bug twice: `decide` and `replay` agreeing was a property the suite
asserted, over paths that could not disagree.** The lockstep check — run `decide`, hand its
deviations to `replay`, compare the blocks — has been there since the policy's first commit, and
it passed the whole way. What it never had was a path where eviction reached an assistant node
that had a synthesized tool result beside it, or a slot carrying a budget record. Each one is a
five-line fixture, and each fails the moment it exists. A property is only as wide as the fixtures
under it. The check landed with the policy, tool calls came a stage later and the slot budget a
stage after that, and neither of those passes went back and widened it.

**A synthesized tool result has no node id, so `replay` was filtering blocks where `decide`
filtered groups.** `decide` evicts whole groups, and a group is an assistant node plus the tool
results under it. `replay` was dropping any block whose `nodeId` was named by the `evicted`
record — and a synthesized result is not a node, so it has no id and was never named. Evict the
assistant that asked for the call and the result stayed behind it: a `tool` block with no call in
front of it, which providers refuse outright. Every step this happened on had a `renderedHash`
that no longer rebuilt, and nothing said so. Both passes now group first and drop whole groups.

**The other route would have written a new field onto a permanent event, and it was refused.**
`decide` could have recorded the synthesized `toolCallId`s on the `evicted` deviation so `replay`
had names for them. That buys nothing the record already implies: `buildTranscript` emits a
synthesized result in the same pass as the assistant block that asked for it, so it always joins
that node's group, and every group over a built transcript therefore carries at least one node id.
Naming the nodes already names the groups whole. A permanent field paid for by an argument the
code can make on its own is surface that never comes back off.

**`replay` gained one `case` for `slot-budget-evicted` rather than a `default` that shrugs.** The
arm does nothing, and doing nothing is still worth spelling out: the members that did not fit were
left out by `resolveTurnSlots` before the policy ran, so both passes are handed the same short
list. The tempting alternative was to make the unknown-kind `default:` tolerant. Must-ignore is a
promise about a field some newer producer wrote, made by readers who can safely carry on without
it. `replay` is the code whose whole job is reproducing bytes, and a quiet skip there hands back a
payload that looks fine, is wrong, and says nothing — which is the exact failure the loud
`default:` was put there to prevent. So the tolerance stays off, and every kind this build writes
gets an arm, even the arms that are empty.

**Neither fix bumps `whorl/default@3`.** `decide` is untouched, so the bytes that went out are
still the bytes that went out. What changed is that `replay` now reaches them. A version bump
would claim the payload moved, and it did not — every `renderedHash` that checked before still
checks, and the ones that could not be rebuilt now can be.

**Host code runs unguarded inside a turn in two places, and it is staying that way for now.** A
slot resolver's `resolve` and a slot's member renderer both run inside the step's try, which turns
an `AssemblyError` into a `step.failed` and rethrows everything else. So a plain `Error` out of
either one leaves the turn with no failure on the log at all. A proposal hook is the one that is
wrapped — a non-best-effort throw becomes `proposal-hook-failed` and the step fails properly — so
the gap is narrower than it first looks, and it is framework-wide rather than anything these fixes
introduced. Left alone rather than patched at two call sites, and written here so the next reader
finds it instead of rediscovering it.

### Stage 6 — The projections

**State: built.** Eight pieces are built. `packages/client`, the client-stream projection, is
a pure function that redacts one raw event down to what the client — the least trusted
consumer — may see, or drops it. `packages/http` is an HTTP host built on top of it.
`packages/browser` is the other end of that host: transport, a fold of the redacted stream
back into a tree, and the bookkeeping for work still in flight. `StreamHub` in `packages/log`
then replaced the host's per-connection polling with one shared tail per stream, and
`packages/memory` is a second storage driver that proves the driver contract — including the
new optional `watch` — is implementable by something other than SQLite. `packages/audit` is
the first reader that saves its place: a versioned filter over the log, checkpointed per
stream. `packages/metrics` is the second, and the first that has to remember anything;
building it moved the machinery both readers share down into `packages/log`.
`packages/diagnostics` is the last piece and the only one that is not a projection: it reads the
log, the transient channel, and the faults that can never become events, and it keeps no store.
Blob GC is not built.

Two-phase deletion is built. Its design calls were settled first, the way open call C settled
the assembly policy before stage 3 implemented it: `event-taxonomy.md` holds the mark event,
`event-log.md` the two phases, and `storage-driver.md` the gate and the driver method. The
build then implemented that specification rather than discovering one. What both decided is
recorded below.

Client stream, audit projection with its versioned filter, metrics projection with the
price sheet, diagnostics. Two-phase deletion with checkpoint gates. Blob GC with its grace
window.

#### What `packages/client` settled

**Redaction is content-tag-driven, not a second vocabulary.** A `revealTags` allow-set,
default `{user-content, model-output}`, decides whether a `ContentPart`'s bytes reach the
client or come back as metadata only. This reuses the five tags `docs/event-taxonomy.md`
already settled for storage, so "untagged or unrecognized means restricted" holds at the
client boundary for free — an allow-set a caller didn't widen was never going to contain a tag
this build has never heard of.

**The type allowlist is fixed, not host-configurable, for this pass.** `run.*`, `step.*`,
`message.appended`, `branch.created`, `path.moved`, `tool.call.*`, `context.compacted`, and
`model.response.completed`/`failed` reach the client, redacted per the content rule above.
`context.assembled` and `model.request.started` never do — they are the internal assembly
recipe. `context.state.*`, `guardrail.evaluated`, `approval.*`, and `config.changed` are left
out because nothing in the codebase emits them yet, the same "don't guess a shape before a
real emitter exists" reasoning stage 5 already used for slot tombstones and `SlotOrder`.

**Only `model.output.delta` passes through the transient channel by default.**
`model.reasoning.delta` is dropped — reasoning is `internal`-tagged — and `tool.arguments.delta`
is dropped too, under the same tool-io redaction the durable tool-call events get. Neither even
becomes a content-free presence signal in this pass.

**This is the one place in the codebase where "ignore what you don't recognize" reads
backwards.** Every reader elsewhere treats an unknown type or field as safe to keep, per the
must-ignore contract in `packages/events/README.md` — that's what lets the framework grow
without breaking consumers. A redaction boundary is the opposite: a type or tag this build has
never heard of has to be _excluded_, not forwarded, because passing it through unredacted is
exactly how something sensitive would leak the moment the vocabulary grows. `toClientEvent`'s
default case documents this explicitly, since it's the one spot the codebase's normal rule
would give the wrong answer if applied unthinkingly.

**No transport, no checkpoint, no resumability in this package.** `packages/client` produces one
redacted event at a time and has no notion of a subscriber, so it answers neither the fan-out
question nor the resumability one. Both are answered a layer up — `StreamHub` fans out and
`packages/http` resumes on per-stream cursors — and `docs/event-log.md` now records both.

#### What `packages/http` settled

**No auth.** A caller supplies `tenantId`/`principal` directly in the request, trusted as-is —
`docs/event-taxonomy.md` already says identity is entirely the host's problem, and
`packages/sqlite`'s own doc comment scopes it to "single-user development and test," so this
package doesn't invent a security stance stronger than the storage layer underneath it. A real
deployment needs an auth layer in front of it; that's explicitly out of scope here.

**Transport is SSE, and durable events are read by polling, not pushed.** `StorageDriver` has
no subscribe primitive — only `open` (append) and `read(fromSeq, limit)`. So each SSE
connection independently pages the log forward, waiting a short interval once a batch comes
back short, which doubles as catch-up and live tail with no special-casing between them
(`tail.ts`). Nothing coordinates across connections watching the same conversation; for the
single-process `SqliteDriver` this targets, that's a known, accepted scaling limit, not
something this pass solves.

**`model.output.delta` is fanned out in-process, separately from the durable poll.** It never
touches the log, so the only place it exists is the `sink` callback on the one in-flight
`runTurn`/`resumeTurn` call. A small pub-sub (`run-bus.ts`), keyed by conversation, carries it
from there to every SSE connection watching that conversation. The two channels are not
strictly interleaved — a delta and a durable event a few milliseconds apart may arrive at the
client in either order — which matches the framework's existing stance that a client
reconciles echoes and deltas on reconnect rather than trusting one total order across the
durable/transient split.

**Resumability is explicit per-stream cursors, not `Last-Event-ID`.** One SSE connection can
multiplex two independently-`seq`'d streams — a conversation and, optionally, one run — which
the browser's single-cursor reconnect doesn't model. So a client tracks the last `seq` it saw
per stream itself, from each `ClientEvent`'s own `seq`, and passes them back as
`sinceConversationSeq`/`sinceRunSeq` query params to resume. A synthetic `caught-up` frame
marks the catch-up-to-live boundary either way.

**One open `ConversationWriter` per conversation, for the process's life.** `openConversation`
fences any writer already open on that conversation, so opening fresh per request would fence
the host's own previous request out on its second call. No eviction yet — a real question for a
long-running multi-tenant deployment, but there's no usage data yet to size one against.

That reason was half right, in the way this codebase has now met twice — the deletion sweep
under stage 6 is the other. Cadence really is the host's and stays unsized: `idleWriterSweepMs`
is an interval a host picks, and unset means no timer at all. What was actually missing was not
policy but a fact the code could not answer, which for the deletion sweep was which conversations
are marked and here is which writers are free. A writer is handed out under a lease now, held for
as long as the run that took it, and the sweep only ever touches one nobody holds. Closing one a
run was still using would fail that run's next append, which is the whole reason this could not
be a timestamp and a `close`.

The sweep needs no clock. `closeIdle` gives an unleased writer one interval's grace and closes it
on the next, so one survives between one and two intervals after its last use — imprecision that
is fine for a cache and buys a pool with no timestamps to inject in a test.

The safety rests on an invariant worth stating: `openConversation` is called in
`conversation-pool.ts` and nowhere else in the package, so every writer here comes from the pool
and every write goes through a lease. A caller handing a pooled writer to something that outlives
its lease would break it, and that shape exists elsewhere — `expireSuspension` writes through a
writer its caller supplies.

**Two of the eight routes don't wait for the run they start.** `POST .../messages` and
`POST .../tool-result` respond as soon as the one write they're each responsible for is
durable, and let the SSE stream carry the rest — a turn can take a while, and there's no reason
to hold an HTTP request open for it when SSE already exists for exactly this.

**All four conversation commands are reachable now, and three of them wait for nothing.**
`POST .../branches`, `POST .../path`, and `POST .../deletion` each run one command at a leased
writer and answer once that write is on disk. They start no run, so there is nothing left in
flight and nothing to hand back a run id for: they answer 200, where the two turn-starting
routes answer 202. The lease goes back before anything else on the path can throw and pin it.

**`markDeleted` carries no `expectedHeadNodeId`, and this section used to say it did.**
The three routeless commands were described here as each carrying one. `commands.ts` says
otherwise, with the reason: deleting a conversation is not a claim about where it got to, and a
conversation can be deleted before anything was ever said in it. That is why the two
head-moving routes answer `{head, seq}` and the delete route answers `{seq}` alone. The day-one
table above is still right — it says all three _head-touching_ commands, which is what it means.

**One wire encoding for a command that lost, shared by every route that runs one.** 409 with
the actual head for a stale head, 410 for a deleted conversation. 410 rather than 409 because a
stale head is a race the caller can win by retrying from the head it is given, and a deleted
conversation is not coming back — telling a client to retry would be a lie. The messages route
had this inline and now uses the shared one, so there is one encoding rather than four copies
that drift.

**Two things a caller can get wrong are refused at the door, and they fail differently if they
are not.** Naming a node the conversation never held makes the writer throw a plain `TypeError` —
right for an in-process caller, which can only name a node it has seen, and a 500 to an HTTP
client. So the routes check the tree first, inside the writer callback, which is what still
releases the lease when the check throws. `reason` is the quieter one: unchecked, it is not an
error at all further down, it is a word copied into an event nobody ever rewrites, and the fold
keeps a reason it does not recognize rather than dropping it. So `edit`, `regenerate`, `retry`,
`fork` on a branch and `user-request`, `retention`, `admin` on a delete are read against the
closed set. Both answer 400.

**Marking an already-marked conversation answers 410, and that one is a call rather than a
consequence.** The command rejects with `deleted`, the host's one rule maps that to 410, and the
caller is told the thing it asked for has already happened. The other reading is live: a second
delete got what it wanted, so 200. Uniformity won because every other route reaching a deleted
conversation says 410, and a client that has to learn one exception per route is the worse
surface.

**Two gaps these routes leave, named rather than fixed.** The mark does not stop a run already
running: the host keys its abort controllers by run id with nothing that maps a conversation to
its runs, so a turn in flight when the mark lands keeps going until its next append is refused.
`event-log.md` wants "no run may start or resume" from the mark onward, and enforcing that needs
an index the host does not have. The second is that the branch route starts no run, so a fork's
first message never gets a reply over HTTP. The way to get one today is `POST .../path` back to
the older node and then `POST .../messages`, which forks the tree's shape but writes no
`branch.created` — and with it goes the `reason` an audit reads to tell an edit from a retry.
Starting a turn from the branch route, answering `202 {runId, head, seq}` the way the messages
route does, is what would close it.

#### What `packages/browser` settled

**The browser's fold is its own code, not a reuse of `packages/conversation`'s.** The two look
alike but take different input: the conversation package folds raw events straight off the
log, and the browser only ever sees the redacted shape that survives `packages/client`. So the
browser package depends on `packages/client` and `packages/events` and nothing else, and it
re-declares the three event-type strings it needs rather than importing them, which is what
keeps that dependency off. Both folds share one habit — never throw on wire data, and ignore an
event that doesn't apply, whether it's an unknown shape, a repeat, or a parent not seen yet.

**`EventSource` is not used.** It cannot set query parameters when it reconnects, and the host
reads no `Last-Event-ID` — the resume contract is the two per-stream cursors the http pass
settled. So the transport is a hand-written SSE reader with its own reconnect loop, tracking
each stream's `seq` from the parsed event rather than from the SSE `id:` line, which carries no
scope tag and would need the same parse anyway.

**Streaming text and pending tool calls are one mechanism, not two.** Both are provisional
progress waiting for a durable record to supersede it, so both are tracked in one place. They
clear differently: a delta clears when its own run and step report a response, straight off the
envelope, and a tool call clears only when its outcome is actually visible in the folded tree,
which is what a "still waiting on" list in a UI should follow.

**The duplicate filter remembers 1024 event ids, not all of them.** The cursors already stop
the host from resending old events, so the only duplicates are the small overlap around a
reconnect. An unbounded set would have grown for as long as the page stayed open.

**The facade is `getState`/`subscribe` and plain methods.** No framework is assumed, so a
React or Svelte adapter wraps it rather than being it, and it follows the same
interface-plus-factory shape `createHttpHost` already uses.

#### What the run status markers settled

**A run's lifecycle events are only findable by someone who already knows the run's id.** They
live on the run stream, so a page that reloaded in the middle of a turn saw a conversation that
looked idle. The fix is a minimal marker mirrored onto the conversation stream — running,
paused, finished — the same trick `tool.call.expired` already uses to put a run-scoped fact
where a conversation reader will meet it. The payload names its own `runId`, because the
envelope has no run on the conversation scope, and a paused marker also names the tool call
being waited on.

**A marker is a pointer, never the truth.** A failed marker write is swallowed and the run
carries on: a run must not fail because a note about it could not be written. That is safe
because a client that follows a marker then reads the run stream, which is the actual record —
so a marker left stale corrects itself on the next read.

**Sub-agent runs write no markers.** A compaction's own summarization turn is not the run a
client should be following, and mirroring it would make the conversation's status flip to a run
the user never asked about.

**The client applies markers only once it is caught up.** Replaying a conversation's history
walks past every run that ever ran, and adopting each one in turn would mean a reconnect per
marker. So the last marker seen during catch-up is remembered and applied once, at the end.

#### What the stream hub settled

**One shared tail per stream, however many subscribers watch it.** `StreamHub` in
`packages/log` runs a single read loop per stream, hands each batch to every subscriber, and
drops the loop when the last one leaves. Three tabs on one conversation now cost one read per
event instead of three. This replaces the per-connection polling the http pass settled above,
along with the scaling limit that pass accepted: the SSE half is unchanged, and what drives the
reading underneath it is not.

**A wake is a hint, never data.** This is the load-bearing rule, and everything else here rests
on it. A wake carries how far a stream now reaches; the records always come from
`driver.read`. So a hint that is late, wrong, repeated, or lost costs a reader some latency and
nothing else. That is what lets the wake channel be lossy — Redis pub/sub, NATS, Postgres
`LISTEN/NOTIFY` all qualify — and it is why the log never has to become a message broker to
scale. `scaling.md` carries the argument and the ladder from one SQLite process to many nodes.

**There are three wake sources and the poll is the backstop, not the delivery.** A writer in
this process pokes the hub through `LogNotifier` when a flush lands, which is the default and
needs no infrastructure at all. A driver that can hear about appends from other processes feeds
the same path through the optional `watch`. The poll is always on underneath both: fast (250 ms)
for a stream that has never been woken, because for that stream the poll _is_ delivery, and slow
(1 s backing off to 30 s) once a wake source has proven itself. A host that knows its wakes
cover everything passes `trustedWake` and starts every stream slow.

**`watch` is optional on the driver, and the reference driver deliberately does not have it.**
`node:sqlite`'s change hooks only fire for writes on the same connection, so a SQLite `watch`
would repeat what the in-process poke already said and reveal nothing about another process.
`packages/memory` implements it instead — an in-process driver that keeps everything in a Map
and passes the whole conformance kit. One contract, two drivers, and both the skip and the pass
visible in one test run. The kit proves that hints arrive, reach the tail, stay isolated per
stream, and stop on abort; no test can prove a driver never drops one, and none needs to.

**Adding `watch` does not reopen the rejected opaque epoch token.** That rejection was about
moving the meaning of a stale writer inside a driver where the kit could not test it. `watch` is
the opposite shape: an optimization that degrades to the poll, over a mechanism the framework
still fully owns.

**The delta fan-out became an interface, `DeltaBus`.** The in-process `RunBus` is now one
implementation of it, so a host can swap in one that crosses processes. Deltas are losable
echoes, each superseded by a durable event, so an unreliable transport is a correct one — the
same property the wake channel has, which is why one piece of pub/sub can carry both.

**The writer pool gained exactly one eviction path: a writer another process has fenced.**
Without it, the first time a second host opened the same conversation, this host's cached writer
would fail every request from then on. Shutdown also waits for runs still writing before it
closes the writers underneath them. Idle eviction came later, under the http pass above, once
leases made "nobody is using this" a fact the pool held rather than a guess.

#### What the audit projection settled

**Audit keeps every tool call, not only the mutating ones.** `event-log.md` scopes the default
filter to "mutating tool calls", and whether a call was mutating is written on
`tool.call.started` and nowhere else. Narrowing the other tool events to match would mean
remembering, per call, what its start said — state that has to survive a restart, and a restart
that lost it would leave a hole nothing would ever know about. The wider scope costs rows about
read-only calls. `effectful` is on the record either way, so nothing loses the distinction.

**A filter carries its own version, and it is not optional.** An `AuditFilter` is a version and
a predicate together, so a caller who widens the scope has to say which version their records
were written under. A widened filter still stamping the shipped number would make the trail
permanently unreadable: every record would claim a scope it was not written with, and "why is
this missing from audit" would stop having an answer — which is the whole reason the filter is
versioned.

**Approvals match on a prefix rather than a guessed name.** Nothing writes an `approval.*` or
`config.changed` event yet, and both are in the default scope anyway, so the day something does
write one audit keeps it instead of missing it until somebody notices. The prefix is matched
because the rest of the name is not settled, and a guessed suffix would fail silently. This is
the opposite of the call `packages/client` made about the same types, and both are right: a
client needs a designed shape before it can render one, audit needs the envelope and has it
already.

**An in-scope type with no payload reader still becomes a record.** Who acted, when, under
which trace, which run, and which run above that — that is most of what audit is for, and the
log is retained, so a later build can re-project the same events with the details filled in.
What does not pass through is the raw payload. `packages/client` also drops what it does not
recognize, and this looks like the same rule but is not: the client's reason is who is reading,
audit's is how long the copy lives. A raw payload copied into the longest-retention store would
still be sitting there after the conversation it came from was deleted.

**Content is proof, never content.** Where an event carried a `ContentPart`, the record keeps
media type, size, hash, and tags. All four are already on every variant of `ContentPart`, put
there for exactly this, so audit needed no new machinery and reuses nothing from
`packages/client` — that maps a part to something renderable, this maps it to something that
outlives the content's deletion.

**The ordering rule is the reader's, and a store may take it.** Records durable first, then the
checkpoint, never the other way round: a checkpoint ahead of its work lets deletion destroy a
record nobody read. A store that lives in the same database as the log can write both in one
transaction and say so; leaving that flag off costs a second write and never costs a record.
The two writes not being atomic is why an audit record carries the source event's id — a
restart folds those events again, and a store keyed on that id overwrites instead of doubling.

**A record it cannot read stops the stream there.** Everything before the bad record is made
durable and checkpointed, and the stream advances no further. That includes a record whose
envelope version is newer than this build's, which is the one case the must-ignore contract
already refuses to guess at. Reading past it would leave a hole nothing knows about; stopping
shows up as lag.

**Which streams exist is the one thing a fold cannot answer about itself.** A conversation's
tool calls are spread across its own stream, one per run, and one per sub-agent run under
those. So `followConversation` asks the driver through `listStreams`, and keeps asking, because
a run that starts in a minute has no stream yet. The `run.status.changed` markers look like
they would do instead and do not: they are written best-effort, and sub-agent runs write none —
which are exactly the runs the "acting on behalf of" chain exists to record.

**Lag is computed from outside the reader.** `readerLag` takes a driver, a reader name, and a
stream, because the reader in question may be gone — that is the failure the number exists to
catch. It finds the end of the stream by reading forward rather than by opening it, since
`open` mints a fresh epoch and peeking that way would fence whichever writer holds the stream.
A caught-up reader costs one short read.

**Cold start across a whole deployment is not built.** Walking `listTenants` to
`listConversations` to every conversation is the documented way in for a projection rebuilding
from scratch, and it needs paging and cadence policy there is no usage to size yet. A host
follows the conversations it knows about.

Half of that is answered now, by the first thing that actually needed it. The deletion sweep
below wanted one tenant walked exhaustively, and a recency-ordered listing with a limit could
not give it: a frozen conversation sinks as its wait grows, so the walk misses exactly what it
came for. So `listConversations` gained `order: 'id'` with an `after` cursor, and paging is a
solved problem for any caller. Cadence is still unsized, and deliberately so — every schedule
in this framework belongs to the host, and there is still no deployment-wide rebuild asking for
one.

#### What the deletion specification settled

The design calls are in the three documents named above. What belongs here is where the code
goes and what it disturbs.

**Done when:** a conversation can be deleted, refuses every write from that moment, waits for
a registered reader that has not caught up, destroys once it has, and cannot be brought back
by a writer that was holding it. `packages/conversation/src/destroy.test.ts` covers the mark,
the freeze on all four write paths, and the runner's four outcomes;
`packages/log/src/gate.test.ts` covers the watermark, the register's two states, and the
unregistered row the gate must ignore; the conformance kit covers the driver half against
both drivers, including the tombstone, the compare-and-set refusal, and the append from a
handle opened before the deletion; `packages/run/src/loop.test.ts` and `suspend.test.ts`
cover a run refused before it opens a stream, one deleted mid-answer, and a resume refused.

**No new package.** The gate is a watermark over checkpoints, which is `packages/log`'s
subject, and so is `destroyConversation` on the driver. The mark event, the command that
writes it, the freeze, and the runner that finds marks and calls destroy are
`packages/conversation`'s, because the mark is a conversation fact and `packages/log` must not
depend on the package above it. This is the stage 2 call about not doubling the scaffolding,
applied again.

**The freeze has to cover every write, not only the three head-touching commands.**
`ConversationWriter.recordEvent` takes no `expectedHeadNodeId` and touches no tree, so a
freeze bolted onto the stale-head check would leave that path open and the tail moving —
which is the one thing the gate cannot survive. `resumeTurn` needs its own check for the same
reason and a worse one: it validates by reading the run stream and never folds the
conversation, so nothing it currently reads could tell it the conversation is gone. Its
"validates before it opens anything" rule gains one more thing to validate.

**A run already in flight is why the driver method takes verified tails.** The freeze stops
new work, but a run mid-step holds its own stream and only learns about the mark when its next
conversation write is refused. Until then its stream grows. The compare-and-set is not
belt-and-braces on a door the freeze already closed; it is the only thing covering that
window, which is also why the conformance kit has to test it.

**Two things the gate needs turned out to be true already, and were checked rather than
assumed.** `packages/audit` moves its checkpoint by read position, not by how many records it
wrote, so a run stream with no tool calls in it still advances to the end — without that, no
conversation that never called a tool could ever be destroyed. And `RunWriter.recordStatus`
already swallows a failed marker write, which is what the freeze now makes it meet routinely
instead of never. Neither needs a change. Both are now stated in `storage-driver.md` and
`event-taxonomy.md`, because the gate rests on them and a second reader has to honour the
first one too.

**`ApplyResult` gains a second rejection reason.** `stale-head` has been the only member of
that vocabulary, and `deleted` joins it. It is client-visible surface, and it is the reason
the field was a named vocabulary rather than a boolean from the start.

**`AUDIT_FILTER_VERSION` goes to 2.** The mark joins the default scope, because "who deleted
this conversation, and when" is exactly the question audit exists to answer. Widening the
default filter is precisely what that version number is for, and records already written under
version 1 correctly claim the narrower scope.

**`packages/audit` gains a dependency on `packages/conversation`.** It already imports the
tool-call type constants from `packages/run` for the same reason. `packages/browser` re-declares
the event-type strings it needs rather than taking the dependency, and that is not the model to
copy here: it does that to keep a browser bundle's dependency list at two packages, a constraint
a server-side projection does not have. One constant, one definition.

Three more the build settled, none of them foreseen in the write-up above.

**A deleted conversation is `410 Gone` over HTTP, not the `409` a stale head gets.** The two
rejections travel the same code path out of the writer, and answering both with 409 would tell
a client to retry against something that will never accept a write again. `packages/browser`
gets its own error type for it rather than a generic failure, for the same reason. There is
still no route that deletes a conversation — the host calls `markDeleted` itself — because
who may delete one is an authorization question, and this host has no auth to answer it with.

**A refused run reports `conversation-deleted`, its own code beside `stale-head`.** Three
places produce it: a run refused before it opens anything, one whose answer had nowhere to go
because the conversation went while the model was streaming, and a resume that arrives after
the conversation is gone. The last one needed its own check — `resumeTurn` validates by
reading the run stream, which says nothing about whether the conversation still exists.

**Nothing is recorded about a refused run.** A run refused before it opens writes no event at
all, because the only places to write one are a conversation that takes no more writes and a
run stream that opening would create — which is the thing being refused. A run refused
mid-flight does write `run.failed` to the stream it already holds, since that stream exists
and its own end is a fact worth having until it goes.

**The mark is not in `packages/client`'s type allowlist, so a watching tab learns from the
410 and not from the stream.** A conversation deleted under an open tab simply stops
producing events, and the tab finds out when it next tries to write. That is a real gap and
it is left open on purpose: what a client should be shown about a deleted conversation is a
design question with no consumer to answer it yet, and the redaction boundary is the one
place in this codebase where guessing at a shape is the expensive mistake. It is the same
call `packages/client` already made about `approval.*` and `config.changed`. Widening the
allowlist later is additive and breaks nothing.

One more, taken later, once the deadline made the gap loud.

**A deletion nobody comes back for is findable now, and getting there fixed the driver rather
than this package.** `destroyMarkedConversation` runs for a conversation a caller names, so the
only host that ever learned a deletion was stuck was one that had written down which deletions
it started — and a host that crashed between the mark and its own note had nothing to look up.
The stated reason for leaving it there was that a sweep needed paging and cadence policy nobody
had sized. Cadence, yes, and it stays the host's: `findMarkedConversations` is a query with no
schedule, like `findExpiredSuspensions` and `findStalledRuns` before it. Paging was not a policy
question at all. It was a missing driver capability, and the shape of what was missing is the
part worth keeping: `listConversations` orders by recent activity, a marked conversation is
frozen and so never active again, and a limit-and-no-cursor listing therefore sinks a deletion
out of reach at exactly the rate its wait grows. The listing could not have been paged to the
end even with a cursor, because activity moves while a walk runs. So the ordering had to be by
something that does not move, which is the id — `order: 'id'` with an `after` cursor, argued in
`storage-driver.md` and qualified against both drivers.

The finding stays true and is worth stating on its own: **an ordering and a cursor are not the
same feature.** A cursor over a mutable sort key looks like paging and silently skips rows, and
a skipped row is indistinguishable from a row that was never there. Which is why `after` without
`order: 'id'` throws instead of answering.

What it costs is a fold of each conversation's own stream, end to end — its runs are untouched,
since the mark is never written to one, but a conversation's own stream is the long one. That is
the price of asking the log instead of an index, and it puts the sweep on an operator's command
or a slow timer. The alternative was a driver that records that a conversation was marked, and
that is the line `storage-driver.md` draws: the driver answers what streams it holds, never what
happened in them.

#### What the metrics projection settled

The expensive half was already paid for. `usage` on `model.response.completed`, `firstTokenAt`
and `lastTokenAt` beside it, and `durationMs` on every tool call were all written into events
nobody read, stages ago. So this was purely a new reader, and the only real design work was
what a second reader does to the first one.

**Metrics is the first projection that has to remember anything, and the state it holds is
rebuilt by reading rather than by saving.** Audit is one event in, one record out. Metrics is
not: almost every number it wants is the distance between two events, and the model a response
is priced against is not on the response at all — `model.response.completed` carries neither
`model` nor `providerId`, both of which are on `model.request.started`. So the join is not a
convenience, and a restart that landed between a request and its answer would lose it silently.
The fold answers that by starting at the beginning of a run stream rather than at its
checkpoint, and re-deriving what it lost. Everything below the checkpoint is folded for its
state and produces nothing, because it was already made durable before the checkpoint passed it.

**The state it is rebuilding is five fields, which is the argument for not persisting it.** One
run start, its kind and eval provenance, one open step and one open request — because the loop
runs one step at a time and one model call per step. Nothing grows with the length of the run.
Persisting that beside the checkpoint would mean either widening `saveCheckpoint` past a number,
a change to every driver for one reader's convenience, or a second durability contract in every
host store with two crash windows where there was one.

**A stream the reader has already finished is not re-read.** The fold probes one record past its
checkpoint first: nothing there means the run is over and folded, and the stream costs the same
one short read audit pays. Without that, following a conversation — which discovers every run
that ever ran — would re-read the whole history on every restart, a cost that grows with the
conversation's age instead of with the work outstanding.

**The checkpoint stays a read position, and the fold has no way to hold it back.** That was the
obvious alternative and it breaks something with nothing to do with metrics. Two spans can stay
open forever: a run that crashed after `model.request.started`, which is ordinary because run
events buffer and flush once per step, and a step suspended on a client-side tool waiting for a
human. The gate has no deadline, so either one would stop that conversation ever being
destroyed. So the seam gives a fold control over where reading starts and none over where the
checkpoint stops.

The operational corollary is worth stating beside it, because it is not obvious and it bit the
example first: **a volatile store must not be left with a durable checkpoint.** The checkpoint
lives in the driver and survives a restart; a memory store's rows do not, so the second start
folds nothing while the checkpoint claims everything was read. A store that keeps nothing claims
`savesCheckpoint` and writes none, so every start re-folds — and a reader like that must never be
registered with the deletion gate, since a gating reader is one that genuinely kept what it read.

**Totals are a query over rows, never state the fold carries.** A running total held in the fold
would make every figure depend on having seen every earlier row in the same process, which is
exactly what a restart breaks — and it would turn a re-fold from harmless into double-counting.
One durable event produces at most one record, keyed on that event's id, so a re-fold overwrites.
That is the dedupe-on-`id` property the design doc already required for a meter to be billable,
and it cost nothing because the key was already there.

**The framework ships the aggregator and the price sheet interface, and none of the numbers.**
`metrics-and-cost.md` carries the argument and has been amended: a price table maintained here
would be wrong within a quarter and wrong where it costs money. What a host that writes no code
gets is a working meter with every cost figure reading `unpriced` and a named reason. Three
reasons exist and none of them produces a number — no entry for the model, no rate for a usage
field that was actually used, no usage at all. There is no default usage estimator either, for
the same reason: tokens per delta vary by provider and model, so a built-in guess would misbill
quietly.

**The extraction into `packages/log` went in as its own verified pass**, with `packages/audit`'s
suite passing byte-for-byte unchanged — the stage 4 pass 2 precedent applied again. Three things
came out of drawing that seam.

`packages/log` now decodes an event, and that is a deliberate widening of what the package
knows. The property worth protecting was always the writer's: `append` takes a
`(seq) => Uint8Array` callback so the log can assign `seq` without understanding what it wraps,
and that is untouched. The read side is different — a record this build cannot decode has one
right answer, stop the stream here, and it is the same answer for every reader.

The drain now clamps its checkpoint to a running maximum. Audit never reads below its own
checkpoint so it never needed one; a rewinding fold does, and without the clamp the first drain
after a restart would save a position below where the reader already was. A store that writes
the checkpoint row itself would hand that straight to the deletion gate.

And a record that cannot be read below the checkpoint is reported and skipped rather than
stopping the stream. Stopping is how a reader refuses to leave a hole in what it is about to
write; below the checkpoint there is nothing left to write, so stopping would only wedge the
reader on ground it had already covered.

**Two unbackfillable gaps were closed on the way, and a third was written down rather than
fixed.** `run.cancelled` gained the `usage`/`firstTokenAt`/`lastTokenAt` triple that
`event-taxonomy.md` had specified and the payload never had — at version 1, because nothing has
ever written one and a bump would claim a v1 population exists. The Anthropic adapter now merges
usage from `message_start` and `message_delta`, so an interrupted stream says what it spent; an
abort takes the same path, which is what will make those `run.cancelled` fields fillable the day
something writes one. The third is in `metrics-and-cost.md`: a run whose process dies mid-request
is spend nothing can meter, and the fix that suggests itself — a staleness timeout — would
replace a fact with a clock and start inventing spend.

These can be built in any order and largely in parallel, because by now they are all just
readers. The place a reader saves is already there: stage 1 built `loadCheckpoint`,
`saveCheckpoint`, and `listCheckpoints`, and the deletion gate takes the lowest position
`listCheckpoints` returns for a reader the host registered. The driver reports positions and
never who should have one, which is why the register sits above it.

One of them was not free to start at the time. **Blob GC had nothing to collect** until the
blob store existed. It does now, and blob GC turned out not to be a piece of work at all: the
namespace is the conversation, so collection is the `DELETE` that `destroyConversation` already
runs, in the same transaction as the records. See the blob store's own section below.

**Two-phase deletion had nothing real to gate on** until the audit projection landed. The gate
takes the lowest position across readers, and no reader kept a position: `packages/client`
deliberately keeps none, and neither does the HTTP host. Deletion could have been built against
a checkpoint row written by hand, but the failure that actually matters — one stalled reader
pinning the watermark where it stopped — could not be exercised without a real reader. It can
now, and that is the shape the tests take: a conversation deleted with `audit` registered and
behind stays put, and the same conversation destroys the moment its checkpoint reaches the end
of every stream.

#### What the durable projection stores settled

Every projection shipped with a store that keeps everything in a Map, which is durable for
exactly as long as the process is. `packages/sqlite-stores` is the other half:
`SqliteAuditStore`, `SqliteMetricsStore`, and `SqliteEvalStore`, writing into the same file the
log lives in, so a local host has one path holding its log, its checkpoints, its audit trail, its
meter, and its scores.

**A new package, because of what a store like this has to know.** Writing records and the
checkpoint in one transaction means writing the driver's `checkpoints` row directly — the
driver's own `saveCheckpoint` opens a transaction and SQLite refuses one inside another. So the
code needs record shapes from the projection packages and table shapes from the driver.
`packages/audit` must not know about a driver, and `packages/sqlite` must not depend on the
projections above it, so the only place that can hold both is a package sitting over them all.
This is the opposite call to the deletion gate's "no new package", and for the same reason that
one went the way it did: the gate belonged to an existing package's subject, and this does not.

**The atomic write buys a shorter restart, not a correct trail.** Worth stating because
`savesCheckpoint: true` reads like it is load-bearing and is not. A record carries its source
event's id and these stores key on it, so a crash between the two writes costs a re-fold that
overwrites. What atomicity removes is the re-fold, not a wrong answer. A store that could not
dedupe would need it for correctness; none of these is that store.

**The third table is paid, and the `PRAGMA user_version` bump it was said to need would have
broken the driver.** `SqliteEvalStore` writes `eval_records` beside the other two, so the scoring
projection can now hold a durable checkpoint and can be registered with the deletion gate — the
two things a store that keeps its rows in a Map rules out. What did not happen is the bump this
paragraph and stage 7 both called owed. The driver refuses to open a file whose `user_version` is
neither 0 nor its own, which is 4, so a store stamping 5 on the way past would make the driver
reject its own database on the next start. The number that moved is `STORE_SCHEMA_VERSION`, 1 to
2, in the table these stores own — which is exactly the rule the "two version numbers" paragraph
below already states. Both claims of an owed bump predate it and were simply wrong.

Moving that number has a real cost, and it is the documented one: an existing development
database now refuses to open, because there are no migrations here. `examples/chat` opens these
stores, so it meets that on its first run. Delete it and let it rebuild.

**The dedupe key is three columns, not one string.** The closing event, the scorer, and the
scorer's version are the primary key as three real columns rather than fragments hidden inside an
id, so the rule stage 7 settled is visible to anyone reading the schema. `ScoreRecord.id` is those
same three joined; it stays as its own indexed column, because `get(reader, id)` has nothing else
to look a row up by.

**A scorer that threw writes no number at all.** `state`, `value`, and `passed` are lifted out of
the record's JSON so a host can average in SQL, and a throw writes `state = 'failed'` with `value`
left empty rather than 0 — `passed` is empty, false, or true, for the same reason. A zero and a
missing score are the same thing to an average and must not be, so `AVG(value)` over a scorer that
broke half the time reads the half that worked. The store's own `summarize` narrows in SQL and
then hands the rows to the same aggregator the memory store uses, rather than writing a mean in
SQL: two answers to "what counts as scored" would drift apart, and one of them would be the one
nobody was reading. The columns a host would group on sit beside those three — source event,
timestamp, tenant, conversation, trace, run, parent run, run kind, principal, experiment — so an
hourly or per-cohort average stays a query somebody writes rather than a table this package keeps.

One asymmetry is worth stating now that a gating reader is durable: `destroyConversation` takes
the log records and the checkpoints for the streams it names and knows nothing about these tables.
So scores outlive the conversation they scored, under a pseudonym with nothing left to join to. A
host that has decided how long scores live sweeps the table itself. Metrics has the same shape, so
this is not new — it is newly load-bearing.

**No rollup table, and that is settled rather than pending.**
[`metrics-and-cost.md`](./metrics-and-cost.md) keeps retention and aggregation with the host: how
coarse a summary is and what it keeps are answers about one deployment, and a summary is the
hardest thing to change your mind about, because the detail it replaced is gone. What this
package owes instead is rows a host can group — source event id, timestamp, correlation ids —
so that an hourly rollup is a query somebody writes, not a framework decision somebody has to
undo first.

**Two version numbers, and only one of them is this package's.** `PRAGMA user_version` belongs
to the driver, and these stores only read it — against a list of driver versions they have been
checked against, refusing anything else, because a driver that changed `checkpoints` or `meta`
would break them silently. Their own tables carry a separate version in a table they own. The
practical rule that falls out: bumping the driver's `SCHEMA_VERSION` means coming back here and
looking at those two tables before adding the new number.

**`totals` pushes reader and conversation into SQL and nothing else.** A run's bill includes the
runs beneath it, found by walking `parentRunId` from row to row, so a filter applied before that
walk can cut the chain — an experiment that ran A, which spawned B with no experiment of its
own, which spawned C, loses C the moment B's rows are filtered out ahead of the walk. Reader and
conversation are safe because no chain crosses either. The cost is that a query naming a run but
no conversation reads every row for that reader, which is fine for one machine and would not be
for a real one. `MetricsStore` gained no read side either way; `totals` is the concrete store's
own method, over the `totalUp` the memory store already exported for exactly this.

**Audit, metrics, and scores get a table each rather than one table with a column saying which.**
They are kept for different lengths of time, so keeping one and dropping another should be
dropping a table rather than sweeping rows out of a shared one.

**The example stopped paying for the gap.** `examples/chat` wired a memory store that claimed
`savesCheckpoint` and wrote none, so every start folded the whole conversation again — a cost
that grew with the conversation's age. It now uses the real store, and because the old wiring
never wrote a checkpoint row, an existing development database is picked up whole on the first
run rather than being half-read. That is pinned by a test. The example's per-turn reads also
had to start naming the conversation: free against a Map, a growing scan against a table.

**The example now runs both projections, which is the first place they are seen side by side.**
Two readers of one log, each with its own name, its own checkpoint, and its own table in the
same file. `/audit` is what makes audit's own rule visible rather than only written down: three
records for one tool call, each naming who acted, and the arguments and result present only as
a media type, a size, a hash, and the content's tags. The header carries the filter version, so
a record always says what was in scope when it was written.

It also reverses a note this example used to carry. Both readers keep what they read now, so
either could be registered with the deletion gate; the old memory-backed meter could not, since
a gating reader is one that genuinely kept what it read. The example still wires no deletion, so
the question stays hypothetical there.

#### What the diagnostics design settled

Designed first and then built, the way open call C settled the assembly policy before stage 3 and
two-phase deletion settled its calls before the build. `diagnostics.md` holds the argument;
`packages/diagnostics` is the implementation of it. What follows is what the design decided and
why it matters to the ordering, then the three things building it changed.

**Diagnostics is not a sixth projection.** It reads three things: the durable log, the transient
channel, and faults that structurally cannot be events — a write rejected for a stale epoch, a
record nothing could decode, a writer poisoned by a failed flush, a transient sink that threw, a
reader falling behind. All five happen today and all five are reported nowhere. That third input
is the reason it gets a document rather than a paragraph.

**It has no store, and everything else follows from that.** No store means no checkpoint, and no
checkpoint means it is a `StreamHub` subscriber rather than a `Projection`. The third step is a
rule rather than a consequence, and the design says so in bold: diagnostics must never be listed
in the deletion register. A registered reader with no checkpoint counts as 0 and holds everything,
so listing it is not a harmless entry — it freezes every conversation's destruction in the tenant,
and the gate cannot tell it from a real reader that has never got started. The register is host
configuration, so nothing inside the framework can detect the mistake. That is why the build also
shipped `watchReaderLag`, which sweeps `readerLag` over every registered reader on an interval and
reports whatever is behind. The mistake then shows up from the outside, as one reader whose lag is
the whole length of every stream and stays there. `examples/chat` wires it up.

**Sampling keys on `traceId`, hashed.** Not `runId`: conversation-scoped events do not have one,
and a sub-run has its own, so hashing it would sample a parent and drop its compaction. `traceId`
is required in both scopes and a sub-run inherits it. Faults are kept whatever the rate says, and
the price — a fault in an unsampled trace arrives with nothing around it — is written down rather
than discovered.

**Metadata only, never content bytes.** This tightens the sinks table's "payload-tagged" row, and
the tightening is stated in `diagnostics.md` rather than made quietly. The loosest sink needs the
tightest hand on content, because it is the only one whose destination the framework knows nothing
about. `preview` on a `ContentPart` is content and goes nowhere.

**Nothing in it needs a new permanent field**, and the sampling call is what makes that true.
Recording the decision as a flag on `run.started` is the obvious design and would have put a
permanent field on a permanent event for the benefit of a short-retention best-effort sink.
Deriving it costs a hash. That is the day-one rule doing its job on the last piece of stage 6
rather than the first.

Two gaps the design found in existing code, both small and neither blocking. `RunWriterOptions`
takes one `sink`, so a host wanting a client and diagnostics needs a `tee` — the field stays
singular, because a list would make the writer answer "one threw, do the rest run" and that is
composition logic in the wrong place. And `packages/http` minted a fresh `traceId` per request
rather than reading an inbound trace header, which made sampling there uniform over local traffic
instead of honoring a decision made upstream.

**The second gap is now closed, and what closed it settled four things.** `packages/http` reads
`traceparent` and adopts the trace id out of it, falling back to minting when the header is absent
or malformed — so a caller that sends nothing sees exactly the old behavior.

It is the write routes that read it, not the whole host. Building a `CommandContext` is what marks
one — `POST .../messages` and `POST .../tool-result` then, and the three conversation-command routes
added since — and a trace id is worth having only where something will carry it into an event. The
stream and run-state routes are pure reads with nowhere to put one, so a `traceparent` sent to them
is ignored rather than threaded somewhere nothing reads it. The same is true of a request that
fails its body parse: it never reaches the point of minting a trace, and there is nothing on that
path — no event, no fault sink — that would record one if it had.

The id is adopted with nothing added to it. The whole value is that one string finds both halves
of a trace in two different systems, and a prefix would break that for no gain.

The parse is strict where the rest of the codebase is forgiving. A trace id lands in the envelope
of every event the request produces, permanently, so this is untrusted input on its way into the
log. Holding it to the W3C shape to the character — lowercase hex, exact lengths, no all-zero ids,
`ff` refused — bounds what can get in, and a bad header costs a broken trace link rather than
arbitrary bytes in a permanent record. This is the same reasoning the redaction boundary in
`packages/client` uses: must-ignore is a promise about events from another producer, and neither
of these is reading one.

What is not carried across is the sampled flag in `traceparent`'s trailing byte. Adopting the id
already makes this service's sampling decision agree with every other service on that trace,
because they all hash the same string; honoring the flag as well would mean plumbing a second
value through `CommandContext` for a decision the hash already reproduces.

Three things the build changed, which is why the design pass is worth having and is not the whole
job:

- **"Start at the tail" splits by stream kind.** It reads as one rule and is two, and on a run
  stream the two contradict: joining a short-lived run part-way hands over half a trace, which is
  what sampling on `traceId` exists to prevent. So a conversation stream joins at the end and a
  run stream starts at seq 1, where a stream discovery just found has almost nothing in it. The
  hub already reports when a subscriber holds everything the log had when it joined, so the tail
  costs no separate walk.
- **The sampling hash needed a mixing step.** A plain FNV-1a spreads random ids evenly and clumped
  ids badly, and trace ids come from the host. Measured on a counter, a requested rate of 0.25 kept
  0.188. The fix is five operations and is pinned by a test that uses structured ids rather than
  random ones, because random ids never would have shown it.
- **The shipped destination is a file, not a table.** Written up in `diagnostics.md`: a synchronous
  driver makes a database write inside `emit` into disk latency in the middle of a model call, and
  rows beside audit's and metrics' invite exactly the deletion-register mistake the design spends
  a section on.

**Stage 6 is built.** What remains under it is blob GC, whenever `context.assembled` v4 gives it
something to collect.

Five things stage 6 owes an answer to, all argued in `storage-driver.md`. None is
structural, and every one of them gets answered by accident if nobody answers it on purpose. All
five are answered now.

- **Which readers a gate waits for.** _Answered._ A register of expected readers, held as host
  configuration rather than in the log, because the driver reports positions and never who
  should have one. A registered reader with no checkpoint counts as 0 and holds everything. An
  empty register is legal and has to be passed on purpose, since a host with no projections and
  a host that forgot to list them look identical to anything that defaults.
- **Consumer lag, published.** _Answered._ `readerLag` in `packages/log` is `tailSeq` minus
  the checkpoint, read from the driver rather than asked of the reader, because a reader that
  died for good is the case it exists to catch. It started in `packages/audit` and moved down
  when metrics became a second reader wanting the same number; audit still re-exports it.
  `watchReaderLag` in `packages/diagnostics` is what actually publishes it, on an interval.
  Without that pair, every deletion behind a stalled reader waits forever without anyone being
  told.
- **How a reader is removed.** _Answered._ Removal is an edit to the register, so the immortal
  `checkpoints` row stops mattering the moment the gate reads a register instead of the rows —
  no new driver method for it. Two things ride along: removal does not stop the reader, only
  the waiting; and a retired name must never be reused, or its stale row hands a successor a
  position it never folded.
- **How long the gate waits.** _Answered._ `overdueAfterMs` on `destroyMarkedConversation`,
  measured from the mark rather than from the reader, because records behind say nothing about
  how long a deletion has been waiting and the mark's envelope already carries when the wait
  started. Passing it renames the outcome to `readers-overdue` and changes nothing else: the
  same readers still hold the gate, and the outcome names them because taking one out of the
  register is how a deletion past a dead reader actually proceeds. The framework does not
  destroy past a gating reader on its own, since the hole that leaves cannot be refilled from a
  log that no longer has the records, and whether that is acceptable is the host's to answer.
  Unset means never, so every caller written before this keeps the behavior it had.
  `storage-driver.md` carries the full argument.
- **How a projection is rebuilt.** _Answered._ A projection takes its reader name as a
  parameter, so blue/green under a second name works and rewinding a checkpoint in place — which
  serves less and less data for the length of the rebuild and drags the watermark to 0 — never
  has to happen. The other half was the gate's, and the register carries it: an entry says
  whether it is gating or still catching up, and a catching-up reader is skipped until it is
  promoted. The limit that falls out is worth knowing before an incident teaches it — a reader
  promoted after a destruction has a hole where the destroyed conversation was, so audit cannot
  be rebuilt from the log across a deletion. Its existing rows are the only copy of the rest.

One more that is not stage 6's alone, and is answered. A client needs read-your-writes, and
every part existed already, because the writer knows the `seq` it wrote and a reader's position
is queryable. What was missing is "wait until this projection has folded through `seq` N", and
that is `waitFor` on the audit projection. Open call E put it here rather than in stage 3
because a projection is what it waits on and stage 3 has none — its client reads the log
directly, where the guarantee already holds.

#### What the blob store settled

**The blob surface went on the driver, and the argument that put it there is erasure, not
topology.** The obvious alternative was a `BlobStore` beside the driver, which is what a
production deployment looks like from the outside — Postgres for the log, S3 for the bytes. But
`destroyConversation` has to remove the blobs in the same step it removes the records, because
content half-erased is not erased. Two systems means an ordering between them plus a recovery
path for a crash in the middle, and the recovery path is exactly the machinery this design
already deleted: no reference scan, no refcount, no grace window. So the driver holds them, and
a driver that keeps its bytes elsewhere is one driver composed of two systems, with the erasure
its own job to make hold. The conformance kit now qualifies that.

**Blob GC was not a piece of work.** It was carried as the last open item under stage 6 and
turned out to be one `DELETE` inside a transaction that was already there. That is only true
because the namespace is the conversation, which is the unit of deletion — the design doc said
so, and building it is what made it concrete.

**The address is the content hash, and the caller supplies it.** A driver that hashed the bytes
itself would be a second opinion about what content is, and two drivers could disagree about
the same content. Supplying it also means `packages/log` needs no crypto — the framework's
hashing lives in `packages/run`, above it. The `blob:` uri format is defined once in
`packages/log` rather than per driver, so a conversation moved between two drivers still
resolves its refs, and the conformance kit can assert the format rather than treating it as
each driver's private business.

**`putBlob` refuses a destroyed conversation; `readBlob` answers `undefined` for everything
missing.** These are asymmetric on purpose. Nothing collects a namespace twice, so a write
accepted after destruction would outlive the erasure meant to take it — that has to be an
error. A read has nothing to add: an orphan from a crash, another conversation's address, a
destroyed conversation, and a uri this driver never issued are one answer from where the driver
sits, and what a miss means belongs to whoever needed the content.

**Every existing driver stub had to grow two methods, which is the point of a required
method.** Seven test fakes and two real drivers; the compiler found all of them. The `blobs`
table also bumped the reference driver's schema to 4, which `packages/sqlite-stores` refused
until its own list of known driver versions was updated — the guard doing exactly what it was
put there for.

**`BlobRecord`, not `Blob`.** `Blob` is a Node global, so a test file that had not imported the
type silently type-checked against the wrong one. The name it took instead mirrors `LogRecord`,
which it is shaped like: a key and bytes.

#### What `context.assembled` v4 settled

**The size gate lives in the loop, not in the policy.** Two reasons that point the same way.
Writing a blob is asynchronous and `decide` is not — the same constraint that put slot
resolution before `decide` rather than inside it. And where a value is kept changes nothing
about the bytes the provider sees, so it is not an assembly decision at all. That is also why
no recipe field records the cutoff: a reader either finds the value or finds a uri, both are
full statements, and the record says which. `assemblyPolicyVersion` does not move.

**A blob-backed statement is a full statement, and forgetting that would have been silent.**
`advance` tracks what a later step may point back at. Had it kept looking only for a `value`,
a blobbed field would never have become a prior, every step would have restated in full, and
the blob would have been rewritten on each one — costing nothing visible, since the store
deduplicates by hash, and quietly removing the whole saving. The test that catches it asserts
step two carries a pointer, and it was checked by breaking the widening and watching it fail.

**`isStated` split into two predicates.** It used to mean both "a pointer may name this" and
"the value is in hand", which were the same question until they were not. `isStated` now
answers the first and `hasValue` the second. Renaming rather than widening in place was the
point: the compiler then found every caller that reads `.value`, which is exactly the set that
would otherwise have been silently wrong.

**The blob holds `JSON.stringify(value)`, addressed by the hash of those bytes.** The
alternative was to store the bytes each field's own hash is over, which would make the address
and the field hash the same string — tidier, and wrong. `systemPrompt` hashes its raw text
while `tools` and `slots` hash their JSON, so reproducing the hashed bytes means knowing which
field this is, and the writing side is deliberately field-agnostic. One serialization rule
keeps it that way, and the field hash rides the record unchanged so a pointer check still
needs nothing fetched.

**Tombstones did not ride this bump, on purpose.** They need a contentless variant on
`RecordedSlotMember` and were recorded above as waiting for v4, so excluding them means a v5
later — a second reader-facing break for one feature. That is the cheaper mistake. The feature
has two undesigned pieces: the fold deletes a removed member outright, so there is no position
to render a marker at, and one `state.clear` would leave a marker per member in every later
prompt with no bounded answer in sight. A variant shaped now would be a guess at what a
feature nobody has designed needs to record, baked into a permanent shape — and the same
document that promises the syntax is emphatic that guessing at a shape is the expensive
mistake, which is why `rank` is deferred rather than approximated. A second bump costs one
version number. A wrong variant costs a third.

**A blob write refused because the conversation is gone leaves the value in the event.** The
gate now runs inside the step, before anything is staged, and `putBlob` refuses a destroyed
conversation — so a conversation destroyed since this run's last flush would have thrown from a
place the loop has no handler for, and escaped `runTurn` as a rejected promise. It catches that
one error and keeps the value inline instead. The record is honest either way, and the step
carries on to fail at the append as `conversation-deleted`, which is the path that already
exists and is already tested. A second way to report one fact would be the worse answer. Every
other driver error still propagates.

**The erasure claim is tested from the reader's side, not just the driver's.** The conformance
kit proves `destroyConversation` drops the blobs. What that leaves unsaid is what a reader
holding a record that still names one gets back, and the record outlives the blob in a real
way: `context.assembled` is on the run stream, the blob is in the conversation namespace, and
destruction takes both. `readStatement` answers `undefined`, and the example's verifier turns
that into `unavailable` rather than a rebuilt prompt. That is the whole claim: after a
deletion, the text cannot be recovered from a record that still points at it.

**`RESTATED_FIELDS` turned out to omit `slots`.** Found while writing the blob gate, which
needed the list of every restated field and could not use that one. Nothing recorded a prior
statement for `slots`, so a slot-bearing run stated them in full on every step and no pointer
was ever written for them — the cadence in `restatementSteps.slots` had nothing to count and
`slotFields` read a `prior` that was never set. Fixed in its own commit rather than buried
inside a version bump. The shape of the bug is worth remembering: a restated field is wired in
four places, and three of them were right, so nothing failed and nothing looked wrong. Only
the bytes were bigger than they had to be.

### Stage 7 — Eval

**State: built. All three modes.**

Mode 0 is scorers against recorded production logs — no shim, no fixtures, no datasets, no new
machinery beyond the eval store. Mode 1 is the shim, with `fail` and `stub` miss policies and
`exact`/`identity` matching. Mode 2 is datasets and experiments: the case shape, a store that
holds cases and versions a dataset's membership, capture with a host-asserted retention basis, a
sampling rule for capturing in bulk, the case-driven replay, the sweep that carries an erasure of
a source conversation into every case copied from it — and then a declaration with a required
spend ceiling, variants as deltas over a baseline, trials, a runner that walks the
multiplication, and distributions over the scores it produced.

The experiment runner is what wires a replay end to end outside the tests; a bare mode-1 replay
still has no caller but them. Every entry point here is a function a host calls on no schedule —
capture, the erasure sweep, and the runner all wait to be asked. Nor is there a miss log — the reader that would gather misses across
replays and say which tools have holes, which is the named trigger for `simulate`. The ability is
what changed.

Everything below `identity` matching, plus simulation and `live` replay, is additive under
must-ignore and can trail by months.

**Four scope decisions are settled, and they shrink modes 1 and 2 rather than grow them.** All
four are argued in [`eval-harness.md`](./eval-harness.md).

- Mode 1 has `fail` and `stub` only. `simulate` waits for the miss log from real recorded
  traffic to say which tools have holes and why — a prompt contract written before that is a
  guess.
- A case is one exchange. No simulated user; taint flags the cases that were cut badly. Adding
  a second improvising model inside a measurement that already runs trials for stochasticity
  makes the distribution harder to read.
- Capturing production content requires a host-asserted retention basis, recorded on the case,
  and refuses the capture without one. What counts as valid stays a legal question, and
  recording the assertion makes any answer a filter over rows instead of a rebuild.
- An experiment declares a spend ceiling or does not start, abandons a variant whose first
  trials all fail, and defaults `trials` to 1. No default ceiling: being wrong about this one
  is silent. All three are built as written, and what building them found is under
  [What experiments settled](#what-experiments-settled).

Replay against changed code is also settled, in
[`conversation-and-context.md`](./conversation-and-context.md): the caller states whether it
wants fidelity or current code, and there is no default, because reconstruction and
counterfactual replay want opposite answers.

`packages/eval` started as mode 0. It is the sixth reader of the log and it reuses the
projection machinery whole: a fold per run stream, records durable before the checkpoint moves,
a store with no read side on its interface. What is new is only the part that is about scoring.
The mode-1 half sits beside it in the same package and shares nothing but the package: fixtures
read out of a recorded run, the matcher, the shim, the replay driver, and the divergence
comparison. What settled while that was built is under its own heading below.

**A score is a row, not an event.** `eval-harness.md` calls it a `score.evaluated` event on the
eval store's own log, and there is nowhere for such an event to go. A stream is named by a
conversation or by a run; a score belongs to neither, is written afterwards, and may be written
again later under a new scorer version — onto a run stream that must not be reopened. The
taxonomy says the same thing by omission: it lists every entity as conversation-scoped or
run-scoped and puts Score in neither list. A third scope would change the storage driver
interface for every driver anybody writes, which is the one thing stage 1 settled early
precisely to avoid. So the row carries the documented payload name for name, and if a score ever
does become an event, its shape is already that shape.

`judgeRunId` is the one documented field left out. A judge is a model call, so a sub-run, so it
needs a writer and a model adapter — none of which a projection fold has. The field arrives with
the scorers that can produce one, and until then it would be a field nothing could ever set.

**A score is written at the run's terminal event, so the fold rewinds to seq 1.** A summary of
half a run is wrong rather than absent, and the machinery already drops what a replayed prefix
produces. The one stream that does not rewind is one whose checkpoint already sits on a terminal
event: nothing is ever appended to a run stream after its run ends, so a checkpoint sitting on
one means this reader has folded the whole run, and it costs one read of one record. Without it,
following an old conversation would re-read every run it ever had on every restart — the cost
that grows with the conversation's age rather than with the work left.

That check reads the checkpoint as "seen", which is not the same claim as "scored". So changing
the scorer set needs a new reader name, not only bumping a scorer's version: a scorer added
under an existing name gets nothing from the runs that ended before it arrived, because the
reader has already passed the endings it would have scored at. Worth writing down because the
version case is obvious and this one is not.

**The dedupe key is the closing event, the scorer, and the scorer's version.** Metrics keys on
the source event alone because one event makes one row. One run makes one row per scorer, and
re-scoring is append: a new version of a scorer must land beside the old score, never on top of
it. Re-scoring in practice also needs a new reader name, because a checkpoint otherwise says the
stream has already been read.

**A scorer that throws writes a row saying so.** Letting it out of the fold would stop the
stream, and a stopped reader holds the deletion watermark for as long as the process lives. The
row has the shape a cost figure has, for the same reason: a missing score and a zero score must
not look the same to an average.

**Scorers read no content.** No message text, no tool arguments, no tool results, no system
prompt — the same rule the metrics fold follows, and it is why a scorer needs no tag policy and
no blob reads. That does leave out the "content checks on the final output" the harness doc
names: those need the conversation stream, `ContentPart` resolution, and a declared tag policy,
and a scorer is local code rather than a permanent event, so the interface is free to grow when
they arrive.

**Sub-runs score as themselves, and reports filter.** A compaction that failed is a real fact.
Every row carries `runKind` and `parentRunId`, and the summary query leaves sub-runs out by
default — the opposite of the metrics totals query, deliberately: a sub-run's spend is part of
its parent's bill, and a sub-run's score is not its parent's score.

**There is a durable store now.** `SqliteEvalStore` in `packages/sqlite-stores` keeps scores in
the file the log already lives in, so this projection can be paired with a durable checkpoint and
can be registered with the deletion gate — the two things `MemoryEvalStore` rules out, and it
keeps that warning for the tests it is still right for. Nothing registers it yet; the ability is
what changed.

The `PRAGMA user_version` bump this paragraph called owed turned out to be the wrong move rather
than the outstanding one. The driver refuses any file whose `user_version` is neither 0 nor its
own, so a store writing a new number would stop the driver opening its own database. The stores'
own version went 1 to 2 instead. The argument is under the durable projection stores above.

#### What mode 1 settled

**The shim is something the loop consults, not a wrapper around the tool registry.** The
wrapper was the obvious shape, and it is wrong twice. It would make the loop write
`fulfilledBy: {kind: 'tool'}` for a call no tool ran, which is a false statement in an event
that lasts forever. And it could not answer a client-side call at all: a client-side tool has
no handler to wrap, so the loop would go on writing `run.paused` and waiting for a client that
is not coming. Getting there would mean registering fake handlers for client-side tools, which
puts made-up answers into `tool.call.started` as well. So a turn carries an optional fulfiller,
the same arrangement `ModelAdapter` has — the interface in `packages/run`, the implementation
in `packages/eval` — and `runCall` asks it instead of looking up a handler.

**Answering is total: there is no "I have nothing" reply, and that is the whole safety
argument.** A fulfiller returns a result or a failure. A miss is one of those two. The
alternative — let it hand the call back and fall through — puts the line that calls a real
handler on the path a miss takes, so a tool that changes the world would run against the world
at exactly the moment its recorded answer was missing, by default, on the path nobody tests.
With no such reply, that line sits in a branch the fulfiller path returns before, and "an
effectful tool never runs under a replay" is a property of the control flow rather than a rule
someone has to keep. `live`, if it ever arrives, is a third answer the loop honors, and it does
not exist yet, so no build can reach it by accident.

**Two denials moved above the seam, and that changed what a live run writes in two cases.** An
undeclared tool name and unparsable arguments are the framework deciding about this run's own
configuration and about the model's own output, so they re-execute rather than replay — which
is what makes "replay this run with that tool taken away" work at all. Putting the parse ahead
of the client-side branch to get there is not free: a client-side tool whose arguments never
parsed now writes `tool.call.denied` with `unparsable-arguments` instead of suspending and
waiting out the timeout, and a declared-but-unregistered tool whose arguments never parsed
reports `unparsable-arguments` rather than `unregistered-tool`. Both are denials with an error
tool node either way and only the code string moved, but both are permanent events on a live
path, so they are written down here rather than left to be discovered.

**The barrier is shared rather than copied, so a replayed call crosses the same fsync.** The
intent record and the flush-before-effect are one function now, called by the live path, the
suspending path, and the replay. The invariant says a replay hits the same barriers, and the
cheap way to satisfy it — write the event, skip the flush, nothing is going to run anyway —
would have made the replay a second implementation of the rule that has to stay in step with
the first.

**`EvalProvenance` was reshaped while nothing had ever written one.** It is now two variants: a
replay names the recorded run and the conversation holding it, and a case-based eval names a
case. One shape with every field optional would let a record say "this run is an eval" and not
say what of. `sourceConversationId` is required beside `sourceRunId` because a run stream and
its blobs are addressed by conversation and the eval run lives in a different one, so its own
envelope names the wrong conversation — it is not derivable, and this was the last moment it
was free. No `sourceTenantId`: an eval run is in the source's tenant, the envelope says so, and
recording a second tenant would make cross-tenant replay look supported when the driver refuses
it outright. `run.started` stays at version 1, because there is no historical record to change
the meaning of.

**`tool.call.failed` gained an optional `fulfilledBy` for the same reason and in the same
window.** A recorded failure replays as a failure — turning a timeout into a result that says
"no" would be a false fact — and a failure does not complete, so the fixture block had nowhere
to go. Without the field, a replayed timeout and a real one are the same record. Optional, so
the version stays at 1: absent means "not replayed", which is what every failure ever written
was.

**`runKind` came off the turn request rather than sitting beside the eval block.** Two fields a
caller has to keep saying the same thing about is a disagreement waiting to be written down, so
`runKind` is derived from whether the eval block is there. The one place that used to pass
`runKind: 'conversation'` explicitly is a compaction's summarization sub-run, which strips both
fields and gets `conversation` by construction — which also means a compaction inside a replay
is an ordinary sub-run with a live model call and no fixtures, which is right.

**Divergence taint is derived from two logs after the fact. No event, no field.** Marking taint
on the eval run's own log would mean the loop holds the recording and knows it is replaying,
which is exactly what "the loop does not know it is being replayed" forbids. Computing it
afterwards over four already-written streams makes "taint is reporting, never control flow"
true by construction — there is nowhere for it to change what a run does. It carries its own
version because what counts as departing is local code that can be revised, and a number has to
say which rules produced it.

**That version is already at 2, because the first cut of it read the plainest counterfactual as
clean.** Taint compared how tool calls were answered and what the model said. A call the
framework refused is neither: a denial writes no `fulfilledBy` and consumes no fixture, and the
message comparison covers a message's parts rather than the calls in it. So replaying a run with
one tool taken away — the most obvious thing anyone would do with mode 1 — reported the step
that lost the tool as untainted. Not wrong forever, which is why it survived a first reading:
the step after it almost always says something different, so the taint arrived one step late.
Late is still wrong on the step a reader looks at first. Refused calls are compared now, by
tool name and reason, per step.

**The identity tier had degenerated into "match anything", and the tier is the one a comparison
trusts.** The key was built by reading each declared identity field off the call and
canonicalizing the result, and canonicalization drops what is undefined — so a call that
supplied none of those fields keyed to the empty object, which equals every other empty object.
A misspelled field name, a nested one, and a genuinely optional field neither call passed all
land there, and any of them made the first recording of a tool answer every later call to it
whatever the arguments were. Worse than a wrong answer: `identity` is one of the two tiers taint
treats as fully faithful, so the step read clean. It declines now, and the miss is loud. Same
shape as the `RESTATED_FIELDS` bug above — the rule was written in more than one place, most of
them were right, nothing failed and nothing looked wrong.

**Beside it, `__proto__` as an argument name vanished from both tiers' keys.** Canonicalization
built its sorted object by assigning `sorted[key]`, and that name sets an object's prototype
instead of becoming a key, so two calls differing only there hashed the same and matched at
`exact`. Collected into a map now and closed with `Object.fromEntries`. Both bugs are the same
class: a key built out of a plain object, trusting the object to behave like a dictionary.

**`recipeMatches` would have reported "misconfigured" on every run forever, in the one scorer
whose job is catching silent wrong conclusions.** The recipe summary was dropping three fields
`context.assembled` records — where the slot block went, which member renderers ran, and where
the cache was cut — and adding them made `cacheBreakpoint` the first object-valued recipe
field. The scorer compared everything that was not an array with `===`, so two structurally
identical breakpoints from two runs would never have been equal. It compares plain objects by
key now. `recipeMatches` keeps version 1: every field it could previously be given is a scalar,
a string union, or a list of strings, so no check anyone could already have written changes its
answer. `SUMMARY_VERSION` went 1 to 2 anyway, by its own stated rule — it is not in the record
id or the store's conflict key, so the bump costs nothing and triggers no rescore, and it says
which derivation a row came out of.

**A score row could not say what it was a score of.** The row projected the four old eval
fields, so a replay's row said it was an eval and nothing more — finding which run it re-ran
meant going back to that run's own `run.started`. It carries the source run and conversation
now, and every field is written only when it is there: absent and present-but-undefined are the
same thing to a store that writes JSON and different things to one that keeps objects, and a
row that came back differently depending on which store held it is one more thing every reader
has to know.

**A run whose prompt held slot content is refused rather than replayed.** A hook's messages come
along, because they are on the path that gets copied; a hook's slot operations do not, because
a slot's members are folded from a stream the replay does not have. The replayed prompt would
be short by whatever the slot held and nothing would say so — verified by taking the guard out
and watching such a run replay happily, with the difference recorded as the model having said
something else. The route not taken was a `slots` field on the replay request, which would let
a caller pass declarations that resolve against empty state: the same silent short prompt, now
with a knob on it. Copying slot state is the real answer and it is the case shape's job, so the
refusal holds the ground until capture is built.

**Fixture loading skips a prior replay's own inventions.** Replaying a replay is a real thing —
the fixture block names the run it read from, and the chain is one hop — but the second run's
log also holds the first shim's stand-ins and its misses. Read back naively, a `fixture-miss`
becomes a fixture saying "this tool failed with code `fixture-miss`" at `exact` tier, and a stub
becomes something a tool said. `system` with no fixture block is the discriminator, and it has
exactly one writer, so it is a safe one.

**The `stub` policy's result lives on the tool's eval spec, coupled to the policy by type.** The
policy and the result are one union rather than two fields, so a spec naming `stub` with nothing
to answer with does not compile, an effectful spec cannot carry a result at all, and a result
under any other policy is refused. The declaration parser checks the same rules for a spec that
arrives as data, because a declaration is local config and a typo in it should fail at startup
rather than become a call with no answer weeks later inside a replay. And the shim refuses a
stub for an effectful tool at answer time even so: specs are looked up by name, and a tool that
was read-only when its spec was written can be effectful in the run being replayed. That is the
one coupling the types cannot see.

**Mode 1 makes a copy of user content, and this is the first place that is written down.** The
replay copies the recorded transcript into a conversation of its own, and a fixture whose result
lived in a blob is read from the source and lands inline in the eval run's log. "Fixtures do not
copy" was always a claim about `putBlob` and a store outliving the source, and it reads as more
than that next to a transcript copy. The copy is a conversation, which is the unit of deletion,
so the existing mark reaches it with no new concept — but nothing marks it automatically, and it
has to outlive scoring and the divergence comparison, both of which read it. That was one of the
three questions [`eval-harness.md`](./eval-harness.md) held open, and datasets closed it: a case
is the durable copy under a recorded basis, so an eval conversation a case produced is derived
state and can be marked once its scores are durable.

#### What datasets settled

Mode 2's first half: cases, a store to hold them, capture, and deletion reaching the copies.
Experiments are the second half and none of it was here when this was written — no variant, no
trial, no spend ceiling. They are built now, under
[What experiments settled](#what-experiments-settled). The design calls are argued in
[`eval-harness.md`](./eval-harness.md). What belongs here is what the build found.

**A dataset store is not a projection, and the point of that is what it cannot do.** The obvious
shape is a reader of the log that gets told about deletion marks, and that shape is the failure
this design exists to avoid: a registered reader holds destruction until it has caught up, so a
dataset that fell behind or was switched off would keep a deleted person's bytes in the log for
as long as it stayed behind. That is the very thing "copy, do not pin" was for, arriving by the
back door. So the store folds nothing, saves no checkpoint, and appears in no register — which
also means there is no name a host could add to one and nothing for that name to be behind on.
It finds erasures by sweeping: for every source conversation it still holds copies from, read
that conversation's own stream and see. The cost is `findMarkedConversations`'s cost, one fold
per conversation, which puts it on an operator's command or a slow timer, the same posture every
other sweep in this framework has.

**A sweep also covers the case a registration could not.** A mark can be delivered. A
conversation that was marked and then destroyed before the store ever heard has no mark left to
deliver, and no amount of registering would produce one. The sweep still finds it, because a
destroyed conversation reads as an empty stream and a case is proof that stream was not always
empty. Both answers — marked, and destroyed — mean erased and are treated the same: waiting for
the bytes to go before propagating would make a dataset erase later than the log did, for no
reason.

**The erasure sink was considered and rejected.** Having `destroyMarkedConversation` tell the
dataset store to tombstone first reads safer and is worse: it makes destroying a user's
conversation depend on a dataset write succeeding, so a dataset store that is down blocks an
erasure. Same coupling, different door.

**A tombstone keeps the row and destroys the copies, and the split is one field.** Everything
erasable — transcript, reference outputs, fixtures, slot members, blobs — sits under a single
optional `content`. What survives is the case id, the dataset, the provenance, the basis exactly
as asserted, and every score row that ever named the case. Scores stay because a score is not a
copy of anyone's content and dropping them would rewrite experiments that already ran. Making it
one field rather than six rules means a reader with content in hand has all of it, a reader with
none cannot half-read an erased case, and the type system refuses to let anyone try.

**A case kept under a surviving basis still records when its source went.** Without that date,
"kept because the host said the basis outlives erasure" and "never had an erased source" are the
same row — and that is exactly the population a later legal answer has to be able to select. The
promise that any answer legal gives is a filter rather than a rebuild breaks on precisely the
rows that matter, and it breaks silently, because the rows look fine. The date is written on
both branches, before the tombstone, so a crash between the two writes leaves a case that knows
its source is gone and still has its copies — which the next sweep finishes. The other order
would leave a destroyed case that cannot say why.

**The store owns its bytes rather than keeping a conversation per case.** A conversation per case
is tempting: `putBlob` and `destroyConversation` already exist and nothing new is needed. It is
wrong twice. Destroying a conversation runs through the deletion gate, so a stuck audit reader
would hold up an erasure the dataset is obliged to perform — the coupling again. And dataset
copies would show up in `listConversations` and `findMarkedConversations` as ordinary
conversations, while the basis justifying them sits somewhere those sweeps cannot read. The
driver's own rule still holds: content half-erased is not erased, so the case row, its membership
interval and its bytes go in one transaction.

**The slot refusal split rather than ended.** `replayRun` still refuses a run whose prompt held
slot content, and only its message changed, to name the way out. A caller that brings a run id
and nothing else still has nowhere to get the members from, so the prompt would still be quietly
short. What is new is `replayCase`, which has somewhere: the case carries the rendered members,
and they are seeded as unanchored conversation-scope slot operations written straight to the eval
conversation's stream. Not through the writer that stages a slot write — that re-runs the
resolver and pins whatever it says today, which would hide the very drift a pin exists to expose.
Unanchored because the copied transcript gets fresh node ids, so an anchor from the recording
would name a node this tree does not have.

**Copying the block is not folding it, and that is not a shortcut.** A fold needs the slot
declarations, and nothing in the recipe records them. The rendered block in the first recipe is
what a case takes instead, and it is post-budget: a case carries what the prompt held, which can
be fewer members than the slot had, so a variant that raises `maxMembers` cannot recover what the
recording evicted. Stated rather than discovered.

**The declarations come from the caller, which means four new refusals.** They are configuration
under test — what a variant varies — so the case says what was in the slot and the request says
what the slot is, and the two can disagree. A slot the case holds members for that the run does
not declare. A `run`- or `local`-scope slot, whose members fold from a stream that does not exist
until the turn opens it — opening it early would fence the writer and put `run.started` somewhere
other than first. A slot declared the other shape, which the review pass caught: `state.add` into
a register and `state.set` into a set are both ignored by the fold with no deviation recorded, so
a variant that changed a slot's shape got a shorter prompt and nothing said so. And a run whose
slot block moved after its first step, which no case can carry.

**That last one is recorded at capture, not checked at replay.** Whether the block moved is a
fact about the recorded run's own stream, and a replay may run long after that stream is gone. So
capture compares the block's hash across the run's steps — no blob fetch, since a step pointing
back at an earlier statement carries that statement's hash — and writes the answer on the case.
Capture keeps such a case rather than refusing it, so a host can see which of its cases were cut
across a mid-run write.

**Copying blobs turned out to be nearly free, because a blob's address has no conversation in
it.** It is `blob:` plus the content hash. So a part that points at one is copied untouched and
resolves in whatever namespace later holds those bytes under that hash — nothing rewrites a part
at capture, and nothing rewrites one when a replay puts the bytes into its own conversation. A
`dropped` part is copied as it stands and never resolved: it says a secret was here and was
thrown away before the event was written, so its absence is not a missing blob and must not fail
the case.

**Capture is all or nothing, and dedupes on the exchange.** A blob it cannot read refuses the
whole case rather than writing one with a hole, because a hole comes back weeks later as a
fixture miss inside a replay — the thing promotion exists to prevent. The dedupe key is the
dataset, the source run and the entry node, so a retried capture converges to one row and does
not churn the dataset's version.

Four things the review pass caught, each of which would have been silent.

**An empty fold is not a deleted one, and capture's post-check did not know that.** `EMPTY_TREE`
has `deleted: false`, so a conversation destroyed while a capture was running folded into a
live-looking tree and the capture reported success over bytes that had just been erased. The
sweep already carried the right idiom — no records at all, from a stream a case proves once held
some, means destroyed — and capture omitted it. One rule written in two places, one of them
wrong, nothing failing and nothing looking wrong: the same class as the `RESTATED_FIELDS` bug and
the identity tier above.

**The dataset's version was read outside the transaction that wrote it.** Reading the dataset
awaited, and the transaction body did not, so two captures landing together read the same version
and both wrote it — two membership changes, one version, and a `members(dataset, N)` answer no
run ever saw. A score is meaningless without the exact membership it ran over, which makes this
the one number in the design that cannot be approximately right. Both writes do their reads,
their checks and their writes inside one transaction now.

**A pre-assembly hook's message was counted twice.** The entry point is the head the run
assembled against, which is after hooks ran, so the hook's message is the last node on the copied
path — and its cause is an event on the run's stream, so the join that finds the run's outputs
claimed it too. A scorer would have been comparing the hook's message against the model's first
answer. The outputs are the run's appended messages minus the path's nodes now.

**Re-capturing an exchange whose case had been tombstoned reported success.** The dedupe found
the row, and the row was a content-less shell, so the caller got `ok` and a case with nothing
behind it. It is a refusal now, naming why the copies went.

**Where the durable store sits, and what it does not do.** `SqliteDatasetStore` is in
`packages/sqlite-stores` beside the audit, metrics and eval tables: four tables, membership as
intervals, and a case's bytes in their own hash-keyed table because JSON cannot hold them.
`STORE_SCHEMA_VERSION` went 2 to 3; `KNOWN_DRIVER_VERSIONS` stays at `[4]`, because new tables of
our own do not change the driver's shape; and no `PRAGMA user_version` is touched, for the reason
the durable projection stores already record. Unlike every other store in that package, this one
is never registered with the deletion gate — durable or not, that is the whole point.
`MemoryDatasetStore` keeps its warning and gains a sharper one: it holds the **only** copy of what
it captured, and loses it on restart.

Five things left open, none of them blocking and all of them cheap later. The first is closed by
the experiments half below; the other four stand.

- ~~**`ScoreRecord.caseRef` is not a column**~~, and `ScoreQuery` had no case filter, so per-case
  variance was not yet a query. **Closed.** `case_ref`, `variant` and `trial_index` are columns
  with an index over them, the query filters on the last two, and per-case variance is what a
  distribution returns. It cost what the bullet said it would: no migration path, so a
  development database gets deleted and rebuilt.
- **The case-sourced provenance shape has no writer.** A case-driven replay writes the
  run-sourced one, naming the case beside the recorded run, rather than probing whether that
  recording still exists. Its writer is a case with no recorded run behind it: synthetic, or
  hand-authored. The runner did not change this — every trial it launches is a case-driven
  replay, so every one of them writes the run-sourced shape.
- **A dataset id is keyed globally, not per tenant.** `createDataset` refuses an id another
  tenant holds rather than namespacing it, so two tenants cannot both have `ds_regression`. A
  real namespace means a tenant argument on four methods and a two-column key — an interface
  change, deliberately not made under a docs pass. An experiment id now follows the same choice
  on purpose, so both move together whenever it is made.
- **`content.reference` has no reader.** Divergence comparison takes two run addresses and reads
  both logs, so a case-driven replay whose source is gone reads as tainted from step 0 rather
  than being compared against the outputs the case stored. Until that is built, "keep the source
  until taint is computed" still applies to case-driven replays — which is every trial an
  experiment runs.
- **The entry step's slot hash is not on `RecipeSummary`.** With it, a recipe check could assert
  that a case-driven replay's slot block was the recording's. Additive, and it moves
  `SUMMARY_VERSION` rather than `recipeMatches`.

#### What experiments settled

Mode 2's second half, and the last thing this plan sequences: a declaration with a required
spend ceiling, variants as deltas over a baseline, trials, the runner that walks the
multiplication, and distributions over what came out. The design calls are argued in
[`eval-harness.md`](./eval-harness.md). What belongs here is what building them found, and what
it mostly found is that the three loudest settled decisions — the required ceiling, the
abandoned variant, the recipe as the variant's own record — each had a quiet failure sitting
behind it that nobody had named.

**The ceiling is a required field and not a checked one, and that distinction is the whole
decision.** "Refuse to start without a ceiling" can be built two ways: a check at start that
throws, or a type with no default that will not compile and will not parse. The second is what
went in, and the difference shows up on the path that matters. A check at start is a line
somebody can move, wrap in a condition, or reach past by building the declaration a second way;
a required field is a compile error for a host writing TypeScript and a named parse failure for
one reading configuration off disk, on every path into the store. Neither of those is a code
review comment. The person who wrote the multiplication is the person who says what it may
cost, structurally.

**A ceiling read through a projection is read after a wait, not optimistically, and the reason
is which way the error points.** Metrics is a projection with a checkpoint, so a total taken the
instant a run ends can trail that run — and a reader that trails _undercounts_. An undercount
does not stop an experiment early; it lets it keep spending. So the cheap version of this, read
whatever the meter happens to hold, is wrong in the one direction a spend ceiling exists to be
right in. What made the exact version cheap is that the runner is the writer: it reads the tail
of the run stream it just produced and waits on `waitFor(stream, seq)`, the primitive stage 6
built for read-your-writes, before asking what has been spent. "Probably caught up" becomes a
fact about a position. A wait that rejects means the meter stopped, and the experiment ends as
`ceiling-unenforceable` — because a ceiling that cannot be read is the same condition as never
having declared one, which is already a refusal to start.

**The runner names each run before starting it, and without that a trial's spend could vanish
entirely.** This was found by review and it is the worst thing the build turned up. The runner
follows no conversations of its own, so the `waitFor` call before each spend reading is the only
thing it does that points the meter at an eval run's stream — a host that subscribed the meter
to those conversations itself would also reach them, and nothing makes a host do that. So a
trial that made model calls and then threw on its way out, before there was a run id to name,
left a stream the runner would never ask the meter to read. Real spend, on disk, outside every
reading it takes. That is strictly worse than the one-run overshoot the design
discloses, because the overshoot is bounded and this is not. The runner mints the run id and
hands it to the replay, so every trial names a stream whether or not anything was written under
it, and a stream that never opened reads a tail of zero and costs nothing.

**An abandoned variant is characterized by runs that never started, and there is no event for a
run that never started.** So it cannot be recovered from the log or from the scores at any
price: a variant given up on after three failures and a variant whose remaining rows a query
happened to filter out produce identical row sets, and a variant that ran everything and scored
zero looks the same again. The runner writes a state on the execution row or the fact is gone.
That is the argument for an execution store at all, and it is why the memory one carries a
sharper warning than usual. Only `completed` means every planned execution ran, and only
`completed` is a fair thing to put beside another variant's numbers.

**Two boundary rules on that state, both found by review, both of which would have been silent.**
A variant that ran every execution it planned and failed all of them was being marked
`abandoned` — but there was nothing left to skip, so it is a result rather than a variant nobody
measured, and reading it as abandoned would have dropped a fully covered variant out of the
comparison. The same shape one step over: a variant whose last planned trial was the one that
took the experiment over its ceiling is `completed`, not truncated. Coverage is what makes a
variant comparable, and why the experiment ended is not about it. Each rule has a test that
fails when the rule is taken out.

**Fail-fast counts the first N and never N in a row later, and it does not count an abort.** The
first execution that completes disarms it for good, so what it can ever say is "this variant was
broken from the start" and never "this variant had a bad run of luck", which is the thing an
experiment exists to measure. A fixture miss is not a failure either: it fails the call and not
the step, the model gets an error back, and whether it recovers is the measurement — counting it
would abandon exactly the variants somebody built the experiment to study. And the abort signal
reaches the run in flight, so a caller pressing stop lands a failed trial; counting that would
write "this variant is broken" about a variant nobody finished measuring.

**One case set for every variant, settled before the walk, because the alternative breaks the
comparison silently.** A case the pinned membership names that cannot be run — tombstoned since
the version was pinned, holding no copies, or whose recording moved its slot block mid-run — is
dropped once and recorded on the execution. Refusing a variant on it instead would hand each
variant a different case set, so variant A's mean would be over different cases from variant
B's, with nothing anywhere saying so. That is the one thing a cross-variant comparison cannot
survive. The same reasoning settled where the slot check goes: whether a case's members fit a
run's declarations depends on both, so it is checked while each case is in hand, against every
variant's resolved configuration, before any money is spent. Finding out mid-walk would refuse a
variant half way through a dataset it had already been paid for.

**A variant naming a field this build has no knob for is refused when it is declared.** The
precedent was already in the repo: `parseToolDeclaration` rejects unknown fields where
`parseEnvelope` ignores them, because must-ignore is a promise about permanent events from
somebody else's producer and a declaration is local config. An experiment declaration is the
same kind of object and read back at the worst possible moment — after the budget is spent. A
variant reading "temperature 0.2, guardrail policy v3" that ran as "temperature 0.2", scored
against a baseline with nothing saying the second half never happened, is precisely the failure
the recipe check exists to catch, arriving through the door the recipe check cannot see. Every
refusal names the knob that does exist where there is one: `providerId` says to name an
`adapterId`, `toolSchemaVersions` says to put the declarations on `assembly.tools`,
`guardrailPolicyId` says there is no guardrail code in this build.

**Miss-policy overrides need two validation passes, and that is forced rather than chosen.**
Checking one needs the tool's `effectful` flag, and a stored declaration holds no tool
declarations. So the coupling between a `stub` policy and the result it answers with is checked
when the declaration is written, and the two couplings about a tool's effect — an effectful tool
may only fail, only a `safeToReplayLive` tool may go live — are checked once the tools are
resolved, per variant, before its first run. Both are before any money.

**The recipe summary was missing the field a variant most often moves, and that was a
correctness bug rather than a gap.** `context.assembled` records the sampling params; the
summary a scorer reads did not. So two variants differing only in temperature came out of the
fold looking identically configured, and `recipeMatches` — the one scorer whose job is catching
a misconfigured experiment — would have passed the exact comparison it exists to fail. It is the
same shape as the identity tier, the three recipe fields the summary was already dropping, and
capture's empty fold: a rule written in more than one place, most of them right, nothing failing
and nothing looking wrong. Two more fields were missing beside it. `restatementSteps` is a real
assembly knob that changes bytes on every step past its cadence, and `proposalHookVersions` is a
hole in scoring recorded production traffic rather than a variant axis, since a replay cannot be
handed hooks at all. `SUMMARY_VERSION` went 2 to 3 and `recipeMatches` stayed at 1, by the rule
the 1-to-2 bump already wrote down: the scorer builds its id out of the field names it was
handed, so a check naming `sampling` is a new scorer whose scores pool on their own, and no
check anybody could already have written gets a different answer. Nothing rescored.

**The recipe still does not record five things a variant can vary, and the doc said otherwise.**
`maxSteps`, `defaultSuspensionTimeoutMs`, `budgetLimit`, `headroom` and the miss-policy
overrides are all variant axes and none reaches `context.assembled` — the middle two by an
explicit decision recorded on the payload, since they change which nodes survive rather than how
a surviving node renders and the deviations list already says that. Sharper than the count: the
summary carries `systemPromptVersion` and not the prompt text, and nothing makes two variants
with different prompt text carry different versions, so the change an experiment is most often
run to test can be invisible to the check meant to catch a misconfiguration. Not closed here.
Closing it means adding fields to a permanent event that excludes two of them on purpose, which
is a decision for the first scorer that needs one rather than for a build that needed none.
[`eval-harness.md`](./eval-harness.md) carries it as an open question with that trigger.

**`experimentRef` names the execution, not the declaration, and the ceiling is what breaks the
tie.** The discriminating question is whether a query can select exactly the runs one ceiling
governs. If the ref named the declaration, two runs of it would pool into one total, and the
second would either start already over budget or make the ceiling unenforceable. The other side
is real — naming the declaration makes "every run of experiment X, ever" one query — but pooling
two executions is a join anybody can do afterwards and splitting a pooled ref is not possible at
any price. So the declaration and the execution are separate rows in separate stores, which
their opposite rules would have wanted anyway: a declaration is written once and never changed,
and an execution is written when it starts and again when it stops. Neither store is a
projection, and neither is registered with the deletion gate, for the reasons the dataset store
already records.

**A trial's seed is recorded on the trial and never on the recipe.** Nothing in this build reads
entropy — no assembly policy samples, no renderer or adapter takes a seed, and the one provider
adapter here has no such parameter — so a seed on a permanent recipe would tell every future
reader that those runs were seeded and reproducible when the model ran live and unseeded. That
is the class of false suggestion this project keeps out of events, the same call `costUsd` and
`sourceTenantId` got. Trials are already distinguishable without one, because the trial index is
on `run.started` and on every score row. What a recorded trial buys is re-execution under the
same declared configuration, drawing a fresh sample. Not reproduction, and nothing can offer
reproduction while the model is live.

**There is no clock policy, though the design listed one.** The only clock a turn has is the
`now` it is handed, and pinning it pins every timestamp the log writes: every step duration and
every latency in the meter would read zero for the whole experiment. The impurity table already
called pinning `assembledAt` a caller decision rather than a feature, and this is the same fact
one level up. The honest knob today is `includeDate`, which is an ordinary assembly field. A
declaration naming `clockPolicy` is refused and told to use it. The trigger for a real one is an
`assembledAt` override distinct from `now`, which pins the date reaching the prompt without
pinning the log's clock — which is what anybody asking for a clock policy actually wanted.

**Two holes in the cost query, written down rather than fixed.** A compaction inside an eval run
is a sub-run whose `run.started` carries no eval block — correctly, since a compaction is
genuinely a conversation run — and the `experimentRef` total does not walk `parentRunId` the way
a `runId` total already does. So the summarization model call it made is real spend the ceiling
never counts. The fix is query-side and in one file: seed the transitive closure from the rows
carrying the ref, then walk down. Putting the eval block on the sub-run would be the wrong fix,
because it would flip a compaction to `runKind: 'eval'`, which this stage settled the other way.
The second hole is `metrics-and-cost.md`'s own: a run whose process dies mid-request closes no
span, so the meter emits no record while the provider was still paid. Until the first lands, "an
experiment's cost is a query, not an estimate" is a query that undercounts, and both documents
say so.

**Distributions needed no new write path at all.** Every score row already carried the case, the
variant, the trial index and the experiment, written by the fold out of the run's own provenance
block back when nothing read them — the day-one rule paying out again. What was missing was
three columns inside a JSON blob where SQL could not see them, two filters on the query, and a
grouping. No rescore, no new store, no permanent record changed. `run.started` stays at version
1 and `context.assembled` stays at v4: the experiments half wrote values into fields that
already existed. `STORE_SCHEMA_VERSION` went 3 to 5 across the two halves of this work — the
declaration and its tables, then the execution tables and the score columns —
`KNOWN_DRIVER_VERSIONS` stays at `[4]`, and no `PRAGMA user_version` is touched.

---

## Ordering traps

Three places where the obvious build order is wrong.

**The conversation store wants to be built before its readers exist.** You need the tree in
stage 2, but the projection machinery doesn't arrive until stage 6. The temptation is to
make the tree its own database that _also_ emits events on the side. Don't. Build it as a
reader of the log from the first line of code, even when it's the only reader and the
indirection feels pointless. Retrofitting "this is actually a projection" onto a store
that's been the source of truth for six months is the kind of job that eats a quarter, and
until it's done, the store and the log can disagree — which is the exact failure the core
premise exists to prevent.

**Sub-runs look advanced and aren't.** Compaction is a sub-run. Judges are sub-runs.
Summarization is a sub-run. So `parentRunId`, per-run sequence spaces, and per-run event
streams all have to be real in stage 1, not bolted on when someone finally builds a
delegating agent.

**Reconstruction is expensive and nearly customerless.** Building the machinery that
re-renders a historical payload and compares hashes is a lot of work, and `eval-harness.md` says
plainly that the harness is not its customer — audit is, "if that customer ever arrives."
So: record the inputs in stage 3, ship the sampled-capture escape hatch, and build the
actual reconstructor last or not at all. Recording is cheap and unbackfillable; the
reconstructor is expensive and can be written any time.

---

## Parallel work

Stages 1 and 2 can run side by side once the event structs are frozen — which is one more
argument for doing the "must be right first" list before anything else. After stage 4,
stage 5 (slots) and early stage 6 (client stream, diagnostics) are largely independent.

The conformance kit is worth writing as its own track, early, by someone who is not writing
the reference driver.

---

## Open calls

| #   | Question                                                                                   | Notes                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| A   | How thin can the stage 3 skeleton be and still teach us something?                         | **Closed by events.** That thin: one run, one model call, one tool, log written, client reading                          |
| B   | Do stages 1 and 2 actually run in parallel, or does one team do both?                      | **Closed by events.** Both are built; the structural blocker was only ever the frozen envelope                           |
| C   | Does the default assembly policy get designed now or during stage 3?                       | **Closed: now.** `default-assembly-policy.md` designs it, and stage 3 implements that document rather than inventing one |
| D   | When does the reference driver stop being a reference and start being what people ship on? | Affects how much polish it gets and when                                                                                 |
| E   | Does the read-your-writes wait primitive land in stage 3 or stage 6?                       | **Closed: stage 6.** It is a property of a projection, and stage 3 has no projection to wait on                          |

**C, closed.** Designing it first cost a document and bought a stage that implements a
specification instead of discovering one. The two are not the same job, and only the second
one produces a `context.assembled` worth looking at — which is the whole reason stage 3 exists.

**E, closed on stage 6.** "Wait until this projection has folded through `seq` N" needs a
projection with a queryable position, and stage 3 builds none: its client is a direct reader of
the log, which is already read-your-writes because the writer returns the `seq` it wrote and a
flush has already returned before that `seq` is handed out. The primitive is worth building
where its first real customer is, next to the other two open reader questions. Stage 3 keeps
the door open for free by returning the `seq` on every write path.

**A and B, closed by events.** Stages 1 through 3 are built, so how thin the skeleton could have
been and whether two stages ran side by side are questions with recorded answers rather than open
ones. The skeleton was one run, one model call, one tool, a written log, and a reading client,
which is what the instinct said. **D is the only one still live**, and it is a scheduling call
rather than a design one.

The three discoverability gaps stage 1 found are closed: `listStreams` finds a conversation's
runs, `listConversations` finds a person's conversations, `listTenants` gives a cold start its
entry point, and the checkpoint methods hold a reader's place. All are argued in
`storage-driver.md`.

So are the three reader questions that came with at-least-once reading. Reader liveness against
the deletion watermark closed with `readerLag`, `watchReaderLag`, a reader register, and
`overdueAfterMs`. Read-your-writes closed as `waitFor(stream, seq)` on `Projection`, so every
reader on the shared machinery has it rather than one. Rebuilds are blue/green under a second
reader name, with the register keeping a catching-up reader from pinning the watermark.

Nothing here changes a decision made in the companion documents.
