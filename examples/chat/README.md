# A chat you can step through

The smallest thing that uses the whole stack: a SQLite file, a conversation tree, the default
assembly policy, and one `runTurn` per message you type. Nothing in `src/main.ts` is framework
code — it is what a host writes.

## Running it

Needs an API key. The Anthropic SDK reads `ANTHROPIC_API_KEY`; `CLAUDE_API_KEY` works too,
because that is what tends to already be in a `.env`.

Also needs `WHORL_SECRET_HASH_KEY`, which is what hashes the proof left behind when content is
thrown away for being a credential. Make one once and keep it:

```sh
echo "WHORL_SECRET_HASH_KEY=$(openssl rand -hex 32)" >> .env
```

Keep it out of the database file, since that is the thing it protects, and do not regenerate it
per run — the hashes it produces are written into permanent events, so a new key leaves the old
records impossible to check.

```sh
pnpm build
pnpm chat
```

`pnpm chat` loads `.env` from the repo root if there is one. Missing either value stops it with
a message saying which.

## Commands

| Command   | What it does                                                     |
| --------- | ---------------------------------------------------------------- |
| `/log`    | The run stream from the last turn, and its `context.assembled`   |
| `/verify` | Rebuilds that turn's payload from the record and checks the hash |
| `/tree`   | The path from the root to the head                               |
| `/help`   | The list                                                         |
| `/quit`   | Leave                                                            |

## What to look at

**`/log` after a turn.** Seven records on the run stream for a turn with no tool call. The
eighth event of the turn, the assistant's `message.appended`, is not among them — it is on the
conversation stream, because a message the user has already read is not allowed to be missing
after a crash.

**Ask it the time somewhere.** "What time is it in Tokyo?" makes the model call `current_time`,
which makes the loop take a second step. `/log` then shows the lifecycle: `tool.call.requested`,
`tool.call.started` with its `idempotencyKey`, `tool.call.completed`, and a second
`step.started`. The tool is offline and not effectful, so nothing had to sync before it ran —
swap `effectful: true` into its declaration and the `tool.call.started` becomes a barrier the
run waits on.

**`/verify`.** The log never stored the bytes sent to the provider, only a hash of them. This
rebuilds the payload from `context.assembled` and compares. `replay` runs no estimator; it
applies the deviations that were recorded. A match means the hash covers the exact payload the
model saw.

Note what `verify` does **not** supply itself. The system prompt text, the tool schemas,
`includeDate`, and `includeInterrupted` all come off the record, so the rebuild never trusts
the example's own `ASSEMBLY` constant or tool registry to still hold what the turn was sent
with. That is what lets a host template its prompt or edit a tool and still rebuild months
later. A record either states a big field in full or points back at the step that did —
`/verify` follows that one hop and checks the pointer's hash against the statement it names.
`budgetLimit` is left out and does not matter: `replay` runs no estimator, so it cannot reach
the bytes.

**Quit and start again.** The conversation resumes. The tree is a fold over the log, not
something held in memory, so there is nothing to reload.

## Settings

| Variable                | Default        |
| ----------------------- | -------------- |
| `WHORL_DB`              | `data/chat.db` |
| `WHORL_CONVERSATION`    | `conv_chat`    |
| `WHORL_SECRET_HASH_KEY` | none, required |

`data/` is gitignored. Delete the file to start over.

## What it does not do

No branching, no suspension. There is one tool, which is enough to make the loop take a second
step, but nothing here hands work to a client and waits.
