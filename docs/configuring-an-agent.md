# Configuring an agent

`defineAgent` in `@rrharvey/whorl-agent` is the one place an agent is described. A
definition holds the model, the system prompt and its version, sampling, per-step
settings, the [step](./glossary.md#step) ceiling, the budget, the tools, the [slots](./glossary.md#slot), the [resolvers](./glossary.md#resolver), the
pre-assembly [hooks](./glossary.md#hook), the [skills](./glossary.md#skill), and the [guardrail](./glossary.md#guardrail). Every [host](./glossary.md#host) reads the same definition, so the
development UI, a production server, and an eval suite all run the same agent.

A definition leaves out five things, because each one belongs to where the agent runs.
The model provider carries an API key, and an eval swaps it for a recording. The
database is the host's choice. The caller's identity only exists behind a real
server. The secret key that the keyed hashes need belongs beside the database. The price
sheet holds the host's rates.

Three hosts place a definition:

- `whorl-dev` is the local development UI. `createAgent` builds the config file it loads.
- `createHttpHost` in `@rrharvey/whorl-http` is the production server. It takes
  `agentRunOptions(definition, provider)` and the host's own driver, identity resolver
  and secret key.
- `replayCase` in `@rrharvey/whorl-eval` replays a recorded case against the definition.

All three take the agent's share in one shape, `AgentRunConfig` from `@rrharvey/whorl-run`.
A field means the same thing in every host, and no host drops one.

`defineAgent` checks the slots and the skills. A slot that names a missing resolver, two
slots with one name, or a misspelled field in a declaration each throw then, with the slot
named. So do two skills with one name, a skill name the Agent Skills format does not allow,
and a host tool named `load_skill` or `read_skill_file` on an agent with skills. `whorl-dev` checks its config file the same way when it starts.

## What a definition holds

| Field                 | What it is                                                                  |
| --------------------- | --------------------------------------------------------------------------- |
| `name`                | The agent's name. A host serving several agents binds conversations by it   |
| `model`               | The model every step calls, unless `stepSettings` picks another             |
| `systemPrompt`        | What the model is told about who it is                                      |
| `systemPromptVersion` | Bump it when the prompt text changes. Defaults to `agent@1`                 |
| `sampling`            | Output tokens and effort. Defaults to 1024 tokens at low effort             |
| `stepSettings`        | A function that picks the model, sampling and tool choice per step          |
| `maxSteps`            | How many steps one turn may take                                            |
| `budgetLimit`         | The context budget in estimator units. Defaults to 200,000                  |
| `tools`               | Tool handlers, usually built with `tool()`. See "Keeping a tool's results"  |
| `slots`               | Slot declarations: named state the model sees beside the transcript         |
| `slotBlockPosition`   | `after` (default) or `before` the transcript. See below                     |
| `dataNotice`          | Whether the system prompt ends with the notice on reading slot content      |
| `resolvers`           | Code that turns a slot member's reference into text                         |
| `hooks`               | Code that runs before every step and may write slot operations              |
| `guardrail`           | A check on each covered step's text before it is sent or stored             |
| `skills`              | Instructions the model loads when a task needs them. See "Skills"           |
| `skillLimit`          | How many skill loads stay in view when old turns are trimmed. Defaults to 4 |

Tools, resolvers and hooks are all host code, and all three may read the host's own data.
They sit in the definition together, so one definition is the whole agent. A host wires
slots and tools in the same place, and `whorl-dev` can run any agent from its definition
alone.

## Slots, resolvers and hooks

A slot is a named piece of state the model sees in its own block beside the transcript,
such as a user's settings or an open note. A slot starts empty. Something has to put
members in it, and that is usually a hook. A hook runs before every step and calls
`context.propose` with a slot operation. A member is either an inline `value`, shown as
written, or a `ref`, which a resolver turns into text each time the slot is shown.

A notes app shows both kinds. Its settings slot holds an inline value. Its open-note slot
holds a reference, which the `notes` resolver reads:

```js
import { defineAgent } from '@rrharvey/whorl-agent'
import { inlineText } from '@rrharvey/whorl-run'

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
hook serves every [conversation](./glossary.md#conversation). `addBy` lists who may write a slot. A hook writes as
`system`, and a tool writes as `model`. [`conversation.md`](./conversation.md) covers slot shapes and operations, and
[`context-assembly.md`](./context-assembly.md) covers hooks and resolvers.

**The [log](./glossary.md#log) keeps a reference's hash, never its text.** For a `ref` member, the step's
record holds the `ref`, the `versionId` and a hash of the text the resolver returned. The
host's store is the only place that text lives. A resolver that reads the current state of
a file or a row breaks the contract the first time that source changes. After that,
resolving the old version gives different text, and the step cannot be rebuilt.
Whorl notices only when it runs the resolver again and the hash does not match. It then
records a `slot-member-drifted` [deviation](./glossary.md#deviation) and marks the step `snapshot-only`.

So pick the member kind by where the content's history lives. Use a `ref` when the host
already keeps every version, such as a notes app with revision history, and the content is
too large to copy into every [run](./glossary.md#run). Use a `value` when the host has only the current state,
such as a settings file that is edited in place. A hook can read the source, render it,
and propose the text as a `value`, and the log then holds exactly what the model saw.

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

A `save_draft` tool returns the change on its result, in `slots`, and the run writes it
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

The run writes each change as the model, because the model chose the arguments that led
to it. So the slot's `addBy` must list `model` for the tool to set it, and `removeBy` must
list it for the tool to clear it. A write the slot does not allow is recorded as refused,
and the model still gets the result. So is a write to a slot the agent does not declare,
and a `ref` member whose resolver fails. The change shows from the next step. A tool that
also ends the [turn](./glossary.md#turn) still writes, and the next turn shows the change.

`defineAgent` refuses a `trust: 'host'` slot whose `addBy` lists `model`. So a slot a
tool fills always reaches the model in an `<untrusted_data>` tag. To show content the
host vouches for, the tool stores it and a hook writes it into a host slot.

A client-side tool cannot write slots. The client answers for the model, and the slot's
permissions have no place for that.

## Where the slots go

The slot block goes after the conversation by default. `slotBlockPosition: 'before'` puts
it between the system prompt and the conversation, where the model reads it ahead of the
messages. Both cache well while the slots stay the same from step to step, because the
provider reads everything up to the end of the conversation from its cache. They differ
on a step where a slot changed. With `after`, only the slot block is sent at full price.
With `before`, the slot block and the whole conversation are, and the conversation is
written to the cache again. So an agent whose slots change on most steps should keep
`after`. [`provider-caching.md`](./provider-caching.md) explains where the cache markers
go.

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
`isError` takes no place. A [compaction](./glossary.md#compaction) that summarizes the turns around a kept result
keeps the result right after the summary. A result past the count becomes an ordinary
turn again, so the kept text stays bounded.
[`default-assembly-policy.md`](./default-assembly-policy.md) gives the full rule.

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
      version: '3', // bump when the text changes
      instructions: () => readText('skills/storm-safety.md'),
    },
  ],
})
```

[`skills.md`](./skills.md) explains where each piece goes in the request and how long a
loaded skill stays.

## Running it under whorl-dev

`whorl-dev` reads `devtools.local.mjs` from the directory it starts in. `agentServeConfig`
places a definition there:

```js
// devtools.local.mjs
import { agentServeConfig } from '@rrharvey/whorl-agent'
import { anthropicAdapter, anthropicRenderer } from '@rrharvey/whorl-anthropic'
import { notesAgent } from './src/notes-agent.js'

export default agentServeConfig(notesAgent, {
  renderer: anthropicRenderer,
  adapter: anthropicAdapter({ apiKey: process.env.ANTHROPIC_API_KEY }),
  db: 'data/notes.db',
})
```

`createAgent` takes the definition's fields and these together, for a project with no
other host yet. `whorl-dev` checks the file when it starts. A field it would not use,
such as `slots` placed beside `hostOptions`, stops it with the field named. The command
was called `whorl-serve` before 1.0.0. The old name suggested it was how an agent gets
served, so we renamed it.

`devtools.local.mjs` is only the default name. `whorl-dev` loads it when it exists and
starts without a config when it does not. `--config <path>` names any other file, and a
missing file named that way stops `whorl-dev` with an error. Node 24 runs a `.ts` config
as it is, so `whorl-dev --config whorl.config.ts` needs no build step. `whorl-dev` reads the
config with a plain `import()`, so any file Node can import works.

The paths inside the config, `db`, `uiDir` and `diagnosticsFile`, resolve from the config
file's own folder, so a [path](./glossary.md#path) in the file means the same thing wherever
`whorl-dev` starts. The secret key file is the exception. `agentServeConfig` places it
beside `db` as seen from the folder `whorl-dev` starts in. So run `whorl-dev` from the
config's folder, or give `db` as an absolute path.

Flags on the command line win over the same field in the config:

| Flag                        | What it sets                                                             |
| --------------------------- | ------------------------------------------------------------------------ |
| `--config <path>`           | The config file. The default is `./devtools.local.mjs`                   |
| `--host-module <path>`      | A file whose default export is `HostOptions`, used over the config's own |
| `--db <path>`               | The database file                                                        |
| `--port <n>`                | The port. The default is 4319                                            |
| `--host <address>`          | The address to listen on. The default is `127.0.0.1`                     |
| `--ui <dir>`                | The built web UI. By default `whorl-dev` finds `whorl-devtools-ui`       |
| `--diagnostics-file <path>` | The host's diagnostics file, which `/health` reads faults from           |

`--host-module` suits a project whose host options live in their own file. A config file
can hold the same `hostOptions` beside everything else.

### Showing what it costs

`whorl-dev` shows tokens for every run. It shows money only when the config hands it a
[price sheet](./glossary.md#price-sheet), because whorl ships no prices. Provider prices change and contracts differ,
so a table inside whorl would be wrong for someone within a quarter. Without a sheet,
every figure reads `unpriced`.

`staticPriceSheet` builds a sheet from a plain table. `@rrharvey/whorl-agent` re-exports
it, so the config file needs no other package. Copy the rates from your provider's
pricing page or your contract:

```js
// devtools.local.mjs
import { agentServeConfig, staticPriceSheet } from '@rrharvey/whorl-agent'

const prices = staticPriceSheet({
  version: 'notes-prices@2026-12', // stamped on every figure priced with this sheet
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

export default agentServeConfig(notesAgent, { renderer, adapter, db: 'data/notes.db', prices })
```

`createAgent` takes `prices` the same way. Rates are per million tokens, which is how
providers publish them. The key must match the model name exactly. A model missing from
the sheet reads `unpriced`, and so does a model a `stepSettings` function switches to. A
call that read from the cache or wrote to it needs those two rates too. Without them, the
call reads `unpriced`. Pricing cached tokens at the input rate would give a number that
looks whole and is not.

`whorl-dev` prices the recorded token counts each time it reads them. So a new sheet
reprices every run, old ones included, the next time `whorl-dev` starts. To change a
price, edit the table, change `version`, and restart. [`metrics.md`](./metrics.md)
explains why the log records tokens and never money.

### Showing the host's own records

A tool or a reply check can make calls whorl never sees, such as a weather tool's call to
a paid forecast API. Whorl records only what the run itself observes, so those calls are
not in the log. A host that keeps its own table of them, keyed by run id and tool call
id, can show them in `whorl-dev` with a `hostRecords` provider:

```js
export default agentServeConfig(notesAgent, {
  renderer,
  adapter,
  db: 'data/notes.db',
  prices,
  hostRecords: (scope, runIds) => readForecastCalls(scope, runIds), // the host's own query
})
```

`whorl-dev` draws each record beside its run and adds its cost to the run's. The provider
only reads. [`devtools.md`](./devtools.md) describes the record's fields.

A host with no table of its own passes `hostRecorder`, a recorder from
`createHostRecorder` that its tools write to. `whorl-dev` keeps the recorder's rows in
the SQLite file ([`host-records.md`](./host-records.md)).

## Running it as a service

A production host gives `createHttpHost` the agent's run options and the settings only it
can supply. The identity resolver says who is calling and which [tenant](./glossary.md#tenant) they belong to.
The driver says where the log lives. The secret key comes from the host's secret store:

<!-- docs-check setup
import type { AgentDefinition, AgentProvider } from '@rrharvey/whorl-agent'
import type { SecretHashKey } from '@rrharvey/whorl-conversation'
import type { IdentityResolver } from '@rrharvey/whorl-http'
declare const notesAgent: AgentDefinition
declare const provider: AgentProvider
declare const resolveIdentityFromSession: IdentityResolver
declare function loadSecretHashKey(): Promise<SecretHashKey>
-->

```ts
import { createServer } from 'node:http'
import { agentRunOptions } from '@rrharvey/whorl-agent'
import { createHttpHost } from '@rrharvey/whorl-http'
import { PostgresDriver } from '@rrharvey/whorl-postgres'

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

That last line runs the agent as a service of its own. The same `host` mounts inside an
existing server through `host.fetch` or `host.requestListener`, as
[`hosting.md`](./hosting.md#mounting-the-routes) shows. Whorl ships no command for this.
A production server needs an identity check, a database and a secret key, and each one
is a decision for the host's code. A command could only take them as a config file full
of code, which is the server above written less plainly.

## Running it in an eval

`replayCase` takes `agentRunOptions(definition, provider)` too. It writes the slot members
the case recorded into the eval conversation before the turn starts, so it runs no hooks.
It still reads the slot declarations from the definition. A declaration is configuration,
and configuration is what an [experiment](./glossary.md#experiment)'s variants change.
[`evals.md`](./evals.md) covers the rest.

## Open issues

- The secret key file does not follow the database path ([#154](https://github.com/rrharvey/whorl/issues/154))
