# The default assembly policy

What the framework's own assembly policy does, rule by rule.

The framework ships one policy so that a host writing no code still works. This document
fills in the first "Still to decide" item in `conversation-and-context.md` and answers open
call C in `implementation-plan.md`. It changes no decision either document made.

## Identity

The policy is `whorl/default` at version `3`. Those two strings land on `context.assembled`
as `assemblyPolicyId` and `assemblyPolicyVersion`.

The id names which policy ran. The version names how it behaved. Every rule below is covered
by that version, so changing one bumps it, including a change to a case nobody hits.

Version `3` covers five changes to the bytes that go out, shipped together: the slot block can
be placed on either side of the transcript, each slot member gets its own part instead of
sharing one with its siblings, a slot may bring its own renderer for its members, one cache
breakpoint is marked, and the budget estimate now charges the provider's wrapper around each
data part.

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
| `slotBlockPosition`  | `after`              | Whether the slot block renders after the transcript or in front of it                                                                                                                                                                  |

`budgetLimit` has no default on purpose. A number that pretends to know the model is worse
than a startup error.

The field is named after its role, not after tokens. An estimator that counts messages or
slot members budgets in those units, and a token-shaped name would read as inapplicable.

`whorl/chars-4` needs no cache. It is a pure function of bytes the store already holds, so
its version never changes and re-measuring costs nothing.

## The order of the payload

Three regions: the system prompt, the transcript, and the slot block.

The slot block is one `user`-role block. It is not part of the system prompt, because slot
content is state a user or a resolver can write — a file's contents, a setting, a ticket. Text
in the system prompt reads as instructions, so anything written into a slot could tell the
model what to do. A `data` part instead reaches the provider's renderer marked as untrusted,
and the renderer wraps it the way that provider's models are trained to respect (Anthropic: an
`<untrusted_data>` XML element naming its source). Version `1` of this policy rendered slot
text directly into the system prompt; that is the change behind the bump to `2`.

**`slotBlockPosition` decides where the block goes, and defaults to `after`.** It is declared
configuration, so it lands in the recipe — moving the block moves bytes, and a replay that
rendered them in the other order would not reproduce the payload.

The default is `after` because slot content changes between steps and a provider caches the
unchanged front of the payload, so the volatile region goes last, where a change invalidates
nothing before it. Trailing placement also puts current state where the model reads it
freshest, right before it responds.

The knob exists because a host with a very long transcript may want state nearer the
instructions, and deciding what reaches the model is the host's call at every rung of the
ladder — not only at the rung where the host has written its own policy. Choosing `before`
gives up nearly all of the caching described below. That is a trade a host is allowed to make,
and the recipe records which one it made.

**One `data` part per member, not one per slot.** A member with a key renders with that key as
the part's source; a member without one falls back to the slot's name. Joining a slot's members
into a single wrapper is fine for a slot holding one value, which is most of them today, and
unreadable for a slot holding many — an open-files slot becomes a wall of concatenated text
with nothing marking where one file ends. It moves bytes in every host's prompt, which is why it
went in while almost nothing depended on the old shape.

**A slot declaration may carry its own member renderer.** The framework's element-per-member is
a default, not a ceiling: an agent author who wants a member rendered as a table row, a diff, or
a numbered listing writes one. It runs under the resolver discipline — pure, declared,
versioned, and named in the recipe — because a payload nobody can re-render is a payload nobody
can reconstruct. One that cannot promise that sets `reconstructible: false`, and every step it
renders is marked `snapshot-only`. A resolver has no such flag: the only thing that downgrades a
step over a resolver is drift, which this policy works out for itself. Whether the two should
match is left open in `implementation-plan.md` rather than answered here.

**The renderer gets the member's key and its content and nothing else, and it has to answer
straight away.** No pin, no drift flag, no clock, no view of the other members — so the same
member always comes out the same way, and a renderer cannot put something in the payload that the
record does not account for. It is synchronous because assembly is; a renderer that wanted to read
a file or call a service would be a resolver, which runs earlier and on its own.

**Two kinds of member never reach it.** A `secret` part, or one whose bytes were dropped before
the log, renders the same fixed tombstone it would with no renderer declared — handing a secret to
host code this policy cannot see inside is a way for it to leave, and a rendering hook is not a
good enough reason to open one. A `ref` nothing resolved fails the same loud way either way,
because it is a pointer rather than content and a renderer handed one would most likely ship a
placeholder where the error used to be. A slot whose members are all of those two kinds called
nobody, so its renderer is not named in the recipe and cannot downgrade the step.

**The framework writes no text explaining the wrapper.** An `<untrusted_data>` element the
model was never told how to read is a weaker marking than one the system prompt explains, and
that is the accepted cost. The system prompt belongs to the host: `whorl/default@3` emits the
host's text and nothing of its own, and a framework sentence would be the first exception. A
host that wants the marking explained says it better than a fixed string could, in its own
voice, in a prompt it already owns.

## Provider caching

**One cache breakpoint, at the end of the stable prefix.** The stable prefix is the longest
front of the payload that the next step will render identically. Two things decide where it
ends: where the slot block went, and whether anything was dropped this step.

With `slotBlockPosition` at `after` and nothing dropped, the next step's payload is this one with
new nodes added on the end. Everything through the last transcript block is stable, so that is
where the cut goes. With it at `before`, the slot block sits in front of the transcript and its
content changes between steps, so the system prompt alone is stable. Dropping anything takes the
`after` case to that same answer, for the same reason: the front of the transcript is the part
the prefix was made of, and eviction is exactly what rewrites it.

**What moves the cut is whether anything was dropped, not how much room was left.** It is
tempting to say the stable part of the transcript is whatever eviction cannot reach, and that
sentence cannot be made true: eviction is oldest first, so the nodes it cannot reach are the
newest ones, at the end. A prefix made of those is not a prefix. A step that dropped nothing has a
transcript front nobody has touched — and a step can be over its budget having dropped nothing at
all, if everything left on the path is pinned, so the question is the drops and not the number.

**The cut lands on the last transcript block that came from a node**, because the record names
the position by node id. A synthesized result for a call nobody answered is a block with no node
behind it, so the cut goes in front of it and the record can still say exactly where.

The system region is the fallback, so there is no breakpoint only when there is nothing to fall
back on: a run with no system prompt, on a step where the cut falls back at all — the block in
front, or something dropped. The record then carries no `cacheBreakpoint`.

**The breakpoint is derived from the layout rather than fixed at a position.** A rule like
"after the system prompt" never invalidates and never saves much either; a rule like "after the
transcript" is wrong the moment a host moves the slot block. Defining it as "where volatility
starts" gives the right answer under both settings, and gives a host that reorders the payload a
truthful account of what it just paid for.

**It is recorded in the recipe, because a different breakpoint is a different request.**
Writing `cache_control` is the renderer's job and this policy does not do it, but the renderer
cannot work out what is stable — only the policy that laid out the payload knows that, so the
policy names the position and the renderer marks it. The record names a region and, in the
transcript, a node — never a block number, because how many blocks a payload has is the private
business of whichever policy laid it out.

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

**The estimate charges the provider's wrapper around each data part.** The wrapper is a tag
naming the part's source, and there is one part per slot member now rather than one per slot, so
leaving it uncounted would undercount by more the more members a slot holds. A slot of many small
members could otherwise clear the search and then fail the hard-limit check below, where there is
no second round to save it. The allowance is a fixed byte count for the tag as the providers write
it today, not a per-provider number — the policy lays out blocks and does not know what a renderer
will wrap them in.

Eviction order, in full:

1. The system prompt and the slot block are never evicted. Slot membership is bounded by each
   slot's declared `budget`, which the framework enforces before assembly runs — the trim
   happens in `resolveTurnSlots`, so a member that will not be shown costs no resolver call
   either. What that trim left out is a `slot-budget-evicted` deviation.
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

`event-taxonomy.md` owns the `deviations[]` field. This policy writes these kinds:

| Kind                             | Payload                                      |
| -------------------------------- | -------------------------------------------- |
| `evicted`                        | `nodeIds[]`, `estimatedTokens`               |
| `unpaired-tool-call:synthesized` | `toolCallId`, the synthesized result text    |
| `unpaired-tool-call:dropped`     | `toolCallId`, `nodeIds[]` dropped with it    |
| `slot-member-drifted`            | `slot`, `key?`, `pinnedHash`, `observedHash` |
| `slot-budget-evicted`            | `slot`, `evictedCount`, `maxMembers`         |

The strings now live in the taxonomy's `deviations[]` vocabulary, which also settles what a
reader does with a kind it does not know: keep it, never drop it.

## Clock and entropy

**`assembledAt` is the only clock, and the policy reads it in one place.** That place is the
date line, which `includeDate` turns off by default. With the flag off, nothing in the
payload depends on time.

**`rngSeed` is unused.** The policy makes no sampled choice, so the field may be absent from
`context.assembled` records this policy produced.

## The recipe it writes

| Field                      | What the default fills in                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `assemblyPolicyId`         | `whorl/default`                                                                                                                                              |
| `assemblyPolicyVersion`    | `3`                                                                                                                                                          |
| `systemPrompt`             | The text and its hash, on the first step of a run, on change, and every `restatementSteps.systemPrompt` steps; a `{hash, seq}` pointer in between            |
| `systemPromptVersion`      | The host's declared version, or absent when none                                                                                                             |
| `tools`                    | The offered tools — name, description, input schema — restated the same way under `restatementSteps.tools`; absent when the run offers none                  |
| `toolSchemaVersions`       | `name@schemaVersion` per offered tool, on every record                                                                                                       |
| `rendererVersion`          | The renderer for the target provider                                                                                                                         |
| `budgetEstimatorVersion`   | `whorl/chars-4@1`                                                                                                                                            |
| `reducerVersion`           | The framework's, since no custom reducer is declared                                                                                                         |
| `resolverVersions[]`       | One per resolver a rendered slot member used                                                                                                                 |
| `memberRendererVersions[]` | `id@version` per member renderer that actually wrote text this step. Empty when none did, including when a slot declares one but holds nothing it hands over |
| `includeDate`              | The host's setting, default `false`                                                                                                                          |
| `includeInterrupted`       | The host's setting, default `false`                                                                                                                          |
| `placementPolicy`          | `substitute`                                                                                                                                                 |
| `slotBlockPosition`        | The host's setting, default `after`                                                                                                                          |
| `slotOrderingVersions`     | One per declared slot, naming which ordering code laid out its members, whether or not it rendered anything                                                  |
| `restatementSteps`         | `{ systemPrompt: 20, tools: 20, slots: 20 }`, unless the host set its own cadences                                                                           |
| `cacheBreakpoint`          | The region the stable prefix ends in, plus a node id when that region is the transcript. Absent when the policy found no stable front to name                |
| `contextIntegrity`         | `reconstructible`, unless a slot member drifted or a renderer that ran declared otherwise                                                                    |
| `rngSeed`                  | Absent                                                                                                                                                       |

**`contextIntegrity` drops to `snapshot-only` for two reasons, and both are about the same
thing: the bytes sent this step can no longer be built again from what was pinned.** A slot
member drifted, so resolving the ref again gives different text. Or a member renderer that ran
declared `reconstructible: false`, so it said up front that running it again may not give the
same text. The record still says what went out either way; what is gone is the ability to
reproduce it. A resolver has no way to say this about itself — see the member renderer section
above.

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

**Whether a vendored tokenizer ships at all.** Not as the default — that part is settled.
`whorl/chars-4` stays the default permanently, because a vendored tokenizer adds a dependency
and a cache to `packages/run`, which has neither, and a default a host cannot get for free is
not a default. What is open is whether an accurate estimator ships beside it as an opt-in, which
a host that cares about the headroom number would want.

**Whether `includeDate` belongs here or in the system prompt.** A host that templates its own
prompt has a better place to put a date than a framework flag.

**What a member renderer's own format does with a secret.** The tombstone wins over the
renderer, which is right for the secret and ugly for the format: a renderer emitting table rows
gets a bare `[secret removed: …]` line in the middle of its table. Safe, and broken-looking. The
answer if it ever matters is a second hook the renderer may declare — hand it the tombstone text
and let it wrap that in its own format — and the trigger is the first host whose renderer breaks
on one. Adding the hook now would be more surface than anyone has asked for.
