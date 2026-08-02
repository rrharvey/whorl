# Agent framework — implementation plan

Status: **draft — first version (2026-08).** Companion to
`observability-and-state-design.md`, `event-taxonomy.md`, `eval-harness-design.md`, and
`metrics-amendment.md`. Nothing here changes any design decision. This document only
answers: given those four documents, what order do we build things in, and what has to be
right before we write the first real event?

Plain language on purpose. The design docs argue; this one just sequences.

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

| Thing                                                                                                                                                             | Why it can't wait                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| The full envelope — `id`, `type`, `v`, `conversationId`, `seq`, `ts`, correlation spine, `causedBy`, `tenantId`, `layer`, `initiator`, `principal`, `fulfilledBy` | Events are permanent; "who was it" and "which conversation" can't be backfilled                                              |
| The five content tags, applied mechanically at emit, untagged = restricted                                                                                        | Pre-tag events are permanent, so the meaning of _absent_ must be fixed now                                                   |
| `expectedHeadNodeId` on every head-touching command                                                                                                               | Client-visible API — adding a required field to a shipped command set breaks every client                                    |
| Tool declaration fields: `effectful`, `honorsIdempotencyKey`, `identityFields`, canonicalization rules, `safeToReplayLive`, default miss policy                   | Host-authored surface. Every tool written before these exist matches at `positional`-or-worse forever until someone edits it |
| Consumer contract text: must-ignore, dedupe on `id`, tolerate dangling `causedBy`                                                                                 | These are promises to other people's code. Adding them later means renegotiating with everyone                               |
| Per-run streams and `parentRunId`                                                                                                                                 | Sub-runs show up much earlier than expected — see the traps below                                                            |

Everything else can move.

---

## The stages

### Stage 1 — The log, alone

Single writer. Per-lane `seq`. One ordered buffer. The single primitive: "flush through
seq N and wait." Epoch fencing. The storage driver interface. A SQLite or local-file
reference driver. The conformance kit, including crash injection and the zombie-writer
scenario.

Build this with a **fake event producer** — no agent loop, no model, no tools. Just a test
harness that shoves events at it and kills the process at bad moments.

This is first because it is the riskiest component and the only one where a subtle bug
breaks everything downstream _silently_. Resume, write-ahead intent, and idempotency
reconciliation all read this. If the gapless-prefix property is only mostly true, nothing
above it works and nothing above it will tell you.

**Done when:** the conformance kit passes against the reference driver, including two live
handles fighting over one stream.

### Stage 2 — Tree and conversation lane

Nodes, parent pointers, path walking, `branch.created`, `path.moved`, `message.appended`,
and the atomic compare-and-swap on `expectedHeadNodeId`.

Testable with scripted fake commands and zero AI involvement: fork from an old node, send
from a stale tab, resume while the user rewinds. All three should behave correctly before
a model is ever called.

**Done when:** the collision cases from the design doc's §5 all produce the right winner
and the right rejection.

### Stage 3 — The walking skeleton

One assembly, one model call, one message appended, log written, client reading it.
Default assembly policy only — chronological transcript, slot block at a fixed position,
token-budget truncation with drops recorded in `deviations[]`. No tools. No slots. No
compaction.

Ugly is fine. The point is to find out whether the barrier discipline survives contact
with a real loop, and whether the recipe fields being recorded are the right ones — while
changing them is still cheap.

**Done when:** a real conversation happens end to end and the recorded `context.assembled`
looks like something a future reconstructor could actually use.

### Stage 4 — Tools

The full `tool.call.*` lifecycle. The tier-1 barrier on effectful intent. The
`idempotencyKey` written into the intent record before execution. Resume reconciliation:
retry-with-same-key where honored, unknown-outcome surfacing where not.

Suspension and expiry as a second pass inside this stage — client-side tools, `run.paused`,
flush-through-`run.paused`, `tool.call.expired` on the conversation lane.

**Done when:** killing the process between intent and outcome reconciles correctly for both
kinds of tool.

### Stage 5 — Slots, resolvers, proposal hook

Register and set shapes only. Sequence stays deferred. Slot declarations, declared
ordering, framework-owned reducers, host-supplied resolvers under the resolver contract.
Pinning and hashing. The pre-assembly hook. Compaction as a sub-run.

**Done when:** a coding-agent-shaped host can declare an open-files slot and a retrieval
hook without touching the raw transform hook.

### Stage 6 — The projections

Client stream, audit projection with its versioned filter, metrics projection with the
price sheet, diagnostics. Two-phase deletion with checkpoint gates. Blob GC with its grace
window.

These can be built in any order and largely in parallel, because by now they are all just
readers.

### Stage 7 — Eval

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
Summarization is a sub-run. So `parentRunId`, per-run sequence spaces, and per-run log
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
