# The evaluation harness

How runs get replayed, scored, and compared.

Not covered here: dashboards and result UI, statistical inference, online evaluation, and
canarying.

## The harness is one reader and one writer of things that already exist

It is not a subsystem.

- A **scorer** is a projection over a durable log, the same kind of thing audit is.
- A **replayed run** is a run, with its own `runId`, log stream, `seq` space, events, and
  barriers. Nothing downstream has to learn a new shape.
- A **fixture** is a recorded `tool.call.completed` or `tool.call.failed` payload, read back.
- A **dataset** is a store of cases, each holding its own copies of the content it needs, taken
  at capture. It is the one thing here that is not a projection: it folds no stream, keeps no
  read position, and appears in no register. It learns that content was erased by asking the
  log, never by being told.
- An **LLM judge** is a sub-run with `parentRunId`, exactly as summarization already is:
  metered, evented, failable, provenance-linked.

The log-first topology pays for itself twice here. Isolation is free, because sinks read
specific logs rather than subscribing to a global bus, so production sinks are simply never
pointed at eval streams. And everything the harness reads is already durable for reasons that
had nothing to do with eval.

```
  Recorded event log
    │   │   │
    │   │   └─ mode 0 ─────────────────────────────► [scorers] ──► Score events
    │   │        no execution at all                                (eval store)
    │   │
    │   └───── mode 1 ─► [fixtures] ─► Harness ─► Eval event log ─► [scorers]
    │            one recorded run       (the shim    (a normal run,
    │                                    answers      model live)
    │                                    every
    │                                    tool call)
    │
    └───────── mode 2 ─► [capture] ─► Dataset ─► Harness ─► many eval logs ─► [scorers]
                 in bulk               (copied)   (× variants × trials)
```

## Three modes, shipped in order

**Mode 0, observational scoring.** Score recorded runs. No execution, no fixtures, no matching
problem. A scorer is a pure function over a run's durable log, and what it says lands as a score
row — see [Scoring](#scoring) for why that is a row rather than the event this document once
called it.

This is offline evaluation of production traffic: what fraction of yesterday's runs ended in a
failed tool call, or judge-rate the final answers of this cohort. It ships first because it is
useful alone and every later mode reuses its output path.

**Mode 1, counterfactual replay.** Re-execute a recorded run under a modified configuration.
Model calls are live, because that is the point. Tool calls are answered from fixtures. The
output is a new run whose log can be scored and diffed against the source.

Mode 1 is built. `packages/eval` holds the fixture reader, the matcher, the shim, the replay
driver, and the divergence comparison; `packages/run` holds the seam the shim hangs on. What is
built is described in the present tense below, and what is not says so.

**Mode 2, experiments.** Datasets times variants times trials. Counterfactual replay in bulk,
with declared configuration deltas and repeated trials per case, producing score distributions
per variant.

Mode 2 is built, in two halves. The first is the case shape, a store that holds cases and
versions a dataset's membership, capture, a sampling rule for doing that in bulk, the
case-driven replay, and the sweep that carries an erasure of the source into the copies. The
second is experiments: a declaration with a required spend ceiling, variants as deltas over a
baseline, trials, a runner that walks the multiplication, and distributions over what came out.
Both are in the present tense below, and what is still deferred says so and names its trigger.

**Verbatim byte-level replay is deliberately not a mode.** Re-rendering recorded context and
comparing hashes is reconstruction verification, which already exists. A fourth mode
duplicating it would create two owners for one property. The harness invokes reconstruction
where it needs it and does not reimplement it.

**Replay does not require reconstruction.** It requires recorded facts: tool results, messages,
recipes. Tier-1 and tier-2 durability already provide those, so a `snapshot-only` run is fully
replayable and fully scorable.

## Fixtures and the execution shim

In modes 1 and 2 the harness interposes an **execution shim** between the loop and every tool.
The loop does not know it is being replayed: same code path, same events, same barriers.

**The shim is something the loop consults, not a wrapper around the tool registry.** A turn
may carry a fulfiller, and where it does, every tool call goes there instead of to a handler.
The wrapper was the obvious shape and it is wrong twice. It would make the loop write
`fulfilledBy: {kind: 'tool'}` for a call no tool ran, which is a false statement in an event
that lasts forever. And it could not answer a client-side call at all: a client-side tool has
no handler to wrap, so the loop would go on suspending and waiting for a client that is not
coming.

**Answering is total. There is no "I have nothing" reply.** A fulfiller returns a result or a
failure, and a miss is one of those two — never a hand-back. The reason is where the fall-back
would land: the line that calls a real handler. A tool that changes the world would then run
against the world at exactly the moment its recorded answer was missing, by default, on the
path nobody tests. With no such reply, that line sits in a branch the fulfiller path returns
before, and "an effectful tool never runs under a replay" is a fact about the control flow
rather than a rule someone has to keep.

**The shim sits after two decisions the loop still makes for itself.** A call naming a tool
this run never declared is denied, and arguments that are not parsable JSON are denied, both
before the shim is reached. Both are the framework deciding about this run's own configuration
and the model's own output — the system's own pure functions, which re-execute — so a replay
writes the denial a live run would write. Taking a tool away and replaying is the plainest
counterfactual there is, and it works because the denial is re-made rather than read back.

**An effectful tool never executes live under the shim. No exception, no flag, no experiment
override.** The whole value of replay-from-recording is that it is safe to run against
production traffic, and one configuration option that lets a replayed run send an email
destroys that property. Effectful tools resolve from fixtures or the call fails and the model
is told so. A miss policy may simulate an effectful tool's result. It may never perform it.

**Where fixtures come from.** The `tool.call.requested` and `tool.call.completed` pairs on the
source run's log and its sub-runs' logs, plus the blobs their `ContentPart`s reference. A run's
parent is on the envelope of every event it writes, so one record per stream finds the whole
tree, and sub-runs nest — a compaction inside a summarization — so the walk goes all the way
down. Failures are fixtures too, and replaying a recorded failure is a first-class use: does
the new prompt recover better from this timeout?

Client-fulfilled calls are fixtures like any other. The shim answers immediately, so the
suspension machinery never engages. `run.paused` and `run.resumed` from the source are facts
about the recording, not instructions to the replay.

**Four kinds of recorded call are left out of the set, and each for the same reason: there is
no honest answer in them.**

- A request nothing answered. It was denied, it expired, or the run died — in none of those is
  there a result to replay.
- A request whose arguments were dropped as a secret, kept in a blob, or never finished as
  JSON. Neither shipping tier can compare those to a live call's arguments, so such a fixture
  could only ever sit in the pool as a candidate nothing would pick.
- A completion whose result was dropped as a secret. Keeping it would be worse than dropping
  it: it would match a call, be spent, and then have to miss — which would stop a second
  recording of the same call from answering.
- A prior replay's own inventions. The run being read may itself have been a replay, and
  `fulfilledBy` kind `system` with no `fixture` block is the shim's own stand-in or its own
  miss. Loading one would present a hole in that replay's matching as something a tool did. A
  replayed answer that _does_ name a recording stays, because the tool really did say that
  once.

**Fixture provenance is evented.** Every shim-answered call writes `fulfilledBy` kind `system`
on the eval run's log, and where a recording answered it, a `fixture` block of
`{sourceRunId, sourceToolCallId, matchTier}`. Every answered call is traceable to the recorded
call that answered it, with no side channel.

**A replayed failure does not complete, so `tool.call.failed` carries `fulfilledBy` too.** The
field is new, optional, and the event's version stays at 1 — a record written before it existed
reads back as "not replayed", which is what it was. Without it, a replayed timeout on the eval
log would be indistinguishable from a timeout that happened there, and the promise above would
hold for results and quietly not for failures.

**An answer with no `fixture` block is how a reader tells a stand-in from a match.** A stub
answers from a declaration and has no recorded call behind it, so there is no source call id to
name and inventing one would be a lie in a permanent event. The absence is the signal.

**Approvals and guardrails split deliberately, and neither half exists yet.** Recorded
`approval.*` outcomes are meant to replay as fixtures, because the human decision is an input
being held constant, and guardrails are meant to run live, because `guardrail.evaluated` is a
pure function of policy version and inputs and re-running it under a new policy version is
itself a first-class eval. Nothing in the framework writes either event today, so mode 1
replays no approvals and re-evaluates no guardrails. Both halves stay written down to hold the
ground: the first thing to write one of those events has to land on the right side of the line,
and the line is easier to draw now than to redraw then.

The dividing line generalizes: **facts from outside the system replay as fixtures, and the
system's own pure functions re-execute.**

**A replay reads the source and writes somewhere else.** It copies the recorded transcript up
to the run's entry point into a conversation the caller names, and runs there. Appending into
the source conversation would move a live person's head and put made-up messages in their tree,
and not doing that is the whole reason a replay is safe to point at production traffic. The
entry point is the head the recording's first `context.assembled` names, not the message that
triggered the run: the two differ exactly when a pre-assembly hook appended something, and in
that case the hook's message belongs in the copied transcript.

**A run whose prompt held slot content is refused here, and a case of it is not.** A hook's
other output is a slot operation, and that one does not come along — a slot's members are folded
from the source conversation's own stream, and only the message path is copied. Replaying such a
run from a run id alone would send the model a prompt missing whatever the slot held, and nothing
downstream would say so. The refusal stayed when capture was built rather than going away with
it: a caller that brings only a run id still has nowhere to get the members from, and the honest
answer to that caller is a refusal naming the way out. The way out is to capture the run as a
case and replay that, which is [Datasets](#datasets) below. A run that declared a slot and put
nothing in it replays like any other, because its prompt is one this can rebuild.

## Matching, and divergence as signal

The replayed model will not ask for exactly the recorded calls. Different arguments, different
order, extra calls, missing calls. Sometimes that is noise. Often it is the result: an
experiment testing "does the new prompt make fewer redundant searches" wants divergence and
measures it.

So the matcher never polices divergence. Its job is to answer calls where an answer honestly
exists, and to record what happened where one does not.

For each requested call, in order, first hit wins. Every consumed fixture leaves the candidate
pool, so a fixture answers once.

| Tier         | Status       | Rule                                                    | Notes                                                                               |
| ------------ | ------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `exact`      | Built        | Same tool, canonicalized-arguments hash equal           | Stable key order, declared-incidental fields stripped                               |
| `identity`   | Built        | Same tool, declared `identityFields` equal              | The tool says which arguments are the call — `{path}` for a file read               |
| `matcher`    | **Deferred** | Host-supplied matcher accepts a candidate               | Versioned, pure function of the requested call and candidates. No clock, no network |
| `positional` | **Deferred** | Same tool, next unconsumed occurrence in recorded order | Brittle but sometimes right. Opted into per tool, never a silent default            |
| —            | Miss         | Nothing above answered                                  | Falls to the miss policy below                                                      |

**The replay tries the built tiers and nothing else, and a tool that opted into a deferred one
still misses.** A tool whose spec sets `allowPositionalMatch` gets no positional matching, and
the failure message says the tier is not built rather than letting the miss read as a fixture
set with a hole in it. The list the loop walks is the built tiers, so a call can only ever be
answered at a tier that exists — driving it off the full vocabulary would try one that does not.

A matcher's purity buys eval reproducibility rather than audit integrity, but an eval you
cannot rerun is noise, so the discipline is the same.

`identityFields` and the canonicalization rules live in a tool's **eval spec**, passed next to
the declaration when the tool is registered. Declared, not host-coded, so the framework can
match, report, and diff tools it has never heard of.

**The identity tier declines for a call that supplied none of its identity fields.** Not just
for a tool that named none — for any call that passed none of them. Both cases key to the empty
object, and an empty object equals every other empty object, so matching on it would answer
every call to that tool with the first recording of it whatever the arguments were. A misspelled
field name, a nested one, and a genuinely optional one all land there, and all three would have
been silent: the tier is one a comparison treats as fully faithful, so the wrong answer would
have read clean. Declining costs a miss, and a miss is loud.

The spec is separate from the declaration, and opt-in, on purpose: writing a tool should not
require knowing how replay works. A tool that registers no spec still replays, at the strictest
settings — it matches only when every argument agrees, never by position, and a miss fails. That
is the loud failure rather than the quiet one, which is what makes opting out safe to do by
accident.

**A spec is read from both places a host can write one.** The spec registered beside a tool's
handler is where the tool's own author says what an incidental argument is for that tool; a
replay may also pass its own, and those win. Reading only the replay's would mean a host that
did exactly what registration asks for got the strictest settings anyway, with nothing saying
its spec had been skipped. The registry itself never reaches the shim — only the specs do, which
is what keeps "nothing the shim holds could run a tool" true by construction.

**Miss policy**, declared in the tool's eval spec with a per-experiment override. A tool with no
spec fails on a miss:

| Policy     | Status       | Semantics                               | Constraints                                                                                                                |
| ---------- | ------------ | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `fail`     | Built        | The call fails, evented normally        | The only option for an effectful tool while `simulate` is deferred                                                         |
| `stub`     | Built        | The static result the spec declared     | For tools whose result rarely matters, like a clock or a feature flag                                                      |
| `simulate` | **Deferred** | An LLM-simulated result, from a sub-run | Metered like all spend. Result tagged `simulated` so scorers can discount it                                               |
| `live`     | **Deferred** | Execute against the world               | Only for tools whose spec claims `safeToReplayLive`, and only when the experiment opts in. Results tagged `live-divergent` |

**Mode 1 has `fail` and `stub`. The other two rows describe what they will do, not what they
do.** They are in the table because a policy added later must not contradict what the tool spec
already promises, and a row is the cheapest way to hold that ground. A spec asking for either
one gets a failed call saying the policy is not built, rather than a quiet fall back to `fail` —
falling back would contradict what the spec declared.

**`fail` fails the call, not the step.** The doc used to say the step, and the loop says
otherwise: `tool.call.failed` is written, the model is handed an error `tool` node the way it is
for a tool that threw, and the step completes and the run carries on. That is the same shape a
live failure has, which is the point — the model gets to recover from a missing fixture exactly
as it would recover from a timeout, and whether it does is a thing worth measuring.

Four codes come out of a miss, and they say which rule was hit rather than all reading
`fixture-miss`:

| Code                    | What happened                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `fixture-miss`          | Nothing matched, or the matched recording's content could not be read              |
| `stub-refused`          | The spec says `stub` and the run's own declaration says the tool changes the world |
| `stub-not-declared`     | The spec says `stub` and carries no result to stub with                            |
| `miss-policy-not-built` | The spec asks for `simulate` or `live`                                             |

**A `stub` policy carries the result it stubs with, on the spec, and the type makes the pair
inseparable.** The policy and the result are one union rather than two independent fields, so a
spec naming `stub` with nothing to answer with does not compile, an effectful spec cannot carry
a result at all, and a result under any other policy is refused. The declaration parser checks
the same three rules for a spec that arrives as data, because a declaration is local config and
a typo in it should be a startup error rather than a call with no answer found weeks later
inside a replay. An empty `content` is allowed: a tool that answers with nothing is a real tool.

**A stub is refused at answer time for an effectful tool even so.** Specs are looked up by tool
name, and a tool that was read-only when its spec was written can be effectful in the run being
replayed. The types cannot see across that gap; the run's own declaration can, and it wins.
Answering "it worked" for something that moves money is the one answer worse than failing.

**`simulate` waits on evidence, and the trigger is named.** A simulator needs a prompt contract,
and a prompt contract written before mode 1 has run against recorded traffic is a guess about
which misses happen — which tools have holes in their fixture sets, and whether the hole is a
missing argument, a changed schema, or a tool that simply was not called that way before. The
miss log answers that; nothing else does. Build the simulator when it says so. Deferring costs
nothing, because a new miss policy is additive.

The miss log is not built either. Every miss is on the eval run's log as a `tool.call.failed`
with one of the four codes above, so the raw material is durable from the first replay; what is
missing is the reader that gathers them across runs into "which tools miss, and why". That
reader is the thing to build before the simulator, not after.

**`live` waits on someone wanting it**, which is a different kind of waiting. Its risk is not
that the design is unproven but that the blast radius is real, so it trails until an experiment
exists that cannot be run any other way.

**Divergence taint.** Once a replayed trajectory has materially departed from its recording,
comparison to that recording weakens. The run stays valid and scorable.

The harness marks the first step that departed and every step after it. Three things count as
departing:

- **A tool call the shim answered without a recording that matched it well.** A stand-in
  result, a miss, or a match at some tier weaker than `identity`.
- **The model's message differing from the recorded message at the same step**, compared by the
  hashes the content parts already carry. The parts and not the tool calls: a call the recording
  never made has no fixture and taints under the first rule, and a call matched at `identity`
  tier is one the tool itself says is the same call, so counting its incidental arguments as a
  difference here would undo what the tier means.
- **The framework refusing a call here that it did not refuse there**, or refusing a different
  one.

**"Below `identity`" was ambiguous and is settled as "not `exact` and not `identity`".** Read
the old way, nothing could ever trigger it, since no weaker tier is built. Read this way, a
stub and a miss both count — and they should. A stand-in result is further from what the
recording said happened than any matched call could be, so an answer with no recorded call
behind it is the strongest kind of departure, not an absent one.

**The third rule is there because a refused call reaches nothing else.** A denial writes no
`fulfilledBy` at all and consumes no fixture, and the comparison of what the model said covers
the parts of a message rather than the calls in it. Without this rule, the plainest mode-1
counterfactual — replay this run with that tool taken away — reported the denying step clean.
Not silently forever: the step after it almost always says something different, so taint
arrived one step late rather than never. Late is still wrong on the step a reader would look at
first.

**Taint is derived from two logs after the fact. It is not an event and not a field.** A run
would have to be holding the recording and know it was replaying to mark its own steps, and
that is exactly the thing "the loop does not know it is being replayed" forbids. Computing it
afterwards from four already-written streams — each run's own and each run's conversation's —
makes "taint is reporting, never control flow" true by construction rather than by discipline,
because there is nowhere for it to change what a run does even if someone wanted it to.

The comparison carries its own version, and that version has already moved once, to 2, when
refused calls started counting. What taints is local code rather than a permanent event, so it
can be revised — but a change to what counts as departing changes every number computed from
it, so a number has to say which rules produced it.

Scorers decide what to do with it. Trajectory-shape metrics typically ignore it, and
"matches recorded answer" metrics typically stop at it. Taint is reporting, never control
flow. It stops nothing. Nothing reads it yet: a scorer's only input is the run summary, which
holds no taint and no source run, so taint-aware scoring is a seam still to be traced.

**What matching cannot fix.** A recorded multi-turn conversation embeds user turns that
responded to the old assistant output. Replay changes turn _k_, and the recorded user turn
_k+1_ — "yes, do that" — may now point at a different "that". No matcher repairs semantic
incoherence in held-constant user input.

The honest options are to cut cases at exchange boundaries, to replay through with taint doing
the flagging, or to simulate the user. This limitation is fundamental to counterfactual replay
everywhere.

**A case is one exchange.** Cut at the boundary, and let taint flag the cases that were cut
badly. A simulated user is a second model improvising inside the measurement, and an experiment
already runs trials because the first model is stochastic — adding a second source of variance
to the thing being measured makes the distribution harder to read, not the coverage wider.
Multi-turn arrives as a variant kind if the single-exchange suite runs out of things to catch.

## Impurity in replay

The dividing line above, applied to everything impure a run touches, so the next impure thing
added to the framework knows where it goes.

| Source of impurity                 | In a live run                                                                        | In replay                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool execution                     | The world                                                                            | Fixtures via the shim                                                                                                                                                                                                                                                                                                                     |
| Pre-assembly hook (retrieval etc.) | Runs, impure by design                                                               | **Does not run.** Its recorded messages are already on the path that was copied, so they come along as data. A hook's slot operations do not — see below. There is no `rerunHooks` knob and a declaration naming one is refused: a replay has no field to be handed hooks through, which is what makes "the hook does not run" structural |
| Human approvals                    | A human decides                                                                      | Recorded outcome as fixture — **when there is one.** Nothing writes an `approval.*` event yet, so no approval replays today                                                                                                                                                                                                               |
| Guardrails                         | Evaluated live                                                                       | Re-evaluated live under the experiment's policy version — **when there is one.** No guardrail code exists yet, so this is vacuously true and the model really is the only live thing                                                                                                                                                      |
| Wall clock                         | `assembledAt`, from the log writer                                                   | A new run has a real clock, but where the date enters the prompt comparability dies. Pinning `assembledAt` to the recorded value is a caller decision, not a feature: a turn already takes its clock                                                                                                                                      |
| Sampling entropy                   | **Nothing records one.** `rngSeed` is an optional recipe field and no policy sets it | A seed is minted per trial and kept on the trial's row, never on the recipe. **Nothing reads it either** — no policy samples and no adapter takes a seed, so it names a sample rather than fixing one                                                                                                                                     |
| Model responses                    | The provider                                                                         | **Live, deliberately.** The one impurity replay exists to expose. Eval runs are therefore nondeterministic, which is why experiments need trials                                                                                                                                                                                          |

The pattern to preserve: facts from outside the system are held constant as fixtures, the
system's own pure functions re-execute, and the thing under test runs live and is the only
thing that does.

**"The hook's emissions replay as data" is true of its messages and false of its slot
operations, and only the second half needed a decision.** A message a hook appended sits on the
recorded path, so copying the path brings it along. A slot operation does not: a run-scoped
slot's members are folded from the run's own stream, and a conversation-scoped slot's from the
source conversation's, and a replay has neither. So the prompt would be short by whatever the
slot held, with nothing on either log saying so. A replay given only a run id refuses that run
rather than running it. A case carries the members, so a replay of a case seeds them and runs —
[Datasets](#datasets) says how, and what a case cannot carry.

**No hooks can be passed to a replay at all.** There is no field for them, which is what makes
"the hook does not run" structural rather than a rule someone has to keep. The tempting
shortcut — register one synthetic hook whose job is to re-emit the recording's slot operations
— was not taken: it would put a hook version in every eval run's recipe that the source's does
not have, and constant noise in the recipe diff is a price paid by the highest-value debugging
view this architecture has.

**A compaction inside a replay is an ordinary sub-run.** The summarization turn a compaction
spawns is built without the fulfiller and without the eval block, so it offers no tools, needs
no fixtures, and its own model call is live. It records `runKind: 'conversation'` with a
parent, which is what it is.

## Datasets

**Capture is promotion, because the log forgets.** Log retention is bounded and a regression
suite must not be. So capturing a case copies what it needs out of the operational log into a
dataset store. It does not hold references into a log that will age out beneath it.

**A case is one exchange**: the path up to the node the recorded run assembled its first step
against, plus everything that run appended. Cut at that boundary, and let divergence taint flag
the cases that were cut badly. The entry point is that first recipe's `headNodeId` and not the
message that triggered the run — the two differ whenever a pre-assembly hook appended something,
and that message belongs in the copied transcript.

| Field                             | Notes                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `caseId`, `datasetId`, `tenantId` | Cases are immutable. A case never crosses a tenant: capture refuses a dataset in another one, the same outright refusal a replay makes                       |
| `provenance`                      | Source tenant, conversation, run, and entry node; capture time and capturing principal. Recorded ids and nothing else                                        |
| `basis`                           | The host's asserted reason to keep the copy, including whether it outlives erasure of the source. Capture refuses without one                                |
| `content.transcript`              | The source tree path up to the entry point, node ids stripped. A hook's message is on that path, so it comes along as data                                   |
| `content.slots`                   | The slot members the prompt held at the entry point, in render order, copied out of the first recipe                                                         |
| `content.slotsChangedMidRun`      | Whether the run wrote its slot block again after that step. A case cannot carry those writes, so a replay refuses rather than sending a prompt that is wrong |
| `content.fixtures`                | The recorded tool call pairs a replay may answer from, sub-runs included                                                                                     |
| `content.reference`               | Every message the run appended — the model's and the tools' alike — plus how it ended and why each response stopped                                          |
| `content.blobs`                   | The bytes behind every blob-backed part in any of the above, keyed by content hash                                                                           |
| `sourceErasedAt`, `tombstone`     | Written when a sweep finds the source erased. See below                                                                                                      |

**Everything erasable sits under one optional `content` field**, which is what makes tombstoning
structural rather than a rule spread over six fields. A reader that has content in hand has all
of it, and a reader that has none cannot half-read a case that was erased.

**Reference outputs are not instructions.** Nothing replays them. A case that reproduces them
exactly and a case that departs are both valid runs, and which of those matters is a scorer's
decision. Human-authored gold labels have no field yet; the first scorer that needs one is what
should shape it.

**The version is on the dataset, not on the case.** A dataset starts at 1 and goes up by one on
every membership change — a case added, a case tombstoned — because a score is meaningless
without the exact membership it ran over. Membership is kept as intervals, a case belonging from
the version it was added at until the version it left at, so "the membership at version N" is a
query rather than a stored snapshot and a bump is one row's update. Recording that a source was
erased is not a bump: the case is still in the dataset with the same copies, so nothing a score
ran over has changed.

**The slot half of a case copies what the prompt held; it does not fold.** The obvious reading
of "initial state" is a fold of the source conversation's slot operations, and that was never
possible: folding needs the slot declarations — name, shape, scope — and nothing in the recipe
records them. The rendered block in the first recipe is the answer instead, and it is exact for
the thing that matters, because it is the members the prompt actually had. What it costs is
stated rather than hidden: the block is post-budget, so a case carries what the prompt held and
not the full membership, and a variant that raises `maxMembers` cannot recover members the
recording evicted.

**A slot `ref` member stays a ref.** Resolving one into a value at capture would empty the
resolver versions the recipe records, and the recipe check would then read every case-driven
replay as misconfigured against its source. This is not a pin the "copy, do not pin" rule
forbids: that rule is about reaching back into the log, and a `ref` member points at host content
outside the framework, which slots pin by design. The honest cost is that such a case is only as
reproducible as the host's resolver.

**A case's members are seeded as ordinary slot operations on the eval conversation, written
straight to its stream rather than through the writer that stages a slot write.** Going through
that writer would re-run the resolver and pin whatever it says today, which would hide the very
drift a pin exists to expose. Each seeded operation is unanchored, meaning it applies from the
start of the conversation — also the only thing that could work, since the copied transcript gets
fresh node ids and an anchor from the recording would name a node this tree does not have.

**The declarations come from the caller, not from the case.** What `maxMembers` is, which
renderer runs, who may write: that is configuration under test, and configuration is what a
variant varies. The case says what was in the slot; the request says what the slot is. Which
means the request can disagree with the case, so four ways of disagreeing are refused rather than
producing a quietly shorter prompt. A slot the case holds members for that the run does not
declare. A slot declared `run` or `local` scope, whose members fold from the run's own stream —
and that stream does not exist until the turn opens it, so there is nowhere to put them. A slot
declared the other shape from the one the recording had, where a keyed member written as
`state.add` is silently ignored by a register and a keyless one as `state.set` by a set. And a
case whose recorded run wrote its slot block again after the first step, which a case cannot
carry at all.

**Fixtures copy, they do not pin.** A case takes its own copy of the content it needs when
it is captured, into the dataset's own store. Destroying the source conversation never waits
on a dataset, no lagging registration can hold a deleted user's bytes in place, and the
harness stops needing to reach into storage semantics at all. The fixture set is the one
`loadFixtures` already builds, which deliberately drops a prior replay's own stand-ins and
misses — so a case holds the recorded pairs minus those, not every call the log mentions.

**Copying blobs is nearly free, because a blob's address has no conversation in it.** It is
`blob:` plus the content hash, so a `ContentPart` copied untouched resolves in whatever namespace
later holds those bytes under that hash. Nothing rewrites a part at capture and nothing rewrites
one at replay; the bytes travel beside the parts as their own hash-keyed list, and putting them
into an eval conversation is all it takes for the copied parts to resolve there. A `dropped` part
is copied as it stands and never resolved — it says a secret was here and was thrown away before
the event was written, so its absence is not a missing blob.

**Capture is all or nothing.** A blob it cannot read refuses the whole case rather than writing
one with a hole in it. A hole would come back weeks later as a fixture miss inside a replay,
which is exactly what promoting the exchange was meant to prevent. Capture also refuses a source
already marked deleted, and asks again once the case is written, because the erasure can land
while the capture is reading. On that one path the refusal comes after a write: the case exists,
so it is recorded as erased and tombstoned like any other, and the dataset's version moves twice
for an exchange that ends with no live copy. The alternative is a copy nobody knows to go back
for.

**Deletion reaches datasets, and suites rot on purpose.** Copies do not dodge erasure. A sweep
reads whether the conversation each case was copied from has been erased, and where it has,
records the date on every case copied from it and tombstones the ones whose asserted basis does
not outlive that: the row, the provenance, the basis and every score anyone computed from the
case survive, the copies are destroyed, and the dataset version bumps.

**That is a sweep and never a registration**, which is the opposite of what this document used to
say. The obvious design is for the dataset store to register as a reader so marks are delivered
to it, and that design is the failure this one exists to avoid — a registered reader holds
destruction until it has caught up, so a dataset that fell behind or was switched off would keep
a deleted person's bytes in the log for as long as it stayed behind. There is no name to
register, either: the store folds nothing and saves no checkpoint, so there is nothing for it to
be behind on. What a sweep costs is latency, and a copy that outlives its source until the next
sweep is a copy the next sweep destroys. What it buys is that a copy can never delay an erasure.

A registration could not have covered the case that matters most anyway. A mark can be delivered;
a conversation that was marked and then destroyed before the store ever heard has no mark left to
deliver. A sweep still finds it, because a destroyed conversation reads as an empty stream and a
case is proof that stream was not always empty.

**The comparison at erasure is between two recorded facts and nothing else**: the source is gone,
and the host said at capture whether this copy outlives that. Whether the host was right is the
legal question, and it stays on the row with who asserted it and when. A case kept under a basis
that survives still records `sourceErasedAt` — without it, "kept because the basis survives" and
"never had an erased source" would be the same row, which is exactly the population a later legal
answer needs to be able to select.

So a regression suite built by sampling production decays as users exercise erasure. That is
correct behavior. Plan for it rather than fight it: keep the stable core of a suite synthetic
or explicitly consented, and treat production-sampled cases as a rotating cohort.

**Sampled capture** reuses the existing escape hatch as its mechanism. Policies like "one in
every N successful runs, every failed run" are a rule over a list of recorded runs, not a new
pipeline — nothing there holds a position or registers for anything, so a sampler that falls
behind and loses a run to destruction simply captures the next one. Capture dedupes on the run
and its entry point, so running the rule twice over the same conversation writes nothing the
second time and does not move the dataset's version.

**Capturing production content requires the host to assert a retention basis, recorded on the
case.** No assertion, no capture. What counts as a valid basis — consent, synthetic derivation,
a contractual term — is a legal question and stays open; the framework does not answer it and
should not pretend to. What the framework can refuse is to hold a copy of someone's content
that nothing claims a reason to hold. Recording the assertion at capture time means whichever
answer legal gives is a filter over existing rows rather than a rebuild, and a case captured
without one is not a case that has to be re-litigated later — it never existed.

The one field with no default is whether the basis outlives erasure of the source. A host that
decided and a host that forgot must not produce the same row, so the answer is required and an
absent one is no basis rather than a false one.

**A case's copies live in the dataset store, not in a conversation of the case's own.** The
alternative is attractive — a conversation per case reuses `putBlob` and `destroyConversation`
and nothing new is needed — and it is wrong twice. Destroying a conversation runs through the
deletion gate, so a stuck audit reader would hold up an erasure the dataset is obliged to
perform. And a conversation per case would put dataset copies into `listConversations` and
`findMarkedConversations`, where a sweep sees them as ordinary conversations while the basis
justifying them sits somewhere that sweep cannot read. The rule the driver states still holds
here: content half-erased is not erased, so the case row and the case's bytes go in one
transaction.

**Mode 1 makes a copy of user content and has none of this machinery.** Worth stating plainly,
because two things above make it sound otherwise. The replay copies the recorded transcript
into its own conversation, and a fixture whose recorded result lived in a blob is read from the
source and written inline into the eval run's log and the eval conversation's tree — the only
place mode 1 unavoidably materializes source content. "Fixtures do not copy" means no blob is
written into a store that outlives the source, not that no bytes move.

What follows is the deliberate part: the copy is a conversation the caller named, and a
conversation is the unit of deletion, so the existing deletion mark reaches it with no new
retention concept. Marking it deleted is the caller's job.

**An eval conversation is derived state, and for a case-driven replay that is now a whole
answer.** The case is the durable copy under a recorded basis, so the conversation a replay
leaves behind can be marked deleted once the scores are durable, and a new starting point is
another run of the same case rather than a conversation kept alive on the chance somebody
re-scores it. Two things this does not reach, and both are ordering rather than mechanism.
Re-scoring one specific run still needs that run's own log, because re-running the case draws a
different sample from a stochastic subject. And the divergence comparison takes two run addresses
and reads both logs, so it cannot yet be pointed at a case's stored reference outputs — until it
can, "keep the source until taint is computed" still applies to a case-driven replay, and a
perfect replay of a case whose source has been destroyed reads as tainted from step 0.

## Experiments

**The recipe fields are the variant axes.** Everything `context.assembled` records for
explainability — model, sampling params, `systemPromptVersion`, `assemblyPolicyId` and its
version, `toolSchemaVersions`, `placementPolicy`, where the slot block went, the restatement
cadence — is the space of things an experiment varies. A **variant** is a declared delta over
the baseline configuration in exactly those terms, so there is no parallel vocabulary for
configuration to drift out of step with.

**Two things that sentence promised and the build could not deliver, both named here rather
than left to be found.** `guardrailPolicyId` was in the list above and is on no event: there is
no guardrail code in this framework, so there is nothing for a variant to vary. A variant naming
it is refused when it is declared, with a message saying there is no guardrail code here to read
it.
And five knobs a variant genuinely can move never reach the recipe at all — `maxSteps`,
`defaultSuspensionTimeoutMs`, `budgetLimit`, `headroom`, and the miss-policy overrides.
`budgetLimit` and `headroom` are left off deliberately, because they change which nodes survive
rather than how a surviving node renders and the deviations list already says that; the other
three were simply never there. So "the eval run's recipe records the variant automatically" is
true of the model, the sampling, the prompt version, the tool schemas, the placement and the
slot block, and false of those five. [Still to decide](#still-to-decide) carries what would end
it.

**The recipe summary a scorer reads was missing three of the fields it needed, and sampling was
the one that mattered.** Two variants differing only in temperature came out of the fold looking
identically configured, so `recipeMatches` — the scorer whose whole job is catching a
misconfigured experiment — would have passed the one comparison it exists to fail. The
restatement cadence was missing beside it, which changes bytes on every step past the cadence,
and the pre-assembly hook versions, which are a hole in scoring recorded production traffic
rather than a variant axis. All three are on the summary now, which moved `SUMMARY_VERSION` and
not `recipeMatches`: that scorer builds its id out of the field names it was handed, so a check
naming `sampling` is a new scorer whose scores pool on their own, and no check anybody could
already have written gets a different answer. Nothing rescored.

**A delta is a closed record, and what it does not name it does not change.** Every key is
written out, so a variant naming something this build cannot set is a compile error for a host
writing TypeScript and a refusal at declaration time for one reading configuration off disk —
the same posture a tool's eval spec already takes, and for the same reason. A declaration is
written by a person and read back much later, after the budget has been spent, which is the
worst possible moment to learn that half of it was ignored. A field a variant does state
replaces the baseline's whole: half a sampling block is not a sampling block, and a partial one
would fall back to the framework's defaults rather than to the baseline's numbers, so a variant
meaning to move one number would move three and the report would credit the change to the one it
named. Miss-policy overrides are the one exception and they layer per tool name, because an
override says something about one tool and nothing about the others.

**Half the axes are values and half are objects with methods, and only the first half fits in a
stored row.** A model name, a temperature, a step ceiling are data. The adapter, the renderer,
the assembly policy, the estimator, the resolver registry are code. A variant names those by id
and the host hands the runner a catalog of ids at start; an id the catalog does not hold refuses
the variant before it runs anything. Silently keeping the baseline's renderer under a variant
that says it swapped one is the exact failure this half exists to prevent.

An **experiment** is a dataset id, a dataset version, a baseline, variants, trials per case,
miss-policy overrides, a spend ceiling, a fail-fast threshold, and a scorer set. It is declared,
versioned, and immutable — editing one writes the next version beside it, because a score is
meaningless without the exact configuration it ran under.

**There is no clock policy, and the reason is worth stating.** The only clock a turn has is the
`now` it is handed, and pinning that pins every timestamp the log writes: every step duration
and every latency in the meter would read zero for the whole experiment. The clock knob that
does something useful is `includeDate`, which is an ordinary assembly field and fixes whether
the date reaches the prompt at all. A real policy waits for a way to pin the assembly date
without pinning the log's clock.

**Three stores, and the split is what makes the ceiling answerable.** A declaration is not a
projection record — it is derived from no log, has no source event, and is written before
anything runs — so it does not go in the eval store, which is append-only and keyed on a source
event id. It gets a store of its own, beside the dataset store, folding nothing and registered
with no deletion gate for the same reasons. Executions get a third, because a declaration is
written once and never changed while an execution is written when it starts and again when it
stops.

**`experimentRef` on `run.started` names the execution, not the declaration.** That is the
discriminating question the ceiling asks: can a query select exactly the runs one ceiling
governs? If the ref named the declaration, two runs of it would pool into one total, and the
second would start already over budget or the ceiling would not be enforceable at all. The
execution row names the declaration and its version, so pooling two executions is a join
anybody can do. Splitting a pooled ref afterwards is not possible at any price.

Each execution of a case under a variant is an eval run. `run.started` carries `runKind: eval`
and a provenance block saying what the run was an eval _of_.

**That block is two shapes, not one shape with optional fields.** A run-sourced eval names the
recorded run it re-ran and the conversation holding it, and may name a case, an experiment, a
variant, and a trial. A case-sourced eval names a case, and may name the same four. Written as
one shape with everything optional, a record that says "this is an eval" and cannot say what of
would be legal, and that record is useless. Two shapes make it unwritable.

`sourceConversationId` is required on the run-sourced side and is not spare: a run stream and
its blobs are addressed by conversation, and the eval run lives in a conversation of its own,
so the eval run's own envelope names the wrong one. There is no `sourceTenantId`, because an
eval run is always in the same tenant as the run it re-ran and the envelope already says which
one that is — recording a source tenant would make cross-tenant replay look supported, and it
is refused outright.

The block changed shape after it was designed and before anything had ever written one, which
is the only window such a change is free in. `run.started` stays at version 1: no historical
record changes meaning, because there are none.

**Only the run-sourced shape has a writer.** A case-driven replay writes it too, naming the case
beside the recorded run and the conversation that held it, rather than probing whether that
recording still exists — the ids are recorded facts either way, it costs no extra read and no
race, and the divergence comparison takes both addresses from its caller. So a reader holding
only `run.started` can find the recording without going through the dataset, and a reader that
looks and finds it destroyed has learnt something true. The case-sourced shape waits for a case
with no recorded run behind it: a synthetic or hand-authored one, which nothing builds yet.

**Trials, because the subject is stochastic.** Model calls are live, so a per-case result is one
sample. The runner runs n trials per case per variant and reports distributions: pass rates with
counts, score spreads across trials, per-case variance. `trials` defaults to 1, so the expensive
part of the multiplication is opt-in — a person who wants a distribution knows they want one.

**A trial's coordinates are recorded and a trial's seed is not honest yet.** The experiment,
the variant, the case and the trial index are already on `run.started`, so trials are
distinguishable without anything new. The runner mints a per-trial seed and keeps it on the
trial's own row, and nothing in this build reads it: no assembly policy samples, no renderer or
adapter takes a seed, and the one provider adapter here sends none. It is deliberately not
written onto the recipe, because an entropy field on a permanent record that no entropy source
reads would tell every future reader those runs were seeded and reproducible. They are not.
What a recorded trial buys is re-execution — the coordinates plus the declaration are enough to
run that exact trial again, drawing a fresh sample under the same declared configuration. That
is not reproduction and nothing can offer reproduction while the model is live.

**Trial-major within a variant**: every case at trial 0, then every case at trial 1. Two
reasons, both load-bearing. A variant's first executions then span different cases, so "the
first three failed" is evidence about the variant rather than about one bad case. And no case is
run a second time before every case has been run once, so an experiment cut short produced a thin
distribution over as much of the dataset as it reached, rather than a complete answer for the
first two cases and nothing for the rest.

Significance testing, sequential stopping, and power analysis are deferred. Report the
distribution honestly and let humans read it. Bolted-on inference invites false confidence
faster than it prevents it. Variance and standard deviation are not that — they describe the
sample in front of you and make no claim about a population, and they are exactly what "score
spreads across trials" asks for.

**An experiment declares a spend ceiling or it does not start.** There is no default, because
every number is wrong for somebody and being wrong in this direction is silent — an experiment
is a dataset times variants times trials, and the multiplication is easy to write and hard to
feel. Making the ceiling required means the person who wrote the multiplication is the person
who says what it may cost. It is a required field rather than a checked one: a declaration
without a ceiling does not compile and does not parse.

**Two units, because neither covers the other.** Tokens are always countable — the meter
produces them with no price sheet at all. Money needs a sheet, which is the host's and which
this framework ships none of, so a money ceiling read through a meter that could price nothing
would sit at zero forever and never fire. Metered rows nobody could price stop the experiment
as `ceiling-unenforceable`, which is the "never guess" rule one level up: a total with unpriced
rows in it is not a bill. A currency the meter does not report in stops it the same way, because
nothing here converts.

**It is a soft ceiling with a bounded overshoot, and the bound is stated rather than
discovered.** Spend is read between runs and never during one, and the runner runs one trial at
a time, so the most an experiment can go over is the run already in flight. Aborting that one
would leave a truncated run whose spend is just as real and whose score is noise, which is worse
than one run of overshoot. The bound is on the spend the meter can see, which is not all of it —
the two holes at the end of this section are outside it, and neither is bounded by anything.

**The reading waits for the meter rather than hoping.** Metrics is a projection with a
checkpoint, so a reading taken the moment a run ends can trail that run — and a lagging reader
_undercounts_, which means continuing past the ceiling rather than stopping early. Optimism is
wrong in the dangerous direction here. The runner is the writer, so it knows the position it
wrote: it reads the tail of the run stream it just produced and waits for the meter to have
folded and checkpointed through it before asking what has been spent. A wait that rejects means
the meter stopped, and a ceiling that cannot be read cannot be enforced, which is the same
condition as never having declared one.

**A variant whose first trials all fail is abandoned rather than run to completion.** A broken
variant is usually broken on trial one, and spending the whole budget confirming it buys nothing
a fail-fast does not. The threshold defaults to three, which is a default where the ceiling has
none, and the asymmetry is the point: being wrong about the ceiling is silent and being wrong
about fail-fast is loud. An abandoned variant says so on its own row and can be run again.

**What counts as a failed trial is the half that matters.** A run that failed, a run that
suspended, and a throw on the way into one all count. A fixture miss does not: that fails the
call and not the step, the model is handed an error back, and whether it recovers is exactly
what an experiment is measuring — counting it would abandon the variants an experiment was built
to study. Neither does a failed step inside a run that still completed, a scorer that threw, or
a low score. A low score is a variant that lost, which is the measurement.

**An abandoned variant must not be readable as a variant that lost.** The two produce score
rows that look alike, and a variant that was abandoned is characterized by the runs that never
started — for which there is no event, because nothing happened. So it cannot be recovered from
the log or the scores at any price: the runner writes a state on the execution row or the fact is
gone. Only `completed` means every planned execution ran, and only `completed` is a fair thing to
put beside another variant's numbers. `abandoned`, `refused`, `ceiling-truncated` and `not-run`
are the others, and each carries its counts and its reason. One boundary rule, because it is not
obvious: a variant whose last planned trial was the one that took the experiment over its ceiling
is `completed`, not truncated. It covered what it set out to cover, and why the experiment ended
is not about it.

**Fail-fast is per variant across all cases, never per variant per case.** The decision being
made is whether this variant is worth more budget, which is a fact about the variant. Giving up
per case would hand each variant a different sample size, silently, so variant A's mean would be
over a different case set from variant B's — and the cross-variant comparison the whole
experiment exists to make would be comparing two things that are not comparable, with nothing
saying so. The same argument settles the case list: a case the pinned membership names that no
variant can run is dropped once, before the walk, and recorded on the execution. Every variant
then runs the identical set.

**Cost is metered by construction.** Every eval model call is a run or a sub-run, so spend lands
in the existing metering with `experimentRef` reachable through the run payload, and
`packages/metrics` already queries on it. An experiment's cost is a query rather than an
estimate, and there is deliberately no second cost accounting.

**Two kinds of spend that query does not see, and both are real money.** A compaction inside an
eval run is an ordinary sub-run, so its `run.started` carries no eval block, and the
`experimentRef` total does not walk `parentRunId` the way a `runId` total does — so the
summarization model call it made is spend the ceiling never counts. And a run whose process dies
part way through a request closes no span, so the meter emits no record for it while the
provider was still paid; `metrics-and-cost.md` carries that one and nothing here fixes it. The
first is a defect with a known fix in one file. Until it lands, "an experiment's cost is a
query" is a query that undercounts.

## Scoring

**A scorer is a projection.** It takes one run's durable log and says one thing about it,
carrying `{ scorerId, scorerVersion, caseRef, experimentRef?, value, passed?, judgeRunId? }`.

**That is a row and not an event, which is this document's own name corrected by the build.**
This section called it a `score.evaluated` event on the eval store's own log, and there is
nowhere for such an event to go: a stream is named by a conversation or by a run, and a score
belongs to neither — it is written afterwards, possibly again later under a new scorer version,
by somebody who must not reopen a finished run's stream. A third scope would change the storage
driver interface for every driver anybody writes. The row carries the payload above name for
name, so if a score ever does become an event, its shape is already that shape.

**Two of the inputs above are not there.** `judgeRunId` waits for a scorer that can produce one,
which is a model call, which is a sub-run, which needs a writer and a model adapter a projection
fold does not have. And a scorer reads no content at all — no message text, no tool arguments,
no tool results, no system prompt — which is the same rule the metrics fold follows and is why a
scorer needs no tag policy and no blob reads. A case's stored reference outputs have no reader
yet either. What is left is structure, trajectory, and the recipe, which is most of what the
deterministic scorers below want.

Scores are written to the eval store, never to the scored run's log. Scoring happens later and
possibly repeatedly, and must not reopen a completed run's stream.

**Deterministic scorers** are pure, versioned, and rerunnable. They cover structural asserts
such as terminal event type or required tool called, trajectory metrics such as steps and
tokens and taint depth, and recipe checks. That last one catches misconfigured experiments,
which are otherwise a silent class of wrong conclusions. Content checks on the final output are
the one kind in this list nothing ships, because they need the conversation stream, content
resolution and a declared tag policy — a scorer is local code rather than a permanent event, so
the interface can grow when they arrive.

**A scorer that throws writes a row saying so.** Letting it out of the fold would stop the
stream, and a stopped reader holds the deletion watermark for as long as the process lives. The
row has the shape a cost figure has, for the same reason: a missing score and a zero score must
not look the same to an average, and a distribution leaves the errored rows out of its mean and
counts them separately.

**Model-graded scorers** run the judge as a sub-run, with its prompt and template versioned
like any model call, metered, failable, and holding its own log. `judgeRunId` in the score row
makes every grade auditable to its transcript, so "why did the judge fail this" is a run to read
rather than a mystery. Judge nondeterminism is handled the way subject nondeterminism is: trials
and distributions. None of this is built.

**Re-scoring is append.** A new scorer version writes new rows and old scores stand. Reports
pin `(scorerId, version)` exactly as reconstruction pins recipe versions. Comparing scores
across scorer versions is a category error, and the report tooling makes it impossible the
cheapest way there is: a summary and a distribution both group by scorer and version and never
produce the merged number. An experiment's results follow the same rule one level up — a
variant's distribution carries the variant's state, and only `completed` is a fair thing to put
beside another's.

**A results query is a query over rows the eval store already holds.** Every score row already
carries the case, the variant, the trial index and the experiment, written by the fold from the
run's own provenance block. So distributions needed no new write path, no new store and no
rescore — only three columns that had been inside a JSON blob where SQL could not see them, and
two more filters on the query.

**Mode 0 falls out of this section.** Point the scorer set at recorded production logs instead
of eval runs and scoring is the whole product: no shim, no datasets, no experiments. That is
the argument for building it first.

**Scoring an eval run works, and two of its numbers do not mean what they mean on a live run.**
A score row on a replay names the recorded run it came from, so the two are joinable. But
`durationMs` on any shim-answered call is how long the shim took, not how long the recorded
tool took, so latency and timeout scorers over an eval run are measuring the harness. And the
idempotency key on a replayed call is derived from the replay's own run id and step, so it
differs from its source's by construction — nothing runs, so nothing cares, but a reader
comparing the two logs side by side will notice.

## Trajectory comparison

The debugger's data model, shared with reports. Given two runs, either recorded against replay
or variant A against variant B on the same case:

- **Step alignment.** Pair steps in order until the first taint. Past it, alignment is
  best-effort by the fixture-match graph, so steps that consumed the same fixtures pair up.
- **Tool-call diff.** Matched calls by the tiers above, unmatched recorded calls where the
  replay skipped work, and unmatched replayed calls where the replay invented work. Matched
  pairs get canonicalized-argument diffs.
- **Recipe diff.** A field-wise diff of `context.assembled` between paired steps. This is
  "what changed in what the model saw", and it is the highest-value debugging view this
  architecture enables. It exists because the recipe is an event.
- **Rendered-payload diff.** Where captures exist, or reconstruction is invoked and succeeds,
  a text diff of actual provider payloads at paired steps. Best-effort by design: "inputs
  unavailable" is a legal outcome, and the diff degrades to recipe level, honestly labeled.

Presentation is deliberately unspecified. This defines the comparison records. Rendering them
is tooling.

**The two-variant half needs no new machinery, and it is not a scorer input.** The divergence
comparison already takes two arbitrary run addresses and reads both logs, so pointing it at
variant A and variant B of the same case works today. What it cannot do is feed a distribution:
a scorer is handed one run's summary and sees neither the taint nor the run it was compared
against, so a taint-aware score is still a seam rather than a scorer.

## What the harness is not

- **Dashboards and leaderboards.** Queries over the score rows. Build them after there are
  scores worth looking at. What ships instead is the distribution an experiment produced, with
  no ranking in it and no winner.
- **Statistical inference.** Distributions first. Inference when marginal calls are actually
  being made on eval output.
- **Online eval, canarying, and A/B on live traffic.** These touch routing and the inbound
  command surface, with a different risk profile entirely: live users, live effects.
- **Simulated users.** A judge-run variant with a matcher-shaped can of worms, and the reason a
  case is one exchange rather than a conversation. Single-exchange cases plus taint are the
  answer, not the interim one.
- **Prompt optimization loops.** Anything that writes configuration based on scores is an
  agent acting on the framework, not a harness feature. Out of scope on purpose.

The event model already carries what the harness needs, and the taxonomy states it.

## Still to decide

Building mode 1 opened three, and building datasets closed two of them. Slot state at the entry
point is carried by a case now, and both what it carries and what it cannot are under
[Datasets](#datasets); how long an eval conversation lives has the same answer, in the same
place. Experiments opened two more. Each of the three left has the thing that would end it.

**What tells the third kind of system-fulfilled answer apart.** Today `fulfilledBy` kind
`system` with no `fixture` block means a stand-in or a miss, and the two are distinguished by
the failure that a miss also writes. `simulate` will be a third with no source call either, and
then something has to say which. Two homes are plausible: a content tag on the result part, or
one more optional field on `fulfilledBy`. **The deferral ends with `simulate`**, and picking
before two of them exist is cheaper than picking after.

**How much of a variant a recipe check can see.** Five of a variant's knobs never reach
`context.assembled`, so a recipe check cannot assert on them, and one more is sharper than the
count suggests: the summary a scorer reads carries `systemPromptVersion` and not the prompt
text, and nothing at declaration time makes two variants with different prompt text carry
different versions. So the one configuration change an experiment is most often run to test can
be invisible to the scorer whose job is catching a misconfigured experiment. Three answers are
plausible and they are not the same size — put the missing knobs on the recipe, put the prompt
hash on the summary, or refuse a declaration whose variants collide on a version — and picking
between them wants a real case. **The deferral ends with the first scorer that needs to assert
on one of them**, which is also the first time anybody can say which of the five they meant.

**What a wedged projection should cost.** The runner waits for the meter before every spend
reading, and there is no timeout on that wait: a projection that stops answering hangs the
experiment instead of ending it. That is the safe direction — the alternative to waiting is
reading behind the work and continuing past the ceiling — but a hang is not an outcome, and a
number here is a policy nobody has declared. A projection that stopped rejects the wait and ends
the experiment, so what is left is one that is alive and a long way behind. **The deferral ends
with a host pointing the runner at a meter something else is also reading**, which is the
arrangement where that backlog has nothing to do with the experiment and no bound anyone here
can see. A reader of its own, which is what this asks for, has only this runner's own trials to
be behind on.

One question this document touches is somebody else's: what counts as a valid retention basis
for production-sampled content is a legal answer, and the harness is built so that any of them
is a filter rather than a rebuild.
