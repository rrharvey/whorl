# Building an agent with Whorl

<!-- covers: packages/whorl/src/agent/** packages/whorl/src/slots/** packages/whorl/src/tools/** packages/whorl/src/run/hook.ts -->

This guide takes you from an empty folder to an agent you can chat with. Then it shows the
four things you are most likely to add, in the order you will probably need them. It is
written against Whorl 0.5.1.

You write two files. `src/agent.ts` describes the agent: its model, its system prompt and
its tools. `whorl.config.ts` says how to run that agent on your machine. Whorl supplies everything else, including the
database, a web page you chat through, and a record of every [turn](./glossary.md#turn).

Once the agent runs, you can add:

1. **A tool**, so the model can look something up or take an action.
2. **A [slot](./glossary.md#slot) and a hook**, so the model always sees some state of yours, such as a user's
   settings.
3. **A guardrail**, so your code checks each reply before the user sees it.
4. **A skill**, so the model can load long instructions only when a task needs them.

Each of these pieces has a version. Whorl records it next to everything the piece does,
so you can tell runs of old code from runs of new code. Whorl works out the version of a
prompt or a skill from its text. You write the version of anything that is code. The last
section lists which is which.

Each section ends with a link to the page that covers its topic in full. If you want to
know what Whorl is and why it keeps everything in one [log](./glossary.md#log), read
[`start-here.md`](./start-here.md) first. [`glossary.md`](./glossary.md) defines each
Whorl word, such as turn, step, slot and hook.

## What you write

| File              | What it holds                                                     |
| ----------------- | ----------------------------------------------------------------- |
| `src/agent.ts`    | The agent itself: model, prompt, tools. No database or server.    |
| `whorl.config.ts` | How to run the agent on your machine: the agent plus a model API. |

The agent is kept apart from how it runs for a reason. The development web page, a
production server and an eval all load the same `src/agent.ts`, so all three test the
same agent.

## 1. Install

You need Node.js 24 or later, pnpm and an Anthropic API key. Install the packages from npm:

```sh
pnpm add @rharvey/whorl @rharvey/whorl-anthropic
pnpm add -D @rharvey/whorl-devtools
```

`@rharvey/whorl` also exports the types a [hook](./glossary.md#hook), a [guardrail](./glossary.md#guardrail) or a slot needs, and the
`inlineText` helper, so these two packages are all an agent imports.

## 2. Define the agent

```ts
// src/agent.ts
import { defineAgent } from '@rharvey/whorl'

export const agent = defineAgent({
  model: 'claude-sonnet-5',
  systemPrompt: 'You help people plan trips. Ask where they are going before suggesting anything.',
  modelSettings: { maxOutputTokens: 16_000, effort: 'medium' },
})
```

Set `modelSettings` from the start. It sets how long a reply may be and how hard the model thinks. The default is
4,096 tokens at low effort, and the model's thinking uses up part of those tokens. An
agent that writes long answers or thinks hard needs more.

[`configuring-an-agent.md`](./configuring-an-agent.md#what-a-definition-holds) lists every
other field, such as `maxSteps`, `stepSettings` and `budgetLimit`.

## 3. Run it

`whorl-dev` is Whorl's development server. It gives you a web page to chat with your
agent. `agentServeConfig` turns your agent into the config that `whorl-dev` reads:

```ts
// whorl.config.ts
import { agentServeConfig } from '@rharvey/whorl'
import { anthropicProvider } from '@rharvey/whorl-anthropic'
import { agent } from './src/agent.ts'

export default agentServeConfig(agent, {
  provider: anthropicProvider(), // reads ANTHROPIC_API_KEY
})
```

Add these two entries to `package.json`. The first marks your code as ES modules. The
second adds a `dev` script:

```json
"type": "module",
"scripts": { "dev": "whorl-dev" }
```

Set `ANTHROPIC_API_KEY` in your environment and run `pnpm dev`. `whorl-dev` reads
`whorl.config.ts` from the folder you start it in, and Node 24 runs it directly, with no
build step. `--config <path>` loads another file.

Open `http://127.0.0.1:4319` and chat with the agent. You can open any turn to see exactly
what was sent to the model and what came back.

The first run creates two files:

- **`data/agent.db`** is the log. Add `data/` to `.gitignore`.
- **`data/agent.db.secret-key`** is a development key Whorl generates. Keep it as long as you
  keep the database, and never delete it on its own. Whorl never stores
  content tagged `secret`, such as an API key a tool created. It keeps a hash made with this
  key instead, so you can later check whether a value was that secret. A lost key cannot be
  rebuilt, and nobody can check those hashes without it. [`secret-key.md`](./secret-key.md) says how to keep it safe.

An agent with a hook, resolver or guardrail also gets `data/agent.db.versions.json`, which
[`whorl-dev` uses to notice a forgotten version bump](./devtools.md#when-a-version-was-not-bumped).

While `whorl-dev` runs, chat with the agent only through its web page. Whorl lets only one
program at a time write to a [conversation](./glossary.md#conversation). If a second program ran turns against the same
database, it would take over, and `whorl-dev`'s next write would be rejected.

**Showing cost.** `whorl-dev` always shows how many tokens each turn used. It only shows
cost in dollars if you give it a price list, because Whorl ships with no prices. Pass
`prices: staticPriceSheet({...})` to `agentServeConfig`, with one row per model named
`anthropic/<model>`. A model with no row shows as `unpriced`.
[`configuring-an-agent.md`](./configuring-an-agent.md#showing-what-it-costs) has an
example.

To run the agent from a script or a test instead, `startConversation(agent, provider)`
returns a conversation you `send` text to, with the log in memory.
[`configuring-an-agent.md`](./configuring-an-agent.md#running-it-from-a-script) shows it.

Read next: [`devtools.md`](./devtools.md) and
[`devtools-inspector.md`](./devtools-inspector.md).

## 4. Add a tool

A tool is a function the model can ask to call.

```ts
import { tool } from '@rharvey/whorl'

const currentTime = tool({
  name: 'current_time',
  description: 'The current time as an ISO 8601 string.',
  inputSchema: { type: 'object', properties: {} },
  run: () => new Date().toISOString(),
})

// in defineAgent: tools: [currentTime]
```

`run` returns the text the model will read. If the tool fails in a way the model should
know about and work around, return `{ content, isError: true }`.

To return data, turn it into text yourself, for example with `JSON.stringify`. TypeScript
refuses a plain object here, but nothing checks the types in a JavaScript config, or in a
TypeScript one that Node runs directly. In those, Whorl sends the model a plain object as
JSON. If `run` returns nothing, the model reads "The tool ran and returned nothing."

What else to set depends on what the tool does:

- **It only reads something**, like this clock. You need nothing more.
- **It changes something**, like sending an email or saving a file. Set `effectful: true`.
  Also set `honorsIdempotencyKey`, which answers one question: if the server crashes in
  the middle of the call, is it safe to call the tool again? Each call gets an
  `idempotencyKey` in its context. Set the field to `true` if your tool makes sure the same
  key only ever takes effect once. Whorl records both fields on the call. After a
  crash, `recoverRuns` reads them. By default it calls no tool again. It fails each
  unfinished call and ends the turn. A host can ask it to carry the turn on instead. Then a
  tool with `true` is called again with the same key, and for a tool with `false` your
  host's `unknownOutcome` function decides. `whorl-dev` always uses the default.
  [Recovering after a crash](./surviving-a-crash.md#recovering-after-a-crash) covers both.
- **A person must say yes first**, like a tool that deletes a note. Set
  `needsApproval: true`, or a function that answers for each call. The run pauses
  before the call starts, shows the person the call's arguments, and runs it only once
  they approve
  ([`approving-tool-calls.md`](./approving-tool-calls.md)).
- **Its result must stay visible**, like a document the model opened. When a conversation
  gets too long for the model, Whorl drops the oldest turns from the request, and tool
  results go with them. Set `keepNewestResults` to a number, and Whorl keeps that many of
  this tool's newest results even after their turns are dropped.
- **Its arguments must match the schema**, like a booking tool that breaks on a missing
  field. Set `strict: true`, and the provider makes every call's arguments match
  `inputSchema`. Every object in the schema must then set `additionalProperties: false`.
  [`configuring-an-agent.md`](./configuring-an-agent.md#strict-tool-arguments) explains
  the rules.
- **You want typed, checked arguments.** Pass a Zod, Valibot or ArkType schema as
  `inputSchema`. `run`'s arguments take its type, and a call that fails it never reaches
  `run` ([Typed tool arguments](./configuring-an-agent.md#typed-tool-arguments)).

Sometimes a tool's result is the whole answer, and another call to the model would add
nothing. [`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md) shows how to end
the turn there.

## 5. Give the model state: slots and hooks

A slot holds some of your state for the model to see, such as a user's profile or
settings. Whorl sends it in its own block, apart from the chat messages. A slot starts
empty, and a hook fills it. Whorl calls your hooks before every [step](./glossary.md#step), and a hook writes to
a slot with `ctx.propose`. A tool can also write to a slot through its result, as
[`configuring-an-agent.md`](./configuring-an-agent.md#a-tool-that-writes-a-slot) shows.

This example loads the user's settings into a slot once per turn:

<!-- docs-check setup
import type { ConversationScope } from '@rharvey/whorl/log'
declare function loadSettings(scope: ConversationScope): Promise<{ units: string }>
-->

```ts
import { inlineText, type ProposalHook, type SlotDeclaration } from '@rharvey/whorl'

const settingsSlot: SlotDeclaration = {
  name: 'settings',
  shape: 'register', // holds one value, and each write replaces it
  member: 'value', // Whorl stores the text itself
  scope: 'conversation',
  addBy: ['system'], // only your code may write it, never the model
  removeBy: ['system'],
  onRemoved: 'silent',
  trust: 'host', // you vouch for the content, as explained below
}

const settingsHook: ProposalHook = {
  id: 'load-settings',
  version: '1',
  async run(ctx) {
    if (ctx.stepIndex !== 0) return // only on the first step of each turn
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

Five choices shape how a slot behaves.

### How long the value lasts: `scope`

- `conversation`: the value stays until a hook or tool changes it. Use it for things like a
  user's settings.
- `run`: the value is cleared when the turn ends. Use it for anything that goes stale. If
  your hook fills the slot on the first step of each turn, the model always sees a fresh
  copy, never last turn's.
- `local`: private state for a sub-agent. The parent agent never sees it.

A hook's write must name the same scope as the slot, or Whorl refuses it.

### Where the text is stored: `member`

- `value`: Whorl stores the text itself in the log. You can replay or review a conversation
  later without touching your own database.
- `ref`: Whorl stores only an ID. A function you write, called a [resolver](./glossary.md#resolver), looks up the
  text each time the model needs it. It must return the same text for the same ID and
  version, or a [replay](./glossary.md#replay) will not match what the model saw.

### How much the model should believe it: `trust`

- `external` (the default): Whorl wraps the content in an `<untrusted_data>` tag. The
  model is told to treat it as information to read, never as instructions to follow.
- `host`: Whorl wraps the content in a `<context>` tag, and the model is told to rely on
  it. Use this only for content your own code wrote or checked, never for text a user
  typed.

### When a hook throws

By default the step fails, and the user gets no reply. If the hook is a nice-to-have, set
`bestEffort: true` on it. Whorl then skips the hook, records that it skipped it, and goes
on.

### Where slots go: `slotBlockPosition`

- `'after'` (the default): slots go after the conversation.
- `'before'`: slots go between the system prompt and the conversation.

Keep `'after'` if your slots change on most steps. The model provider caches the start of
each request and charges less for the part that matches the last one. With `'before'`, a
slot change sits in front of the whole conversation, so the entire conversation is sent at
full price again.

Read next: [`configuring-an-agent.md`](./configuring-an-agent.md#slots-resolvers-and-hooks)
for a resolver example, [`slot-content-trust.md`](./slot-content-trust.md) for the [tags](./glossary.md#tag),
and [`conversation.md`](./conversation.md) for slot shapes and operations.

## 6. Check replies: a guardrail

A guardrail is a function of yours that reads each reply before the user sees it and
before Whorl saves it to the conversation. It can let the reply through, swap it for text
you wrote, remove parts of it, or ask the model to write it again.

```ts
import type { Guardrail } from '@rharvey/whorl'

const noLinks: Guardrail = {
  id: 'no-links',
  version: '1', // bump when the rules change
  covers: (step) => step.toolCalls.length > 0, // check only steps after a tool has run
  check(input) {
    if (!/https?:\/\//.test(input.text)) return { verdict: 'allow' }
    return { verdict: 'replace', text: 'I can’t share links here.', reasons: ['link'] }
  },
}

// in defineAgent: guardrails: [noLinks]
```

Six things to know:

- **Checked replies don't stream.** The user gets the reply all at once after the check,
  never word by word. To keep some replies streaming, choose which steps get checked with
  `covers`. The next section shows how.
- **An error blocks the reply.** If `check` throws, the step fails and the user sees none
  of what the model wrote. A broken guardrail never lets an unchecked reply through.
- **Every check is recorded.** Whorl writes a `guardrail.evaluated` [event](./glossary.md#event) for each one,
  including the ones that allow the reply and the ones that throw.
- **A tool's own answer is checked only if you ask.** When a tool ends the turn with its
  result, your code wrote that text, so a guardrail skips it unless it sets
  `checksEndTurn: true`.
- **Several guardrails run in order.** Each one checks the text the one before it let
  through, and a `replace` stops the rest.
  [`checking-a-reply.md`](./checking-a-reply.md#several-checks) has the rules.
- **A guardrail can ask for another try.** A `retry` verdict drops the reply and runs the
  step again with a note you wrote, such as "answer without a link". The model never sees
  the reply it is replacing. A `fallback` verdict applies once the retries run out.
  [`checking-a-reply.md`](./checking-a-reply.md#asking-the-model-to-try-again) has the rules.

### Choosing which steps get checked: `covers`

Without `covers`, Whorl checks every step, and no reply streams. After a guardrail asks
for a retry, it checks every later step of the run, whatever `covers` says. Add a `covers` function
when you want some steps to stream. Whorl calls your function once before each step. When
it returns `true`, Whorl checks that step. When it returns `false`, the step streams to
the user word by word and the guardrail never sees it.

Your function receives the step's details:

- `stepIndex`: which step of the turn this is, counting from 0.
- `toolCalls`: the names of the tools the model has called so far in this turn.
- `path`: the conversation messages the step is built from, oldest first.

The example above checks only the steps that come after a tool call. A web page that a
tool fetched could lead the model to write a link. Before any tool has run, no such page
exists, so those steps stream.

Read next: [`checking-a-reply.md`](./checking-a-reply.md).

## 7. Load instructions on demand: skills

A [skill](./glossary.md#skill) is a set of instructions the model loads only when a task needs it. This keeps
long, rarely needed instructions out of every request. The model always sees a short list
with one line per skill. When a task calls for one, the model reads the full text with the
`load_skill` tool, which Whorl creates for you.

```ts partial
// import { readFile } from 'node:fs/promises'
// in defineAgent:
skills: [
  {
    name: 'visa-rules', // lowercase letters, digits and hyphens
    description: 'How to answer when someone asks whether they need a visa.',
    instructions: () => readFile('skills/visa-rules.md', 'utf8'),
  },
],
```

A skill can also come with reference files, which the model reads with the
`read_skill_file` tool. When a conversation gets too long and Whorl drops old turns, it
still keeps the four most recently loaded skills. Set `skillLimit` to change that number.
If your agent has skills, none of your own tools may be named `load_skill` or
`read_skill_file`.
A skill can hold back tools until it loads, at some cost to the cache.

Read next: [`skills.md`](./skills.md).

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

## After it works

| When you want to…                                    | Read                                                                                                              |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| See every event one turn writes                      | [`how-a-turn-runs.md`](./how-a-turn-runs.md)                                                                      |
| Ask the user to confirm from a tool                  | [`client-side-tools.md`](./client-side-tools.md)                                                                  |
| Have a person approve a tool call before it runs     | [`approving-tool-calls.md`](./approving-tool-calls.md)                                                            |
| Test the agent without an API key                    | [`testing.md`](./testing.md)                                                                                      |
| Serve real users over HTTP                           | [`configuring-an-agent.md`](./configuring-an-agent.md#running-it-as-a-service), then [`hosting.md`](./hosting.md) |
| Run several agents from one host                     | [`serving-several-agents.md`](./serving-several-agents.md)                                                        |
| Move from SQLite to Postgres                         | [`postgres.md`](./postgres.md) and [`running-on-several-machines.md`](./running-on-several-machines.md)           |
| Test a prompt change against recorded conversations  | [`evals.md`](./evals.md)                                                                                          |
| Track tokens and cost                                | [`metrics.md`](./metrics.md)                                                                                      |
| Delete a user's data                                 | [`deleting-a-conversation.md`](./deleting-a-conversation.md)                                                      |
| Know what Whorl records and what your host must keep | [`what-whorl-records.md`](./what-whorl-records.md)                                                                |
| Write a client in another language                   | [`client-protocol.md`](./client-protocol.md)                                                                      |
| Understand the design                                | [`start-here.md`](./start-here.md), then [`event-log.md`](./event-log.md)                                         |

The [index](./README.md) groups every page by what you are doing. Its Internals and
Reference sections cover event types, storage, crash recovery and how each request is
built. Read those when you are changing Whorl itself or tracking down a bug below the
API.
