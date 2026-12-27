# Serving several agents

<!-- covers: packages/whorl/src/conversation/agents.ts packages/whorl/src/http/host.ts packages/whorl/src/agent/definition.ts packages/whorl/src/agent/index.ts packages/devtools/src/agents.ts packages/devtools/src/send.ts -->

A [host](./glossary.md#host) can run more than one agent over one database, such as a `notes` agent beside a
`weather` agent under the same [tenant](./glossary.md#tenant). Each agent has a name, and the name goes in three
places. `run.started` records which agent ran,
so metrics and the dev tools can tell the [runs](./glossary.md#run) apart. A `conversation.agent.bound` [event](./glossary.md#event) at
seq 1 of a [conversation](./glossary.md#conversation) records which agent the conversation belongs to. And one
`createHttpHost` call serves every agent, picking the agent for each request from that
binding.

The binding is the rule that keeps two agents apart. The first message of a conversation
names its agent, and the host writes the binding in the same batch as that message. Every
later message runs the same agent. A message that names another agent gets
`409 {"error":"other-agent"}`, and nothing is written. The run loop checks the binding too,
so a host that calls `runTurn` itself cannot run one agent's turn over another agent's
messages.

A conversation with no binding is one that was started before bindings existed, or by a
host whose agent has no name. The host serves such a conversation as its default agent.
`listAgentConversations` lists a tenant's conversations by agent. It reads one record per
conversation, because the binding is always at seq 1.

Several agents belong in one host. Two hosts over one database would each keep their own
writer per conversation, and each new writer takes over from the last. The old writer's
next write is rejected.

## Naming an agent

`defineAgent` takes an optional `name`. `agentRunOptions` hands it on as `agent`, the field
`runTurn`, `resumeTurn` and `createHttpHost` read. A name is letters, digits, `.`, `_` and
`-`, starting with a letter or digit, at most 64 characters. `createHttpHost` checks every
name at startup, because each one is written into events that are never rewritten.

`runTurn` writes the name on `run.started` as `agent`. The field is optional, so a run whose
host named no agent looks the way every run looked before names existed, and the event
version stayed at 1.

## One host, several agents

`createHttpHost` takes either one agent inline or a map of them:

<!-- docs-check setup
import { agentRunOptions, type AgentDefinition, type ModelProvider } from '@rharvey/whorl'
import type { SecretHashKey } from '@rharvey/whorl/conversation'
import { createHttpHost, type IdentityResolver } from '@rharvey/whorl/http'
import type { StorageDriver } from '@rharvey/whorl/log'
declare const driver: StorageDriver
declare const identity: IdentityResolver
declare const secretHashKey: SecretHashKey
declare const weatherAgent: AgentDefinition
declare const notesAgent: AgentDefinition
declare const provider: ModelProvider
-->

```ts
const host = createHttpHost({
  driver,
  identity,
  secretHashKey,
  agents: {
    weather: agentRunOptions(weatherAgent, provider),
    notes: agentRunOptions(notesAgent, provider),
  },
  defaultAgent: 'weather',
})
```

Each entry carries what a [turn](./glossary.md#turn) of that agent runs with: [renderer](./glossary.md#renderer), [adapter](./glossary.md#adapter), model,
model settings, step settings, assembly, tools, [slots](./glossary.md#slot) and [hooks](./glossary.md#hook). The key names the agent. An
entry whose own `agent` field names something else is refused at startup, and so is a
`defaultAgent` that is not a key.

The inline form still works as it did. With `agent` set, the host binds each new
conversation to that name. With `agent` unset, the host binds nothing and serves only
conversations with no binding.

## Which agent a request runs

The host picks the agent at the moment the message lands, so a binding written by the
request just ahead is the one the next request sees.

| The conversation                    | The message names          | The host                           |
| ----------------------------------- | -------------------------- | ---------------------------------- |
| Bound to an agent it serves         | nothing, or that agent     | runs that agent                    |
| Bound to an agent it serves         | another agent              | answers 409 `other-agent`          |
| Bound to an agent it does not serve | anything                   | answers 409 `other-agent`          |
| Empty                               | an agent it serves         | binds it and runs it               |
| Empty                               | nothing                    | binds the default and runs it      |
| Empty                               | an agent it does not serve | answers 400                        |
| Holds messages and no binding       | nothing, or the default    | runs the default and binds nothing |
| Holds messages and no binding       | another agent              | answers 409 `other-agent`          |

The 409 body names the conversation's agent, or `null` for one with no binding. A tool
result resumes the run with the agent the conversation belongs to. The [branch](./glossary.md#branch) and path
routes refuse a conversation bound to an agent the host does not serve, with the same 409.
The deletion, stream and run routes run no agent code, so they serve any conversation of
the tenant.

A conversation that has messages and no binding stays unbound, because only seq 1 may
hold one. Its runs name the default agent on `run.started`.

## The binding on the log

`ConversationWriter.appendMessage` takes an optional `agent`. On a conversation with
nothing on its [stream](./glossary.md#stream), it writes `conversation.agent.bound` with `{ agent }` and the
message in one [flush](./glossary.md#flush), so a conversation is never seen with a message and no binding. On a
conversation bound to another agent it answers `{ ok: false, reason: 'other-agent', agent }`
and writes nothing. The fold takes the binding from seq 1 only, so an event anywhere else
cannot move a conversation from one agent to another.

`writer.agent` says which agent a conversation belongs to. `conversationAgent(driver,
scope)` answers the same from the [log](./glossary.md#log) without opening a [writer](./glossary.md#writer). Clients never see the
binding event. The client [projection](./glossary.md#projection) drops it, since the client already named the agent.

## Listing by agent

`listAgentConversations(driver, { tenantId, agent })` takes the driver's
`ConversationQuery` and narrows it. `unboundAs` counts conversations with no binding as
that agent's, so a host passes its default agent there. With `order: 'id'` it pages to the
end, and a page shorter than `limit` means there are no more. With the default
`order: 'activity'` it looks through the most recent `scanLimit` conversations, 1,000 by
default, because this listing cannot be paged by recency.

A history list in a browser uses `GET /conversations` instead. It pages by recency, names each
row's agent, and takes `?agent=` to show one agent's conversations. It leaves out a
conversation of an agent the host does not serve
([`access-control.md`](./access-control.md#the-history-list)).

The driver's index holds no agent. The Postgres and SQLite schemas have no migration path,
so a new column would mean dropping every store. Reading seq 1 needed no schema
change.

## Several agents in whorl-dev

`whorl-dev` runs the same map, so you can talk to every agent from one screen while you
build them. `agentsServeConfig` places it in the config file:

```js
// whorl.config.ts
import { agentRunOptions, agentsServeConfig } from '@rharvey/whorl'
import { anthropicProvider } from '@rharvey/whorl-anthropic'
import { notesAgent } from './src/notes-agent.ts'
import { weatherAgent } from './src/weather-agent.ts'

const provider = anthropicProvider()

export default agentsServeConfig({
  db: 'data/agents.db',
  agents: {
    notes: agentRunOptions(notesAgent, provider),
    weather: agentRunOptions(weatherAgent, provider),
  },
})
```

- **You pick the agent when you start a conversation.** A list under "New conversation"
  names each agent, and the browser remembers your last choice. The first message binds the
  conversation, as it does in `createHttpHost`.
- **The screen says whose conversation it is.** Each row of the list, the header and the
  message box name the agent. A second list shows one agent's conversations.
- **You can read a conversation whose agent is missing, and nobody answers in it.** The
  message box names the missing agent. Renaming an agent has the same effect, because the
  log holds the old name. Put the name back in `agents` to continue.
- **Each run uses its own agent.** A replay, a resume and the inspector's rebuilt request
  take the slots, tools and model of the agent that made the run.
- **The agents share the rest.** The database, its secret key, prices, host records and
  readers belong to the config, beside `agents`.

A conversation with messages and no binding belongs to the agent its latest run names, when
the config has that agent. Otherwise it belongs to `defaultAgent`, or to the first agent in
the map when you name none. `createHttpHost` always uses its default there. `whorl-dev` looks
at the run because a developer's database often holds conversations from several agents that
took turns in it. It binds nothing after the fact.

With one agent the screen shows no agent lists or labels. If that agent has a name, `whorl-dev`
binds new conversations to it, so they still belong to it when you add a second.

[Record 0077](./decisions/0077-whorl-dev-runs-several-agents.md) explains the choices.

## Metrics and the dev tools

Every metrics row of a run carries `agent` off its `run.started`, and
`totals({ agent })` adds up one agent's spend ([`metrics.md`](./metrics.md)). A
[compaction](./glossary.md#compaction)'s own run names no agent, so its rows fall outside an agent's totals. The dev
tools' run listing carries `agent`, and the web UI shows it beside the kind of work
([`devtools.md`](./devtools.md)).
