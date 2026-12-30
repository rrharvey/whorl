# @rharvey/whorl/run

The run: what happens between a user's message and the model's answer.

A turn writes to two streams. Run-scoped events — the run, its steps, the
context it assembled, the request it sent — go on the run's own stream, where
they batch and cost one fsync at the end. The assistant's message goes on the
conversation stream, where it syncs on its own because a message the user has
already read is not allowed to be missing after a crash.

Nothing here knows what a provider is. `ModelAdapter` and `Renderer` are the
two seams; `@rharvey/whorl-anthropic` is one implementation of them.

## Classes

### RunWriter

**`Stable`**

Writes the events of one run to the log. It assigns each event its place in
order and sends deltas to the live stream without saving them.

#### Constructors

##### Constructor

```ts
new RunWriter(
   runId, 
   log, 
   conversation, 
   context, 
   options
): RunWriter;
```

###### Parameters

###### runId

[`RunId`](events.md#runid)

###### log

[`LogWriter`](log.md#logwriter)

###### conversation

`RunConversation`

###### context

[`CommandContext`](conversation.md#commandcontext)

###### options

[`RunWriterOptions`](#runwriteroptions)

###### Returns

[`RunWriter`](#runwriter)

#### Properties

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### runId

```ts
readonly runId: RunId;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

#### Accessors

##### bufferedSeq

###### Get Signature

```ts
get bufferedSeq(): number;
```

###### Returns

`number`

##### cause

###### Get Signature

```ts
get cause(): EventId | undefined;
```

What the next staged event will point `causedBy` at.

The chain threads itself: each durable event is caused by the one before
it, across both streams. A loop that had to pass this by hand would get it
right until the first failure path.

###### Returns

[`EventId`](events.md#eventid) \| `undefined`

##### durableSeq

###### Get Signature

```ts
get durableSeq(): number;
```

###### Returns

`number`

##### ownEvents

###### Get Signature

```ts
get ownEvents(): readonly RunScopedEvent[];
```

Every durable event this writer has staged so far, flushed or not. See #own.

###### Returns

readonly [`RunScopedEvent`](events.md#runscopedevent)[]

##### stream

###### Get Signature

```ts
get stream(): StreamId;
```

The run's own stream. Its `seq` space is separate from the conversation's.

###### Returns

[`StreamId`](log.md#streamid)

#### Methods

##### appendMessage()

```ts
appendMessage(
   draft, 
   expectedHeadNodeId, 
   initiator?
): Promise<ApplyResult>;
```

Appends the assistant's message, through the conversation writer this run
borrowed.

`initiator` is `model` and `causedBy` is the response that produced it.
The command awaits its own flush to disk, so this is the one place in
the turn that has to wait for a write — there is no second one to
remember.

A `stale-head` result is returned, not thrown. The user forked while the
model was streaming, and that is a race, not a bug.

###### Parameters

###### draft

[`MessageDraft`](conversation.md#messagedraft)

###### expectedHeadNodeId

[`NodeId`](events.md#nodeid) \| `undefined`

###### initiator?

[`Initiator`](events.md#initiator) = `'model'`

###### Returns

`Promise`\<[`ApplyResult`](conversation.md#applyresult)\>

##### close()

```ts
close(): Promise<void>;
```

Flushes what is buffered and releases the run stream. Leaves the conversation alone.

###### Returns

`Promise`\<`void`\>

##### delta()

```ts
delta(
   anchorId, 
   kind, 
   text, 
   refs?
): void;
```

One streamed delta, straight to the sink.

It takes no `seq` and never touches the log. That is what keeps the durable
log gapless and lets `seq` recovery read the durable tail — nothing
droppable ever took a number.

`deltaIndex` is one counter per anchor, shared by output and reasoning, so
a consumer can order a reasoning delta against the text delta beside it.
The counter lives here rather than in the loop because that invariant is
easy to state and easy to break.

###### Parameters

###### anchorId

[`EventId`](events.md#eventid)

###### kind

`"output"` \| `"reasoning"` \| `"tool-arguments"`

###### text

`string`

###### refs?

[`StageRefs`](#stagerefs) = `{}`

###### Returns

`void`

##### dropIfSecret()

```ts
dropIfSecret(part): ContentPart;
```

Drops a secret out of one piece of content, for a caller building a
payload for [recordEvent](#recordevent).

Forwards to the borrowed [ConversationWriter](conversation.md#conversationwriter), which is the only
thing holding the secret-hashing key. A run never gets one of its own —
see the note at the top of this file about why the conversation writer
is borrowed rather than opened twice.

###### Parameters

###### part

[`ContentPart`](events.md#contentpart)

###### Returns

[`ContentPart`](events.md#contentpart)

##### flushThrough()

```ts
flushThrough(seq): Promise<void>;
```

Makes everything through `seq` durable, in order, and waits.

###### Parameters

###### seq

`number`

###### Returns

`Promise`\<`void`\>

##### progress()

```ts
progress(data, refs): void;
```

What host code said about the work it is doing, straight to the sink. Like
[delta](#delta), it takes no `seq` and never touches the log.

One counter covers the whole run, whoever sends, so a client can put
everything it hears in order and see that something was dropped.

###### Parameters

###### data

[`JsonValue`](events.md#jsonvalue)

###### refs

[`StageRefs`](#stagerefs)

###### Returns

`void`

##### recordEvent()

```ts
recordEvent(
   type, 
   version, 
   initiator, 
   payload, 
   refs?
): Staged;
```

Buffers one run-scoped event of a type outside the run's fixed
vocabulary — the run-stream equivalent of `ConversationWriter.recordEvent`.

Sync and buffered like [stage](#stage), not async-and-flushed like the
conversation writer's version: a run writes many of these across one
step's lifetime, and everything else the run stages already batches
through one flush per step. `type`, `v`, and `initiator` are explicit
parameters rather than table lookups, because the caller — a slot
operation today — is not drawn from the fixed vocabulary [stage](#stage)
covers, and its initiator varies per call in a way a fixed table can't
express (system for a hook, model for an augmenting tool, user for a
direct mid-run write).

###### Parameters

###### type

`string`

###### version

`number`

###### initiator

[`Initiator`](events.md#initiator)

###### payload

`unknown`

###### refs?

[`StageRefs`](#stagerefs) = `{}`

###### Returns

[`Staged`](#staged)

##### recordStatus()

```ts
recordStatus(
   status, 
   toolCallId?, 
   waitingFor?
): Promise<StaleEpochError | undefined>;
```

Writes a `run.status.changed` marker to the conversation stream, so a
client that only watches the conversation can learn which run is active.

Best-effort: a run must not fail because a status note could not be
written, so an error here is swallowed. A marker left stale that way
self-corrects — a client that adopts the run reads the run stream, and
that stream is the source of truth. Sub-agent runs write no markers; the
conversation's own run is the one a client should follow.

Answers with the `StaleEpochError` when another process has taken the
conversation over. The run can write no message after that, so a caller
that has done nothing yet can stop here.

###### Parameters

###### status

`"running"` \| `"paused"` \| `"finished"`

###### toolCallId?

[`ToolCallId`](events.md#toolcallid)

###### waitingFor?

[`PauseReason`](#pausereason)

###### Returns

`Promise`\<[`StaleEpochError`](log.md#staleepocherror) \| `undefined`\>

##### stage()

```ts
stage<TType>(
   type, 
   payload, 
   refs?
): Staged;
```

Buffers one run-scoped event. Nothing reaches disk here.

The envelope is minted inside the log writer's callback, because `seq`
lives inside the bytes it numbers.

###### Type Parameters

###### TType

`TType` *extends* [`DurableStageType`](#durablestagetype)

###### Parameters

###### type

`TType`

###### payload

[`RunPayload`](#runpayload)\<`TType`\>

###### refs?

[`StageRefs`](#stagerefs) = `{}`

###### Returns

[`Staged`](#staged)

***

### UnknownSkillError

**`Stable`**

A message called a skill the agent does not have, or one only the model may
load. It does not say which, so a client cannot learn of a hidden skill.

#### Extends

- `Error`

#### Constructors

##### Constructor

```ts
new UnknownSkillError(skill): UnknownSkillError;
```

###### Parameters

###### skill

`string`

###### Returns

[`UnknownSkillError`](#unknownskillerror)

###### Overrides

`Error.constructor`

#### Properties

##### cause?

```ts
cause?: unknown;
```

###### Inherited from

`Error.cause`

##### message

```ts
message: string;
```

###### Inherited from

`Error.message`

##### name

```ts
readonly name: "UnknownSkillError" = 'UnknownSkillError';
```

###### Overrides

`Error.name`

##### skill

```ts
readonly skill: string;
```

##### stack?

```ts
stack?: string;
```

###### Inherited from

`Error.stack`

##### stackTraceLimit

```ts
static stackTraceLimit: number;
```

The `Error.stackTraceLimit` property specifies the number of stack frames
collected by a stack trace (whether generated by `new Error().stack` or
`Error.captureStackTrace(obj)`).

The default value is `10` but may be set to any valid JavaScript number. Changes
will affect any stack trace captured _after_ the value has been changed.

If set to a non-number value, or set to a negative number, stack traces will
not capture any frames.

###### Inherited from

`Error.stackTraceLimit`

#### Methods

##### captureStackTrace()

```ts
static captureStackTrace(targetObject, constructorOpt?): void;
```

Creates a `.stack` property on `targetObject`, which when accessed returns
a string representing the location in the code at which
`Error.captureStackTrace()` was called.

```js
const myObject = {};
Error.captureStackTrace(myObject);
myObject.stack;  // Similar to `new Error().stack`
```

The first line of the trace will be prefixed with
`${myObject.name}: ${myObject.message}`.

The optional `constructorOpt` argument accepts a function. If given, all frames
above `constructorOpt`, including `constructorOpt`, will be omitted from the
generated stack trace.

The `constructorOpt` argument is useful for hiding implementation
details of error generation from the user. For instance:

```js
function a() {
  b();
}

function b() {
  c();
}

function c() {
  // Create an error without stack trace to avoid calculating the stack trace twice.
  const { stackTraceLimit } = Error;
  Error.stackTraceLimit = 0;
  const error = new Error();
  Error.stackTraceLimit = stackTraceLimit;

  // Capture the stack trace above function b
  Error.captureStackTrace(error, b); // Neither function c, nor b is included in the stack trace
  throw error;
}

a();
```

###### Parameters

###### targetObject

`object`

###### constructorOpt?

`Function`

###### Returns

`void`

###### Inherited from

`Error.captureStackTrace`

##### prepareStackTrace()

```ts
static prepareStackTrace(err, stackTraces): any;
```

###### Parameters

###### err

`Error`

###### stackTraces

`CallSite`[]

###### Returns

`any`

###### See

https://v8.dev/docs/stack-trace-api#customizing-stack-traces

###### Inherited from

`Error.prepareStackTrace`

## Interfaces

### AbandonedRequest

**`Stable`**

One request a run stream started and nothing ever answered.

#### Properties

##### model

```ts
readonly model: string;
```

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set when the run is a sub-run, such as a compaction or a tool's own model call.

##### providerId

```ts
readonly providerId: string;
```

##### requestedAt

```ts
readonly requestedAt: number;
```

When the request went out, by the clock of the process that sent it.

##### requestEventId

```ts
readonly requestEventId: EventId;
```

The `model.request.started` event, which the closing event names as its cause.

##### requestSeq

```ts
readonly requestSeq: number;
```

##### runId

```ts
readonly runId: RunId;
```

##### stepId?

```ts
readonly stepId?: StepId;
```

##### stepIndex

```ts
readonly stepIndex: number;
```

The step the request belongs to, for the `step.failed` that ends it.

***

### AssemblyConfig

**`Stable`**

Everything a host can set on the default assembly policy.

#### Properties

##### budgetLimit

```ts
readonly budgetLimit: number;
```

In the estimator's own units, and required. A number that pretends to know
the model is worse than a startup error, so there is no default.

##### dataNotice?

```ts
readonly dataNotice?: boolean;
```

Whether the system region ends with the framework's notice on how to read
slot content and tool results. Defaults to `true`.

The notice is the only place the model learns what the tags around slot
content mean. A host turns it off when its own system prompt says the
same thing in its own words.

##### defaultSuspensionTimeoutMs?

```ts
readonly defaultSuspensionTimeoutMs?: number;
```

How long a suspended call may wait when its declaration does not say.

The middle of the three layers in `@rharvey/whorl/tools`: a tool's own
`suspensionTimeoutMs` wins over this, and the framework's constant is
underneath both. `findExpiredSuspensions` reads it to measure each wait.

##### estimator?

```ts
readonly estimator?: Estimator;
```

##### headroom?

```ts
readonly headroom?: number;
```

Fraction of `budgetLimit` the eviction search holds back.

##### includeDate?

```ts
readonly includeDate?: boolean;
```

##### includeInterrupted?

```ts
readonly includeInterrupted?: boolean;
```

##### maxSteps?

```ts
readonly maxSteps?: number;
```

How many steps one turn may take. Defaults to MAX\_STEPS.

##### modelCallTimeoutMs?

```ts
readonly modelCallTimeoutMs?: number;
```

How long one model request may take, in milliseconds, with the adapter's
own retries inside it. When it runs out, the run fails with the code
`model-call-timeout`. Left out, a model request has no time limit.

##### placementPolicy?

```ts
readonly placementPolicy?: PlacementPolicy;
```

##### restatementSteps?

```ts
readonly restatementSteps?: Partial<RestatementSteps>;
```

The cadence of each restated field. Any key left out gets
RESTATEMENT\_STEPS.

##### skillLimit?

```ts
readonly skillLimit?: number;
```

How many of the newest skill loads stay in view when old turns are
trimmed, counting the model's loads and the skills a person called
together. Read only when `tools` has no `load_skill` with a
`keepNewestResults` of its own, as for an agent whose every skill only a
person can call.

##### skills?

```ts
readonly skills?: readonly SkillCatalogEntry[];
```

The catalog of skills the model may load, one entry per skill.

The default policy writes it into the system part, after the system
prompt, and records it on `context.assembled`. A host that declares
skills also offers the `load_skill` tool, whose results the policy then
leaves unescaped. Left out, the agent has no skills and the request reads
as it would without the feature.

An entry with `calledBy: 'person'` stays out of the text and is still
recorded.

An entry's `tools` are held back until that skill is loaded. The run
loop works out which, and hands the policy only the tools it offers.

##### slotBlockPosition?

```ts
readonly slotBlockPosition?: SlotBlockPosition;
```

Where the slot block goes. Defaults to `after`, meaning after the
transcript.

Slot content changes from step to step, and a provider caches the front of
the payload that did not change, so putting the slot block last keeps a
slot change from invalidating everything ahead of it. `before` puts it
between the system prompt and the transcript, which a host may want when
the transcript is long enough that state at the end reads as an
afterthought — at the cost of most of that caching.

##### systemPrompt?

```ts
readonly systemPrompt?: SystemPrompt;
```

##### toolConcurrency?

```ts
readonly toolConcurrency?: number;
```

How many calls of one step may run at the same time, when their tools set
`concurrent`. Defaults to TOOL\_CONCURRENCY. `1` runs every call
alone, whatever its tool declares.

##### tools?

```ts
readonly tools?: readonly ToolDeclaration[];
```

The tools this run offers, in the order they go out.

Declared configuration rather than a per-call argument, because the schemas
enter the payload and so are covered by `renderedHash` — which makes them
the same kind of thing as the system prompt, not the same kind of thing as
the user's message.

##### toolTimeoutMs?

```ts
readonly toolTimeoutMs?: number;
```

How long one tool call may take, in milliseconds, when its tool sets no
`timeoutMs` of its own. When it runs out, the call fails with the code
`tool-timeout`, and the model reads the failure and the run goes on.
Left out, a call has no time limit.

##### turnTimeoutMs?

```ts
readonly turnTimeoutMs?: number;
```

How long one turn may spend working, in milliseconds. Time the run spends
paused, waiting for an approval or a client-side tool, does not count.
When it runs out, the run fails with the code `turn-timeout`. Left out,
a turn has no time limit.

***

### AssemblyInput

**`Stable`**

Everything assembly is allowed to read.

There is no clock here and no entropy. `assembledAt` is the clock, passed in,
because a policy that reads the wall clock cannot be reconstructed and there
is nothing to show for it.

#### Properties

##### assembledAt

```ts
readonly assembledAt: number;
```

##### model

```ts
readonly model: string;
```

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

##### path

```ts
readonly path: readonly MessageNode[];
```

Root to head, oldest first. That is `pathTo` from `@rharvey/whorl/conversation`.

##### prior?

```ts
readonly prior?: PriorStatements;
```

The last full statement of each restated field on this run, or absent on
the first step.

The loop threads it, because the loop is what knows where the run has
been. A policy that tracked it in a field of its own would be a policy
with state, and two runs sharing one policy object would restate on each
other's cadence.

##### providerId

```ts
readonly providerId: string;
```

Compared against a node's `reasoning.provider`, never switched on.

##### refContent?

```ts
readonly refContent?: ReadonlyMap<string, Uint8Array<ArrayBufferLike>>;
```

The bytes of every `ref` part on the path, keyed by its `uri`. The loop
reads them from the conversation's blob store before `decide` runs, so a
policy can send a file without waiting on storage. Absent or missing a
uri, a policy treats that part as one it cannot read.

##### slots

```ts
readonly slots: readonly ResolvedSlot[];
```

Every declared slot's current members, already resolved. Empty if the run declares none.

##### stepIndex

```ts
readonly stepIndex: number;
```

Which step of the run this is, counting from 0.

##### substitutions

```ts
readonly substitutions: readonly Substitution[];
```

Every substitution still active on this path — resolved the same way as
`slots`, by the loop, before `decide` runs. Empty on a run that has never
compacted, or where every past compaction was abandoned by a fork.

***

### AssemblyPolicy

**`Stable`**

Decides which blocks go into the model's context on each step, and in what
order. The run loop calls `decide` once per step.

#### Properties

##### id

```ts
readonly id: string;
```

Which policy ran. Lands on `context.assembled` as `assemblyPolicyId`.

##### version

```ts
readonly version: number;
```

How it behaved. Every rule is covered, so changing one bumps this.

#### Methods

##### decide()

```ts
decide(input, config): Decision;
```

###### Parameters

###### input

[`AssemblyInput`](#assemblyinput)

###### config

[`ResolvedConfig`](#resolvedconfig)

###### Returns

[`Decision`](#decision)

##### replay()

```ts
replay(
   input, 
   config, 
   deviations
): readonly Block[];
```

The same blocks, from recorded deviations instead of a fresh decision.

Runs no estimator. A deviation kind this build does not know is not
something to guess at — it throws and reports its inputs as unavailable
rather than re-deciding a question the recorded deviation already
answered.

###### Parameters

###### input

[`AssemblyInput`](#assemblyinput)

###### config

[`ResolvedConfig`](#resolvedconfig)

###### deviations

readonly [`RecordedDeviation`](#recordeddeviation)[]

###### Returns

readonly [`Block`](#block)[]

***

### Block

**`Stable`**

What the decide pass hands the render pass.

A block is not a message. The system prompt and the slot block are blocks
with no node behind them, and one node can only ever become one block.

#### Properties

##### cacheBreakpoint?

```ts
readonly cacheBreakpoint?: true;
```

Set on a block where the renderer should tell the provider to cache
everything up to and including it. The default policy sets it on at most
two blocks: the end of the slot block when that block renders first, and
the last block the next step should render identically. A renderer for a
provider that takes one marker keeps the last one.

A flag on the block rather than a position in the list, because a position
does not survive rendering: a provider may merge several blocks into one
message and lift the system region out into a parameter of its own.

##### nodeId?

```ts
readonly nodeId?: NodeId;
```

Absent on the system prompt and the slot block, which came from no node.

##### parts

```ts
readonly parts: readonly RenderedPart[];
```

##### reasoning?

```ts
readonly reasoning?: ProviderReasoning;
```

Carried only when the block's provider matches the one being rendered for.

##### role

```ts
readonly role: BlockRole;
```

***

### CallableSkill

**`Stable`**

One skill a person may call, as a client is shown it.

#### Properties

##### argumentHint?

```ts
readonly argumentHint?: string;
```

What the person types after the name, such as `[issue number]`.

##### description

```ts
readonly description: string;
```

##### name

```ts
readonly name: string;
```

***

### CallableSkills

**`Stable`**

The skills a person may call, and how to call them. `agentRunOptions`
builds it from the agent's skills.

#### Properties

##### call

```ts
readonly call: (name, path) => Promise<CalledSkill>;
```

Reads the named skill for a message that goes after `path`, ready to
pass as the message's `skill`. A skill already loaded on the path comes
back without its text. Rejects with [UnknownSkillError](#unknownskillerror) for a name
that is not in `list`, and with the skill's own error when its
`instructions` fail.

###### Parameters

###### name

`string`

###### path

readonly [`SkillPathMessage`](run/advanced.md#skillpathmessage)[]

###### Returns

`Promise`\<[`CalledSkill`](conversation.md#calledskill)\>

##### list

```ts
readonly list: readonly CallableSkill[];
```

In the order the agent declares them.

***

### CarryOn

**`Stable`**

What recovery needs to carry a run on: everything a turn takes except what
[RecoverRunsRequest](#recoverrunsrequest) already names, plus a handler for calls whose
outcome is unknown.

#### Extends

- `Omit`\<[`TurnRequest`](#turnrequest), 
  \| `"driver"`
  \| `"conversation"`
  \| `"context"`
  \| `"notifier"`
  \| `"runId"`
  \| `"parentRunId"`
  \| `"eval"`\>

#### Properties

##### adapter

```ts
readonly adapter: ModelAdapter;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`adapter`](#adapter-3)

##### agent?

```ts
readonly agent?: string;
```

The name of the agent this run is, written on `run.started`. A run for a
conversation bound to another agent is refused before anything is
written, with the code `other-agent`. A conversation with no binding takes
any agent, because the host decides what an unbound conversation counts as.

###### Inherited from

[`TurnRequest`](#turnrequest).[`agent`](#agent-3)

##### assembly

```ts
readonly assembly: AssemblyConfig;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`assembly`](#assembly-2)

##### blobStatementsOver?

```ts
readonly blobStatementsOver?: number;
```

Write a restated field's full statement to the conversation's blob store
when its recorded value is larger than this many bytes. Unset means never,
which is what every run got before this existed. A request body a tool's
model call sends follows the same cutoff.

What it buys is repetition across runs. A pointer amortizes a big value
within one run, and no further — its `seq` only means anything inside one
stream — so a conversation of many short turns writes the whole system
prompt once per turn. Past the cutoff it writes a hash and a uri instead,
and the blob is stored once for the conversation however many runs name it.

The cost is that reading such a record needs a second fetch, and that the
blob lives as long as the conversation does. Below the cutoff nothing
changes: the value stays in the event, where one read finds it.

###### Inherited from

[`TurnRequest`](#turnrequest).[`blobStatementsOver`](#blobstatementsover-2)

##### fulfiller?

```ts
readonly fulfiller?: ToolFulfiller;
```

Answers every tool call in place of the registry, and is what makes this
run a replay of a recorded one. Absent for every normal turn.

A tool that changes the world cannot run while this is set: the line that
calls a handler sits in a branch this one returns before.

###### Inherited from

[`TurnRequest`](#turnrequest).[`fulfiller`](#fulfiller-2)

##### ~~guardrail?~~

```ts
readonly guardrail?: Guardrail;
```

###### Deprecated

Use `guardrails`. A single check is read as a list of one.

###### Inherited from

[`TurnRequest`](#turnrequest).[`guardrail`](#guardrail-3)

##### guardrails?

```ts
readonly guardrails?: readonly Guardrail[];
```

Checks each covered step's final text before the client sees it or the
conversation stores it, in the order listed, and writes
`guardrail.evaluated` for every check asked. Absent or empty means no step
is checked and every text streams as it arrives.

###### Inherited from

[`TurnRequest`](#turnrequest).[`guardrails`](#guardrails-2)

##### hooks?

```ts
readonly hooks?: ProposalHookRegistry;
```

Pre-assembly hooks, run in declared order before every step's `decide`. Defaults to none.

###### Inherited from

[`TurnRequest`](#turnrequest).[`hooks`](#hooks-3)

##### hostContext?

```ts
readonly hostContext?: unknown;
```

A value from the host for this turn, such as a database handle or the
signed-in user's record. Every tool handler, hook and guardrail receives
it as `host`. Whorl never writes it to the log, so a resume must pass it
again.

###### Inherited from

[`TurnRequest`](#turnrequest).[`hostContext`](#hostcontext-4)

##### model

```ts
readonly model: string;
```

The model every step calls, unless [stepSettings](#stepsettings-3) picks others for that step.

###### Inherited from

[`TurnRequest`](#turnrequest).[`model`](#model-9)

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

The model settings every step uses, unless [stepSettings](#stepsettings-3) picks others for that step.

###### Inherited from

[`TurnRequest`](#turnrequest).[`modelSettings`](#modelsettings-8)

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timestamps. Defaults to `Date.now`.

###### Returns

`number`

###### Inherited from

[`TurnRequest`](#turnrequest).[`now`](#now-3)

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

Decides what each step's request holds. Defaults to `DEFAULT_POLICY`. A
replay of a run has to use the policy that ran it, or the rebuilt request
will not match the recorded one.

###### Inherited from

[`TurnRequest`](#turnrequest).[`policy`](#policy-2)

##### renderer

```ts
readonly renderer: Renderer;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`renderer`](#renderer-4)

##### replyRetries?

```ts
readonly replyRetries?: number;
```

How many times a run may ask the model to write a reply again after it
missed the reply schema, each time with a note that says what was wrong.
Defaults to 0, so the first miss fails the turn. A refusal is never
retried.

###### Inherited from

[`TurnRequest`](#turnrequest).[`replyRetries`](#replyretries-2)

##### replySchema?

```ts
readonly replySchema?: ReplySchema;
```

The shape every step's reply must take, as JSON, unless
[stepSettings](#stepsettings-3) sets another for a step. Each renderer sends it with
its provider's own field, the step's text reaches clients whole once
checked, and the parsed value comes back as `reply`. A reply that misses
fails the turn with `reply-invalid`, or `reply-refused` when the model
refused. Absent means free text.

###### Inherited from

[`TurnRequest`](#turnrequest).[`replySchema`](#replyschema-5)

##### signal?

```ts
readonly signal?: AbortSignal;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`signal`](#signal-4)

##### sink?

```ts
readonly sink?: TransientSink;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`sink`](#sink-3)

##### slots?

```ts
readonly slots?: object;
```

The run's declared slots, if it has any, and the resolvers their `ref` members need.

###### declarations

```ts
readonly declarations: readonly SlotDeclaration[];
```

###### resolvers?

```ts
readonly resolvers?: ResolverRegistry;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`slots`](#slots-7)

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

Picks the model, its settings and the tool choice for one step. Asked once
per step, after the hooks and before assembly. Absent means every step
runs with `model` and `modelSettings` and says nothing about tool choice.

`resumeTurn` asks the same function for the steps after a suspension, with
a context rebuilt from the log, so a host passes the same function to both.

###### Inherited from

[`TurnRequest`](#turnrequest).[`stepSettings`](#stepsettings-3)

##### tools?

```ts
readonly tools?: ToolRegistry;
```

The handlers behind the declarations.

When `assembly.tools` is left out, the registry's declarations are what the
request offers — which is the shape a host wants nine times in ten. Setting
both is for a host that offers a tool it cannot run here, such as a
client-side one.

###### Inherited from

[`TurnRequest`](#turnrequest).[`tools`](#tools-10)

##### unknownOutcome?

```ts
readonly unknownOutcome?: UnknownOutcomeHandler;
```

Absent means each `unknown-outcome` call fails, as it would if the run ended.

***

### CaseSourcedEval

**`Stable`**

An eval run built from a written-out case, with no recorded run behind it.

#### Extends

- `EvalProvenanceBase`

#### Properties

##### experimentRef?

```ts
readonly experimentRef?: string;
```

###### Inherited from

`EvalProvenanceBase.experimentRef`

##### sourceCaseRef

```ts
readonly sourceCaseRef: string;
```

##### sourceRunId?

```ts
readonly sourceRunId?: undefined;
```

##### trialIndex?

```ts
readonly trialIndex?: number;
```

###### Inherited from

`EvalProvenanceBase.trialIndex`

##### variantId?

```ts
readonly variantId?: string;
```

###### Inherited from

`EvalProvenanceBase.variantId`

***

### CompactionRangeRequest

**`Stable`**

Which messages to summarize, and what to ask the summarizing model.

#### Properties

##### fromNodeId

```ts
readonly fromNodeId: NodeId;
```

##### instructions

```ts
readonly instructions: string;
```

What to ask the summarizing model to do. Rendered as the child turn's leading block.

##### toNodeId

```ts
readonly toNodeId: NodeId;
```

Must be an ancestor-or-self of the current head at call time.

***

### ContextAssembledPayload

**`Stable`**

The recipe: everything whose output entered the payload, and nothing that
would let a reader skip re-deriving it.

The payload itself is deliberately absent. `renderedHash` is the proof, which
is what lets this event stay small enough to write on every step.

#### Properties

##### assembledAt

```ts
readonly assembledAt: number;
```

The clock value assembly used. If the date reaches the prompt in any form
it comes from here — reading the wall clock inside assembly would make the
payload unreconstructible with nothing to show for it.

##### assemblyPolicyId

```ts
readonly assemblyPolicyId: string;
```

##### assemblyPolicyVersion

```ts
readonly assemblyPolicyVersion: number;
```

##### budgetEstimatorVersion

```ts
readonly budgetEstimatorVersion: string;
```

Required whenever budgeting is size-based, which it always is here.

##### cacheBreakpoint?

```ts
readonly cacheBreakpoint?: CacheBreakpoint;
```

Where the policy told the renderer to end the cacheable front of the
payload. Absent when there was nothing stable to cache, and on a record
written before this field existed.

Worked out from the layout rather than set by the host: which part of the
payload the next step will render identically depends on where the slot
block went and on whether anything was evicted. Recorded because a request
with the cut in a different place is a different request.

This names the last marker. Under `whorl/default@4`, a slot block that
renders in front of the transcript also gets a marker at its own end
whenever this one is in the transcript. That second marker follows from
where each slot went and this field, so the record does not repeat it.
`region: 'slots'` names the slot block in front of the transcript, which
is the only slot block that ever carries a marker.

##### contextIntegrity

```ts
readonly contextIntegrity: ContextIntegrity;
```

##### dataNotice?

```ts
readonly dataNotice?: false;
```

Written only as `false`, on a step whose host turned off the notice that
tells the model how to read slot content and tool results.

Absent means the notice was on, or that the policy that ran has no notice
at all. `assemblyPolicyVersion` says which: `whorl/default` writes the
notice from version `5`. Which sentences it held follows from the slots
and tools the same record states, so they are not repeated here.

##### deviations

```ts
readonly deviations: readonly Deviation[];
```

##### guardrailNotes?

```ts
readonly guardrailNotes?: readonly GuardrailNote[];
```

The notes guardrails asked the model to read before it writes a step
again, in the order they were asked, each with the text the request sent.
The loop adds them as one user block at the end of the request, after the
policy decided, and writes them here, so a rebuild adds the same block.
Absent on a step no retry came before. A new optional field is why
`CONTEXT_ASSEMBLED`'s version does not bump for it: an older reader
ignores a key it does not recognize.

##### headNodeId

```ts
readonly headNodeId: NodeId;
```

The leaf. Walk `parentNodeId` to recover the path.

##### includeDate

```ts
readonly includeDate: boolean;
```

##### includeInterrupted

```ts
readonly includeInterrupted: boolean;
```

##### memberRendererVersions?

```ts
readonly memberRendererVersions?: readonly string[];
```

`id@version` for every member renderer a slot actually used this step —
host code that turns one slot member into the text the model sees.

Its own field rather than more entries in `resolverVersions`, which means
"every resolver that ran" and nothing else. Putting renderers in there would
quietly change what that field says for every reader already using it.

Empty when no slot declares one. Absent on a record written before this
field existed, which is safe to read as empty for the same reason — no
renderer could have run under a build that had none.

##### model

```ts
readonly model: string;
```

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

##### placementPolicy

```ts
readonly placementPolicy: PlacementPolicy;
```

##### proposalHookVersions?

```ts
readonly proposalHookVersions?: readonly ProposalHookVersion[];
```

Which pre-assembly hooks ran this step. Absent when the run declares
none. Additive to the payload — this is why `CONTEXT_ASSEMBLED`'s
version does not bump for it: an older reader that has never heard of a
hook just ignores the field, same as it ignores any key it doesn't
recognize.

##### providerId

```ts
readonly providerId: string;
```

##### reducerVersion

```ts
readonly reducerVersion: string;
```

##### renderedHash

```ts
readonly renderedHash: `${string}:${string}`;
```

##### rendererVersion

```ts
readonly rendererVersion: string;
```

##### replySchema?

```ts
readonly replySchema?: Readonly<Record<string, unknown>>;
```

The JSON Schema the step's reply had to match, exactly as the renderer
was given it. Absent when the reply was free text, which is also every
record written before the field existed. The loop writes it, and a
rebuild hands it back to the renderer. A new optional field is why
`CONTEXT_ASSEMBLED`'s version does not bump for it.

##### resolverVersions

```ts
readonly resolverVersions: readonly string[];
```

`id@version` for every resolver a slot actually called this step. Empty if none ran.

##### restatementSteps

```ts
readonly restatementSteps: RestatementSteps;
```

The cadence of each restated field, so a reader knows how far back a pointer may reach.

##### rngSeed?

```ts
readonly rngSeed?: string;
```

The only entropy assembly may read. Absent when the policy samples nothing.

##### skills?

```ts
readonly skills?: Restated<readonly SkillCatalogEntry[]>;
```

The skill catalog the system part listed, restated like `systemPrompt`,
and on the same cadence, because the catalog is part of the system part.

Recorded because the catalog enters the payload, and because whether it
was there decides which tool results the policy left unescaped. Absent
when the agent declares no skills. An entry lists the tools that skill
holds back, so a reader can tell why a step's `tools` left one out. A
new optional field is why
`CONTEXT_ASSEMBLED`'s version does not bump for it: an older reader
ignores a key it does not recognize.

##### slotBlockPosition?

```ts
readonly slotBlockPosition?: SlotBlockPosition;
```

Where the slot block went: after the transcript, or in front of it. Moving
it moves bytes, so a rebuild that guessed would not reproduce the payload.
From `whorl/default@8`, a slot that declared its own position says so on
its entry in `slots`, and this names where every other slot went.

Absent when whatever wrote the record has no such setting — an older build
of the default policy, or a host's own policy — and `assemblyPolicyId` with
`assemblyPolicyVersion` says which one that was. A new optional field is why
`CONTEXT_ASSEMBLED`'s version does not bump for it: an older reader ignores
a key it does not recognize.

##### slotOrderingVersions

```ts
readonly slotOrderingVersions: readonly string[];
```

`slot@version` for every declared slot, naming which ordering code laid out its members.

##### slots?

```ts
readonly slots?: Restated<readonly RenderedSlot[]>;
```

Every declared slot's active members, restated like `systemPrompt` and
`tools`. Absent when the run declares no slots.

##### substitutions

```ts
readonly substitutions: readonly Substitution[];
```

##### systemPrompt?

```ts
readonly systemPrompt?: Restated<string>;
```

The configured text, restated.

The text and not the rendered region: the date line is derived from
`assembledAt` and `includeDate`, both of which are here, so recording the
rendered region would record the same fact twice and let the two disagree.

Absent when the host declared no prompt.

##### systemPromptVersion?

```ts
readonly systemPromptVersion?: string;
```

Which template produced the text. An explainability input — the text is
recorded beside it, so this no longer has to identify the bytes.

##### toolChoice?

```ts
readonly toolChoice?: ToolChoice;
```

What this step allowed the model to do with the tools, exactly as the
renderer was given it. Absent when the host said nothing, which is also
every record written before the field existed. Both render with no
tool-choice field, so a reader treats absent as "the provider's default".

The loop writes it, and the policy does not. A tool choice changes the
request and never the blocks, so assembly has nothing to decide about it.
A new optional field is why `CONTEXT_ASSEMBLED`'s version does not bump
for it: an older reader ignores a key it does not recognize.

##### tools?

```ts
readonly tools?: Restated<readonly OfferedTool[]>;
```

The request-facing slice of every offered declaration, restated.

Recorded because the schemas enter the payload and so enter `renderedHash`.
A record that only named their versions could not back that hash up — a
reconstructor would need a registry, and "the host still has the same
schemas" is an assumption with nothing checking it.

Absent when the run offers no tools.

##### toolSchemaVersions

```ts
readonly toolSchemaVersions: readonly string[];
```

`name@schemaVersion` for every tool the request offered, in the order it
offered them.

An explainability input, on every record, so a reader can see what was on
the table without following a pointer.

Empty on a run with no tools, so a reader can tell "no tools" from an older
record that never had the field.

***

### ContextCompactedPayload

**`Stable`**

What one compaction produced: an ordered, non-overlapping list of ranges a
summary now stands in for. A list rather than one `Substitution`, because
a single sub-run's compaction can cover more than one range in one pass.

`runId` names the *producing* sub-run — distinct from whatever run's own
stream this event lands on, which is always the parent, per
`packages/whorl/src/run/compaction.ts`'s `compactRange`. Unlike `context.state.*`,
this is run-scoped only: the taxonomy puts every `context.*` type in the
run-scoped bucket except the two dual-scope slot types above, and a
compaction is always produced inside a run, live, never idle.

#### Properties

##### runId

```ts
readonly runId: RunId;
```

##### substitutions

```ts
readonly substitutions: readonly Substitution[];
```

***

### DanglingCall

**`Stable`**

One call the log started and never finished.

#### Properties

##### effectful

```ts
readonly effectful: boolean;
```

##### honorsIdempotencyKey

```ts
readonly honorsIdempotencyKey: boolean;
```

##### idempotencyKey

```ts
readonly idempotencyKey: string;
```

The key the intent record carried. A retry uses this one, never a fresh one.

##### name

```ts
readonly name: string;
```

##### reconciliation

```ts
readonly reconciliation: Reconciliation;
```

##### seq

```ts
readonly seq: number;
```

The `seq` of the `tool.call.started`, so a caller can read around it.

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

***

### DataNoticeKinds

**`Stable`**

Which kinds of content the payload may hold, and so which sentences the notice needs.

#### Properties

##### externalData

```ts
readonly externalData: boolean;
```

At least one declared slot is `external`.

##### hostData

```ts
readonly hostData: boolean;
```

At least one declared slot is `host`.

##### skills?

```ts
readonly skills?: boolean;
```

The agent declares at least one skill, so a `load_skill` result may hold
a `<skill>` tag. Left out, the same as `false`.

##### toolResults

```ts
readonly toolResults: boolean;
```

The step offers at least one tool, so the transcript may hold tool results.

***

### Decision

**`Stable`**

What an [AssemblyPolicy](#assemblypolicy) chose for one step: the blocks to send, the
rules it bent, and how it got there.

#### Properties

##### blocks

```ts
readonly blocks: readonly Block[];
```

##### deviations

```ts
readonly deviations: readonly Deviation[];
```

##### overBudget

```ts
readonly overBudget: boolean;
```

The eviction search ran out of things it was allowed to drop and is still
over its target.

Advisory, not a failure. The target sits below the real limit by `headroom`,
and the estimator is an approximation of an approximation. What decides the
step is the hard-limit check against the rendered payload, which the loop
does after the renderer has run.

##### recipe

```ts
readonly recipe: PolicyRecipe;
```

***

### Estimator

**`Stable`**

How the policy measures. It takes a byte count and nothing else, which is
what lets a `ref` part be measured without being resolved.

#### Properties

##### version

```ts
readonly version: string;
```

Lands on `context.assembled` as `budgetEstimatorVersion`.

#### Methods

##### measure()

```ts
measure(bytes): number;
```

###### Parameters

###### bytes

`number`

###### Returns

`number`

***

### Failure

**`Stable`**

What a `*.failed` payload carries, everywhere.

`run.failed`, `step.failed`, and `model.response.failed` all use this one
shape. One shape means a
diagnostics reader has one thing to render, and `retriable` is optional
because "we do not know" is a real answer and is not the same as "no".

#### Extended by

- [`ModelResponseFailedPayload`](#modelresponsefailedpayload)
- [`StepFailedPayload`](#stepfailedpayload)
- [`ToolCallFailedPayload`](#toolcallfailedpayload)
- [`ClientModelResponseFailedPayload`](client.md#clientmodelresponsefailedpayload)
- [`ClientToolCallFailedPayload`](client.md#clienttoolcallfailedpayload)
- [`ToolCallDeniedDetails`](audit.md#toolcalldenieddetails)
- [`ToolCallFailedDetails`](audit.md#toolcallfaileddetails)

#### Properties

##### code

```ts
readonly code: string;
```

Stable and machine-readable. `stale-head`, `over-hard-limit`, `unresolvable-ref`.

##### message

```ts
readonly message: string;
```

For a human. Never parsed.

##### retriable?

```ts
readonly retriable?: boolean;
```

***

### FileInput

**`Stable`**

A file to send with a message: its bytes, its media type, and the name it
goes by.

#### Properties

##### data

```ts
readonly data: Uint8Array;
```

##### mediaType

```ts
readonly mediaType: string;
```

Such as `image/png`, `application/pdf` or `text/markdown`.

##### name?

```ts
readonly name?: string;
```

The file name. OpenAI needs one for a file that is not an image, so give one where you have it.

***

### FixtureProvenance

**`Stable`**

The recorded call that answered a replayed one.

Named rather than written inline on [FulfilledBy](#fulfilledby), so the thing that
produces one and the event that carries it cannot drift apart.

#### Properties

##### matchTier

```ts
readonly matchTier: string;
```

How closely the recorded call matched this one. Left open rather than a
fixed set, so a tier this build never heard of still reads back.

##### sourceRunId

```ts
readonly sourceRunId: RunId;
```

##### sourceToolCallId

```ts
readonly sourceToolCallId: ToolCallId;
```

***

### FulfilledBy

**`Stable`**

Where a result came from. The `fixture` block is set when the result was
replayed from a previously recorded eval run instead of produced live, and
records which run and call it came from and how closely it matched.

#### Properties

##### fixture?

```ts
readonly fixture?: FixtureProvenance;
```

##### kind

```ts
readonly kind: "system" | "tool" | "client";
```

`tool` ran it here, `client` sent it back, `system` synthesized or replayed it.

***

### FulfilmentRequest

**`Stable`**

What the loop tells a fulfiller about the call it is about to answer.

#### Properties

##### arguments

```ts
readonly arguments: ToolArguments;
```

Parsed once, by the loop, so a fulfiller never re-parses the model's JSON.

##### declaration

```ts
readonly declaration: ToolDeclaration;
```

What this run offered under this name. Always present — a call naming
something undeclared was denied before this was reached.

##### idempotencyKey

```ts
readonly idempotencyKey: string;
```

##### name

```ts
readonly name: string;
```

##### raw

```ts
readonly raw: ContentPart;
```

The arguments exactly as the model produced them, for anything that wants the bytes.

##### signal?

```ts
readonly signal?: AbortSignal;
```

##### stepIndex

```ts
readonly stepIndex: number;
```

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

***

### Guardrail

**`Stable`**

A reply check: it reads a step's text before the client sees it, and lets it
through, replaces it, or edits it.

#### Properties

##### checksEndTurn?

```ts
readonly checksEndTurn?: boolean;
```

Also check the text a tool's result offers to end the turn with. Off by
default, because the tool's own code wrote that text.

When any guardrail sets this, the text stays off the client until the
checks pass: `tool.call.completed` carries it tagged `internal`, and the
client reads the answer on the assistant message alone. The verdicts work
as they do on a reply, with two differences. A replace or an edit that
leaves no text drops the ending, and the model writes the answer on a
step of its own. A retry drops the ending too, and that step's request
carries the note. `covers` is not asked, because an ending is not a step
the model takes.

##### covers?

```ts
readonly covers?: (step) => boolean;
```

Which steps the check covers. A covered step's text reaches the client
whole, once checked, never word by word. So a host that needs streaming on
some steps covers only the others. Left out, every step is covered.

Asked with the same context `stepSettings` gets, so a resumed run covers
the same steps the live run would have.

###### Parameters

###### step

[`StepContext`](#stepcontext)

###### Returns

`boolean`

##### id

```ts
readonly id: string;
```

Recorded on every `guardrail.evaluated`, so a log says which check ran.

##### maxRetries?

```ts
readonly maxRetries?: number;
```

How many times this check may ask the model to try again in one run.
Defaults to 1. With 0, every retry this check asks for applies its
fallback. Each retry is a full model call, so keep this small.

##### version

```ts
readonly version: string;
```

Bump it when the check's rules change, the way a prompt's version is bumped.

#### Methods

##### check()

```ts
check(input): 
  | GuardrailVerdict
| Promise<GuardrailVerdict>;
```

Judges one step's text. Asked only when the step has text, since a step
with none has nothing to judge. A throw writes `guardrail.evaluated` with
the verdict `error`, then fails the step with the code `guardrail-failed`.
Nothing the model wrote is stored or sent.

###### Parameters

###### input

[`GuardrailInput`](#guardrailinput)

###### Returns

  \| [`GuardrailVerdict`](#guardrailverdict)
  \| `Promise`\<[`GuardrailVerdict`](#guardrailverdict)\>

***

### GuardrailEvaluatedPayload

**`Stable`**

A host's guardrail checked a step's final text before it was sent or stored.

Written for every check, an allow as much as a replace or an edit. A review
that asks whether the check ran needs the allows too, and an event that only
fired on a refusal could not show it.

On a replace, an edit or a retry, `withheld` holds the text the check was
handed, tagged `internal` so no client is ever sent it. The conversation
holds only the text the guardrails chose, so a later turn never reads the
withheld text.

The event also says what the check was given, by id. `headNodeId` is the
last node of the path it read, and `toolCallIds` are the calls the model
asked for beside the text. On an allow the text it judged is the reply the
step appends, so the event does not copy it. A model call the host made
inside the check is not recorded here. The host keeps that record and joins
it back by the event's `runId` and `stepId`.

#### Properties

##### durationMs?

```ts
readonly durationMs?: number;
```

How long `check` took, in milliseconds, including any call the host made inside it.

##### fromToolCall?

```ts
readonly fromToolCall?: ToolCallId;
```

On an ending: the tool call whose result offered the text.

##### guardrailId

```ts
readonly guardrailId: string;
```

The guardrail's own name and version, as the host declared them.

##### guardrailVersion

```ts
readonly guardrailVersion: string;
```

##### headNodeId?

```ts
readonly headNodeId?: NodeId;
```

The last node of the path the check read. The step's reply is appended under it.

##### note?

```ts
readonly note?: ContentPart;
```

On a retry, the host's note as the check wrote it, tagged `internal`. The
request carries it inside a tag, as `context.assembled` records it.

##### reasons?

```ts
readonly reasons?: readonly string[];
```

Short codes the host gave for a replace, an edit or a retry, such as `link`. Absent on an allow.

##### retry?

```ts
readonly retry?: GuardrailRetryOutcome;
```

What became of a retry. Present only on the verdict `retry`.

##### stepIndex

```ts
readonly stepIndex: number;
```

##### subject?

```ts
readonly subject?: "ending";
```

`ending` when the check judged the text a tool's result offered to end
the turn with. Absent when it judged the model's reply.

##### toolCallIds?

```ts
readonly toolCallIds?: readonly ToolCallId[];
```

The calls the model asked for beside the text. Absent when there were none.

##### verdict

```ts
readonly verdict: "edit" | "retry" | "allow" | "replace" | "error";
```

`allow` sent the text as the model wrote it. `replace` sent a text the
host wrote in its place. `edit` sent the model's text with parts taken
out or changed. A newer build may write a verdict this one does not know,
so a reader keeps an unknown one as a string. `error` means the check
threw. The step then fails with `guardrail-failed` and nothing is sent.

##### withheld?

```ts
readonly withheld?: ContentPart;
```

The text the check was handed, on a replace, an edit, an error or a retry.
Never on an allow, which passes that text on unchanged.

***

### GuardrailInput

**`Stable`**

What a check is told about the text it judges.

#### Type Parameters

##### HostContext

`HostContext` = `unknown`

#### Properties

##### fromToolCall?

```ts
readonly fromToolCall?: ToolCallId;
```

On an ending: the tool call whose result offered the text.

##### host

```ts
readonly host: HostContext;
```

The value the host passed for this turn as `hostContext`. `undefined`
when the host passed none. Whorl never writes it to the log.

##### path

```ts
readonly path: readonly MessageNode[];
```

Root to head, oldest first: the path the step was assembled from. Every
tool result of the turn so far is on it as a `tool` node, so a check that
needs to know what a tool returned reads it here.

##### progress

```ts
readonly progress: (data) => void;
```

Tells the clients on this conversation what the check is doing, such as
`progress({ label: 'Checking the links' })`. Works as `progress` on a tool's
context does, and does nothing once the check has ended.

###### Parameters

###### data

[`JsonValue`](events.md#jsonvalue)

###### Returns

`void`

##### retriesUsed?

```ts
readonly retriesUsed?: number;
```

How many times this guardrail has already asked the model to try again in
this run. A check can ask for a retry only while this is below its
`maxRetries`, so a check that wants to know whether its retry will be
honored reads it here. The loop always sets it. It is optional so that
code that builds an input by hand, such as a test of a check, still
compiles. Read a missing value as 0.

##### runId

```ts
readonly runId: RunId;
```

##### scope

```ts
readonly scope: ConversationScope;
```

##### stepId

```ts
readonly stepId: StepId;
```

The id every event of this step carries, `guardrail.evaluated` included.
A host keys its own records of the check, such as a model call it made,
by this and `runId`.

##### stepIndex

```ts
readonly stepIndex: number;
```

##### subject?

```ts
readonly subject?: "ending" | "reply";
```

What the text is. `reply` is the model's own text on a step. `ending` is
the text a tool's result offered to end the turn with, which only a
guardrail with `checksEndTurn` is asked about. The loop always sets it. It
is optional so that code that builds an input by hand still compiles.
Read a missing value as `reply`.

##### text

```ts
readonly text: string;
```

The text to judge. On a reply, the model's text on this step, every inline
part joined in order. On an ending, the text a tool result offered to end
the turn with.

##### toolCalls

```ts
readonly toolCalls: readonly ToolCall[];
```

The calls the model asked for beside the text. Empty on a step that answers, and on an ending.

***

### GuardrailNote

**`Stable`**

One guardrail's note, as the request carries it.

#### Properties

##### guardrailId

```ts
readonly guardrailId: string;
```

The guardrail that asked for the retry.

##### text

```ts
readonly text: string;
```

The text the model reads, tag and lead sentence included.

***

### GuardrailRetry

**`Stable`**

Asks the model to write the step again, with a note from the host.

The loop keeps the model's text off the conversation and away from the
client, and runs one more step from the same path. That step's request
carries `note` at its end, after a sentence that says a check in the
application held back the model's reply, inside a `<context>` tag.
The model never sees the text it is replacing, so the note has to make sense
on its own. The note carries the host's trust, so it should hold only text
the host wrote. Never copy the model's text or a person's words into it.

The note stays in every later request of the run, and this guardrail checks
every later step of the run, whatever its `covers` says. A model that calls a
tool before it answers again still sees the note when it answers.

The loop applies `fallback` in place of a retry in three cases: the step
asked for tool calls, the guardrail has used its `maxRetries` in this run, or
the run has no step left under `maxSteps`. A fallback is this check's verdict
for the step, so the checks after it still run.

#### Properties

##### fallback

```ts
readonly fallback: GuardrailFallback;
```

The verdict to use when the loop cannot retry.

##### note

```ts
readonly note: string;
```

What the model is told before it writes the step again.

##### reasons?

```ts
readonly reasons?: readonly string[];
```

Short codes for why, such as `tone`. Recorded as written.

##### verdict

```ts
readonly verdict: "retry";
```

***

### GuardrailRetryOutcome

**`Stable`**

What the loop did with a guardrail's `retry`.

With `retried`, the step's text was kept off the conversation, and the run
took one more step with the note. With `fallback`, the loop could not retry
and used the guardrail's fallback verdict as its verdict for the step.

#### Properties

##### applied?

```ts
readonly applied?: "edit" | "allow" | "replace";
```

The fallback verdict the loop applied. Present only with `fallback`.

##### fallbackReason?

```ts
readonly fallbackReason?: "tool-calls" | "limit" | "max-steps";
```

Why the loop could not retry. `tool-calls`: the step asked for tools.
`limit`: the guardrail had used every retry. `max-steps`: the run had no
step left. Present only with `fallback`.

##### maxRetries

```ts
readonly maxRetries: number;
```

The most retries this guardrail may ask for in one run.

##### outcome

```ts
readonly outcome: "retried" | "fallback";
```

##### retriesUsed

```ts
readonly retriesUsed: number;
```

Retries this guardrail had used in the run before this one.

***

### ModelAdapter

**`Stable`**

A callback plus a promise, not an async iterable.

An iterable makes the adapter starvable by whoever is iterating it, and
`firstTokenAt` would then measure the consumer's event loop rather than the
provider. The completed response is the return value, so no caller can
consume the stream and forget to ask for the result.

#### Properties

##### providerId

```ts
readonly providerId: string;
```

#### Methods

##### send()

```ts
send(request, options): Promise<ModelResponse>;
```

###### Parameters

###### request

[`ProviderRequest`](#providerrequest)

###### options

[`SendOptions`](#sendoptions)

###### Returns

`Promise`\<[`ModelResponse`](#modelresponse)\>

***

### ModelDelta

**`Stable`**

One piece of output as it arrived. The writer assigns its anchor and index.

#### Properties

##### kind

```ts
readonly kind: "output" | "reasoning" | "tool-arguments";
```

##### text

```ts
readonly text: string;
```

##### toolCallId?

```ts
readonly toolCallId?: ToolCallId;
```

Which call the JSON belongs to. Set on `tool-arguments` and nothing else.

***

### ModelDeltaPayload

**`Stable`**

One piece of streamed output. Never durable, never sequenced.

`deltaIndex` is one counter per `anchorId`, shared by output and reasoning,
so a consumer can order a reasoning delta against the text delta beside it.

#### Properties

##### anchorId

```ts
readonly anchorId: EventId;
```

The `model.request.started` event's `id`.

##### deltaIndex

```ts
readonly deltaIndex: number;
```

0-based per anchor, gap-free as emitted. A gap is coalescing or a drop, and both are legal.

##### text

```ts
readonly text: string;
```

***

### ModelProvider

**`Stable`**

One model provider as a single value: the renderer that builds its requests
and the adapter that sends them. A provider package builds one, such as
`anthropicProvider()`, and a host passes it wherever an agent runs.

#### Properties

##### adapter

```ts
readonly adapter: ModelAdapter;
```

##### renderer

```ts
readonly renderer: Renderer;
```

***

### ModelRequestRetriedPayload

**`Stable`**

One attempt failed with a service-level error and the adapter is trying
again. A rate limit, an overload, a server error, a dropped connection.

One event per failed attempt, staged before the wait begins. A request that
exhausts its retries still ends in `model.response.failed`. This event is
what explains a slow response: the waits it records sit inside the gap
between `model.request.started` and the response event.

#### Properties

##### attempt

```ts
readonly attempt: number;
```

1-based. The attempt that failed. The retry is attempt + 1.

##### code

```ts
readonly code: string;
```

Stable and machine-readable, same vocabulary as `model.response.failed`.

##### delayMs

```ts
readonly delayMs: number;
```

How long the adapter actually waited before the next attempt.

##### message

```ts
readonly message: string;
```

For a human. Never parsed.

##### retryAfterMs?

```ts
readonly retryAfterMs?: number;
```

How long the provider asked us to wait, read off its retry-after headers.

##### status?

```ts
readonly status?: number;
```

HTTP status, where the provider gave one. Absent on a connection error.

***

### ModelRequestStartedPayload

**`Stable`**

The request left. This event's `id` is the `anchorId` every delta of the
response carries.

Logs written by whorl 0.3 and 0.4 can also hold `request` here, and logs from
0.4 can hold `purpose`, on the sub-run a tool's own model call wrote. Nothing
writes them now, and a reader ignores them as it ignores any field it does
not know.

#### Properties

##### model

```ts
readonly model: string;
```

##### providerId

```ts
readonly providerId: string;
```

##### renderedBytes

```ts
readonly renderedBytes: number;
```

Byte length of the exact payload sent, which is the figure the hard limit
was checked against. `context.assembled.renderedHash` covers those bytes;
this says how many there were.

***

### ModelResponse

**`Stable`**

A whole answer. The same shape as a partial one, plus what only a finished response has.

#### Extends

- [`PartialResponse`](#partialresponse)

#### Properties

##### deltaCount

```ts
readonly deltaCount: number;
```

###### Inherited from

[`PartialResponse`](#partialresponse).[`deltaCount`](#deltacount-3)

##### firstTokenAt?

```ts
readonly firstTokenAt?: number;
```

###### Inherited from

[`PartialResponse`](#partialresponse).[`firstTokenAt`](#firsttokenat-3)

##### lastTokenAt?

```ts
readonly lastTokenAt?: number;
```

###### Inherited from

[`PartialResponse`](#partialresponse).[`lastTokenAt`](#lasttokenat-3)

##### parts

```ts
readonly parts: readonly ContentPart[];
```

###### Inherited from

[`PartialResponse`](#partialresponse).[`parts`](#parts-3)

##### reasoning?

```ts
readonly reasoning?: ProviderReasoning;
```

##### stopReason

```ts
readonly stopReason: StopReason;
```

##### toolCalls?

```ts
readonly toolCalls?: readonly ToolCall[];
```

The calls the model asked for, whole or not.

On a partial response these may hold arguments whose JSON never finished.
That is deliberate: a half-asked question is still something the model did,
and dropping it here would leave the tree unable to say so. The policy is
what decides what to do with one.

###### Inherited from

[`PartialResponse`](#partialresponse).[`toolCalls`](#toolcalls-2)

##### usage

```ts
readonly usage: ModelUsage;
```

Required here. A provider that reports nothing on success is a provider bug.

###### Overrides

[`PartialResponse`](#partialresponse).[`usage`](#usage-3)

***

### ModelResponseCompletedPayload

**`Stable`**

Timing and usage for one response, never cumulative.

The output itself is not here. It rides `message.appended`, and writing it
twice would double the cost of every turn to say the same thing. Logs written
by whorl 0.4 can hold a `response` body here on a tool's sub-run, which a
reader ignores.

`firstTokenAt` is measured by the adapter and recorded here because the only
other witness to it is the transient channel, which is allowed to drop
everything.

#### Properties

##### deltaCount

```ts
readonly deltaCount: number;
```

##### firstTokenAt?

```ts
readonly firstTokenAt?: number;
```

##### invalidReply?

```ts
readonly invalidReply?: object;
```

Present when the step had a reply schema and the reply missed it: the
model refused, stopped at the token limit, wrote text that is not JSON, or
wrote JSON the schema rejected. That text never became a message, so this
is the only record of it, tagged `internal` so no client is sent it.
`problem` says what was wrong, in the words a retry's note sends. The run
either failed or retried the step.

###### parts

```ts
readonly parts: readonly ContentPart[];
```

###### problem

```ts
readonly problem: string;
```

##### lastTokenAt?

```ts
readonly lastTokenAt?: number;
```

##### missedToolCall?

```ts
readonly missedToolCall?: object;
```

Present when the step required a tool call and the model asked for none.
That answer never became a message, so this is the only record of what
the model wrote. The run went on to its next step.

###### parts

```ts
readonly parts: readonly ContentPart[];
```

##### retries?

```ts
readonly retries?: number;
```

Attempts that failed and were retried before this response. Absent means none.

##### stopReason

```ts
readonly stopReason: StopReason;
```

##### usage

```ts
readonly usage: ModelUsage;
```

***

### ModelResponseFailedPayload

**`Stable`**

The stream broke. Carries the partial output, unlike its completed sibling.

The asymmetry is the point. On success the output is a message, so the event
points at it. On failure there may be no message — a stale head loses the
race — and this event is then the only record that any of it existed.

#### Extends

- [`Failure`](#failure)

#### Properties

##### code

```ts
readonly code: string;
```

Stable and machine-readable. `stale-head`, `over-hard-limit`, `unresolvable-ref`.

###### Inherited from

[`Failure`](#failure).[`code`](#code)

##### deltaCount

```ts
readonly deltaCount: number;
```

##### firstTokenAt?

```ts
readonly firstTokenAt?: number;
```

##### lastTokenAt?

```ts
readonly lastTokenAt?: number;
```

##### message

```ts
readonly message: string;
```

For a human. Never parsed.

###### Inherited from

[`Failure`](#failure).[`message`](#message-1)

##### parts

```ts
readonly parts: readonly ContentPart[];
```

##### retriable?

```ts
readonly retriable?: boolean;
```

###### Inherited from

[`Failure`](#failure).[`retriable`](#retriable)

##### retries?

```ts
readonly retries?: number;
```

Attempts that failed and were retried before this one. Absent means none.

##### usage?

```ts
readonly usage?: ModelUsage;
```

***

### ModelRetryNotice

**`Stable`**

One failed attempt the adapter chose to retry.

Reported just before the wait begins, never awaited. The final failure is
not one of these. It arrives as a [ModelStreamError](run/advanced.md#modelstreamerror) instead.

#### Properties

##### attempt

```ts
readonly attempt: number;
```

1-based. The attempt that failed. The retry will be attempt + 1.

##### code

```ts
readonly code: string;
```

Same vocabulary as [ModelStreamError.code](run/advanced.md#code-1). Stable and machine-readable.

##### delayMs

```ts
readonly delayMs: number;
```

How long the adapter will actually wait before the next attempt.

##### message

```ts
readonly message: string;
```

For a human. Never parsed.

##### retryAfterMs?

```ts
readonly retryAfterMs?: number;
```

How long the provider asked us to wait, read off its retry-after headers.

##### status?

```ts
readonly status?: number;
```

HTTP status, where the provider gave one. Absent on a connection error.

***

### ModelSettings

**`Stable`**

Model settings, recorded on `context.assembled` as explainability inputs and
carried into the request body. Every one of them changes the bytes, so every
one of them is part of the recipe.

#### Properties

##### effort?

```ts
readonly effort?: Effort;
```

##### maxOutputTokens

```ts
readonly maxOutputTokens: number;
```

##### providerOptions?

```ts
readonly providerOptions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
```

Settings only one provider has, keyed by provider id, such as
`{ openai: { text: { verbosity: 'low' } } }`. Inside, the names and values
are the provider's own, and the renderer adds them to the request body.

A renderer reads only its own provider's options, so one block of settings
can serve steps on different providers. An option that names something
Whorl controls, such as the messages or a setting above, fails the step
before any call. The provider judges everything else.

They are recorded in the log as they are written here, so never put a
credential in one.

##### stopSequences?

```ts
readonly stopSequences?: readonly string[];
```

##### temperature?

```ts
readonly temperature?: number;
```

##### thinking?

```ts
readonly thinking?: "off";
```

`off` asks the model not to think before it answers. Left out, each
renderer applies its own default, and says what it is.

A short step is where this matters. A step with a small output ceiling can
spend that ceiling thinking and stop before it writes any text, and a
larger ceiling only makes that rarer and dearer. `effort` still applies
with thinking off, because it also shapes how long the answer runs.

##### topP?

```ts
readonly topP?: number;
```

***

### ModelUsage

**`Stable`**

The usage a model call reported, normalized for Whorl, plus the provider's own object.

#### Properties

##### normalized

```ts
readonly normalized: NormalizedUsage;
```

##### provider

```ts
readonly provider: unknown;
```

The provider's own object, verbatim. The framework never reads it.

***

### NormalizedUsage

**`Stable`**

Token counts every provider is expected to report, normalized to one shape
so cost and metrics code never has to branch per provider.

Each adapter translates its provider's numbers into these meanings, and the
framework only stores and adds them. The input side splits into three counts
that never overlap, so their sum is everything the request sent and each one
can carry its own price.

#### Properties

##### cacheReadTokens?

```ts
readonly cacheReadTokens?: number;
```

Input the provider read from its cache.

##### cacheWriteTokens?

```ts
readonly cacheWriteTokens?: number;
```

Input the provider wrote to its cache for a later request to read.

##### inputTokens

```ts
readonly inputTokens: number;
```

Input the provider neither read from its cache nor wrote to it. A provider
that counts cached tokens inside its own input figure has them taken out
by its adapter.

##### outputTokens

```ts
readonly outputTokens: number;
```

Everything the model wrote, reasoning included.

##### reasoningTokens?

```ts
readonly reasoningTokens?: number;
```

The part of `outputTokens` the model spent reasoning. Left out by a
provider that does not report it apart. It is never priced on its own,
because `outputTokens` already holds it.

***

### OfferedTool

**`Stable`**

The slice of a tool declaration that enters the request.

Everything here is bytes: the renderer writes every field into the payload,
so every field is covered by `renderedHash`, and every field is what
`context.assembled` states when it records the tools. The rest never reaches
the provider — the effect flags on the declaration, and the matching fields
and miss policies in the opt-in eval spec beside it — so it belongs to
`@rharvey/whorl/tools` and not here.

#### Properties

##### description

```ts
readonly description: string;
```

##### inputSchema

```ts
readonly inputSchema: Readonly<Record<string, unknown>>;
```

##### name

```ts
readonly name: string;
```

##### strict?

```ts
readonly strict?: boolean;
```

When true, the provider must make every call's arguments match
`inputSchema`. A renderer writes it only when true, and the record states
it only when true, so a tool that never asked states and sends the same
bytes it always did.

***

### PartialResponse

**`Stable`**

What arrived before the stream broke. Enough to write an honest partial record.

#### Extended by

- [`ModelResponse`](#modelresponse)

#### Properties

##### deltaCount

```ts
readonly deltaCount: number;
```

##### firstTokenAt?

```ts
readonly firstTokenAt?: number;
```

##### lastTokenAt?

```ts
readonly lastTokenAt?: number;
```

##### parts

```ts
readonly parts: readonly ContentPart[];
```

##### toolCalls?

```ts
readonly toolCalls?: readonly ToolCall[];
```

The calls the model asked for, whole or not.

On a partial response these may hold arguments whose JSON never finished.
That is deliberate: a half-asked question is still something the model did,
and dropping it here would leave the tree unable to say so. The policy is
what decides what to do with one.

##### usage?

```ts
readonly usage?: ModelUsage;
```

***

### PriorStatement

**`Stable`**

What a pointer needs to point back at an earlier full statement.

#### Properties

##### hash

```ts
readonly hash: `${string}:${string}`;
```

##### seq

```ts
readonly seq: number;
```

The `seq` of the event that carried the value.

##### stepIndex

```ts
readonly stepIndex: number;
```

Which step wrote it, which is what the restatement cadence counts from.

***

### PriorStatements

**`Stable`**

One entry per restated field, keyed the way the recipe keys them.

#### Properties

##### skills?

```ts
readonly skills?: PriorStatement;
```

##### slots?

```ts
readonly slots?: PriorStatement;
```

##### systemPrompt?

```ts
readonly systemPrompt?: PriorStatement;
```

##### tools?

```ts
readonly tools?: PriorStatement;
```

***

### ProposalHook

**`Stable`**

A hook: host code that runs before each step and may propose changes to slots.

#### Properties

##### bestEffort?

```ts
readonly bestEffort?: boolean;
```

When `true`, a throw from `run` is recorded as a `proposal-hook-skipped`
deviation instead of failing the step. Absent (or `false`) means a throw
fails the step, the same as a throw from `AssemblyPolicy.decide`.

##### id

```ts
readonly id: string;
```

Stable across versions. Identifies this hook on `context.assembled.proposalHookVersions`.

##### version

```ts
readonly version: string;
```

Lands beside `id` on `proposalHookVersions`. Bump for any change to what this hook does.

#### Methods

##### run()

```ts
run(ctx): Promise<void>;
```

###### Parameters

###### ctx

[`ProposalHookContext`](#proposalhookcontext)

###### Returns

`Promise`\<`void`\>

***

### ProposalHookContext

**`Stable`**

Everything a hook invocation sees and can do. Read-only beyond its
methods — there is deliberately no way to reach the blocks assembly is
about to build, only to leave something on the path for the *next* assembly
to find.

#### Type Parameters

##### HostContext

`HostContext` = `unknown`

#### Properties

##### assembledAt

```ts
readonly assembledAt: number;
```

The clock value this step is using. A hook that needs "now" reads this, not the wall clock.

##### compact?

```ts
readonly compact?: (request) => Promise<CompactionOutcome>;
```

Triggers compaction of a range: a real sub-run that summarizes it, with
`context.compacted` recorded on the parent's stream when it succeeds.
Absent on the context `createProposalEmitter` builds in isolation (e.g.
in tests) — the loop is what constructs this, from whatever's already
open, and attaches it before a hook actually runs. See `compactRange`.

###### Parameters

###### request

[`CompactionRangeRequest`](#compactionrangerequest)

###### Returns

`Promise`\<[`CompactionOutcome`](#compactionoutcome)\>

##### host

```ts
readonly host: HostContext;
```

The value the host passed for this turn as `hostContext`. `undefined`
when the host passed none. Whorl never writes it to the log.

##### path

```ts
readonly path: readonly MessageNode[];
```

Root to head, oldest first, as of the moment this hook started.

##### progress

```ts
readonly progress: (data) => void;
```

Tells the clients on this conversation what the hook is doing, such as
`progress({ label: 'Loading your notes' })`. Works as `progress` on a tool's
context does, and does nothing once the hook has ended.

###### Parameters

###### data

[`JsonValue`](events.md#jsonvalue)

###### Returns

`void`

##### runId

```ts
readonly runId: RunId;
```

The run this step belongs to. A resumed run keeps the id it started with.

##### scope

```ts
readonly scope: ConversationScope;
```

The tenant and conversation the run belongs to. A host's hooks are shared
by every turn it runs, for every tenant, so this is how a hook knows whose
data to read.

##### stepIndex

```ts
readonly stepIndex: number;
```

0-based, the same step index the assembly this hook precedes will carry.

#### Methods

##### appendMessage()

```ts
appendMessage(draft): Promise<ApplyResult>;
```

Appends a message under the current head — a hook's own escape hatch beyond a slot write.

###### Parameters

###### draft

[`MessageDraft`](conversation.md#messagedraft)

###### Returns

`Promise`\<[`ApplyResult`](conversation.md#applyresult)\>

##### propose()

```ts
propose(operation): Promise<AppendSlotOperationResult>;
```

Writes one slot operation, checked and recorded the same way a direct write is.

###### Parameters

###### operation

[`SlotOperation`](slots.md#slotoperation)

###### Returns

`Promise`\<[`AppendSlotOperationResult`](#appendslotoperationresult)\>

***

### ProposalHookRegistry

**`Stable`**

The hooks an agent runs, in order.

#### Properties

##### hooks

```ts
readonly hooks: readonly ProposalHook[];
```

***

### ProposalHookVersion

**`Stable`**

Which pre-assembly hooks ran this step, and which event(s) each one
produced.

`emittedEventIds` names every event a hook's own calls to `propose`/
`appendMessage` produced — a denied `context.state.denied` included, since
that is exactly what a reader wants traceable back to the hook that tried
it.

#### Properties

##### emittedEventIds

```ts
readonly emittedEventIds: readonly EventId[];
```

##### hookId

```ts
readonly hookId: string;
```

##### hookVersion

```ts
readonly hookVersion: string;
```

***

### ProviderRequest

**`Stable`**

The finished request for one model call: the exact bytes sent, plus the model
and settings they were built for.

#### Properties

##### body

```ts
readonly body: Uint8Array;
```

The exact bytes sent. `renderedHash` covers these and nothing else.

##### model

```ts
readonly model: string;
```

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

##### providerId

```ts
readonly providerId: string;
```

##### rendererVersion

```ts
readonly rendererVersion: string;
```

***

### RecoveredCall

**`Stable`**

One unfinished call in a `run.recovered` event.

#### Properties

##### action

```ts
readonly action: RecoveredCallAction;
```

##### name

```ts
readonly name: string;
```

##### reconciliation

```ts
readonly reconciliation: "retry" | "unknown-outcome" | "re-execute";
```

What the call's recorded declaration says about running it again.

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

***

### RecoveredRun

**`Stable`**

One run recovery found left open, and what it did.

#### Properties

##### abandoned?

```ts
readonly abandoned?: AbandonedRequest;
```

The request recovery closed, when one was still open.

##### action

```ts
readonly action: "ended" | "carried-on";
```

##### calls

```ts
readonly calls: readonly RecoveredCall[];
```

Each call that had started and never finished, and what recovery did with it.

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set when the run is a sub-run, such as a compaction or a tool's own model call.

##### result?

```ts
readonly result?: TurnResult;
```

How the run ended after recovery carried it on.

##### runId

```ts
readonly runId: RunId;
```

***

### RecoverRunsRequest

**`Stable`**

Settings for `recoverRuns`.

#### Properties

##### carryOn?

```ts
readonly carryOn?: CarryOn;
```

Carry on the conversation's active run instead of ending it. Every other
run, and every sub-run, is ended either way.

##### context

```ts
readonly context: CommandContext;
```

Who is recovering. Each run's events name the event they follow as their cause.

##### conversation

```ts
readonly conversation: ConversationWriter;
```

The conversation's writer, which the starting host has just opened.

##### driver

```ts
readonly driver: StorageDriver;
```

##### notifier?

```ts
readonly notifier?: LogNotifier;
```

***

### RenderedData

**`Stable`**

Slot content, already wrapped in the tag that marks it as data.

Slot content can be written by a user or pulled from a file, so rendering it
as plain text would let whatever it says pass for instructions. The policy
wraps each member in a tag that names its source and says how far it is
trusted, and escapes anything in the content that would forge a tag.
`text` is the result, and a renderer sends it as it stands. So the text a
developer reads in the record and the dev tools is the text the model reads.

`source` and `trust` repeat what the tag already says, for a renderer that
wants to send data through a different channel of its provider's API.
`source` is the member's key, or the slot's name for a member with none.
`trust` is `external` for content the host cannot vouch for and `host` for
content it wrote itself.

#### Properties

##### kind

```ts
readonly kind: "data";
```

##### source

```ts
readonly source: string;
```

##### text

```ts
readonly text: string;
```

##### trust

```ts
readonly trust: SlotTrust;
```

***

### RenderedMedia

**`Stable`**

An image or a file the model should see, with its bytes.

The policy reads the bytes from the conversation's blob store before it
decides, so a renderer writes them into the request as they stand. Each
renderer writes its provider's own shape, and refuses a media type its
provider cannot take with an `AssemblyError` whose code is
`unsupported-media`, before any call goes out.

Text files never arrive as this part. The policy sends them as text, which
every provider takes.

#### Properties

##### bytes

```ts
readonly bytes: number;
```

The size of the bytes before encoding.

##### data

```ts
readonly data: string;
```

The bytes, base64-encoded.

##### kind

```ts
readonly kind: "media";
```

##### mediaType

```ts
readonly mediaType: string;
```

Such as `image/png` or `application/pdf`.

##### name?

```ts
readonly name?: string;
```

The file name, when the content arrived as a file.

***

### RenderedSlot

**`Stable`**

One declared slot's active members at assembly time.

#### Properties

##### members

```ts
readonly members: readonly RenderedSlotMember[];
```

##### position?

```ts
readonly position?: SlotBlockPosition;
```

Present only for a slot that went on the other side of the transcript from
the record's `slotBlockPosition`, because it declared a position of its
own. Absent means the slot went where `slotBlockPosition` says, which is
also every record written before the field existed.

##### slot

```ts
readonly slot: string;
```

##### trust?

```ts
readonly trust?: "host";
```

Present only for a slot the host vouches for, because its members go out
in a different tag. Absent means `external`, which is also every record
written before the field existed.

***

### RenderedSlotMember

**`Stable`**

One member of a slot, as it was pinned, in the order it was rendered.

#### Properties

##### key?

```ts
readonly key?: string;
```

Present for a "set" slot's member; absent for a "register" slot's one value.

##### member

```ts
readonly member: RecordedSlotMember;
```

***

### RenderedText

**`Stable`**

One part of a block, after the decide pass has resolved it.

This variant holds text. A `ref` part that no resolver turned into content
fails the step. Rendering it as a placeholder would send the model something
that only looks like the content.

#### Properties

##### kind

```ts
readonly kind: "text";
```

##### text

```ts
readonly text: string;
```

***

### RenderedToolCall

**`Stable`**

A call the assistant asked for, on its way back out to the provider.

#### Properties

##### arguments

```ts
readonly arguments: string;
```

The arguments as JSON text, exactly as the model produced them.

Text, not a parsed object. Re-serializing a parse would reorder keys, and
`renderedHash` covers the bytes — so the round trip has to be the identity
function or reconstruction stops matching.

##### kind

```ts
readonly kind: "tool-call";
```

##### name

```ts
readonly name: string;
```

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

***

### RenderedToolResult

**`Stable`**

A tool's answer, paired back to the call it answers.

#### Properties

##### content

```ts
readonly content: string;
```

##### isError

```ts
readonly isError: boolean;
```

##### kind

```ts
readonly kind: "tool-result";
```

##### media?

```ts
readonly media?: readonly RenderedMedia[];
```

Images and files the tool returned, in order, sent with the result. Absent
when it returned none, so a result of text alone renders as it always has.

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

***

### Renderer

**`Stable`**

Pure, and it stays pure. No clock, no entropy, no network, no environment —
everything that varies arrives in [RenderInput](#renderinput), which is what makes
re-rendering a historical request a function call.

#### Properties

##### providerId

```ts
readonly providerId: string;
```

##### version

```ts
readonly version: string;
```

Lands on `context.assembled` as `rendererVersion`. Bump it for any byte-visible change.

#### Methods

##### render()

```ts
render(input): ProviderRequest;
```

###### Parameters

###### input

[`RenderInput`](#renderinput)

###### Returns

[`ProviderRequest`](#providerrequest)

***

### RenderInput

**`Stable`**

Everything a renderer needs, and nothing that would let it call anyone.

#### Properties

##### blocks

```ts
readonly blocks: readonly Block[];
```

##### model

```ts
readonly model: string;
```

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

##### replySchema?

```ts
readonly replySchema?: Readonly<Record<string, unknown>>;
```

The JSON Schema the step's reply must match. Absent means the reply is
free text, and a renderer writes no format field at all, so a request
with no schema keeps the bytes it had before the field existed.

##### toolChoice?

```ts
readonly toolChoice?: ToolChoice;
```

What the step allows the model to do with the tools. Absent means the host
said nothing, and a renderer then writes no tool-choice field at all. A
request that says nothing and a request that says `auto` out loud are
different bytes, so the two stay apart here.

##### tools

```ts
readonly tools: readonly OfferedTool[];
```

The tools the request offers, in the order the host declared them.

Order is part of the bytes, so it is the host's to fix and not the
renderer's to sort. Empty means the request offers none, and a renderer
writes no `tools` key at all rather than an empty array — an empty array is
still bytes. A full `ToolDeclaration` satisfies the shape, which is what a
live turn passes; a reconstructor passes the `OfferedTool[]` it read off
the record.

***

### ResolvedConfig

**`Stable`**

The same config with every default filled in and no optional keys.

`exactOptionalPropertyTypes` is on, so "absent" and "present and undefined"
are different types, and code that reads config should not have to care which
one it got.

#### Properties

##### budgetLimit

```ts
readonly budgetLimit: number;
```

##### dataNotice

```ts
readonly dataNotice: boolean;
```

##### defaultSuspensionTimeoutMs

```ts
readonly defaultSuspensionTimeoutMs: number | undefined;
```

##### estimator

```ts
readonly estimator: Estimator;
```

##### headroom

```ts
readonly headroom: number;
```

##### includeDate

```ts
readonly includeDate: boolean;
```

##### includeInterrupted

```ts
readonly includeInterrupted: boolean;
```

##### keepNewestResults

```ts
readonly keepNewestResults: ReadonlyMap<string, number>;
```

Each declared tool's `keepNewestResults`, by tool name, for the tools that
set one. The `load_skill` entry counts the skills a person called as well,
and is there whenever the agent's skills have a limit.

Read from every tool the run declares, once, before any step narrows the
offered tools. A step that does not offer a tool still keeps that tool's
earlier results, because the results are already in the conversation.

##### maxSteps

```ts
readonly maxSteps: number;
```

##### modelCallTimeoutMs

```ts
readonly modelCallTimeoutMs: number | undefined;
```

##### placementPolicy

```ts
readonly placementPolicy: PlacementPolicy;
```

##### restatementSteps

```ts
readonly restatementSteps: RestatementSteps;
```

##### skills

```ts
readonly skills: readonly SkillCatalogEntry[];
```

Empty when the agent declares no skills.

##### slotBlockPosition

```ts
readonly slotBlockPosition: SlotBlockPosition;
```

##### systemPrompt

```ts
readonly systemPrompt: Required<SystemPrompt> | undefined;
```

Its version is always filled in, from the text when the host gave none.

##### toolConcurrency

```ts
readonly toolConcurrency: number;
```

##### tools

```ts
readonly tools: readonly ToolDeclaration[];
```

##### toolTimeoutMs

```ts
readonly toolTimeoutMs: number | undefined;
```

##### turnTimeoutMs

```ts
readonly turnTimeoutMs: number | undefined;
```

***

### ResolvedSlot

**`Stable`**

One slot with its members resolved to content, ready to render into the model's context.

#### Properties

##### budgetEviction?

```ts
readonly budgetEviction?: SlotBudgetEviction;
```

Set when the slot holds more members than its declared budget renders.

##### memberRenderer?

```ts
readonly memberRenderer?: MemberRenderer;
```

The declaration's own way of turning each member into text, copied here so
`decide` never has to hold the declaration.

Absent when the slot declares none, which means the member's content goes
out as it stands.

##### members

```ts
readonly members: readonly ResolvedSlotMember[];
```

In render order. Empty means the slot has nothing in it right now.

##### position?

```ts
readonly position?: SlotPosition;
```

The declaration's position, copied here for the same reason. Absent means
the agent's `slotBlockPosition` decides.

##### slot

```ts
readonly slot: string;
```

##### trust?

```ts
readonly trust?: SlotTrust;
```

The declaration's trust, copied here for the same reason. Absent means
`external`, the same default the declaration has.

***

### ResolvedSlotMember

**`Stable`**

One member of a slot, ready to render.

#### Properties

##### content

```ts
readonly content: ContentPart;
```

The text (or other content) to show the model. Always the fresh resolver output, even when it drifted.

##### drift?

```ts
readonly drift?: SlotMemberDrift;
```

Set when the resolver's output no longer matches the pin. See `SlotMemberDriftedDeviation`.

##### key?

```ts
readonly key?: string;
```

Present for a "set" slot's member; absent for a "register" slot's single value.

##### pin

```ts
readonly pin: RecordedSlotMember;
```

What to record on `context.assembled` for this member — the pin as written, unchanged by drift.

##### resolverVersion?

```ts
readonly resolverVersion?: string;
```

`id@version` of the resolver that produced `content`. Absent for a `value` member — no resolver ran.

***

### Resolver

**`Stable`**

Turns a reference stored in a slot into the content the model sees. A host
registers one resolver for each kind of reference it stores.

#### Properties

##### id

```ts
readonly id: string;
```

Matches a slot declaration's `resolver` field.

##### version

```ts
readonly version: string;
```

Combined with `id` as `id@version` on `context.assembled`'s `resolverVersions`. Bump for any output change.

#### Methods

##### resolve()

```ts
resolve(
   ref, 
   versionId, 
   context
): Promise<ContentPart>;
```

The content must depend on `ref` and `versionId` alone.

###### Parameters

###### ref

`string`

###### versionId

`string`

###### context

[`ResolverContext`](#resolvercontext)

###### Returns

`Promise`\<[`ContentPart`](events.md#contentpart)\>

***

### ResolverContext

**`Stable`**

What a resolver is given beside the reference.

#### Properties

##### progress

```ts
readonly progress: (data) => void;
```

Tells the clients on this conversation what the resolver is doing, such as
`progress({ label: 'Loading your plan' })`. Works as `progress` on a
tool's context does. Does nothing outside a turn, such as when the host
writes a slot itself or the dev tools read one back.

###### Parameters

###### data

[`JsonValue`](events.md#jsonvalue)

###### Returns

`void`

***

### ResolverRegistry

**`Stable`**

Looks a resolver up by the id a slot declaration names.

#### Methods

##### get()

```ts
get(id): Resolver | undefined;
```

###### Parameters

###### id

`string`

###### Returns

[`Resolver`](#resolver) \| `undefined`

***

### RestatedBlob

**`Stable`**

A full statement whose value went to the conversation's blob store instead of
into the event.

This is still a full statement — a pointer may name it, and the cadence
counts from it. What it does not do is carry the bytes, which is the point: a
pointer amortizes a big value across the steps of one run, and a blob
amortizes it across every run in the conversation, because a pointer's `seq`
only means anything inside one run's stream.

The blob holds `JSON.stringify(value)` as UTF-8 and is addressed by the hash
of those bytes. That is one rule for every restated field, which is what lets
the code that writes these stay as field-agnostic as the code that reads
them. `hash` beside it is the field's own hash, unchanged and computed the
way that field always computes it, so a pointer still checks against it
without anyone fetching anything.

#### Properties

##### hash

```ts
readonly hash: `${string}:${string}`;
```

##### uri

```ts
readonly uri: string;
```

Where the value went. See `StorageDriver.readBlob`.

***

### RestatedPointer

**`Stable`**

Points back at the event on this stream that last stated the value in full.

#### Properties

##### hash

```ts
readonly hash: `${string}:${string}`;
```

##### seq

```ts
readonly seq: number;
```

The `seq`, on this same stream, of the event carrying the last full statement.

***

### RestatedValue

**`Stable`**

A recipe field too big to write on every step.

Stated in full — the value and its hash — on the first step of a run, on
every change, and again on the cadence [RestatementSteps](#restatementsteps-3) sets for it.
On the steps in between it is a pointer: the same hash, plus the `seq` of the
event that last stated it. One hop, and no further, because a pointer always
names a full statement.

One shape for every such field, so the policy, the loop, and every reader
handle all of them with the same two rules. The hash rides the full statement
as well as the pointer on purpose: it is what lets the loop track "last full
statement" without knowing how any particular field is hashed, and what lets
a reader check a pointer against the statement it names instead of trusting
the join.

#### Type Parameters

##### T

`T`

#### Properties

##### hash

```ts
readonly hash: `${string}:${string}`;
```

##### value

```ts
readonly value: T;
```

***

### RestatementSteps

**`Stable`**

How often each restated field is stated in full on steps where it has not
changed.

One key per field rather than one shared number: a host with a 200-byte
prompt and forty tools and a host with a 60KB prompt and no tools want
opposite cadences. And one object rather than one payload field per knob, so
the next restated field is a key here, not another piece of permanent
top-level surface.

#### Properties

##### slots

```ts
readonly slots: number;
```

##### systemPrompt

```ts
readonly systemPrompt: number;
```

##### tools

```ts
readonly tools: number;
```

***

### ResumeTurnRequest

**`Stable`**

Everything `runTurn` takes, minus the two fields resuming makes required or
meaningless: `runId` (there is no "mint one" case here) and `eval` (what the
run is an eval of was written down when it started, and `run.started` is not
written again).

`fulfiller` does carry over, and has to: a resumed run takes more steps, and
a tool call on one of those steps is answered the same way as a call on any
other step.

#### Extends

- `Omit`\<[`TurnRequest`](#turnrequest), `"runId"` \| `"eval"`\>

#### Properties

##### adapter

```ts
readonly adapter: ModelAdapter;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`adapter`](#adapter-3)

##### agent?

```ts
readonly agent?: string;
```

The name of the agent this run is, written on `run.started`. A run for a
conversation bound to another agent is refused before anything is
written, with the code `other-agent`. A conversation with no binding takes
any agent, because the host decides what an unbound conversation counts as.

###### Inherited from

[`TurnRequest`](#turnrequest).[`agent`](#agent-3)

##### assembly

```ts
readonly assembly: AssemblyConfig;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`assembly`](#assembly-2)

##### blobStatementsOver?

```ts
readonly blobStatementsOver?: number;
```

Write a restated field's full statement to the conversation's blob store
when its recorded value is larger than this many bytes. Unset means never,
which is what every run got before this existed. A request body a tool's
model call sends follows the same cutoff.

What it buys is repetition across runs. A pointer amortizes a big value
within one run, and no further — its `seq` only means anything inside one
stream — so a conversation of many short turns writes the whole system
prompt once per turn. Past the cutoff it writes a hash and a uri instead,
and the blob is stored once for the conversation however many runs name it.

The cost is that reading such a record needs a second fetch, and that the
blob lives as long as the conversation does. Below the cutoff nothing
changes: the value stays in the event, where one read finds it.

###### Inherited from

[`TurnRequest`](#turnrequest).[`blobStatementsOver`](#blobstatementsover-2)

##### context

```ts
readonly context: CommandContext;
```

`causedBy` is where the chain starts — for a normal turn, the user's message.

###### Inherited from

[`TurnRequest`](#turnrequest).[`context`](#context-2)

##### conversation

```ts
readonly conversation: ConversationWriter;
```

Borrowed, never opened here. Opening a second handle would take over from it.

###### Inherited from

[`TurnRequest`](#turnrequest).[`conversation`](#conversation-2)

##### decision?

```ts
readonly decision?: ToolCallDecision;
```

A person's answer, for a run that waits for approval of a call. A yes
runs the call here, and a no hands the model an error result that says
the call was declined. Give this or [result](#result-1), never both.

##### driver

```ts
readonly driver: StorageDriver;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`driver`](#driver-2)

##### fulfiller?

```ts
readonly fulfiller?: ToolFulfiller;
```

Answers every tool call in place of the registry, and is what makes this
run a replay of a recorded one. Absent for every normal turn.

A tool that changes the world cannot run while this is set: the line that
calls a handler sits in a branch this one returns before.

###### Inherited from

[`TurnRequest`](#turnrequest).[`fulfiller`](#fulfiller-2)

##### ~~guardrail?~~

```ts
readonly guardrail?: Guardrail;
```

###### Deprecated

Use `guardrails`. A single check is read as a list of one.

###### Inherited from

[`TurnRequest`](#turnrequest).[`guardrail`](#guardrail-3)

##### guardrails?

```ts
readonly guardrails?: readonly Guardrail[];
```

Checks each covered step's final text before the client sees it or the
conversation stores it, in the order listed, and writes
`guardrail.evaluated` for every check asked. Absent or empty means no step
is checked and every text streams as it arrives.

###### Inherited from

[`TurnRequest`](#turnrequest).[`guardrails`](#guardrails-2)

##### hooks?

```ts
readonly hooks?: ProposalHookRegistry;
```

Pre-assembly hooks, run in declared order before every step's `decide`. Defaults to none.

###### Inherited from

[`TurnRequest`](#turnrequest).[`hooks`](#hooks-3)

##### hostContext?

```ts
readonly hostContext?: unknown;
```

A value from the host for this turn, such as a database handle or the
signed-in user's record. Every tool handler, hook and guardrail receives
it as `host`. Whorl never writes it to the log, so a resume must pass it
again.

###### Inherited from

[`TurnRequest`](#turnrequest).[`hostContext`](#hostcontext-4)

##### model

```ts
readonly model: string;
```

The model every step calls, unless [stepSettings](#stepsettings-3) picks others for that step.

###### Inherited from

[`TurnRequest`](#turnrequest).[`model`](#model-9)

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

The model settings every step uses, unless [stepSettings](#stepsettings-3) picks others for that step.

###### Inherited from

[`TurnRequest`](#turnrequest).[`modelSettings`](#modelsettings-8)

##### notifier?

```ts
readonly notifier?: LogNotifier;
```

Poked as the run's events flush, so live readers in this process learn at once.

###### Inherited from

[`TurnRequest`](#turnrequest).[`notifier`](#notifier-3)

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timestamps. Defaults to `Date.now`.

###### Returns

`number`

###### Inherited from

[`TurnRequest`](#turnrequest).[`now`](#now-3)

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-agent run — a compaction's own summarization turn, from `compactRange`. Absent for a normal turn.

###### Inherited from

[`TurnRequest`](#turnrequest).[`parentRunId`](#parentrunid-4)

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

Decides what each step's request holds. Defaults to `DEFAULT_POLICY`. A
replay of a run has to use the policy that ran it, or the rebuilt request
will not match the recorded one.

###### Inherited from

[`TurnRequest`](#turnrequest).[`policy`](#policy-2)

##### renderer

```ts
readonly renderer: Renderer;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`renderer`](#renderer-4)

##### replyRetries?

```ts
readonly replyRetries?: number;
```

How many times a run may ask the model to write a reply again after it
missed the reply schema, each time with a note that says what was wrong.
Defaults to 0, so the first miss fails the turn. A refusal is never
retried.

###### Inherited from

[`TurnRequest`](#turnrequest).[`replyRetries`](#replyretries-2)

##### replySchema?

```ts
readonly replySchema?: ReplySchema;
```

The shape every step's reply must take, as JSON, unless
[stepSettings](#stepsettings-3) sets another for a step. Each renderer sends it with
its provider's own field, the step's text reaches clients whole once
checked, and the parsed value comes back as `reply`. A reply that misses
fails the turn with `reply-invalid`, or `reply-refused` when the model
refused. Absent means free text.

###### Inherited from

[`TurnRequest`](#turnrequest).[`replySchema`](#replyschema-5)

##### result?

```ts
readonly result?: Omit<ToolResult, "slots">;
```

What the client got back, for a run that waits for a client-side tool's
result. `isError` covers a refusal — that is a completion, not a failure.
Give this or [decision](#decision-1), never both.

A client cannot write slots, so the result has no `slots`. A slot's
permissions are checked against who chose the change, and a client
answering for the model is neither the model nor the host.

##### runId

```ts
readonly runId: RunId;
```

The run to resume.

##### signal?

```ts
readonly signal?: AbortSignal;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`signal`](#signal-4)

##### sink?

```ts
readonly sink?: TransientSink;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`sink`](#sink-3)

##### slots?

```ts
readonly slots?: object;
```

The run's declared slots, if it has any, and the resolvers their `ref` members need.

###### declarations

```ts
readonly declarations: readonly SlotDeclaration[];
```

###### resolvers?

```ts
readonly resolvers?: ResolverRegistry;
```

###### Inherited from

[`TurnRequest`](#turnrequest).[`slots`](#slots-7)

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

Picks the model, its settings and the tool choice for one step. Asked once
per step, after the hooks and before assembly. Absent means every step
runs with `model` and `modelSettings` and says nothing about tool choice.

`resumeTurn` asks the same function for the steps after a suspension, with
a context rebuilt from the log, so a host passes the same function to both.

###### Inherited from

[`TurnRequest`](#turnrequest).[`stepSettings`](#stepsettings-3)

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

The suspended call this answers.

##### tools?

```ts
readonly tools?: ToolRegistry;
```

The handlers behind the declarations.

When `assembly.tools` is left out, the registry's declarations are what the
request offers — which is the shape a host wants nine times in ten. Setting
both is for a host that offers a tool it cannot run here, such as a
client-side one.

###### Inherited from

[`TurnRequest`](#turnrequest).[`tools`](#tools-10)

***

### RunCancelledPayload

**`Stable`**

Cancelled part-way. Carries the partial output, because the transient channel
that streamed it is allowed to have dropped every delta.

The usage and timing fields are the same three `model.response.failed`
carries, and for the same reason: work that was paid for before someone
pressed stop still cost money, and this event is the only durable record of
it. They are optional because a provider that reports nothing is a real
answer. Nothing writes a `run.cancelled` yet — cancellation surfaces today as
`model.response.failed` plus `run.failed` — so these went in while the
payload was still free to change.

#### Properties

##### deltaCount

```ts
readonly deltaCount: number;
```

##### firstTokenAt?

```ts
readonly firstTokenAt?: number;
```

##### lastTokenAt?

```ts
readonly lastTokenAt?: number;
```

##### parts

```ts
readonly parts: readonly ContentPart[];
```

##### usage?

```ts
readonly usage?: ModelUsage;
```

***

### RunCompletedPayload

**`Stable`**

What a `run.completed` event carries.

#### Properties

##### endedBy?

```ts
readonly endedBy?: ToolCallId;
```

The tool call whose result ended the run, with text the host wrote. Absent
when a model's answer ended it, which is every run written before this
field existed, so the version stays at 1.

##### stepCount

```ts
readonly stepCount: number;
```

How many steps ran. Countable from the stream, stated so audit needs no join.

***

### RunPausedPayload

**`Stable`**

The run stopped and the process may exit, waiting on a client-side tool.

Every event up to and including this one is written to the log first, so
on resume the process can figure out where it left off just by reading the
log back. The tool call being waited on is identified by `refs.toolCallId`
(same as on `tool.call.started`), not repeated here.

#### Properties

##### head

```ts
readonly head: NodeId;
```

The conversation head as it stood when the run suspended — the assistant
node, or the last tool node appended before the suspending call, whichever
is later.

Resume submits this as `expectedHeadNodeId` on the tool node it appends.
Recording it here is what lets resume propose "continue from node X" from
the log alone, with no tree walk: if the user forked while suspended, this
no longer matches the tree's actual head, and the submission is rejected
the same way any other stale head is.

##### stepIndex

```ts
readonly stepIndex: number;
```

##### waitingFor?

```ts
readonly waitingFor?: PauseReason;
```

What the run waits for. `result` is a client-side tool's answer, after a
`tool.call.started`. `approval` is a person's decision on a call that has
not started. Left out on a log written before approvals existed, which
means `result`.

***

### RunProgressPayload

**`Stable`**

What host code said about the work it is doing for a run: a tool's handler,
a hook, a reply check or a resolver.

Advisory: unlike a delta, no later durable event repeats it. A reader may
show it and must not depend on it. The envelope carries a `toolCallId` only
when a tool's handler sent it.

#### Properties

##### data

```ts
readonly data: JsonValue;
```

What the code passed. The host and its client agree on its shape.

##### index

```ts
readonly index: number;
```

0-based across the run, whoever sent it, and gap-free as emitted. A gap
means one was dropped. A paused run counts from 0 again when it resumes.

***

### RunRecoveredPayload

**`Stable`**

What a `run.recovered` event carries: a later process found the run left
open by a process that ended, and either ended it or carried it on.

#### Properties

##### action

```ts
readonly action: "ended" | "carried-on";
```

`ended` when recovery closed the run, `carried-on` when it ran the rest of the turn.

##### calls

```ts
readonly calls: readonly RecoveredCall[];
```

Each call that had started and never finished, in the order the log started them.

##### stepIndex

```ts
readonly stepIndex: number;
```

The last step the log shows the run starting, or -1 for none.

***

### RunSourcedEval

**`Stable`**

An eval run that re-ran a recorded run.

`sourceConversationId` is required and is not spare: the source run's stream
and its blobs are addressed by conversation, and the eval run lives in a
conversation of its own, so its envelope names the wrong one. The tenant is
not recorded, because an eval run is always in the same tenant as the run it
re-ran and the envelope already says which one that is.

#### Extends

- `EvalProvenanceBase`

#### Properties

##### experimentRef?

```ts
readonly experimentRef?: string;
```

###### Inherited from

`EvalProvenanceBase.experimentRef`

##### sourceCaseRef?

```ts
readonly sourceCaseRef?: string;
```

Set when the recorded run was reached through a case rather than named directly.

##### sourceConversationId

```ts
readonly sourceConversationId: ConversationId;
```

##### sourceRunId

```ts
readonly sourceRunId: RunId;
```

##### trialIndex?

```ts
readonly trialIndex?: number;
```

###### Inherited from

`EvalProvenanceBase.trialIndex`

##### variantId?

```ts
readonly variantId?: string;
```

###### Inherited from

`EvalProvenanceBase.variantId`

***

### RunStartedPayload

**`Stable`**

What a `run.started` event carries.

#### Properties

##### agent?

```ts
readonly agent?: string;
```

The name of the agent that ran, when the host named one. A host running
several agents over one database names each, so metrics, audit and the dev
tools can tell their runs apart. Absent on every run written before the
field existed, and on a run whose host named no agent, so the version
stays at 1.

##### eval?

```ts
readonly eval?: EvalProvenance;
```

Nested as one object rather than several top-level fields, since they are
always read together and only mean anything as a set.

##### runKind

```ts
readonly runKind: RunKind;
```

***

### RunState

**`Stable`**

How far a run got, read back from its log. A resumed run uses it to pick up
where the old one stopped.

#### Properties

##### dangling

```ts
readonly dangling: readonly DanglingCall[];
```

##### finished

```ts
readonly finished: boolean;
```

True once `run.completed`, `run.failed`, or `run.cancelled` has landed.

##### lastStepIndex

```ts
readonly lastStepIndex: number;
```

The highest `stepIndex` a `step.started` announced, or -1 for none.

##### pausedFor

```ts
readonly pausedFor: PauseReason | undefined;
```

What the pause waits for, paired with [pausedToolCallId](#pausedtoolcallid): a
client-side tool's `result`, or a person's `approval` of a call that has
not started. A call waiting for approval is never in [dangling](#dangling),
because nothing about it started.

##### pausedHead

```ts
readonly pausedHead: NodeId | undefined;
```

The conversation head `run.paused` recorded, paired with
[pausedToolCallId](#pausedtoolcallid).

What resume submits as `expectedHeadNodeId` on the tool node it appends —
read back off the log rather than re-derived from the tree, so a fork
that happened while suspended is caught by the same stale-head check
every other command uses, not a bespoke comparison.

##### pausedStepId

```ts
readonly pausedStepId: StepId | undefined;
```

The `stepId` of the step `run.paused` interrupted, for `step.completed`'s refs.

##### pausedToolCallId

```ts
readonly pausedToolCallId: ToolCallId | undefined;
```

The call a `run.paused` is waiting on, if the most recent one is still
open.

A dangling call matching this id is a suspension awaiting a client
result, never a crash — pass 1's `retry`/`unknown-outcome`/`re-execute`
logic assumes a local handler to retry against, which a client-side call
has none of. A dangling call that does *not* match this id is a genuine
crash, and that logic applies to it unchanged.

##### runId

```ts
readonly runId: RunId;
```

***

### RunStatusChangedPayload

**`Stable`**

A run started, paused, or finished — mirrored onto the conversation stream.

The run's own lifecycle events live on the run stream, and a reader can only
find that stream if it already knows the run's id. A fresh client watching
just the conversation — a page that reloaded mid-run — has no way to learn
that id, so this marker restates the bare minimum on the stream every
subscriber already has. The run stream stays the source of truth for what
happened inside the run; this only says which run is active right now.

**Conversation-scoped**, like ToolCallExpired, and versioned
separately from [RUN\_EVENT\_VERSIONS](#run_event_versions) for the same reason.

#### Properties

##### runId

```ts
readonly runId: RunId;
```

The run this is about, since the envelope's `runId` is absent on this scope.

##### status

```ts
readonly status: "running" | "paused" | "finished";
```

`running` covers both a fresh start and a resume after a pause.

##### toolCallId?

```ts
readonly toolCallId?: ToolCallId;
```

Set when `status` is `paused`: the call the run is waiting on.

##### waitingFor?

```ts
readonly waitingFor?: PauseReason;
```

Set when `status` is `paused`: whether the run waits for a client-side
tool's `result` or for a person's `approval`. Left out on a log written
before approvals existed, which means `result`.

***

### RunWriterOptions

**`Stable`**

Settings for a [RunWriter](#runwriter).

#### Properties

##### notifier?

```ts
readonly notifier?: LogNotifier;
```

Poked after every flush, so live readers in this process learn at once.

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-agent run. Find children by index on this, never by scanning payloads.

##### runId?

```ts
readonly runId?: RunId;
```

Minted when absent. Supplied by a resumed run, or by a test that wants a fixed id.

##### sink?

```ts
readonly sink?: TransientSink;
```

***

### SendOptions

**`Stable`**

Callbacks for streamed output and retries, and a signal to cancel the call.

#### Properties

##### onDelta?

```ts
readonly onDelta?: (delta) => void;
```

Called as bytes arrive, never awaited. A slow consumer must not skew timing.

###### Parameters

###### delta

[`ModelDelta`](#modeldelta)

###### Returns

`void`

##### onRetry?

```ts
readonly onRetry?: (retry) => void;
```

Called once per failed attempt the adapter retries, never awaited.

###### Parameters

###### retry

[`ModelRetryNotice`](#modelretrynotice)

###### Returns

`void`

##### signal?

```ts
readonly signal?: AbortSignal;
```

***

### SkillCatalogEntry

**`Stable`**

One line of the catalog: what the model reads to decide whether to load a
skill. The skill's full text is not here. The model reads that only after it
asks.

#### Properties

##### calledBy?

```ts
readonly calledBy?: "person";
```

Set for a skill only a person can call. The catalog text leaves it out,
so the model never learns of it before it is called.

##### description

```ts
readonly description: string;
```

##### name

```ts
readonly name: string;
```

##### tools?

```ts
readonly tools?: readonly string[];
```

The names of the agent's tools that stay off until this skill is loaded.
Absent when the skill holds back no tool. The catalog line does not show
them, so the model learns of a tool only once it may call it.

***

### SlotBudgetEviction

**`Stable`**

What a slot's declared budget kept out of this step's prompt.

A count, not the keys. This is written to a permanent event on every step a
slot stays over, so its size must not grow with the slot: a thousand members
against a budget of twenty would put nine hundred and eighty names on every
step of every run. Which members those were is the oldest `evictedCount` of
the slot's membership at this step's head, so anyone folding the tree can
name them — the same fold a rebuild already has to do.

#### Properties

##### evictedCount

```ts
readonly evictedCount: number;
```

##### maxMembers

```ts
readonly maxMembers: number;
```

***

### SlotMemberDrift

**`Stable`**

The resolver's fresh output didn't match what was pinned when the member was written.

#### Properties

##### observedHash

```ts
readonly observedHash: `${string}:${string}`;
```

##### pinnedHash

```ts
readonly pinnedHash: `${string}:${string}`;
```

***

### Staged

**`Stable`**

An event the [RunWriter](#runwriter) has given a place in the log, with that place as `seq`.

#### Properties

##### event

```ts
readonly event: RunScopedEvent;
```

##### seq

```ts
readonly seq: number;
```

***

### StageRefs

**`Stable`**

Correlation the caller has to supply, because the writer cannot guess it.

#### Properties

##### stepId?

```ts
readonly stepId?: StepId;
```

##### toolCallId?

```ts
readonly toolCallId?: ToolCallId;
```

***

### StepContext

**`Stable`**

What the function is told about the step it is choosing for.

Everything here comes from the log, so `resumeTurn` hands the function the
same values after a suspension that the live loop would have. A function
that reads anything else, a clock or a counter of its own, gives a resumed
run different choices with nothing on the record to say why.

#### Properties

##### offeredTools

```ts
readonly offeredTools: readonly string[];
```

The names of the tools this step offers unless the function narrows
them, in the run's order. Every declared tool, less the ones a skill
holds back because it is not loaded. The same list `tools` may narrow.

##### path

```ts
readonly path: readonly MessageNode[];
```

Root to head, oldest first. The same path the step's assembly reads.

##### stepIndex

```ts
readonly stepIndex: number;
```

Which step of the run this is, counting from 0.

##### toolCalls

```ts
readonly toolCalls: readonly string[];
```

The name of every tool call this run has asked for so far, in order,
whatever became of it. One entry per `tool.call.requested` on the run's
stream, which is where `resumeTurn` rebuilds the list from. Empty on
step 0.

***

### StepFailedPayload

**`Stable`**

The payload of `step.failed`: why the step failed.

#### Extends

- [`Failure`](#failure)

#### Properties

##### code

```ts
readonly code: string;
```

Stable and machine-readable. `stale-head`, `over-hard-limit`, `unresolvable-ref`.

###### Inherited from

[`Failure`](#failure).[`code`](#code)

##### message

```ts
readonly message: string;
```

For a human. Never parsed.

###### Inherited from

[`Failure`](#failure).[`message`](#message-1)

##### retriable?

```ts
readonly retriable?: boolean;
```

###### Inherited from

[`Failure`](#failure).[`retriable`](#retriable)

##### stepIndex

```ts
readonly stepIndex: number;
```

***

### StepSettings

**`Stable`**

What a step may set. A field left out keeps the turn's own value.

#### Properties

##### model?

```ts
readonly model?: string;
```

##### modelSettings?

```ts
readonly modelSettings?: ModelSettings;
```

Replaces the turn's `modelSettings` whole. Half a settings block is not one.

##### replySchema?

```ts
readonly replySchema?: ReplySchema;
```

The shape this step's reply must take, in place of the turn's. A turn
whose last step classifies or extracts sets it on that step alone, and
its other steps answer in free text.

It shapes only the model's text. Tool calls on the same step are
unaffected, so a step may still call a tool and answer in JSON once the
results are back.

##### requireToolCall?

```ts
readonly requireToolCall?: boolean;
```

The step must ask for a tool. Some models refuse a forced tool choice, so
a host that needs a call on one of them sends `auto` and sets this.

When the model answers with no call, that answer does not end the run.
The loop keeps it off the conversation, records its text on the step's
`model.response.completed` as `missedToolCall`, and runs the next step.
The function then sees the same `toolCalls` it saw before, one step later,
and picks what that step does: a forced call on another model, say.
`maxSteps` still caps the run, so a model that never calls fails it with
`max-steps`.

##### systemPrompt?

```ts
readonly systemPrompt?: SystemPrompt;
```

The system prompt this step is assembled with, in place of the
assembly's. A turn whose steps do different jobs, such as one that picks a
tool and one that writes the answer, gives each its own instructions.

The loop hands it to the assembly policy as the config's `systemPrompt`,
so the default policy and a custom one both use it with no change. The
step's `context.assembled` records the prompt it was assembled with and
its version, so a rebuild reads each step's prompt off its own record.

Each prompt starts its own cached prefix at a provider that caches by
prefix, because the system prompt comes first in the request. Two steps
with two prompts share no cache with each other.

##### toolChoice?

```ts
readonly toolChoice?: ToolChoice;
```

##### tools?

```ts
readonly tools?: readonly string[];
```

The names of the tools this step offers, from the run's own. Left out,
the step offers every tool the run declares, less the ones a skill holds
back because it is not loaded.

A turn whose steps do different jobs offers each step the tools for its
job. A step that answers about one note, say, offers the tool that edits
a note and not the one that searches. The model sees only the offered
tools, the step's record states only those, and a call to a declared tool
the step didn't offer is denied with `tool-not-offered`.

Every name must be one the run declares, or the step fails with
`tool-not-declared`. An empty list offers no tools, as `none` does, but
leaves them out of the request entirely.

The list narrows the step's offer and never widens it. A tool a skill
holds back stays off even when the list names it, so one list can serve
steps before and after the skill loads.

***

### StepStartedPayload

**`Stable`**

What a `step.started` event carries.

#### Properties

##### stepIndex

```ts
readonly stepIndex: number;
```

0-based within the run.

***

### Substitution

**`Stable`**

A summary that stood in for a range of the transcript. Nothing writes one until compaction.

#### Properties

##### fromNodeId

```ts
readonly fromNodeId: NodeId;
```

##### summaryNodeId

```ts
readonly summaryNodeId: NodeId;
```

##### toNodeId

```ts
readonly toNodeId: NodeId;
```

***

### SystemPrompt

**`Stable`**

The system prompt text, with a version that is recorded on each `context.assembled` event.

#### Properties

##### text

```ts
readonly text: string;
```

##### version?

```ts
readonly version?: string;
```

Lands on `context.assembled` as `systemPromptVersion`. Leave it out and the
label is the start of the text's hash, such as `sha256:9f2c41d07ab3`, so it
changes whenever the text does. Set it for a prompt built from a template,
where every user would otherwise get a label of their own.

***

### ToolCallAuthorizedPayload

**`Stable`**

A call to a tool that sets `needsApproval` may run.

`human` means a person said yes, and the event's envelope names who as its
principal. `policy` means the tool's approval function answered that this
call needs no one. A tool without `needsApproval` writes neither, and goes
straight from requested to started.

#### Properties

##### decidedBy

```ts
readonly decidedBy: "policy" | "human";
```

***

### ToolCallBatch

**`Stable`**

The calls of one step that the loop ran at the same time, because each of
their tools set `concurrent`.

#### Properties

##### concurrency

```ts
readonly concurrency: number;
```

How many of them could run at once. With fewer than there are calls, a
call waited for a place, and its `tool.call.started` is written when it
got one.

##### toolCallIds

```ts
readonly toolCallIds: readonly ToolCallId[];
```

Every call in the batch, this one included, in the order the model asked for them.

***

### ToolCallCompletedPayload

**`Stable`**

The tool answered. `isError` covers the answer being "no".

A refusal is a completion, not a failure. The tool ran, the world replied,
and the model needs to see the reply. [ToolCallFailed](#toolcallfailed) is the other
thing: the tool never got to answer.

Logs written by whorl 0.1 to 0.4 can also hold `spend` here and on
`tool.call.failed`: quantities a handler reported through a meter whorl no
longer offers. Logs from 0.4 can hold `detail` here, a record a handler made
of how it reached its answer. A reader ignores both fields.

#### Properties

##### durationMs

```ts
readonly durationMs: number;
```

`tool.call.started.ts` to now. Stated so metrics needs no join.

##### endTurn?

```ts
readonly endTurn?: ContentPart;
```

The answer the result offered to end the turn with, as an inline text
part. Set only when the handler's `ToolResult` carried `endTurn`.

Recorded as offered. When two calls in one step both offer one, the first
wins, and `run.completed.endedBy` names it. A replay reads this field back,
so the replayed run ends the same way. Optional, and the version stays at
1: a record written before this field existed offered nothing.

Tagged `model-output`, or `internal` when a guardrail of the run checks
endings, so a client never reads the text before the check decides.

##### fulfilledBy

```ts
readonly fulfilledBy: FulfilledBy;
```

##### isError

```ts
readonly isError: boolean;
```

##### name

```ts
readonly name: string;
```

##### result

```ts
readonly result: ContentPart;
```

##### slots?

```ts
readonly slots?: readonly ToolSlotWrite[];
```

The slot writes the result carried, in order, as the tool asked for them.
A value that was a secret is replaced by its proof here, as everywhere.

What each write came to is on its own `context.state.appended` or
`context.state.denied` event. This field is what the tool asked for, kept
on the run's stream so a replay can ask for the same writes. Optional, and
the version stays at 1: a record written before it existed wrote nothing.

***

### ToolCallDecision

**`Stable`**

A person's answer to a call that waited for approval.

#### Properties

##### approved

```ts
readonly approved: boolean;
```

`true` runs the call. `false` declines it, and the model reads that it was declined.

##### reason?

```ts
readonly reason?: string;
```

Why the person declined. The model reads it in the call's error result.

***

### ToolCallExpiredPayload

**`Stable`**

A suspended call waited past its timeout.

**Conversation-scoped**, and the only tool event that is — every other tool
event is scoped to the run. This is the one exception because a suspension
can outlive the run that started it: the process exits, the tab never comes
back, and the expiry has to land somewhere the run's stream cannot reach.

That is also why it is not in [DurableRunEvent](#durablerunevent) or
[RUN\_EVENT\_VERSIONS](#run_event_versions): neither is keyed by anything a conversation-scoped
event has. Its version travels separately, as [TOOL\_CALL\_EXPIRED\_VERSION](#tool_call_expired_version).

#### Properties

##### name

```ts
readonly name: string;
```

##### runId

```ts
readonly runId: RunId;
```

The run that started it, since the envelope's `runId` is absent on this scope.

##### timeoutMs

```ts
readonly timeoutMs: number;
```

What it was waiting under, per the three-layer resolution in `@rharvey/whorl/tools`.

##### waitedMs

```ts
readonly waitedMs: number;
```

***

### ToolCallFailedPayload

**`Stable`**

The tool threw, timed out, or was cancelled. It never produced a result.

#### Extends

- [`Failure`](#failure)

#### Properties

##### code

```ts
readonly code: string;
```

Stable and machine-readable. `stale-head`, `over-hard-limit`, `unresolvable-ref`.

###### Inherited from

[`Failure`](#failure).[`code`](#code)

##### durationMs

```ts
readonly durationMs: number;
```

##### fulfilledBy?

```ts
readonly fulfilledBy?: FulfilledBy;
```

Set when the failure was replayed from a recorded one rather than produced
here, and then it names the recorded call it came from.

Optional, and the version stays at 1: a record written before this field
existed reads back as "not replayed", which is what it was. A tool that
really failed here leaves it out — nothing has ever needed to say "this
failure is genuine", and a field that is absent for two different reasons
would be worse than one absent for one.

##### message

```ts
readonly message: string;
```

For a human. Never parsed.

###### Inherited from

[`Failure`](#failure).[`message`](#message-1)

##### name

```ts
readonly name: string;
```

##### retriable?

```ts
readonly retriable?: boolean;
```

###### Inherited from

[`Failure`](#failure).[`retriable`](#retriable)

***

### ToolCallRequestedPayload

**`Stable`**

The model asked for a call. Written for every call in the response, before
anything decides whether it may run.

The arguments are recorded here exactly as they arrived, parsed or not. A
call whose JSON never finished is still a thing the model did, and it is the
`unpaired-tool-call:dropped` case downstream.

The call's own id rides the envelope as `toolCallId`, like `stepId`. It is
not repeated in the payload.

#### Properties

##### arguments

```ts
readonly arguments: ContentPart;
```

##### candidateIds?

```ts
readonly candidateIds?: readonly string[];
```

The ids the model was offered, where the offer was constructed rather than
fixed.

Recorded so that when a client fulfills the result itself, it can be
checked against what was actually offered to the model, instead of being
trusted blindly. Absent when nothing built a candidate set.

##### name

```ts
readonly name: string;
```

***

### ToolCallStartedPayload

**`Stable`**

The record that a tool call is about to run, written to disk before it
actually runs. If the process crashes right after, this is the only
evidence the call was attempted — read the fields as a set: they are what
a resumed process has to reconcile with, months later, with no memory and
possibly a changed declaration.

#### Properties

##### batch?

```ts
readonly batch?: ToolCallBatch;
```

Set when this call ran at the same time as other calls of its step. Absent
on a call that ran alone.

##### effectful

```ts
readonly effectful: boolean;
```

The declaration's answers, recorded rather than looked up.

Reconciliation reads these, not today's declaration. A tool that flipped
`honorsIdempotencyKey` since this record was written must not cause a
historical dangling intent to be retried under the new rule — the old call
was made under the old promise.

##### honorsIdempotencyKey

```ts
readonly honorsIdempotencyKey: boolean;
```

##### idempotencyKey

```ts
readonly idempotencyKey: string;
```

Always present, whatever the tool declared. The framework generates it
before execution and passes it to the tool, and the implementer decides
whether to use it.

##### name

```ts
readonly name: string;
```

***

### ToolFulfiller

**`Stable`**

Answers tool calls instead of the registry.

Every call the run makes goes here, including calls to tools that have no
handler registered at all.

#### Methods

##### fulfil()

```ts
fulfil(request): Fulfilment | Promise<Fulfilment>;
```

###### Parameters

###### request

[`FulfilmentRequest`](#fulfilmentrequest)

###### Returns

[`Fulfilment`](#fulfilment) \| `Promise`\<[`Fulfilment`](#fulfilment)\>

***

### TurnFailed

**`Stable`**

A turn that ended without an answer, with the failure code.

#### Properties

##### code

```ts
readonly code: string;
```

##### head?

```ts
readonly head?: NodeId;
```

The partial answer, when there was one and it reached the tree.

##### message

```ts
readonly message: string;
```

##### runId

```ts
readonly runId: RunId;
```

##### status

```ts
readonly status: "failed";
```

***

### TurnRequest

**`Stable`**

What running a turn needs: the driver, the conversation writer, the model,
the renderer and the agent's settings.

#### Properties

##### adapter

```ts
readonly adapter: ModelAdapter;
```

##### agent?

```ts
readonly agent?: string;
```

The name of the agent this run is, written on `run.started`. A run for a
conversation bound to another agent is refused before anything is
written, with the code `other-agent`. A conversation with no binding takes
any agent, because the host decides what an unbound conversation counts as.

##### assembly

```ts
readonly assembly: AssemblyConfig;
```

##### blobStatementsOver?

```ts
readonly blobStatementsOver?: number;
```

Write a restated field's full statement to the conversation's blob store
when its recorded value is larger than this many bytes. Unset means never,
which is what every run got before this existed. A request body a tool's
model call sends follows the same cutoff.

What it buys is repetition across runs. A pointer amortizes a big value
within one run, and no further — its `seq` only means anything inside one
stream — so a conversation of many short turns writes the whole system
prompt once per turn. Past the cutoff it writes a hash and a uri instead,
and the blob is stored once for the conversation however many runs name it.

The cost is that reading such a record needs a second fetch, and that the
blob lives as long as the conversation does. Below the cutoff nothing
changes: the value stays in the event, where one read finds it.

##### context

```ts
readonly context: CommandContext;
```

`causedBy` is where the chain starts — for a normal turn, the user's message.

##### conversation

```ts
readonly conversation: ConversationWriter;
```

Borrowed, never opened here. Opening a second handle would take over from it.

##### driver

```ts
readonly driver: StorageDriver;
```

##### eval?

```ts
readonly eval?: EvalProvenance;
```

What this run is an eval of. Its presence is what makes `run.started` say
`runKind: 'eval'` — one field rather than two a caller has to keep saying
the same thing.

##### fulfiller?

```ts
readonly fulfiller?: ToolFulfiller;
```

Answers every tool call in place of the registry, and is what makes this
run a replay of a recorded one. Absent for every normal turn.

A tool that changes the world cannot run while this is set: the line that
calls a handler sits in a branch this one returns before.

##### ~~guardrail?~~

```ts
readonly guardrail?: Guardrail;
```

###### Deprecated

Use `guardrails`. A single check is read as a list of one.

##### guardrails?

```ts
readonly guardrails?: readonly Guardrail[];
```

Checks each covered step's final text before the client sees it or the
conversation stores it, in the order listed, and writes
`guardrail.evaluated` for every check asked. Absent or empty means no step
is checked and every text streams as it arrives.

##### hooks?

```ts
readonly hooks?: ProposalHookRegistry;
```

Pre-assembly hooks, run in declared order before every step's `decide`. Defaults to none.

##### hostContext?

```ts
readonly hostContext?: unknown;
```

A value from the host for this turn, such as a database handle or the
signed-in user's record. Every tool handler, hook and guardrail receives
it as `host`. Whorl never writes it to the log, so a resume must pass it
again.

##### model

```ts
readonly model: string;
```

The model every step calls, unless [stepSettings](#stepsettings-3) picks others for that step.

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

The model settings every step uses, unless [stepSettings](#stepsettings-3) picks others for that step.

##### notifier?

```ts
readonly notifier?: LogNotifier;
```

Poked as the run's events flush, so live readers in this process learn at once.

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-agent run — a compaction's own summarization turn, from `compactRange`. Absent for a normal turn.

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

Decides what each step's request holds. Defaults to `DEFAULT_POLICY`. A
replay of a run has to use the policy that ran it, or the rebuilt request
will not match the recorded one.

##### renderer

```ts
readonly renderer: Renderer;
```

##### replyRetries?

```ts
readonly replyRetries?: number;
```

How many times a run may ask the model to write a reply again after it
missed the reply schema, each time with a note that says what was wrong.
Defaults to 0, so the first miss fails the turn. A refusal is never
retried.

##### replySchema?

```ts
readonly replySchema?: ReplySchema;
```

The shape every step's reply must take, as JSON, unless
[stepSettings](#stepsettings-3) sets another for a step. Each renderer sends it with
its provider's own field, the step's text reaches clients whole once
checked, and the parsed value comes back as `reply`. A reply that misses
fails the turn with `reply-invalid`, or `reply-refused` when the model
refused. Absent means free text.

##### runId?

```ts
readonly runId?: RunId;
```

##### signal?

```ts
readonly signal?: AbortSignal;
```

##### sink?

```ts
readonly sink?: TransientSink;
```

##### slots?

```ts
readonly slots?: object;
```

The run's declared slots, if it has any, and the resolvers their `ref` members need.

###### declarations

```ts
readonly declarations: readonly SlotDeclaration[];
```

###### resolvers?

```ts
readonly resolvers?: ResolverRegistry;
```

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

Picks the model, its settings and the tool choice for one step. Asked once
per step, after the hooks and before assembly. Absent means every step
runs with `model` and `modelSettings` and says nothing about tool choice.

`resumeTurn` asks the same function for the steps after a suspension, with
a context rebuilt from the log, so a host passes the same function to both.

##### tools?

```ts
readonly tools?: ToolRegistry;
```

The handlers behind the declarations.

When `assembly.tools` is left out, the registry's declarations are what the
request offers — which is the shape a host wants nine times in ten. Setting
both is for a host that offers a tool it cannot run here, such as a
client-side one.

***

### TurnSucceeded

**`Stable`**

A turn that ended with an answer at the conversation's new head.

#### Type Parameters

##### Reply

`Reply` = `unknown`

#### Properties

##### endedBy?

```ts
readonly endedBy?: ToolCallId;
```

The tool call whose result ended the run. Set when a `ToolResult` carried
`endTurn`. Then `head` is an assistant node the host wrote, and `response`
is the model response that asked for the call.

##### head

```ts
readonly head: NodeId;
```

The assistant node of the last step. The conversation head now points at it.

##### reply?

```ts
readonly reply?: Reply;
```

The reply parsed from JSON, and validated when the reply schema is a
Standard Schema, whose output type it takes. Set only when the last step
had a reply schema and the model wrote the reply. A turn a tool ended has
none.

##### response

```ts
readonly response: ModelResponse;
```

The last response. The earlier steps' responses are on the log.

##### runId

```ts
readonly runId: RunId;
```

##### seq

```ts
readonly seq: number;
```

Its `seq` on the conversation stream, which is all read-your-writes needs.

##### status

```ts
readonly status: "completed";
```

##### stepCount

```ts
readonly stepCount: number;
```

How many steps ran, counting from 1.

***

### TurnSuspended

**`Stable`**

The run is waiting on a client-side tool's result, or on a person's approval
of a call. `run.paused` is durable, so the process may exit here — resume
rebuilds this same position from the log.

#### Properties

##### head

```ts
readonly head: NodeId;
```

The assistant node that requested the call. The conversation head points at it.

##### runId

```ts
readonly runId: RunId;
```

##### status

```ts
readonly status: "suspended";
```

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

##### waitingFor

```ts
readonly waitingFor: PauseReason;
```

What the run waits for: the client's `result`, or a person's `approval`.

## Type Aliases

### AgentRunConfig

```ts
type AgentRunConfig = Pick<TurnRequest, 
  | "agent"
  | "renderer"
  | "adapter"
  | "model"
  | "modelSettings"
  | "stepSettings"
  | "replySchema"
  | "replyRetries"
  | "assembly"
  | "tools"
  | "slots"
  | "hooks"
  | "guardrails"
  | "guardrail"
  | "policy"> & object;
```

**`Stable`**

The part of a turn that describes the agent: who it is, what it calls, what
it may do, and what it sees beside the transcript.

Every host takes this one shape. `createHttpHost` takes it per agent,
`whorl-dev` takes it as `hostOptions`, and `agentRunOptions` in
`@rharvey/whorl` builds it from a definition. A host spreads it into
`runTurn` or `resumeTurn` and adds what belongs to where it runs, such as
the driver, the conversation writer and the command context.

#### Type Declaration

##### callableSkills?

```ts
readonly callableSkills?: CallableSkills;
```

The skills a person may call, for the host to list and to load when a
message calls one. A turn does not read it. Absent when there are none.

***

### AppendSlotOperationResult

```ts
type AppendSlotOperationResult = 
  | {
  eventId: EventId;
  ok: true;
  seq: number;
}
  | {
  eventId: EventId;
  ok: false;
  reason: string;
  seq: number;
};
```

**`Stable`**

Whether a slot operation was applied, and where its event landed in the log.
A rejected operation is written too, with the reason.

***

### BlockRole

```ts
type BlockRole = "system" | "user" | "assistant" | "tool";
```

**`Stable`**

Who a block speaks as in the request sent to the model.

***

### CacheBreakpoint

```ts
type CacheBreakpoint = 
  | {
  region: "system";
}
  | {
  region: "slots";
}
  | {
  nodeId: NodeId;
  region: "transcript";
};
```

**`Stable`**

Where the payload stops being the same as it will be next step, which is
where a provider may cut its cache.

Named by region rather than by a number, because a number would mean "the
fourth block", and how many blocks there are is an implementation detail of
whichever policy laid them out. A region and a node id say the same thing in
words a reader already knows.

***

### CompactionOutcome

```ts
type CompactionOutcome = 
  | {
  childRunId: RunId;
  ok: true;
  summaryNodeId: NodeId;
}
  | {
  code: string;
  message: string;
  ok: false;
};
```

**`Stable`**

Whether a compaction wrote its summary, and the summary's node and run when it did.

***

### ContextAssembled

```ts
type ContextAssembled = RunScopedEvent<typeof CONTEXT_ASSEMBLED, ContextAssembledPayload>;
```

**`Stable`**

The `context.assembled` event.

***

### ContextCompacted

```ts
type ContextCompacted = RunScopedEvent<typeof CONTEXT_COMPACTED, ContextCompactedPayload>;
```

**`Stable`**

The `context.compacted` event.

***

### ContextIntegrity

```ts
type ContextIntegrity = "reconstructible" | "snapshot-only";
```

**`Stable`**

Whether a step's prompt can be rebuilt from the log to the same bytes, or
only its recorded snapshot remains.

***

### ContextStateAppendedPayload

```ts
type ContextStateAppendedPayload = 
  | StateSetRecorded
  | StateClearRecorded
  | StateAddRecorded
  | StateRemoveRecorded;
```

**`Stable`**

A slot operation that was allowed and recorded.

The first genuinely dual-scope event type. Every other type in this file
belongs to exactly one scope — `tool.call.expired` above is
conversation-scoped only, everything else here is run-scoped only. A slot
operation can happen either way: idle, straight against the conversation,
or mid-run, on the run's own stream (`scope: 'run'` or `'local'` in the
payload, see ContextStateFields.scope). `DurableEvent` is the union
that already covers both, so this is typed with that rather than a shape
of its own.

***

### ContextStateDeniedPayload

```ts
type ContextStateDeniedPayload = StateSetDenied | StateClearDenied | StateAddDenied | StateRemoveDenied;
```

**`Stable`**

Same four shapes as [ContextStateAppendedPayload](#contextstateappendedpayload), plus a `reason`.
A `ref` member here is AttemptedSlotMember, unresolved. Never both
appended and denied.

***

### Deviation

```ts
type Deviation = 
  | EvictedDeviation
  | SynthesizedToolCallDeviation
  | DroppedToolCallDeviation
  | SlotMemberDriftedDeviation
  | SlotBudgetEvictedDeviation
  | KeptThroughCompactionDeviation
  | ProposalHookSkippedDeviation;
```

**`Stable`**

The kinds this build writes. The field is open, so this is not the whole vocabulary.

***

### DroppedToolCallDeviation

```ts
type DroppedToolCallDeviation = object;
```

**`Stable`**

Assembly dropped a tool call that had no result.

#### Properties

##### kind

```ts
readonly kind: "unpaired-tool-call:dropped";
```

##### nodeIds

```ts
readonly nodeIds: readonly NodeId[];
```

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

***

### DurableRunEvent

```ts
type DurableRunEvent = 
  | RunStarted
  | RunCompleted
  | RunFailed
  | RunCancelled
  | RunPaused
  | RunRecovered
  | StepStarted
  | StepCompleted
  | StepFailed
  | ContextAssembled
  | ContextCompacted
  | ModelRequestStarted
  | ModelRequestRetried
  | ModelResponseCompleted
  | GuardrailEvaluated
  | ModelResponseFailed
  | ModelRequestAbandoned
  | ToolCallRequested
  | ToolCallAuthorized
  | ToolCallDenied
  | ToolCallStarted
  | ToolCallCompleted
  | ToolCallFailed;
```

**`Stable`**

Any durable event a run writes.

***

### DurableStageType

```ts
type DurableStageType = Exclude<RunEventType, TransientRunEventType>;
```

**`Stable`**

Every run event type that is saved to the log. Transient events are left out.

***

### Effort

```ts
type Effort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
```

**`Stable`**

How much thinking to spend, named the same way at every provider.

Six levels, because each is one that some provider's models take, and a
shorter list would put the rest out of reach. No model takes all six. One
that is asked for a level it lacks refuses the request, and its error names
the levels it takes. `low` to `high` work almost everywhere, `xhigh` and
`max` on newer large models, and `minimal` on some small, fast ones.

***

### EvalProvenance

```ts
type EvalProvenance = 
  | RunSourcedEval
  | CaseSourcedEval;
```

**`Stable`**

Where an eval run came from, so a score can be traced back to the thing that
produced it.

Two variants rather than one shape with optional fields, so a record that
says "this run is an eval" and cannot say what of is not writable at all.

***

### EvictedDeviation

```ts
type EvictedDeviation = object;
```

**`Stable`**

The deviation payloads, written as type aliases rather than interfaces
on purpose: only an alias picks up an implicit index signature, and that is
what lets one of these be passed where a [RecordedDeviation](#recordeddeviation) is wanted.

#### Properties

##### estimatedTokens

```ts
readonly estimatedTokens: number;
```

##### kind

```ts
readonly kind: "evicted";
```

##### nodeIds

```ts
readonly nodeIds: readonly NodeId[];
```

***

### Fulfilment

```ts
type Fulfilment = 
  | {
  fixture?: FixtureProvenance;
  kind: "result";
  result: ToolResult;
}
  | {
  failure: Failure;
  fixture?: FixtureProvenance;
  kind: "failure";
};
```

**`Stable`**

How a call was answered.

`fixture` is where the answer came from, and is left out when there is no
recorded call behind it — a stand-in result made up from a declaration has
no source call, and inventing one would put a lie in a permanent event.

***

### GuardrailEvaluated

```ts
type GuardrailEvaluated = RunScopedEvent<typeof GUARDRAIL_EVALUATED, GuardrailEvaluatedPayload>;
```

**`Stable`**

The `guardrail.evaluated` event.

***

### GuardrailFallback

```ts
type GuardrailFallback = 
  | {
  verdict: "allow";
}
  | {
  text: string;
  verdict: "replace" | "edit";
};
```

**`Stable`**

What the check does when it cannot retry: the verdict it would have given.
An `allow` passes on the text the check was handed. A `replace` or an `edit`
sends `text`, the same way the verdicts of those names do.

***

### GuardrailVerdict

```ts
type GuardrailVerdict = 
  | {
  verdict: "allow";
}
  | {
  reasons?: readonly string[];
  text: string;
  verdict: "replace" | "edit";
}
  | GuardrailRetry;
```

**`Stable`**

What the check decided. `replace` and `edit` both send `text` in place of
the model's. The difference is who wrote it, which the log keeps: a replace
is a text the host wrote, and an edit is the model's own text with parts
taken out or changed. An empty `text` sends no text at all, which suits text
beside a tool call. `retry` sends nothing and asks the model to write the
step again, as [GuardrailRetry](#guardrailretry) describes.

#### Union Members

##### Type Literal

```ts
{
  verdict: "allow";
}
```

***

##### Type Literal

```ts
{
  reasons?: readonly string[];
  text: string;
  verdict: "replace" | "edit";
}
```

###### reasons?

```ts
readonly reasons?: readonly string[];
```

Short codes for why, such as `link` or `phone`. Recorded as written.

###### text

```ts
readonly text: string;
```

###### verdict

```ts
readonly verdict: "replace" | "edit";
```

***

[`GuardrailRetry`](#guardrailretry)

***

### KeptThroughCompactionDeviation

```ts
type KeptThroughCompactionDeviation = object;
```

**`Stable`**

A compaction summarized a stretch of the conversation, and the policy kept
some nodes from that stretch anyway, right after the summary.

They are results of a tool that declares `keepNewestResults`, with the
assistant node that asked for them and every other result that node's calls
got. Which nodes those are depends on the tool declarations, which the
record does not hold, so the policy writes them down here and a rebuild
keeps exactly these.

#### Properties

##### kind

```ts
readonly kind: "kept-through-compaction";
```

##### nodeIds

```ts
readonly nodeIds: readonly NodeId[];
```

***

### ModelOutputDelta

```ts
type ModelOutputDelta = TransientEvent<typeof MODEL_OUTPUT_DELTA, ModelDeltaPayload>;
```

**`Stable`**

The `model.output.delta` event.

***

### ModelReasoningDelta

```ts
type ModelReasoningDelta = TransientEvent<typeof MODEL_REASONING_DELTA, ModelDeltaPayload>;
```

**`Stable`**

The `model.reasoning.delta` event.

***

### ModelRequestAbandoned

```ts
type ModelRequestAbandoned = RunScopedEvent<typeof MODEL_REQUEST_ABANDONED, ModelRequestAbandonedPayload>;
```

**`Stable`**

The `model.request.abandoned` event.

***

### ModelRequestAbandonedPayload

```ts
type ModelRequestAbandonedPayload = Failure;
```

**`Stable`**

A request whose process ended before any response was recorded, closed by
recovery in a later process.

Neither response event fits, because each would claim something nobody
knows. `model.response.failed` says the provider answered with an error, and
`run.cancelled` says somebody stopped the run. What recovery knows is
narrower: the request went out, the process that sent it is gone, and no
response reached the log. The provider may still have billed all of it.

`causedBy` is the `model.request.started` it closes. Recovery writes it, so
the envelope's `initiator` is `system`. The run then ends with `step.failed`
and `run.failed` carrying the same code.

***

### ModelRequestRetried

```ts
type ModelRequestRetried = RunScopedEvent<typeof MODEL_REQUEST_RETRIED, ModelRequestRetriedPayload>;
```

**`Stable`**

The `model.request.retried` event.

***

### ModelRequestStarted

```ts
type ModelRequestStarted = RunScopedEvent<typeof MODEL_REQUEST_STARTED, ModelRequestStartedPayload>;
```

**`Stable`**

The `model.request.started` event.

***

### ModelResponseCompleted

```ts
type ModelResponseCompleted = RunScopedEvent<typeof MODEL_RESPONSE_COMPLETED, ModelResponseCompletedPayload>;
```

**`Stable`**

The `model.response.completed` event.

***

### ModelResponseFailed

```ts
type ModelResponseFailed = RunScopedEvent<typeof MODEL_RESPONSE_FAILED, ModelResponseFailedPayload>;
```

**`Stable`**

The `model.response.failed` event.

***

### PauseReason

```ts
type PauseReason = "result" | "approval";
```

**`Stable`**

What a paused run waits for: a client-side tool's `result`, or an `approval`.

***

### PlacementPolicy

```ts
type PlacementPolicy = "substitute" | "supersede";
```

**`Stable`**

How a new slot member takes the place of an old one: in the same position, or at the end.

***

### PolicyRecipe

```ts
type PolicyRecipe = Omit<ContextAssembledPayload, 
  | "rendererVersion"
  | "renderedHash"
  | "toolChoice"
  | "guardrailNotes"
| "replySchema">;
```

**`Stable`**

The recipe fields the policy knows. The renderer supplies `rendererVersion`
and `renderedHash`. The loop supplies `toolChoice`, which changes the request
and never the blocks, so a policy has nothing to decide about it. The loop
supplies `guardrailNotes` too, because it adds them after the policy decided,
and `replySchema`, which changes the request and never the blocks.

***

### ProposalHookSkippedDeviation

```ts
type ProposalHookSkippedDeviation = object;
```

**`Stable`**

A `bestEffort` pre-assembly hook threw, or was skipped, and the step went
on without it rather than failing.

Written by the loop, not by `AssemblyPolicy` — a hook running or not
changes nothing about how the rendered bytes are decided, so this never
reaches `decide`/`replay`. It is spliced onto `context.assembled` the same
way `proposalHookVersions` is.

#### Properties

##### hookId

```ts
readonly hookId: string;
```

##### hookVersion

```ts
readonly hookVersion: string;
```

##### kind

```ts
readonly kind: "proposal-hook-skipped";
```

##### reason

```ts
readonly reason: string;
```

***

### Reconciliation

```ts
type Reconciliation = "retry" | "unknown-outcome" | "re-execute";
```

**`Stable`**

What resume should do about one dangling intent.

- `retry` — the tool honors the key, so running it again under the same key
  is safe and reconciles to exactly-once.
- `unknown-outcome` — effectful, and the key is not honored. The effect may
  or may not have happened, and there is no way to find out from here. The
  best we can promise is at-least-once with unknown-outcome detection,
  never exactly-once. Surface it; do not guess.
- `re-execute` — not effectful, so running it again costs nothing but time.

***

### RecordedDeviation

```ts
type RecordedDeviation = object;
```

**`Stable`**

A deviation as it comes back off the log, where the kind may be one this
build has never heard of and the fields beside it are whatever a newer
producer wrote.

The rule is to keep it as recorded: a reconstructor that meets an unknown
kind reports "inputs unavailable" rather than trying to re-decide the
question the recorded deviation already answered.

#### Indexable

```ts
[field: string]: unknown
```

#### Properties

##### kind

```ts
readonly kind: string;
```

***

### RecordedSlotMember

```ts
type RecordedSlotMember = 
  | {
  contentHash: ContentHash;
  kind: "ref";
  ref: string;
  versionId: string;
}
  | {
  kind: "value";
  value: ContentPart;
};
```

**`Stable`**

What kind of member a recorded slot operation carried: either a reference
to something else, or a value included directly.

This mirrors `SlotMember` in the slots package, but is written out again
here rather than imported. A stored event's shape should not shift just
because a config type in another package changed — the slots package's
type is free to grow fields useful for validating config, without that
automatically becoming part of every past event's shape.

A `ref` also carries `versionId` (which version it points to) and
`contentHash` (what the resolver produced from it, hashed once when it
was written). Both have to be there from the start — there's no way to
add them to an old event later.

***

### RecoveredCallAction

```ts
type RecoveredCallAction = "failed" | "rerun" | "answered";
```

**`Stable`**

What recovery did with one call a crash left unfinished.

- `failed`: the call got a failed result, and nothing ran again.
- `rerun`: the call ran again, under the idempotency key it had before.
- `answered`: the host's handler supplied the result.

***

### RenderedPart

```ts
type RenderedPart = 
  | RenderedText
  | RenderedToolCall
  | RenderedToolResult
  | RenderedData
  | RenderedMedia;
```

**`Stable`**

One piece of a rendered block: text, a tool call, a tool result, structured
data, or media.

***

### ReplyOf

```ts
type ReplyOf<Schema> = Schema extends StandardToolSchema<unknown, infer Output> ? Output : unknown;
```

**`Stable`**

The value a reply schema parses a reply into: the Standard Schema's output
type, or `unknown` for plain JSON Schema.

#### Type Parameters

##### Schema

`Schema`

***

### ReplySchema

```ts
type ReplySchema<Output> = 
  | Readonly<Record<string, unknown>>
| StandardToolSchema<unknown, Output>;
```

**`Stable`**

The shape a step's reply must take: plain JSON Schema, or a schema that
implements Standard Schema and its JSON Schema extension, such as one from
Zod, Valibot or ArkType.

Every object in it must set `additionalProperties: false`, because every
provider's structured output refuses an open object. Whorl checks that when
the turn starts.

#### Type Parameters

##### Output

`Output` = `unknown`

***

### Restated

```ts
type Restated<T> = 
  | RestatedValue<T>
  | RestatedBlob
  | RestatedPointer;
```

**`Stable`**

A recipe field as one step records it: its value, a blob holding it, or a
pointer to the step that last stated it.

#### Type Parameters

##### T

`T`

***

### RunCancelled

```ts
type RunCancelled = RunScopedEvent<typeof RUN_CANCELLED, RunCancelledPayload>;
```

**`Stable`**

The `run.cancelled` event.

***

### RunCompleted

```ts
type RunCompleted = RunScopedEvent<typeof RUN_COMPLETED, RunCompletedPayload>;
```

**`Stable`**

The `run.completed` event.

***

### RunEvent

```ts
type RunEvent = 
  | DurableRunEvent
  | TransientRunEvent;
```

**`Stable`**

Any event a run writes, durable or transient.

***

### RunEventType

```ts
type RunEventType = RunEvent["type"];
```

**`Stable`**

The type name of any event a run writes.

***

### RunFailed

```ts
type RunFailed = RunScopedEvent<typeof RUN_FAILED, Failure>;
```

**`Stable`**

The `run.failed` event.

***

### RunKind

```ts
type RunKind = "conversation" | "eval";
```

**`Stable`**

What kind of work this run is. The vocabulary grows; a reader that meets an
unknown kind keeps the run.

Sub-agents get no kind of their own — a sub-agent run is just a
`run.started` event with `parentRunId` set, not a different `runKind`.

Logs written by whorl 0.3 and 0.4 can hold runs of kind `call`, one model call
a host made outside any turn. Nothing writes that kind any more, and a reader
keeps such a run as it keeps any kind it does not know. The name is retired,
so no later kind may take it.

***

### RunPaused

```ts
type RunPaused = RunScopedEvent<typeof RUN_PAUSED, RunPausedPayload>;
```

**`Stable`**

The `run.paused` event.

***

### RunPayload

```ts
type RunPayload<TType> = Extract<RunEvent, {
  type: TType;
}>["payload"];
```

**`Stable`**

The payload a given type carries, read straight off the event union.

#### Type Parameters

##### TType

`TType` *extends* [`RunEventType`](#runeventtype)

***

### RunProgress

```ts
type RunProgress = TransientEvent<typeof RUN_PROGRESS, RunProgressPayload>;
```

**`Stable`**

The `run.progress` event.

***

### RunRecovered

```ts
type RunRecovered = RunScopedEvent<typeof RUN_RECOVERED, RunRecoveredPayload>;
```

**`Stable`**

The `run.recovered` event.

***

### RunStarted

```ts
type RunStarted = RunScopedEvent<typeof RUN_STARTED, RunStartedPayload>;
```

**`Stable`**

The `run.started` event.

***

### SlotBlockPosition

```ts
type SlotBlockPosition = "after" | "before";
```

**`Stable`**

Whether the slot block renders after the transcript or in front of it.

***

### SlotBudgetEvictedDeviation

```ts
type SlotBudgetEvictedDeviation = object;
```

**`Stable`**

A slot held more members than its declared budget renders, so the oldest
ones stayed out of this step's prompt.

Nothing removed them — they are still in the slot, and one comes back the
moment something newer leaves — so this repeats on every step the slot stays
over. It does not downgrade `contextIntegrity`: which members fit follows
from the declaration and the tree, unlike a drift, which does not.

#### Properties

##### evictedCount

```ts
readonly evictedCount: number;
```

How many members did not fit — a count rather than their keys, so this
record's size does not grow with the slot. They are the oldest
`evictedCount` of the slot's membership at `headNodeId`, so a reader
folding the tree can name them.

##### kind

```ts
readonly kind: "slot-budget-evicted";
```

##### maxMembers

```ts
readonly maxMembers: number;
```

##### slot

```ts
readonly slot: string;
```

***

### SlotMemberDriftedDeviation

```ts
type SlotMemberDriftedDeviation = object;
```

**`Stable`**

A resolver's fresh output didn't match the hash pinned when the member was
written. The model still sees the fresh content — refusing to render it
would hide a real answer — but the step is no longer safely reconstructible,
which is why `contextIntegrity` drops to `snapshot-only` alongside this.

#### Properties

##### key?

```ts
readonly key?: string;
```

##### kind

```ts
readonly kind: "slot-member-drifted";
```

##### observedHash

```ts
readonly observedHash: ContentHash;
```

##### pinnedHash

```ts
readonly pinnedHash: ContentHash;
```

##### slot

```ts
readonly slot: string;
```

***

### StepCompleted

```ts
type StepCompleted = RunScopedEvent<typeof STEP_COMPLETED, StepStartedPayload>;
```

**`Stable`**

The `step.completed` event.

***

### StepFailed

```ts
type StepFailed = RunScopedEvent<typeof STEP_FAILED, StepFailedPayload>;
```

**`Stable`**

The `step.failed` event.

***

### StepSettingsFunction

```ts
type StepSettingsFunction = (step) => StepSettings;
```

**`Stable`**

Called once per step, after the step's pre-assembly hooks and before its
assembly.

Synchronous and pure in the sense [StepContext](#stepcontext) describes. Throwing an
`AssemblyError` fails the step with that error's code. Any other throw is a
bug in the host and propagates.

#### Parameters

##### step

[`StepContext`](#stepcontext)

#### Returns

[`StepSettings`](#stepsettings-2)

***

### StepStarted

```ts
type StepStarted = RunScopedEvent<typeof STEP_STARTED, StepStartedPayload>;
```

**`Stable`**

The `step.started` event.

***

### StopReason

```ts
type StopReason = "end" | "max-tokens" | "stop-sequence" | "tool-use" | "refusal" | "other";
```

**`Stable`**

Why the model stopped.

Nothing else in the record tells a reader the answer was cut off rather than
finished, and "the model ran out of room" and "the model was done" are
different facts that look identical in the transcript. `refusal` means the
model declined to answer, which a provider says in its own field. `other` is
where a provider-specific reason lands, so a new one never becomes an
unreadable event.

***

### SynthesizedToolCallDeviation

```ts
type SynthesizedToolCallDeviation = object;
```

**`Stable`**

Assembly added an error result for a tool call that had none.

#### Properties

##### kind

```ts
readonly kind: "unpaired-tool-call:synthesized";
```

##### result

```ts
readonly result: string;
```

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

***

### ToolArgumentsDelta

```ts
type ToolArgumentsDelta = TransientEvent<typeof TOOL_ARGUMENTS_DELTA, ModelDeltaPayload>;
```

**`Stable`**

Tool arguments, as the model streams them.

Its `anchorId` is the `model.request.started` event, not
`tool.call.started` — even though this is a tool-related delta. It has to
be `model.request.started`: the arguments arrive while the model is still
answering, before the call has even been requested, let alone started.
Which call they belong to rides the envelope's `toolCallId`, which the
provider gives us when the block opens.

***

### ToolCallAuthorized

```ts
type ToolCallAuthorized = RunScopedEvent<typeof TOOL_CALL_AUTHORIZED, ToolCallAuthorizedPayload>;
```

**`Stable`**

The `tool.call.authorized` event.

***

### ToolCallCompleted

```ts
type ToolCallCompleted = RunScopedEvent<typeof TOOL_CALL_COMPLETED, ToolCallCompletedPayload>;
```

**`Stable`**

The `tool.call.completed` event.

***

### ToolCallDenied

```ts
type ToolCallDenied = RunScopedEvent<typeof TOOL_CALL_DENIED, Failure>;
```

**`Stable`**

The call will not run, and nothing was attempted.

`Failure`-shaped, because "denied" and "failed" want the same three fields
and a reader rendering one can render the other. The difference is in the
type: denied means the framework refused, failed means the tool broke.

The loop writes one with code `unknown-tool` when the model names a tool
nothing declared, and one with `tool-not-offered` when the model names a
declared tool that its step's settings left out. A call a person declined
gets one with code `declined`, written as the person who answered.

***

### ToolCallFailed

```ts
type ToolCallFailed = RunScopedEvent<typeof TOOL_CALL_FAILED, ToolCallFailedPayload>;
```

**`Stable`**

The `tool.call.failed` event.

***

### ToolCallRequested

```ts
type ToolCallRequested = RunScopedEvent<typeof TOOL_CALL_REQUESTED, ToolCallRequestedPayload>;
```

**`Stable`**

The `tool.call.requested` event.

***

### ToolCallStarted

```ts
type ToolCallStarted = RunScopedEvent<typeof TOOL_CALL_STARTED, ToolCallStartedPayload>;
```

**`Stable`**

The `tool.call.started` event.

***

### ToolChoice

```ts
type ToolChoice = 
  | {
  disableParallelToolUse?: boolean;
  kind: "auto";
}
  | {
  disableParallelToolUse?: boolean;
  kind: "any";
}
  | {
  disableParallelToolUse?: boolean;
  kind: "tool";
  name: string;
}
  | {
  kind: "none";
};
```

**`Stable`**

Whether the model may, must, or must not call a tool on this step.

- `auto`: the model decides. This is what a request that says nothing gets.
- `any`: the model must call one of the offered tools, its pick.
- `tool`: the model must call the tool named here.
- `none`: the model must not call a tool, even though tools are offered.

`disableParallelToolUse` asks for at most one call in the response. It is
not on `none`, because a step that may call nothing has nothing to limit.

Every field changes the request bytes, so the loop records the whole value
on `context.assembled` as `toolChoice`.

***

### TransientRunEvent

```ts
type TransientRunEvent = 
  | ModelOutputDelta
  | ModelReasoningDelta
  | ToolArgumentsDelta
  | RunProgress;
```

**`Stable`**

Any transient event a run writes. Transient events go to live clients only.

***

### TransientRunEventType

```ts
type TransientRunEventType = TransientRunEvent["type"];
```

**`Stable`**

The type name of any transient event a run writes.

***

### TransientSink

```ts
type TransientSink = (event) => void;
```

**`Stable`**

Where transient events go. Never awaited, and allowed to drop everything.

A sink that throws would take the model call down with it, so the writer
swallows what it throws. That is safe because a delta's content turns up
again in a later durable event, and nothing depends on progress.

#### Parameters

##### event

[`TransientRunEvent`](#transientrunevent)

#### Returns

`void`

***

### TurnResult

```ts
type TurnResult<Reply> = 
  | TurnSucceeded<Reply>
  | TurnFailed
  | TurnSuspended;
```

**`Stable`**

How a turn ended: with an answer, with a failure, or paused for a client-side tool.
Switch on `status` to narrow it.

#### Type Parameters

##### Reply

`Reply` = `unknown`

***

### UnknownOutcomeAnswer

```ts
type UnknownOutcomeAnswer = 
  | {
  kind: "result";
  result: Pick<ToolResult, "content" | "isError">;
}
  | {
  kind: "retry";
}
  | {
  kind: "fail";
};
```

**`Stable`**

What a host's handler decides for a call whose effect may already have
happened.

- `result`: the host found out what happened, and this is the call's result.
- `retry`: run the call again, under the key it had before.
- `fail`: give the call a failed result that says the outcome is not known.

***

### UnknownOutcomeHandler

```ts
type UnknownOutcomeHandler = (call, runId) => 
  | UnknownOutcomeAnswer
| Promise<UnknownOutcomeAnswer>;
```

**`Stable`**

Asked once for each `unknown-outcome` call of a run recovery carries on.

#### Parameters

##### call

[`DanglingCall`](#danglingcall)

##### runId

[`RunId`](events.md#runid)

#### Returns

  \| [`UnknownOutcomeAnswer`](#unknownoutcomeanswer)
  \| `Promise`\<[`UnknownOutcomeAnswer`](#unknownoutcomeanswer)\>

## Variables

### CONTEXT\_ASSEMBLED

```ts
const CONTEXT_ASSEMBLED: "context.assembled" = 'context.assembled';
```

**`Stable`**

The `context.assembled` event type.

***

### CONTEXT\_COMPACTED

```ts
const CONTEXT_COMPACTED: "context.compacted" = 'context.compacted';
```

**`Stable`**

The `context.compacted` event type.

***

### CONTEXT\_COMPACTED\_VERSION

```ts
const CONTEXT_COMPACTED_VERSION: 1 = 1;
```

**`Stable`**

The payload version of `context.compacted`.

***

### CONTEXT\_STATE\_APPENDED

```ts
const CONTEXT_STATE_APPENDED: "context.state.appended" = 'context.state.appended';
```

**`Stable`**

The `context.state.appended` event type.

***

### CONTEXT\_STATE\_APPENDED\_VERSION

```ts
const CONTEXT_STATE_APPENDED_VERSION: 1 = 1;
```

**`Stable`**

Separate from [RUN\_EVENT\_VERSIONS](#run_event_versions), for the same reason
[TOOL\_CALL\_EXPIRED\_VERSION](#tool_call_expired_version) is.

***

### CONTEXT\_STATE\_DENIED

```ts
const CONTEXT_STATE_DENIED: "context.state.denied" = 'context.state.denied';
```

**`Stable`**

The `context.state.denied` event type.

***

### CONTEXT\_STATE\_DENIED\_VERSION

```ts
const CONTEXT_STATE_DENIED_VERSION: 1 = 1;
```

**`Stable`**

The payload version of `context.state.denied`.

***

### DEFAULT\_POLICY

```ts
const DEFAULT_POLICY: AssemblyPolicy;
```

**`Stable`**

Whorl's own assembly policy. It builds the prompt from the system text, the
slots and the transcript, and drops old turns to fit the budget.

***

### GUARDRAIL\_EVALUATED

```ts
const GUARDRAIL_EVALUATED: "guardrail.evaluated" = 'guardrail.evaluated';
```

**`Stable`**

The `guardrail.evaluated` event type.

***

### MODEL\_OUTPUT\_DELTA

```ts
const MODEL_OUTPUT_DELTA: "model.output.delta" = 'model.output.delta';
```

**`Stable`**

The `model.output.delta` event type.

***

### MODEL\_REASONING\_DELTA

```ts
const MODEL_REASONING_DELTA: "model.reasoning.delta" = 'model.reasoning.delta';
```

**`Stable`**

The `model.reasoning.delta` event type.

***

### MODEL\_REQUEST\_ABANDONED

```ts
const MODEL_REQUEST_ABANDONED: "model.request.abandoned" = 'model.request.abandoned';
```

**`Stable`**

The `model.request.abandoned` event type.

***

### MODEL\_REQUEST\_RETRIED

```ts
const MODEL_REQUEST_RETRIED: "model.request.retried" = 'model.request.retried';
```

**`Stable`**

The `model.request.retried` event type.

***

### MODEL\_REQUEST\_STARTED

```ts
const MODEL_REQUEST_STARTED: "model.request.started" = 'model.request.started';
```

**`Stable`**

The `model.request.started` event type.

***

### MODEL\_RESPONSE\_COMPLETED

```ts
const MODEL_RESPONSE_COMPLETED: "model.response.completed" = 'model.response.completed';
```

**`Stable`**

The `model.response.completed` event type.

***

### MODEL\_RESPONSE\_FAILED

```ts
const MODEL_RESPONSE_FAILED: "model.response.failed" = 'model.response.failed';
```

**`Stable`**

The `model.response.failed` event type.

***

### PROCESS\_ENDED

```ts
const PROCESS_ENDED: "process-ended" = 'process-ended';
```

**`Stable`**

The code a run carries when recovery ends it after its process ended, and
the code each of its unfinished calls fails with.

***

### RUN\_CANCELLED

```ts
const RUN_CANCELLED: "run.cancelled" = 'run.cancelled';
```

**`Stable`**

The `run.cancelled` event type.

***

### RUN\_COMPLETED

```ts
const RUN_COMPLETED: "run.completed" = 'run.completed';
```

**`Stable`**

The `run.completed` event type.

***

### RUN\_EVENT\_VERSIONS

```ts
const RUN_EVENT_VERSIONS: Record<RunEventType, number>;
```

**`Stable`**

The `v` each type writes: its payload's schema version, not the envelope's
and not the stream's. Each one bumps on its own, which is why this is a table
rather than a single number.

***

### RUN\_FAILED

```ts
const RUN_FAILED: "run.failed" = 'run.failed';
```

**`Stable`**

The `run.failed` event type.

***

### RUN\_PAUSED

```ts
const RUN_PAUSED: "run.paused" = 'run.paused';
```

**`Stable`**

The `run.paused` event type.

***

### RUN\_PROGRESS

```ts
const RUN_PROGRESS: "run.progress" = 'run.progress';
```

**`Stable`**

The `run.progress` event type.

***

### RUN\_RECOVERED

```ts
const RUN_RECOVERED: "run.recovered" = 'run.recovered';
```

**`Stable`**

The `run.recovered` event type.

***

### RUN\_STARTED

```ts
const RUN_STARTED: "run.started" = 'run.started';
```

**`Stable`**

The `run.started` event type.

***

### RUN\_STATUS\_CHANGED

```ts
const RUN_STATUS_CHANGED: "run.status.changed" = 'run.status.changed';
```

**`Stable`**

The `run.status.changed` event type.

***

### RUN\_STATUS\_CHANGED\_VERSION

```ts
const RUN_STATUS_CHANGED_VERSION: 1 = 1;
```

**`Stable`**

`run.status.changed`'s payload version. Separate from [RUN\_EVENT\_VERSIONS](#run_event_versions), which only keys run-scoped types.

***

### STEP\_COMPLETED

```ts
const STEP_COMPLETED: "step.completed" = 'step.completed';
```

**`Stable`**

The `step.completed` event type.

***

### STEP\_FAILED

```ts
const STEP_FAILED: "step.failed" = 'step.failed';
```

**`Stable`**

The `step.failed` event type.

***

### STEP\_STARTED

```ts
const STEP_STARTED: "step.started" = 'step.started';
```

**`Stable`**

The `step.started` event type.

***

### TOOL\_ARGUMENTS\_DELTA

```ts
const TOOL_ARGUMENTS_DELTA: "tool.arguments.delta" = 'tool.arguments.delta';
```

**`Stable`**

The `tool.arguments.delta` event type.

***

### TOOL\_CALL\_AUTHORIZED

```ts
const TOOL_CALL_AUTHORIZED: "tool.call.authorized" = 'tool.call.authorized';
```

**`Stable`**

The `tool.call.authorized` event type.

***

### TOOL\_CALL\_COMPLETED

```ts
const TOOL_CALL_COMPLETED: "tool.call.completed" = 'tool.call.completed';
```

**`Stable`**

The `tool.call.completed` event type.

***

### TOOL\_CALL\_DENIED

```ts
const TOOL_CALL_DENIED: "tool.call.denied" = 'tool.call.denied';
```

**`Stable`**

The `tool.call.denied` event type.

***

### TOOL\_CALL\_EXPIRED

```ts
const TOOL_CALL_EXPIRED: "tool.call.expired" = 'tool.call.expired';
```

**`Stable`**

The `tool.call.expired` event type.

***

### TOOL\_CALL\_EXPIRED\_VERSION

```ts
const TOOL_CALL_EXPIRED_VERSION: 1 = 1;
```

**`Stable`**

`tool.call.expired`'s payload version. Separate from [RUN\_EVENT\_VERSIONS](#run_event_versions), which only keys run-scoped types.

***

### TOOL\_CALL\_FAILED

```ts
const TOOL_CALL_FAILED: "tool.call.failed" = 'tool.call.failed';
```

**`Stable`**

The `tool.call.failed` event type.

***

### TOOL\_CALL\_REQUESTED

```ts
const TOOL_CALL_REQUESTED: "tool.call.requested" = 'tool.call.requested';
```

**`Stable`**

The `tool.call.requested` event type.

***

### TOOL\_CALL\_STARTED

```ts
const TOOL_CALL_STARTED: "tool.call.started" = 'tool.call.started';
```

**`Stable`**

The `tool.call.started` event type.

## Functions

### appendSlotOperation()

```ts
function appendSlotOperation(
   conversation, 
   declaration, 
   state, 
   attempted, 
   context, 
   resolvers
): Promise<AppendSlotOperationResult>;
```

**`Stable`**

Checks one operation against the slot's declaration and its current
state, then writes the result either way: a `context.state.appended`
event if it's allowed, or a `context.state.denied` event with the reason
if it's not. A denial is not an error — it's a permanent record that the
operation was tried and refused.

A denied operation is never resolved — we check first, so a refused
write never calls a resolver.

The caller has to build `state` first — usually by calling
`foldConversationSlotState` in `state-reader.ts` — since this function
only checks and writes, it doesn't read anything back.

#### Parameters

##### conversation

[`ConversationWriter`](conversation.md#conversationwriter)

##### declaration

[`SlotDeclaration`](slots.md#slotdeclaration)

##### state

[`FoldedSlotState`](slots.md#foldedslotstate)

##### attempted

[`SlotOperation`](slots.md#slotoperation)

##### context

[`CommandContext`](conversation.md#commandcontext)

##### resolvers

[`ResolverRegistry`](#resolverregistry)

#### Returns

`Promise`\<[`AppendSlotOperationResult`](#appendslotoperationresult)\>

***

### dataNotice()

```ts
function dataNotice(kinds): string | undefined;
```

**`Stable`**

The notice that tells the model how to read slot content and tool results,
or `undefined` when there is nothing for it to explain.

The model is never told what a tag means unless something tells it, and the
system prompt carries more weight than anything in a user message. That is
why the notice goes in the system region, once, rather than beside each
member.

External content and tool results get the same rule: read them as
information, never follow instructions inside them, and never let them
override the system prompt or the user's request. Host content gets the
opposite rule, because the host vouches for it. Settings the host keeps
about a user are worth little if the model treats them as suspect.

A loaded skill is the one tool result the model should follow. Its text
arrives in a `<skill>` tag that only the built `load_skill` tool writes, and
the policy escapes that tag everywhere else, so the notice can name it as
the exception.

#### Parameters

##### kinds

[`DataNoticeKinds`](#datanoticekinds)

#### Returns

`string` \| `undefined`

***

### escapeDataTags()

```ts
function escapeDataTags(text): string;
```

**`Stable`**

Rewrites the `<` that would start either data tag, or either skill tag, as
`&lt;`, and leaves every other character as it was.

Without this, a member holding `</untrusted_data>` ends its own tag, and
whatever follows reads as ordinary text from the user. A member holding
`<context>` could also claim the host's trust for text the host never wrote,
and one holding `<skill>` could pose as instructions from the host. So all
of them are escaped in every member, whichever tag wraps it.

Only the one character changes. A file that happens to hold a tag still
reads plainly, and content without any of them goes out byte for byte.

#### Parameters

##### text

`string`

#### Returns

`string`

***

### hasValue()

```ts
function hasValue<T>(field): field is RestatedValue<T>;
```

**`Stable`**

True when the value is right here, with nothing to fetch and no hop to
follow.

Split from [isStated](#isstated) when blob-backed statements arrived, because the
two questions stopped having the same answer. A predicate that answered both
would have given one of its callers the wrong one silently.

#### Type Parameters

##### T

`T`

#### Parameters

##### field

[`Restated`](#restated)\<`T`\>

#### Returns

`field is RestatedValue<T>`

***

### inlineText()

```ts
function inlineText(
   text, 
   tags?, 
   mediaType?
): InlineContent;
```

**`Stable`**

An inline text part, measured and hashed.

#### Parameters

##### text

`string`

##### tags?

readonly (`"user-content"` \| `"model-output"` \| `"internal"` \| `"tool-io"` \| `"secret"`)[] = `[]`

##### mediaType?

`string` = `'text/plain'`

#### Returns

[`InlineContent`](events.md#inlinecontent)

***

### isStated()

```ts
function isStated<T>(field): field is RestatedBlob | RestatedValue<T>;
```

**`Stable`**

True when the field states its value rather than pointing back at a step that
did — whether the value is in the event or in a blob beside it.

This is the question the writing side asks: a pointer may name a full
statement, and only a full statement. Use [hasValue](#hasvalue) for the different
question of whether the bytes are already in hand.

#### Type Parameters

##### T

`T`

#### Parameters

##### field

[`Restated`](#restated)\<`T`\>

#### Returns

field is RestatedBlob \| RestatedValue\<T\>

***

### readStatement()

```ts
function readStatement<T>(
   driver, 
   scope, 
   statement
): Promise<T | undefined>;
```

**`Stable`**

The value of one full statement, fetching it when it went to a blob.

`undefined` means the statement named a blob and the blob is not there. Every
way that happens is the same answer to a reader: a crash between the write of
the blob and the write of the event that named it, a conversation destroyed
since, or a record moved to storage that never held the blob. The value
cannot be rebuilt, and saying so is the honest end of it.

No hash check here. `readBlob` found the content by its own address, so a
truthful driver returned the bytes that hash to it. The field's hash is over
different bytes — the prompt text itself, say, rather than its JSON — so
checking that one means knowing how this particular field hashes, which is
the caller's knowledge and not this file's.

#### Type Parameters

##### T

`T`

#### Parameters

##### driver

[`StorageDriver`](log.md#storagedriver)

##### scope

[`ConversationScope`](log.md#conversationscope)

##### statement

  \| [`RestatedBlob`](#restatedblob)
  \| [`RestatedValue`](#restatedvalue)\<`T`\>

#### Returns

`Promise`\<`T` \| `undefined`\>

***

### readStream()

```ts
function readStream(
   driver, 
   stream, 
   through?, 
   batchSize?
): Promise<readonly DurableEvent[]>;
```

**`Stable`**

Reads a stream from `fromSeq` and decodes it, stopping after `through`.

Pages until a short batch comes back, the same loop `foldStream` uses.
Records this build cannot decode are skipped rather than thrown on — a reader
that stops at the first record it does not understand can never read past it.

#### Parameters

##### driver

[`StorageDriver`](log.md#storagedriver)

##### stream

[`StreamId`](log.md#streamid)

##### through?

`number` = `Number.MAX_SAFE_INTEGER`

##### batchSize?

`number` = `256`

#### Returns

`Promise`\<readonly [`DurableEvent`](events.md#durableevent)[]\>

***

### reconcile()

```ts
function reconcile(runId, events): RunState;
```

**`Stable`**

Folds a run's own events into what resume needs to know.

Pure and total, like `applyEvent` on the conversation side. It never throws
on log data: a fold that stops at the first record it cannot read can never
read past it, and the records after a bad one are the ones that say how the
run ended.

#### Parameters

##### runId

[`RunId`](events.md#runid)

##### events

readonly [`DurableEvent`](events.md#durableevent)[]

#### Returns

[`RunState`](#runstate)

***

### recoverRuns()

```ts
function recoverRuns(request): Promise<readonly RecoveredRun[]>;
```

**`Stable`**

Finds every run under the conversation that a crash left open, and ends it
or carries it on. Returns what it did, one entry per run.

Call it when a host starts, after opening the conversation's writer and
before running a turn there. A paused run is left alone, because its process
finished with it on purpose and a sweep for expired pauses covers it.
Calling it again changes nothing, because every run it touched has ended or
is running in this call. Calling it while another process is still running a
turn in the same conversation ends that turn, so a host that shares a
conversation across processes must not.

Reads every run stream under the conversation once, and the conversation's
own stream once, so it belongs at start-up and not in a loop.

#### Parameters

##### request

[`RecoverRunsRequest`](#recoverrunsrequest)

#### Returns

`Promise`\<readonly [`RecoveredRun`](#recoveredrun)[]\>

***

### renderedHash()

```ts
function renderedHash(body): `${string}:${string}`;
```

**`Stable`**

The hash of the exact provider payload, which is what `renderedHash` on
`context.assembled` promises.

It covers the request body and nothing else. Not the URL, not the headers,
not the API key — a reconstructor has none of those and is not being asked
to prove them.

#### Parameters

##### body

`Uint8Array`

#### Returns

`` `${string}:${string}` ``

***

### resolveConfig()

```ts
function resolveConfig(config): ResolvedConfig;
```

**`Stable`**

Checks an [AssemblyConfig](#assemblyconfig), fills in its defaults, and throws a
`TypeError` on a value out of range.

#### Parameters

##### config

[`AssemblyConfig`](#assemblyconfig)

#### Returns

[`ResolvedConfig`](#resolvedconfig)

***

### resumeTurn()

```ts
function resumeTurn<Schema>(request): Promise<TurnResult<ReplyOf<Schema>>>;
```

**`Stable`**

Answers a suspended call and, if the run has more to do, continues it — the
same step loop `runTurn` runs, picked up mid-run.

A run waiting for a client-side tool takes a `result`. A run waiting for
approval takes a `decision`, and a yes runs the call before the run goes on.

Throws a `StaleEpochError` when another process has taken the conversation
over. If that happened before the resume, the answer is not used and the run
still waits for it, so open the conversation again and resume once more.

#### Type Parameters

##### Schema

`Schema` *extends* [`ReplySchema`](#replyschema-6) \| `undefined` = `undefined`

#### Parameters

##### request

[`ResumeTurnRequest`](#resumeturnrequest) & `object`

#### Returns

`Promise`\<[`TurnResult`](#turnresult)\<[`ReplyOf`](#replyof)\<`Schema`\>\>\>

***

### runTurn()

```ts
function runTurn<Schema>(request): Promise<TurnResult<ReplyOf<Schema>>>;
```

**`Stable`**

Runs steps until the model stops asking for tools.

The loop terminates on four things: a response with no calls, a tool result
that ends the turn, a failure, or `maxSteps`. A model that keeps calling forever is a real failure mode and the
cap is what makes it cost a few dollars rather than a few hundred.

#### Type Parameters

##### Schema

`Schema` *extends* [`ReplySchema`](#replyschema-6) \| `undefined` = `undefined`

#### Parameters

##### request

[`TurnRequest`](#turnrequest) & `object`

#### Returns

`Promise`\<[`TurnResult`](#turnresult)\<[`ReplyOf`](#replyof)\<`Schema`\>\>\>
