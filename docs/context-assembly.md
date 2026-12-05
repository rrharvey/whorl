# Context assembly

Read this page if you write a hook, a resolver or your own assembly policy. A turn is one
user message and the agent's reply to it. Each step of a turn makes one call to the
model. Before that call, the assembly policy builds the request from the messages on the
current branch and from the slots. A slot is a named piece of host state that the model
sees beside the messages, such as a user's settings.

Whorl asks every policy to follow one rule. The request must come only from things the
log recorded, built by code whose version the log also records. The log is the database
where Whorl records every event. When a policy keeps the rule, the development tools can
rebuild a past request byte for byte and check it against the hash Whorl recorded
([`context-record.md`](./context-record.md)). Whorl does not enforce the rule.

Work that must read the network or the clock runs in a proposal hook, a function that
runs before assembly on every step. A hook changes the request only through recorded
writes: slot operations, appended messages, and summaries of old messages. A resolver
turns a slot's stored reference into text. On every step, Whorl runs each resolver again
and checks its output against the hash it recorded when the reference was written.

Whorl ships a default policy ([`default-assembly-policy.md`](./default-assembly-policy.md)). This page also covers size limits, tool calls with no result, and requests that cannot be rebuilt.

## The assembly policy

An assembly policy is an object with an `id`, a numeric `version`, and two functions.
Pass your own as `policy` to `runTurn`. Without one, the loop uses `DEFAULT_POLICY`.

- `decide` chooses what goes into the request. It records every choice that the messages
  alone do not explain in `deviations[]`.
- `replay` builds the same request from the recorded deviations, without deciding again.
  A rebuild uses it.

A policy reads its input and its configuration, and nothing else. The input holds the
path (the messages from the start of the conversation to the current one), the slots,
any summaries in force, the step index, the model and its sampling settings. The only
clock a policy reads is `assembledAt`, a time the loop takes once per step and records.
Bump `version` whenever a policy's behavior changes. Whorl records the policy's id and
version, and the configuration fields it used, on each step's `context.assembled`
event.

A step's settings may name a system prompt for that step alone
([`how-a-turn-runs.md`](./how-a-turn-runs.md)). The loop passes that prompt to the policy
as `config.systemPrompt`. A policy never reads step settings itself. A custom policy
therefore handles a per-step prompt with no change.

`slotBlockPosition` in the configuration puts the slots before or after the messages.
The default is `after`. A slot's own declaration may override it.

### What a rebuild can check

The development tools rebuild a step and compare the result with the recorded
`renderedHash`. A rebuild works only for a step that the default policy assembled, at the
version this build of Whorl carries. For any other step, the rebuild reports
`unavailable` and says which policy wrote it. It never guesses with code that has
changed.

## Proposal hooks

Hooks run before assembly on every step, including the first step after a client-side
tool answers and the run resumes. A run is Whorl's work on one turn. A hook may read the
network, the clock, a search index, or anything else it needs. It never sees the request
itself. It changes the request only through three calls on its context:

- `propose` writes one slot operation. Whorl checks and records it the same way as any
  other slot write.
- `appendMessage` adds a message after the current one.
- `compact` asks for a range of old messages to be summarized. Whorl runs the summary as
  a child run and records `context.compacted` when it succeeds.

Retrieval shows why this works. Retrieval means fetching documents from a search index
that changes over time and adding them to the prompt. The hook queries the index and
writes what came back as slot operations. The log then records what the hook found,
either as text or as a pinned reference.

**When a hook throws.** By default, the step fails, and the user gets no reply. A hook
may set `bestEffort: true`. If a best-effort hook throws, Whorl skips it and records a
`proposal-hook-skipped` deviation.

**Where hooks are passed in.** A run takes its hooks in `hooks` and the slots they write
in `slots`. `runTurn`, `resumeTurn`, `createHttpHost` and `whorl-dev` all take both. An
agent definition holds them beside its tools, and `agentRunOptions` and `createAgent`
fill both fields from it ([`configuring-an-agent.md`](./configuring-an-agent.md)). A
replay through `replayCase` takes no hooks, because it reads its slot members from the
recorded case.

**What a hook is told.** One set of hooks serves every turn a host runs, for every tenant.
A tenant is one of the host's customers, kept apart from the others. The loop therefore
passes each hook a `ProposalHookContext` that says whose turn it is:

| Field         | What it holds                                                          |
| ------------- | ---------------------------------------------------------------------- |
| `scope`       | `{tenantId, conversationId}`: the tenant and conversation of the run   |
| `runId`       | The run the step belongs to. A resumed run keeps its first id          |
| `stepIndex`   | The step the hook runs before, counting from 0                         |
| `assembledAt` | The clock value the step uses, which a hook reads instead of the clock |
| `path`        | The conversation from its first message to the current one             |

A hook that loads a user's settings into a slot reads `context.scope` to learn whose
settings to load.

## Slot members and pins

A slot holds one or more members, the items it shows the model. A member is one of two
kinds:

- A `value` member holds its text. The log records it in full, except content tagged
  `secret`.
- A `ref` member holds a reference and a version id. A resolver turns the pair into text.

When a hook, a tool or the model writes a `ref` member, Whorl runs the resolver once and
records the hash of its output beside the reference. This is the pin. The log holds the
hash, never the text.

A slot changes only when something writes to it. A coding agent shows why this matters.
Its open-files slot lists files that its own tools edit all the time. Two patterns keep
the slot current:

- **A tool that edits a file** returns its result together with a slot operation that
  names the new version. The tool puts that operation in `slots` on its result, and the
  run writes it with `model` as its initiator.
- **A change from outside**, such as a file watcher noticing an edit, writes a slot
  operation with `system` as its initiator.

## Resolvers

A resolver is host code with a `version` and one function, `resolve(ref, versionId)`.
For example, a resolver might turn a ticket id into the ticket's text. Whorl cannot write
resolvers for hosts, because only the host knows how to read its own data. Whorl does own
the reducer, the code that applies each slot operation to the running state. There is
one reducer, and no host can replace it.

A resolver should return the same text every time for the same reference and version.
Bump its version whenever its output changes. Whorl does not enforce either rule. It
checks the result instead.

**Whorl checks every member on every step.** Whorl keeps no cache of resolver output.
Before each step, it runs the resolver for every `ref` member again and compares the hash
with the pin. When the two differ, the step goes on with the fresh text. Whorl records a
`slot-member-drifted` deviation and marks the step `snapshot-only`, as the last section
describes.

**Some sources have no stable versions.** A file edited in place is one. A host has two
fixes:

- The host copies each version into its own store when it writes the pin, and the
  resolver reads that copy. A hook has no way to write to the conversation's blob store,
  the place Whorl keeps large content, so the copy lives in the host's store.
- The hook renders the content itself and writes a `value` member.

**Member renderers.** A slot declaration may set `memberRenderer`, host code that shows
each member in its own format, such as a table row. A renderer runs while the request is
built, so it must be synchronous. A renderer that cannot promise the same text twice sets
`reconstructible: false`. Every step it renders is then marked `snapshot-only`.

## Measuring size

Assembly must decide what to cut before the request goes out. The provider's token count
arrives only after the request is sent, which is too late. So the policy measures with an
estimator, an object with a `version` and a `measure(bytes)` function. The estimator
receives a byte count, never the text. The default, `whorl/chars-4@1`, divides the byte
count by four. Whorl records the estimator's version as `budgetEstimatorVersion`.

The default policy measures each part of every message on every step and adds up the
sizes. The sum chooses what to cut. Each cut message is recorded as an `evicted`
deviation, and a rebuild repeats the cut from that record. After rendering, the loop
measures the finished request once against `budgetLimit`. If it is still too big, the
step fails with `over-hard-limit`.

A slot's `maxMembers` trims members before the policy runs, and Whorl records a
`slot-budget-evicted` deviation. A rebuild does not replay that trim. It trims again, so
an exact rebuild needs `maxMembers` to be what it was.

## Rendering the request

**Slot content is rendered fresh on every step and never written into the transcript.**
Assembly can then drop a member, or show it in a new format, with no data migration.

**Removal markers.** A slot declaration has an `onRemoved` field, but assembly does not
read it. When a member is removed, the model may still see history that mentions it.
Assembly renders no marker where the member was
([#61](https://github.com/rrharvey/whorl/issues/61)).

### Tool calls with no result

The conversation store can hold a tool call with no result. Three normal events leave
one: a client-side tool still waiting for its answer, a wait that expired, and a response
cut off while the model was still writing. Providers reject a tool call with no result.
The default policy therefore repairs each one before rendering, by one fixed rule:

- **The arguments parse.** The policy adds an error result with the text
  `[no result: this call was never answered]` and records an
  `unpaired-tool-call:synthesized` deviation. The model asked, and the world answered
  badly, so the model should see that.
- **The arguments do not parse.** The call never finished arriving. The policy removes
  it and records an `unpaired-tool-call:dropped` deviation. It removes the whole message
  only if the message has no text and every call in it was dropped.

A rebuild repeats both from the recorded deviations. Changing the rule or the wording
needs a new policy version.

### Summaries

When a summary replaces old messages, the default policy puts the summary where the range
was and leaves the old messages out of the request. The configuration has a
`placementPolicy` field, whose default is `substitute`, and Whorl records it on each
step. The default policy does not read it and always substitutes.

## Keeping secrets out of the model

Keep credentials out of the model's context. A tool should read its credentials from host
configuration when it runs. The model should never produce them or pass them in tool
arguments. Whatever the model sees ends up in permanent events, in provider logs and in
rebuilt requests.

Some secrets still reach the conversation. A user may paste a key into the chat, or a
tool may fetch a file that holds one. Tag such content `secret`
([`content-parts.md`](./content-parts.md)). Whorl drops the tagged value before it writes
the event. It keeps only the value's size, media type, tags and a keyed hash.

## When a request cannot be rebuilt

Each step's context record carries `contextIntegrity`. It has two values:

- `reconstructible`: a rebuild can produce the step's request again.
- `snapshot-only`: the record still says what went out, through `renderedHash`, but
  nothing can produce those bytes again.

The default policy marks a step `snapshot-only` in two cases:

- a `ref` member's resolver returned text whose hash differs from the pin
- a member renderer with `reconstructible: false` rendered part of the step

A custom policy sets the field itself.

### Replaying a run after the code changed

A host may change a policy, renderer or resolver after a run was recorded. Whorl offers
two kinds of replay, and they answer opposite questions:

- **The development tools' rebuild** answers "what did this run actually send?" It
  refuses a step written by a policy or renderer version other than the one this build
  carries.
- **An eval replay** (`replayRun` or `replayCase`) answers "what would the current code
  send?" It runs the current code as a new run, and records the run it came from as
  `sourceRunId`.

## Open issues

- Resolver verification sampling rate ([#24](https://github.com/rrharvey/whorl/issues/24))
- Removal markers ([#61](https://github.com/rrharvey/whorl/issues/61))
