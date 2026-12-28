# Serving several agents

<!-- covers: packages/whorl/src/conversation/agents.ts packages/whorl/src/http/host.ts packages/whorl/src/agent/definition.ts packages/whorl/src/agent/index.ts packages/devtools/src/agents.ts packages/devtools/src/send.ts -->

You may want more than one agent for the same users, such as one that keeps notes and one that knows
the weather. You can run them all from one server and one database. Give each a name, and pass them
together. This page shows both setups, on your own server and in `whorl-dev`.

The rule to know is that **a conversation belongs to one agent for good.** The first message says
which one, and every message after it goes to the same agent. That way an agent never picks up a
conversation that was written for another, with tools it doesn't have.

## Before you start

- **Run them all in one server,** and not in one server each over the same database. Two servers
  would keep taking conversations over from each other.
- **Choose names you can keep.** Whorl saves the agent's name with every [run](./glossary.md#run),
  so your costs, history list and dev tools can each be split by agent. If you rename an agent, its
  old conversations still belong to the old name.

## On your own server

Pass a map of agents to [`createHttpHost`](./hosting.md) in place of a single one:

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

The key is the agent's name. If the agent also sets `name`, the two must match. A name may hold
letters, digits, `.`, `_` and `-`.

The browser client takes `agent`, and sends it with each message. What happens depends on the
conversation:

| The conversation                  | The message names        | What happens                            |
| --------------------------------- | ------------------------ | --------------------------------------- |
| New                               | An agent                 | That agent gets it for good             |
| New                               | Nothing                  | The agent you choose, or the default    |
| Has an agent                      | The same one, or nothing | That agent answers                      |
| Has an agent                      | Another one              | Refused with a 409 error, `other-agent` |
| Has an agent you don't serve      | Anything                 | Refused the same way                    |
| Has messages, but no agent's name | Nothing, or the default  | The default agent answers               |

The last row covers conversations from before you named your agent. It is a good reason to set
`name` even when you have only one.

### Choosing by who is calling

You may want some users to get a different agent, such as a new version you are trying on a few
accounts. Set `agentForNewConversation`, and the browser doesn't have to know which agent it gets:

<!-- docs-check setup
import type { HttpHostSharedOptions, MultiAgentHostOptions } from '@rharvey/whorl/http'
import { createHttpHost } from '@rharvey/whorl/http'
declare const options: HttpHostSharedOptions
declare const agents: MultiAgentHostOptions['agents']
declare const trialAccounts: ReadonlySet<string>
-->

```ts
const host = createHttpHost({
  ...options,
  agents, // weather and weather-next
  defaultAgent: 'weather',
  agentForNewConversation: ({ tenantId }) =>
    trialAccounts.has(tenantId) ? 'weather-next' : undefined,
})
```

It gets what your [`identity`](./hosting.md#who-is-calling) function returned, and may be async.
Return `undefined` for the default agent.

- **It decides only for new conversations,** and only when the message names no agent. When your
  answer for a user changes, their older conversations stay with the agent they have.
- **A name that isn't in `agents` is a 500 error,** and nothing is saved. Falling back to the default
  would hide the mistake.
- **It doesn't limit who may use an agent.** A browser can still name any agent you serve.

The reasons are in [record 0081](./decisions/0081-a-host-chooses-a-new-conversations-agent.md).

### Listing by agent

`GET /conversations?agent=notes` returns one agent's conversations, for a history list. In your own
code, `listAgentConversations` does the same for a whole tenant. Pass your default agent as
`unboundAs` to include conversations with no agent's name.

For costs, `totals({ agent })` on the [metrics store](./metrics.md#adding-it-up) adds up one agent.

## Several agents in whorl-dev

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

You choose an agent when you start a conversation, and the screen shows its name from then on. The
database, prices and recorded outside calls are shared.

You can read a conversation whose agent isn't in the config, and can't send to it. Put the old name
back to carry it on.

The reasons are in [record 0077](./decisions/0077-whorl-dev-runs-several-agents.md).
