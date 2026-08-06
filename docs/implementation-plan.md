# Agent framework — implementation plan

Status: **draft — first version (2026-08).** Companion to
`observability-and-state-design.md`, `event-taxonomy.md`, `eval-harness-design.md`, and
`metrics-amendment.md`. Nothing here changes any design decision. This document only
answers: given those four documents, what order do we build things in, and what has to be
right before we write the first real event?

Plain language on purpose. The design docs argue; this one just sequences.

---

## Where we are

**Updated 2026-08-02.** The day-one list is closed as far as it can be. No stage has started.

`packages/events` holds the envelope, branded identifiers, ULIDs, the five content tags,
`ContentPart`, and a hand-written envelope parser with no dependencies. `packages/tools`
holds the tool declaration and the canonicalization rules that go with it. The consumer
contract is published in `packages/events/README.md`. `pnpm check` passes against both
packages.

Three rows stay open, and each waits on a stage rather than on a decision. Content tags have
their vocabulary but no emit path to apply them. `expectedHeadNodeId` needs an inbound
command surface that has no design document yet. Per-run streams are stage 1 itself.

One design decision was added while building that this plan did not originally call for:
the envelope carries `ev`, an envelope version, argued in taxonomy §1b. The day-one table
has been amended to include it.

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
- **The tool declaration is three types, not one.** Effectful, replayable, and offline tools
  are separate shapes, so "an effectful tool may only `fail` or `simulate`" and "only a
  `safeToReplayLive` tool may go `live`" are compile errors rather than review comments.
- **`parseToolDeclaration` rejects unknown fields**, where `parseEnvelope` ignores them.
  Must-ignore is a promise about permanent events from someone else's producer. A
  declaration is local config, so a typo should fail at startup instead of becoming a
  matching bug found weeks later.
- **The tool declaration reserves `suspensionTimeoutMs`.** Nothing reads it. Question 12 has
  not settled whether the timeout is global, per-tool, or host-configured, and the field is
  there so that answer never has to be retrofitted onto declarations hosts already wrote.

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

## What must be right before the first real event

Short list, and mostly cheap — it's an afternoon of type definitions plus a page of
contract text. It is just unfixable if skipped.

| Thing                                                                                                                                                                      | Why it can't wait                                                                                                            | Status                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| The full envelope — `id`, `type`, `ev`, `v`, `conversationId`, `seq`, `ts`, correlation ids, `causedBy`, `tenantId`, `durability`, `initiator`, `principal`, `fulfilledBy` | Events are permanent; "who was it" and "which conversation" can't be backfilled                                              | **done** — `packages/events/src/envelope.ts`, parsed by `parse.ts`                                  |
| The five content tags, applied mechanically at emit, untagged = restricted                                                                                                 | Pre-tag events are permanent, so the meaning of _absent_ must be fixed now                                                   | **partial** — vocabulary fixed in `tags.ts`; nothing emits yet, so nothing applies them             |
| `expectedHeadNodeId` on every head-touching command                                                                                                                        | Client-visible API — adding a required field to a shipped command set breaks every client                                    | **not started** — no commands exist yet; lands with stage 2                                         |
| Tool declaration fields: `effectful`, `honorsIdempotencyKey`, `identityFields`, canonicalization rules, `safeToReplayLive`, default miss policy                            | Host-authored surface. Every tool written before these exist matches at `positional`-or-worse forever until someone edits it | **done** — `packages/tools/src/declaration.ts`, with `canonicalize.ts` and `parse.ts`               |
| Consumer contract text: must-ignore, dedupe on `id`, tolerate dangling `causedBy`                                                                                          | These are promises to other people's code. Adding them later means renegotiating with everyone                               | **done** — published in `packages/events/README.md`; taxonomy §7 keeps the argument and links to it |
| Per-run streams and `parentRunId`                                                                                                                                          | Sub-runs show up much earlier than expected — see the traps below                                                            | **partial** — `parentRunId` is in the envelope; the streams are stage 1                             |

Everything else can move.

---

## The stages

### Stage 1 — The log, alone

**State: not started. This is next.** The reference driver is settled: `node:sqlite`, which
Node 24 ships built in. So the driver gets real transactions and an atomic compare-and-set
for the fencing epoch, and the package keeps its zero dependencies. Still open before any
code: the storage driver interface, and how the fencing epoch is represented.

Single writer. Per-scope `seq`. One ordered buffer. The single primitive: "flush through
seq N and wait." Epoch fencing, per the driver contract in taxonomy §6. The storage driver
interface. The `node:sqlite` reference driver. The conformance kit, including crash
injection and the zombie-writer scenario.

Build this with a **fake event producer** — no agent loop, no model, no tools. Just a test
harness that shoves events at it and kills the process at bad moments.

This is first because it is the riskiest component and the only one where a subtle bug
breaks everything downstream _silently_. Resume, write-ahead intent, and idempotency
reconciliation all read this. If the gapless-prefix property is only mostly true, nothing
above it works and nothing above it will tell you.

**Done when:** the conformance kit passes against the reference driver, including two live
handles fighting over one stream.

### Stage 2 — Tree and conversation scope

**State: not started.** Carries the day-one `expectedHeadNodeId` item with it.

Nodes, parent pointers, path walking, `branch.created`, `path.moved`, `message.appended`,
and the atomic compare-and-swap on `expectedHeadNodeId`.

Testable with scripted fake commands and zero AI involvement: fork from an old node, send
from a stale tab, resume while the user rewinds. All three should behave correctly before
a model is ever called.

**Done when:** the collision cases from the design doc's §5 all produce the right winner
and the right rejection.

### Stage 3 — The walking skeleton

**State: not started.** Blocked on open call C — the default assembly policy.

One assembly, one model call, one message appended, log written, client reading it.
Default assembly policy only — chronological transcript, slot block at a fixed position,
budget truncation under a declared estimator with drops recorded in `deviations[]`. No
tools. No slots. No compaction.

Ugly is fine. The point is to find out whether the barrier discipline survives contact
with a real loop, and whether the recipe fields being recorded are the right ones — while
changing them is still cheap.

**Done when:** a real conversation happens end to end and the recorded `context.assembled`
looks like something a future reconstructor could actually use.

### Stage 4 — Tools

**State: not started.** The day-one tool declaration fields are settled and live in
`packages/tools`. This stage makes them do something. It also has to answer question 12,
the suspension timeout policy, which the declaration reserves a field for.

The full `tool.call.*` lifecycle. The tier-1 barrier on effectful intent. The
`idempotencyKey` written into the intent record before execution. Resume reconciliation:
retry-with-same-key where honored, unknown-outcome surfacing where not.

Suspension and expiry as a second pass inside this stage — client-side tools, `run.paused`,
flush-through-`run.paused`, `tool.call.expired` on the conversation scope.

That second pass is also where the renderer first meets an unpaired tool call, so the §5
rule lands here rather than in stage 3. A suspended tool and an expired one both leave a
call with no result in the tree, and the store has to keep them. Assembly is what has to
refuse to send them.

**Done when:** killing the process between intent and outcome reconciles correctly for both
kinds of tool.

### Stage 5 — Slots, resolvers, proposal hook

**State: not started.**

Register and set shapes only. Sequence stays deferred. Slot declarations, declared
ordering, framework-owned reducers, host-supplied resolvers under the resolver contract.
Pinning and hashing. The pre-assembly hook. Compaction as a sub-run.

**Done when:** a coding-agent-shaped host can declare an open-files slot and a retrieval
hook without touching the raw transform hook.

### Stage 6 — The projections

**State: not started.**

Client stream, audit projection with its versioned filter, metrics projection with the
price sheet, diagnostics. Two-phase deletion with checkpoint gates. Blob GC with its grace
window.

These can be built in any order and largely in parallel, because by now they are all just
readers.

### Stage 7 — Eval

**State: not started.**

Mode 0 scorers against recorded production logs — no shim, no fixtures, no datasets, no new
machinery beyond the eval store. Then the shim with `fail`-only miss policy and
`exact`/`identity` matching. Then datasets-as-capture. Then experiments.

Everything below `identity` matching, plus simulation and `live` replay, is additive under
must-ignore and can trail by months.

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
re-renders a historical payload and compares hashes is a lot of work, and the eval doc says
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

| #   | Question                                                                                   | Notes                                                                                                         |
| --- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| A   | How thin can the stage 3 skeleton be and still teach us something?                         | Instinct: one run, one model call, one tool, log written, client reading — ugly but real, right after stage 1 |
| B   | Do stages 1 and 2 actually run in parallel, or does one team do both?                      | Depends on headcount; the structural blocker is only the frozen envelope                                      |
| C   | Does the default assembly policy get designed now or during stage 3?                       | Design doc question 15. Blocks nothing structural, but stage 3 needs _something_                              |
| D   | When does the reference driver stop being a reference and start being what people ship on? | Affects how much polish it gets and when                                                                      |

These are scheduling questions, not design questions. Nothing here reopens a `[decided]`
item in the companion documents.
