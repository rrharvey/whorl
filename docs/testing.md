# Testing an agent without a model

<!-- covers: packages/whorl/src/run/testing.ts packages/whorl/src/run/fake-model.ts packages/whorl/src/agent/conversation.ts -->

A test of an agent should not need an API key, a network or a model that answers
differently each time. `scriptedModel` from `@rharvey/whorl/testing` stands in for a
real provider. It returns a [renderer](./glossary.md#renderer) and an adapter, the same
pair a provider package gives you, so you pass it anywhere a provider goes: to
`agentRunOptions`, `createAgent`, `createHttpHost` or `runTurn`.

The model answers from a script. Each step of the script is one model call. A step can
give fixed text, ask for tool calls, or be a function that reads the request and decides.
A list of steps answers the first call with the first step, the second with the second,
and repeats the last step once the list runs out. So a two-step script, a tool call and
then an answer, covers the usual shape of a turn that uses a tool.

The model also keeps every request it was sent, as the script saw it: the role and text
of each block, and the names of the tools offered. A test can check what the model was
shown, such as whether a slot's content reached it or a tool was offered on a step.

Use it for tests of your tools, hooks, slots, guardrails and skills, and for examples and
demos that must run anywhere. It does not test how a real model behaves, so keep a few
live tests against your real provider as well. The scripted renderer writes JSON, not any
provider's request format, so it cannot check a provider's renderer. To test a provider
you wrote, use the conformance kit in [`writing-a-provider.md`](./writing-a-provider.md).

## A script

<!-- docs-check setup
import { defineAgent, tool } from '@rharvey/whorl'
const getForecast = tool({
  name: 'get_forecast',
  description: 'The forecast for a city.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
  run: () => 'sunny',
})
const weather = defineAgent({ model: 'scripted-1', systemPrompt: 'Answer about weather.', tools: [getForecast] })
-->

```ts
import { startConversation } from '@rharvey/whorl'
import { scriptedModel } from '@rharvey/whorl/testing'

const model = scriptedModel([
  { calls: [{ name: 'get_forecast', arguments: { city: 'Lisbon' } }] },
  { text: 'Sunny in Lisbon.' },
])
const chat = await startConversation(weather, model)
const reply = await chat.send('Will it rain in Lisbon?')
await chat.close()

console.assert(reply.text === 'Sunny in Lisbon.')
console.assert(model.requests[1]?.messages.at(-1)?.text === 'sunny')
```

The first call asks for the forecast tool, and the second answers with the text.
`startConversation` keeps the log in memory, so the test needs no files. The second
request's newest block is the tool's result, which is how a test checks what the model was
shown.

## What a step can say

| Step                               | What the model answers                           |
| ---------------------------------- | ------------------------------------------------ |
| `{}`                               | `hi there`                                       |
| `{ text: 'Sunny.' }`               | The text, and the turn ends                      |
| `{ calls: [{ name, arguments }] }` | Those tool calls, and the run takes another step |
| `{ text, calls }`                  | The text and the calls together                  |
| `(request) => ({ text: ... })`     | Whatever the function returns for that request   |

A function step gets the call's number, the model name, the request's blocks as `role`
and `text`, and the names of the tools offered. A tool call appears in the text as
`name(arguments)` and a tool result as its content, so a function can answer from the
newest block. [`examples/recorded-tool`](../examples/recorded-tool/src/model.ts) answers
that way.
