# The context record

<!-- covers: packages/whorl/src/run/events.ts packages/whorl/src/run/statement.ts packages/whorl/src/run/policy.ts -->

When an agent says something odd, the first question is what the model was told. Whorl
writes that down before every call to the model, in an [event](./glossary.md#event) named
`context.assembled`. This page says what that record holds, and why rebuilding a past
request from it can match, fail or be impossible.

The [log](./glossary.md#log) never stores the request bytes. It stores the identity of every input, plus a
hash of the exact bytes sent. To check a step, the dev tools rebuild the request from the
record, hash it, and compare. A match proves the rebuilt bytes are exactly what the model
received. A mismatch means the record and the code have drifted apart, a failure that
would otherwise go unnoticed. Open a step's Request in the [inspector](./devtools-inspector.md#request) to
run the check yourself, or use `whorl runs verify`.

A rebuild has a third outcome: inputs unavailable. The rebuild reports it when a [blob](./glossary.md#blob) or
a full statement a pointer names is missing, when a [slot](./glossary.md#slot) reference cannot be resolved, or when the
step was written by a policy or [renderer](./glossary.md#renderer) version this build does not carry. The dev
tools report that as "can't check", never as tampering.

Two things keep the record small. Choices the [assembly policy](./glossary.md#assembly-policy) made that the messages do
not explain are recorded as [deviations](./glossary.md#deviation), and a rebuild repeats each one. Fields too large
to write on every step, such as the system prompt and the tool declarations, are written
in full now and then, with a short pointer on the steps between.

## What the record carries

[`ContextAssembledPayload`](./reference/api/@rharvey/whorl/run.md#contextassembledpayload)
in the API reference lists every field. They fall into five groups:

| Group             | Fields                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What was sent     | `headNodeId`, `substitutions[]`, `slots`, `systemPrompt`, `tools`, `skills`, `guardrailNotes`                                                                |
| Which model       | `model`, `providerId`, `modelSettings`, `toolChoice`, `replySchema`                                                                                          |
| Which code        | `assemblyPolicyId`, `assemblyPolicyVersion`, `rendererVersion`, `resolverVersions[]`, `memberRendererVersions[]`, `reducerVersion`, `budgetEstimatorVersion` |
| Which settings    | `slotBlockPosition`, `includeDate`, `includeInterrupted`, `dataNotice`, `restatementSteps`, `placementPolicy`, `slotOrderingVersions`                        |
| Proof and choices | `renderedHash`, `contextIntegrity`, `deviations[]`, `cacheBreakpoint`, `assembledAt`, `proposalHookVersions[]`                                               |

A few fields need a sentence:

- `headNodeId` is the message the transcript ended on. Walking its parents gives the
  path.
- `substitutions[]` says which summaries stood in for which ranges of messages.
- `guardrailNotes` holds the notes a [guardrail](./glossary.md#guardrail)'s retry left, in the exact text sent.
  A reply schema's retry note sits here too, under the id `reply-schema`.
  The loop adds them as one user block at the end of the request, after the policy
  decided, and a rebuild adds the same block
  ([Checking a reply](./checking-a-reply.md#asking-the-model-to-try-again)).
- `replySchema` is the JSON Schema the step's reply had to match, exactly as the
  renderer was given it. A rebuild hands it back to the renderer
  ([Asking for a reply in a set shape](./structured-replies.md)).
- `modelSettings` holds the step's settings as the host gave them, `providerOptions`
  included. It keeps the options for every provider, and a rebuild sends only the ones for
  `providerId`, as the live step did
  ([Settings only one provider has](./step-settings.md#settings-only-one-provider-has)).
- `assembledAt` is the clock value assembly used. A date in the prompt comes from this
  field.
- `systemPromptVersion` and `toolSchemaVersions` answer "did this [run](./glossary.md#run) use the prompt we
  shipped on Tuesday" without comparing text. A rebuild does not need them. When the host
  gives the prompt no version, this holds the first 12 digits of the prompt's hash.
- `rngSeed` is reserved. No policy samples, so nothing writes it.

The record holds the system prompt text and each tool's name, description and input
schema in full, so a rebuild needs nothing from outside the log. A strict tool also
carries `strict: true`, because the renderer sends it.
[Record 0032](./decisions/0032-the-record-holds-the-prompt-and-tools-in-full.md) explains
why a version string was not enough. A recorded prompt is a lasting copy of whatever is
in it, and the `secret` tag cannot protect it, so keep credentials and personal data out
of prompt templates.

Settings that only change which messages survive, such as `budgetLimit` and `headroom`,
stay off the record. The drops they cause are recorded as deviations.

## Deviations

A deviation is a choice the policy made that the messages do not explain. The policy's
`decide` returns the [blocks](./glossary.md#block) with the deviations, and a rebuild calls the policy's
`replay`, which builds the blocks from the recorded deviations with the same code.
[Record 0033](./decisions/0033-assembly-decides-then-renders.md) explains the split.

| Kind                             | What it carries                              |
| -------------------------------- | -------------------------------------------- |
| `evicted`                        | `nodeIds[]`, `estimatedTokens`               |
| `unpaired-tool-call:synthesized` | `toolCallId`, the added result text          |
| `unpaired-tool-call:dropped`     | `toolCallId`, `nodeIds[]` dropped with it    |
| `slot-member-drifted`            | `slot`, `key?`, `pinnedHash`, `observedHash` |
| `slot-budget-evicted`            | `slot`, `evictedCount`, `maxMembers`         |
| `kept-through-compaction`        | `nodeIds[]` kept after a summary             |
| `proposal-hook-skipped`          | `hookId`, `hookVersion`, `reason`            |

The loop writes `proposal-hook-skipped`, and `replay` passes over it.

The list can grow. A reader that meets a kind it does not know keeps it, and the dev
tools show it, because dropping it would read as "nothing happened". A policy's `replay`
throws `unknown-deviation` on a kind it does not know, and never decides in its place.

A rule that always fires the same way on the same messages is not a deviation. Leaving
out interrupted messages, the secret marker, and leaving out another provider's
reasoning are all fixed by the policy version.

## Full statements and pointers

`systemPrompt`, `tools`, `slots` and `skills` are each written in one of two forms:

- a **full statement**: the value and its hash
- a **pointer**: the same hash, plus the `seq` of the event that holds the last full
  statement

A full statement goes out on a run's first step, on every change, and again every N
steps. N is set per field in `restatementSteps`, 20 by default, and the record carries
it. So a reader asking "what prompt did step 14 use" reads back at most N events. A
pointer always names a full statement, never another pointer, and the reader checks the
hash where it lands.

Each run states every field in full at least once, because a pointer names a position in
one run's stream. A large full statement moves to the [conversation](./glossary.md#conversation)'s blob store, the
same way large message content does.

## What a rebuild promises

`contextIntegrity: reconstructible` describes the moment the step was written. A blob can
go missing later, or a [resolver](./glossary.md#resolver)'s source can change, and then the rebuild reports inputs
unavailable.

The record states no file's bytes. A step that sent an image or a file names it through
the message's `ref` part, and a rebuild reads the blob back from the conversation the
way the run did before the step. The hash it then checks covers every byte of every
file, so a match proves the model saw those exact files.

The dev tools rebuild only steps written by the default policy and renderer versions this
build carries. The system prompt never needs an old version kept, because its text is in
the record. The [estimator](./glossary.md#estimator) never does either, because its drops are recorded and a rebuild
does not measure.
