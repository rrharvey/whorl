# The default assembly policy

What the framework's own assembly policy does, rule by rule.

The framework ships one policy so that a host writing no code still works. This document
fills in the first "Still to decide" item in `conversation-and-context.md` and answers open
call C in `implementation-plan.md`. It changes no decision either document made.

## Identity

The policy is `whorl/default` at version `1`. Those two strings land on `context.assembled`
as `assemblyPolicyId` and `assemblyPolicyVersion`.

The id names which policy ran. The version names how it behaved. Every rule below is covered
by that version, so changing one bumps it, including a change to a case nobody hits.

## Two passes

The policy decides first and renders second, per `event-taxonomy.md`.

```
decide(path, slots, config, assembledAt) -> { blocks, deviations }
render(blocks, deviations)               -> provider payload
```

`decide` walks the path, runs the estimator, and works out what to leave out. `render` turns
the result into bytes and makes no choices. Reconstruction reads `deviations[]` off the
recorded event and calls the same `render`, so it never runs the estimator again.

## Declared configuration

Everything the host can set, and what it defaults to.

| Field                | Default              | Notes                                                                                                                                                                                                                                  |
| -------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `systemPrompt`       | none                 | Text plus a version string. Both are recorded: the text as `systemPrompt`, the version as `systemPromptVersion`                                                                                                                        |
| `tools`              | none                 | The declarations the request offers, in the host's order. The request-facing slice is recorded as `tools`                                                                                                                              |
| `maxSteps`           | `20`                 | How many steps one turn may take before the loop gives up                                                                                                                                                                              |
| `restatementSteps`   | `20` per field       | One cadence per restated field — `systemPrompt`, `tools`, `slots` — for steps where the value has not changed. A run shorter than the cadence never restates, so at the default `maxSteps` this only matters when `maxSteps` is raised |
| `budgetLimit`        | required, no default | In the estimator's own units. Guessing a model's window is how truncation bugs start                                                                                                                                                   |
| `headroom`           | `0.05`               | Fraction of `budgetLimit` the eviction search holds back                                                                                                                                                                               |
| `estimator`          | `whorl/chars-4`      | Byte length divided by four, version `1`                                                                                                                                                                                               |
| `includeDate`        | `false`              | When true, renders `assembledAt` as a date line                                                                                                                                                                                        |
| `includeInterrupted` | `false`              | Whether `interrupted` nodes reach the provider                                                                                                                                                                                         |
| `placementPolicy`    | `substitute`         | The framework default, unchanged here                                                                                                                                                                                                  |

`budgetLimit` has no default on purpose. A number that pretends to know the model is worse
than a startup error.

The field is named after its role, not after tokens. An estimator that counts messages or
slot members budgets in those units, and a token-shaped name would read as inapplicable.

`whorl/chars-4` needs no cache. It is a pure function of bytes the store already holds, so
its version never changes and re-measuring costs nothing.

## The order of the payload

Three regions, in this order: the system prompt, the slot block, then the transcript.

The slot block is one message in the system region. It is not appended after the transcript,
for two reasons. Anthropic's Messages API takes the system prompt as a top-level parameter
rather than a message, so a trailing block would have to become a user or assistant turn.
That would change whose words the model thinks it is reading.

The second reason is consistency. The framework's `placementPolicy` default is `substitute`,
which already trades a warm cache for honest context. Slot placement follows the same trade.

**The cost, named.** Every slot change invalidates the provider's cached prefix from the
block onward, which is the whole transcript. A host paying real money for prefix cache hits
writes its own policy. That is what the levels in `conversation-and-context.md` are for.

## What reaches the provider

**The transcript is the path from the root to the head, oldest first.** That is `pathTo` in
`packages/conversation/src/fold.ts`. Abandoned branches never enter it.

**A node marked `interrupted` is excluded**, unless `includeInterrupted` is set. The
exclusion is not recorded in `deviations[]`. A reader has the flag on the node and the policy
version, so replaying the decision needs nothing else.

**A `secret` part renders the fixed tombstone.** `event-taxonomy.md` fixes the wording, so
this policy does not choose it and does not record it.

**A `ref` part is resolved at assembly.** Text is fetched and inlined. Binary is handed to
the renderer, which decides what the provider accepts.

**A `reasoning` block is included when its `provider` matches the target**, and omitted
otherwise. Omitting it is not a deviation. The node names the provider, and the request names
the provider, so the decision replays from what is already recorded.

## Budget

**The eviction search runs against `budgetLimit * (1 - headroom)`.** It sums the cached
per-block counts along the path. Summed counts are approximate, so the search needs slack
under the real limit.

Eviction order, in full:

1. The system prompt and the slot block are never evicted. Slot membership is bounded by each
   slot's declared `budget`, which the framework enforces before assembly runs.
2. The newest user message is never evicted.
3. Otherwise oldest first.
4. A tool call and its result leave together. So does an assistant node and any tool node
   under it.

**Then the assembled payload is measured once against the hard limit.** If it still exceeds,
the step fails. There is no second eviction round, because a loop between measuring and
deciding would put a decision back inside the render pass.

**A single unevictable node over the limit fails the step.** The newest user message can be
larger than the window on its own. Truncating it would send the model something the
transcript does not contain.

Whole nodes are dropped, never parts of them. A reader diffing the payload against the tree
can see a missing node. Half a message looks like corruption.

## Unpaired tool calls

The policy synthesizes an error result when the call's arguments parsed, and drops the call
when they did not.

A call that reached the tool and got no answer is a question the world answered badly, so the
model should see that. A call whose arguments never finished streaming was never fully asked,
so there is nothing honest to report. Both resolutions are recorded, so reconstruction
replays either one.

The two are decided before eviction, not after. The eviction search has to measure what would
actually go out, and a synthesized result is not free. Eviction cannot produce a new unpaired
call on its own, because rule 4 above already keeps a call and its result in one group.

## Deviation kinds

`event-taxonomy.md` owns the `deviations[]` field. This policy writes three kinds:

| Kind                             | Payload                                   |
| -------------------------------- | ----------------------------------------- |
| `evicted`                        | `nodeIds[]`, `estimatedTokens`            |
| `unpaired-tool-call:synthesized` | `toolCallId`, the synthesized result text |
| `unpaired-tool-call:dropped`     | `toolCallId`, `nodeIds[]` dropped with it |

The strings now live in the taxonomy's `deviations[]` vocabulary, which also settles what a
reader does with a kind it does not know: keep it, never drop it.

## Clock and entropy

**`assembledAt` is the only clock, and the policy reads it in one place.** That place is the
date line, which `includeDate` turns off by default. With the flag off, nothing in the
payload depends on time.

**`rngSeed` is unused.** The policy makes no sampled choice, so the field may be absent from
`context.assembled` records this policy produced.

## The recipe it writes

| Field                    | What the default fills in                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assemblyPolicyId`       | `whorl/default`                                                                                                                                   |
| `assemblyPolicyVersion`  | `1`                                                                                                                                               |
| `systemPrompt`           | The text and its hash, on the first step of a run, on change, and every `restatementSteps.systemPrompt` steps; a `{hash, seq}` pointer in between |
| `systemPromptVersion`    | The host's declared version, or absent when none                                                                                                  |
| `tools`                  | The offered tools — name, description, input schema — restated the same way under `restatementSteps.tools`; absent when the run offers none       |
| `toolSchemaVersions`     | `name@schemaVersion` per offered tool, on every record                                                                                            |
| `rendererVersion`        | The renderer for the target provider                                                                                                              |
| `budgetEstimatorVersion` | `whorl/chars-4@1`                                                                                                                                 |
| `reducerVersion`         | The framework's, since no custom reducer is declared                                                                                              |
| `resolverVersions[]`     | One per resolver a rendered slot member used                                                                                                      |
| `includeDate`            | The host's setting, default `false`                                                                                                               |
| `includeInterrupted`     | The host's setting, default `false`                                                                                                               |
| `placementPolicy`        | `substitute`                                                                                                                                      |
| `slotOrderingVersions`   | One per slot with a declared `order`                                                                                                              |
| `restatementSteps`       | `{ systemPrompt: 20, tools: 20, slots: 20 }`, unless the host set its own cadences                                                                |
| `contextIntegrity`       | `reconstructible`                                                                                                                                 |
| `rngSeed`                | Absent                                                                                                                                            |

`contextIntegrity` is `reconstructible` unless a host resolver declares otherwise. This
policy never downgrades it on its own.

**`systemPrompt` records the configured text, not the rendered region.** With `includeDate` on,
the system region is the text plus a date line. The line is not recorded beside it, because it
is derived from two things that are — `assembledAt` and `includeDate`. Recording the rendered
region instead would store the same date twice and make the text harder to compare across runs.

**Declared configuration that changes the bytes is in the recipe.** `includeDate` and
`includeInterrupted` both do, which is why they are listed above. This is the same rule that put
the prompt text in the record: anything a reconstructor would otherwise have to be handed out of
band is a way for a rebuild to go quietly wrong. `budgetLimit` and `headroom` are not listed,
because they change which nodes get evicted and never how a kept node renders — and the
evictions themselves are already in `deviations[]`.

## What it does not do

No compaction, no retrieval, no reordering, and no deduplication. A host wanting any of them
declares a slot, writes a proposal hook, or writes its own policy.

Compaction stays out for a second reason. A summary is produced by a sub-run, and a policy
that started one would make assembly impure.

## Still to decide

**Whether `headroom` at 5% is enough.** It is a guess until stage 3 measures a real payload
against a real provider count.

**Whether a vendored tokenizer replaces `whorl/chars-4` as the default.** Doing so adds a
dependency and a cache to `packages/run`, which has neither. Only the provider packages
carry runtime dependencies, and a policy that needs one stops being the default a host
gets for free.

**Whether `includeDate` belongs here or in the system prompt.** A host that templates its own
prompt has a better place to put a date than a framework flag.
