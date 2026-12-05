# The default assembly policy

The framework ships one assembly policy, `whorl/default`, so a host that writes no code
still works. This page says what it does, rule by rule.

The short version: the payload has three regions, the system prompt, then the transcript,
then one block holding the current slot content. A slot may ask for a block in front. Slot content goes out wrapped in tags
that mark it as data, and a notice at the end of the system prompt says what the tags
mean. An agent with skills gets their catalog after the system prompt. When the budget is tight, the policy drops whole nodes,
oldest first, never the newest user message, never the system prompt, and never a tool
result the tool asked to keep. Every drop is recorded so a rebuild replays it instead of
re-deciding it. A tool call whose result
never arrived gets a synthesized error result when it was fully asked, and gets dropped
when its arguments never finished streaming. The policy reads the clock in exactly one
place, an optional date line that is off by default, and uses no randomness at all.

The current version is `8`, and the policy's id and version land on every context record.
Every rule below is covered by that version, so changing any rule bumps it, including a
change to a case nobody hits.

The default size estimator divides a part's UTF-8 byte count by four and rounds up. It is deliberately crude: it
needs no dependency and no cache, and because evictions are recorded, nobody ever has to
run it again to rebuild a payload. A host that wants accuracy plugs in its own estimator.

This page assumes [`context-assembly.md`](./context-assembly.md), which explains the
machinery the policy runs inside.

## Identity

`assemblyPolicyId: whorl/default`, `assemblyPolicyVersion: 8`, both on every
`context.assembled`. The id names which policy ran. The version names how it behaved.
Version `3` covered five byte-changing changes, shipped together: the slot block can sit
on either side of the transcript, each slot member gets its own part, a slot may bring
its own member renderer, one cache breakpoint is marked, and the budget estimate charges
the provider's wrapper around each data part. Version `4` marks the end of the slot block
and the end of the transcript when the slot block sits in front. Version `3` marked only
the system prompt there. Version `5` wraps slot members in tags and adds the notice that
explains them ([`slot-content-trust.md`](./slot-content-trust.md)). Version `6` keeps
the newest results of a tool that declares `keepNewestResults`, through trimming and
through compaction. Version `7` adds skills: the catalog in the system region, one notice
sentence on the `<skill>` tag, and escaping of that tag everywhere a skill load did not
write it ([`skills.md`](./skills.md)).

## Two passes

The policy decides first and the renderer turns the result into bytes second, per
[`context-record.md`](./context-record.md). The policy has two methods, and the renderer
is a separate object:

```
policy.decide(input, config)              -> { blocks, deviations }
policy.replay(input, config, deviations)  -> blocks
renderer.render({ model, blocks, sampling, tools, toolChoice }) -> provider payload
```

`decide` walks the path, runs the estimator, and works out what to leave out. The
renderer makes no choices. A rebuild reads `deviations[]` off the recorded event and
calls `replay`, which repeats the recorded choices without running the estimator. Then it
calls the same renderer.

## Declared configuration

Everything the host can set, and what it defaults to:

| Field                        | Default              | Notes                                                                                                                                                                                      |
| ---------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `systemPrompt`               | none                 | Text plus a version string, and both are recorded. A step's settings may replace it for that step                                                                                          |
| `tools`                      | none                 | The declarations the request offers, in the host's order                                                                                                                                   |
| `maxSteps`                   | `20`                 | How many steps one turn may take before the loop gives up                                                                                                                                  |
| `restatementSteps`           | `20` per field       | One cadence per restated field (`systemPrompt`, `tools`, `slots`). A run shorter than its cadence never restates, so at the default `maxSteps` this only matters when `maxSteps` is raised |
| `budgetLimit`                | required, no default | In the estimator's own units                                                                                                                                                               |
| `headroom`                   | `0.05`               | Fraction of `budgetLimit` the eviction search holds back                                                                                                                                   |
| `estimator`                  | `whorl/chars-4`      | Byte length divided by four, version `1`                                                                                                                                                   |
| `includeDate`                | `false`              | When true, renders `assembledAt` as a date line                                                                                                                                            |
| `includeInterrupted`         | `false`              | Whether `interrupted` nodes reach the provider                                                                                                                                             |
| `placementPolicy`            | `substitute`         | Recorded on each step. The policy does not read it and always substitutes a summary for the range it replaces                                                                              |
| `dataNotice`                 | `true`               | Whether the system region ends with the notice on how to read slot content and tool results. Recorded only when `false`                                                                    |
| `slotBlockPosition`          | `after`              | Whether the slot block renders after the transcript or in front of it. A slot's own `position` overrides it for that slot                                                                  |
| `skills`                     | none                 | The skill catalog, one name and description per skill. `defineAgent` fills it in from the agent's skills                                                                                   |
| `defaultSuspensionTimeoutMs` | none                 | How long a suspended tool call may wait when its declaration does not say. Without it, Whorl's own fallback of one hour applies                                                            |

`budgetLimit` has no default on purpose: a number that pretends to know the model's
window is worse than a startup error, because guessing a window is how truncation bugs
start. The field is named after its role and never after tokens, because an estimator
that counts messages budgets in messages, and a token-shaped name would read as
inapplicable.

## The order of the payload

Three regions: the system prompt, the transcript, and the slot block.

**The slot block is one `user`-role block, and it is not part of the system prompt.**
Slot content is state a user or a resolver can write: a file's contents, a setting, a
ticket. Text in the system prompt reads as instructions, so anything written into a slot
could tell the model what to do. Instead, each member renders as a `data` part whose text
the policy wraps in a tag naming its source: `<untrusted_data>` for an external slot and
`<context>` for a slot the host vouches for. The renderer sends that text as it stands, so
the record and the dev tools show exactly what the model reads. Version `1` of this policy
rendered slot text straight into the system prompt, and this is the change behind the
bump to `2`.

**`slotBlockPosition` decides which side of the transcript the block goes on, and
defaults to `after`.** The default is `after` because slot content changes between steps
and a provider caches the unchanged front of the payload, so the volatile region goes
last, where a change invalidates nothing before it. Trailing placement also puts current
state where the model reads it freshest, right before it responds. The setting exists
because a host with a very long transcript may want state nearer the instructions, and
deciding what reaches the model is the host's call at every rung of the ladder. Choosing
`before` caches as well as `after` while the slots hold still. It costs more on a step
where they change, as the next section explains. That is a trade a host is allowed to
make, and the record says which one it made. An agent sets it with `slotBlockPosition` in
`defineAgent`.

**A slot's own `position` overrides the agent's setting for that slot.** The slots in
front then form one block and the slots after form another, in declaration order on each
side. Slots that hold still cache best in front, and slots that change cost least after.
The record
names a slot's position only when it differs from `slotBlockPosition`. Version `8` added
this rule. An agent that sets no position gets the same bytes as under `7`.

**One `data` part per member, never one per slot.** A member with a key renders with that
key as the part's source, and a member without one falls back to the slot's name. Joining
a slot's members into one wrapper works for a slot holding one value and fails for a slot
holding many: an open-files slot becomes a wall of concatenated text with nothing marking
where one file ends.

**A slot declaration may carry its own member renderer.** The framework's part-per-member
is a default, never a ceiling: an agent author who wants a member rendered as a table
row, a diff, or a numbered listing writes one. It runs under the resolver discipline,
pure, declared, versioned, and named on the record, because a payload nobody can
re-render is a payload nobody can rebuild. One that cannot promise this sets
`reconstructible: false`, and every step it renders is marked `snapshot-only`.

The renderer gets the member's key and its content, and nothing else: no pin, no drift
flag, no clock, no view of the other members. So the same member always comes out the
same way, and a renderer cannot put anything in the payload the record does not account
for. It answers synchronously, because assembly does. Host code that wants to read a file
or call a service is a resolver, which runs earlier and on its own. Two kinds of member
never reach it. A `secret` part renders the fixed marker it would render with no renderer
declared, because handing a secret to host code this policy cannot see inside is a way
for it to leave. An unresolved `ref` fails the same loud way either way, because a
renderer handed a pointer would most likely ship a placeholder where the error used to
be.

**The system region ends with a notice that explains the tags.** A host whose prompt
already explains them sets `dataNotice: false`.
[`slot-content-trust.md`](./slot-content-trust.md) gives the wording and the reasons.

**The skill catalog follows the system prompt.** The system region reads, in order: the
prompt, the catalog when the agent declares skills, the date line when it is on, and the
notice. The catalog depends only on the declared skills, so it reads the same on every
step and stays in the cached front of the request. A `load_skill` result is the one tool
result whose `<skill>` tag goes out as written. The policy escapes that tag in every other
tool result and in every slot member, so fetched text cannot pose as a skill.
[`skills.md`](./skills.md) explains the design.

## Provider caching

The policy marks the end of the part of the request that the next step should send
unchanged, so a provider can cache it. Where the mark goes depends on where the slot
block sits and on whether anything was trimmed.
[`provider-caching.md`](./provider-caching.md) covers the rules and the reasons.

## What reaches the provider

- **The transcript is the path from the root to the head, oldest first** (`pathTo` in
  `packages/conversation/src/fold.ts`). Abandoned branches never enter it.
- **A node marked `interrupted` is excluded** unless `includeInterrupted` is set. The
  exclusion is not a deviation: a reader has the flag on the node and the policy version,
  so replaying the decision needs nothing else.
- **A `secret` part renders a fixed marker**, `[secret removed: <media type>, <bytes>
bytes]`. The policy sets that wording. `renderedHash` covers it, so changing it needs a
  new policy version.
- **A `ref` part in the transcript fails the step** with `unresolvable-ref`. The policy
  resolves no transcript references.
- **A reasoning block is included when its provider matches the target**, and omitted
  otherwise. The omission is not a deviation, because the node names the provider and the
  request names the provider.

## Budget

The eviction search runs against `budgetLimit * (1 - headroom)`, summing the per-block counts
it measures along the path on every step. Summed counts are approximate
([`context-assembly.md`](./context-assembly.md#measuring-size)), so the search needs slack under the
real limit. The policy writes each data part's tag itself, so the estimate counts every
byte of it.

Eviction order, in full:

1. The system prompt and the slot block are never evicted. Slot membership is bounded by
   each slot's declared `budget`, which the framework enforces before assembly runs (the
   trim happens in `resolveTurnSlots`, so a member that will not be shown costs no
   resolver call either). What the trim left out is a `slot-budget-evicted` deviation.
2. The newest user message is never evicted.
3. A tool result its tool asked to keep is never evicted. A tool declaration's
   `keepNewestResults` names how many of its newest successful results to keep. The
   policy keeps each one with the assistant node that made the call and every other
   result that node's calls got. A failed result takes no place.
4. Otherwise oldest first.
5. A tool call and its result leave together. So does an assistant node and any tool node
   under it.

A compaction that summarizes a stretch holding a kept result keeps the result too. The
result renders right after the summary, with the call that asked for it. The kept nodes
depend on the tool declarations, which the record does not hold, so the policy writes
them in a `kept-through-compaction` deviation and a rebuild keeps exactly those. Trimming
needs no such record, because the evictions themselves are recorded.

We keep results by count per tool. A notes app's `open_note` keeps its newest note with a
count of 1, and an older note becomes an ordinary turn again. A count keeps the kept text
bounded, so it cannot crowd the conversation out of the budget.

Then the assembled payload is measured once against the hard limit. If it still exceeds,
the step fails. There is no second eviction round, because a loop between measuring and
deciding would put a decision back inside the render pass. A single unevictable node over
the limit fails the step too: the newest user message can be larger than the window on
its own, and truncating it would send the model something the transcript does not
contain. Whole nodes are dropped, never parts of them, because a reader diffing the
payload against the tree can see a missing node, and half a message looks like
corruption.

## Unpaired tool calls

The policy synthesizes an error result when the call's arguments parsed, and drops the
call when they did not. A call whose arguments parsed was fully asked, and if no answer came, the
world answered badly, so the model should see that. A call whose arguments never finished
streaming was never fully asked, so there is nothing honest to report. Both resolutions
are recorded, so a rebuild replays either one. The two are decided before eviction, never
after, because the eviction search has to measure what will actually go out, and a
synthesized result is not free. Eviction cannot create a new unpaired call, because rule
5 above keeps a call and its result in one group.

## Deviation kinds

[`context-record.md`](./context-record.md) owns the `deviations[]` field. This policy
writes `evicted`, `unpaired-tool-call:synthesized`, `unpaired-tool-call:dropped`,
`slot-member-drifted`, `slot-budget-evicted`, and `kept-through-compaction`, with the payloads listed there. The
policy's `replay` throws `unknown-deviation` on a kind it does not know. It never
decides again in place of a recorded choice.

## Clock and randomness

`assembledAt` is the only clock, read in one place: the date line, which `includeDate`
turns off by default. With the flag off, nothing in the payload depends on time.
`rngSeed` is unused, because the policy makes no sampled choice, so the field may be
absent from records this policy produced.

## The record it writes

| Field                                       | What the default fills in                                                                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `assemblyPolicyId`, `assemblyPolicyVersion` | `whorl/default`, `8`                                                                                                                         |
| `systemPrompt`                              | The text and its hash, on a run's first step, on change, and every `restatementSteps.systemPrompt` steps; a `{hash, seq}` pointer in between |
| `systemPromptVersion`                       | The host's declared version, or absent when none                                                                                             |
| `tools`                                     | The offered tools — name, description, input schema — restated the same way; absent when the run offers none                                 |
| `toolSchemaVersions`                        | `name@schemaVersion` per offered tool, on every record                                                                                       |
| `skills`                                    | The skill catalog, restated on the `systemPrompt` cadence; absent when the agent declares no skills                                          |
| `rendererVersion`                           | The renderer for the target provider                                                                                                         |
| `budgetEstimatorVersion`                    | `whorl/chars-4@1`                                                                                                                            |
| `reducerVersion`                            | The framework's, since no custom reducer is declared                                                                                         |
| `resolverVersions[]`                        | One per resolver a rendered slot member used                                                                                                 |
| `memberRendererVersions[]`                  | `id@version` per member renderer that actually wrote text this step; empty when none did                                                     |
| `includeDate`, `includeInterrupted`         | The host's settings, default `false`                                                                                                         |
| `placementPolicy`                           | `substitute`                                                                                                                                 |
| `slotBlockPosition`                         | The host's setting, default `after`. A slot on the other side says so with `position` on its `slots` entry                                   |
| `slotOrderingVersions`                      | One per declared slot, naming which ordering code laid out its members                                                                       |
| `restatementSteps`                          | `{ systemPrompt: 20, tools: 20, slots: 20 }`, unless the host set its own                                                                    |
| `cacheBreakpoint`                           | The region the last marker sits in (`system`, `slots` or `transcript`), plus a node id for the transcript; absent when nothing was marked    |
| `contextIntegrity`                          | `reconstructible`, unless a slot member drifted or a renderer that ran declared otherwise                                                    |
| `rngSeed`                                   | Absent                                                                                                                                       |

`contextIntegrity` drops to `snapshot-only` for two reasons, and both mean the same
thing: the bytes sent this step can no longer be built again from what was pinned. Either
a slot member drifted, so resolving the reference again gives different text, or a member
renderer that ran had declared `reconstructible: false`. The record still says what went
out. What is gone is the ability to reproduce it.

`systemPrompt` records the configured text, never the rendered region. With `includeDate`
on, the rendered region is the text plus a date line, and the line is not recorded beside
it, because it is derived from two things that are: `assembledAt` and `includeDate`.

`budgetLimit` and `headroom` stay off the record, because they change which nodes get
evicted and never how a kept node renders, and the evictions themselves are already in
`deviations[]`.

## What it does not do

No compaction, no retrieval, no reordering, and no deduplication. A host wanting any of
them declares a slot, writes a proposal hook, or writes its own policy. Compaction stays
out for a second reason: a summary is produced by a sub-run, and a policy that started
one would make assembly impure.

## Open issues

- Headroom at 5% ([#27](https://github.com/rrharvey/whorl/issues/27))
- Accurate estimator as an opt-in ([#28](https://github.com/rrharvey/whorl/issues/28))
- Where `includeDate` belongs ([#29](https://github.com/rrharvey/whorl/issues/29))
- Secret marker in member renderers ([#30](https://github.com/rrharvey/whorl/issues/30))
