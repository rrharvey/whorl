# The context record

One event, `context.assembled`, records everything that decided what the model saw on one
step. The log never stores the request bytes themselves. It stores the identity of every
input plus a hash of the exact payload sent, which turns "we didn't store it" into "we
can prove what it was": rebuild the request later from the record, hash it, and compare.
A match proves the rebuilt bytes are the exact input the model received. A mismatch says
the record and the code have drifted apart, which is the failure that would otherwise go
unnoticed. The `/verify` walkthrough in [`how-a-turn-runs.md`](./how-a-turn-runs.md)
shows this check in action.

Rebuilding has a third outcome besides match and mismatch: inputs unavailable. The
rebuild reports it when a blob or a pointed-to statement is missing, when a slot
reference cannot be resolved, or when a policy or renderer version the current code does
not carry wrote the step. Tooling reports that as "can't try," never as tampering.

Two shapes keep the record affordable. Decisions the assembler made that the tree does not imply get recorded as deviations, and a rebuild replays each one instead of
re-deciding it. Fields too big to write on every step, meaning the system prompt, the tool declarations, the slot membership and the skill catalog, get written in full periodically, with a
hash-plus-position pointer in between.

This page is the field-by-field reference for the record, and for the rules that make a
rebuild trustworthy.

## What the record carries

Identity plus proof, never the payload itself:

| Field                                                                                                                                   | Notes                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `headNodeId`                                                                                                                            | The leaf the transcript ended on. Walk parents to recover the path                                                                                                                                                                                                                                |
| `substitutions[]`                                                                                                                       | Which summaries stood in for which ranges: ordered, non-overlapping `{fromNodeId, toNodeId, summaryNodeId}`                                                                                                                                                                                       |
| `deviations[]`                                                                                                                          | What the assembler did that the tree does not imply — see below                                                                                                                                                                                                                                   |
| `slots`                                                                                                                                 | Active slot members with pins and hashes. A restated field, like the two below. (A slot is named state shown to the model outside the transcript)                                                                                                                                                 |
| `model`, `providerId`                                                                                                                   | Which model, at which provider, on this step. Stated outright because one renderer serves every model a provider offers, so `rendererVersion` cannot answer this. A turn's step settings may pick a different model per step                                                                      |
| `toolChoice?`                                                                                                                           | What this step let the model do with the tools: `auto`, `any`, a named `tool`, or `none`. The loop writes it, because it changes the request and never the blocks. Absent when the host set none, which renders with no tool-choice field                                                         |
| `systemPrompt`                                                                                                                          | The prompt text this step was assembled with: stated in full (text plus hash) on a run's first step, on every change, and on a set cadence; a `{hash, seq}` pointer in between. A step whose settings name their own prompt records that one                                                      |
| `tools`                                                                                                                                 | The offered tools, restated the same way — for each one, exactly the request-facing slice: name, description, input schema                                                                                                                                                                        |
| `skills?`                                                                                                                               | The skill catalog the system region listed, one name and description per skill, restated on the `systemPrompt` cadence. Absent when the agent declares no skills                                                                                                                                  |
| `systemPromptVersion?`, `toolSchemaVersions`, sampling params                                                                           | Which template and which schema revisions produced the values, so "did this run use Tuesday's prompt" needs no pointer-following. `systemPromptVersion` is absent when no prompt is configured                                                                                                    |
| `assemblyPolicyId`, `assemblyPolicyVersion`, `reducerVersion`                                                                           | Which assembly policy ran, and under which reducers (the code that folds events into state). The id names the policy; the version names how it behaved                                                                                                                                            |
| `rendererVersion`, `resolverVersions[]`, `budgetEstimatorVersion`                                                                       | Any other code whose output enters the payload. `budgetEstimatorVersion` is always written, because the budget is always estimated by size                                                                                                                                                        |
| `memberRendererVersions[]?`                                                                                                             | `id@version` per renderer that turned a slot member into text this step                                                                                                                                                                                                                           |
| `placementPolicy`, `slotOrderingVersions`, `restatementSteps`, `slotBlockPosition?`, `dataNotice?`, `includeDate`, `includeInterrupted` | Declared configuration that changes the rendered bytes or the record's shape. `restatementSteps` carries one cadence per restated field. A slot on the other side of the transcript from `slotBlockPosition` carries its own `position`. No code reads `placementPolicy` yet. It is only recorded |
| `rngSeed?`                                                                                                                              | Reserved. No policy samples, and nothing writes or reads this field                                                                                                                                                                                                                               |
| `proposalHookVersions[]?`                                                                                                               | Which proposal-phase hooks ran, and which hook emitted each recorded operation                                                                                                                                                                                                                    |
| `assembledAt`                                                                                                                           | The clock value assembly used. If the date or time enters the prompt in any form, it comes from this field, because reading the wall clock inside assembly would break rebuilding                                                                                                                 |
| `cacheBreakpoint?`                                                                                                                      | Where the policy said the payload stops being identical next step, so the renderer can tell the provider what to cache. A region plus a node id, never a block number                                                                                                                             |
| `renderedHash`                                                                                                                          | The hash of the exact provider payload sent                                                                                                                                                                                                                                                       |
| `contextIntegrity`                                                                                                                      | `reconstructible` \| `snapshot-only`                                                                                                                                                                                                                                                              |

Every field on that list obeys the one payload rule from
[`events-reference.md`](./events-reference.md): nothing grows with the length of the run.
`deviations[]` and `substitutions[]` are bounded by how much the assembler diverged and
how much summarizing happened, and the four restated fields are bounded by their own
size within one event and by their cadence across a session.

Each step's record holds the prompt that step was assembled with. A turn whose steps run
with two prompts therefore rebuilds with the run's own renderer. The rebuild reads each
step's prompt off that step's record, and nothing has to know which step used which.

One naming decision runs through the table: fields are named after roles, never after one
way of filling them. `systemPromptVersion` says which thing produced the prompt, and a
host that builds its prompt in code with no template still has an answer to give. Name
the field after templates and that host reads it as inapplicable, and the record loses
the fact.

## Deviations: decide first, render second

A deviation is anything the assembler did that the tree does not imply: a dropped
message, a slot budget eviction, a skipped hook, or one of the two ways to resolve a tool
call whose result never arrived (synthesize an error result, or drop the call).

`deviations[]` forces the assembly into two phases. Live assembly and rebuilding have to
produce identical bytes, and computing the payload in one pass is a classic source of
silent divergence between them. So the policy's `decide` returns the blocks together with the deviations that explain
them, and the renderer turns the blocks into bytes. A rebuild calls the policy's `replay`
instead. It builds the blocks from the recorded deviations, with the same builder
functions `decide` uses, and then calls the same renderer. The shared builders keep "what
we did" and "what we say we did" from drifting.

Every deviation names its `kind`. The kinds the framework's own policies write:

| Kind                             | Payload                                      |
| -------------------------------- | -------------------------------------------- |
| `evicted`                        | `nodeIds[]`, `estimatedTokens`               |
| `unpaired-tool-call:synthesized` | `toolCallId`, the synthesized result text    |
| `unpaired-tool-call:dropped`     | `toolCallId`, `nodeIds[]` dropped with it    |
| `slot-member-drifted`            | `slot`, `key?`, `pinnedHash`, `observedHash` |
| `slot-budget-evicted`            | `slot`, `evictedCount`, `maxMembers`         |
| `kept-through-compaction`        | `nodeIds[]` kept after a summary             |
| `proposal-hook-skipped`          | `hookId`, `hookVersion`, `reason`            |

The loop writes `proposal-hook-skipped`, never the policy. A skipped hook does not change
how the blocks are decided, so `replay` passes over it.

The vocabulary can grow. A reader that meets a kind it does not recognize keeps the
deviation, and the Inspector shows it. Dropping one would turn "the assembler did
something the tree does not imply" into "nothing happened," which is the one reading that
is never safe. The one thing an unknown kind forbids is replaying it. The default
policy's `replay` throws `unknown-deviation` on a kind it does not know, and never
re-decides the question itself.

Not everything a policy does is a deviation. A rule that always fires the same way on the
same tree is implied by the recipe, so it goes unrecorded: excluding `interrupted` nodes
under `includeInterrupted: false`, rendering a `secret` part as its fixed marker, and
omitting a reasoning block that belongs to another provider. Recording those would make
every event carry the policy's definition back to a reader that already has it.

## Restated fields: full statements and pointers

`slots`, `systemPrompt`, and `tools` share one shape. Each is written either as a full
statement, the value plus its hash, or as a pointer: the same hash plus the `seq` of the
event carrying the last full statement. A full statement goes out on the first step of a
run, on every change, and again every N steps. The cadence bounds how far back a pointer
can reach, so answering "what prompt did step 14 use" walks back at most N events instead
of scanning to the start of the run. The walk always lands, because every event on the
way is durable.

The pointer is a `seq` and never an event id, because a reader moving through the stream
already tracks `seq`, so following the pointer is a read at a known position in the same
stream. One hop and no further, because a pointer always names a full statement. The hash
rides both sides, so the reader checks the statement it lands on instead of trusting the
link.

`skills` has the same shape and shares the `systemPrompt` cadence, because the catalog
is part of the system region and changes when the prompt does.

N is host policy, per field, and it rides the record as `restatementSteps`. One cadence
per field, because a host with a 200-byte prompt and forty slots and a host with a 60KB
prompt and no slots want opposite settings. A reader learns how far back a pointer may
reach from the record itself.

The cadence cannot bound repetition across runs, because a pointer names a `seq` in one
run's stream, so every run states each field in full at least once. The blob store
answers that: a full statement is size-gated the way `ContentPart` already is, staying in
the event when small and moving to the conversation's blob store when large, with the
cutoff set by host policy. Both shapes are still full statements, and a pointer may name
either. The blob holds the JSON of the value and is addressed by the hash of those bytes,
one rule for every restated field. The cutoff is recorded nowhere, because it changes
where a value is kept and never what a reader has to do.

## Why the prompt and the tools are recorded in full

The system prompt used to be the one input to assembly that the log only named instead of
containing. The tree was in the log, the deviations were, the sampling parameters were,
and the prompt was a version string a rebuild had to resolve somewhere else.

That made `systemPromptVersion` load-bearing in a way no other field is. It had to
identify the exact bytes, so a host that templated anything into its prompt, a user name,
a tenant, a date, had to bump the version with every change or lose the ability to
rebuild. Every part of that failure is quiet. Nothing throws, `contextIntegrity` still
says `reconstructible`, and it surfaces months later as a hash that will not verify, with
no way left to tell whether the log is wrong or the template moved. Prompt templating is
ordinary practice, and a design that turns it into a correctness trap is the design's
problem. So the text went into the record.

The tools are recorded for the same reason. Their schemas go out in the request, so they
are bytes `renderedHash` covers, and a version string alone would put rebuilding right
back where the prompt used to be: dependent on a registry, with a forgotten version bump
as the quiet failure. The record states the request-facing slice of each declaration,
name, description, and input schema, and nothing else, because the matching and effect
fields never reach the provider. Restatement is triggered by the hash, so an edited
schema restates itself, bump or no bump.

`systemPromptVersion` and `toolSchemaVersions` stay, with smaller jobs: they answer "did
this run use the prompt we shipped on Tuesday" without diffing bytes. Rebuilding no
longer depends on them.

The general rule, which the prompt was only the loudest case of: declared configuration
that changes the rendered bytes belongs in the record. Anything a rebuild would otherwise
be handed out of band is a way for it to go quietly wrong, and "the host will pass the
same config next time" is an assumption with nothing checking it. Configuration that only
changes which nodes survive stays out, because those decisions already land in
`deviations[]`.

One consequence is worth saying plainly: a recorded prompt is a durable copy of whatever
is in it. A credential or personal data templated into a prompt now lives on a stream
with its own retention, and gets carried into any eval fixture exported from it. The `secret` tag ([`content-parts.md`](./content-parts.md)) applies only to content
parts, so it cannot protect a prompt. Keep credentials and personal data out of prompt
templates. Whorl has no way to redact a recorded prompt. If a host edited one in the log,
the rebuild would report a mismatch.

## What a rebuild promises

`contextIntegrity: reconstructible` describes write time. A blob can go missing later,
or a resolver's source can change, and then the step can no longer be rebuilt. That is
why inputs unavailable exists as an outcome.

The development tools rebuild only steps written by the default policy and renderer
versions the current build carries. A step written by any other version reports inputs
unavailable. How long older versions should stay runnable is an open question
([#25](https://github.com/rrharvey/whorl/issues/25)). Two inputs never need an old version kept runnable. The system prompt is one, because its text is in the record. It is data now, and it ages with the stream's retention. The budget estimator is the other, because evictions are recorded in
`deviations[]` and a rebuild replays the decision, so nobody has to keep an old tokenizer
runnable. `budgetEstimatorVersion` answers "why did it drop that message," which is a
debugging question.

`budgetLimit` itself stays outside the record entirely: a rebuild applies the recorded
decisions and runs no size estimator, so the limit cannot reach the rebuilt bytes.

## Open issues

- Historical recipe version window ([#25](https://github.com/rrharvey/whorl/issues/25))
