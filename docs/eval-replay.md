# Replaying a run

The eval harness (`whorl-eval`) answers "what would have happened if": re-run a recorded
conversation turn with a different prompt, a different model, or a tool taken away, and
compare. It leans entirely on things that already exist. A replayed run is a normal run
with its own stream and events. A fixture is a recorded tool answer, read back. A scorer
is a projection, like audit. And because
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

How a call is matched to a recording, and how a departure is marked, are on
[`eval-matching.md`](./eval-matching.md). Three more companion pages:
[`eval-scoring.md`](./eval-scoring.md),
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

## Matching, misses, and divergence

How the shim matches a call to a recording, what it does on a miss, and how a departed
replay is marked are on [`eval-matching.md`](./eval-matching.md).

## Where every impurity goes

The dividing line: facts from outside the system replay as fixtures, the system's own
pure functions re-execute, and the thing under test runs live and is the only thing that
does.

| Source of impurity  | Live run                                      | Replay                                                                                                                                                                                                          |
| ------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool execution      | The world                                     | Fixtures via the shim                                                                                                                                                                                           |
| Pre-assembly hook   | Runs, impure by design                        | **Does not run.** Its recorded messages came along with the copied path; its slot operations need a case. No hook can be passed to a replay at all — there is no field for one, which makes the rule structural |
| Wall clock          | `assembledAt`, from the log writer            | A new run has a real clock. Where the date enters the prompt, comparability dies; pinning is a caller decision                                                                                                  |
| Sampling randomness | Nothing records one; no policy sets `rngSeed` | A seed is minted per trial and kept on the trial's row, never the record — nothing reads it                                                                                                                     |
| Model responses     | The provider                                  | **Live, deliberately.** The one impurity replay exists to expose, and why experiments need trials                                                                                                               |

Human approvals don't exist yet ([#71](https://github.com/rrharvey/whorl/issues/71)).
A guardrail passed to a replay runs on the replayed text, by the same rules as the live
run ([`checking-a-reply.md`](./checking-a-reply.md)). A summarization inside a replay
is an ordinary sub-run: built without the fulfiller and without the eval block, it
offers no tools, needs no fixtures, and its own model call is live. A tool that calls a
model or a paid service of its own does so inside its handler. The shim answers before
any handler is reached, so a replayed tool makes none of those calls. The recorded answer
stands in for whatever they returned.

## Comparing two runs

The debugger's data model, shared with reports. Given two runs, recorded against replay,
or variant A against variant B on the same case:

- **Step alignment.** Pair steps in order until the first taint, the mark on the first
  step that departed ([`eval-matching.md`](./eval-matching.md)). Past it, pairing is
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
today. It cannot feed a score distribution
([#70](https://github.com/rrharvey/whorl/issues/70)).

## What the harness is not

Dashboards are queries over score rows. The harness does no statistical inference. Online eval and A/B on live traffic carry a different risk
profile entirely. Simulated users are answered by single-exchange cases plus taint. And
anything that writes configuration based on scores is an agent acting on the framework,
out of scope on purpose.

## Open issues

- Third kind of system-fulfilled answer ([#43](https://github.com/rrharvey/whorl/issues/43))
- Taint-aware scoring ([#70](https://github.com/rrharvey/whorl/issues/70))
- Approvals in replay ([#71](https://github.com/rrharvey/whorl/issues/71))
