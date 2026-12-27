# An agent served to a browser

A notes agent behind the Whorl routes, with a small browser page that talks to it.
It is the step after `whorl-dev`: the pieces a server for real users needs, wired the way a
deployment needs them, in a few hundred lines a team can copy and change.

The model is scripted unless `ANTHROPIC_API_KEY` is set, so it runs with no key and no cost.
The scripted model saves each message as a note and repeats what the tool answered.

| File                     | What it holds                                                                 |
| ------------------------ | ----------------------------------------------------------------------------- |
| `src/agent.ts`           | The agent, its one tool, and the model behind it                              |
| `src/identity.ts`        | A placeholder identity resolver that trusts any name. Replace it              |
| `src/devtools-config.ts` | What `whorl-dev` loads to show this server's conversations                    |
| `src/secret-key.ts`      | Reads the secret hash key, for the server and the dev tools                   |
| `src/storage.ts`         | Postgres when `WHORL_POSTGRES_URL` is set, a SQLite file otherwise            |
| `src/server.ts`          | `createHttpHost` under `/whorl`, the projections, and the page's static files |
| `src/main.ts`            | Reads the environment, including the secret hash key, and starts the server   |
| `src/setup.ts`           | Writes `.env` with a development key on the first run                         |
| `src/page/app.ts`        | The page: one conversation, and the list of the user's earlier ones           |
| `public/index.html`      | The page's markup and the import map that finds the browser entry             |
| `src/server.test.ts`     | Starts the server and sends a message through the browser client              |

## Running it

From the repository root:

```sh
pnpm install && pnpm build
pnpm --filter @rharvey/whorl-example-web-host start
```

Open `http://localhost:3000` and send a message. The address gets a conversation id after
`#`, so a reload or a second tab shows the same conversation. The log goes in
`examples/web-host/data/`, and the first run writes `examples/web-host/.env` with a secret
hash key. Git ignores both. Set `WHORL_POSTGRES_URL` to keep the log in Postgres instead,
and `PORT` to listen somewhere else.

## Watching it in the dev tools

Start the server and the dev tools together:

```sh
pnpm --filter @rharvey/whorl-example-web-host dev
```

Put `http://localhost:3000` and `http://127.0.0.1:4319` side by side and send a note. The
conversation appears in the dev tools list. Click it, and each later message, model call and tool
call shows up as it happens. The server has no code for this. `whorl.config.mjs` names the same
database file and the same agent, and the dev tools read what the server saves.

This needs the SQLite file, so leave `WHORL_POSTGRES_URL` unset. To do it with your own app, or
with Postgres, see
[`docs/devtools-beside-your-app.md`](../../docs/devtools-beside-your-app.md).

## What it shows

- **One agent, served.** `agentRunOptions(agent, provider)` gives `createHttpHost` the
  agent's share of its settings, and the server adds the driver, the resolver and the key.
- **Each conversation kept to its owner.** Every demo user shares one tenant, so the server
  passes `canAccess: startedByCaller`. Without it, any demo user could read and change
  another's conversation. Open the page in a private window, which signs in as a second
  guest, and paste the first window's address to see the refusal.
- **A history list.** The page calls `listConversations` for the signed-in user's own
  conversations, and again when a run finishes.
- **Two projections, run by the host.** The server passes metrics and audit to
  `createHttpHost` as `projections`. The host follows a conversation once somebody writes to
  it, and lets go after ten to twenty quiet minutes. Their rows and checkpoints sit in the
  same database as the log, so the next follow resumes where the last one stopped.
- **The browser entry with no bundler.** `@rharvey/whorl/browser` loads no Node module,
  so the server hands the page the package's built files and an import map names them.

## What a real deployment changes

Each place is marked `REPLACE` in the code.

1. **Identity** (`src/identity.ts`). The placeholder takes any name from a bearer token, so
   anyone can act as anyone. Check a session cookie or a signed token, and return a tenant
   and a principal your app issued. Never return an email address as the principal,
   because it lands in permanent records.
2. **Access** (`src/server.ts`). `startedByCaller` keeps each conversation to the person who
   started it. Write your own `canAccess` if your users share conversations
   ([`docs/access-control.md`](../../docs/access-control.md)).
3. **Sign-in on the page** (`src/page/app.ts`). The page invents a guest name and keeps it
   in local storage. Send whatever credential your resolver checks.
4. **The secret hash key** (`src/main.ts`, `src/setup.ts`). Load it from your secret store,
   keep it apart from the database, and keep it for as long as the database. `setup.ts` is
   for development only.
5. **The notes** (`src/agent.ts`). The tool keeps notes in memory. Keep them in your own
   database, keyed by the tenant the tool is handed.
6. **Storage.** Use Postgres when more than one server process shares the log
   ([`docs/storage.md`](../../docs/storage.md#growing-past-one-server)).
7. **The model.** Set a provider and model you have chosen, and a price sheet so the
   metrics rows carry cost.

[`docs/hosting.md`](../../docs/hosting.md) explains each route and option the server uses.
