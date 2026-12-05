# Choosing settings per step

<!-- covers: packages/run/src/step-settings.ts packages/run/src/loop.ts packages/anthropic/src/render.ts -->

A [turn](./glossary.md#turn) names one model and one set of sampling options, and by default every [step](./glossary.md#step) of the
turn uses them. A step is one model call plus the tool calls that follow it. Some turns
need a fixed shape. Take a support agent: its first step must call one routing tool on a
cheap model, and its second step must answer on a stronger model with no tools at all.
Without a way to say so, a model that skips the routing tool, or calls it twice, is a
failure the [host](./glossary.md#host) has to catch.

`stepSettings` is a function the host passes to `runTurn`, or sets on the agent
definition. The turn loop calls it once per step, after the step's [hooks](./glossary.md#hook) run and before
the context is built. It receives the step index, the names of the tool calls the [run](./glossary.md#run) has
asked for so far, and the [path](./glossary.md#path) of messages the step will read. It returns any of `model`,
`sampling`, `toolChoice`, `systemPrompt` and `tools`. Anything it leaves out falls back to
the turn's own value.

Whorl records each step's choices on its `context.assembled` [event](./glossary.md#event). `/verify` and eval
replay read them from there and never call the function again. That keeps a rebuilt
request identical to the one that went out, even when the function's answer would differ
today.

## Forcing a tool call

`toolChoice` is one of:

- `auto`: the model decides whether to call a tool.
- `any`: the model must call some tool.
- `tool` with a name: the model must call that tool.
- `none`: the model may not call a tool.

A step that names a tool the run does not offer fails with `tool-choice-not-offered`
before any model call, so the record says which step asked for what.

The Messages API refuses a forced call (`any` or `tool`) while thinking is on. The
Anthropic [renderer](./glossary.md#renderer) therefore sends a forcing step with thinking turned off, and every
other step keeps the model deciding how much to think. Some newer models refuse forced
calls outright. On those, use `auto` with an instruction in the system prompt.

## When the model answers in words

On `auto`, the model may answer in words and skip the call. Set `requireToolCall` on the
step to treat that as a miss. The loop then keeps the words off the [conversation](./glossary.md#conversation), records
them as `missedToolCall` on the step's `model.response.completed`, and runs the next step
from the same messages. The function sees the same tool call names one step later, so it
can tell and pick a second try, such as a forced call on a model that allows one.
`maxSteps` still caps the run.

A tool handler receives its `stepIndex`, so a tool can record that it ran on a later step
than expected.

## A system prompt per step

A step's `systemPrompt` replaces the agent's for that step. In the support example, the
routing step gets instructions about the tool and the answer step gets instructions about
the reply, and neither reads the other's. The loop hands the step's prompt to the assembly
policy as its own, so the default policy and a custom one both use it unchanged.

A provider that caches by prefix starts a new cache for each prompt, because the system
prompt comes first in the request. Two steps with two prompts share no cache.

## Tools per step

A step's `tools` names which of the run's tools it offers. The model sees only those, the
record states only those, and a call to a run tool the step left out is denied with
`tool-not-offered`. A step that answers about one note can offer the tool that edits it
and not the one that searches. A name the run does not declare fails the step with
`tool-not-declared`.

## Turning thinking off for one step

Put `thinking: 'off'` in a step's sampling to turn thinking off for that step. A short
answer step needs this. With a small output limit, the model can spend every token
thinking and stop before it writes any text. `effort` still goes out with thinking off,
because it also shapes how long the answer runs.

## After a pause

`resumeTurn` calls the function for the steps after a [suspension](./glossary.md#suspension), the pause while a tool
runs outside the process. It rebuilds the tool call names from the run's
`tool.call.requested` events, so the function sees the same list the live run passed.
