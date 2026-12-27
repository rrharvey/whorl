# Give your agent tools

<!-- covers: packages/whorl/src/agent/tool.ts packages/whorl/src/tools/execute.ts -->

A model on its own can only write text. It can't check tomorrow's weather, look up an order or
send an email. Tools let it do those things. Each tool is a function in your code, and the
model asks for it by name when it needs it.

Your code stays in charge. The model never runs anything. It asks, and Whorl calls your
function and hands back what it returned. So a tool can check who is asking, refuse a bad
request, or wait for a person to agree first.

This page adds two tools to your trip helper:

- **One that looks something up.** It takes a city and returns tomorrow's forecast. You will
  also see what happens when it can't find an answer.
- **One that does something.** It sends an email, so it waits until you say yes.

That is the main difference between tools. Reading a forecast twice does no harm. Sending an
email twice does, and so does sending one nobody wanted. So you tell Whorl which of your tools
change something, and Whorl takes more care with those.

The examples keep everything in `whorl.config.ts` and use made-up data, so you can run them as
they are. In a real agent the functions would call your database or another service.

This is page 3 of 5. It builds on [See what your agent did](./how-a-turn-runs.md).

## A tool that looks something up

Add this to `whorl.config.ts`, above `createAgent`:

```ts
import { tool } from '@rharvey/whorl'

const forecasts: Record<string, string> = {
  Lisbon: 'Light rain, high of 17°C',
  Tokyo: 'Sunny, high of 11°C',
}

const forecast = tool({
  name: 'get_forecast',
  description: 'Tomorrow’s weather for a city.',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string', description: 'The city’s name, such as Lisbon' } },
    required: ['city'],
  },
  run: ({ city }) =>
    forecasts[String(city)] ?? { content: `No forecast for ${String(city)}.`, isError: true },
})
```

Then add it to the agent's list: `tools: [time, forecast]`. Restart `whorl-dev`, start a new
conversation and ask "Do I need an umbrella in Lisbon tomorrow?"

The parts of a tool:

- **`description`** is how the model decides when to use the tool. If the model ignores a tool
  or picks the wrong one, improve this first.
- **`inputSchema`** is a JSON schema that says which arguments the model should send. Describe
  each one, because the model reads those descriptions too.
- **`run`** gets the arguments and returns text for the model to read. To return data, turn it
  into text with `JSON.stringify`.

## When a tool can't answer

Now ask about Paris, which isn't in the list. `run` returns its message with `isError: true`,
and the tool's card in the chat turns red. The turn carries on. The model reads "No forecast
for Paris." and tells you it couldn't find one.

So write error messages for the model to act on. "No forecast for Paris" lets it ask for another
city. "Error 404" doesn't. If your function throws, the model gets the error's message the same
way.

## A tool that asks first

This tool stands in for a real email service by adding a line to a file:

```ts
import { appendFile } from 'node:fs/promises'
import { tool } from '@rharvey/whorl'

const sendEmail = tool({
  name: 'send_email',
  description: 'Sends an email.',
  inputSchema: {
    type: 'object',
    properties: { to: { type: 'string' }, text: { type: 'string' } },
    required: ['to', 'text'],
  },
  effectful: true, // it changes something outside the agent
  honorsIdempotencyKey: false, // calling it twice sends two emails
  needsApproval: true, // a person must say yes first
  run: async ({ to, text }) => {
    await appendFile('outbox.txt', `To ${String(to)}: ${String(text)}\n`)
    return 'Sent.'
  },
})
```

Add `sendEmail` to `tools`, restart, and ask "Email sam@example.com to pack an umbrella." The
model asks for the tool, and the turn pauses. Nothing has been sent yet.

To answer, look at the inspector. Open the newest run, then **waiting on**. It shows the exact
arguments the model chose, with **Approve** and **Decline**. Approve it, and the tool runs, the
turn carries on, and the outbox file has your email. If you decline and give a reason, the model
reads the reason.

The two settings above `needsApproval` matter when a server crashes in the middle of a call. You
will see why on the last page. Until then, set `effectful: true` on every tool that changes
something.

In your own app, you show the question in your own page.
[Approving a tool call](./approving-tool-calls.md) covers that, and how to ask only about some
calls, such as payments over a set amount.

## More about tools

- [Typed arguments](./configuring-an-agent.md#typed-tool-arguments): check them with Zod or a
  similar library.
- [Tools the browser runs](./client-side-tools.md): ask the user a question or read their
  location.
- [Tools from an MCP server](./mcp-tools.md): use tools somebody else wrote.
- [Ending the turn from a tool](./ending-a-turn-from-a-tool.md): let a tool's result be the
  answer.

Next: [Tell it what it needs to know](./context-assembly.md).
