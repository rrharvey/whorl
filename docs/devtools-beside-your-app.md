# Watch your app in the dev tools

<!-- covers: packages/devtools/src/server.ts packages/devtools/src/watch.ts packages/devtools/ui/src/background.ts examples/web-host/** -->

You type a message into your own app, and the answer looks wrong. What did the model read? Which
tools ran? You can find out without adding a single log line.

Run the dev tools next to your app while you work on it. Use the app the way a user would, and
each message, model call and tool call appears in the dev tools as it happens. Open any
model call to read the exact request it was sent.

You don't need an app to use the dev tools. They have a chat of their own, which
[Run your first agent](./start-here.md) sets up. This page is for when you have an app and want to
use that instead.

This works because your app already saves every step in its database, and the dev tools read the
same database. Your app needs no extra code and never talks to them.

## Try it

[`examples/web-host`](../examples/web-host) is a small notes app that does this. It needs no API
key. From a clone of the Whorl repository:

```sh
pnpm install
pnpm --filter @rharvey/whorl-example-web-host dev
```

Open `http://localhost:3000` in one window and `http://127.0.0.1:4319` in another, side by side.
Send a note in the app. The conversation appears in the list in the dev tools. Click it, then send
another note and watch it arrive.

## Add it to your app

If your app keeps its conversations in a SQLite file, name that file in `whorl.config.ts`, with the
agent and the [secret key](./secret-key.md) your server uses:

<!-- docs-check setup
import type { AgentDefinition, ModelProvider } from '@rharvey/whorl'
import type { SecretHashKey } from '@rharvey/whorl/conversation'
declare const notesAgent: AgentDefinition
declare const provider: ModelProvider
declare const secretHashKey: SecretHashKey
-->

```ts
// whorl.config.ts
import { agentServeConfig } from '@rharvey/whorl'

const config = agentServeConfig(notesAgent, { provider, db: 'data/notes.db' })

export default {
  ...config,
  hostOptions: { ...config.hostOptions, secretHashKey },
}
```

Then start both with one command. In `package.json`, pnpm runs every script that matches the
pattern at the same time:

```json
{
  "scripts": {
    "dev": "pnpm run '/^dev:/'",
    "dev:app": "node --watch src/server.ts",
    "dev:tools": "whorl-dev"
  }
}
```

If your server serves [several agents](./serving-several-agents.md#several-agents-in-whorl-dev),
list them all.

### With Postgres

`whorl-dev` opens only SQLite files. For Postgres, start the same screen from a short script, and
run that as `dev:tools`:

<!-- docs-check setup
import type { AgentDefinition, ModelProvider } from '@rharvey/whorl'
import type { SecretHashKey } from '@rharvey/whorl/conversation'
declare const notesAgent: AgentDefinition
declare const provider: ModelProvider
declare const secretHashKey: SecretHashKey
-->

```ts
// src/devtools.ts
import { fileURLToPath } from 'node:url'
import { agentRunOptions } from '@rharvey/whorl'
import { createDevtoolsServer } from '@rharvey/whorl-devtools'
import { PostgresDriver } from '@rharvey/whorl-postgres'

const server = createDevtoolsServer({
  driver: await PostgresDriver.connect({
    connectionString: process.env.DATABASE_URL ?? 'postgres://localhost:5432/notes',
  }),
  host: { ...agentRunOptions(notesAgent, provider), secretHashKey },
  // The built web page, which ships inside the package.
  uiDir: fileURLToPath(new URL('../ui/dist', import.meta.resolve('@rharvey/whorl-devtools'))),
})
await server.listen(4319)
```

## Good to know

- **Chat in your app's conversations only from your app.** If you send a message from the dev tools
  into a conversation your app has open, the server refuses your app's next
  messages there until it restarts or lets the conversation go. To talk to the agent in the dev
  tools, start a new conversation there.
- **Keep it on your own computer.** The dev tools have no login and show every conversation in the
  database. Point them at a development database.
- **An answer appears once it is finished,** not word by word. With SQLite, a message can also take
  about two seconds to show up, because the dev tools have to look for it. With Postgres they are
  told at once.
- **The terminal stays quiet about your app.** `whorl-dev` prints lines only for messages sent from
  the dev tools. Your app's messages are on the screen.

[The dev tools](./devtools.md) covers the rest of the screen, and
[putting your agent on a server](./hosting.md) covers the app's side.

## Open issues

- A server refuses every message after another process writes to its conversation
  ([#200](https://github.com/rrharvey/whorl/issues/200))
