# Changing how the prompt is built

<!-- covers: packages/whorl/src/run/policy.ts packages/whorl/src/run/render.ts packages/whorl/src/run/hook.ts packages/whorl/src/run/resolver.ts packages/whorl/src/run/read.ts -->

Whorl builds the request to the model for you, and most agents never change how. Read this
page when the default is not enough: when you want to look something up before every model
call, when the model needs text that lives in your own store, or when you want your own
rules for what goes in. [Tell your agent what it needs to know](./context-assembly.md) covers the basics
this page builds on.

There are three places to put your own code:

- **A [hook](./glossary.md#hook)** runs before each request is built. It can search an index or call a
  service, then save what it found so the model sees it. This is the one most agents need.
- **A [resolver](./glossary.md#resolver)** turns a saved reference, such as a ticket id, into the text the
  model reads.
- **An [assembly policy](./glossary.md#assembly-policy)** decides what goes into the request, in what order,
  and what to drop when it does not fit. Few agents need their own.

One rule applies to all three. Whorl can rebuild any past request and check it, so the
request may depend only on what the [log](./glossary.md#log) holds. That is why a hook saves what it found
and never hands text straight to the model. Whorl asks you to give each piece a version, and
to change it when the code changes, so a rebuild knows which code ran.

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
