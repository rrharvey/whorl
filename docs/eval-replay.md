# Replaying a run

The eval harness (`whorl-eval`) answers "what would have happened if": re-run a recorded
conversation turn with a different prompt, a different model, or a tool taken away, and
compare. It leans entirely on things that already exist. A replayed run is a normal run
with its own stream and events. A fixture is a recorded tool answer, read back. A scorer
is a projection, like audit. An LLM judge is a sub-run, like summarization. And because
projections read specific streams instead of subscribing to a shared feed, production
readers are simply never pointed at eval streams, so isolation costs nothing.

The one safety rule everything else hangs on: **a tool that changes the world never
executes during a replay.** A shim sits between the loop and every tool and answers
each call from fixtures. The loop does not know it is being replayed, and the code path
that would run a real tool is unreachable while the shim is answering. Model
calls run live, deliberately: the model is the thing under test, and the one live
component.

The replayed model will not ask for exactly the recorded calls, and that divergence is
often the result you wanted to measure, so the harness never polices it. It answers
calls where an honest answer exists, records what happened where one does not, and marks
the step where the replay departed from its recording so scores can take the departure
into account.

Three companion pages: [`eval-scoring.md`](./eval-scoring.md),
[`eval-datasets.md`](./eval-datasets.md), and
[`eval-experiments.md`](./eval-experiments.md).

## Three modes, shipped in order

**Mode 0: score recorded runs.** No execution, no fixtures, no matching. A scorer is a
pure function over a run's durable log. This is offline evaluation of production
traffic, "what fraction of yesterday's runs ended in a failed tool call," and it shipped
first because it is useful alone and every later mode reuses its output path.

**Mode 1: replay one recorded run under a modified configuration.** Model calls live,
tool calls answered from fixtures, output a new run whose log can be scored and diffed
against the source. Built: `packages/eval` holds the fixture reader, the matcher, the
shim, the replay driver, and the divergence comparison. `packages/run` holds the seam the
shim hangs on.

**Mode 2: experiments.** Datasets times variants times trials, producing score
distributions per variant. Built, and covered by the datasets and experiments pages.

Byte-level verbatim replay is deliberately not a mode: re-rendering recorded context and
comparing hashes is the rebuild check that already exists
([`context-record.md`](./context-record.md)), and a fourth mode would give one property
two owners. Replay also does not require that a run be rebuildable. It requires recorded
facts, tool results, messages, and the context record, which the durability rules already
provide, so a `snapshot-only` run replays and scores fully.

## The shim

The shim is something the loop consults, never a wrapper around the tool registry. A
turn may carry a fulfiller, and where it does, every tool call goes there instead of to a
handler. The wrapper was the obvious shape, and it is wrong twice. It would make the loop
write `fulfilledBy: {kind: 'tool'}` for a call no tool ran, a false statement in a
permanent event. And it could not answer a client-side call at all, because a client-side
tool has no handler to wrap, so the loop would suspend and wait for a client that is not
coming.

**Answering is total: there is no "I have nothing" reply.** A fulfiller returns a result
or a failure, and a miss is one of those two, never a hand-back. The reason is where a
hand-back would land: on the line that calls a real handler, so a tool that changes the
world would run against the world at exactly the moment its recorded answer was missing.
With no such reply, that line sits in a branch the fulfiller path returns before, and "an
effectful tool never runs under a replay" is a fact about the control flow instead of a
rule someone has to keep. There is no exception, no flag, and no experiment override: one
configuration option that lets a replayed run send an email would destroy the property
that makes replay safe to point at production traffic.

**The shim sits after two decisions the loop still makes for itself.** A call naming a
tool this run never declared is denied, and arguments that are not parsable JSON are
denied, both before the shim is reached. Both are the framework's own pure functions, so
they re-execute, and a replay writes the denial a live run would write. Taking a tool
away and replaying is the plainest what-if there is, and it works because the denial is
re-made, never read back.

## Fixtures

A fixture is a recorded `tool.call.requested` plus its `tool.call.completed` or
`tool.call.failed`, taken from the source run's log and its sub-runs' logs, plus the
blobs their content references. Failures are fixtures too, and replaying a recorded
failure is a first-class use: does the new prompt recover better from this timeout?
Client-fulfilled calls are fixtures like any other. The shim answers immediately, so the
suspension machinery never engages.

Four kinds of recorded call stay out of the set, each because there is no honest answer
in them:

- a request nothing answered
- a request whose arguments were dropped as a secret, kept in a blob, or never finished
  as JSON, which no built tier could compare against a live call
- a completion whose result was dropped as a secret, which would match a call, be
  consumed, and then have to miss
- a prior replay's own inventions, whose loading would present a hole in that replay's
  matching as something a tool did

A replayed answer that names a recording stays, because the tool really did say that
once.

**Every shim answer is traceable on the log.** A shim-answered call writes `fulfilledBy`
kind `system` on the eval run's log, and where a recording answered it, a `fixture` block
of `{sourceRunId, sourceToolCallId, matchTier}`. `tool.call.failed` carries the same
optional block, so a replayed timeout reads differently from a timeout that happened
live. An answer with no fixture block is how a reader tells a stand-in from a match: a
stand-in has no recorded call to name, and inventing one would be a lie in a permanent
event.

**A replay reads the source and writes somewhere else.** It copies the recorded
transcript up to the run's entry point into a conversation the caller names, and runs
there. Appending into the source conversation would move a live person's head and put
made-up messages in their tree. The entry point is the head the recording's first context
record names, not the message that triggered the run: the two differ exactly when a
pre-assembly hook appended something, and that message belongs in the copied transcript.

**A run whose prompt held slot content is refused from a run id alone.** A hook's
messages come along with the copied path. Its slot operations do not, because slot
members are replayed from streams a replay does not have. Replaying such a run would send
the model a prompt missing whatever the slot held, with nothing saying so. The refusal
names the way out: capture the run as a case and replay the case, which carries the
members ([`eval-datasets.md`](./eval-datasets.md)). A run that declared a slot and put
nothing in it replays like any other.

## Matching

For each requested call, in order, first hit wins, and every consumed fixture leaves the
pool, so a fixture answers once.

| Tier         | Status       | Rule                                                                                                                     |
| ------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `exact`      | Built        | Same tool, normalized-arguments hash equal (stable key order, declared-incidental fields stripped)                       |
| `identity`   | Built        | Same tool, declared `identityFields` equal — the tool says which arguments _are_ the call, like `{path}` for a file read |
| `matcher`    | **Deferred** | Host-supplied matcher accepts a candidate. Versioned, pure, no clock, no network                                         |
| `positional` | **Deferred** | Same tool, next unconsumed occurrence in recorded order. Opted into per tool, never a silent default                     |
| —            | Miss         | Nothing above answered; falls to the miss policy                                                                         |

The replay tries the built tiers and nothing else. A tool that opted into a deferred
tier still misses, and the failure says the tier is not built.

The identity tier declines any call that supplied none of its identity fields, which
covers more than a tool that declared none. Both cases key to the empty object, and an
empty object equals every other empty object, so matching on it would answer every call
to that tool with the first recording whatever the arguments were. A misspelled field
name, a nested one, and a genuinely optional one all land there, and all three would
have read clean. Declining costs a miss, and a miss is loud.

`identityFields` and the normalization rules live in a tool's **eval spec**, registered
beside the declaration, so the framework can match, report, and diff tools it has never
heard of. The spec is opt-in on purpose: writing a tool should not require knowing how
replay works, and a tool with no spec still replays at the strictest settings, matching
only when every argument agrees, with a miss failing. A replay may also pass specs of its
own, and those win over the registered ones. The registry itself never reaches the shim,
only the specs do, which keeps "nothing the shim holds could run a tool" true by
construction.

## Miss policy

Declared in the tool's eval spec, with a per-experiment override. A tool with no spec
fails on a miss.

| Policy     | Status       | Semantics                                                                                                        |
| ---------- | ------------ | ---------------------------------------------------------------------------------------------------------------- |
| `fail`     | Built        | The call fails, evented normally. The only option for an effectful tool while `simulate` is deferred             |
| `stub`     | Built        | The static result the spec declared. For tools whose result rarely matters, like a clock                         |
| `simulate` | **Deferred** | An LLM-simulated result from a sub-run, metered, tagged `simulated` so scorers can discount it                   |
| `live`     | **Deferred** | Execute against the world. Only for tools whose spec claims `safeToReplayLive`, only when the experiment opts in |

The deferred rows describe what those policies will do, because a policy added later must
not contradict what a spec already promises. A spec asking for one gets a failed call
saying the policy is not built. Quietly falling back to `fail` would contradict the
declaration.

**`fail` fails the call, never the step.** `tool.call.failed` is written, the model is
handed an error node the way it is for a tool that threw, and the run carries on. That is
the same shape a live failure has, which is the point: the model gets to recover from a
missing fixture exactly as it would from a timeout, and whether it does is worth
measuring. Four codes say which rule was hit: `fixture-miss`, `stub-refused` (the spec
says `stub` and the run's own declaration says the tool changes the world),
`stub-not-declared`, and `miss-policy-not-built`.

**A `stub` spec carries the result it stubs with, and the type makes the pair
inseparable.** The policy and its result are one union, so a spec naming `stub` with
nothing to answer does not compile, and an effectful spec cannot carry a result at all.
The declaration parser checks the same rules for a spec arriving as data, because a typo
in local config should be a startup error. Even so, a stub is refused at answer time for
an effectful tool, because a tool that was read-only when its spec was written can be
effectful in the run being replayed, and the run's own declaration wins. Answering "it
worked" for something that moves money is the one answer worse than failing.

**`simulate` waits on evidence.** A simulator needs a prompt contract, and writing one
before replay has run against recorded traffic is a guess about which misses actually
happen. Every miss is already durable as a `tool.call.failed` with one of the four
codes. The reader that gathers them into "which tools miss, and why" comes before the
simulator. **`live` waits on someone wanting it**: its blast radius is real, so it
trails until an experiment exists that cannot run any other way.

## Divergence is marked, never policed

Once a replay has materially departed from its recording, comparison to that recording
weakens. The run stays valid and scorable. The harness marks the first departed step and
every step after it, and the docs call that mark **taint**. Three things count as
departing:

- A call the shim answered without a recording that matched well: a stand-in, a miss, or
  a match at any tier besides `exact` and `identity`. An answer with no recorded call
  behind it is the strongest kind of departure, never an absent one.
- The model's message differing from the recorded message at the same step, compared by
  the hashes the content parts already carry. The parts and never the tool calls: an
  unrecorded call taints under the first rule, and a call matched at `identity` is one
  the tool itself says is the same call.
- The framework refusing a call here that it did not refuse there, or refusing a
  different one. This rule exists because a refused call reaches nothing else: without
  it, "replay this run with that tool taken away" reported the denying step clean, and
  taint arrived one step late.

**Taint is derived from the two logs after the fact, never an event and never a field.**
A run would have to know it was replaying to mark its own steps, which "the loop does
not know" forbids, and computing it afterwards makes "taint is reporting, never control
flow" true by construction. The comparison carries its own version, already at 2 since
refused calls started counting, because a change to what counts as departing changes
every number computed from it. Scorers decide what to do with taint. Nothing reads it
yet. A scorer's input holds no taint, so taint-aware scoring is a seam still to be
traced.

**What matching cannot fix.** A recorded multi-turn conversation embeds user turns that
responded to the old assistant output. Replay changes turn _k_, and the recorded user
turn _k+1_, "yes, do that," may now point at a different "that." No matcher repairs that,
and the limitation is fundamental to what-if replay everywhere. So a case is one
exchange, cut at the boundary, with taint flagging the cases that were cut badly. A
simulated user would add a second source of variance inside the measurement, and
experiments already run trials because the first model's output varies.

## Where every impurity goes

The dividing line: facts from outside the system replay as fixtures, the system's own
pure functions re-execute, and the thing under test runs live and is the only thing that
does.

| Source of impurity  | Live run                                      | Replay                                                                                                                                                                                                          |
| ------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool execution      | The world                                     | Fixtures via the shim                                                                                                                                                                                           |
| Pre-assembly hook   | Runs, impure by design                        | **Does not run.** Its recorded messages came along with the copied path; its slot operations need a case. No hook can be passed to a replay at all — there is no field for one, which makes the rule structural |
| Human approvals     | A human decides                               | Recorded outcome as fixture — when one exists. Nothing writes `approval.*` yet                                                                                                                                  |
| Guardrails          | Evaluated live                                | Re-evaluated under the experiment's policy version — when guardrail code exists, which it does not yet                                                                                                          |
| Wall clock          | `assembledAt`, from the log writer            | A new run has a real clock. Where the date enters the prompt, comparability dies; pinning is a caller decision                                                                                                  |
| Sampling randomness | Nothing records one; no policy sets `rngSeed` | A seed is minted per trial and kept on the trial's row, never the record — nothing reads it yet                                                                                                                 |
| Model responses     | The provider                                  | **Live, deliberately.** The one impurity replay exists to expose, and why experiments need trials                                                                                                               |

The approvals/guardrails split is written down ahead of the code so the first thing to
write either event lands on the right side of the line. A summarization inside a replay
is an ordinary sub-run: built without the fulfiller and without the eval block, it
offers no tools, needs no fixtures, and its own model call is live. A tool's own model
calls are the opposite case. They run inside the handler, and the shim answers before any
handler is reached, so a replayed tool makes none of them. The recorded answer stands in
for whatever they returned.

## Comparing two runs

The debugger's data model, shared with reports. Given two runs, recorded against replay,
or variant A against variant B on the same case:

- **Step alignment.** Pair steps in order until the first taint. Past it, pairing is
  best-effort by which steps consumed the same fixtures.
- **Tool-call diff.** Matched calls by tier, unmatched recorded calls (skipped work),
  unmatched replayed calls (invented work), argument diffs on matched pairs.
- **Context-record diff.** A field-wise diff of `context.assembled` between paired
  steps: "what changed in what the model saw." The highest-value debugging view this
  architecture enables.
- **Rendered-payload diff.** Where captures exist or a rebuild succeeds, a text diff of
  actual provider payloads. "Inputs unavailable" degrades it to record level, honestly
  labeled.

The comparison takes two arbitrary run addresses, so pointing it at two variants works
today. What it cannot do is feed a score distribution, because a scorer sees one run and
neither the taint nor the run it was compared against.

## What the harness is not

Dashboards are queries over score rows. Statistical inference waits until marginal calls
are made on eval output. Online eval and A/B on live traffic carry a different risk
profile entirely. Simulated users are answered by single-exchange cases plus taint. And
anything that writes configuration based on scores is an agent acting on the framework,
out of scope on purpose.

## Still to decide

**What tells the third kind of system-fulfilled answer apart.** Today `fulfilledBy` kind
`system` with no fixture block means a stand-in or a miss, distinguished by the failure a
miss also writes. `simulate` will be a third with no source call, and something then has
to say which: a content tag on the result part, or one more optional field on
`fulfilledBy`. The deferral ends with `simulate`, and picking before two of them exist is
cheaper than picking after.
