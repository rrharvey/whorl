# How the prompt is built

<!-- covers: packages/whorl/src/run/policy.ts packages/whorl/src/run/render.ts packages/whorl/src/run/hook.ts packages/whorl/src/run/resolver.ts packages/whorl/src/run/read.ts -->

This is the third page of the reading path in [`start-here.md`](./start-here.md). Read it
to learn what Whorl sends the model on each [step](./glossary.md#step), where each part comes from, and how
Whorl can later prove what it sent. It also matters if you write a [hook](./glossary.md#hook), a [resolver](./glossary.md#resolver) or
your own [assembly policy](./glossary.md#assembly-policy).

A [turn](./glossary.md#turn) is one user message and the agent's reply. Each step of a turn makes one call to
the model. Before that call, Whorl assembles the request from three sources:

- the system prompt the agent declared
- the messages on the [conversation](./glossary.md#conversation)'s current branch
- the [slots](./glossary.md#slot), named pieces of host state the model sees beside the messages, such as a
  user's settings or the files open in an editor

An assembly policy decides what goes in and in what order. Whorl's default policy,
`whorl/default`, covers most agents ([`default-assembly-policy.md`](./default-assembly-policy.md)).
A [renderer](./glossary.md#renderer) then turns the policy's choices into the bytes one provider expects.

Whorl asks every policy to follow one rule: build the request only from what the [log](./glossary.md#log)
recorded, with code whose version the log also records. The log is where Whorl writes
every [event](./glossary.md#event). When a policy keeps the rule, the dev tools can rebuild any past request
byte for byte and check it against the hash Whorl recorded when it was sent.

Work that needs the network or the clock runs before assembly, in a proposal hook. A hook
changes the request only through recorded writes, such as a slot write. A resolver turns
a slot's stored reference into text, and Whorl checks its output against a hash recorded
when the reference was written.

## One step, start to finish

```mermaid
flowchart LR
  hooks[Proposal hooks] -->|slot writes, messages| log[(Log)]
  log --> path[Path and slot state]
  path --> resolvers[Resolvers turn refs into text]
  resolvers --> decide[Policy decide]
  decide -->|blocks + deviations| render[Renderer]
  render --> request[Request to the model]
  decide -.->|context.assembled| log
```

1. Proposal hooks run and write what they found to the log.
2. Whorl reads the [path](./glossary.md#path) and replays the slot writes along it to get each slot's current
   members ([`conversation.md`](./conversation.md#slot-state-is-computed-from-the-log)).
3. Resolvers turn each reference member into text.
4. The policy's `decide` picks the [blocks](./glossary.md#block) to send and records every choice the messages
   alone do not explain, such as a dropped old message, as a [deviation](./glossary.md#deviation).
5. The renderer turns the blocks into the provider's request. After a [guardrail](./glossary.md#guardrail) asked for
   a retry, the loop first adds the guardrail's notes as one user block at the end. The
   policy never sees them
   ([`checking-a-reply.md`](./checking-a-reply.md#asking-the-model-to-try-again)).
6. Whorl writes `context.assembled`, the record of everything that decided the request,
   with a hash of the exact bytes sent. [`context-record.md`](./context-record.md)
   describes it field by field.

## The assembly policy

A policy is an object with an `id`, a numeric `version`, and two functions:

- `decide` chooses what goes into the request and returns the deviations that explain
  its choices.
- `replay` builds the same blocks from recorded deviations, without deciding again. A
  rebuild calls it.

A policy reads its input and its configuration and nothing else. The input holds the
path, the slots, any summaries in force, the step index, and the model and its settings.
The only clock is `assembledAt`, a time the loop takes once per step and records. Bump
`version` whenever the policy's behavior changes. Set your own policy as `policy` on the
agent definition, and every host that runs the agent uses it: `runTurn`, `createHttpHost`,
`whorl-dev` and replays. Without one, the loop uses `DEFAULT_POLICY`. The definition's
`assembly` field passes more settings to the policy, such as the estimator and the
headroom.

[Record 0033](./decisions/0033-assembly-decides-then-renders.md) explains why deciding
and rendering are separate.

## Proposal hooks

A proposal hook is a function that runs before assembly on every step, including the
first step after a paused run resumes. It may read the network, the clock, a search index
or anything else. It never sees the request. It changes it only through three calls on
its context:

- `propose` writes one slot operation, checked and recorded like any other slot write.
- `appendMessage` adds a message after the current one.
- `compact` asks for a range of old messages to be summarized. The summary runs as a
  child run, and Whorl records `context.compacted` when it succeeds.

Retrieval shows the pattern. The hook queries a search index and writes what it found as
slot members. The log then records exactly what the hook found.

If a hook throws, the step fails. A hook with `bestEffort: true` is skipped instead, and
Whorl records a `proposal-hook-skipped` deviation.

One set of hooks serves every turn a [host](./glossary.md#host) runs, so each hook gets a
[`ProposalHookContext`](./reference/api/@rharvey/whorl/run.md#proposalhookcontext) that
says whose turn it is: the [tenant](./glossary.md#tenant) and conversation, the [run](./glossary.md#run), the step index, the clock
value and the path. An agent definition holds its hooks beside its tools
([`configuring-an-agent.md`](./configuring-an-agent.md)).

## Slot members and resolvers

A slot member is one of two kinds:

- A `value` member holds its text, and the log records it.
- A `ref` member holds a reference and a version id. A resolver turns the pair into
  text.

A resolver is host code with an `id`, a `version` and one function,
`resolve(ref, versionId)`. A ticket resolver might turn a ticket id into the ticket's
text. When anything writes a `ref` member, Whorl runs the resolver once and records the
hash of its output beside the reference. This hash is the pin. The log holds the pin,
never the text.

Before every step, Whorl runs the resolver again for every `ref` member and compares the
hash with the pin. Whorl keeps no cache of resolver output. If the hashes differ, the
step uses the fresh text, records a `slot-member-drifted` deviation, and marks the step
`snapshot-only`. A resolver should return the same text for the same reference and
version, and bump its version when its output changes.

`whorl-dev` checks a resolver before a second step would show the problem. The first time a
turn reads a reference, it calls the resolver twice, and when the two answers differ the
turn fails with `unstable-resolver`. Other hosts call it once.

A source with no stable versions, such as a file edited in place, has two fixes. The host
copies each version into its own store when it writes the pin, and the resolver reads the
copy. Or the hook reads the content itself and writes a `value` member.

A slot changes only when something writes to it. A tool that edits a file returns a slot
operation naming the new version beside its result. A file watcher that notices an
outside edit writes a slot operation as `system`.

## Fitting the budget

The policy has to decide what to cut before the request goes out, and the provider's
token count arrives only after. So the policy measures with an [estimator](./glossary.md#estimator), which gets a
byte count and returns a size. The default, `whorl/chars-4@1`, divides bytes by four.
The policy drops whole old messages until the request fits, and records each drop as an
`evicted` deviation, so a rebuild repeats the cut without measuring again. If the
finished request is still over `budgetLimit`, the step fails with `over-hard-limit`.
[`default-assembly-policy.md`](./default-assembly-policy.md#fitting-the-budget) has the
rules.

## When a request cannot be rebuilt

Each step's record carries `contextIntegrity`:

- `reconstructible`: a rebuild can produce the request again.
- `snapshot-only`: the record still says what went out, through its hash, but nothing can
  produce those bytes again.

The default policy marks a step `snapshot-only` when a resolver's output does not
match its pin, or when a member renderer that declared `reconstructible: false` wrote
part of the request.

Two kinds of replay answer opposite questions:

- **The dev tools' rebuild** answers "what did this step send?" It refuses a step written
  by a policy or renderer version other than the one this build carries.
- **An eval replay** (`replayRun` or `replayCase`) answers "what would the current code
  send?" It runs the current code as a new run, recorded with `sourceRunId`.

Keep credentials out of the model's context. A tool should read them from host
configuration when it runs. Content that carries one anyway, such as a key a user pasted,
should be tagged `secret` ([`content-parts.md`](./content-parts.md)).

Next on the reading path: [`surviving-a-crash.md`](./surviving-a-crash.md).

## Open issues

- Removal markers ([#53](https://github.com/rrharvey/whorl/issues/53))
