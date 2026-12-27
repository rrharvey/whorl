# Agent settings

<!-- covers: packages/whorl/src/agent/** packages/devtools/src/serve.ts packages/devtools/src/serve-config.ts packages/devtools/src/config-file.ts -->

An agent needs only two settings: a model and a system prompt. This page lists all the others, so
you can look one up when you need it. Leave the rest alone until then. Each has a default that suits
a new agent.

One is worth setting before you go live. **The model may write at most 4,096 tokens unless you say
otherwise,** and its thinking counts. An agent that writes long answers needs more, such as
`modelSettings: { maxOutputTokens: 16_000, effort: 'medium' }`.

After the table come short sections on the settings that need an example, then how to run an agent
in `whorl-dev` and from a script.

## Where settings go

You write the settings once. `createAgent` is for the config file that `whorl-dev` reads.
`defineAgent` makes an agent you can use in several places: `whorl-dev`, your own server, a script
and your [evals](./evals.md). They all run the same agent, so what you test is what your users get.

Some things aren't part of the agent, because they depend on where it runs: which database to use,
how to reach the model service, who the user is, and your prices. You give those to whatever runs
the agent.

Mistakes show up early. `defineAgent` checks your slots and skills and names the one that is wrong.
`whorl-dev` stops on any setting it doesn't know, so a typing mistake can't be missed.

## What a definition holds

| Setting                                                | What it does                                                                                                  |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `name`                                                 | The agent's name. Needed when you [run several](./serving-several-agents.md)                                  |
| `model`                                                | The model to call                                                                                             |
| `systemPrompt`                                         | What the model is told about its job                                                                          |
| `systemPromptVersion`                                  | Your own label for the prompt. See [Versions](#versions)                                                      |
| `modelSettings`                                        | Longest answer, effort, and settings only one provider has                                                    |
| `tools`                                                | What the agent can do ([Give your agent tools](./add-a-tool.md))                                              |
| `skills`                                               | Instructions the model loads when it needs them ([Skills](./skills.md))                                       |
| `skillLimit`                                           | How many loaded skills to keep when old messages are dropped. Default 4                                       |
| `slots`                                                | State the model always sees. See [Slots](#slots-resolvers-and-hooks)                                          |
| `slotBlockPosition`                                    | `after` the conversation, the default, or `before`                                                            |
| `resolvers`                                            | Turn a slot's reference into text                                                                             |
| `hooks`                                                | Your code that runs before each step                                                                          |
| `dataNotice`                                           | `false` leaves out the notice about outside text                                                              |
| `guardrails`                                           | [Checks on a reply](./checking-a-reply.md) before the user gets it                                            |
| `replySchema`                                          | A [JSON shape](./structured-replies.md) every reply must have                                                 |
| `replyRetries`                                         | How many times to ask again when it doesn't. Default 0                                                        |
| `stepSettings`                                         | A function that picks the [model or settings for each step](./step-settings.md)                               |
| `maxSteps`                                             | The most model calls for one message. Default 20                                                              |
| `toolConcurrency`                                      | How many tools may [run at the same time](./running-tools-at-once.md). Default 4                              |
| `turnTimeoutMs`, `modelCallTimeoutMs`, `toolTimeoutMs` | [Time limits](#time-limits). Default none                                                                     |
| `budgetLimit`                                          | The [largest request](./customizing-the-prompt.md#when-the-request-gets-too-big) to send. Default 200,000     |
| `assembly`, `policy`                                   | Settings for how the request is built, or [your own code](./customizing-the-prompt.md#your-own-policy) for it |

## Slots, resolvers and hooks

A [slot](./context-assembly.md) is a named piece of state the model sees on every step. A hook
usually fills it. This notes app has two: the user's settings, held as text, and the open note, held
as a reference that a resolver reads.

```js
import { defineAgent, inlineText } from '@rharvey/whorl'

export const notesAgent = defineAgent({
  name: 'notes',
  model: 'some-model',
  systemPrompt: 'You help the user with their notes.',
  slots: [
    {
      name: 'settings',
      shape: 'register', // holds one value, and the last write wins
      member: 'value',
      scope: 'conversation',
      addBy: ['system'],
      removeBy: ['system'],
      onRemoved: 'silent',
      trust: 'host', // your own text, so the model may rely on it
    },
    {
      name: 'open-note',
      shape: 'register',
      member: 'ref',
      resolver: 'notes', // the id of a resolver below
      scope: 'conversation',
      addBy: ['system'],
      removeBy: ['system'],
      onRemoved: 'silent',
    },
  ],
  resolvers: [
    {
      id: 'notes',
      version: '1',
      resolve: async (ref, versionId) => inlineText(await readNote(ref, versionId)),
    },
  ],
  hooks: [
    {
      id: 'load-context',
      version: '1',
      run: async (context) => {
        const user = await loadUser(context.scope)
        await context.propose({
          op: 'state.set',
          slot: 'settings',
          scope: 'conversation',
          initiator: 'system',
          member: { kind: 'value', value: inlineText(`units: ${user.units}`) },
        })
        await context.propose({
          op: 'state.set',
          slot: 'open-note',
          scope: 'conversation',
          initiator: 'system',
          member: { kind: 'ref', ref: user.openNoteId, versionId: user.openNoteVersion },
        })
      },
    },
  ],
})
```

Use a `ref` only when you keep every version of the text, because the log saves a hash of it and not
the text itself. [The conversation](./conversation.md#declaring-a-slot) explains each field, and
[Changing how the prompt is built](./customizing-the-prompt.md) explains hooks and resolvers.

### A tool that writes a slot

A tool can change a slot by returning `slots` with its result. The slot's `addBy` must include
`model`, because the model chose what to write:

```js
const saveDraft = tool({
  name: 'save_draft',
  description: 'Saves the note being written, so it stays in view',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  run: async ({ text }) => ({
    content: 'Draft saved.',
    slots: [{ op: 'state.set', slot: 'draft', member: { kind: 'value', value: inlineText(text) } }],
  }),
})
```

The model sees the change on its next step.

## Typed tool arguments

Pass a [Standard Schema](https://standardschema.dev), such as one from Zod, Valibot or ArkType, and
your `run` function gets arguments of the right type:

<!-- docs-check setup
declare function readForecast(city: string, days: number): Promise<string>
-->

```ts
import { tool } from '@rharvey/whorl'
import { z } from 'zod'

const forecast = tool({
  name: 'get_forecast',
  description: 'The forecast for a city.',
  inputSchema: z.object({ city: z.string(), days: z.number().int().max(7).default(1) }),
  run: ({ city, days }) => readForecast(city, days),
})
```

Whorl checks the arguments before it calls `run`. If they don't fit, the model gets a message that
says what is wrong and can try again. If your tool also uses `context.host`, write its type on the
parameter: `run: (args, context: ToolContext<Db>) => ...`.

### Strict tool arguments

With a plain JSON Schema, nothing makes the model follow it. Set `strict: true` and the model
service guarantees that it does. Every object in the schema, including nested ones, must then set
`additionalProperties: false`. Providers refuse some keywords in strict mode, such as `minimum` on
Anthropic, so check those limits in your own code.

## Keeping a tool's results

When a conversation gets too long, old messages are left out of the request, tool results included.
Set `keepNewestResults: 1` on a tool to always keep its latest result, such as the note the user
opened last. A result marked `isError` doesn't count.

## Time limits

Nothing has a time limit until you set one. All are in milliseconds:

- **`toolTimeoutMs`** limits each tool call, and `timeoutMs` on a tool wins over it. The model is
  told the call timed out, and the turn goes on. For a tool that changes something, it is also told
  that the call may have finished anyway.
- **`modelCallTimeoutMs`** limits each request to the model, retries included. The turn fails with
  `model-call-timeout`, and any text that arrived is kept.
- **`turnTimeoutMs`** limits the work on one message. The turn fails with `turn-timeout`. Time spent
  waiting for a person doesn't count.

When a limit is reached, Whorl stops waiting and cancels the `signal` your tool was given. A tool
that ignores its `signal` keeps running, and its answer is dropped.

## Versions

Each part of an agent that shapes its answers has a version, saved with everything it does. That
lets you compare runs from before and after a change.

- **Text and prices label themselves.** The system prompt, skills and price lists get a version made
  from their content. Write your own `systemPromptVersion` only if the prompt is built from a
  template, because otherwise every user gets a different one.
- **You label code.** Hooks, resolvers and guardrails need a `version`, and you change it when the
  code behaves differently. `whorl-dev` [warns you](./devtools.md#when-a-version-was-not-bumped)
  when you forget.

## Running it under whorl-dev

`whorl-dev` reads `whorl.config.ts` in the folder you start it from:

```js
// whorl.config.ts
import { agentServeConfig } from '@rharvey/whorl'
import { anthropicProvider } from '@rharvey/whorl-anthropic'
import { notesAgent } from './src/notes-agent.ts'

export default agentServeConfig(notesAgent, {
  provider: anthropicProvider(), // reads ANTHROPIC_API_KEY
  db: 'data/notes.db', // from this file's folder
})
```

`createAgent` takes the agent's settings and these together, for an agent you use nowhere else. Two
more settings go here when you need them: `hostRecorder`, for
[a tool's outside calls](./host-records.md), and `readers`, for what
[a deletion waits for](./deleting-a-conversation.md#deleting-from-the-dev-tools).

| Flag                        | What it sets                                                   |
| --------------------------- | -------------------------------------------------------------- |
| `--config <path>`           | The config file. The default is `./whorl.config.ts`            |
| `--db <path>`               | The database file, from the folder you are in                  |
| `--port <n>`                | The port. The default is 4319                                  |
| `--host <address>`          | The address to listen on. The default is `127.0.0.1`           |
| `--quiet`                   | Print only what went wrong                                     |
| `--host-module <path>`      | A file of `HostOptions` to use in place of the config's agents |
| `--ui <dir>`                | A web UI you built yourself                                    |
| `--diagnostics-file <path>` | Your server's diagnostics file, for the health check           |

### Showing what it costs

Whorl ships no prices. Give `whorl-dev` a list and it shows what every message cost:

```js
import { agentServeConfig, staticPriceSheet } from '@rharvey/whorl'

const prices = staticPriceSheet({
  prices: {
    'anthropic/some-model': {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
    },
  },
})

export default agentServeConfig(notesAgent, { provider, db: 'data/notes.db', prices })
```

The key is the provider's id, a slash, and the model's exact name. A new list also changes the cost
shown for old messages, because the log holds only tokens. [Metrics and cost](./metrics.md) has
more.

## Running it from a script

`startConversation` runs an agent with no server, for a script or a test:

<!-- docs-check setup
import type { AgentDefinition, ModelProvider } from '@rharvey/whorl'
declare const notesAgent: AgentDefinition
declare const provider: ModelProvider
-->

```ts
import { startConversation } from '@rharvey/whorl'

const chat = await startConversation(notesAgent, provider)
const reply = await chat.send('Add milk to my list')
if (reply.result.status === 'completed') console.log(reply.text)
await chat.close()
```

`status` is `completed`, `failed` or `suspended`, which means the turn is waiting for a person.
Nothing is saved unless you pass a `driver` and a `secretHashKey`. With `conversationId` too, you
can carry on a saved conversation.

To run it for real users, see [Putting your agent on a server](./hosting.md).
