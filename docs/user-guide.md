# Building an agent with Whorl

This is the user's guide: the shortest path from an empty folder to an agent you can
talk to, then the four things you add to it, in the order you usually need them. Each
section ends with the page that holds the full story. [`start-here.md`](./start-here.md)
says what Whorl is and why everything lives in one log. This page says how to use it.

It is written against Whorl 1.7.0.

## What you write

A Whorl project is three files of your own. Whorl supplies the rest: the database, the
web UI you chat through, and the record of every turn.

| File              | What it holds                                                                 |
| ----------------- | ----------------------------------------------------------------------------- |
| `src/agent.ts`    | The agent, described once with `defineAgent`. It names no database or server. |
| `whorl.config.ts` | Where the agent runs on your machine: the definition plus a model provider.   |
| `.npmrc`          | The line that sends `@rrharvey` packages to GitHub Packages.                  |

The definition is kept apart from where it runs so that the development UI, a production
server and an eval all run the same agent.

## 1. Install

You need Node.js 24 or later, pnpm, an Anthropic API key, and a GitHub token that can read
packages. The packages are private on GitHub Packages, so the project's `.npmrc` needs
one line:

```ini
@rrharvey:registry=https://npm.pkg.github.com
```

The token goes in your user-level `~/.npmrc`, not the project's:

```ini
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

Then install:

```sh
pnpm add @rrharvey/whorl-agent @rrharvey/whorl-anthropic
pnpm add -D @rrharvey/whorl-devtools @rrharvey/whorl-devtools-ui
```

When you write a hook or a guardrail, also add `@rrharvey/whorl-run` (their types, and
`inlineText`) and `@rrharvey/whorl-slots` (the slot declaration type). `whorl-agent`
already depends on both, but pnpm only lets your code import what your own
`package.json` lists. The README's
[installing section](../README.md#installing-from-github-packages) covers which token to
use, and CI.

## 2. Define the agent

```ts
// src/agent.ts
import { defineAgent } from '@rrharvey/whorl-agent'

export const agent = defineAgent({
  model: 'claude-sonnet-5',
  systemPrompt: 'You help people plan trips. Ask where they are going before suggesting anything.',
  systemPromptVersion: 'trips@1',
  sampling: { maxOutputTokens: 16_000, effort: 'medium' },
})
```

Two fields need attention from the start:

- **`systemPromptVersion`** is recorded on every turn, and it is how you tell old runs
  from new ones later. Bump it whenever the prompt text changes. It defaults to `agent@1`.
- **`sampling`** defaults to 1024 output tokens at low effort, and thinking shares those
  tokens. That is too little for most agents, so set it.

Every other field, such as `maxSteps`, `stepSettings` and `budgetLimit`, is listed in
[`configuring-an-agent.md`](./configuring-an-agent.md#what-a-definition-holds).

## 3. Run it

`agentServeConfig` places the definition in `whorl-dev`, the local development UI:

```ts
// whorl.config.ts
import { agentServeConfig } from '@rrharvey/whorl-agent'
import { anthropicAdapter, anthropicRenderer } from '@rrharvey/whorl-anthropic'
import { agent } from './src/agent.ts'

export default agentServeConfig(agent, {
  renderer: anthropicRenderer,
  adapter: anthropicAdapter(), // reads ANTHROPIC_API_KEY
})
```

Mark the package as ES modules and add a script to `package.json`:

```json
"type": "module",
"scripts": { "dev": "whorl-dev --config whorl.config.ts" }
```

Then run `pnpm dev` with `ANTHROPIC_API_KEY` set in the environment. Node 24 runs the
`.ts` config as it is, with no build step. Without `--config`, `whorl-dev` looks for
`devtools.local.mjs` in the folder it starts in.

Open `http://127.0.0.1:4319`. The web UI is your client: chat with the agent there, and
open any turn to see what was sent to the model and what came back.

What you get on disk:

- **`data/agent.db`** holds every event. Add `data/` to `.gitignore`.
- **`data/agent.db.secret-key`** is generated on the first run. Keep it. The keyed hashes
  in the log can only be checked with it.

While `whorl-dev` runs, talk to the agent only through its UI. It owns the one writer a
conversation gets, and a second process running turns against the same database would
take that writer over.

**Showing cost.** `whorl-dev` shows tokens for every run, but money only when you give it a
price sheet, because Whorl ships no prices. Pass `prices: staticPriceSheet({...})` to
`agentServeConfig`, with one row per model keyed `anthropic/<model>`. A model with no row
reads `unpriced`. [`configuring-an-agent.md`](./configuring-an-agent.md#showing-what-it-costs)
shows the table.

Read next: [`devtools-web-ui.md`](./devtools-web-ui.md) and
[`devtools-inspector.md`](./devtools-inspector.md).

## 4. Add a tool

```ts
import { tool } from '@rrharvey/whorl-agent'

const currentTime = tool({
  name: 'current_time',
  description: 'The current time as an ISO 8601 string.',
  inputSchema: { type: 'object', properties: {} },
  run: () => new Date().toISOString(),
})

// in defineAgent: tools: [currentTime]
```

`run` returns the text the model reads, or `{ content, isError: true }` for a failure the
model should see and work around.

- **A tool that only reads** needs nothing more.
- **A tool that changes something** sets `effectful: true` and `honorsIdempotencyKey`.
  That second field answers one question: after a crash, is it safe to run the tool again
  with the same arguments?
- **A result that must stay in view** after its turn, such as a document the model
  opened, sets `keepNewestResults` to a number. Whorl then keeps that many of the tool's
  newest results when old turns are trimmed. Without it, old results are trimmed with old
  turns when the request runs over budget.

If the tool's result is itself the answer, it can end the turn without another model
step. [`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md) shows how.

## 5. Give the model state: slots and hooks

A slot is named state the model sees in its own block beside the conversation, such as a
user's profile or settings. A slot starts empty. A hook fills it. Hooks run before every
step and write to slots with `ctx.propose`. A tool can also write a slot through its
result, as
[`configuring-an-agent.md`](./configuring-an-agent.md#a-tool-that-writes-a-slot) shows.

```ts
import { inlineText, type ProposalHook } from '@rrharvey/whorl-run'
import type { SlotDeclaration } from '@rrharvey/whorl-slots'

const settingsSlot: SlotDeclaration = {
  name: 'settings',
  shape: 'register', // one value, and the last write wins
  member: 'value', // the text itself goes on the log
  scope: 'conversation',
  addBy: ['system'], // only host code may write it
  removeBy: ['system'],
  onRemoved: 'silent',
  trust: 'host', // the host vouches for it, as the table below explains
}

const settingsHook: ProposalHook = {
  id: 'load-settings',
  version: '1',
  async run(ctx) {
    if (ctx.stepIndex !== 0) return // once per turn is enough
    const settings = await loadSettings(ctx.scope) // your own data access
    const result = await ctx.propose({
      op: 'state.set',
      slot: 'settings',
      scope: 'conversation',
      initiator: 'system',
      member: { kind: 'value', value: inlineText(`units: ${settings.units}`) },
    })
    if (!result.ok) throw new Error(`settings slot refused the write: ${result.reason}`)
  },
}

// in defineAgent: slots: [settingsSlot], hooks: [settingsHook]
```

The choices that matter:

| Choice        | Options                                                                                                                                                                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scope`       | `conversation` keeps a member until something changes it. `run` drops it when the turn ends, so a hook that writes on step 0 shows the source as it stood when each turn began. `local` is for sub-agents.                                      |
| `member`      | `value` puts the text on the log, so a replay or review needs nothing from your data. `ref` puts a pointer there, and a resolver turns it into text each time. A resolver must give the same text for the same ref and version.                 |
| `trust`       | `host` sends the content in a `<context>` tag the model is told to rely on. The default, `external`, sends it as `<untrusted_data>`. Use `host` only for content your own code wrote or checked.                                                |
| A hook throws | The step fails. Set `bestEffort: true` on the hook to skip it and record the skip instead.                                                                                                                                                      |
| Placement     | `slotBlockPosition: 'after'` (the default) puts slots after the conversation. `'before'` puts them ahead of it. Keep `after` if your slots change on most steps, because a change under `before` re-sends the whole conversation at full price. |

Read next: [`configuring-an-agent.md`](./configuring-an-agent.md#slots-resolvers-and-hooks)
for a resolver example, [`slot-content-trust.md`](./slot-content-trust.md) for the tags,
and [`conversation.md`](./conversation.md) for slot shapes and operations.

## 6. Check replies: a guardrail

A guardrail is host code that reads a step's text before the client sees it or the
conversation stores it. It allows the text, replaces it with text you wrote, or edits it.

```ts
import type { Guardrail } from '@rrharvey/whorl-run'

const noLinks: Guardrail = {
  id: 'no-links',
  version: '1', // bump when the rules change
  check(input) {
    if (!/https?:\/\//.test(input.text)) return { verdict: 'allow' }
    return { verdict: 'replace', text: 'I can’t share links here.', reasons: ['link'] }
  },
}

// in defineAgent: guardrail: noLinks
```

- A step the guardrail covers reaches the client whole, never word by word. Use `covers`
  to leave some steps streaming.
- A throw from `check` fails the step, and nothing the model wrote is sent. There is no
  fail-open.
- Every check is recorded as a `guardrail.evaluated` event, allows and errors included.
- A turn that a tool's result ends is not checked. Your own code wrote that text.

Read next: [`checking-a-reply.md`](./checking-a-reply.md).

## 7. Load instructions on demand: skills

A skill is a named set of instructions the model loads only when a task needs it. The
model always sees one catalog line per skill, and calls the `load_skill` tool that Whorl
builds to read the full text.

```ts
// import { readFile } from 'node:fs/promises'
// in defineAgent:
skills: [
  {
    name: 'visa-rules', // lowercase letters, digits and hyphens
    description: 'How to answer when someone asks whether they need a visa.',
    version: '1', // bump when the text changes
    instructions: () => readFile('skills/visa-rules.md', 'utf8'),
  },
],
```

A skill can also offer reference files, which the model reads with `read_skill_file`.
By default the four newest loaded skills stay in view when old turns are trimmed, and
`skillLimit` changes that. When the agent has skills, your own tools may not be named
`load_skill` or `read_skill_file`.

Read next: [`skills.md`](./skills.md).

## Versions to bump

Every piece of your code that shapes what the model sees or what the user gets carries a
version, and Whorl records it beside what the piece did. That is how you tell a run of the
old prompt from a run of the new one. Bump the version whenever the piece's behaviour
changes:

| Piece         | Field                 | Where the version shows up                         |
| ------------- | --------------------- | -------------------------------------------------- |
| System prompt | `systemPromptVersion` | Every turn                                         |
| Hook          | `version`             | The `context.assembled` record of each step it ran |
| Resolver      | `version`             | The `context.assembled` record of each step it ran |
| Guardrail     | `version`             | Every `guardrail.evaluated` event                  |
| Skill         | `version`             | The `<skill>` tag, each time the model loads it    |
| Price sheet   | `version`             | Every cost figure. Cost is computed, not logged.   |

## After it works

| When you want to…                                    | Read                                                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| See every event one turn writes                      | [`how-a-turn-runs.md`](./how-a-turn-runs.md)                                                                                 |
| Serve real users over HTTP                           | [`configuring-an-agent.md`](./configuring-an-agent.md#running-it-as-a-service), then [`hosting.md`](./hosting.md)            |
| Run several agents from one host                     | [`serving-several-agents.md`](./serving-several-agents.md)                                                                   |
| Move from SQLite to Postgres                         | [`postgres.md`](./postgres.md) and [`scaling.md`](./scaling.md)                                                              |
| Test a prompt change against recorded conversations  | [`eval-replay.md`](./eval-replay.md), [`eval-scoring.md`](./eval-scoring.md), [`eval-experiments.md`](./eval-experiments.md) |
| Track tokens and cost                                | [`metrics.md`](./metrics.md)                                                                                                 |
| Delete a user's data                                 | [`deleting-a-conversation.md`](./deleting-a-conversation.md)                                                                 |
| Know what Whorl records and what your host must keep | [`what-whorl-records.md`](./what-whorl-records.md)                                                                           |
| Write a client in another language                   | [`client-protocol.md`](./client-protocol.md)                                                                                 |
| Understand the design                                | [`start-here.md`](./start-here.md), then [`event-log.md`](./event-log.md)                                                    |

The [index](./README.md) groups every page by what you are doing. Its Internals and
Reference groups cover the event types, storage drivers, crash recovery and context
assembly. Read those when you are changing Whorl itself or debugging below the API.
