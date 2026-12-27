# Testing a change with evals

<!-- covers: packages/whorl/src/eval/** -->

You want to change your agent: a better prompt, a cheaper model, one tool fewer. How do you know it
isn't worse? Evals let you try the change on conversations your agent already had, before your users
see it.

Whorl takes a recorded message and runs it again with your change. The model is called for real. The
tools are not. Each tool call gets the result it got the first time, so nothing is sent, bought or
deleted again, and the only thing that differs is your change.

There are four steps, and you can stop after any of them:

1. **Score** what already happened. A scorer is a small function that says one thing about a run,
   such as how many steps it took.
2. **Replay** one message with a change.
3. **Keep cases.** Save good examples in a dataset, so your test set doesn't disappear with old
   conversations.
4. **Run an experiment.** Try several changes on every case, several times each, and compare the
   scores.

Models answer differently every time, so one replay proves little. Only an experiment with several
tries gives you an answer you can trust, and it costs real money, so it won't start without a
spending limit.

To test your own code without a model, see [Testing your agent](./testing.md).

## Score runs

`createScoringProjection` in `@rharvey/whorl/eval` scores each run as it finishes. These scorers
come with Whorl, and the first four are the default:

| Scorer                    | What it reports                               |
| ------------------------- | --------------------------------------------- |
| `runCompleted`            | Whether the run finished                      |
| `toolFailures`            | How many tool calls failed                    |
| `stepCount`               | How many steps it took                        |
| `contextDeviations`       | Whether anything was left out of a request    |
| `toolCalled(name)`        | Whether it called this tool                   |
| `toolSucceeded(name)`     | Whether that worked                           |
| `tokensUsed`              | Tokens used                                   |
| `recipeMatches(expected)` | Whether it ran with the settings you expected |

You can write your own. A scorer sees the shape of a run and none of its text. To read a tool's
results, it has to say which tool:

```ts
import type { ToolContentScorer } from '@rharvey/whorl/eval'

const aboveFreezing: ToolContentScorer = {
  id: 'weather/forecast-above-freezing',
  version: 1, // change it when the scorer changes
  toolContent: { tools: ['get_forecast'], revealTags: ['tool-io'] },
  score(run, toolCalls) {
    const result = toolCalls[0]?.result
    if (result?.state !== 'revealed') return undefined
    const { high } = JSON.parse(result.text) as { high: number }
    return { value: high, passed: high > 0 }
  },
}
```

A scorer that throws is counted apart, so a missing score never looks like a zero.

## Replay one run

`replayRun` copies the conversation, up to the message, into a new one and runs it there with the
settings you pass. The original isn't touched. In `whorl-dev`, "try again" on a run does this.

**How a tool call finds its recorded result.** It needs the same tool with the same arguments. If a
changed prompt words arguments a little differently, tell Whorl what matters in the tool's eval
spec. `identityFields` are the ones that must match, such as `path`. `incidentalFields` are the ones
to ignore.

**When there is no match,** the call fails and the model gets to react, as it would in real life.
For a tool whose answer hardly matters, such as a clock, set the miss policy to `stub` and give a
fixed answer. Whorl refuses that for a tool that changes something.

A replay often goes its own way, and that may be just what you hoped for. `taintOf` tells you at
which step it left the recording. From there on, the recorded results may not fit.

Three limits:

- [Hooks](./customizing-the-prompt.md#hooks) don't run. What they added the first time is part of
  the copy.
- A run that used [slots](./glossary.md#slot) must be saved as a case first.
- Only one message is replayed. The user's next reply might not fit the new answer.

## Keep cases

`captureCase` saves one message, everything before it, and every tool result. `selectForCapture`
picks which to save by a rule, such as every failure and one success in a hundred. `replayCase` runs
one.

A case is a copy of somebody's conversation, so take care:

- **You must say why you may keep it,** in `basis`, and whether that still holds after the user asks
  you to delete their data. Get legal advice on what counts.
- **Run `sweepErasedSources` on a schedule.** It clears cases whose conversation was erased, unless
  `basis` says they may stay.

Every change to a dataset gives it a new version, so a score always says which cases it covers.

## Run an experiment

`runExperiment` takes a description of what to try:

| Part                | What it says                                                   |
| ------------------- | -------------------------------------------------------------- |
| Dataset and version | The cases to use                                               |
| Baseline            | The settings you have today                                    |
| Variants            | What each one changes: model, prompt, settings and so on       |
| `trials`            | How many times to run each case. The default is 1, so raise it |
| `ceiling`           | The most to spend, in tokens or money. Required                |
| Scorers             | What to measure                                                |

Code can't be saved in a description. If a variant uses its own provider or step settings function,
give it an id there, and pass the real thing in the catalog.

It runs every case once, then every case again, so one that stops early has still covered them all
evenly. A variant whose first three trials all fail is dropped. Change that with `failFastAfter`.

### The spend ceiling

Whorl adds up the cost after each trial, so it can go over by one trial at most. If it meets a model
with no price, it can't check a limit in money, and it stops. It doesn't see what your own code
spends. Count that in `spend.beforeTrial`, which can also say stop.

### Reading the results

Compare only variants that ended as `completed`. The others say why they didn't: `abandoned`,
`ceiling-truncated`, `refused` or `not-run`.

Tool times in a replay mean nothing, because the tools didn't run.

The reasons are in records [0009](./decisions/0009-no-tool-runs-during-a-replay.md) to
[0014](./decisions/0014-a-variant-is-a-closed-change-over-the-baseline.md).

## Open issues

- Reading stored reference outputs ([#55](https://github.com/rrharvey/whorl/issues/55))
- Model-graded scorers ([#60](https://github.com/rrharvey/whorl/issues/60))
- Content checks on final output ([#61](https://github.com/rrharvey/whorl/issues/61))
- Hand-authored eval cases ([#68](https://github.com/rrharvey/whorl/issues/68))
