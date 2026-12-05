# Testing a change with evals

Evals let you try a change to your agent against conversations it already had, before
the change ships. You can try a new system prompt, a different model, or an agent with a
tool taken away, and compare the result with what really happened. The eval package,
`@rrharvey/whorl-eval`, gives you four things, and each one builds on the one before:

1. **Score recorded runs.** A scorer reads a finished run and says one thing about it,
   such as whether it called a tool or how many steps it took. A [run](./glossary.md#run) is the work Whorl
   does to answer one user message. Scoring needs no replay. Point scorers at
   yesterday's runs and you have a report.
2. **Replay one run.** Whorl runs a recorded turn again under a new configuration. The
   model is called for real. Every tool call is answered from what the tools returned
   the first time, so no tool runs during a [replay](./glossary.md#replay).
3. **Keep cases in a dataset.** A case is a copy of one recorded exchange, kept for as
   long as you need it, so a test suite does not vanish when the [log](./glossary.md#log) ages out.
4. **Run an [experiment](./glossary.md#experiment).** An experiment replays every case in a dataset under several
   configurations, several times each, and reports how the scores spread. It refuses to
   start without a spend limit.

Model output varies from run to run. A single replay is one sample, and only an
experiment with several trials gives you an answer you can trust.

The reasons behind these designs are in the decision records listed at the end of this
page.

## Score recorded runs

A scorer is an object with an `id`, a `version` and a `score` function. The scoring
[projection](./glossary.md#projection), `createScoringProjection`, reads each run from the log and hands its summary
to every scorer. A projection is a view built from the log, the way a checked-out working
tree in git is a copy you can delete and rebuild from the commit history.

Each result lands as a row in the eval store. Whorl never adds a score to the run's own
log, because a finished run's stream stays closed. Rescoring with a new scorer version
writes new rows and keeps the old ones, so a report always names the scorer version
behind each number.

Whorl ships these scorers:

| Scorer                    | What it reports                                       |
| ------------------------- | ----------------------------------------------------- |
| `runCompleted`            | Whether the run finished                              |
| `toolFailures`            | How many tool calls failed                            |
| `stepCount`               | How many steps the run took                           |
| `contextDeviations`       | Whether assembly had to depart from the declared plan |
| `toolCalled(name)`        | Whether the run called the named tool                 |
| `toolSucceeded(name)`     | Whether the named tool succeeded                      |
| `tokensUsed`              | Tokens the run used                                   |
| `recipeMatches(expected)` | Whether the run used the configuration you expected   |

The first four make up `DEFAULT_SCORERS`.

### Scorers read structure, not content

A plain scorer sees the shape of a run: its [steps](./glossary.md#step), tool calls, token counts and
configuration. It never sees message text or tool arguments. A scorer that must judge
what a tool returned declares which tools it reads and which content tags it may see.
Content tags label each piece of content, such as `tool-io` on tool arguments and
results.

```ts
import type { ToolContentScorer } from '@rrharvey/whorl-eval'

const aboveFreezing: ToolContentScorer = {
  id: 'weather/forecast-above-freezing',
  version: 1,
  toolContent: { tools: ['get_forecast'], revealTags: ['tool-io'] },
  score(run, toolCalls) {
    const result = toolCalls[0]?.result
    if (result?.state !== 'revealed') return undefined
    const { high } = JSON.parse(result.text) as { high: number }
    return { value: high, passed: high > 0 }
  },
}
```

The scorer sees only the tools it named. Content whose tags are not in `revealTags`
arrives as `withheld`. The score row holds the verdict, never the content behind it.
Changing the tools or tags changes what the scorer computes, so bump its `version`.

A scorer that throws writes a row that says so. Reports leave errored rows out of the
average and count them separately, so a missing score never looks like a zero.

## Replay one run

`replayRun` copies a recorded run's conversation, up to the point the run started, into
a [conversation](./glossary.md#conversation) you name. It then runs the [turn](./glossary.md#turn) there with the configuration you pass: the
model, sampling, [renderer](./glossary.md#renderer), [adapter](./glossary.md#adapter), tools and so on. The copy lives in its own
conversation, so the replay never touches the real user's history. You delete it the
same way as any conversation.

**No tool runs during a replay.** Whorl hands every tool call to a stand-in that answers
from the recorded calls, called fixtures. A fixture is one recorded call and its result,
failures included. Replaying a recorded timeout is a fair test of whether a new prompt
recovers from it.

### How a call finds its recording

The stand-in tries two rules in order and takes the first match. Each fixture answers at
most once.

- **`exact`:** the same tool with the same arguments, after sorting keys and dropping
  fields the tool marked as incidental.
- **`identity`:** the same tool with the same values in the fields the tool says
  identify the call, such as `path` for a file read.

A tool sets `identityFields` and `incidentalFields` in its eval spec, which is optional.
A tool with no spec matches only on `exact`.

### When nothing matches

The tool's miss policy decides what happens, and a replay can override it per tool.

- **`fail`** (the default): the call fails the way a live failure would, and the run
  carries on. The model gets the same chance to recover that it gets in real life.
- **`stub`:** the call gets the fixed result the spec declares. Use it for tools whose
  result rarely matters, such as a clock. Whorl refuses a stub for any tool declared
  `effectful`, meaning it changes something outside Whorl. "It worked" is the wrong
  answer for something that moves money.

A replay may depart from its recording, and that is often the result you want. Whorl
marks the first step that departed, and every step after it, as tainted. `taintOf`
works this out afterwards by comparing the two runs' logs. A step departs when a call
had no good match, the model's message differs from the recording, or Whorl refused a
different call than it did the first time.

### What a replay cannot do

- **Run [hooks](./glossary.md#hook).** A pre-assembly hook does not run in a replay. Its recorded messages
  come along with the copied conversation.
- **Rebuild [slot](./glossary.md#slot) content.** A run whose prompt held slot content is refused, because the
  copy would lose it with no warning. Capture the run as a case and replay the case.
  A slot is a named piece of state the model sees beside the conversation.
- **Fix later user turns.** A recorded user reply such as "yes, do that" may not
  fit a changed answer. So a case is always one exchange.

## Keep cases in a dataset

`captureCase` copies one recorded exchange into a dataset store. A case holds the
transcript up to where the run started, the slot content the prompt held, the recorded
tool calls, every message the run added, and the bytes of any stored content they point
at. The copy keeps the case usable after the log ages out.

- **A case needs a reason to keep it.** You pass a `basis` that says why the copy may be
  kept, and whether that reason outlives the user erasing the source. Capture refuses
  without one.
- **Capture is all or nothing.** If any piece of content cannot be read, capture refuses
  the case. A hole would come back later as a confusing fixture miss.
- **Erasure reaches cases.** `sweepErasedSources` finds cases whose source conversation
  was erased. It destroys their copies unless the basis says they outlive erasure. Run it
  on a schedule. Whether a given basis is valid needs legal review, not an engineering
  decision.
- **Datasets have versions.** Each case added or erased bumps the dataset's version, so a
  score always names the exact set of cases it ran over.

`selectForCapture` picks runs to capture by a rule, such as every failed run plus one in
every hundred successful ones. Running the rule twice captures nothing new.

`replayCase` replays a case. You pass the slot declarations, because they are part of
the configuration under test. Whorl refuses a case whose slot content the declarations
cannot hold. Whorl does not send a shorter prompt in silence.

A suite sampled from production shrinks as users ask for their data to be erased. Keep
the stable core of a suite in cases you wrote or have consent for.

## Run an experiment

`runExperiment` takes a declaration with these parts:

| Part                  | What it says                                                      |
| --------------------- | ----------------------------------------------------------------- |
| Dataset and version   | The exact cases to run                                            |
| Baseline              | The configuration to compare against                              |
| Variants              | Each a change over the baseline                                   |
| `trials`              | How many times to run each case under each variant. Defaults to 1 |
| `ceiling`             | The spend limit, in tokens or money. Required                     |
| `failFastAfter`       | How many failed first trials abandon a variant. Defaults to 3     |
| Miss-policy overrides | Per tool, for every replay in the experiment                      |
| Scorers               | What to measure                                                   |

A declaration never changes. Editing one writes the next version beside it.

### Variants

A variant changes fields the run already records: the model, sampling, the system prompt
version, the [assembly policy](./glossary.md#assembly-policy), tool schema versions, the slot block position and the
restatement cadence. A field the variant sets replaces the baseline's whole value. A
field it leaves out stays as the baseline has it. Naming a field Whorl cannot vary fails
when the declaration is read, never halfway through the spend.

Code cannot live in a stored declaration. A variant names its renderer, adapter,
assembly policy or step settings function by id, and you hand `runExperiment` a catalog
that maps each id to the real thing. An id missing from the catalog refuses the variant
before anything runs.

### Order and fail-fast

The runner goes through every case at trial 0, then every case at trial 1, and so on. An
experiment stopped early still covers as much of the dataset as it reached. If a
variant's first trials all fail, the runner abandons it. A failed trial is a run that
failed or suspended. A fixture miss, a low score or a scorer error does not count.

### The spend ceiling

The runner reads spend from the metrics projection between trials, after the projection
has caught up with the trial that just ended. The most it can overshoot is the one trial
in flight.

- **Spend Whorl cannot price stops the experiment.** If any model call has no price, or
  a request died before its usage was known, a money ceiling cannot be checked. The
  experiment stops as `ceiling-unenforceable`.
- **Your own spend counts too.** Pass `spend.beforeTrial` to count spend Whorl cannot
  see, such as a tool that calls a paid service. The runner asks it before every trial,
  with the spend so far. Answer `{ proceed: false, spent }` to stop the experiment.

### Each variant's outcome

Each variant ends in one state, and only `completed` is fair to compare with another:

- `completed`: every planned trial ran.
- `abandoned`: its first trials all failed.
- `ceiling-truncated`: the ceiling stopped the experiment before it finished.
- `refused`: its configuration cannot run this dataset.
- `not-run`: the experiment stopped before it began.

## Reading the results

Score summaries group by scorer and version, and never merge two versions into one
number. Each row carries the case, variant, trial and experiment.

Two numbers mean something else on a replay. A replayed tool call's duration is how long
the stand-in took. A replayed call's [idempotency key](./glossary.md#idempotency-key) comes from the replay's own run. So
latency scorers on a replay measure Whorl, not your tools.

## Decisions behind this page

- [0009](./decisions/0009-no-tool-runs-during-a-replay.md): no tool runs during a
  replay.
- [0010](./decisions/0010-mark-divergence-after-the-fact.md): a replay's departure is
  marked afterwards, never policed.
- [0011](./decisions/0011-scores-are-rows-not-events.md): scores are rows, not [events](./glossary.md#event).
- [0012](./decisions/0012-cases-copy-content-and-a-sweep-erases-them.md): cases copy
  content, and a sweep erases them.
- [0013](./decisions/0013-experiments-need-a-spend-ceiling.md): experiments need a spend
  ceiling.
- [0014](./decisions/0014-a-variant-is-a-closed-change-over-the-baseline.md): a variant
  is a closed change over the baseline.

## Open issues

- Third kind of system-fulfilled answer ([#43](https://github.com/rrharvey/whorl/issues/43))
- Experiment totals miss [sub-run](./glossary.md#sub-run) spend ([#55](https://github.com/rrharvey/whorl/issues/55))
- Reading stored reference outputs ([#63](https://github.com/rrharvey/whorl/issues/63))
- `matcher` tier ([#64](https://github.com/rrharvey/whorl/issues/64)) and `positional`
  tier ([#65](https://github.com/rrharvey/whorl/issues/65))
- `simulate` ([#66](https://github.com/rrharvey/whorl/issues/66)) and `live`
  ([#67](https://github.com/rrharvey/whorl/issues/67)) miss policies
- Model-graded scorers ([#68](https://github.com/rrharvey/whorl/issues/68))
- Content checks on final output ([#69](https://github.com/rrharvey/whorl/issues/69))
- Taint-aware scoring ([#70](https://github.com/rrharvey/whorl/issues/70))
- Approvals in replay ([#71](https://github.com/rrharvey/whorl/issues/71))
- Gold labels on a case ([#74](https://github.com/rrharvey/whorl/issues/74))
- Pinning the assembly date ([#75](https://github.com/rrharvey/whorl/issues/75))
- Hand-authored eval cases ([#76](https://github.com/rrharvey/whorl/issues/76))
