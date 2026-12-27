# Choosing settings per step

<!-- covers: packages/whorl/src/run/step-settings.ts packages/whorl/src/run/loop.ts packages/anthropic/src/render.ts -->

An agent uses the same model and settings for everything, unless you say otherwise. Sometimes parts
of the work call for different ones. A support agent might first pick the right team, which a small,
cheap model does well, and then write the answer, which needs a better one.

`stepSettings` is a function you put on the agent. Whorl calls it before each
[step](./glossary.md#step), which is one call to the model and the tools it asks for. The function
returns what should be different this time, and anything it leaves out stays as it was.

Here the first step must call one tool on a small model, and later steps answer on a large one with
no tools:

```ts
import type { StepSettingsFunction } from '@rharvey/whorl/run'

const supportSteps: StepSettingsFunction = ({ stepIndex }) =>
  stepIndex === 0
    ? { model: 'small-model', toolChoice: { kind: 'tool', name: 'route_ticket' } }
    : { model: 'large-model', tools: [] }
```

**The function must decide only from what it is given:** the step number, the names of the tools
called so far, the conversation, and the tools on offer. It can't be async. If it looked at a clock
or a random number, a turn that pauses and picks up again could take a different path. `whorl-dev`
calls it twice on each step and fails the turn if the answers differ, so you find out early.

This page goes through what you can change, and ends with settings that only one model service has.

## What you can change

| Return            | What it does on this step                                            |
| ----------------- | -------------------------------------------------------------------- |
| `model`           | Calls another model from the same provider                           |
| `modelSettings`   | Replaces all the agent's model settings. Repeat any you want to keep |
| `toolChoice`      | Says whether the model must call a tool                              |
| `requireToolCall` | Tries again if the model answers in words                            |
| `tools`           | Offers only the tools you name. `[]` offers none                     |
| `systemPrompt`    | Replaces the system prompt                                           |
| `replySchema`     | Asks for [a reply in JSON](./structured-replies.md)                  |

Model services cache the start of a request, which is the tools and the system prompt. A step that
changes either one pays for the whole request again.

A tool that a [skill](./skills.md) keeps back stays back, even if you name it.

## Making the model call a tool

`toolChoice` takes one of these:

- `{ kind: 'auto' }` lets the model decide.
- `{ kind: 'any' }` makes it call some tool.
- `{ kind: 'tool', name: 'route_ticket' }` makes it call that one.
- `{ kind: 'none' }` lets it call none.

On Anthropic, a step that forces a tool runs with thinking off, because the service refuses both
together. Some newer models refuse to be forced at all. For those, use `auto`, say in the system
prompt what to call, and set `requireToolCall: true`. If the model answers in words anyway, Whorl
throws the words away and runs another step, up to `maxSteps`. Make the tool
[strict](./configuring-an-agent.md#strict-tool-arguments) too, so that its arguments fit.

## Turning thinking off

Set `thinking: 'off'` in `modelSettings` for a short answer. With a small `maxOutputTokens`, a model
can spend all of it on thinking and never get to the answer.

On Anthropic it depends on the model:

- **Claude Opus 5.5 and 5.6, Sonnet 5.6, Fable and Mythos can't turn it off.** The step fails. Leave
  `thinking` unset and lower `effort`.
- **Claude Sonnet 5.5, Opus 5 and Haiku 5.5 can,** at `effort` `high` or lower.
- **Claude Sonnet 5.5** may still write short thoughts between tool calls.

## Settings only one provider has

`modelSettings` covers what most model services share. For anything else, use `providerOptions`,
under the provider's id, with the service's own field names:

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

- **Each provider reads only its own.** The dev tools mark options that weren't sent, which is how
  you spot a misspelled id.
- **You can't set what Whorl already sets,** such as `top_p` in place of `topP`. The step fails with
  `provider-option-reserved`, and the message says what to use.
- **Costs may be off.** Your price list doesn't know about an option that changes the price, such as
  a faster service.
- **Never put a password or key here.** Options are saved in the log.

They go in the body of the request, so a feature that needs an HTTP header can't be set this way.
The reasons are in
[record 0074](./decisions/0074-provider-options-add-to-a-request-and-never-override.md).

## Open issues

- Keep every thinking block a response returns, in order
  ([#92](https://github.com/rrharvey/whorl/issues/92))
