# The default assembly policy

<!-- covers: packages/run/src/default.ts packages/run/src/evict.ts packages/run/src/compaction.ts packages/run/src/slot-assembly.ts -->

Whorl ships one [assembly policy](./glossary.md#assembly-policy), `whorl/default`, so an agent works without any assembly
code of its own. An assembly policy decides what goes into each request to the model and
in what order. This page lists what the default policy does, rule by rule. Read
[`context-assembly.md`](./context-assembly.md) first. It explains the [steps](./glossary.md#step) the policy
runs inside.

The request has three regions: the system region, the transcript, and the [slot](./glossary.md#slot) block.
The system region holds the system prompt, then the [skill](./glossary.md#skill) catalog when the agent has
skills, then an optional date line, then a notice on how to read tagged content. The
transcript is the messages on the current branch, oldest first. The slot block holds the
current slot content, one tagged part per member, after the transcript unless the agent
asks for it in front.

When the request is too big, the policy drops whole old messages, oldest first. It never
drops the system region, the slot block, the newest user message, or a tool result the
tool asked to keep. It records every drop, so a rebuild repeats it without measuring
again. A tool call whose result never arrived gets an error result when its arguments
were complete, and is dropped when they were not.

The policy reads the clock in one place, the optional date line, which is off by default.
It uses no randomness.

The current version is `8`. The policy's id and version go on every `context.assembled`
record, and any change to any rule below bumps the version.

## Configuration

Every field the [host](./glossary.md#host) can set, with its default, is in
[`AssemblyConfig`](./reference/api/@rrharvey/whorl-run.md#assemblyconfig). An agent sets
most of them through `defineAgent`. The ones that shape the request most:

| Field                        | Default        | What it does                                                  |
| ---------------------------- | -------------- | ------------------------------------------------------------- |
| `budgetLimit`                | none, required | The size limit, in the estimator's units                      |
| `headroom`                   | `0.05`         | Share of the limit the drop search keeps free                 |
| `maxSteps`                   | `20`           | Steps one turn may take                                       |
| `slotBlockPosition`          | `after`        | Slot block after or in front of the transcript                |
| `includeDate`                | `false`        | Adds a date line from `assembledAt`                           |
| `includeInterrupted`         | `false`        | Sends messages the user stopped part way                      |
| `dataNotice`                 | `true`         | Ends the system region with the tag notice                    |
| `restatementSteps`           | `20` per field | How often the record repeats the prompt and tools             |
| `defaultSuspensionTimeoutMs` | none           | How long a paused tool call waits, when the tool does not say |

`budgetLimit` has no default because a guessed model window causes quiet truncation. A
missing value fails at startup instead.

## The slot block

- **It is one user-role block, separate from the system prompt.** Slot content can come
  from users and outside sources, and text in the system prompt reads as instructions.
- **Each member is its own part**, wrapped in a tag that names its source:
  `<untrusted_data>` for an external slot and `<context>` for a slot the host vouches
  for. [`slot-content-trust.md`](./slot-content-trust.md) covers the tags and the notice.
- **It goes after the transcript by default.** Slot content changes between steps, and
  the provider caches the unchanged front of the request, so the changing part goes last.
  Set `slotBlockPosition: 'before'` to put state nearer the instructions.
- **A slot's own `position` overrides the agent's setting for that slot.** Slots in front
  form one [block](./glossary.md#block) and slots after form another, in declaration order. Slots that hold
  still cache best in front.
- **A slot may declare a member renderer**, host code that renders each member its own
  way, such as a table row. It gets only the member's key and content, and must answer
  synchronously. A `secret` part and an unresolved `ref` never reach it.

## What reaches the provider

- **The transcript is the [path](./glossary.md#path) from the first message to the current one.** Abandoned
  branches never enter it.
- **A message marked `interrupted` is left out** unless `includeInterrupted` is set.
- **A `secret` part renders a fixed marker**, `[secret removed: <media type>, <bytes>
bytes]`.
- **A `ref` part in the transcript fails the step** with `unresolvable-ref`. The policy
  resolves no references in the transcript.
- **A reasoning block is sent only to the provider that produced it.**
- **The skill catalog comes right after the system prompt.** It reads the same on every
  step, so it stays in the provider's cache. The policy escapes the `<skill>` tag
  everywhere except a `load_skill` result, so fetched text cannot pose as a skill
  ([`skills.md`](./skills.md)).

Leaving out an interrupted message, the secret marker and the reasoning rule are fixed
rules that always fire the same way, so the policy records no [deviation](./glossary.md#deviation) for them.

## Fitting the budget

The policy measures every block on every step and adds up the sizes. It drops messages
until the total fits under `budgetLimit` minus the headroom. The headroom covers the
[estimator](./glossary.md#estimator)'s error.

What it never drops:

1. The system region and the slot block. A slot's `budget` limits how many members it
   shows, and Whorl trims that before the policy runs, recording a
   `slot-budget-evicted` deviation.
2. The newest user message.
3. A tool result its tool asked to keep. `keepNewestResults` on a tool declaration names
   how many of its newest successful results to keep, together with the assistant
   message that made the call.

Everything else goes oldest first. A tool call and its result leave together, and so do
an assistant message and every tool result under it. Whole messages go, never parts of
them, because a missing message is visible to a reader and half a message looks like
damage.

After rendering, the loop measures the finished request once. If it is still over
`budgetLimit`, the step fails with `over-hard-limit`. There is no second round of drops.
A single message that is too big on its own, such as a huge user message, also fails the
step, because cutting it would send text the [conversation](./glossary.md#conversation) does not contain.

When a summary replaces a range of old messages, the summary goes where the range was.
A kept tool result inside that range stays, right after the summary, and the policy
records which ones in a `kept-through-compaction` deviation.

## Tool calls with no result

Providers reject a tool call with no result. A client-side tool still waiting, a wait
that expired, or a response cut off mid-call can each leave one. The policy repairs them
before measuring:

- **The arguments parse.** The policy adds the error result
  `[no result: this call was never answered]` and records
  `unpaired-tool-call:synthesized`. The call was fully asked, so the model should learn it
  got no answer.
- **The arguments do not parse.** The call never finished arriving, so the policy drops
  it and records `unpaired-tool-call:dropped`. It drops the whole message only if the
  message has no text and every call in it was dropped.

## Caching

The policy marks where the stable front of the request ends, so the provider can cache
it. [`provider-caching.md`](./provider-caching.md) has the rules.

## Deviations it writes

`evicted`, `unpaired-tool-call:synthesized`, `unpaired-tool-call:dropped`,
`slot-member-drifted`, `slot-budget-evicted` and `kept-through-compaction`.
[`context-record.md`](./context-record.md#deviations) lists what each carries. The
policy's `replay` throws `unknown-deviation` on a kind it does not know, and never decides
again in its place.

## What it does not do

No retrieval, reordering, deduplication or summarizing. A host that wants them writes a
slot, a proposal [hook](./glossary.md#hook) or its own policy. Summaries run as child runs, started by a hook's
`compact` call, because a policy that started a [run](./glossary.md#run) would stop being a pure function of
its input.

## Open issues

- Headroom at 5% ([#27](https://github.com/rrharvey/whorl/issues/27))
- Accurate estimator as an opt-in ([#28](https://github.com/rrharvey/whorl/issues/28))
- Where `includeDate` belongs ([#29](https://github.com/rrharvey/whorl/issues/29))
- Secret marker in member [renderers](./glossary.md#renderer) ([#30](https://github.com/rrharvey/whorl/issues/30))
