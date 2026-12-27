# Configuring an agent

<!-- covers: packages/whorl/src/agent/** packages/devtools/src/serve.ts packages/devtools/src/serve-config.ts packages/devtools/src/config-file.ts -->

You describe an agent once, with `defineAgent` from `@rharvey/whorl`. The smallest
definition is a model and a system prompt. Most agents add tools, and everything else has
a default you can leave alone until you need it. The development UI, your production server
and your evals all run that one definition, so what you test is what you ship.

A definition leaves out what belongs to where the agent runs: the model provider and its
API key, the database, the caller's identity, the secret key for keyed hashes, and the
price sheet.

A program that runs the agent is called a [host](./glossary.md#host). Whorl gives you three:

- `whorl-dev` is the local development UI. `createAgent` builds the config file it loads.
- `createHttpHost` in `@rharvey/whorl/http` is the production server. It takes
  `agentRunOptions(definition, provider)` and the host's own driver, identity resolver
  and secret key.
- `replayCase` in `@rharvey/whorl/eval` replays a recorded case against the definition.

All three take the agent's share in one shape, `AgentRunConfig` from `@rharvey/whorl/run`.

`defineAgent` checks the slots and the skills. A slot that names a missing resolver, two
slots with one name, or a misspelled field in a declaration each throw then, with the slot
named. So do two skills with one name, a skill name the Agent Skills format does not allow,
a host tool named `load_skill` or `read_skill_file` on an agent with skills, and a skill
whose `tools` names a tool the agent does not have. `whorl-dev` checks its config file the same way when it starts.

## What a definition holds

| Field                 | What it is                                                                               |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `name`                | The agent's name. A host serving several agents binds conversations by it                |
| `model`               | The model every step calls, unless `stepSettings` picks another                          |
| `systemPrompt`        | What the model is told about who it is                                                   |
| `systemPromptVersion` | Your own label for the prompt. Defaults to the start of the text's hash                  |
| `modelSettings`       | Output tokens, effort and provider options. Defaults to 4,096 tokens at low effort       |
| `stepSettings`        | A function that picks the model, its settings and tool choice per step                   |
| `replySchema`         | The JSON shape every reply must take. See [structured replies](./structured-replies.md)  |
| `replyRetries`        | How many times a turn asks again after a reply misses its schema. Defaults to 0          |
| `maxSteps`            | How many steps one turn may take                                                         |
| `toolConcurrency`     | How many [tool calls may run at the same time](./running-tools-at-once.md)               |
| `turnTimeoutMs`       | How long one turn may spend working. See "Time limits"                                   |
| `modelCallTimeoutMs`  | How long one model request may take                                                      |
| `toolTimeoutMs`       | How long one tool call may take, unless the tool sets its own `timeoutMs`                |
| `budgetLimit`         | The context budget in estimator units. Defaults to 200,000                               |
| `tools`               | Built with `tool()`, or `clientTool()` for [one the client runs](./client-side-tools.md) |
| `slots`               | Slot declarations: named state the model sees beside the transcript                      |
| `slotBlockPosition`   | `after` (default) or `before` the transcript. See below                                  |
| `dataNotice`          | Whether the system prompt ends with the notice on reading slot content                   |
| `resolvers`           | Code that turns a slot member's reference into text                                      |
| `hooks`               | Code that runs before every step and may write slot operations                           |
| `guardrails`          | Checks on each covered step's text before it is sent or stored, in order                 |
| `skills`              | Instructions the model loads when a task needs them. See "Skills"                        |
| `skillLimit`          | How many skill loads stay in view when old turns are trimmed. Defaults to 4              |
| `policy`              | The assembly policy. Defaults to `DEFAULT_POLICY`                                        |
| `assembly`            | More policy settings, such as `estimator`, `headroom` and `includeDate`                  |

Set `modelSettings` before you ship. The default of 4,096 output tokens also covers the model's
thinking, so an agent that writes long answers or thinks hard needs more, such as
`{ maxOutputTokens: 16_000, effort: 'medium' }`.

`createHttpHost`, `whorl-dev`, `runTurn` and replays all take the definition's `policy`
and `assembly` through `agentRunOptions`, so every host runs the same policy and a replay
rebuilds requests the way the run built them.

## Versions

Every piece that changes what the model sees or what the user gets has a version. Whorl
records it next to what the piece did, so you can tell a [run](./glossary.md#run) of the old one from a run
of the new one.

Leave the version out for text and prices. Whorl then uses the start of the content's
hash, such as `sha256:9f2c41d07ab3`, so an edit always gets a new label and you have
nothing to remember:

| Piece         | Field                 | Where Whorl records it                                 |
| ------------- | --------------------- | ------------------------------------------------------ |
| System prompt | `systemPromptVersion` | Every turn                                             |
| Skill         | `version`             | The `<skill>` tag, each time the model loads the skill |
| Price sheet   | `version`             | Every cost figure. Whorl computes cost when you ask.   |

You can still write your own, such as `trips@2`, and Whorl records it as written. Do that
when your prompt is built from a template, or every user gets a label of their own. Then
bump it yourself when the wording changes.

Always write the version for code, and bump it when the code behaves differently. Whorl
cannot see what a function calls, so it cannot tell when a change matters:

| Piece     | Field     | Where Whorl records it                                |
| --------- | --------- | ----------------------------------------------------- |
| Hook      | `version` | The `context.assembled` record of each step it ran in |
| Resolver  | `version` | The `context.assembled` record of each step it ran in |
| Guardrail | `version` | Every `guardrail.evaluated` event                     |

`whorl-dev` warns at start when one of these functions, or a prompt you labeled yourself,
changed and kept its version. It compares only the function's own text, so it misses a
change in a helper the function calls.

## Slots, resolvers and hooks

A slot is a named piece of state the model sees in its own block beside the transcript,
such as a user's settings or an open note. A slot starts empty. Something has to put
members in it, and that is usually a hook. A hook runs before every step and calls
`context.propose` with a slot operation. A member is either an inline `value`, shown as
written, or a `ref`, which a resolver turns into text each time the slot is shown.

A notes app shows both kinds. Its settings slot holds an inline value. Its open-note slot
holds a reference, which the `notes` resolver reads:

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
      trust: 'host', // the host wrote it, so the model may rely on it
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
      version: '1', // bump it when the text this produces changes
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

`readNote` and `loadUser` stand in for the host's own data access. A resolver must give
the same text for the same `ref` and `versionId` every time, because a later rebuild of
the prompt relies on that. So a reference names a version of the note, and the resolver
reads that version. A hook reads `context.scope` to learn whose turn it is, because one
hook serves every [conversation](./glossary.md#conversation), and `context.host` for the host's own values. `addBy` lists who may write a slot. A hook writes as
`system`, and a tool writes as `model`. [`conversation.md`](./conversation.md) covers slot shapes and operations, and
[`customizing-the-prompt.md`](./customizing-the-prompt.md) covers hooks and resolvers.

**The [log](./glossary.md#log) keeps a reference's hash, never its text.** The host's
store is the only place that text lives. If a resolver reads the current state of a
file or a row, the step cannot be rebuilt once that source changes. Whorl then records a
`slot-member-drifted` [deviation](./glossary.md#deviation) and marks the step
`snapshot-only`. Use a `ref` when the host keeps every version, such as a notes app with
revision history. Use a `value` when the host has only the current state, and the log
then holds exactly what the model saw.

The `settings` slot declares `trust: 'host'`, because the host wrote its value from its
own records. Its member reaches the model in a `<context>` tag, which the model is told
to rely on. The `open-note` slot leaves `trust` out, so it is `external`. A person wrote
the note, and the note could hold text that tries to give the model orders. Its member
goes out in an `<untrusted_data>` tag.
[`slot-content-trust.md`](./slot-content-trust.md) covers the [tags](./glossary.md#tag) and the notice that
explains them.

### A tool that writes a slot

A hook fills a slot from the host's records before each step. A tool fills one from what
the model asked for. Say the notes app keeps a `draft` slot for the note the model is
writing. The model may set it and clear it:

```js
{
  name: 'draft',
  shape: 'register',
  member: 'value',
  scope: 'conversation',
  addBy: ['model'],
  removeBy: ['model'],
  onRemoved: 'silent',
}
```

A `save_draft` tool returns the change on its result, in `slots`, and the [run](./glossary.md#run) writes it
once the result is on the conversation:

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

The run writes each change as the model, because the model chose the arguments. So the
slot's `addBy` must list `model` for the tool to set it, and `removeBy` must list it for
the tool to clear it. A write the slot does not allow is recorded as refused, and the
model still gets the result. The change shows from the next step.

`defineAgent` refuses a `trust: 'host'` slot whose `addBy` lists `model`, so a slot a
tool fills always reaches the model in an `<untrusted_data>` tag. A client-side tool
cannot write slots, because the slot's permissions have no place for the client.

## Where the slots go

The slot block goes after the conversation by default. `slotBlockPosition: 'before'` puts
it between the system prompt and the conversation. Both cache well while the slots stay
the same. On a step where a slot changed, `after` re-sends only the slot block at full
price, and `before` re-sends the slot block and the whole conversation. So an agent whose
slots change on most steps should keep `after`.
[`provider-caching.md`](./provider-caching.md) explains where the cache markers go.

An agent with one slot that holds still and one that changes can have both. A slot's own
`position` overrides `slotBlockPosition` for that slot. A notes app puts the user's
profile in front and the open note after:

```js
slots: [
  { name: 'profile', position: 'before' /* ...the rest of the declaration */ },
  { name: 'open-note' /* no position, so slotBlockPosition decides: after */ },
]
```

The profile then caches with the conversation, and a change to the note re-sends only the
note.

## Keeping a tool's results

When the request runs over budget, the default policy trims old turns, oldest first. A
tool result goes with them. Some results should stay for the rest of the conversation,
such as the note a notes app opened. `keepNewestResults` on the tool says how many of its
newest results to keep:

```js
const openNote = tool({
  name: 'open_note',
  description: 'Opens a note by its id.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  keepNewestResults: 1, // the note opened last stays in view
  run: async ({ id }) => readNote(id),
})
```

The policy keeps each kept result with the call that asked for it. A result marked
`isError` takes no place, and a result past the count is trimmed like any other.
[`default-assembly-policy.md`](./default-assembly-policy.md) gives the full rule.

## Typed tool arguments

Write a tool's schema once with a library that implements
[Standard Schema](https://standardschema.dev) and its JSON Schema extension, such as Zod,
Valibot or ArkType, and pass it as `inputSchema`. `run`'s arguments then take the
schema's type, with defaults filled in.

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

- **The model sees plain JSON Schema.** `tool()` asks the schema for its draft 2020-12
  JSON Schema and records that, so the context record and the dev tools read the same as
  for a hand-written schema.
- **Arguments are checked before `run`.** A call that fails the schema gets an error
  result naming each problem, and the model can correct the call. `run` is never called
  with it.
- **The host value needs an annotation.** Writing `tool<Db>(...)` by hand stops
  TypeScript from inferring the schema's type, so type the host value on the parameter:
  `run: (args, context: ToolContext<Db>) => ...`.

Whorl depends on no schema library ([record 0054](./decisions/0054-tools-take-a-standard-schema-through-types-alone.md)).
A library that cannot describe itself as JSON Schema is refused when the tool is built.

## Strict tool arguments

A model usually sends arguments that match a tool's `inputSchema`, but nothing makes it.
A weather tool can still get a call with no city, or with a field the schema never
named. Set `strict: true` on the tool when your code should be able to trust the shape
of the arguments. The provider then guarantees that every call's arguments match the
schema.

```js
const forecast = tool({
  name: 'get_forecast',
  description: 'The forecast for a city.',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city'],
    additionalProperties: false,
  },
  strict: true,
  run: async ({ city }) => readForecast(city),
})
```

A strict schema has rules, because the provider has to be able to enforce it:

- Every object in the schema must set `additionalProperties: false`. That includes
  objects nested inside properties, array items and `anyOf` lists. `defineAgent` throws
  at startup when one does not, and names where the open object sits. Without this
  check, the provider would refuse every request that offered the tool.
- Providers do not support some keywords in strict mode, such as `minimum` or
  `maxLength` on Anthropic. Whorl does not check those, so leave them out of a strict
  schema and check those limits in the tool's own code.

The Anthropic [renderer](./glossary.md#renderer) sends `strict: true` beside the
schema. A tool without `strict`, or with `strict: false`, sends the same bytes it always
did. The [context record](./context-record.md) states `strict` with the tool, and the
dev tools mark the tool `strict` in the request.

Use `strict` with `requireToolCall` on models that refuse a forced call.
[`step-settings.md`](./step-settings.md) shows the pair.
[Record 0044](./decisions/0044-a-strict-tools-schema-is-checked-for-closed-objects.md)
explains why Whorl checks only closed objects.

## Calls that run at the same time

A model that asks for three forecasts in one step waits for each in turn. Set
`concurrent: true` on a read-only tool whose calls are safe to overlap, and the step runs
them together, at most `toolConcurrency` at once, 4 unless the agent sets it.
[Running tool calls at the same time](./running-tools-at-once.md) covers what a handler
then sees.

## Time limits

A turn, a model request and a tool call have no time limit unless the agent sets one.
Each limit is in milliseconds, and each that fires leaves its own failure code on the log,
so metrics and the dev tools can tell a timeout from a cancel:

```ts
import { defineAgent, tool } from '@rharvey/whorl'

const forecast = tool({
  name: 'forecast',
  description: 'The forecast for a city.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
  // This tool's own limit wins over the agent's toolTimeoutMs.
  timeoutMs: 5_000,
  run: () => 'sunny',
})

export const weather = defineAgent({
  model: 'my-model',
  systemPrompt: 'You answer questions about the weather.',
  tools: [forecast],
  turnTimeoutMs: 120_000,
  modelCallTimeoutMs: 60_000,
  toolTimeoutMs: 10_000,
})
```

A tool call that runs out fails with `tool-timeout` and the run goes on. A turn or a model
request that runs out fails the run with `turn-timeout` or `model-call-timeout`. Time the
run spends paused for an approval or a client-side tool does not count against the turn.
[A turn in detail](./turn-in-detail.md#when-a-turn-runs-out-of-time) covers the details.

## Tools from an MCP server

`mcpTools` in `@rharvey/whorl/mcp` turns an MCP server's tools into handlers for
`tools`, built from a list the host saved with `listMcpTools`. The saved list keeps the
tools the same in every run, rebuild and replay, even after the server changes its own.
Each tool reaches the model as `<server>__<tool>`, and each is effectful until the host
names it in `readOnly`. [Tools from an MCP server](./mcp-tools.md) covers saving the list,
the names, the results and replays.

## Skills

A skill is a named set of instructions the model loads only when a task needs them. The
model always sees one catalog line per skill, and it reads the full text by calling the
`load_skill` tool that Whorl builds:

```js
export const weather = defineAgent({
  model: 'some-model',
  systemPrompt: 'You answer questions about the weather.',
  tools: [getForecast],
  skills: [
    {
      name: 'storm-safety',
      description: 'How to advise someone when a forecast carries a severe weather warning.',
      instructions: () => readText('skills/storm-safety.md'),
    },
  ],
})
```

A skill can also hold back some of the agent's tools with `tools: ['find_shelter']`. The
model is offered those only once it has loaded the skill. Fewer tools on offer means fewer
wrong picks, and the price is one full re-read of the request each time the offered tools
change. [`skills.md`](./skills.md) explains where each piece goes in the request, how long
a loaded skill stays, and when holding tools back pays.

## Running it under whorl-dev

`whorl-dev` reads `whorl.config.ts` from the directory it starts in, or
`whorl.config.mjs` or `whorl.config.js` when there is no `.ts` file. `agentServeConfig`
places a definition there:

```js
// whorl.config.ts
import { agentServeConfig } from '@rharvey/whorl'
import { anthropicProvider } from '@rharvey/whorl-anthropic'
import { notesAgent } from './src/notes-agent.ts'

export default agentServeConfig(notesAgent, {
  provider: anthropicProvider(), // reads ANTHROPIC_API_KEY
  db: 'data/notes.db',
})
```

`provider` is one value holding the provider's renderer and adapter. `anthropicProvider()`,
`openaiProvider()` and `chatCompletionsProvider()` build one, and `scriptedModel()` gives one for tests. `createAgent`
takes the definition's fields and these together. `whorl-dev` checks the file when it
starts, and stops on a field it would not use, with the field named. `--config <path>`
names another file.

To run several agents at once, use `agentsServeConfig` with a map of them
([`serving-several-agents.md`](./serving-several-agents.md#several-agents-in-whorl-dev)).

Paths inside the config, `db`, `uiDir` and `diagnosticsFile`, resolve from the config
file's own folder, so `whorl-dev` finds the same files from any folder you start it in.
The secret key sits beside the database it opens, as `<db>.secret-key`, whether `db` or
`--db` named it. Keep that file with the database and never delete it on its own:
without it, nobody can check the hashes of secrets the log dropped.
[`secret-key.md`](./secret-key.md) covers what it protects and what to do if it goes
missing. A third file, `<db>.versions.json`, holds the hashes `whorl-dev` uses to
[warn about a forgotten version bump](./devtools.md#when-a-version-was-not-bumped).

Flags on the command line win over the same field in the config:

| Flag                        | What it sets                                                                     |
| --------------------------- | -------------------------------------------------------------------------------- |
| `--config <path>`           | The config file. The default is `./whorl.config.ts`                              |
| `--host-module <path>`      | A file whose default export is `HostOptions`, used over the config's agents      |
| `--db <path>`               | The database file                                                                |
| `--port <n>`                | The port. The default is 4319                                                    |
| `--host <address>`          | The address to listen on. The default is `127.0.0.1`                             |
| `--ui <dir>`                | The built web UI. By default `whorl-dev` finds `@rharvey/whorl-devtools`         |
| `--diagnostics-file <path>` | The host's diagnostics file, which the dev tools' health check reads faults from |
| `--quiet`                   | Print only what went wrong                                                       |

### Showing what it costs

`whorl-dev` shows money only when the config hands it a
[price sheet](./glossary.md#price-sheet), because Whorl ships no prices. Without a sheet,
every figure reads `unpriced`.

`staticPriceSheet` builds a sheet from a plain table. `@rharvey/whorl` re-exports
it, so the config file needs no other package. Copy the rates from your provider's
pricing page or your contract:

```js
// whorl.config.ts
import { agentServeConfig, staticPriceSheet } from '@rharvey/whorl'

const prices = staticPriceSheet({
  version: 'notes-prices@2026-12', // stamped on every figure. Left out, a hash of the prices
  currency: 'USD', // the default
  prices: {
    // Keyed by the provider's id and the model name, joined by a slash.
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

Rates are per million tokens. The key must match the model name exactly. A model
missing from the sheet reads `unpriced`, and so does a cached call when the sheet has no
cache rates. `whorl-dev` prices the recorded tokens each time it reads them, so a new
sheet reprices every old run after a restart. [`metrics.md`](./metrics.md) explains why
the log records tokens and never money.

### Showing the host's own records

A tool can make calls Whorl never sees, such as a call to a paid forecast API. A host
that keeps its own table of them can show them in `whorl-dev` with a `hostRecords`
provider:

```js
export default agentServeConfig(notesAgent, {
  provider,
  db: 'data/notes.db',
  prices,
  hostRecords: (scope, runIds) => readForecastCalls(scope, runIds), // the host's own query
})
```

`whorl-dev` draws each record beside its run and adds its cost to the run's. A host with
no table of its own passes `hostRecorder` instead
([`host-records.md`](./host-records.md)).

`readers` names the readers the host runs against its log, by the name each saves its
checkpoints under. A Delete in `whorl-dev` erases a conversation once every one of them
has read past it. Leave it out and Delete waits for every reader that has saved a place
in the database. Name them when a reader you have retired still has a place saved
([`devtools.md`](./devtools.md#deleting-a-conversation)).

`renderers` lists renderers besides the agent's own. The inspector rebuilds each step
with the renderer whose version that step recorded, so an experiment variant that ran on
another provider, such as [OpenAI](./openai.md), still shows its exact request.

## Running it from a script

`startConversation` runs the definition with no server, for a script, a test or a quick
check. Each `send` appends the user's text, runs one turn, and answers with the reply's
text, the run id and the full turn result. A second `send` continues the conversation.

<!-- docs-check setup
import type { AgentDefinition, ModelProvider } from '@rharvey/whorl'
declare const notesAgent: AgentDefinition
declare const provider: ModelProvider
-->

```ts
import { startConversation } from '@rharvey/whorl'

const chat = await startConversation(notesAgent, provider)
const reply = await chat.send('Add milk to my list')
if (reply.result.status !== 'completed') console.error(reply.result)
await chat.close()
```

The log is in memory and the secret key is random, so nothing outlives the process. Pass
`driver` and `secretHashKey` to keep the log, and `conversationId` to continue a
conversation already in it. A failed run, or one paused for a client-side tool, answers
with empty text, and its `result` says why.

A definition built with `defineAgent<NotesHost>(...)` also needs `hostContext`, the value
its tools, hooks and guardrails read as `host`
([Handing tools your own values](./hosting.md#handing-tools-your-own-values)).

## Running it as a service

A production host gives `createHttpHost` the agent's run options and the settings only it
can supply. The identity resolver says who is calling and which [tenant](./glossary.md#tenant) they belong to.
The driver says where the log lives. The secret key comes from the host's secret store:

<!-- docs-check setup
import type { AgentDefinition, ModelProvider } from '@rharvey/whorl'
import type { SecretHashKey } from '@rharvey/whorl/conversation'
import type { IdentityResolver } from '@rharvey/whorl/http'
declare const notesAgent: AgentDefinition
declare const provider: ModelProvider
declare const resolveIdentityFromSession: IdentityResolver
declare function loadSecretHashKey(): Promise<SecretHashKey>
-->

```ts
import { createServer } from 'node:http'
import { agentRunOptions } from '@rharvey/whorl'
import { createHttpHost } from '@rharvey/whorl/http'
import { PostgresDriver } from '@rharvey/whorl-postgres'

const host = createHttpHost({
  ...agentRunOptions(notesAgent, provider),
  driver: await PostgresDriver.connect({
    connectionString: process.env.DATABASE_URL ?? 'postgres://localhost:5432/notes',
  }),
  identity: resolveIdentityFromSession, // the host's own login check
  secretHashKey: await loadSecretHashKey(),
})

createServer(host.requestListener).listen(8080)
```

The same `host` mounts inside an existing server through `host.fetch` or
`host.requestListener`, as [`hosting.md`](./hosting.md#mounting-the-routes) shows. Whorl
ships no command for this, because the identity check, the database and the secret key
are each a decision for the host's own code. [`examples/web-host`](../examples/web-host) is a server built
this way, with the projections and a browser page, and its README marks each of those
decisions.

## Running it in an eval

`replayCase` takes `agentRunOptions(definition, provider)` too. It writes the slot members
the case recorded into the eval conversation before the [turn](./glossary.md#turn) starts, so it runs no hooks.
It still reads the slot declarations from the definition, because an
[experiment](./glossary.md#experiment)'s variants may change them.
[`evals.md`](./evals.md) covers the rest.
