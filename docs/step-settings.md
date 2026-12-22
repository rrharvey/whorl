# Choosing settings per step

<!-- covers: packages/whorl/src/run/step-settings.ts packages/whorl/src/run/loop.ts packages/anthropic/src/render.ts -->

A [turn](./glossary.md#turn) names one model and one set of model settings, and by default every [step](./glossary.md#step) of the
turn uses them. A step is one model call plus the tool calls that follow it. Some turns
need a fixed shape. Take a support agent: its first step must call one routing tool on a
cheap model, and its second step must answer on a stronger model with no tools at all.
Without a way to say so, a model that skips the routing tool, or calls it twice, is a
failure the [host](./glossary.md#host) has to catch.

`stepSettings` is a function the host passes to `runTurn`, or sets on the agent
definition. The turn loop calls it once per step, after the step's [hooks](./glossary.md#hook) run and before
the context is built. It receives the step index, the names of the tool calls the [run](./glossary.md#run) has
asked for so far, and the [path](./glossary.md#path) of messages the step will read. It returns any of `model`,
`modelSettings`, `toolChoice`, `systemPrompt`, `tools` and `replySchema`. Anything it leaves out falls back to
the turn's own value.

Whorl records each step's choices on the step's [context record](./glossary.md#context-record),
the `context.assembled` [event](./glossary.md#event) that holds everything the model was
sent. The dev tools' request check and eval [replay](./glossary.md#replay) read the
choices from there and never call the function again. A rebuilt request then matches the
one that went out, even when the function would answer differently today.

The support agent from above, as a function:

```ts
import type { StepSettingsFunction } from '@rharvey/whorl/run'

const supportSteps: StepSettingsFunction = ({ stepIndex }) =>
  stepIndex === 0
    ? { model: 'small-model', toolChoice: { kind: 'tool', name: 'route_ticket' } }
    : { model: 'large-model', tools: [] }
```

The function must be synchronous, and it must decide only from what it is given. A
resumed run calls it again with the same values, so a function that read a clock or a
counter of its own would make different choices after a pause, with nothing on the
record to say why.

`whorl-dev` checks this while you develop. It calls the function twice on every step, and
when the two answers differ it fails the step with `unstable-step-settings` and names the
settings that changed. It catches an answer that changes on every call, such as a random
pick. It cannot catch one that changes once a minute. Other hosts call the function once
and check nothing.

## Forcing a tool call

`toolChoice` is an object whose `kind` is one of:

- `auto`: the model decides whether to call a tool.
- `any`: the model must call some tool.
- `tool`, with a `name`: the model must call that tool.
- `none`: the model may not call a tool.

A step that names a tool the run does not offer fails with `tool-choice-not-offered`
before any model call, so the record says which step asked for what.

Anthropic's Messages API refuses a forced call (`any` or `tool`) while extended thinking,
the model's visible reasoning before it answers, is on. The
Anthropic [renderer](./glossary.md#renderer) therefore sends a forcing step with thinking turned off, and every
other step keeps the model deciding how much to think. Some newer models refuse forced
calls outright. On those, use `auto` with an instruction in the system prompt, and set
`requireToolCall` on the step, as the next section shows. Mark the tool `strict` as well,
and the provider makes its arguments match the schema, which a forced call also
promised. [`configuring-an-agent.md`](./configuring-an-agent.md#strict-tool-arguments)
shows how.

## When the model answers in words

On `auto`, the model may answer in words and skip the call. Set `requireToolCall` on the
step to treat that as a miss. The loop then keeps the words off the
[conversation](./glossary.md#conversation), records them as `missedToolCall` on the
step's `model.response.completed` event, and runs the next step from the same messages.

On that next step, the function gets the same list of tool call names it got before.
It can tell from that list that the model skipped the call, and choose a second try,
such as a forced call on a model that allows one. `maxSteps` still caps the run.

A [guardrail](./glossary.md#guardrail)'s retry runs the next step the same way, from the same messages
and with the same list. Its note goes at the end of the request, after the policy decided
([Checking a reply](./checking-a-reply.md#asking-the-model-to-try-again)).

A tool handler receives its `stepIndex`, so a tool can record that it ran on a later step
than expected.

## A system prompt per step

A step's `systemPrompt` replaces the agent's for that step. In the support example, the
routing step gets instructions about the tool and the answer step gets instructions about
the reply, and neither reads the other's. The loop hands the step's prompt to the
[assembly policy](./glossary.md#assembly-policy), the code that builds the request, as
its own. The default policy and a custom one both use it unchanged.

A provider that caches by prefix starts a new cache for each prompt, because the system
prompt comes first in the request. Two steps with two prompts share no cache.

## Tools per step

A step's `tools` names which of the run's tools it offers. The model sees only those, and
the record states only those. A call to a run tool the step left out is denied with
`tool-not-offered`. An empty list offers no tools. A step that answers about one note can offer the tool that edits it
and not the one that searches. A name the run does not declare fails the step with
`tool-not-declared`.

The list narrows what the step would offer and never widens it. A tool that a
[skill](./glossary.md#skill) holds back stays off until the skill is loaded, even when the
list names it, so one list can serve the steps before and after a load. The function sees
what the step would offer in `offeredTools`. A forced call to a held-back tool fails the
step with `tool-choice-not-offered`. [`skills.md`](./skills.md) covers held-back tools.

## A reply schema per step

A step's `replySchema` makes that step's reply JSON of a set shape, in place of the
turn's schema. A turn that looks things up with tools and then sorts the result sets it
on the last step, and the steps before answer in free text. The schema shapes only the
model's text, so a step with one can still call tools.
[Asking for a reply in a set shape](./structured-replies.md) covers how the reply is
checked and what a miss does.

## Turning thinking off for one step

Put `thinking: 'off'` in a step's `modelSettings` to turn thinking off for that step. A short
answer step needs this. With a small output limit, the model can spend every token
thinking and stop before it writes any text. The `effort` setting still goes
out with thinking off, because it also shapes how long the answer runs.

Anthropic models spell "off" differently, so the renderer picks the form the step's model
accepts:

| Model                                              | What `thinking: 'off'` sends          |
| -------------------------------------------------- | ------------------------------------- |
| Claude Sonnet 5.5                                  | `{ "type": "between_tools" }`         |
| Claude Sonnet 5, Opus 5, Haiku 5.5, 4.x            | `{ "type": "disabled" }`              |
| Claude Opus 5.5 and 5.6, Sonnet 5.6, Fable, Mythos | `{ "type": "disabled" }`, which fails |

- **Claude Sonnet 5.5 refuses `disabled`.** With `between_tools` it does no thinking before
  it answers. The short notes it writes between tool calls still come back as thinking
  blocks. Whorl keeps the first one in each response and sends it back on the next step.
- **Some models cannot turn thinking off at any effort.** Claude Opus 5.5 and 5.6, Claude
  Sonnet 5.6, and the Fable and Mythos models refuse the step with a 400 that names the fix. Leave `thinking` unset there
  and lower `effort` instead. Whorl does not quietly turn thinking back on, because a short
  step's output limit was sized for no thinking.
- **"Off" has an effort ceiling on some models.** Claude Sonnet 5.5, Opus 5 and Haiku 5.5
  turn thinking off only at effort `high` or below. At `xhigh` or `max` the API refuses the
  step.

A step that forces a tool call goes out with thinking off in the same form.
[Forcing a tool call](#forcing-a-tool-call) covers the newer models, Claude Sonnet 5.5
among them, that refuse a forced call at any setting.

## Settings only one provider has

`modelSettings` holds the settings most providers share. For one that a single provider
offers, such as OpenAI's `verbosity`, use `providerOptions`. Its keys are provider ids,
and inside each one you write the provider's own field names, so the provider's API
reference is the guide to what goes there.

```ts
import type { ModelSettings } from '@rharvey/whorl/run'

const settings: ModelSettings = {
  maxOutputTokens: 4096,
  effort: 'medium',
  providerOptions: {
    openai: { text: { verbosity: 'low' } },
    anthropic: { thinking: { display: 'summarized' } },
  },
}
```

The renderer merges the options into the request it built, so `verbosity` above lands in
the same `text` object as a reply schema. These rules apply:

- **A renderer reads only its own provider's options.** A turn that moves between two
  providers can carry both sets. The dev tools mark the ones a step did not send, which is
  also how a misspelled provider id shows up.
- **An option cannot set what Whorl controls.** The step fails with
  `provider-option-reserved` before any call, and the message names what to use. Setting
  `top_p` here instead of `topP` would leave the record saying one thing and the request
  another. Whorl also refuses options that make the provider add or drop content by
  itself, because the log must hold everything the model read.
- **The provider judges the rest.** It answers an option it does not know with an error,
  which lands on the step's record.
- **A step's `modelSettings` replaces the turn's whole, options included.** Repeat the
  options you want to keep.
- **Never put a credential in an option.** The log stores options as you wrote them.

Options go in the request body only. A provider feature that needs an HTTP header is out of
reach here, because the hash on the record covers the body. A price sheet does not see
options either, so an option that changes the price, such as a faster service tier, leaves
the cost figure at the standard rate.

On Anthropic, `thinking` options are left out of a step that goes out with thinking off,
because they describe thinking the step does not do.

[Record 0074](./decisions/0074-provider-options-add-to-a-request-and-never-override.md)
explains why options never win over Whorl's settings.

## After a pause

`resumeTurn` calls the function for the steps after a [suspension](./glossary.md#suspension), the pause while a tool
runs outside the process. It rebuilds the tool call names from the run's
`tool.call.requested` events, so the function sees the same list the live run passed.

[Configuring an agent](./configuring-an-agent.md) shows where `stepSettings` sits in an
agent definition.

## Open issues

- [#92](https://github.com/rrharvey/whorl/issues/92): keep every thinking block a response returns, in order.
